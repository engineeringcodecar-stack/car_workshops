-- ════════════════════════════════════════════════════════════════════════════
-- 20261251 — «الملخص المخزني», the manager's stock features as sub-tabs (UI work, spec:
-- docs/spec_inventory_summary.md, «الملخص المخزني — التبويبات الفرعية»).
--   1. inventory_summary(), inventory_breakdown(): stagnant now follows the tab's period button
--      (p_days) instead of a fixed 30, so the whole tab has one stagnant number (owner, 2026-12-20:
--      «عندها رصيد وما انباعت N يوم», N = 30 by default). inventory_breakdown() also counts the
--      quantities in the item's own unit (inventory_ledger_base_qty): a Murabba line in «لتر» of an
--      item kept in «كارتون» was added as cartons. Otherwise as in 20261249.
--   2. inventory_ledger_base_qty(): a ledger line's quantity in the item's own unit.
--   3. inventory_insights(p_days): every stock item with its period sales, last sale, 365-day sales
--      and last count, for the six sub-tabs.
--   4. inventory_item_detail(p_id): one item's screen.
-- Reads only: no table, column or row is changed. Owner and Admin only. Safe to run twice.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. One stagnant definition: the period's days ───────────────────────────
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
    FROM public.inventory_stock_state(now(), GREATEST(COALESCE(p_days, 30), 1)) WHERE p_branch IS NULL OR branch_id = p_branch;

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
        'negative_items', v_neg, 'stagnant_days', GREATEST(COALESCE(p_days, 30), 1),
        'period_from', v_from, 'period_to', v_to,
        'sales_total', COALESCE((SELECT sum((e ->> 'sales')::numeric) FROM jsonb_array_elements(v_share) e), 0),
        'top_sellers', v_top, 'top_profit', v_profit,
        'best_item', v_profit -> 0,
        'sales_share', v_share, 'stagnant_monthly', v_monthly);
END $$;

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
        FROM public.inventory_stock_state(now(), GREATEST(COALESCE(p_days, 30), 1)) s
        WHERE (p_branch IS NULL OR s.branch_id = p_branch)
          AND (p_metric IN ('stock_value', 'stock_items') OR s.stagnant);
    ELSE
        INSERT INTO inventory_bd_tmp
        SELECT g.main_category_id, g.brand_id,
               COALESCE(g.inventory_id::text, 'name:' || btrim(public.inventory_norm(g.item_name))), g.inventory_id, g.item_name,
               CASE p_metric WHEN 'sales' THEN g.total WHEN 'profit' THEN g.profit_iqd
                             ELSE CASE WHEN i.id IS NULL THEN g.qty ELSE public.inventory_ledger_base_qty(i, g.qty, g.unit) END END, 0,
               1, CASE WHEN g.profit_iqd IS NULL THEN 1 ELSE 0 END, g.sold_at
        FROM public.sales_ledger g
        LEFT JOIN public.inventory i ON p_metric = 'qty' AND i.id = g.inventory_id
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
        SELECT l.inventory_id, sum(public.inventory_ledger_base_qty(i, l.qty, l.unit)) FILTER (WHERE l.sold_at >= public.sales_day_start(v_from) AND NOT l.is_inter_branch) AS sold_qty,
               max(l.sold_at) AS last_sold_at
        FROM public.sales_ledger l
        JOIN public.inventory i ON i.id = l.inventory_id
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

