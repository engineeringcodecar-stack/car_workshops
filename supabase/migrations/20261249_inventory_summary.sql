-- ════════════════════════════════════════════════════════════════════════════
-- 20261249 — Inventory summary, phase 4: «الملخص المخزني» (a tab of /inventory), its drill-down and
-- the monthly stagnant snapshot; plus two fixes to «كشف مبيعات».
-- Spec: docs/spec_inventory_summary.md, sections 4, 5 and 6.
--
--   • sales_ledger: two columns at the end, sale_qty / sale_unit: the quantity as it was sold
--     (inventory_sale_lines.quantity + package_unit, «2 لتر»). qty / unit stay the item's base unit,
--     for adding up (top_sellers, inventory_breakdown).
--   • sales_statement(): the totals add the profit of materials (lines with a dinar cost, labour left
--     out) and of labour (sales = profit) apart. Same signature; everything else as in 20261248.
--   • inventory_stock_state(): every stocked item (not a service) with its value per currency and
--     whether it is stagnant. inventory_summary(), inventory_breakdown(): the tab's cards and the
--     drill-down, one level per call. inventory_monthly_snapshot + inventory_snapshot_take() /
--     inventory_snapshot_fill(), and a pg_cron job at 00:10 Baghdad on the 1st of each month.
--
-- Money rule (owner, fixed): no exchange rate. Every value is *_iqd and *_usd, by the item's
-- purchase_currency, never added together.
-- Stagnant (owner, fixed): stock > 0, no sale in the last 30 days, created more than 30 days ago.
-- Changes sales_ledger (2 columns added, the name rules of «ج» run once per line, a stock service
-- item without a buying price costs 0) and sales_statement() only. Safe to run twice.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. The ledger: the quantity as sold ──────────────────────────────────────
-- As in 20261248, plus sale_qty / sale_unit at the end of every part. Also: the name rules of «ج»
-- run once per line (they ran once per line × category, ~7 of the view's 10 seconds).
CREATE OR REPLACE VIEW public.sales_ledger WITH (security_invoker = true) AS
WITH cut AS (SELECT public.sales_cutover_at() AS at),
svc AS (SELECT id FROM public.product_categories WHERE is_service ORDER BY sort LIMIT 1)
-- «أ» The Murabba history, before the cutover.
SELECT h.branch_id, h.sold_at, 'murabba'::text AS source, h.invoice_no, h.customer, h.inventory_id, h.item_name,
       COALESCE(i.main_category_id, h.guess_category_id) AS main_category_id,
       CASE WHEN i.id IS NOT NULL THEN i.brand_id ELSE h.guess_brand_id END AS brand_id,
       h.qty, h.unit, h.total,
       CASE WHEN pc.is_service AND h.buy_price IS NULL THEN 0 ELSE h.cost_iqd END AS cost_iqd, h.cost_usd,
       CASE WHEN pc.is_service AND h.buy_price IS NULL THEN h.total
            WHEN h.buy_currency = 'IQD' THEN h.total - h.cost_iqd END AS profit_iqd,
       COALESCE(pc.is_service, FALSE) AS is_service, h.is_inter_branch, h.buy_currency AS cost_currency,
       h.qty AS sale_qty, h.unit AS sale_unit
FROM public.sales_history h
CROSS JOIN cut
LEFT JOIN public.inventory i ON i.id = h.inventory_id
LEFT JOIN public.product_categories pc ON pc.id = COALESCE(i.main_category_id, h.guess_category_id)
WHERE h.sold_at < cut.at
UNION ALL
-- «ب» Stock sold by the system (inventory_sale_lines), from the cutover, on its order's day.
-- qty: stock_quantity, the item's base unit (for adding up); sale_qty: quantity, the packages on
-- the invoice («2 لتر»), with package_unit. New here: a service item («خدمات») with no buying price
-- costs 0 and its profit is the sale, as for labour (it was «ربح غير محسوب» in 20261248).
SELECT l.branch_id, COALESCE(r.completed_at, r.created_at), 'system', r.report_number::text,
       public.sales_order_customer(r.selected_services::jsonb, cl.name), l.inventory_id, l.item_name,
       i.main_category_id, i.brand_id,
       l.stock_quantity, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), l.package_unit), l.total_price,
       -- A service item with no buying price costs nothing (spec: services, profit = sales).
       CASE WHEN pc.is_service AND public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) IS NULL THEN 0
            WHEN i.purchase_currency = 'IQD' THEN l.stock_quantity * public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) ELSE 0 END,
       CASE WHEN i.purchase_currency = 'USD' THEN l.stock_quantity * public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) ELSE 0 END,
       CASE WHEN pc.is_service AND public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) IS NULL THEN l.total_price
            WHEN i.purchase_currency = 'IQD' THEN l.total_price - l.stock_quantity * public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) END,
       COALESCE(pc.is_service, FALSE),
       public.sales_is_inter_branch(public.sales_order_customer(r.selected_services::jsonb, cl.name)),
       CASE WHEN pc.is_service AND public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) IS NULL THEN 'IQD' ELSE i.purchase_currency END,
       l.quantity, COALESCE(NULLIF(btrim(l.package_unit), ''), NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''))
