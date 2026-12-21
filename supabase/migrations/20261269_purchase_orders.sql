-- 20261269 — «طلب البضاعة», step 2: «من الشركات» (owner, 2026-12-21; spec «فكرة تبويب طلب البضاعة»).
-- The garage branch («فرع الكراج») is the only buyer: it buys for itself and for the branches it supplies (المجر،
-- القطاع، الصناعية). «فرع قطع الغيار» orders on its own and is left out. For every
-- item the garage holds, the order is
--     ceil( (Σ need of each branch + garage sales) × (1 + margin%) − garage stock )
-- where a branch's need = its sales in the period − its own stock, never below zero. Everything is counted in the
-- garage item's default unit: a branch's figures are converted through the unit they share (its default unit as a
-- packaging of the garage item). The order is grouped by the garage item's company (inventory.supplier, set right in
-- «بلا مورد»). Nothing is written: the page edits the quantities and prints.
-- What cannot be counted safely goes to «review», never guessed:
--   * twins      — two items with the same name in one branch (e.g. a 1 L and a 4 L kept under one name);
--   * unit       — a branch keeps the item in a unit the garage item does not have;
--   * no_buyer   — a branch needs an item the garage does not hold.
-- Services and items «مستثناة من الطلبات» (20261268) are left out. Inter-branch sales are left out.
-- Also: supplier_notes — how each company is dealt with and paid («ملاحظة الشركة»), printed under its order.

CREATE TABLE IF NOT EXISTS public.supplier_notes (
    name TEXT PRIMARY KEY,
    note TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by TEXT
);
ALTER TABLE public.supplier_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_notes FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.supplier_notes IS '«ملاحظة الشركة» (20261269): how a company is dealt with and paid; printed under its purchase order. Read and written through inventory_purchase_order / supplier_note_set only.';

