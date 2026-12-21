-- ════════════════════════════════════════════════════════════════════════════
-- 20261250: part «ج» of the sales ledger, stored instead of worked out on every read.
-- Depends on 20261248 and 20261249. Safe to run twice.
--
-- Why: part «ج» (labour, materials named on a service with no stock link, and the products of a
-- direct sale that wrote no inventory_sale_lines) ran inventory_guess_category / _brand on every
-- read, over every finished order since the cutover. The cost grows by the day. Now the lines are
-- written once, when an order changes, into sales_order_lines. The ledger reads them with a plain
-- SELECT, with no guess at read time.
--
--   • sales_order_lines: the ledger's columns plus report_id. Category and brand are worked out
--     when the line is written. Exactly the old part «ج» logic (sales_order_lines_refresh below).
--   • What a stored line depends on, and what rewrites it:
--       - the order (status, selected_services, completed_at, created_at, order_type, branch_id,
--         vehicle_id, report_number): a trigger on inspection_reports rewrites that order's lines,
--         or deletes them when it is no longer «تم الانتهاء»;
--       - inventory_sale_lines (a direct sale's products count here only while it has none): a
--         statement trigger rewrites the orders whose sale lines changed;
--       - inventory (category, brand, name of a product a direct sale links to): a statement
--         trigger rewrites the orders that hold such a line;
--       - the customer (clients.name, vehicles.client_id: the inter-branch test): statement
--         triggers rewrite that customer's finished orders;
--       - goal_settings.sales_cutover and product_categories (name, is_service, sort): a full
--         rebuild;
--       - the guessing rules themselves (brands, their aliases, goal_service_name): a nightly full
--         rebuild (pg_cron, 03:20 Baghdad), and sales_order_lines_rebuild() by hand after a change.
--   • An order deleted: its lines go with it (ON DELETE CASCADE).
--   • Nothing here changes an order, a stock line or a stock quantity: the triggers only write
--     sales_order_lines.
--   • A trigger never stops the change that fired it: an error while writing the lines is caught
--     (RAISE WARNING 'sales_order_lines: …') and the change goes through; the order keeps the lines
--     it had. The nightly rebuild writes every order again, skipping (with a warning) only an order
--     that still cannot be written.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. The table ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.sales_order_lines (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_id        UUID NOT NULL REFERENCES public.inspection_reports(id) ON DELETE CASCADE,
    branch_id        UUID,
    sold_at          TIMESTAMPTZ NOT NULL,
    source           TEXT NOT NULL DEFAULT 'service',
    invoice_no       TEXT,
    customer         TEXT,
    inventory_id     UUID,
    item_name        TEXT,
    main_category_id UUID,
    brand_id         UUID,
    qty              NUMERIC,
    unit             TEXT,
    total            NUMERIC,
    cost_iqd         NUMERIC,
    cost_usd         NUMERIC,
    profit_iqd       NUMERIC,
    is_service       BOOLEAN NOT NULL,
    is_inter_branch  BOOLEAN NOT NULL,
    cost_currency    TEXT,
    sale_qty         NUMERIC,
    sale_unit        TEXT,
    written_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sales_order_lines_report ON public.sales_order_lines (report_id);
CREATE INDEX IF NOT EXISTS sales_order_lines_sold_at ON public.sales_order_lines (sold_at);
CREATE INDEX IF NOT EXISTS sales_order_lines_inventory ON public.sales_order_lines (inventory_id) WHERE inventory_id IS NOT NULL;
ALTER TABLE public.sales_order_lines ENABLE ROW LEVEL SECURITY;
-- No policy: only the ledger's functions (as their owner) read it, and only the triggers write it.
REVOKE ALL ON public.sales_order_lines FROM PUBLIC, anon, authenticated;

-- ── 2. Writing the lines of some orders ──────────────────────────────────────
-- Deletes the lines of p_reports and writes them again from the orders as they are now: the two
-- «ج» parts of the ledger as 20261249 had them, word for word, plus «AND r.id = ANY(p_reports)».
-- An order that is not «تم الانتهاء», or is before the cutover, gets no lines.
CREATE OR REPLACE FUNCTION public.sales_order_lines_refresh(p_reports UUID[])
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
    IF p_reports IS NULL OR cardinality(p_reports) = 0 THEN RETURN 0; END IF;
    DELETE FROM public.sales_order_lines WHERE report_id = ANY(p_reports);
    INSERT INTO public.sales_order_lines
        (report_id, branch_id, sold_at, source, invoice_no, customer, inventory_id, item_name, main_category_id, brand_id,
         qty, unit, total, cost_iqd, cost_usd, profit_iqd, is_service, is_inter_branch, cost_currency, sale_qty, sale_unit)
    WITH cut AS (SELECT public.sales_cutover_at() AS at),
    svc AS (SELECT id FROM public.product_categories WHERE is_service ORDER BY sort LIMIT 1)
    -- «ج1»: labour, and materials named on a service with no stock link.
    SELECT r.id, r.branch_id, COALESCE(r.completed_at, r.created_at), 'service', r.report_number::text,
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
    CROSS JOIN LATERAL (
        SELECT CASE WHEN q.g <> 'أخرى' THEN q.g ELSE public.inventory_guess_category(x.item_name || ' ' || x.material) END AS cat_name,
               public.inventory_guess_brand(NULL, x.material) AS brand_id
        FROM (SELECT public.inventory_guess_category(x.material) AS g) q
        WHERE x.material IS NOT NULL
        UNION ALL SELECT NULL, NULL WHERE x.material IS NULL
        OFFSET 0) gx
    LEFT JOIN public.product_categories mc ON mc.name = gx.cat_name
    WHERE r.id = ANY(p_reports)
      AND r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= cut.at
      AND COALESCE(r.order_type::text, '') <> 'sale'
    UNION ALL
    -- «ج2»: the products of a direct sale that wrote no inventory_sale_lines.
    SELECT r.id, r.branch_id, COALESCE(r.completed_at, r.created_at), 'service', r.report_number::text,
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
    CROSS JOIN LATERAL (
        SELECT public.inventory_guess_category(COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), 'مادة')) AS cat_name,
               public.inventory_guess_brand(NULL, COALESCE(NULLIF(btrim(pr.v ->> 'name'), ''), 'مادة')) AS brand_id
        WHERE i.id IS NULL
        UNION ALL SELECT NULL, NULL WHERE i.id IS NOT NULL
        OFFSET 0) gp
    LEFT JOIN public.product_categories gc ON gc.name = gp.cat_name
    LEFT JOIN public.product_categories pc ON pc.id = COALESCE(i.main_category_id, gc.id)
    WHERE r.id = ANY(p_reports)
      AND r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= cut.at
      AND r.order_type::text = 'sale'
      AND NOT EXISTS (SELECT 1 FROM public.inventory_sale_lines sl WHERE sl.report_id = r.id);
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;

