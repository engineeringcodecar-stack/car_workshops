-- 20261277 — «تحتاج مراجعة»: tie a branch item to the garage item it is, when the names differ (owner, 2026-12-22:
-- «اختلاف اسماء … تطابق اسماء وتسوي معادله تربطهن»). 151 of the 162 review lines are a branch item the garage has
-- under another spelling («فالفولاين رصاصي 0w20» / «فالفولاين رصاصي 0w_20»), or does not stock at all (parts
-- الصناعية buys itself).
--   • inventory_item_links: one row per branch item. kind 'link' = this garage item (garage_item_id); 'own' = the
--     branch buys it itself (out of the garage's order and of the review; still in the branch's own order);
--     'none' = undone (rows are never deleted).
--   • inventory_name_tokens(): a name as its words (أ/إ/آ → ا, ة → ه, ى → ي, signs to spaces, letters and digits
--     apart: «0w_20» = «0w20» = «0 w 20»); inventory_link_suggestions(): for branch items, the garage items sharing
--     the most words (share of words, 0–1) with the unit conversion each would need.
--   • inventory_item_link_set(): «اربط» / «الفرع يشتريها» / undo. A link must convert the branch's unit.
--   • inventory_purchase_order: a linked item counts for its garage item; 'own' items leave the review. Review rows
--     carry the item id. Everything else as 20261271.
--   • Starting links: every review item whose words equal one garage item's words exactly (and only that one), when
--     the units convert — e.g. «كاسترول ايدج 0W20» → «كاسترول ايدج 0W-20». The rest are offered on the page.
-- Writes only the new table.

CREATE TABLE IF NOT EXISTS public.inventory_item_links (
    item_id UUID PRIMARY KEY REFERENCES public.inventory(id) ON DELETE CASCADE,
    garage_item_id UUID REFERENCES public.inventory(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('link', 'own', 'none')),
    score NUMERIC,
    set_by TEXT, set_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (kind <> 'link' OR garage_item_id IS NOT NULL)
);
ALTER TABLE public.inventory_item_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_item_links FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.inventory_item_links IS '«اربط بمادة الكراج» (20261277): a branch item and the garage item it is (link), or bought by the branch itself (own). Through inventory_item_link_set only.';

CREATE OR REPLACE FUNCTION public.inventory_name_tokens(p TEXT)
RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(array_agg(DISTINCT w ORDER BY w), '{}')
    FROM regexp_split_to_table(
        regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
            translate(lower(COALESCE(p, '')), 'أإآٱةى', 'ااااهي'),
            '[()\-_/\\,.*+\[\]:؛،"''#]', ' ', 'g'),
            '([a-z])([0-9])', '\1 \2', 'g'), '([0-9])([a-z])', '\1 \2', 'g'),
            '([^a-z0-9 ])([0-9])', '\1 \2', 'g'), '([0-9])([^a-z0-9 ])', '\1 \2', 'g'),
        '\s+') w
    WHERE w <> ''
$$;

-- Share of words two names have in common (0–1).
CREATE OR REPLACE FUNCTION public.inventory_name_score(a TEXT[], b TEXT[])
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN cardinality(a) = 0 OR cardinality(b) = 0 THEN 0
                ELSE round(cardinality(ARRAY(SELECT unnest(a) INTERSECT SELECT unnest(b)))::numeric
                           / cardinality(ARRAY(SELECT unnest(a) UNION SELECT unnest(b))), 3) END
$$;

CREATE OR REPLACE FUNCTION public.inventory_link_suggestions(p_ids UUID[])
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_buyer UUID := public.inventory_garage_branch(); v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    WITH src AS (
        SELECT i.id, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), ''), 'قطعة') AS unit, public.inventory_name_tokens(i.name) AS t
        FROM public.inventory i WHERE i.id = ANY(p_ids)
    ), g AS (
        SELECT gi.id, gi.name, NULLIF(btrim(gi.supplier), '') AS supplier, COALESCE(gi.quantity, 0) AS stock,
               COALESCE(NULLIF(btrim(gi.base_unit), ''), NULLIF(btrim(gi.unit1), ''), 'قطعة') AS unit, public.inventory_name_tokens(gi.name) AS t
        FROM public.inventory gi WHERE gi.branch_id = v_buyer AND gi.item_kind IS DISTINCT FROM 'service'
    ), gw AS (
        SELECT g.id, u.w FROM g CROSS JOIN LATERAL unnest(g.t) AS u(w) WHERE length(u.w) >= 2
    ), cand AS (
        SELECT DISTINCT s.id AS sid, gw.id AS gid FROM src s CROSS JOIN LATERAL unnest(s.t) AS sw(w) JOIN gw ON gw.w = sw.w WHERE length(sw.w) >= 2
    ), sc AS (
        SELECT c.sid, g.id AS gid, g.name, g.unit, g.supplier, g.stock, public.inventory_name_score(s.t, g.t) AS score,
               public.inventory_stock_per_package((SELECT x FROM public.inventory x WHERE x.id = g.id), s.unit) AS factor
        FROM cand c JOIN src s ON s.id = c.sid JOIN g ON g.id = c.gid
    ), top AS (
        SELECT sc.*, row_number() OVER (PARTITION BY sc.sid ORDER BY sc.score DESC, sc.name) AS rn FROM sc WHERE sc.score >= 0.2
    )
    SELECT COALESCE(jsonb_object_agg(x.sid, x.c), '{}') INTO v_out
    FROM (SELECT t.sid, jsonb_agg(jsonb_build_object('garage_item_id', t.gid, 'name', t.name, 'unit', t.unit, 'supplier', t.supplier,
                                                     'stock', t.stock, 'score', t.score, 'factor', t.factor) ORDER BY t.rn) AS c
          FROM top t WHERE t.rn <= 3 GROUP BY t.sid) x;
    RETURN v_out;