CREATE OR REPLACE FUNCTION public.supplier_note_set(p_name TEXT, p_note TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE; v_name TEXT := NULLIF(btrim(COALESCE(p_name, '')), '');
BEGIN
    me := public.inventory_require_manager();
    IF v_name IS NULL THEN RAISE EXCEPTION 'اسم الشركة مطلوب.'; END IF;
    INSERT INTO public.supplier_notes (name, note, updated_at, updated_by)
    VALUES (v_name, NULLIF(btrim(COALESCE(p_note, '')), ''), now(), me.name)
    ON CONFLICT (name) DO UPDATE SET note = EXCLUDED.note, updated_at = now(), updated_by = EXCLUDED.updated_by;
END $$;
REVOKE EXECUTE ON FUNCTION public.supplier_note_set(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supplier_note_set(TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.inventory_purchase_order(p_days INTEGER DEFAULT 30, p_margin NUMERIC DEFAULT 10,
                                                          p_branches UUID[] DEFAULT NULL, p_buyer UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_margin NUMERIC := GREATEST(COALESCE(p_margin, 10), 0);
    v_buyer UUID := COALESCE(p_buyer, (SELECT id FROM public.branches WHERE name LIKE '%الكراج%' ORDER BY name LIMIT 1));
    v_branches UUID[];
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF v_buyer IS NULL THEN RAISE EXCEPTION 'ما لگيت فرع الكراج.'; END IF;
    -- «فرع قطع الغيار» buys for itself (owner, 2026-12-21): it is never one of the branches the garage supplies.
    v_branches := COALESCE(p_branches, ARRAY(SELECT id FROM public.branches WHERE id <> v_buyer AND name NOT LIKE '%قطع الغيار%'));
    v_branches := ARRAY(SELECT b.id FROM public.branches b WHERE b.id = ANY(v_branches) AND b.name NOT LIKE '%قطع الغيار%');
    v_branches := ARRAY(SELECT unnest(v_branches) EXCEPT SELECT v_buyer);

    IF to_regclass('pg_temp.po_items') IS NOT NULL THEN DROP TABLE pg_temp.po_items; END IF;
    CREATE TEMP TABLE po_items ON COMMIT DROP AS
    SELECT i.id, i.branch_id, i.name, btrim(public.inventory_norm(i.name)) AS k, i.supplier,
           COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), 'قطعة') AS unit,
           COALESCE(i.quantity, 0) AS stock, 0::NUMERIC AS sold
    FROM public.inventory i
    WHERE (i.branch_id = v_buyer OR i.branch_id = ANY(v_branches))
      AND i.item_kind IS DISTINCT FROM 'service' AND NOT i.order_excluded;

    UPDATE po_items p SET sold = s.q
    FROM (SELECT g.inventory_id, sum(public.inventory_ledger_base_qty(i, g.qty, g.unit)) AS q
          FROM public.sales_ledger g JOIN public.inventory i ON i.id = g.inventory_id
          WHERE NOT g.is_inter_branch
            AND g.sold_at >= public.sales_day_start(v_from) AND g.sold_at < public.sales_day_start(v_to + 1)
            AND g.inventory_id IN (SELECT id FROM po_items)
          GROUP BY g.inventory_id) s
    WHERE s.inventory_id = p.id AND s.q IS NOT NULL;

    WITH twins AS (
        SELECT branch_id, k FROM po_items GROUP BY branch_id, k HAVING count(*) > 1
    ), buyer AS (
        SELECT p.* FROM po_items p
        WHERE p.branch_id = v_buyer AND NOT EXISTS (SELECT 1 FROM twins t WHERE t.branch_id = p.branch_id AND t.k = p.k)
    ), branch_need AS (
        -- Each branch item that needs stock, its need in its own unit and, when the garage holds the same item with
        -- that unit, in the garage item's default unit.
        SELECT b.id, b.branch_id, b.k, b.name, b.unit, GREATEST(b.sold - b.stock, 0) AS need,
               g.id AS buyer_id,
               CASE WHEN g.id IS NULL THEN NULL
                    ELSE public.inventory_stock_per_package((SELECT x FROM public.inventory x WHERE x.id = g.id), b.unit) END AS factor,
               EXISTS (SELECT 1 FROM twins t WHERE t.branch_id = b.branch_id AND t.k = b.k) AS twin
        FROM po_items b
        LEFT JOIN buyer g ON g.k = b.k
        WHERE b.branch_id <> v_buyer
    ), counted AS (
        SELECT * FROM branch_need WHERE need > 0 AND NOT twin AND buyer_id IS NOT NULL AND factor IS NOT NULL
    ), lines AS (
        SELECT g.id, g.name, g.supplier, g.unit, g.stock, g.sold AS buyer_sales,
               COALESCE((SELECT jsonb_object_agg(c.branch_id, round(c.need * c.factor, 3)) FROM counted c WHERE c.buyer_id = g.id), '{}') AS needs,
               COALESCE((SELECT sum(c.need * c.factor) FROM counted c WHERE c.buyer_id = g.id), 0) AS need_total
        FROM buyer g
    ), calc AS (
        SELECT l.*, l.need_total + GREATEST(l.buyer_sales, 0) AS total,
               (l.need_total + GREATEST(l.buyer_sales, 0)) * (1 + v_margin / 100) AS with_margin,
               ceil((l.need_total + GREATEST(l.buyer_sales, 0)) * (1 + v_margin / 100) - l.stock) AS ord
        FROM lines l
    ), review AS (
        SELECT b.name, b.branch_id, b.unit, round(b.need, 3) AS need,
               CASE WHEN b.twin THEN 'twins' WHEN b.buyer_id IS NULL THEN 'no_buyer' ELSE 'unit' END AS reason
        FROM branch_need b WHERE b.need > 0 AND (b.twin OR b.buyer_id IS NULL OR b.factor IS NULL)
        UNION ALL
        SELECT p.name, p.branch_id, p.unit, round(GREATEST(p.sold - p.stock, 0), 3), 'twins'
        FROM po_items p JOIN twins t ON t.branch_id = p.branch_id AND t.k = p.k
        WHERE p.branch_id = v_buyer AND p.sold > 0
    )
    SELECT jsonb_build_object(
        'buyer', v_buyer, 'branches', to_jsonb(v_branches), 'margin', v_margin, 'period_from', v_from, 'period_to', v_to,
        'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'inventory_id', c.id, 'name', c.name, 'supplier', NULLIF(btrim(c.supplier), ''), 'unit', c.unit,
                    'needs', c.needs, 'buyer_sales', round(c.buyer_sales, 3), 'total', round(c.total, 3),
                    'with_margin', round(c.with_margin, 3), 'buyer_stock', c.stock, 'order', c.ord)
                ORDER BY NULLIF(btrim(c.supplier), '') NULLS LAST, c.name) FROM calc c WHERE c.ord > 0), '[]'),
        'review', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.reason, r.name) FROM review r), '[]'),
        'notes', COALESCE((SELECT jsonb_object_agg(n.name, n.note) FROM public.supplier_notes n WHERE n.note IS NOT NULL), '{}'))
    INTO v_out;
    RETURN v_out;
END $$;
REVOKE EXECUTE ON FUNCTION public.inventory_purchase_order(INTEGER, NUMERIC, UUID[], UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_purchase_order(INTEGER, NUMERIC, UUID[], UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
