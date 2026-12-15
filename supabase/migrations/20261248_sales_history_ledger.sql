-- ════════════════════════════════════════════════════════════════════════════
-- 20261248 — Inventory summary, phase 2 (Migration B): the Murabba sales history,
-- one ledger of every sold line, and the functions behind «كشف مبيعات» / «الأكثر مبيعاً».
-- Spec: docs/spec_inventory_summary.md, section 2 (and the calculation rules in section 5).
--
--   • sales_history (one row per Murabba line) and sales_history_invoices (one per invoice; the
--     discount lives here only). Selling prices are always dinars; the buying price keeps its own
--     currency (buy_currency) and is never converted: cost_iqd / cost_usd are generated columns.
--   • is_inter_branch: set by a trigger from the customer («فرع …» / «هندسة السيارات فرع …»),
--     with sales_is_inter_branch(), the same test the ledger uses for work orders.
--   • goal_settings.sales_cutover (default 2026-12-01): before it the ledger reads the Murabba
--     history, from it the system. Nothing else in this file carries a date.
--   • sales_ledger (view): Murabba lines + inventory_sale_lines + the order lines that took nothing
--     from stock (labour, materials named without a stock link, direct sales with no stock line).
--   • sales_statement(), top_sellers(): Owner and Admin. sales_import_batch(): the import.
--
-- Money rule (owner, fixed): no exchange rate and no conversion. cost_iqd and cost_usd are kept
-- apart and never added; profit_iqd exists only when the cost is in dinars (or 0, for services),
-- otherwise it is NULL and counted as «ربح غير محسوب». Every total comes back as *_iqd and *_usd.
--
-- Changes no existing function or table but goal_settings (one new column). Safe to run twice.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Helpers ───────────────────────────────────────────────────────────────
-- An inter-branch sale: the customer is another branch, «فرع الكراج» or «هندسة السيارات فرع القطاع»
-- (regex ^\s*(هندسة السيارات\s+)?فرع\s, on the inventory_norm() form: ة → ه, spaces collapsed).
CREATE OR REPLACE FUNCTION public.sales_is_inter_branch(p_customer TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(public.inventory_norm(p_customer) ~ '^ (هندسه السيارات )?فرع ', FALSE)
$$;
GRANT EXECUTE ON FUNCTION public.sales_is_inter_branch(TEXT) TO authenticated;

-- Owner or Admin, as a test (for RLS): the same people inventory_require_manager() lets through.
CREATE OR REPLACE FUNCTION public.sales_is_manager()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT (public.goal_me()).role::text IN ('Owner', 'Admin')), FALSE)
$$;
REVOKE ALL ON FUNCTION public.sales_is_manager() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sales_is_manager() TO authenticated;