FROM public.inventory_sale_lines l
CROSS JOIN cut
JOIN public.inspection_reports r ON r.id = l.report_id
LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
LEFT JOIN public.clients cl ON cl.id = v.client_id
LEFT JOIN public.inventory i ON i.id = l.inventory_id
LEFT JOIN public.product_categories pc ON pc.id = i.main_category_id
WHERE COALESCE(r.completed_at, r.created_at) >= cut.at
UNION ALL
-- «ج» Finished work orders (not direct sales), from the cutover: the priced lines that took
-- nothing from stock: pure labour («خدمات», cost 0), or a material named with no stock link
-- (cost and profit unknown).
SELECT r.branch_id, COALESCE(r.completed_at, r.created_at), 'service', r.report_number::text,
       public.sales_order_customer(r.selected_services::jsonb, cl.name), NULL::uuid,
       CASE WHEN x.material IS NULL THEN x.item_name ELSE x.item_name || ': ' || x.material END,
       CASE WHEN x.material IS NULL THEN svc.id ELSE mc.id END,
       gx.brand_id,
       1::numeric, 'خدمة', x.total,
       CASE WHEN x.material IS NULL THEN 0::numeric END, 0::numeric,
       CASE WHEN x.material IS NULL THEN x.total END,
       x.material IS NULL, public.sales_is_inter_branch(public.sales_order_customer(r.selected_services::jsonb, cl.name)),
       CASE WHEN x.material IS NULL THEN 'IQD' END,
       1::numeric, 'خدمة'
FROM public.inspection_reports r
CROSS JOIN cut
LEFT JOIN svc ON TRUE
LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
LEFT JOIN public.clients cl ON cl.id = v.client_id
CROSS JOIN LATERAL public.sales_labour_lines(r.selected_services::jsonb) x
-- The material's category (from its own name, else from the service's name with it) and brand,
-- worked out once per line: OFFSET 0 keeps the planner from copying the name rules into the join
-- below, where they would run once per line and category.
CROSS JOIN LATERAL (
    SELECT CASE WHEN q.g <> 'أخرى' THEN q.g ELSE public.inventory_guess_category(x.item_name || ' ' || x.material) END AS cat_name,
           public.inventory_guess_brand(NULL, x.material) AS brand_id
    FROM (SELECT public.inventory_guess_category(x.material) AS g) q
    WHERE x.material IS NOT NULL
    UNION ALL SELECT NULL, NULL WHERE x.material IS NULL
    OFFSET 0) gx
LEFT JOIN public.product_categories mc ON mc.name = gx.cat_name
WHERE r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= cut.at
  AND COALESCE(r.order_type::text, '') <> 'sale'
UNION ALL
-- «ج» also: finished direct sales with not one inventory_sale_lines row: their products as
-- unlinked materials (cost and profit unknown).
SELECT r.branch_id, COALESCE(r.completed_at, r.created_at), 'service', r.report_number::text,
       public.sales_order_customer(r.selected_services::jsonb, cl.name), i.id,
       COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), i.name, 'مادة'),
       COALESCE(i.main_category_id, gc.id),
       CASE WHEN i.id IS NOT NULL THEN i.brand_id ELSE gp.brand_id END,
       pr.qty, COALESCE(NULLIF(btrim(pr.v ->> 'packageUnit'), ''), NULLIF(btrim(pr.v ->> 'unit'), '')), pr.qty * public.sales_num(pr.v ->> 'price'),
       CASE WHEN COALESCE(pc.is_service, FALSE) THEN 0::numeric END, 0::numeric,
       CASE WHEN COALESCE(pc.is_service, FALSE) THEN pr.qty * public.sales_num(pr.v ->> 'price') END,
       COALESCE(pc.is_service, FALSE),
       public.sales_is_inter_branch(public.sales_order_customer(r.selected_services::jsonb, cl.name)),
       CASE WHEN COALESCE(pc.is_service, FALSE) THEN 'IQD' END,
       pr.qty, COALESCE(NULLIF(btrim(pr.v ->> 'packageUnit'), ''), NULLIF(btrim(pr.v ->> 'unit'), ''))
FROM public.inspection_reports r
CROSS JOIN cut
LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
LEFT JOIN public.clients cl ON cl.id = v.client_id
CROSS JOIN LATERAL (
    SELECT e.v, COALESCE(NULLIF(public.sales_num(e.v ->> 'qty'), 0), 1) AS qty
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(public.sales_order_head(r.selected_services::jsonb) -> 'products') = 'array'
                                   THEN public.sales_order_head(r.selected_services::jsonb) -> 'products' ELSE '[]'::jsonb END) e(v)
    WHERE jsonb_typeof(e.v) = 'object') pr
LEFT JOIN public.inventory i ON i.id = CASE WHEN COALESCE(pr.v ->> 'inventory_id', '') ~ '^[0-9a-fA-F-]{36}$' THEN (pr.v ->> 'inventory_id')::uuid END
-- The name's category and brand, once per product (OFFSET 0: as above), only when it is not linked.
CROSS JOIN LATERAL (
    SELECT public.inventory_guess_category(COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), 'مادة')) AS cat_name,
           public.inventory_guess_brand(NULL, COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), 'مادة')) AS brand_id
    WHERE i.id IS NULL
    UNION ALL SELECT NULL, NULL WHERE i.id IS NOT NULL
    OFFSET 0) gp
