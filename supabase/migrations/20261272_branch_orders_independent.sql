-- 20261272 — «بين الأفرع» becomes each branch's own order (owner, 2026-12-22):
--   • A branch's order compares it with its own sales only: need = (sales − stock) × (1 + margin) − what it already
--     asked in the period, rounded up to whole units of its own default unit. Nothing depends on the garage: an item
--     the garage does not have is ordered all the same. The garage's stock of the same item (by name, one of each) is
--     shown for the garage's information only.
--   • «فرع قطع الغيار» has its orders here too. It orders from the companies, so its orders have no supplying branch
--     (supplier_branch_id NULL); the others' go to the garage. The garage itself buys in «من الشركات».
--   • Up to 90 days (the page offers 7–90).
-- Columns: branch_order_lines.source_inventory_id and branch_orders.supplier_branch_id may be NULL now. New lines are in
-- the branch item's unit (factor 1). The two orders already saved (lines with factor 1) are kept as they are.
-- inventory_branch_pair_search (20261271) is replaced by inventory_branch_item_search (the branch's own items).
-- No stock is moved, as before.

ALTER TABLE public.branch_order_lines ALTER COLUMN source_inventory_id DROP NOT NULL;
ALTER TABLE public.branch_order_lines ALTER COLUMN factor SET DEFAULT 1;
ALTER TABLE public.branch_orders ALTER COLUMN supplier_branch_id DROP NOT NULL;
COMMENT ON TABLE public.branch_orders IS '«طلبية فرع» (20261270, 20261272): a branch''s own order, from its own sales. supplier_branch_id: the garage, or NULL for «فرع قطع الغيار» (buys from companies). No stock is moved here. Through the branch_order_* functions only.';
COMMENT ON COLUMN public.branch_order_lines.unit IS 'The unit qty and need are in: the branch item''s default unit (20261272); the garage item''s for lines saved before.';
COMMENT ON COLUMN public.branch_order_lines.factor IS 'Units of «unit» per one branch default unit: 1 from 20261272 on.';

-- The branches that order here: every branch but the garage.
CREATE OR REPLACE FUNCTION public.inventory_order_branches()
RETURNS UUID[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT ARRAY(SELECT b.id FROM public.branches b WHERE b.id IS DISTINCT FROM public.inventory_garage_branch() ORDER BY b.name)
$$;

-- What each branch needs, from its own sales and stock only.
DROP FUNCTION IF EXISTS public.inventory_branch_needs(INTEGER, UUID[], NUMERIC);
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
    SELECT i.id, i.branch_id, i.name, btrim(public.inventory_norm(i.name)) AS k,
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
                    'branch_id', l.branch_id, 'target_inventory_id', l.id, 'name', l.name, 'unit', l.unit,
                    'sold', round(l.sold, 3), 'stock', round(l.stock, 3), 'ordered', round(l.asked, 3), 'need', l.need,
                    'garage_stock', CASE WHEN l.garage_unit = l.unit THEN round(l.garage_stock, 3) END,
                    'garage_has', l.garage_id IS NOT NULL)
                ORDER BY l.branch_id, l.name) FROM lines l WHERE l.need > 0), '[]'))
    INTO v_out;
    RETURN v_out;
END $$;

-- A new draft order for one branch: lines are the branch's own items, in their default unit.
CREATE OR REPLACE FUNCTION public.branch_order_create(p_branch UUID, p_days INTEGER, p_lines JSONB, p_note TEXT DEFAULT NULL)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_buyer UUID := public.inventory_garage_branch();
    v_supplier UUID;
    v_id UUID; l JSONB; tgt public.inventory%ROWTYPE; v_src UUID; v_qty NUMERIC; v_n INTEGER := 0;
BEGIN
    me := public.inventory_require_manager();
    IF p_branch IS NULL OR NOT (p_branch = ANY(public.inventory_order_branches())) THEN
        RAISE EXCEPTION 'هذا الفرع ما يطلب من هنا.';
    END IF;
    v_supplier := CASE WHEN EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch AND name LIKE '%قطع الغيار%') THEN NULL ELSE v_buyer END;
    INSERT INTO public.branch_orders (branch_id, supplier_branch_id, period_days, note, created_by)
    VALUES (p_branch, v_supplier, p_days, NULLIF(btrim(COALESCE(p_note, '')), ''), me.name) RETURNING id INTO v_id;
    FOR l IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) LOOP
        v_qty := COALESCE(NULLIF(l ->> 'qty', '')::NUMERIC, 0);
        CONTINUE WHEN v_qty <= 0;
        SELECT * INTO tgt FROM public.inventory WHERE id = (l ->> 'target_inventory_id')::UUID;
        IF tgt.id IS NULL OR tgt.branch_id <> p_branch THEN
            RAISE EXCEPTION 'مادة مو من هذا الفرع: «%».', COALESCE(tgt.name, '—');
        END IF;
        -- The garage's item of the same name, when it has exactly one (for the record only).
        v_src := NULL;
        IF v_supplier IS NOT NULL THEN
            SELECT min(g.id::text)::uuid INTO v_src FROM public.inventory g
            WHERE g.branch_id = v_supplier AND btrim(public.inventory_norm(g.name)) = btrim(public.inventory_norm(tgt.name))
            HAVING count(*) = 1;
        END IF;
        INSERT INTO public.branch_order_lines (order_id, source_inventory_id, target_inventory_id, item_name, unit, factor, need, qty)
        VALUES (v_id, v_src, tgt.id, tgt.name, COALESCE(NULLIF(btrim(tgt.base_unit), ''), NULLIF(btrim(tgt.unit1), ''), 'قطعة'),
                1, GREATEST(COALESCE(NULLIF(l ->> 'need', '')::NUMERIC, 0), 0), v_qty);
        v_n := v_n + 1;
    END LOOP;
    IF v_n = 0 THEN RAISE EXCEPTION 'الطلب فارغ: اكتب عدد لمادة وحدة على الأقل.'; END IF;
    RETURN v_id;