-- A number from a work-order JSON field («72,000» and «72000» both read 72000; anything else 0).
CREATE OR REPLACE FUNCTION public.sales_num(v TEXT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(NULLIF(regexp_replace(COALESCE(v, ''), '[^0-9.]', '', 'g'), '')::numeric, 0)
$$;

-- ── 2. The cutover ───────────────────────────────────────────────────────────
ALTER TABLE public.goal_settings ADD COLUMN IF NOT EXISTS sales_cutover DATE NOT NULL DEFAULT '2026-12-01';

-- The first instant of the cutover day in Baghdad. NULL only if goal_settings has no row.
CREATE OR REPLACE FUNCTION public.sales_cutover_at()
RETURNS TIMESTAMPTZ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT (s.sales_cutover::timestamp AT TIME ZONE 'Asia/Baghdad') FROM public.goal_settings s WHERE s.id
$$;
REVOKE ALL ON FUNCTION public.sales_cutover_at() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sales_cutover_at() TO authenticated;

-- ── 3. Tables ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.sales_history (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          TEXT NOT NULL DEFAULT 'murabba',
    branch_id       UUID NOT NULL REFERENCES public.branches(id),
    sold_at         TIMESTAMPTZ NOT NULL,
    invoice_no      TEXT NOT NULL,
    line_no         INTEGER NOT NULL,
    customer        TEXT,
    item_name       TEXT NOT NULL,
    inventory_id    UUID REFERENCES public.inventory(id) ON DELETE SET NULL,
    qty             NUMERIC NOT NULL,
    unit            TEXT,
    sell_price      NUMERIC,                         -- dinars
    buy_price       NUMERIC,                         -- in buy_currency, never converted
    buy_currency    TEXT NOT NULL DEFAULT 'IQD' CHECK (buy_currency IN ('IQD', 'USD')),
    total           NUMERIC NOT NULL,                -- dinars
    cost_iqd        NUMERIC GENERATED ALWAYS AS (CASE WHEN buy_currency = 'IQD' THEN qty * buy_price ELSE 0 END) STORED,
    cost_usd        NUMERIC GENERATED ALWAYS AS (CASE WHEN buy_currency = 'USD' THEN qty * buy_price ELSE 0 END) STORED,
    is_inter_branch BOOLEAN NOT NULL DEFAULT FALSE,  -- set by the trigger from customer
    -- The name's category and brand, worked out once on insert (inventory_guess_*), so the ledger
    -- does not run the name rules on every read. Used only when inventory_id is empty.
    guess_category_id UUID REFERENCES public.product_categories(id) ON DELETE SET NULL,
    guess_brand_id    UUID REFERENCES public.brands(id) ON DELETE SET NULL,
    imported_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sales_history_line_key UNIQUE (source, branch_id, invoice_no, line_no)
);
CREATE INDEX IF NOT EXISTS sales_history_branch_sold_idx ON public.sales_history (branch_id, sold_at);
CREATE INDEX IF NOT EXISTS sales_history_inventory_sold_idx ON public.sales_history (inventory_id, sold_at);

CREATE TABLE IF NOT EXISTS public.sales_history_invoices (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          TEXT NOT NULL DEFAULT 'murabba',
    branch_id       UUID NOT NULL REFERENCES public.branches(id),
    invoice_no      TEXT NOT NULL,
    sold_at         TIMESTAMPTZ NOT NULL,
    customer        TEXT,
    total           NUMERIC,
    discount        NUMERIC NOT NULL DEFAULT 0,
    paid            NUMERIC,
    remaining       NUMERIC,
    is_inter_branch BOOLEAN NOT NULL DEFAULT FALSE,  -- set by the trigger from customer
    imported_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sales_history_invoices_key UNIQUE (source, branch_id, invoice_no)
);
CREATE INDEX IF NOT EXISTS sales_history_invoices_branch_sold_idx ON public.sales_history_invoices (branch_id, sold_at);

-- is_inter_branch always follows the customer; on sales_history also the name's category/brand.
CREATE OR REPLACE FUNCTION public.sales_history_fill()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    NEW.is_inter_branch := public.sales_is_inter_branch(NEW.customer);
    IF TG_TABLE_NAME = 'sales_history' THEN   -- nested: the invoices table has no item_name
        IF TG_OP = 'INSERT' OR NEW.item_name IS DISTINCT FROM OLD.item_name THEN
            NEW.guess_category_id := (SELECT c.id FROM public.product_categories c WHERE c.name = public.inventory_guess_category(NEW.item_name));
            NEW.guess_brand_id := public.inventory_guess_brand(NULL, NEW.item_name);
        END IF;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS sales_history_fill ON public.sales_history;
CREATE TRIGGER sales_history_fill BEFORE INSERT OR UPDATE ON public.sales_history
    FOR EACH ROW EXECUTE FUNCTION public.sales_history_fill();
DROP TRIGGER IF EXISTS sales_history_invoices_fill ON public.sales_history_invoices;
CREATE TRIGGER sales_history_invoices_fill BEFORE INSERT OR UPDATE ON public.sales_history_invoices
    FOR EACH ROW EXECUTE FUNCTION public.sales_history_fill();

-- Read: Owner and Admin. No direct writes (sales_import_batch only).
ALTER TABLE public.sales_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_history_invoices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sales_history_read ON public.sales_history;
CREATE POLICY sales_history_read ON public.sales_history FOR SELECT TO authenticated USING ((SELECT public.sales_is_manager()));
DROP POLICY IF EXISTS sales_history_invoices_read ON public.sales_history_invoices;
CREATE POLICY sales_history_invoices_read ON public.sales_history_invoices FOR SELECT TO authenticated USING ((SELECT public.sales_is_manager()));
REVOKE ALL ON public.sales_history, public.sales_history_invoices FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sales_history, public.sales_history_invoices FROM authenticated;
GRANT SELECT ON public.sales_history, public.sales_history_invoices TO authenticated;

-- ── 4. A work order's labour lines (part «ج» of the ledger) ──────────────────
-- Does this service row carry a stock material? The same test work_order_stock_lines() (20261130)
-- uses to write inventory_sale_lines: a stock entry with an inventory id whose material is still
-- on the row. Such a service is sold through inventory_sale_lines, so the ledger skips it here.
CREATE OR REPLACE FUNCTION public.sales_service_has_stock(s JSONB)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(s -> 'stock') = 'object' THEN s -> 'stock' ELSE '{}'::jsonb END) l
        WHERE jsonb_typeof(l.value) = 'object'
          AND COALESCE(l.value ->> 'inventory_id', '') ~ '^[0-9a-fA-F-]{36}$'
          AND COALESCE(btrim(s -> 'details' ->> l.key), '') <> '')