-- Every order again: the lines that are there are thrown away and written anew. If one order
-- cannot be written (a value no number can be made of, say), the orders are written one by one
-- and that order is skipped with a warning, so one bad order never stops the rest.
CREATE OR REPLACE FUNCTION public.sales_order_lines_rebuild()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ids UUID[] := ARRAY(
        SELECT r.id FROM public.inspection_reports r
        WHERE r.status::text = 'تم الانتهاء' AND COALESCE(r.completed_at, r.created_at) >= public.sales_cutover_at());
    v_id UUID; n INTEGER := 0;
BEGIN
    BEGIN
        DELETE FROM public.sales_order_lines;
        RETURN public.sales_order_lines_refresh(v_ids);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'sales_order_lines: rebuild, writing order by order: %', SQLERRM;
    END;
    DELETE FROM public.sales_order_lines;
    FOREACH v_id IN ARRAY v_ids LOOP
        BEGIN
            n := n + public.sales_order_lines_refresh(ARRAY[v_id]);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'sales_order_lines: order % skipped: %', v_id, SQLERRM;
        END;
    END LOOP;
    RETURN n;
END $$;

-- ── 3. Triggers ──────────────────────────────────────────────────────────────
-- The order itself.
CREATE OR REPLACE FUNCTION public.sales_order_lines_on_report()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF TG_OP = 'INSERT' AND NEW.status::text <> 'تم الانتهاء' THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' AND NEW.status::text <> 'تم الانتهاء' AND OLD.status::text <> 'تم الانتهاء' THEN RETURN NULL; END IF;
    BEGIN
        PERFORM public.sales_order_lines_refresh(ARRAY[NEW.id]);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'sales_order_lines: %', SQLERRM;
    END;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sales_order_lines_ins ON public.inspection_reports;