END $$;

-- A manual line: the branch's own items, matching every word typed.
DROP FUNCTION IF EXISTS public.inventory_branch_pair_search(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.inventory_branch_item_search(p_branch UUID, p_q TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_words TEXT[] := ARRAY(SELECT w FROM unnest(string_to_array(btrim(public.inventory_norm(COALESCE(p_q, ''))), ' ')) w WHERE w <> '');
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF cardinality(v_words) = 0 THEN RETURN '[]'; END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('target_inventory_id', x.id, 'name', x.name, 'unit', x.unit, 'stock', x.stock) ORDER BY x.name), '[]')
    INTO v_out
    FROM (SELECT i.id, i.name, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), 'قطعة') AS unit, COALESCE(i.quantity, 0) AS stock
          FROM public.inventory i
          WHERE i.branch_id = p_branch AND i.item_kind IS DISTINCT FROM 'service'
            AND NOT EXISTS (SELECT 1 FROM unnest(v_words) w WHERE strpos(public.inventory_norm(i.name), w) = 0)
          ORDER BY i.name LIMIT 30) x;
    RETURN v_out;
END $$;

-- The sales check now covers every branch (with «فرع قطع الغيار»).
CREATE OR REPLACE FUNCTION public.inventory_order_sales_check(p_days INTEGER DEFAULT 7)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(LEAST(GREATEST(COALESCE(p_days, 7), 1), 90));
    v_branches UUID[];
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    v_branches := ARRAY(SELECT id FROM public.branches);
    IF to_regclass('pg_temp.osc_lines') IS NOT NULL THEN DROP TABLE pg_temp.osc_lines; END IF;
    CREATE TEMP TABLE osc_lines ON COMMIT DROP AS SELECT * FROM public.inventory_order_sales_lines(v_from, v_to, v_branches);
    SELECT jsonb_build_object('period_from', v_from, 'period_to', v_to,
        'branches', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'branch_id', b.id, 'murabba_until', public.inventory_murabba_until(b.id),
            'counted', (SELECT count(*) FROM osc_lines l WHERE l.branch_id = b.id AND l.why IS NULL),
            'murabba', (SELECT count(*) FROM osc_lines l WHERE l.branch_id = b.id AND l.why IS NULL AND l.src = 'murabba'),
            'system', (SELECT count(*) FROM osc_lines l WHERE l.branch_id = b.id AND l.why IS NULL AND l.src <> 'murabba'),
            'by_name', (SELECT count(*) FROM osc_lines l WHERE l.branch_id = b.id AND l.why IS NULL AND l.src = 'system_name'),
            'skipped', (SELECT count(*) FROM osc_lines l WHERE l.branch_id = b.id AND l.why IS NOT NULL),
            'skipped_total', (SELECT COALESCE(sum(l.total), 0) FROM osc_lines l WHERE l.branch_id = b.id AND l.why IS NOT NULL),
            'skipped_lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', x.item_name, 'why', x.why, 'n', x.n, 'total', x.total) ORDER BY x.total DESC), '[]')
                              FROM (SELECT l.item_name, l.why, count(*) AS n, sum(l.total) AS total FROM osc_lines l
                                    WHERE l.branch_id = b.id AND l.why IS NOT NULL GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 60) x))
            ORDER BY b.name) FROM public.branches b WHERE b.id = ANY(v_branches)), '[]'))
    INTO v_out;
    RETURN v_out;
END $$;

REVOKE ALL ON FUNCTION public.inventory_order_branches() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_order_branches() TO authenticated;
DO $$
DECLARE f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY['inventory_branch_needs(integer,uuid[],numeric)', 'branch_order_create(uuid,integer,jsonb,text)',
                             'inventory_branch_item_search(uuid,text)', 'inventory_order_sales_check(integer)'] LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