$$;

-- The material a service row names, as the order's card shows it (materialsOf() in
-- RequestedServices.tsx): its products (prod_*), else its brand, else its type. NULL = none.
CREATE OR REPLACE FUNCTION public.sales_service_material(s JSONB)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(
        (SELECT NULLIF(string_agg(btrim(d.value), ' + ' ORDER BY d.key), '')
         FROM jsonb_each_text(CASE WHEN jsonb_typeof(s -> 'details') = 'object' THEN s -> 'details' ELSE '{}'::jsonb END) d
         WHERE d.key LIKE 'prod\_%' AND btrim(COALESCE(d.value, '')) <> ''),
        NULLIF(btrim(s -> 'details' ->> 'brand'), ''),
        NULLIF(btrim(s -> 'details' ->> 'type'), ''))
$$;

-- The priced lines of a finished work order that took nothing from stock:
--   • services.<key> with a price and no stock material (sales_service_has_stock);
--   • customServices that are not kind 'stock' (those are inventory_sale_lines);
--   • lines the floor appended after selected_services[0] (name + price).
-- Free checks and «جيد» rows have no price and drop out.
-- material: what a services.<key> row names without a stock link (an oil written by hand, or any
-- order before stock deduction began), NULL for pure labour. The ledger keeps such a line as an
-- unlinked material: not a service, cost unknown.
CREATE OR REPLACE FUNCTION public.sales_labour_lines(p_selected JSONB)
RETURNS TABLE (line_no INTEGER, item_name TEXT, total NUMERIC, material TEXT)
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
    WITH arr AS (
        SELECT CASE WHEN jsonb_typeof(p_selected) = 'array' THEN p_selected
                    WHEN jsonb_typeof(p_selected) = 'object' THEN jsonb_build_array(p_selected)
                    ELSE '[]'::jsonb END AS a
    ), head AS (SELECT a -> 0 AS p FROM arr),
    l AS (
        SELECT 1 AS part, s.key AS k, public.goal_service_name(s.key) AS item_name, public.sales_num(s.value ->> 'price') AS total,
               public.sales_service_material(s.value) AS material
        FROM head, jsonb_each(CASE WHEN jsonb_typeof(head.p -> 'services') = 'object' THEN head.p -> 'services' ELSE '{}'::jsonb END) s
        WHERE jsonb_typeof(s.value) = 'object' AND NOT public.sales_service_has_stock(s.value)
        UNION ALL
        SELECT 2, lpad(c.n::text, 4, '0'), COALESCE(NULLIF(btrim(c.v ->> 'label'), ''), NULLIF(btrim(c.v ->> 'name'), ''), 'خدمة'), public.sales_num(c.v ->> 'price'), NULL::text
        FROM head, jsonb_array_elements(CASE WHEN jsonb_typeof(head.p -> 'customServices') = 'array' THEN head.p -> 'customServices' ELSE '[]'::jsonb END)
             WITH ORDINALITY c(v, n)
        WHERE jsonb_typeof(c.v) = 'object' AND COALESCE(c.v ->> 'kind', '') <> 'stock'
        UNION ALL
        SELECT 3, lpad(e.n::text, 4, '0'), COALESCE(NULLIF(btrim(e.v ->> 'name'), ''), 'خدمة'), public.sales_num(e.v ->> 'price'), NULL::text
        FROM arr, jsonb_array_elements(arr.a) WITH ORDINALITY e(v, n)
        WHERE e.n > 1 AND jsonb_typeof(e.v) = 'object'
          AND COALESCE(e.v ->> 'is_paper_v2_format', '') <> 'true' AND COALESCE(e.v ->> 'is_paper_format', '') <> 'true'
    )
    SELECT (row_number() OVER (ORDER BY part, k))::int, item_name, total, material FROM l WHERE total > 0
