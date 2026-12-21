-- 20261268 — «طلب البضاعة», step 1: «بلا مورد» (owner, 2026-12-21).
-- A purchase order groups items by the company («الشركة» = inventory.supplier) set on the item, so an item that sold
-- and has no company, or the placeholder «شركة 1», cannot be ordered. This lists those items for review, lets the
-- owner set their company on the item itself (so the summary and reports gain too), and lets an item that is not
-- bought (a service kept as a material, a labour line) be left out of orders for good.
--   * inventory.order_excluded — «استثنِ من الطلبات دائماً». Services (item_kind = 'service') are never ordered anyway.
--   * inventory_order_review(p_days) — items sold in the last p_days (all branches, inter-branch sales left out)
--     with no company or «شركة 1», or whose same-named items in other branches carry different companies;
--     one row per normalized name, with every branch item behind it.
--   * inventory_set_supplier(p_ids, p_supplier) / inventory_set_order_excluded(p_ids, p_excluded) — the two fixes.
-- Owner/Admin only (inventory_require_manager). Each change is one ordinary UPDATE of inventory, so audit_log
-- records it as any other edit. No row is deleted.

ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS order_excluded BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN public.inventory.order_excluded IS
    '«استثنِ من الطلبات دائماً» (20261268): never put on a purchase or branch order (a service or labour line kept as a material).';

CREATE OR REPLACE FUNCTION public.inventory_bad_supplier(p TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(btrim(p), '') IN ('', 'شركة 1')
$$;

CREATE OR REPLACE FUNCTION public.inventory_order_review(p_days INTEGER DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    WITH sold AS (
        SELECT g.inventory_id, sum(g.total) AS sales, count(*) AS lines, max(g.sold_at) AS last_sold_at
        FROM public.sales_ledger g
        WHERE g.inventory_id IS NOT NULL AND NOT g.is_inter_branch
          AND g.sold_at >= public.sales_day_start(v_from) AND g.sold_at < public.sales_day_start(v_to + 1)
        GROUP BY g.inventory_id
    ), items AS (
        SELECT i.id, i.branch_id, i.name, btrim(public.inventory_norm(i.name)) AS k, NULLIF(btrim(i.supplier), '') AS supplier,
               NULLIF(btrim(i.category), '') AS grp, i.quantity, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), '')) AS unit,
               s.sales, s.lines, s.last_sold_at
        FROM public.inventory i
        LEFT JOIN sold s ON s.inventory_id = i.id
        WHERE i.item_kind IS DISTINCT FROM 'service' AND NOT i.order_excluded
    ), names AS (
        SELECT k,
               COALESCE(sum(sales), 0) AS sales, COALESCE(sum(lines), 0)::int AS lines, max(last_sold_at) AS last_sold_at,
               bool_or(sales IS NOT NULL AND public.inventory_bad_supplier(supplier)) AS sold_bad,
               count(DISTINCT supplier) FILTER (WHERE NOT public.inventory_bad_supplier(supplier)) AS good_suppliers,
               bool_or(sales IS NOT NULL) AS sold
        FROM items GROUP BY k
    ), pick AS (
        SELECT n.*, CASE WHEN n.sold_bad THEN 'no_supplier' ELSE 'conflict' END AS reason
        FROM names n
        WHERE n.sold AND (n.sold_bad OR n.good_suppliers > 1)
    )
    SELECT jsonb_build_object(
        'period_from', v_from, 'period_to', v_to,
        'rows', COALESCE(jsonb_agg(jsonb_build_object(
            'key', p.k, 'reason', p.reason, 'sales', p.sales, 'lines', p.lines, 'last_sold_at', p.last_sold_at,
            'name', (SELECT (array_agg(i.name ORDER BY i.sales DESC NULLS LAST))[1] FROM items i WHERE i.k = p.k),
            'group', (SELECT (array_agg(i.grp ORDER BY i.sales DESC NULLS LAST) FILTER (WHERE i.grp IS NOT NULL))[1] FROM items i WHERE i.k = p.k),
            'items', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'branch_id', i.branch_id, 'supplier', i.supplier,
                                                          'quantity', i.quantity, 'unit', i.unit, 'sales', COALESCE(i.sales, 0))
                                       ORDER BY i.sales DESC NULLS LAST) FROM items i WHERE i.k = p.k))
            ORDER BY p.sales DESC, p.k), '[]'))
    INTO v_out FROM pick p;
    RETURN v_out;
END $$;
REVOKE EXECUTE ON FUNCTION public.inventory_order_review(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_order_review(INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.inventory_set_supplier(p_ids UUID[], p_supplier TEXT)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INTEGER; v_s TEXT := NULLIF(regexp_replace(btrim(COALESCE(p_supplier, '')), '\s+', ' ', 'g'), '');
BEGIN
    PERFORM public.inventory_require_manager();
    IF v_s IS NULL OR public.inventory_bad_supplier(v_s) THEN RAISE EXCEPTION 'اختار شركة صحيحة.'; END IF;
    UPDATE public.inventory SET supplier = v_s WHERE id = ANY(p_ids) AND supplier IS DISTINCT FROM v_s;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END $$;
REVOKE EXECUTE ON FUNCTION public.inventory_set_supplier(UUID[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_set_supplier(UUID[], TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.inventory_set_order_excluded(p_ids UUID[], p_excluded BOOLEAN)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INTEGER;
BEGIN
    PERFORM public.inventory_require_manager();
    UPDATE public.inventory SET order_excluded = COALESCE(p_excluded, FALSE)
    WHERE id = ANY(p_ids) AND order_excluded IS DISTINCT FROM COALESCE(p_excluded, FALSE);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END $$;
REVOKE EXECUTE ON FUNCTION public.inventory_set_order_excluded(UUID[], BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_set_order_excluded(UUID[], BOOLEAN) TO authenticated;

NOTIFY pgrst, 'reload schema';