-- ── 2. A ledger line's quantity in the item's own unit ───────────────────────
-- The system's lines are already in it; a Murabba line keeps the unit it was sold in. NULL: the
-- item has no such package (the line counts in money, not in quantity).
CREATE OR REPLACE FUNCTION public.inventory_ledger_base_qty(item public.inventory, p_qty NUMERIC, p_unit TEXT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN NULLIF(btrim(p_unit), '') IS NULL
                  OR btrim(p_unit) = COALESCE(NULLIF(btrim(item.base_unit), ''), NULLIF(btrim(item.unit1), ''), 'قطعة')
                THEN p_qty
                ELSE p_qty * public.inventory_stock_per_package(item, p_unit) END
$$;

-- ── 3. Everything the tab's sub-tabs work from: inventory_insights ───────────
-- One row (a compact array) per stock item of every branch (not a service), so the screen can work
-- out the six sub-tabs, the transfer suggestions between branches and the count sheet without
-- asking again. Fields, in order:
--   0 id, 1 branch_id, 2 name, 3 item_code, 4 murabba_id, 5 base_unit,
--   6 main_category_id, 7 brand_id, 8 supplier, 9 store, 10 location, 11 quantity, 12 min_quantity,
--   13 sell_price (NULL without inventory.price_sell), 14 unit cost (inventory_unit_cost; NULL without
--   inventory.price_purchase), 15 currency (IQD | USD), 16 created_at (Baghdad date),
--   17 qty sold in the period (base unit), 18 sales in the period (IQD), 19 profit in the period (IQD;
--   NULL without inventory.price_purchase), 20 period lines without a dinar profit,
--   21 last sale (Baghdad date, ever; inter-branch sales count: the item did move),
--   22 sales of the last 365 days (IQD, for ABC), 23 last count («استيراد رصيد», Baghdad date),
--   24 stagnant (exactly as inventory_stock_state: stock, created more than p_days ago, no sale in
--   the last p_days), 25 period lines whose unit could not be turned into the item's unit,
--   26 unit1, 27 unit2, 28 unit3, 29 unit1_to_unit2, 30 unit2_to_unit3 (the packages, so the screen
--   shows a stock the way the inventory page does: «2 كارتون و 3 لتر»).
-- Quantities are in the item's own unit: a Murabba line sold in another package («لتر» of an item
-- kept in «كارتون») is converted with inventory_stock_per_package (inventory_ledger_base_qty);
-- a line whose unit the item does not have is left out of the quantity and counted in 25.
-- Sales: sales_ledger, without inter-branch sales, over the same p_days as the summary's cards.
-- Owner and Admin only (inventory_require_manager).
CREATE OR REPLACE FUNCTION public.inventory_insights(p_days INTEGER DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_days INTEGER := GREATEST(COALESCE(p_days, 30), 1);
    v_from TIMESTAMPTZ := public.sales_day_start(public.inventory_period_from(v_days));
    v_sell BOOLEAN; v_money BOOLEAN;
BEGIN
    PERFORM public.inventory_require_manager();
    v_sell := public.has_permission('inventory.price_sell');
    v_money := public.has_permission('inventory.price_purchase');
    RETURN jsonb_build_object(
        'days', v_days,
        'period_from', public.inventory_period_from(v_days),
        'sell', v_sell, 'money', v_money,
        'ledger_from', (SELECT (min(sold_at) AT TIME ZONE 'Asia/Baghdad')::date FROM public.sales_ledger),
        'categories', (SELECT COALESCE(jsonb_agg(jsonb_build_array(id, name, is_service) ORDER BY sort, name), '[]') FROM public.product_categories),
        'brands', (SELECT COALESCE(jsonb_agg(jsonb_build_array(id, name) ORDER BY name), '[]') FROM public.brands),
        'items', (
            -- يجمع حسب (المادة، وحدة البيع) أولاً ثم يحوّل للوحدة الأساسية مرة وحدة لكل مجموعة: أسرع بكثير من تحويل كل سطر.
            WITH gu AS (
                SELECT g.inventory_id, g.unit,
                       sum(g.qty) FILTER (WHERE g.sold_at >= v_from AND NOT g.is_inter_branch) AS pq,
                       count(*) FILTER (WHERE g.sold_at >= v_from AND NOT g.is_inter_branch) AS pn,
                       sum(g.total) FILTER (WHERE g.sold_at >= v_from AND NOT g.is_inter_branch) AS ps,
                       sum(g.profit_iqd) FILTER (WHERE g.sold_at >= v_from AND NOT g.is_inter_branch) AS pp,
                       count(*) FILTER (WHERE g.sold_at >= v_from AND NOT g.is_inter_branch AND g.profit_iqd IS NULL) AS pu,
                       sum(g.total) FILTER (WHERE NOT g.is_inter_branch AND g.sold_at >= now() - interval '365 days') AS y
                FROM public.sales_ledger g
                WHERE g.inventory_id IS NOT NULL AND g.sold_at >= LEAST(v_from, now() - interval '365 days')
                GROUP BY 1, 2),
            s AS (
                SELECT gu.inventory_id, sum(u.bq) AS pq,
                       COALESCE(sum(gu.pn) FILTER (WHERE u.bq IS NULL AND gu.pq IS NOT NULL), 0) AS px,
                       sum(gu.ps) AS ps, sum(gu.pp) AS pp, sum(gu.pu) AS pu, sum(gu.y) AS y
                FROM gu JOIN public.inventory i ON i.id = gu.inventory_id
                CROSS JOIN LATERAL (SELECT public.inventory_ledger_base_qty(i, gu.pq, gu.unit) AS bq) u
                GROUP BY 1),
            l AS (SELECT * FROM public.inventory_last_sales(NULL)),
            c AS (SELECT t.inventory_id, max(t.created_at) AS at FROM public.inventory_transactions t
                  WHERE t.transaction_type = 'استيراد رصيد' AND t.inventory_id IS NOT NULL GROUP BY 1)
            SELECT COALESCE(jsonb_agg(jsonb_build_array(
                i.id, i.branch_id, i.name, NULLIF(btrim(i.item_code), ''), NULLIF(btrim(i.murabba_id), ''),
                NULLIF(btrim(i.base_unit), ''),
                i.main_category_id, i.brand_id, NULLIF(btrim(i.supplier), ''), NULLIF(btrim(i.store), ''), NULLIF(btrim(i.location), ''),
                i.quantity, i.min_quantity,
                CASE WHEN v_sell THEN i.sell_price END,
                CASE WHEN v_money THEN public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) END,
                CASE WHEN upper(btrim(COALESCE(i.purchase_currency, ''))) = 'USD' THEN 'USD' ELSE 'IQD' END,
                (i.created_at AT TIME ZONE 'Asia/Baghdad')::date,
                round(COALESCE(s.pq, 0), 3), round(COALESCE(s.ps, 0)), CASE WHEN v_money THEN round(COALESCE(s.pp, 0)) END, COALESCE(s.pu, 0),
                (l.last_sold_at AT TIME ZONE 'Asia/Baghdad')::date, round(COALESCE(s.y, 0)),
                (c.at AT TIME ZONE 'Asia/Baghdad')::date,
                i.quantity > 0 AND COALESCE(i.created_at < now() - make_interval(days => v_days), TRUE)
                    AND (l.last_sold_at IS NULL OR l.last_sold_at < now() - make_interval(days => v_days)),
                COALESCE(s.px, 0),
                NULLIF(btrim(i.unit1), ''), NULLIF(btrim(i.unit2), ''), NULLIF(btrim(i.unit3), ''), i.unit1_to_unit2, i.unit2_to_unit3)), '[]')
            FROM public.inventory i
            LEFT JOIN public.product_categories pc ON pc.id = i.main_category_id
            LEFT JOIN s ON s.inventory_id = i.id
            LEFT JOIN l ON l.inventory_id = i.id
            LEFT JOIN c ON c.inventory_id = i.id
            WHERE NOT COALESCE(pc.is_service, FALSE)));