$$;

-- The first entry of selected_services (the order's own payload).
CREATE OR REPLACE FUNCTION public.sales_order_head(p_selected JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN jsonb_typeof(p_selected) = 'array' THEN p_selected -> 0
                WHEN jsonb_typeof(p_selected) = 'object' THEN p_selected END
$$;

-- The customer of an order: its vehicle's client, else the name a direct sale keeps in its payload
-- (selected_services[0].customerName: a direct sale has no vehicle).
CREATE OR REPLACE FUNCTION public.sales_order_customer(p_selected JSONB, p_client TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(NULLIF(btrim(p_client), ''), NULLIF(btrim(public.sales_order_head(p_selected) ->> 'customerName'), ''))
$$;

-- The day of an order is COALESCE(completed_at, created_at) everywhere below: direct sales
-- (order_type 'sale') are finished on save and never get a completed_at.

-- ── 5. The ledger ────────────────────────────────────────────────────────────
-- One row per sold line. Only the functions below read it (as their owner), so the base tables'
-- policies decide nothing here; it is not granted to authenticated.
CREATE OR REPLACE VIEW public.sales_ledger WITH (security_invoker = true) AS
WITH cut AS (SELECT public.sales_cutover_at() AS at),
svc AS (SELECT id FROM public.product_categories WHERE is_service ORDER BY sort LIMIT 1)
-- «أ» The Murabba history, before the cutover. Category and brand from the stock item when it is
-- linked, else from the name (worked out on insert, see sales_history_fill).
SELECT h.branch_id, h.sold_at, 'murabba'::text AS source, h.invoice_no, h.customer, h.inventory_id, h.item_name,
       COALESCE(i.main_category_id, h.guess_category_id) AS main_category_id,
       CASE WHEN i.id IS NOT NULL THEN i.brand_id ELSE h.guess_brand_id END AS brand_id,
       h.qty, h.unit, h.total,
       -- A service line with no buying price costs nothing (spec: services, profit = sales).
       CASE WHEN pc.is_service AND h.buy_price IS NULL THEN 0 ELSE h.cost_iqd END AS cost_iqd, h.cost_usd,
       CASE WHEN pc.is_service AND h.buy_price IS NULL THEN h.total
            WHEN h.buy_currency = 'IQD' THEN h.total - h.cost_iqd END AS profit_iqd,
       COALESCE(pc.is_service, FALSE) AS is_service, h.is_inter_branch, h.buy_currency AS cost_currency
FROM public.sales_history h
CROSS JOIN cut
LEFT JOIN public.inventory i ON i.id = h.inventory_id
LEFT JOIN public.product_categories pc ON pc.id = COALESCE(i.main_category_id, h.guess_category_id)
WHERE h.sold_at < cut.at
UNION ALL
-- «ب» Stock sold by the system (inventory_sale_lines), from the cutover. The line belongs to its
-- order's day, COALESCE(completed_at, created_at) (a line is written again when a finished order is
-- edited, so the line's own created_at can be later than the sale).
-- Quantity: stock_quantity, not quantity. quantity counts the packages on the invoice (2 «كارتون»),
-- stock_quantity the item's base unit (2 × 12 = 24 «قطعة»: inventory_stock_per_package). The
-- purchase price is per base unit, like sell_price, inventory.quantity and the cost the editor
-- asks for («سعر الشراء لكل <الوحدة الأساسية>», ItemEditor), so cost = stock_quantity × unit cost,
-- in the item's own purchase_currency.
SELECT l.branch_id, COALESCE(r.completed_at, r.created_at), 'system', r.report_number::text,
       public.sales_order_customer(r.selected_services::jsonb, cl.name), l.inventory_id, l.item_name,
       i.main_category_id, i.brand_id,
       l.stock_quantity, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), l.package_unit), l.total_price,
       CASE WHEN i.purchase_currency = 'IQD' THEN l.stock_quantity * public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) ELSE 0 END,
       CASE WHEN i.purchase_currency = 'USD' THEN l.stock_quantity * public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) ELSE 0 END,
       CASE WHEN i.purchase_currency = 'IQD' THEN l.total_price - l.stock_quantity * public.inventory_unit_cost(i.purchase_price, i.last_purchase_price) END,
       COALESCE(pc.is_service, FALSE),
       public.sales_is_inter_branch(public.sales_order_customer(r.selected_services::jsonb, cl.name)), i.purchase_currency