LEFT JOIN public.product_categories gc ON gc.name = gp.cat_name
LEFT JOIN public.product_categories pc ON pc.id = COALESCE(i.main_category_id, gc.id)
WHERE r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= cut.at
  AND r.order_type::text = 'sale'
  AND NOT EXISTS (SELECT 1 FROM public.inventory_sale_lines sl WHERE sl.report_id = r.id);

REVOKE ALL ON public.sales_ledger FROM PUBLIC, anon, authenticated;

-- ── 2. «كشف مبيعات»: materials' profit and labour's profit apart ─────────────
-- As in 20261248; the totals add:
--   goods_sales / goods_profit / goods_profit_pct: materials (not is_service) with a dinar cost;
--   labour_sales / labour_profit: is_service lines (profit = sales, but a Murabba service line with a
--   buying price keeps its own).
-- profit_iqd and profit_pct (everything with a profit) stay, for the old page.
CREATE OR REPLACE FUNCTION public.sales_statement(
    p_branch UUID DEFAULT NULL, p_from DATE DEFAULT NULL, p_to DATE DEFAULT NULL,
    p_category UUID DEFAULT NULL, p_brand UUID DEFAULT NULL, p_search TEXT DEFAULT NULL,
    p_include_inter BOOLEAN DEFAULT FALSE, p_limit INTEGER DEFAULT 100, p_offset INTEGER DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_from TIMESTAMPTZ := public.sales_day_start(p_from);
    v_to   TIMESTAMPTZ := public.sales_day_start(p_to + 1);
    v_q    TEXT := NULLIF(btrim(COALESCE(p_search, '')), '');
    v_cut  TIMESTAMPTZ := public.sales_cutover_at();
    v_lines JSONB; v_tot JSONB; v_disc NUMERIC;
BEGIN
    PERFORM public.inventory_require_manager();
    -- The filtered lines once, for the page and the totals (dropped at the end of the transaction).
    -- Dropped first when it is there: its columns follow the ledger's.
    IF to_regclass('pg_temp.sales_stmt_tmp') IS NOT NULL THEN DROP TABLE pg_temp.sales_stmt_tmp; END IF;
    CREATE TEMP TABLE sales_stmt_tmp ON COMMIT DROP AS SELECT * FROM public.sales_ledger WITH NO DATA;
    INSERT INTO sales_stmt_tmp
    SELECT * FROM public.sales_ledger g
    WHERE (p_branch IS NULL OR g.branch_id = p_branch)
      AND (v_from IS NULL OR g.sold_at >= v_from) AND (v_to IS NULL OR g.sold_at < v_to)
      AND (p_category IS NULL OR g.main_category_id = p_category)
      AND (p_brand IS NULL OR g.brand_id = p_brand)
      AND (p_include_inter OR NOT g.is_inter_branch)
      AND (v_q IS NULL OR concat_ws(' ', g.item_name, g.customer, g.invoice_no) ILIKE '%' || v_q || '%');

    SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.sold_at DESC, t.invoice_no, t.item_name), '[]') INTO v_lines
    FROM (SELECT * FROM sales_stmt_tmp ORDER BY sold_at DESC, invoice_no, item_name
          LIMIT GREATEST(COALESCE(p_limit, 100), 0) OFFSET GREATEST(COALESCE(p_offset, 0), 0)) t;

    SELECT COALESCE(sum(d), 0) INTO v_disc FROM (
        SELECT i.discount AS d FROM public.sales_history_invoices i
        WHERE i.sold_at < v_cut
          AND (p_branch IS NULL OR i.branch_id = p_branch)
          AND (v_from IS NULL OR i.sold_at >= v_from) AND (v_to IS NULL OR i.sold_at < v_to)
          AND (p_include_inter OR NOT i.is_inter_branch)
        UNION ALL
        SELECT public.sales_num(CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb -> 0
                                     ELSE r.selected_services::jsonb END -> 'pricing' ->> 'discount')
        FROM public.inspection_reports r
        LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
        LEFT JOIN public.clients cl ON cl.id = v.client_id
        WHERE r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= v_cut
          AND (p_branch IS NULL OR r.branch_id = p_branch)
          AND (v_from IS NULL OR COALESCE(r.completed_at, r.created_at) >= v_from)
          AND (v_to IS NULL OR COALESCE(r.completed_at, r.created_at) < v_to)
          AND (p_include_inter OR NOT public.sales_is_inter_branch(public.sales_order_customer(r.selected_services::jsonb, cl.name)))
    ) x;

    SELECT jsonb_build_object(
        'lines',      count(*),
        'sales',      COALESCE(sum(total), 0),
        'cost_iqd',   COALESCE(sum(cost_iqd), 0),
        'cost_usd',   COALESCE(sum(cost_usd), 0),
        'profit_iqd', COALESCE(sum(profit_iqd), 0),
        'profit_pct', CASE WHEN sum(total) FILTER (WHERE profit_iqd IS NOT NULL) > 0
                           THEN round(100 * sum(profit_iqd) / sum(total) FILTER (WHERE profit_iqd IS NOT NULL), 1) END,
        -- Materials with a dinar cost (labour left out): their sales, profit and profit %.
        'goods_sales',      COALESCE(sum(total) FILTER (WHERE NOT is_service AND profit_iqd IS NOT NULL), 0),
        'goods_profit',     COALESCE(sum(profit_iqd) FILTER (WHERE NOT is_service), 0),
        'goods_profit_pct', CASE WHEN sum(total) FILTER (WHERE NOT is_service AND profit_iqd IS NOT NULL) > 0
                                 THEN round(100 * sum(profit_iqd) FILTER (WHERE NOT is_service)
                                            / sum(total) FILTER (WHERE NOT is_service AND profit_iqd IS NOT NULL), 1) END,
        'goods_lines',      count(*) FILTER (WHERE NOT is_service),
        -- Labour: the sales are the profit.
        'labour_sales',     COALESCE(sum(total) FILTER (WHERE is_service), 0),
        'labour_profit',    COALESCE(sum(profit_iqd) FILTER (WHERE is_service), 0),
        'labour_lines',     count(*) FILTER (WHERE is_service),
        'unpriced_profit_lines', count(*) FILTER (WHERE profit_iqd IS NULL),
        'unpriced_sales',   COALESCE(sum(total) FILTER (WHERE profit_iqd IS NULL), 0),
        'usd_cost_lines', count(*) FILTER (WHERE cost_currency = 'USD'),
        'invoices',   count(DISTINCT (source = 'murabba', branch_id, invoice_no)),
        'discount',   v_disc)
    INTO v_tot FROM sales_stmt_tmp;

    RETURN jsonb_build_object('lines', v_lines, 'totals', v_tot, 'cutover', (v_cut AT TIME ZONE 'Asia/Baghdad')::date);
