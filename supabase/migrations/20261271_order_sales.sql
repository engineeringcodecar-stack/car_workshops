-- 20261271 — «طلب البضاعة»: the sales behind the orders, a margin on branch orders, manual lines (owner, 2026-12-22).
--
-- 1. The sales (owner: «الاثنين»). Murabba records every sale, linked to its item; the system only knows what goes
--    through a work order, and many materials there are written by hand. So, per branch:
--      • Murabba (sales_history) for every day up to the last day imported for that branch (inventory_murabba_until);
--      • the system (sales_ledger, not Murabba) for the days after it.
--    A system line with no stock link but a material name («فلتر زيت المحرك: pf48 تيباو») is matched to the branch item
--    of that name (the text after «:»), only when exactly one item has it, and its unit is the level whose selling price
--    is nearest the line's unit price (within 25%). Anything not matched is not guessed: it is returned with a reason
--    (why: no_item / many / unit) so the page can show what was left out. Inter-branch sales never count.
--    inventory_order_sales_lines() is the one source for «من الشركات» and «بين الأفرع».
-- 2. «بين الأفرع» gets a margin, the same way as the purchase order: need = (sales − stock) × (1 + margin) − already
--    asked in the period, rounded up to whole branch units; what is sent now is whole branch units too. The lines carry
--    the branch's sales and stock (in the garage unit) for the table.
-- 3. inventory_branch_pair_search(): any item the branch and the garage both have, by name, for a manual line.
-- No table changes; nothing here writes stock or orders. inventory_purchase_order is unchanged but for its sales.

-- The last day (Baghdad) of Murabba sales imported for a branch; NULL when none.
CREATE OR REPLACE FUNCTION public.inventory_murabba_until(p_branch UUID)
RETURNS DATE LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT (max(h.sold_at) AT TIME ZONE 'Asia/Baghdad')::date FROM public.sales_history h WHERE h.branch_id = p_branch AND h.source = 'murabba'
$$;

-- Every sold line of the period for the branches, with its quantity in the item's default unit.
-- why IS NULL = counted; else the reason it is not.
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
        SELECT g.branch_id, g.inventory_id, g.sold_at, g.item_name, g.qty, g.unit, g.total, g.is_service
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
    SELECT s.branch_id, s.inventory_id, public.inventory_ledger_base_qty(i, s.qty, s.unit), 'system', (s.sold_at AT TIME ZONE 'Asia/Baghdad')::date,
           s.item_name, s.qty, s.unit, s.total,
           CASE WHEN public.inventory_ledger_base_qty(i, s.qty, s.unit) IS NULL THEN 'unit' END
    FROM s JOIN public.inventory i ON i.id = s.inventory_id
    UNION ALL
    SELECT p.branch_id, p.item_id, p.qty * p.f, 'system_name', (p.sold_at AT TIME ZONE 'Asia/Baghdad')::date, p.item_name, p.qty, p.unit, p.total,
           CASE WHEN p.item_id IS NULL THEN CASE WHEN cardinality(p.ids) > 1 THEN 'many' ELSE 'no_item' END
                WHEN p.f IS NULL THEN 'unit' END
    FROM picked p
$$;

-- What the orders count, per branch, for the page: where the sales come from and what was left out.
CREATE OR REPLACE FUNCTION public.inventory_order_sales_check(p_days INTEGER DEFAULT 7)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_branches UUID[];
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    v_branches := ARRAY(SELECT id FROM public.branches WHERE name NOT LIKE '%قطع الغيار%');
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