FROM public.inventory_sale_lines l
CROSS JOIN cut
JOIN public.inspection_reports r ON r.id = l.report_id
LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
LEFT JOIN public.clients cl ON cl.id = v.client_id
LEFT JOIN public.inventory i ON i.id = l.inventory_id
LEFT JOIN public.product_categories pc ON pc.id = i.main_category_id
WHERE COALESCE(r.completed_at, r.created_at) >= cut.at
UNION ALL
-- «ج» Finished work orders, from the cutover: the priced lines that took nothing from stock
-- (sales_labour_lines). Direct sales (order_type 'sale') are all in «ب».
--   • pure labour: category «خدمات», cost 0, profit = the price;
--   • a service naming a material with no stock link (all orders before stock deduction began,
--     2026-12-06, and any oil typed by hand since): an unlinked material, named after it, its
--     category and brand from that name, is_service false, cost unknown (cost_iqd NULL, profit NULL),
--     so it counts in the sales and in «ربح غير محسوب», never as labour.
SELECT r.branch_id, COALESCE(r.completed_at, r.created_at), 'service', r.report_number::text,
       public.sales_order_customer(r.selected_services::jsonb, cl.name), NULL::uuid,
       CASE WHEN x.material IS NULL THEN x.item_name ELSE x.item_name || ': ' || x.material END,
       CASE WHEN x.material IS NULL THEN svc.id ELSE mc.id END,
       CASE WHEN x.material IS NULL THEN NULL::uuid ELSE public.inventory_guess_brand(NULL, x.material) END,
       1::numeric, 'خدمة', x.total,
       CASE WHEN x.material IS NULL THEN 0::numeric END, 0::numeric,
       CASE WHEN x.material IS NULL THEN x.total END,
       x.material IS NULL, public.sales_is_inter_branch(public.sales_order_customer(r.selected_services::jsonb, cl.name)),
       CASE WHEN x.material IS NULL THEN 'IQD' END
FROM public.inspection_reports r
CROSS JOIN cut
LEFT JOIN svc ON TRUE
LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
LEFT JOIN public.clients cl ON cl.id = v.client_id
CROSS JOIN LATERAL public.sales_labour_lines(r.selected_services::jsonb) x
-- The material's category: from its own name, else from the service's name with it («زيت المحرك» + «Mobil 1»).
LEFT JOIN public.product_categories mc ON x.material IS NOT NULL AND mc.name =
     CASE WHEN public.inventory_guess_category(x.material) <> 'أخرى' THEN public.inventory_guess_category(x.material)
          ELSE public.inventory_guess_category(x.item_name || ' ' || x.material) END
WHERE r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= cut.at
  AND COALESCE(r.order_type::text, '') <> 'sale'