END $$;
REVOKE ALL ON FUNCTION public.sales_statement(UUID, DATE, DATE, UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sales_statement(UUID, DATE, DATE, UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) TO authenticated;

-- ── 3. The stock as of a moment ──────────────────────────────────────────────
-- The last ledger sale of every stock item before p_before (NULL = ever). Inter-branch sales count:
-- the item did move.
CREATE OR REPLACE FUNCTION public.inventory_last_sales(p_before TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE (inventory_id UUID, last_sold_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT g.inventory_id, max(g.sold_at) FROM public.sales_ledger g
    WHERE g.inventory_id IS NOT NULL AND (p_before IS NULL OR g.sold_at < p_before)
    GROUP BY 1
$$;

-- Every item with stock (quantity > 0) that is not a service, as of p_at: its value per currency
-- (quantity × inventory_unit_cost, in its purchase_currency) and whether it is stagnant: created
-- more than p_days before p_at and no sale in the p_days before p_at. The quantity is today's
-- (there is no stock history): for a past p_at that is the approximation the snapshot marks.
CREATE OR REPLACE FUNCTION public.inventory_stock_state(p_at TIMESTAMPTZ DEFAULT now(), p_days INTEGER DEFAULT 30)
RETURNS TABLE (inventory_id UUID, branch_id UUID, item_name TEXT, unit TEXT, main_category_id UUID, brand_id UUID,
               qty NUMERIC, currency TEXT, value_iqd NUMERIC, value_usd NUMERIC, priced BOOLEAN,
               last_sold_at TIMESTAMPTZ, stagnant BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT i.id, i.branch_id, i.name, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), '')),
           i.main_category_id, i.brand_id, i.quantity, c.cur,
           CASE WHEN c.cur = 'IQD' THEN i.quantity * COALESCE(c.uc, 0) ELSE 0 END,
           CASE WHEN c.cur = 'USD' THEN i.quantity * COALESCE(c.uc, 0) ELSE 0 END,
           c.uc IS NOT NULL,
           ls.last_sold_at,
           COALESCE(i.created_at < p_at - make_interval(days => p_days), TRUE)
             AND (ls.last_sold_at IS NULL OR ls.last_sold_at < p_at - make_interval(days => p_days))
    FROM public.inventory i
    LEFT JOIN public.product_categories pc ON pc.id = i.main_category_id
    LEFT JOIN public.inventory_last_sales(p_at) ls ON ls.inventory_id = i.id
    CROSS JOIN LATERAL (SELECT CASE WHEN upper(btrim(COALESCE(i.purchase_currency, ''))) = 'USD' THEN 'USD' ELSE 'IQD' END AS cur,
                               public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) AS uc) c
    WHERE i.quantity > 0 AND NOT COALESCE(pc.is_service, FALSE)
      AND (i.created_at IS NULL OR i.created_at < p_at)
$$;

-- ── 4. The monthly snapshot (the stagnant chart) ─────────────────────────────
CREATE TABLE IF NOT EXISTS public.inventory_monthly_snapshot (
    branch_id          UUID NOT NULL REFERENCES public.branches(id),
    month              DATE NOT NULL CHECK (month = date_trunc('month', month)::date),
    stock_value_iqd    NUMERIC NOT NULL DEFAULT 0,
    stock_value_usd    NUMERIC NOT NULL DEFAULT 0,
    items_in_stock     INTEGER NOT NULL DEFAULT 0,
    stagnant_value_iqd NUMERIC NOT NULL DEFAULT 0,
    stagnant_value_usd NUMERIC NOT NULL DEFAULT 0,
    stagnant_items     INTEGER NOT NULL DEFAULT 0,
    stagnant_pct       NUMERIC,                       -- stagnant_items ÷ items_in_stock, %
    approx             BOOLEAN NOT NULL,              -- today's stock, not that month's (see below)
    taken_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (branch_id, month)
);
ALTER TABLE public.inventory_monthly_snapshot ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_monthly_snapshot_read ON public.inventory_monthly_snapshot;
CREATE POLICY inventory_monthly_snapshot_read ON public.inventory_monthly_snapshot FOR SELECT TO authenticated USING ((SELECT public.sales_is_manager()));
REVOKE ALL ON public.inventory_monthly_snapshot FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.inventory_monthly_snapshot FROM authenticated;
GRANT SELECT ON public.inventory_monthly_snapshot TO authenticated;