-- What each branch needs from the garage, and how much the garage can send now.
DROP FUNCTION IF EXISTS public.inventory_branch_needs(INTEGER, UUID[]);
CREATE OR REPLACE FUNCTION public.inventory_branch_needs(p_days INTEGER DEFAULT 7, p_branches UUID[] DEFAULT NULL, p_margin NUMERIC DEFAULT 10)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_margin NUMERIC := GREATEST(COALESCE(p_margin, 10), 0);
    v_buyer UUID := public.inventory_garage_branch();
    v_branches UUID[];
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF v_buyer IS NULL THEN RAISE EXCEPTION 'ما لگيت فرع الكراج.'; END IF;
    v_branches := ARRAY(SELECT b.id FROM public.branches b
                        WHERE b.id <> v_buyer AND b.name NOT LIKE '%قطع الغيار%' AND (p_branches IS NULL OR b.id = ANY(p_branches)));

    IF to_regclass('pg_temp.bn_items') IS NOT NULL THEN DROP TABLE pg_temp.bn_items; END IF;
    CREATE TEMP TABLE bn_items ON COMMIT DROP AS
    SELECT i.id, i.branch_id, i.name, btrim(public.inventory_norm(i.name)) AS k,
           COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), 'قطعة') AS unit,
           COALESCE(i.quantity, 0) AS stock, 0::NUMERIC AS sold
    FROM public.inventory i
    WHERE (i.branch_id = v_buyer OR i.branch_id = ANY(v_branches))
      AND i.item_kind IS DISTINCT FROM 'service' AND NOT i.order_excluded;

    UPDATE bn_items p SET sold = s.q
    FROM (SELECT x.inventory_id, sum(x.base_qty) AS q
          FROM public.inventory_order_sales_lines(v_from, v_to, v_branches || v_buyer) x
          WHERE x.why IS NULL AND x.inventory_id IN (SELECT id FROM bn_items)
          GROUP BY x.inventory_id) s
    WHERE s.inventory_id = p.id;

    WITH twins AS (
        SELECT branch_id, k FROM bn_items GROUP BY branch_id, k HAVING count(*) > 1
    ), garage AS (
        SELECT p.* FROM bn_items p
        WHERE p.branch_id = v_buyer AND NOT EXISTS (SELECT 1 FROM twins t WHERE t.branch_id = p.branch_id AND t.k = p.k)
    ), period_lines AS (
        -- Orders of the period: the stock does not move with them, so they are taken off here instead.
        SELECT l.* FROM public.branch_order_lines l JOIN public.branch_orders o ON o.id = l.order_id
        WHERE o.status <> 'cancelled' AND o.created_at >= public.sales_day_start(v_from)
    ), open_qty AS (
        SELECT target_inventory_id, sum(qty) AS q FROM period_lines GROUP BY 1
    ), promised AS (
        SELECT source_inventory_id, sum(qty) AS q FROM period_lines GROUP BY 1
    ), need AS (
        SELECT b.id AS target_id, b.branch_id, b.name, b.unit AS branch_unit, g.id AS source_id, g.unit, g.stock AS garage_stock, g.sold AS garage_sold,
               GREATEST(g.stock - GREATEST(g.sold, 0) - COALESCE((SELECT pr.q FROM promised pr WHERE pr.source_inventory_id = g.id), 0), 0) AS available,
               public.inventory_stock_per_package((SELECT x FROM public.inventory x WHERE x.id = g.id), b.unit) AS factor,
               b.sold, b.stock
        FROM bn_items b
        JOIN garage g ON g.k = b.k
        WHERE b.branch_id <> v_buyer AND b.sold > b.stock
          AND NOT EXISTS (SELECT 1 FROM twins t WHERE t.branch_id = b.branch_id AND t.k = b.k)
    ), lines AS (
        -- In whole branch units: (sales − stock) × (1 + margin) − asked already, rounded up.
        SELECT n.*, COALESCE(o.q, 0) AS ordered,
               GREATEST(ceil((n.sold - n.stock) * (1 + v_margin / 100) - COALESCE(o.q, 0) / n.factor - 0.000001), 0) AS need_b
        FROM need n LEFT JOIN open_qty o ON o.target_inventory_id = n.target_id
        WHERE n.factor IS NOT NULL
    ), share AS (
        SELECT l.*, l.need_b * l.factor AS need_g, sum(l.need_b * l.factor) OVER (PARTITION BY l.source_id) AS all_need
        FROM lines l WHERE l.need_b > 0
    ), alloc AS (
        SELECT s.*, CASE WHEN s.all_need <= s.available THEN s.need_g
                         ELSE floor(s.need_g * s.available / NULLIF(s.all_need, 0) / s.factor + 0.000001) * s.factor END AS send_now
        FROM share s
    )
    SELECT jsonb_build_object(
        'buyer', v_buyer, 'branches', to_jsonb(v_branches), 'margin', v_margin, 'period_from', v_from, 'period_to', v_to,
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'branch_id', a.branch_id, 'target_inventory_id', a.target_id, 'source_inventory_id', a.source_id,
                    'name', a.name, 'unit', a.unit, 'branch_unit', a.branch_unit, 'factor', a.factor,
                    'branch_sold', round(a.sold * a.factor, 3), 'branch_stock', round(a.stock * a.factor, 3), 'ordered', round(a.ordered, 3),
                    'need', round(a.need_g, 3), 'garage_stock', a.garage_stock, 'garage_sold', round(GREATEST(a.garage_sold, 0), 3),
                    'available', round(a.available, 3),
                    'send_now', round(COALESCE(a.send_now, 0), 3), 'waiting', round(a.need_g - COALESCE(a.send_now, 0), 3),
                    'shared', a.all_need > a.available)
                ORDER BY a.branch_id, a.name) FROM alloc a), '[]'))
    INTO v_out;
    RETURN v_out;
