-- 20261275 — Order sales: a work-order line linked to an item that is no longer the item it names (owner, 2026-12-22:
-- «كيس A220089 … 36 قطعه … شلون انحسب»). The «ت» import of 2026-12-20 rewrote 3,506 items in place, so 1,420 of the
-- last 30 days' 1,799 linked system lines point at another product (73 lines of «كوري عام CAA4U كوري عام 35503» were
-- counted as «كيس A220089»). Now a linked line counts for its link only when the names agree; otherwise it goes to
-- the branch's one item of the line's own name, in the package it was sold in (sale_qty / sale_unit); if there is no
-- such single item it is left out and listed (why: renamed / many / unit). Murabba lines were relinked by name in
-- 20261264 and are unchanged. Only inventory_order_sales_lines changes; nothing is written.
CREATE OR REPLACE FUNCTION public.inventory_order_sales_lines(p_from DATE, p_to DATE, p_branches UUID[] DEFAULT NULL)
RETURNS TABLE (branch_id UUID, inventory_id UUID, base_qty NUMERIC, src TEXT, sold_day DATE, item_name TEXT, qty NUMERIC, unit TEXT, total NUMERIC, why TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH br AS (
        SELECT b.id, public.inventory_murabba_until(b.id) AS until
        FROM public.branches b WHERE p_branches IS NULL OR b.id = ANY(p_branches)
    ), m AS (
        SELECT h.branch_id, h.inventory_id, public.inventory_ledger_base_qty(i, h.qty, h.unit) AS q, h.sold_at, h.item_name, h.qty, h.unit, h.total
        FROM public.sales_history h
        JOIN br ON br.id = h.branch_id
        LEFT JOIN public.inventory i ON i.id = h.inventory_id
        WHERE h.source = 'murabba' AND NOT h.is_inter_branch AND br.until IS NOT NULL
          AND h.sold_at >= public.sales_day_start(p_from) AND h.sold_at < public.sales_day_start(LEAST(p_to, br.until) + 1)
    ), s AS (
        SELECT g.branch_id, g.inventory_id, g.sold_at, g.item_name, g.qty, g.unit, g.total, g.is_service, g.sale_qty, g.sale_unit
        FROM public.sales_ledger g
        JOIN br ON br.id = g.branch_id
        WHERE g.source <> 'murabba' AND NOT g.is_inter_branch
          AND g.sold_at >= public.sales_day_start(GREATEST(p_from, COALESCE(br.until + 1, p_from)))
          AND g.sold_at < public.sales_day_start(p_to + 1)
    ), inv AS (
        SELECT i.id, i.branch_id, btrim(public.inventory_norm(i.name)) AS k
        FROM public.inventory i
        WHERE i.branch_id IN (SELECT id FROM br) AND i.item_kind IS DISTINCT FROM 'service'
    ), loose AS (
        SELECT s.*, btrim(public.inventory_norm(regexp_replace(s.item_name, '^[^:]*:\s*', ''))) AS k
        FROM s WHERE s.inventory_id IS NULL AND NOT s.is_service
    ), hit AS (
        SELECT l.*, (SELECT array_agg(v.id) FROM inv v WHERE v.branch_id = l.branch_id AND v.k = l.k) AS ids
        FROM loose l
    ), linked AS (
        -- A line linked to stock: the item it names must still be that item. The «ت» import of 2026-12-20 rewrote
        -- items in place, so a link can now point at another product; then the line goes to the branch's one item
        -- of its own name (in the package it was sold in), else it is left out.
        SELECT s.*, i.name AS cur_name,
               btrim(public.inventory_norm(s.item_name)) = btrim(public.inventory_norm(i.name)) AS same,
               (SELECT array_agg(v.id) FROM inv v WHERE v.branch_id = s.branch_id AND v.k = btrim(public.inventory_norm(s.item_name))) AS ids
        FROM s JOIN public.inventory i ON i.id = s.inventory_id
    ), relinked AS (
        SELECT l.*, CASE WHEN l.same THEN l.inventory_id WHEN cardinality(l.ids) = 1 THEN l.ids[1] END AS item_id
        FROM linked l
    ), picked AS (
        SELECT h.*, CASE WHEN cardinality(h.ids) = 1 THEN h.ids[1] END AS item_id,
               (SELECT u.f
                FROM public.inventory i,
                     LATERAL (VALUES (i.unit1, i.price_unit1), (i.unit2, i.price_unit2), (i.unit3, i.price_unit3)) v(un, pr),
                     LATERAL (SELECT public.inventory_stock_per_package(i, v.un) AS f) u
                WHERE cardinality(h.ids) = 1 AND i.id = h.ids[1] AND NULLIF(btrim(v.un), '') IS NOT NULL
                  AND v.pr > 0 AND u.f IS NOT NULL AND h.qty > 0 AND h.total > 0
                  AND abs(h.total / h.qty - v.pr) / v.pr <= 0.25
                ORDER BY abs(h.total / h.qty - v.pr) / v.pr LIMIT 1) AS f
        FROM hit h
    )
    SELECT m.branch_id, m.inventory_id, m.q, 'murabba', (m.sold_at AT TIME ZONE 'Asia/Baghdad')::date, m.item_name, m.qty, m.unit, m.total,
           CASE WHEN m.inventory_id IS NULL THEN 'no_item' WHEN m.q IS NULL THEN 'unit' END
    FROM m
    UNION ALL
    SELECT r.branch_id, r.item_id,
           CASE WHEN r.same THEN public.inventory_ledger_base_qty(i, r.qty, r.unit) ELSE public.inventory_ledger_base_qty(i, r.sale_qty, r.sale_unit) END,
           CASE WHEN r.same THEN 'system' ELSE 'system_relinked' END, (r.sold_at AT TIME ZONE 'Asia/Baghdad')::date,
           r.item_name, CASE WHEN r.same THEN r.qty ELSE r.sale_qty END, CASE WHEN r.same THEN r.unit ELSE r.sale_unit END, r.total,
           CASE WHEN r.item_id IS NULL THEN CASE WHEN cardinality(r.ids) > 1 THEN 'many' ELSE 'renamed' END
                WHEN (CASE WHEN r.same THEN public.inventory_ledger_base_qty(i, r.qty, r.unit) ELSE public.inventory_ledger_base_qty(i, r.sale_qty, r.sale_unit) END) IS NULL THEN 'unit' END
    FROM relinked r LEFT JOIN public.inventory i ON i.id = r.item_id
    UNION ALL
    SELECT p.branch_id, p.item_id, p.qty * p.f, 'system_name', (p.sold_at AT TIME ZONE 'Asia/Baghdad')::date, p.item_name, p.qty, p.unit, p.total,
           CASE WHEN p.item_id IS NULL THEN CASE WHEN cardinality(p.ids) > 1 THEN 'many' ELSE 'no_item' END
                WHEN p.f IS NULL THEN 'unit' END
    FROM picked p
$$;

REVOKE ALL ON FUNCTION public.inventory_order_sales_lines(DATE, DATE, UUID[]) FROM PUBLIC, anon, authenticated;
NOTIFY pgrst, 'reload schema';
