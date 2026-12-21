-- «الملخص المخزني» tells a service apart by inventory.item_kind (20261252), no longer by its category «خدمات».
-- Before: a stock item was left out of the tabs when its category is_service; the nine item_master
-- services outside «خدمات» (تعديل ويل, لحيم -ستد…) were counted as stock, stagnant, to buy, to count.
--
-- 1) inventory_stock_state, inventory_summary, inventory_insights: the filter
--      NOT COALESCE(pc.is_service, FALSE)   →   i.item_kind IS DISTINCT FROM 'service'
--    Every tab (حالة المخزن، المشتريات، الجرد، الراكد، التنبيهات) and the overview read these three.
-- 2) sales_order_lines_refresh (direct sales with no stock line): a product line linked to an item is a
--    service when the item is one; the category only for a line with no item (the rule sales_ledger already
--    follows since 20261252).
--      COALESCE(pc.is_service, FALSE)   →   COALESCE(i.item_kind = 'service', pc.is_service, FALSE)
--    The stored lines of the orders this changes are written again (sales_order_lines is worked out from the
--    orders; no order, item or stock is touched).
--
-- The functions are rewritten from their live text with the one change above, and the migration stops if
-- the text to change is not found exactly as many times as expected (so nothing else of them changes).

DO $$
DECLARE
    f RECORD; v_def TEXT; v_new TEXT; v_n INTEGER;
    v_old CONSTANT TEXT := 'NOT COALESCE(pc.is_service, FALSE)';
BEGIN
    FOR f IN SELECT * FROM (VALUES ('inventory_stock_state', 1), ('inventory_summary', 1), ('inventory_insights', 1)) v(name, expected) LOOP
        SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = f.name;
        v_n := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
        IF v_n <> f.expected THEN RAISE EXCEPTION '%: «%» found % times, % expected', f.name, v_old, v_n, f.expected; END IF;
        v_new := replace(v_def, v_old, 'i.item_kind IS DISTINCT FROM ''service''');
        EXECUTE v_new;
    END LOOP;

    SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'sales_order_lines_refresh';
    v_n := (length(v_def) - length(replace(v_def, 'COALESCE(pc.is_service, FALSE)', ''))) / length('COALESCE(pc.is_service, FALSE)');
    IF v_n <> 4 THEN RAISE EXCEPTION 'sales_order_lines_refresh: % found, 4 expected', v_n; END IF;
    EXECUTE replace(v_def, 'COALESCE(pc.is_service, FALSE)', 'COALESCE(i.item_kind = ''service'', pc.is_service, FALSE)');
END $$;

-- The stored lines whose answer changes: linked to an item whose kind and category disagree.
SELECT public.sales_order_lines_refresh(ARRAY(
    SELECT DISTINCT s.report_id FROM public.sales_order_lines s
    JOIN public.inventory i ON i.id = s.inventory_id
    WHERE s.is_service IS DISTINCT FROM (i.item_kind = 'service')));

NOTIFY pgrst, 'reload schema';