-- From the app: Owner and Admin. pg_cron and a direct database session (no signed-in user, not
-- the API's roles) are let through.
CREATE OR REPLACE FUNCTION public.inventory_snapshot_guard()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF auth.uid() IS NOT NULL OR session_user IN ('authenticator', 'authenticated', 'anon') THEN
        PERFORM public.inventory_require_manager();
    END IF;
END $$;

-- The snapshot of the end of p_month's month, per branch. approx: the month is before the cutover
-- month (no system then), or it is taken more than a day after the month ended: the stock is
-- today's, the stagnant test uses the ledger sales of that month's last 30 days. An exact row
-- (taken by the job at the month's end) is never replaced by an approximate one.
CREATE OR REPLACE FUNCTION public.inventory_snapshot_take(p_month DATE)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    m DATE := date_trunc('month', p_month)::date;
    v_end TIMESTAMPTZ := ((m + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'Asia/Baghdad';
    v_approx BOOLEAN;
    n INTEGER;
BEGIN
    PERFORM public.inventory_snapshot_guard();
    IF v_end > now() THEN
        RAISE EXCEPTION 'الشهر % ما خلص بعد', to_char(m, 'YYYY-MM') USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_approx := m < date_trunc('month', (public.sales_cutover_at() AT TIME ZONE 'Asia/Baghdad'))::date
                OR now() > v_end + INTERVAL '1 day';
    INSERT INTO public.inventory_monthly_snapshot AS s
        (branch_id, month, stock_value_iqd, stock_value_usd, items_in_stock, stagnant_value_iqd, stagnant_value_usd,
         stagnant_items, stagnant_pct, approx, taken_at)
    SELECT st.branch_id, m, sum(st.value_iqd), sum(st.value_usd), count(*),
           COALESCE(sum(st.value_iqd) FILTER (WHERE st.stagnant), 0), COALESCE(sum(st.value_usd) FILTER (WHERE st.stagnant), 0),
           count(*) FILTER (WHERE st.stagnant),
           round(100.0 * count(*) FILTER (WHERE st.stagnant) / NULLIF(count(*), 0), 1),
           v_approx, now()
    FROM public.inventory_stock_state(v_end, 30) st
    WHERE st.branch_id IS NOT NULL
    GROUP BY st.branch_id
    ON CONFLICT (branch_id, month) DO UPDATE SET
        stock_value_iqd = EXCLUDED.stock_value_iqd, stock_value_usd = EXCLUDED.stock_value_usd,
        items_in_stock = EXCLUDED.items_in_stock, stagnant_value_iqd = EXCLUDED.stagnant_value_iqd,
        stagnant_value_usd = EXCLUDED.stagnant_value_usd, stagnant_items = EXCLUDED.stagnant_items,
        stagnant_pct = EXCLUDED.stagnant_pct, approx = EXCLUDED.approx, taken_at = EXCLUDED.taken_at
    WHERE s.approx OR NOT EXCLUDED.approx;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;

-- The last 12 ended months: takes each month that has no row yet, and takes again an approximate
-- month taken before the latest Murabba import (its sales changed). The tab calls it when it opens;
-- it does nothing when all is there.
CREATE OR REPLACE FUNCTION public.inventory_snapshot_fill()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_this DATE := date_trunc('month', now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_import TIMESTAMPTZ := (SELECT max(imported_at) FROM public.sales_history);
    m DATE; n_months INTEGER := 0;
BEGIN
    PERFORM public.inventory_snapshot_guard();
    FOR m IN SELECT (v_this - make_interval(months => k))::date FROM generate_series(1, 12) k LOOP
        IF NOT EXISTS (SELECT 1 FROM public.inventory_monthly_snapshot s WHERE s.month = m)
           OR EXISTS (SELECT 1 FROM public.inventory_monthly_snapshot s WHERE s.month = m AND s.approx AND s.taken_at < v_import) THEN
            PERFORM public.inventory_snapshot_take(m);
            n_months := n_months + 1;
        END IF;
    END LOOP;
    RETURN jsonb_build_object('months_taken', n_months);
END $$;

-- 00:10 Baghdad on the 1st (21:10 UTC on the evening before): the month that just ended, exact.
-- pg_cron has no «last day of the month», so the job runs on the 28th–31st and acts only when
-- Baghdad's day is the 1st.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.schedule('inventory-monthly-snapshot', '10 21 28-31 * *',
            $job$SELECT public.inventory_snapshot_take((now() AT TIME ZONE 'Asia/Baghdad')::date - 1)
                 WHERE extract(day FROM now() AT TIME ZONE 'Asia/Baghdad') = 1$job$);
    END IF;
END $$;

-- ── 5. «الملخص المخزني» ───────────────────────────────────────────────────────
-- The sales period: the last p_days Baghdad days, today included.
CREATE OR REPLACE FUNCTION public.inventory_period_from(p_days INTEGER)
RETURNS DATE LANGUAGE sql STABLE AS $$
    SELECT (now() AT TIME ZONE 'Asia/Baghdad')::date - (GREATEST(COALESCE(p_days, 30), 1) - 1)
$$;

-- The cards of the tab (spec section 5). Stock and stagnant are as of now (stagnant: 30 days,
-- fixed); the sales cards cover the last p_days days, without inter-branch sales.
CREATE OR REPLACE FUNCTION public.inventory_summary(p_branch UUID DEFAULT NULL, p_days INTEGER DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_stock JSONB; v_top JSONB; v_profit JSONB; v_share JSONB; v_monthly JSONB; v_neg INTEGER;
BEGIN
    PERFORM public.inventory_require_manager();

    SELECT jsonb_build_object(
        'stock_value_iqd', COALESCE(sum(value_iqd), 0), 'stock_value_usd', COALESCE(sum(value_usd), 0),
        'stock_items', count(*),
        'stock_items_iqd', count(*) FILTER (WHERE currency = 'IQD'), 'stock_items_usd', count(*) FILTER (WHERE currency = 'USD'),
        'unpriced_items', count(*) FILTER (WHERE NOT priced),
        'stagnant_value_iqd', COALESCE(sum(value_iqd) FILTER (WHERE stagnant), 0),
        'stagnant_value_usd', COALESCE(sum(value_usd) FILTER (WHERE stagnant), 0),
        'stagnant_items', count(*) FILTER (WHERE stagnant),
        'stagnant_pct_value_iqd', round(100 * sum(value_iqd) FILTER (WHERE stagnant) / NULLIF(sum(value_iqd), 0), 1),
        'stagnant_pct_value_usd', round(100 * sum(value_usd) FILTER (WHERE stagnant) / NULLIF(sum(value_usd), 0), 1),
        'stagnant_pct_items', round(100.0 * count(*) FILTER (WHERE stagnant) / NULLIF(count(*), 0), 1))
    INTO v_stock
    FROM public.inventory_stock_state(now(), 30) WHERE p_branch IS NULL OR branch_id = p_branch;

    SELECT count(*) INTO v_neg FROM public.inventory i
    LEFT JOIN public.product_categories pc ON pc.id = i.main_category_id
    WHERE i.quantity < 0 AND NOT COALESCE(pc.is_service, FALSE) AND (p_branch IS NULL OR i.branch_id = p_branch);

    -- The period's lines once (a ledger read is the slow part), for the top 5s and the shares.
    IF to_regclass('pg_temp.inventory_sum_tmp') IS NOT NULL THEN DROP TABLE pg_temp.inventory_sum_tmp; END IF;
    CREATE TEMP TABLE inventory_sum_tmp ON COMMIT DROP AS
    SELECT * FROM public.sales_ledger g
    WHERE (p_branch IS NULL OR g.branch_id = p_branch) AND NOT g.is_inter_branch
      AND g.sold_at >= public.sales_day_start(v_from) AND g.sold_at < public.sales_day_start(v_to + 1);

    -- The top 5 by sales and by profit, grouped as top_sellers() groups (the stock item, else the name).
    WITH items AS (
        SELECT g.inventory_id,
               (array_agg(g.item_name ORDER BY g.sold_at DESC))[1] AS item_name,
               (array_agg(g.main_category_id ORDER BY g.sold_at DESC))[1] AS main_category_id,
               (array_agg(g.brand_id ORDER BY g.sold_at DESC))[1] AS brand_id,
               bool_or(g.is_service) AS is_service,
               sum(g.qty) AS qty, sum(g.total) AS sales, sum(g.cost_iqd) AS cost_iqd, sum(g.cost_usd) AS cost_usd,
               sum(g.profit_iqd) AS profit_iqd, count(*) FILTER (WHERE g.profit_iqd IS NULL) AS unpriced_profit_lines,
               count(*) AS lines, max(g.sold_at) AS last_sold_at
        FROM inventory_sum_tmp g
        GROUP BY COALESCE(g.inventory_id::text, 'name:' || btrim(public.inventory_norm(g.item_name))), g.inventory_id
    ), tot AS (SELECT NULLIF(sum(sales), 0) AS s FROM items),
    j AS (
        SELECT i.sales, i.profit_iqd, i.item_name, jsonb_build_object(
            'inventory_id', i.inventory_id, 'item_name', i.item_name, 'main_category_id', i.main_category_id,
            'brand_id', i.brand_id, 'is_service', i.is_service, 'qty', i.qty, 'sales', i.sales,
            'cost_iqd', i.cost_iqd, 'cost_usd', i.cost_usd, 'profit_iqd', i.profit_iqd,
            'unpriced_profit_lines', i.unpriced_profit_lines, 'lines', i.lines, 'last_sold_at', i.last_sold_at,
            'share_pct', round(100 * i.sales / (SELECT s FROM tot), 2)) AS o
        FROM items i
    )
    SELECT (SELECT COALESCE(jsonb_agg(o ORDER BY sales DESC, item_name), '[]') FROM (SELECT * FROM j ORDER BY sales DESC, item_name LIMIT 5) a),
           (SELECT COALESCE(jsonb_agg(o ORDER BY profit_iqd DESC, sales DESC, item_name), '[]')
              FROM (SELECT * FROM j WHERE profit_iqd IS NOT NULL ORDER BY profit_iqd DESC, sales DESC, item_name LIMIT 5) b)
    INTO v_top, v_profit;

    -- Each category's share of the period's sales.
    WITH g AS (SELECT g.main_category_id AS id, sum(g.total) AS sales FROM inventory_sum_tmp g GROUP BY 1),
    t AS (SELECT NULLIF(sum(sales), 0) AS s FROM g)
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'name', COALESCE(c.name, 'غير مصنف'), 'sales', g.sales,
                                                 'pct', round(100 * g.sales / t.s, 1)) ORDER BY g.sales DESC), '[]')
    INTO v_share FROM g CROSS JOIN t LEFT JOIN public.product_categories c ON c.id = g.id;

    -- The last 12 months of the snapshot (all branches added up, or one).
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'month', x.month, 'items_in_stock', x.items, 'stagnant_items', x.stagnant,
               'stagnant_pct', round(100.0 * x.stagnant / NULLIF(x.items, 0), 1),
               'stagnant_value_iqd', x.sv_iqd, 'stagnant_value_usd', x.sv_usd,
               'stock_value_iqd', x.v_iqd, 'stock_value_usd', x.v_usd, 'approx', x.approx) ORDER BY x.month), '[]')
    INTO v_monthly
    FROM (SELECT s.month, sum(s.items_in_stock) AS items, sum(s.stagnant_items) AS stagnant,
                 sum(s.stagnant_value_iqd) AS sv_iqd, sum(s.stagnant_value_usd) AS sv_usd,
                 sum(s.stock_value_iqd) AS v_iqd, sum(s.stock_value_usd) AS v_usd, bool_or(s.approx) AS approx
          FROM public.inventory_monthly_snapshot s
          WHERE (p_branch IS NULL OR s.branch_id = p_branch)
            AND s.month >= (date_trunc('month', v_to) - INTERVAL '12 months')::date
          GROUP BY s.month) x;

    RETURN v_stock || jsonb_build_object(
        'negative_items', v_neg, 'stagnant_days', 30,
        'period_from', v_from, 'period_to', v_to,
        'sales_total', COALESCE((SELECT sum((e ->> 'sales')::numeric) FROM jsonb_array_elements(v_share) e), 0),
        'top_sellers', v_top, 'top_profit', v_profit,
        'best_item', v_profit -> 0,
        'sales_share', v_share, 'stagnant_monthly', v_monthly);