CREATE TRIGGER sales_order_lines_ins AFTER INSERT ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.sales_order_lines_on_report();
DROP TRIGGER IF EXISTS sales_order_lines_upd ON public.inspection_reports;
CREATE TRIGGER sales_order_lines_upd AFTER UPDATE ON public.inspection_reports
    FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status
                       OR OLD.selected_services::jsonb IS DISTINCT FROM NEW.selected_services::jsonb
                       OR OLD.completed_at IS DISTINCT FROM NEW.completed_at
                       OR OLD.created_at IS DISTINCT FROM NEW.created_at
                       OR OLD.order_type IS DISTINCT FROM NEW.order_type
                       OR OLD.branch_id IS DISTINCT FROM NEW.branch_id
                       OR OLD.vehicle_id IS DISTINCT FROM NEW.vehicle_id
                       OR OLD.report_number IS DISTINCT FROM NEW.report_number)
    EXECUTE FUNCTION public.sales_order_lines_on_report();

-- inventory_sale_lines: a direct sale's products count in «ج2» only while it has no sale lines.
-- (The stock trigger on inspection_reports deletes and writes them after the order changes.)
CREATE OR REPLACE FUNCTION public.sales_order_lines_on_sale_lines()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    BEGIN
        IF TG_OP = 'INSERT' THEN
            PERFORM public.sales_order_lines_refresh(ARRAY(SELECT DISTINCT n.report_id FROM new_rows n
                JOIN public.inspection_reports r ON r.id = n.report_id AND r.order_type::text = 'sale'));
        ELSIF TG_OP = 'DELETE' THEN
            PERFORM public.sales_order_lines_refresh(ARRAY(SELECT DISTINCT o.report_id FROM old_rows o
                JOIN public.inspection_reports r ON r.id = o.report_id AND r.order_type::text = 'sale'));
        ELSE
            PERFORM public.sales_order_lines_refresh(ARRAY(SELECT DISTINCT x.report_id
                FROM (SELECT report_id FROM new_rows UNION SELECT report_id FROM old_rows) x
                JOIN public.inspection_reports r ON r.id = x.report_id AND r.order_type::text = 'sale'));
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'sales_order_lines: %', SQLERRM;
    END;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sales_order_lines_isl_ins ON public.inventory_sale_lines;
CREATE TRIGGER sales_order_lines_isl_ins AFTER INSERT ON public.inventory_sale_lines
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_sale_lines();
DROP TRIGGER IF EXISTS sales_order_lines_isl_del ON public.inventory_sale_lines;
CREATE TRIGGER sales_order_lines_isl_del AFTER DELETE ON public.inventory_sale_lines
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_sale_lines();
DROP TRIGGER IF EXISTS sales_order_lines_isl_upd ON public.inventory_sale_lines;
CREATE TRIGGER sales_order_lines_isl_upd AFTER UPDATE ON public.inventory_sale_lines
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_sale_lines();

-- inventory: the category, brand or name of a product that a stored «ج2» line links to.
-- Statement-level, so a stock count change (every sale) costs one small join and nothing more.
CREATE OR REPLACE FUNCTION public.sales_order_lines_on_inventory()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    BEGIN
        IF TG_OP = 'UPDATE' THEN
            PERFORM public.sales_order_lines_refresh(ARRAY(
                SELECT DISTINCT s.report_id FROM old_rows o JOIN new_rows n ON n.id = o.id
                JOIN public.sales_order_lines s ON s.inventory_id = o.id
                WHERE o.main_category_id IS DISTINCT FROM n.main_category_id
                   OR o.brand_id IS DISTINCT FROM n.brand_id OR o.name IS DISTINCT FROM n.name));
        ELSE
            PERFORM public.sales_order_lines_refresh(ARRAY(
                SELECT DISTINCT s.report_id FROM old_rows o JOIN public.sales_order_lines s ON s.inventory_id = o.id));
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'sales_order_lines: %', SQLERRM;
    END;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sales_order_lines_inv_upd ON public.inventory;
CREATE TRIGGER sales_order_lines_inv_upd AFTER UPDATE ON public.inventory
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_inventory();
DROP TRIGGER IF EXISTS sales_order_lines_inv_del ON public.inventory;
CREATE TRIGGER sales_order_lines_inv_del AFTER DELETE ON public.inventory
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_inventory();

