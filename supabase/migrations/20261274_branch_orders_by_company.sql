-- 20261274 — «طلبيات الأفرع» by company (owner, 2026-12-22): the order shows a card per company (الشركة =
-- inventory.supplier, as in Murabba) and one for all companies. The needs and the manual search carry each item's
-- company. Same signatures and logic as 20261272 otherwise; nothing else changes.
CREATE OR REPLACE FUNCTION public.inventory_branch_needs(p_days INTEGER DEFAULT 7, p_branches UUID[] DEFAULT NULL, p_margin NUMERIC DEFAULT 10)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_days INTEGER := LEAST(GREATEST(COALESCE(p_days, 7), 1), 90);
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(v_days);
    v_margin NUMERIC := GREATEST(COALESCE(p_margin, 10), 0);
    v_buyer UUID := public.inventory_garage_branch();
    v_branches UUID[];
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    v_branches := ARRAY(SELECT x FROM unnest(public.inventory_order_branches()) x WHERE p_branches IS NULL OR x = ANY(p_branches));

    IF to_regclass('pg_temp.bn_items') IS NOT NULL THEN DROP TABLE pg_temp.bn_items; END IF;
    CREATE TEMP TABLE bn_items ON COMMIT DROP AS
    SELECT i.id, i.branch_id, i.name, btrim(public.inventory_norm(i.name)) AS k, NULLIF(btrim(i.supplier), '') AS supplier,
           COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), 'قطعة') AS unit,
           COALESCE(i.quantity, 0) AS stock, 0::NUMERIC AS sold
    FROM public.inventory i
    WHERE i.branch_id = ANY(v_branches) AND i.item_kind IS DISTINCT FROM 'service' AND NOT i.order_excluded;

    UPDATE bn_items p SET sold = s.q
    FROM (SELECT x.inventory_id, sum(x.base_qty) AS q
          FROM public.inventory_order_sales_lines(v_from, v_to, v_branches) x
          WHERE x.why IS NULL AND x.inventory_id IN (SELECT id FROM bn_items)
          GROUP BY x.inventory_id) s
    WHERE s.inventory_id = p.id;

    WITH ordered AS (
        -- Asked already in the period (not cancelled), in the branch item's unit.
        SELECT l.target_inventory_id, sum(l.qty / l.factor) AS q
        FROM public.branch_order_lines l JOIN public.branch_orders o ON o.id = l.order_id
        WHERE o.status <> 'cancelled' AND o.created_at >= public.sales_day_start(v_from)
        GROUP BY 1
    ), garage AS (
        -- The garage's item of the same name, only when it has exactly one: for information.
        SELECT btrim(public.inventory_norm(g.name)) AS k, min(g.id::text)::uuid AS id, sum(COALESCE(g.quantity, 0)) AS stock,
               min(COALESCE(NULLIF(btrim(g.base_unit), ''), NULLIF(btrim(g.unit1), ''), 'قطعة')) AS unit
        FROM public.inventory g
        WHERE g.branch_id = v_buyer AND g.item_kind IS DISTINCT FROM 'service'
        GROUP BY 1 HAVING count(*) = 1
    ), lines AS (
        SELECT b.*, COALESCE(o.q, 0) AS asked,
               GREATEST(ceil((b.sold - b.stock) * (1 + v_margin / 100) - COALESCE(o.q, 0) - 0.000001), 0) AS need,
               g.id AS garage_id, g.stock AS garage_stock, g.unit AS garage_unit
        FROM bn_items b
        LEFT JOIN ordered o ON o.target_inventory_id = b.id
        LEFT JOIN garage g ON g.k = b.k
        WHERE b.sold > b.stock
    )
    SELECT jsonb_build_object(
        'buyer', v_buyer, 'branches', to_jsonb(v_branches), 'margin', v_margin, 'period_from', v_from, 'period_to', v_to,
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'branch_id', l.branch_id, 'target_inventory_id', l.id, 'name', l.name, 'unit', l.unit, 'supplier', l.supplier,
                    'sold', round(l.sold, 3), 'stock', round(l.stock, 3), 'ordered', round(l.asked, 3), 'need', l.need,
                    'garage_stock', CASE WHEN l.garage_unit = l.unit THEN round(l.garage_stock, 3) END,
                    'garage_has', l.garage_id IS NOT NULL)
                ORDER BY l.branch_id, l.name) FROM lines l WHERE l.need > 0), '[]'))
    INTO v_out;
    RETURN v_out;
END $$;

CREATE OR REPLACE FUNCTION public.inventory_branch_item_search(p_branch UUID, p_q TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_words TEXT[] := ARRAY(SELECT w FROM unnest(string_to_array(btrim(public.inventory_norm(COALESCE(p_q, ''))), ' ')) w WHERE w <> '');
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF cardinality(v_words) = 0 THEN RETURN '[]'; END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('target_inventory_id', x.id, 'name', x.name, 'unit', x.unit, 'stock', x.stock, 'supplier', x.supplier) ORDER BY x.name), '[]')
    INTO v_out
    FROM (SELECT i.id, i.name, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), 'قطعة') AS unit, COALESCE(i.quantity, 0) AS stock, NULLIF(btrim(i.supplier), '') AS supplier
          FROM public.inventory i
          WHERE i.branch_id = p_branch AND i.item_kind IS DISTINCT FROM 'service'
            AND NOT EXISTS (SELECT 1 FROM unnest(v_words) w WHERE strpos(public.inventory_norm(i.name), w) = 0)
          ORDER BY i.name LIMIT 30) x;
    RETURN v_out;
END $$;

NOTIFY pgrst, 'reload schema';