END $$;

-- A manual line: items the branch and the garage both have by name (one of each), matching every word typed.
CREATE OR REPLACE FUNCTION public.inventory_branch_pair_search(p_branch UUID, p_q TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_buyer UUID := public.inventory_garage_branch();
    v_words TEXT[] := ARRAY(SELECT w FROM unnest(string_to_array(btrim(public.inventory_norm(COALESCE(p_q, ''))), ' ')) w WHERE w <> '');
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF cardinality(v_words) = 0 THEN RETURN '[]'; END IF;
    WITH items AS (
        SELECT i.*, btrim(public.inventory_norm(i.name)) AS k
        FROM public.inventory i
        WHERE i.branch_id IN (v_buyer, p_branch) AND i.item_kind IS DISTINCT FROM 'service'
          AND NOT EXISTS (SELECT 1 FROM unnest(v_words) w WHERE strpos(public.inventory_norm(i.name), w) = 0)
    ), one AS (
        SELECT branch_id, k FROM items GROUP BY 1, 2 HAVING count(*) = 1
    ), pairs AS (
        SELECT b.id AS target_id, g.id AS source_id, g.name, COALESCE(NULLIF(btrim(g.base_unit), ''), NULLIF(btrim(g.unit1), ''), 'قطعة') AS unit,
               COALESCE(NULLIF(btrim(b.base_unit), ''), NULLIF(btrim(b.unit1), ''), 'قطعة') AS branch_unit,
               public.inventory_stock_per_package((SELECT x FROM public.inventory x WHERE x.id = g.id), COALESCE(NULLIF(btrim(b.base_unit), ''), NULLIF(btrim(b.unit1), ''), 'قطعة')) AS factor,
               COALESCE(b.quantity, 0) AS b_stock, COALESCE(g.quantity, 0) AS g_stock
        FROM items b JOIN items g ON g.k = b.k AND g.branch_id = v_buyer
        WHERE b.branch_id = p_branch
          AND EXISTS (SELECT 1 FROM one o WHERE o.branch_id = b.branch_id AND o.k = b.k)
          AND EXISTS (SELECT 1 FROM one o WHERE o.branch_id = g.branch_id AND o.k = g.k)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('target_inventory_id', p.target_id, 'source_inventory_id', p.source_id, 'name', p.name,
                                                 'unit', p.unit, 'branch_unit', p.branch_unit, 'factor', p.factor,
                                                 'branch_stock', round(p.b_stock * p.factor, 3), 'garage_stock', p.g_stock) ORDER BY p.name), '[]')
    INTO v_out
    FROM (SELECT * FROM pairs WHERE factor IS NOT NULL ORDER BY name LIMIT 30) p;
    RETURN v_out;
END $$;

-- «من الشركات»: the same function as 20261269, with its sales from inventory_order_sales_lines.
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

    -- Sales: Murabba up to its last imported day per branch, the system after it (20261271).
    UPDATE po_items p SET sold = s.q
    FROM (SELECT x.inventory_id, sum(x.base_qty) AS q
          FROM public.inventory_order_sales_lines(v_from, v_to, v_branches || v_buyer) x
          WHERE x.why IS NULL AND x.inventory_id IN (SELECT id FROM po_items)
          GROUP BY x.inventory_id) s
    WHERE s.inventory_id = p.id;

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
-- The line source and the helper are called only from the functions above (they are SECURITY DEFINER themselves).
REVOKE ALL ON FUNCTION public.inventory_order_sales_lines(DATE, DATE, UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_murabba_until(UUID) FROM PUBLIC, anon, authenticated;
DO $$
DECLARE f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY['inventory_order_sales_check(integer)', 'inventory_branch_needs(integer,uuid[],numeric)',
                             'inventory_branch_pair_search(uuid,text)', 'inventory_purchase_order(integer,numeric,uuid[],uuid)'] LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