-- The customer: a client renamed, or a vehicle moved to another client.
CREATE OR REPLACE FUNCTION public.sales_order_lines_on_customer()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    BEGIN
        IF TG_TABLE_NAME = 'clients' THEN
            PERFORM public.sales_order_lines_refresh(ARRAY(
                SELECT DISTINCT s.report_id FROM old_rows o JOIN new_rows n ON n.id = o.id
                JOIN public.vehicles v ON v.client_id = o.id
                JOIN public.inspection_reports r ON r.vehicle_id = v.id
                JOIN public.sales_order_lines s ON s.report_id = r.id
                WHERE o.name IS DISTINCT FROM n.name));
        ELSE
            PERFORM public.sales_order_lines_refresh(ARRAY(
                SELECT DISTINCT s.report_id FROM old_rows o JOIN new_rows n ON n.id = o.id
                JOIN public.inspection_reports r ON r.vehicle_id = o.id
                JOIN public.sales_order_lines s ON s.report_id = r.id
                WHERE o.client_id IS DISTINCT FROM n.client_id));
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'sales_order_lines: %', SQLERRM;
    END;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sales_order_lines_client_upd ON public.clients;
CREATE TRIGGER sales_order_lines_client_upd AFTER UPDATE ON public.clients
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_customer();
DROP TRIGGER IF EXISTS sales_order_lines_vehicle_upd ON public.vehicles;
CREATE TRIGGER sales_order_lines_vehicle_upd AFTER UPDATE ON public.vehicles
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_customer();

-- The cutover moved, or the categories changed (the «خدمات» category, the names the guesses
-- return): everything again.
CREATE OR REPLACE FUNCTION public.sales_order_lines_on_rebuild()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF TG_TABLE_NAME = 'goal_settings' AND NOT EXISTS (
        SELECT 1 FROM old_rows o JOIN new_rows n ON n.id = o.id WHERE o.sales_cutover IS DISTINCT FROM n.sales_cutover) THEN
        RETURN NULL;
    END IF;
    BEGIN
        PERFORM public.sales_order_lines_rebuild();
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'sales_order_lines: %', SQLERRM;
    END;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sales_order_lines_cutover ON public.goal_settings;
CREATE TRIGGER sales_order_lines_cutover AFTER UPDATE ON public.goal_settings
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_rebuild();
DROP TRIGGER IF EXISTS sales_order_lines_categories ON public.product_categories;
CREATE TRIGGER sales_order_lines_categories AFTER INSERT OR UPDATE OR DELETE ON public.product_categories
    FOR EACH STATEMENT EXECUTE FUNCTION public.sales_order_lines_on_rebuild();

-- The guessing rules (brands and their aliases, service names): a full rebuild every night at
-- 03:20 Baghdad (00:20 UTC). Runs only where pg_cron is installed.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.schedule('sales-order-lines-rebuild', '20 0 * * *', $job$SELECT public.sales_order_lines_rebuild()$job$);
    END IF;
END $$;

REVOKE ALL ON FUNCTION public.sales_order_lines_refresh(UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_order_lines_rebuild() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_order_lines_on_report() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_order_lines_on_sale_lines() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_order_lines_on_inventory() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_order_lines_on_customer() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_order_lines_on_rebuild() FROM PUBLIC, anon, authenticated;

-- ── 4. The first fill ────────────────────────────────────────────────────────
SELECT public.sales_order_lines_rebuild();

-- ── 5. The ledger: part «ج» from the table ───────────────────────────────────
-- Parts «أ» and «ب» are as 20261249 left them. Same columns, same order.
CREATE OR REPLACE VIEW public.sales_ledger WITH (security_invoker = true) AS
WITH cut AS (SELECT public.sales_cutover_at() AS at)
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
SELECT l.branch_id, COALESCE(r.completed_at, r.created_at), 'system', r.report_number::text,
       public.sales_order_customer(r.selected_services::jsonb, cl.name), l.inventory_id, l.item_name,
       i.main_category_id, i.brand_id,
       l.stock_quantity, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), l.package_unit), l.total_price,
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
SELECT s.branch_id, s.sold_at, s.source, s.invoice_no, s.customer, s.inventory_id, s.item_name,
       s.main_category_id, s.brand_id, s.qty, s.unit, s.total, s.cost_iqd, s.cost_usd, s.profit_iqd,
       s.is_service, s.is_inter_branch, s.cost_currency, s.sale_qty, s.sale_unit
FROM public.sales_order_lines s
CROSS JOIN cut
WHERE s.sold_at >= cut.at;

REVOKE ALL ON public.sales_ledger FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