END $$;

-- The drill-down: one level per call, opened as the user clicks.
--   p_metric: stock_value | stock_items | stagnant_value | stagnant_items | sales | profit | qty
--   p_level:  category | brand (of p_category) | item (of p_category and p_brand)
--   «غير مصنف» / «بدون براند» come back with the nil uuid as their id, and are asked for with it.
-- Rows: id, name, value_iqd, value_usd, count, pct_iqd / pct_usd / pct_count (the row ÷ the level's
-- total, per currency), largest first. Items also: stock (الرصيد) and unit, sold_qty in the period
-- (base unit), last_sold_at (ever), unpriced (sales lines with no dinar profit).
-- Stock metrics count items; sales metrics count lines and are dinars only (value_usd 0).
CREATE OR REPLACE FUNCTION public.inventory_breakdown(
    p_metric TEXT, p_branch UUID DEFAULT NULL, p_level TEXT DEFAULT 'category',
    p_category UUID DEFAULT NULL, p_brand UUID DEFAULT NULL, p_days INTEGER DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    nil CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF p_metric NOT IN ('stock_value', 'stock_items', 'stagnant_value', 'stagnant_items', 'sales', 'profit', 'qty') THEN
        RAISE EXCEPTION 'p_metric: stock_value / stock_items / stagnant_value / stagnant_items / sales / profit / qty' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_level NOT IN ('category', 'brand', 'item') THEN
        RAISE EXCEPTION 'p_level: category / brand / item' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- The rows of the metric, one per item (stock) or per sold line (sales).
    IF to_regclass('pg_temp.inventory_bd_tmp') IS NOT NULL THEN DROP TABLE pg_temp.inventory_bd_tmp; END IF;
    CREATE TEMP TABLE inventory_bd_tmp (cat UUID, brand UUID, key TEXT, inventory_id UUID, name TEXT,
                                        value_iqd NUMERIC, value_usd NUMERIC, cnt INTEGER, unpriced INTEGER, sold_at TIMESTAMPTZ) ON COMMIT DROP;
    IF p_metric IN ('stock_value', 'stock_items', 'stagnant_value', 'stagnant_items') THEN
        INSERT INTO inventory_bd_tmp
        SELECT s.main_category_id, s.brand_id, s.inventory_id::text, s.inventory_id, s.item_name,
               s.value_iqd, s.value_usd, 1, CASE WHEN s.priced THEN 0 ELSE 1 END, NULL
        FROM public.inventory_stock_state(now(), 30) s
        WHERE (p_branch IS NULL OR s.branch_id = p_branch)
          AND (p_metric IN ('stock_value', 'stock_items') OR s.stagnant);
    ELSE
        INSERT INTO inventory_bd_tmp
        SELECT g.main_category_id, g.brand_id,
               COALESCE(g.inventory_id::text, 'name:' || btrim(public.inventory_norm(g.item_name))), g.inventory_id, g.item_name,
               CASE p_metric WHEN 'sales' THEN g.total WHEN 'profit' THEN g.profit_iqd ELSE g.qty END, 0,
               1, CASE WHEN g.profit_iqd IS NULL THEN 1 ELSE 0 END, g.sold_at
        FROM public.sales_ledger g
        WHERE (p_branch IS NULL OR g.branch_id = p_branch) AND NOT g.is_inter_branch
          AND g.sold_at >= public.sales_day_start(v_from) AND g.sold_at < public.sales_day_start(v_to + 1);
    END IF;

    WITH f AS (
        SELECT * FROM inventory_bd_tmp
        WHERE (p_level = 'category' OR COALESCE(cat, nil) = COALESCE(p_category, nil))
          AND (p_level <> 'item' OR COALESCE(brand, nil) = COALESCE(p_brand, nil))
    ), grp AS (
        SELECT CASE p_level WHEN 'category' THEN COALESCE(cat, nil)::text WHEN 'brand' THEN COALESCE(brand, nil)::text ELSE key END AS id,
               (array_agg(inventory_id) FILTER (WHERE inventory_id IS NOT NULL))[1] AS inventory_id,
               (array_agg(name ORDER BY sold_at DESC NULLS LAST))[1] AS item_name,
               COALESCE(sum(value_iqd), 0) AS value_iqd, COALESCE(sum(value_usd), 0) AS value_usd,
               sum(cnt)::int AS cnt, sum(unpriced)::int AS unpriced, max(sold_at) AS last_in_period
        FROM f GROUP BY 1
    ), tot AS (SELECT NULLIF(sum(value_iqd), 0) AS t_iqd, NULLIF(sum(value_usd), 0) AS t_usd, NULLIF(sum(cnt), 0) AS t_cnt FROM grp),
    -- Items: their stock and unit (when linked), what sold in the period and the last sale ever.
    extra AS (
        SELECT g.id, i.quantity AS stock, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), '')) AS unit
        FROM grp g LEFT JOIN public.inventory i ON i.id = g.inventory_id
        WHERE p_level = 'item'
    ), sold AS (
        SELECT l.inventory_id, sum(l.qty) FILTER (WHERE l.sold_at >= public.sales_day_start(v_from) AND NOT l.is_inter_branch) AS sold_qty,
               max(l.sold_at) AS last_sold_at
        FROM public.sales_ledger l
        -- inventory_id IS NOT NULL first: it drops the ledger's labour part (no item) from the read.
        WHERE p_level = 'item' AND l.inventory_id IS NOT NULL
          AND l.inventory_id IN (SELECT inventory_id FROM grp WHERE inventory_id IS NOT NULL)
          AND (p_branch IS NULL OR l.branch_id = p_branch)
        GROUP BY 1
    )
    SELECT jsonb_build_object(
        'metric', p_metric, 'level', p_level, 'period_from', v_from, 'period_to', v_to,
        'total_iqd', COALESCE((SELECT t_iqd FROM tot), 0), 'total_usd', COALESCE((SELECT t_usd FROM tot), 0),
        'total_count', COALESCE((SELECT t_cnt FROM tot), 0),
        'rows', COALESCE(jsonb_agg(jsonb_build_object(
            'id', g.id,
            'name', CASE p_level WHEN 'category' THEN COALESCE(c.name, 'غير مصنف')
                                 WHEN 'brand' THEN COALESCE(b.name, 'بدون براند') ELSE g.item_name END,
            'value_iqd', g.value_iqd, 'value_usd', g.value_usd, 'count', g.cnt, 'unpriced', g.unpriced,
            'pct_iqd', round(100 * g.value_iqd / (SELECT t_iqd FROM tot), 1),
            'pct_usd', round(100 * g.value_usd / (SELECT t_usd FROM tot), 1),
            'pct_count', round(100.0 * g.cnt / (SELECT t_cnt FROM tot), 1),
            'inventory_id', CASE WHEN p_level = 'item' THEN g.inventory_id END, 'stock', e.stock, 'unit', e.unit,
            'sold_qty', s.sold_qty, 'last_sold_at', COALESCE(s.last_sold_at, g.last_in_period))
            ORDER BY CASE WHEN p_metric IN ('stock_items', 'stagnant_items') THEN g.cnt::numeric ELSE g.value_iqd END DESC,
                     g.value_usd DESC, g.cnt DESC, g.item_name), '[]'))
    INTO v_out
    FROM grp g
    LEFT JOIN public.product_categories c ON p_level = 'category' AND c.id::text = g.id
    LEFT JOIN public.brands b ON p_level = 'brand' AND b.id::text = g.id
    LEFT JOIN extra e ON e.id = g.id
    LEFT JOIN sold s ON s.inventory_id = g.inventory_id;
    RETURN v_out;
END $$;

-- ── 6. Grants ────────────────────────────────────────────────────────────────
-- The internal ones: only the functions above (as their owner) call them.
REVOKE ALL ON FUNCTION public.inventory_last_sales(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_stock_state(TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_snapshot_guard() FROM PUBLIC, anon, authenticated;
-- The app's (each checks Owner/Admin itself).
REVOKE ALL ON FUNCTION public.inventory_snapshot_take(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_snapshot_take(DATE) TO authenticated;
REVOKE ALL ON FUNCTION public.inventory_snapshot_fill() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_snapshot_fill() TO authenticated;
REVOKE ALL ON FUNCTION public.inventory_summary(UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_summary(UUID, INTEGER) TO authenticated;
REVOKE ALL ON FUNCTION public.inventory_breakdown(TEXT, UUID, TEXT, UUID, UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_breakdown(TEXT, UUID, TEXT, UUID, UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_period_from(INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
