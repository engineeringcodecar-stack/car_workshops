-- «الملخص المخزني»: the first call of the day was slow (2.9–7.5 s, the database stops a request at about 9 s).
-- Almost all of it was inventory_last_sales(): it read sales_ledger, the full view, so for its two columns
-- (item, sold_at) it also loaded every Murabba line with its item, category and costs (sales_history: 48,817
-- rows, 38 MB) when nothing of it was in memory.
--
-- inventory_last_sales() now reads the same three parts of the ledger straight from their tables, only the
-- item and the date, with the same cutover (sales_cutover_at()) and the same rule (every sale, inter-branch
-- included, an item's latest sold_at; p_before: only sales before it):
--   1) sales_history (Murabba, before the cutover): from the index (inventory_id, sold_at) that is already there.
--   2) inventory_sale_lines + inspection_reports (system, from the cutover): the order's completed_at or created_at.
--   3) sales_order_lines (direct sales, from the cutover).
-- Same answer as before (checked row by row in the dry run). Its callers (inventory_stock_state, so
-- inventory_summary, inventory_breakdown and inventory_snapshot_take) do not change.

CREATE OR REPLACE FUNCTION public.inventory_last_sales(p_before TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE(inventory_id UUID, last_sold_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH cut AS (SELECT public.sales_cutover_at() AS at)
    SELECT x.inventory_id, max(x.sold_at)
    FROM (
        SELECT h.inventory_id, max(h.sold_at) AS sold_at
        FROM public.sales_history h, cut
        WHERE h.inventory_id IS NOT NULL AND h.sold_at < cut.at AND (p_before IS NULL OR h.sold_at < p_before)
        GROUP BY h.inventory_id
        UNION ALL
        SELECT l.inventory_id, max(COALESCE(r.completed_at, r.created_at))
        FROM public.inventory_sale_lines l JOIN public.inspection_reports r ON r.id = l.report_id, cut
        WHERE l.inventory_id IS NOT NULL AND COALESCE(r.completed_at, r.created_at) >= cut.at
          AND (p_before IS NULL OR COALESCE(r.completed_at, r.created_at) < p_before)
        GROUP BY l.inventory_id
        UNION ALL
        SELECT s.inventory_id, max(s.sold_at)
        FROM public.sales_order_lines s, cut
        WHERE s.inventory_id IS NOT NULL AND s.sold_at >= cut.at AND (p_before IS NULL OR s.sold_at < p_before)
        GROUP BY s.inventory_id
    ) x
    GROUP BY x.inventory_id
$$;