END $$;

CREATE OR REPLACE FUNCTION public.inventory_item_link_set(p_item UUID, p_kind TEXT, p_garage UUID DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE; it public.inventory%ROWTYPE; g public.inventory%ROWTYPE; v_buyer UUID := public.inventory_garage_branch();
BEGIN
    me := public.inventory_require_manager();
    SELECT * INTO it FROM public.inventory WHERE id = p_item;
    IF it.id IS NULL OR it.branch_id = v_buyer THEN RAISE EXCEPTION 'المادة لازم تكون من فرع غير الكراج.'; END IF;
    IF p_kind NOT IN ('link', 'own', 'none') THEN RAISE EXCEPTION 'نوع غلط: %', p_kind; END IF;
    IF p_kind = 'link' THEN
        SELECT * INTO g FROM public.inventory WHERE id = p_garage;
        IF g.id IS NULL OR g.branch_id <> v_buyer THEN RAISE EXCEPTION 'اختار مادة من مخزن الكراج.'; END IF;
        IF public.inventory_stock_per_package(g, COALESCE(NULLIF(btrim(it.base_unit), ''), NULLIF(btrim(it.unit1), ''), 'قطعة')) IS NULL THEN
            RAISE EXCEPTION 'وحدة «%» (%) ما موجودة بتعبئة «%» بالكراج: صحّح التعبئة بالمخزن أول.', it.name,
                COALESCE(NULLIF(btrim(it.base_unit), ''), NULLIF(btrim(it.unit1), ''), 'قطعة'), g.name;
        END IF;
    END IF;
    INSERT INTO public.inventory_item_links (item_id, garage_item_id, kind, score, set_by, set_at)
    VALUES (p_item, CASE WHEN p_kind = 'link' THEN p_garage END, p_kind,
            CASE WHEN p_kind = 'link' THEN public.inventory_name_score(public.inventory_name_tokens(it.name), public.inventory_name_tokens(g.name)) END, me.name, now())
    ON CONFLICT (item_id) DO UPDATE SET garage_item_id = EXCLUDED.garage_item_id, kind = EXCLUDED.kind, score = EXCLUDED.score,
                                        set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
END $$;

-- The links in force, for the page (to see and undo them).
CREATE OR REPLACE FUNCTION public.inventory_item_links_list()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    SELECT COALESCE(jsonb_agg(jsonb_build_object('item_id', l.item_id, 'branch_id', b.branch_id, 'name', b.name, 'kind', l.kind,
                                                 'garage_name', g.name, 'score', l.score, 'set_by', l.set_by, 'set_at', l.set_at)
                              ORDER BY l.set_at DESC), '[]')
    INTO v_out
    FROM public.inventory_item_links l JOIN public.inventory b ON b.id = l.item_id LEFT JOIN public.inventory g ON g.id = l.garage_item_id
    WHERE l.kind IN ('link', 'own');
    RETURN v_out;
END $$;

-- «من الشركات» with the links.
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
    ), garage_all AS (
        SELECT p.* FROM po_items p WHERE p.branch_id = v_buyer
    ), links AS (
        -- «اربط» (20261277): a branch item tied by hand (or by an exact-word match) to a garage item of another name;
        -- «own»: the branch buys it itself, so the garage's order leaves it out.
        SELECT l.item_id, l.garage_item_id, l.kind FROM public.inventory_item_links l WHERE l.kind IN ('link', 'own')
    ), branch_need AS (
        -- Each branch item that needs stock, its need in its own unit and, when the garage holds the same item with
        -- that unit, in the garage item's default unit.
        SELECT b.id, b.branch_id, b.k, b.name, b.unit, GREATEST(b.sold - b.stock, 0) AS need,
               COALESCE(gl.id, gn.id) AS buyer_id,
               CASE WHEN COALESCE(gl.id, gn.id) IS NULL THEN NULL
                    ELSE public.inventory_stock_per_package((SELECT x FROM public.inventory x WHERE x.id = COALESCE(gl.id, gn.id)), b.unit) END AS factor,
               lk.item_id IS NULL AND EXISTS (SELECT 1 FROM twins t WHERE t.branch_id = b.branch_id AND t.k = b.k) AS twin
        FROM po_items b
        LEFT JOIN links lk ON lk.item_id = b.id
        LEFT JOIN garage_all gl ON lk.kind = 'link' AND gl.id = lk.garage_item_id
        LEFT JOIN buyer gn ON lk.item_id IS NULL AND gn.k = b.k
        WHERE b.branch_id <> v_buyer AND lk.kind IS DISTINCT FROM 'own'
    ), counted AS (
        SELECT * FROM branch_need WHERE need > 0 AND NOT twin AND buyer_id IS NOT NULL AND factor IS NOT NULL
    ), lines AS (
        SELECT g.id, g.name, g.supplier, g.unit, g.stock, g.sold AS buyer_sales,
               COALESCE((SELECT jsonb_object_agg(x.branch_id, round(x.q, 3)) FROM (SELECT c.branch_id, sum(c.need * c.factor) AS q FROM counted c WHERE c.buyer_id = g.id GROUP BY 1) x), '{}') AS needs,
               COALESCE((SELECT sum(c.need * c.factor) FROM counted c WHERE c.buyer_id = g.id), 0) AS need_total
        FROM garage_all g
        WHERE EXISTS (SELECT 1 FROM buyer bb WHERE bb.id = g.id) OR EXISTS (SELECT 1 FROM counted c WHERE c.buyer_id = g.id)
    ), calc AS (
        SELECT l.*, l.need_total + GREATEST(l.buyer_sales, 0) AS total,
               (l.need_total + GREATEST(l.buyer_sales, 0)) * (1 + v_margin / 100) AS with_margin,
               ceil((l.need_total + GREATEST(l.buyer_sales, 0)) * (1 + v_margin / 100) - l.stock) AS ord
        FROM lines l
    ), review AS (
        SELECT b.id, b.name, b.branch_id, b.unit, round(b.need, 3) AS need,
               CASE WHEN b.twin THEN 'twins' WHEN b.buyer_id IS NULL THEN 'no_buyer' ELSE 'unit' END AS reason
        FROM branch_need b WHERE b.need > 0 AND (b.twin OR b.buyer_id IS NULL OR b.factor IS NULL)
        UNION ALL
        SELECT p.id, p.name, p.branch_id, p.unit, round(GREATEST(p.sold - p.stock, 0), 3), 'twins'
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

-- Starting links: review items (sold in the last 90 days, no garage item of the same name) whose words equal exactly
-- one garage item's words, when the units convert.
WITH garage AS (
    SELECT g.id, public.inventory_name_tokens(g.name) AS t, btrim(public.inventory_norm(g.name)) AS k
    FROM public.inventory g WHERE g.branch_id = public.inventory_garage_branch() AND g.item_kind IS DISTINCT FROM 'service'
), sold AS (
    SELECT DISTINCT h.inventory_id FROM public.sales_history h WHERE h.sold_at >= now() - interval '90 days' AND h.inventory_id IS NOT NULL
    UNION SELECT DISTINCT l.inventory_id FROM public.inventory_sale_lines l WHERE l.inventory_id IS NOT NULL
), br AS (
    SELECT b.id, b.name, b.base_unit, b.unit1, public.inventory_name_tokens(b.name) AS t
    FROM public.inventory b
    WHERE b.branch_id <> public.inventory_garage_branch() AND b.item_kind IS DISTINCT FROM 'service' AND NOT b.order_excluded
      AND b.branch_id IN (SELECT id FROM public.branches WHERE name NOT LIKE '%قطع الغيار%')
      AND b.id IN (SELECT inventory_id FROM sold)
      AND NOT EXISTS (SELECT 1 FROM garage g WHERE g.k = btrim(public.inventory_norm(b.name)))
      AND NOT EXISTS (SELECT 1 FROM public.inventory_item_links l WHERE l.item_id = b.id)
), m AS (
    SELECT br.id, (array_agg(g.id))[1] AS gid, count(*) AS n
    FROM br JOIN garage g ON g.t = br.t AND cardinality(br.t) > 0
    GROUP BY br.id
)
INSERT INTO public.inventory_item_links (item_id, garage_item_id, kind, score, set_by)
SELECT m.id, m.gid, 'link', 1, 'تلقائي (20261277)'
FROM m JOIN public.inventory b ON b.id = m.id
WHERE m.n = 1
  AND public.inventory_stock_per_package((SELECT x FROM public.inventory x WHERE x.id = m.gid),
                                         COALESCE(NULLIF(btrim(b.base_unit), ''), NULLIF(btrim(b.unit1), ''), 'قطعة')) IS NOT NULL
ON CONFLICT (item_id) DO NOTHING;

DO $$
DECLARE f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY['inventory_link_suggestions(uuid[])', 'inventory_item_link_set(uuid,text,uuid)', 'inventory_item_links_list()', 'inventory_purchase_order(integer,numeric,uuid[],uuid)'] LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
    END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.inventory_name_tokens(TEXT), public.inventory_name_score(TEXT[], TEXT[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