UNION ALL
-- «ج» also: finished direct sales with not one inventory_sale_lines row (mostly before stock
-- deduction began, 2026-12-06): their products (selected_services[0].products: name, qty, unit
-- price) as unlinked materials, cost and profit NULL. A sale with any stock line is all in «ب»,
-- so nothing is counted twice. Category and brand from the stock item when the product names one,
-- else from its name.
SELECT r.branch_id, COALESCE(r.completed_at, r.created_at), 'service', r.report_number::text,
       public.sales_order_customer(r.selected_services::jsonb, cl.name), i.id,
       COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), i.name, 'مادة'),
       COALESCE(i.main_category_id, gc.id),
       CASE WHEN i.id IS NOT NULL THEN i.brand_id
            ELSE public.inventory_guess_brand(NULL, COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), 'مادة')) END,
       pr.qty, COALESCE(NULLIF(btrim(pr.v ->> 'packageUnit'), ''), NULLIF(btrim(pr.v ->> 'unit'), '')), pr.qty * public.sales_num(pr.v ->> 'price'),
       CASE WHEN COALESCE(pc.is_service, FALSE) THEN 0::numeric END, 0::numeric,
       CASE WHEN COALESCE(pc.is_service, FALSE) THEN pr.qty * public.sales_num(pr.v ->> 'price') END,
       COALESCE(pc.is_service, FALSE),
       public.sales_is_inter_branch(public.sales_order_customer(r.selected_services::jsonb, cl.name)),
       CASE WHEN COALESCE(pc.is_service, FALSE) THEN 'IQD' END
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
LEFT JOIN public.product_categories gc ON i.id IS NULL
     AND gc.name = public.inventory_guess_category(COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), 'مادة'))
LEFT JOIN public.product_categories pc ON pc.id = COALESCE(i.main_category_id, gc.id)
WHERE r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= cut.at
  AND r.order_type::text = 'sale'
  AND NOT EXISTS (SELECT 1 FROM public.inventory_sale_lines sl WHERE sl.report_id = r.id);

REVOKE ALL ON public.sales_ledger FROM PUBLIC, anon, authenticated;

-- ── 6. Functions (Owner and Admin) ───────────────────────────────────────────
-- Baghdad days: p_from and p_to are both included; NULL = no bound.
CREATE OR REPLACE FUNCTION public.sales_day_start(p DATE)
RETURNS TIMESTAMPTZ LANGUAGE sql IMMUTABLE AS $$ SELECT (p::timestamp AT TIME ZONE 'Asia/Baghdad') $$;

-- «كشف مبيعات»: the lines of the period (newest first, p_limit at a time) and the totals of all of them.
-- discount: the invoice discounts of the period: Murabba invoices (before the cutover) and finished
-- work orders and direct sales (pricing.discount, by the order's day, from the cutover), for the branch and the inter-branch choice. It is
-- per invoice, so it does not follow the category, brand or search filters.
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
    IF to_regclass('pg_temp.sales_stmt_tmp') IS NULL THEN
        CREATE TEMP TABLE sales_stmt_tmp ON COMMIT DROP AS SELECT * FROM public.sales_ledger WITH NO DATA;
    ELSE
        TRUNCATE sales_stmt_tmp;
    END IF;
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
        -- profit ÷ the sales it was worked out on (lines with a dollar or missing cost are left out)
        'profit_pct', CASE WHEN sum(total) FILTER (WHERE profit_iqd IS NOT NULL) > 0
                           THEN round(100 * sum(profit_iqd) / sum(total) FILTER (WHERE profit_iqd IS NOT NULL), 1) END,
        'unpriced_profit_lines', count(*) FILTER (WHERE profit_iqd IS NULL),
        'usd_cost_lines', count(*) FILTER (WHERE cost_currency = 'USD'),
        'invoices',   count(DISTINCT (source = 'murabba', branch_id, invoice_no)),
        'discount',   v_disc)
    INTO v_tot FROM sales_stmt_tmp;

    RETURN jsonb_build_object('lines', v_lines, 'totals', v_tot, 'cutover', (v_cut AT TIME ZONE 'Asia/Baghdad')::date);