END $$;

-- ── 4. One item's screen: inventory_item_detail ──────────────────────────────
-- The item (prices only with their permission), the same item in every branch (same
-- inventory_norm name: stock, unit, last sale), its sales month by month over the last 12 months
-- (this row, without inter-branch sales; [month, qty in the item's unit, sales, profit, lines, lines
-- whose unit could not be converted]) and its last 80 stock movements.
CREATE OR REPLACE FUNCTION public.inventory_item_detail(p_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    it public.inventory%ROWTYPE;
    v_sell BOOLEAN; v_money BOOLEAN;
    v_start DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Baghdad'))::date - interval '11 months';
BEGIN
    PERFORM public.inventory_require_manager();
    SELECT * INTO it FROM public.inventory WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'المادة غير موجودة.'; END IF;
    v_sell := public.has_permission('inventory.price_sell');
    v_money := public.has_permission('inventory.price_purchase');
    RETURN jsonb_build_object(
        'sell', v_sell, 'money', v_money,
        'item', jsonb_build_object(
            'id', it.id, 'branch_id', it.branch_id, 'name', it.name, 'item_code', it.item_code, 'murabba_id', it.murabba_id,
            'unit', COALESCE(NULLIF(btrim(it.base_unit), ''), NULLIF(btrim(it.unit1), '')), 'base_unit', it.base_unit,
            'unit1', it.unit1, 'unit2', it.unit2, 'unit3', it.unit3, 'unit1_to_unit2', it.unit1_to_unit2, 'unit2_to_unit3', it.unit2_to_unit3,
            'main_category_id', it.main_category_id, 'brand_id', it.brand_id, 'supplier', it.supplier, 'store', it.store, 'location', it.location,
            'quantity', it.quantity, 'min_quantity', it.min_quantity, 'created_at', it.created_at,
            'currency', CASE WHEN upper(btrim(COALESCE(it.purchase_currency, ''))) = 'USD' THEN 'USD' ELSE 'IQD' END,
            'sell_price', CASE WHEN v_sell THEN it.sell_price END,
            'special_price', CASE WHEN v_sell THEN it.special_price END,
            'price_wholesale', CASE WHEN v_sell THEN it.price_wholesale END,
            'purchase_price', CASE WHEN v_money THEN it.purchase_price END,
            'last_purchase_price', CASE WHEN v_money THEN it.last_purchase_price END,
            'unit_cost', CASE WHEN v_money THEN public.inventory_unit_cost(it.purchase_price, it.last_purchase_price) END),
        'branches', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'id', o.id, 'branch_id', o.branch_id, 'quantity', o.quantity, 'min_quantity', o.min_quantity,
                'unit', COALESCE(NULLIF(btrim(o.base_unit), ''), NULLIF(btrim(o.unit1), '')),
                'base_unit', o.base_unit, 'unit1', o.unit1, 'unit2', o.unit2, 'unit3', o.unit3,
                'unit1_to_unit2', o.unit1_to_unit2, 'unit2_to_unit3', o.unit2_to_unit3,
                'last_sold', (ls.last_sold_at AT TIME ZONE 'Asia/Baghdad')::date) ORDER BY o.quantity DESC), '[]')
            FROM public.inventory o LEFT JOIN public.inventory_last_sales(NULL) ls ON ls.inventory_id = o.id
            WHERE public.inventory_norm(o.name) = public.inventory_norm(it.name)),
        'monthly', (SELECT COALESCE(jsonb_agg(jsonb_build_array(m.month, COALESCE(x.q, 0), COALESCE(x.t, 0), x.p, COALESCE(x.n, 0), COALESCE(x.x, 0)) ORDER BY m.month), '[]')
            FROM generate_series(v_start, v_start + interval '11 months', interval '1 month') AS m(month)
            LEFT JOIN (SELECT date_trunc('month', g.sold_at AT TIME ZONE 'Asia/Baghdad')::date AS mo,
                              round(sum(public.inventory_ledger_base_qty(it, g.qty, g.unit)), 3) AS q, round(sum(g.total)) AS t,
                              count(*) FILTER (WHERE public.inventory_ledger_base_qty(it, g.qty, g.unit) IS NULL) AS x,
                              CASE WHEN v_money THEN round(sum(g.profit_iqd)) END AS p, count(*) AS n
                       FROM public.sales_ledger g
                       WHERE g.inventory_id = it.id AND NOT g.is_inter_branch AND g.sold_at >= public.sales_day_start(v_start)
                       GROUP BY 1) x ON x.mo = m.month::date),
        'moves', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'at', t.created_at, 'type', t.transaction_type, 'change', t.quantity_changed,
                'before', t.quantity_before, 'after', t.quantity_after, 'user', t.user_name) ORDER BY t.created_at DESC), '[]')
            FROM (SELECT * FROM public.inventory_transactions WHERE inventory_id = it.id ORDER BY created_at DESC LIMIT 80) t));
END $$;

GRANT EXECUTE ON FUNCTION public.inventory_ledger_base_qty(public.inventory, NUMERIC, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.inventory_insights(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_insights(INTEGER) TO authenticated;
REVOKE ALL ON FUNCTION public.inventory_item_detail(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_item_detail(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