END $$;
REVOKE ALL ON FUNCTION public.sales_statement(UUID, DATE, DATE, UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sales_statement(UUID, DATE, DATE, UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) TO authenticated;

-- «الأكثر مبيعاً»: one row per item (the stock item when linked, else the name), with its share of
-- the period's sales (after the same filters). Quantities are as each part records them (the
-- system: the item's base unit).
CREATE OR REPLACE FUNCTION public.top_sellers(
    p_branch UUID DEFAULT NULL, p_from DATE DEFAULT NULL, p_to DATE DEFAULT NULL,
    p_order TEXT DEFAULT 'value', p_category UUID DEFAULT NULL, p_brand UUID DEFAULT NULL,
    p_include_inter BOOLEAN DEFAULT FALSE, p_limit INTEGER DEFAULT 20)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_from TIMESTAMPTZ := public.sales_day_start(p_from);
    v_to   TIMESTAMPTZ := public.sales_day_start(p_to + 1);
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF p_order NOT IN ('qty', 'value', 'profit') THEN
        RAISE EXCEPTION 'p_order: qty / value / profit' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    WITH g AS (
        SELECT * FROM public.sales_ledger g
        WHERE (p_branch IS NULL OR g.branch_id = p_branch)
          AND (v_from IS NULL OR g.sold_at >= v_from) AND (v_to IS NULL OR g.sold_at < v_to)
          AND (p_category IS NULL OR g.main_category_id = p_category)
          AND (p_brand IS NULL OR g.brand_id = p_brand)
          AND (p_include_inter OR NOT g.is_inter_branch)
    ), items AS (
        SELECT COALESCE(g.inventory_id::text, 'name:' || btrim(public.inventory_norm(g.item_name))) AS key,
               g.inventory_id,
               (array_agg(g.item_name ORDER BY g.sold_at DESC))[1] AS item_name,
               (array_agg(g.main_category_id ORDER BY g.sold_at DESC))[1] AS main_category_id,
               (array_agg(g.brand_id ORDER BY g.sold_at DESC))[1] AS brand_id,
               bool_or(g.is_service) AS is_service,
               sum(g.qty) AS qty, sum(g.total) AS sales, sum(g.cost_iqd) AS cost_iqd, sum(g.cost_usd) AS cost_usd,
               sum(g.profit_iqd) AS profit_iqd, count(*) FILTER (WHERE g.profit_iqd IS NULL) AS unpriced_profit_lines,
               count(*) AS lines, max(g.sold_at) AS last_sold_at
        FROM g GROUP BY 1, 2
    ), tot AS (SELECT NULLIF(sum(sales), 0) AS s FROM items)
    SELECT jsonb_build_object(
        'total_sales', COALESCE((SELECT s FROM tot), 0),
        'items', COALESCE(jsonb_agg(jsonb_build_object(
            'inventory_id', t.inventory_id, 'item_name', t.item_name, 'main_category_id', t.main_category_id,
            'brand_id', t.brand_id, 'is_service', t.is_service, 'qty', t.qty, 'sales', t.sales,
            'cost_iqd', t.cost_iqd, 'cost_usd', t.cost_usd, 'profit_iqd', t.profit_iqd,
            'unpriced_profit_lines', t.unpriced_profit_lines, 'lines', t.lines, 'last_sold_at', t.last_sold_at,
            'share_pct', round(100 * t.sales / (SELECT s FROM tot), 2)) ORDER BY t.rk), '[]'))
    INTO v_out
    FROM (SELECT items.*, row_number() OVER (ORDER BY
              CASE p_order WHEN 'qty' THEN qty WHEN 'profit' THEN profit_iqd ELSE sales END DESC NULLS LAST, sales DESC, item_name) AS rk
          FROM items) t
    WHERE t.rk <= GREATEST(COALESCE(p_limit, 20), 0);
    RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.top_sellers(UUID, DATE, DATE, TEXT, UUID, UUID, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.top_sellers(UUID, DATE, DATE, TEXT, UUID, UUID, BOOLEAN, INTEGER) TO authenticated;

-- The Murabba import: p_rows = [{branch_id, sold_at, invoice_no, line_no, customer, item_name,
-- inventory_id?, qty, unit, sell_price, buy_price, buy_currency?, total, source?}],
-- p_invoices = [{branch_id, invoice_no, sold_at, customer, total, discount, paid, remaining, source?}].
-- Adds what is new and skips what is there (same source, branch, invoice[, line]); deletes nothing.
-- is_inter_branch is always worked out from the customer, and the generated costs from qty × buy_price.
-- From the app: Owner and Admin. A direct database session (no signed-in user, not the API's
-- roles, e.g. the SQL editor) is let through, since that is how the import is run.
CREATE OR REPLACE FUNCTION public.sales_import_batch(p_rows JSONB DEFAULT '[]', p_invoices JSONB DEFAULT '[]')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rows INTEGER := 0; v_inv INTEGER := 0; n_rows INTEGER; n_inv INTEGER;
BEGIN
    IF auth.uid() IS NOT NULL OR session_user IN ('authenticator', 'authenticated', 'anon') THEN
        PERFORM public.inventory_require_manager();
    END IF;
    n_rows := COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(p_rows) = 'array' THEN p_rows END), 0);
    n_inv  := COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(p_invoices) = 'array' THEN p_invoices END), 0);

    IF n_rows > 0 THEN
        INSERT INTO public.sales_history (source, branch_id, sold_at, invoice_no, line_no, customer, item_name,
                                          inventory_id, qty, unit, sell_price, buy_price, buy_currency, total)
        SELECT COALESCE(NULLIF(btrim(x.source), ''), 'murabba'), x.branch_id, x.sold_at, btrim(x.invoice_no), x.line_no,
               NULLIF(btrim(x.customer), ''), btrim(x.item_name), x.inventory_id, x.qty, NULLIF(btrim(x.unit), ''),
               x.sell_price, x.buy_price, COALESCE(NULLIF(upper(btrim(x.buy_currency)), ''), 'IQD'), x.total
        FROM jsonb_to_recordset(p_rows) AS x(source TEXT, branch_id UUID, sold_at TIMESTAMPTZ, invoice_no TEXT, line_no INTEGER,
                                            customer TEXT, item_name TEXT, inventory_id UUID, qty NUMERIC, unit TEXT,
                                            sell_price NUMERIC, buy_price NUMERIC, buy_currency TEXT, total NUMERIC)
        ON CONFLICT ON CONSTRAINT sales_history_line_key DO NOTHING;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
    END IF;

    IF n_inv > 0 THEN
        INSERT INTO public.sales_history_invoices (source, branch_id, invoice_no, sold_at, customer, total, discount, paid, remaining)
        SELECT COALESCE(NULLIF(btrim(x.source), ''), 'murabba'), x.branch_id, btrim(x.invoice_no), x.sold_at, NULLIF(btrim(x.customer), ''),
               x.total, COALESCE(x.discount, 0), x.paid, x.remaining
        FROM jsonb_to_recordset(p_invoices) AS x(source TEXT, branch_id UUID, invoice_no TEXT, sold_at TIMESTAMPTZ, customer TEXT,
                                                total NUMERIC, discount NUMERIC, paid NUMERIC, remaining NUMERIC)
        ON CONFLICT ON CONSTRAINT sales_history_invoices_key DO NOTHING;
        GET DIAGNOSTICS v_inv = ROW_COUNT;
    END IF;

    RETURN jsonb_build_object('rows_added', v_rows, 'rows_skipped', n_rows - v_rows,
                              'invoices_added', v_inv, 'invoices_skipped', n_inv - v_inv);
END $$;
REVOKE ALL ON FUNCTION public.sales_import_batch(JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sales_import_batch(JSONB, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.sales_history_fill() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sales_num(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sales_day_start(DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sales_service_has_stock(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sales_labour_lines(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sales_service_material(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sales_order_head(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sales_order_customer(JSONB, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
