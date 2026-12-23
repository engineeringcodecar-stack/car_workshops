-- 20261280_branch_needs_garage_match
-- «طلبيات الأفرع»: «رصيد الكراج» said «ما عنده» for 154 of the lines because only the exact same name counted
-- (owner, 2026-12-23: «مو شرط ترتبط بالكراج … حاول تبحث عن المواد يجوز تلگه ربط لان اختلاف بسيط بالتسميات»).
-- The garage stock stays information only (the need never depends on it). It is now found, in this order:
--   1. the saved link of «ربط بالكراج» (inventory_item_links kind 'link');
--   2. the same name (one garage item with it);
--   3. a close name: shares a word and every code (numbers like 31U0B, 5w30, 205/60/16; a model year is not a code),
--      with a name score of 0.5 when a code of 3+ characters matches, else 0.7. Shown as «≈» with the garage name.
-- The garage stock is given in the garage item's own unit when it differs from the branch unit.

CREATE OR REPLACE FUNCTION public.inventory_name_codes(p text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(array_agg(DISTINCT w), '{}')
    FROM regexp_split_to_table(translate(lower(COALESCE(p, '')), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^a-z0-9]+') w
    WHERE w ~ '[0-9]' AND w !~ '^(19|20)[0-9]{2}$'
$$;

CREATE OR REPLACE FUNCTION public.inventory_name_words(p text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(array_agg(DISTINCT w), '{}')
    FROM unnest(public.inventory_name_tokens(p)) w
    WHERE w ~ '^[ء-ي]{2,}$' OR w ~ '^[a-z]{3,}$'
$$;

-- 0 = a code of a is missing from b; 1 = all codes found (or a has none); 2 = all found and one has 3+ characters.
-- A code is found when equal, or when one holds the other and the shorter has 3+ digits (714a in aa5z714a).
CREATE OR REPLACE FUNCTION public.inventory_codes_match(a text[], b text[])
RETURNS int LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN EXISTS (SELECT 1 FROM unnest(a) c WHERE NOT EXISTS (
                SELECT 1 FROM unnest(b) d WHERE d = c
                   OR (length(regexp_replace(CASE WHEN length(c) <= length(d) THEN c ELSE d END, '[^0-9]', '', 'g')) >= 3
                       AND (strpos(d, c) > 0 OR strpos(c, d) > 0)))) THEN 0
        WHEN EXISTS (SELECT 1 FROM unnest(a) c WHERE length(c) >= 3) THEN 2
        ELSE 1 END
$$;

CREATE OR REPLACE FUNCTION public.inventory_branch_needs(p_days integer DEFAULT 7, p_branches uuid[] DEFAULT NULL::uuid[], p_margin numeric DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    IF to_regclass('pg_temp.bn_garage') IS NOT NULL THEN DROP TABLE pg_temp.bn_garage; END IF;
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
    CREATE TEMP TABLE bn_garage ON COMMIT DROP AS
    SELECT g.id, g.name, btrim(public.inventory_norm(g.name)) AS k, public.inventory_name_tokens(g.name) AS t,
           public.inventory_name_codes(g.name) AS c, public.inventory_name_words(g.name) AS w, COALESCE(g.quantity, 0) AS stock,
           COALESCE(NULLIF(btrim(g.base_unit), ''), NULLIF(btrim(g.unit1), ''), 'قطعة') AS unit
    FROM public.inventory g
    WHERE g.branch_id = v_buyer AND g.item_kind IS DISTINCT FROM 'service';
    -- The garage's words, to reach only the items that share a word with the line.
    IF to_regclass('pg_temp.bn_gw') IS NOT NULL THEN DROP TABLE pg_temp.bn_gw; END IF;
    CREATE TEMP TABLE bn_gw ON COMMIT DROP AS SELECT DISTINCT unnest(g.w) AS word, g.id FROM bn_garage g;
    CREATE INDEX ON bn_gw (word);
    CREATE INDEX ON bn_garage (id);
    CREATE INDEX ON bn_garage (k);
    ANALYZE bn_gw; ANALYZE bn_garage;
    WITH ordered AS (
        SELECT l.target_inventory_id, sum(l.qty / l.factor) AS q
        FROM public.branch_order_lines l JOIN public.branch_orders o ON o.id = l.order_id
        WHERE o.status <> 'cancelled' AND o.created_at >= public.sales_day_start(v_from)
        GROUP BY 1
    ), base AS (
        SELECT b.*, COALESCE(o.q, 0) AS asked,
               GREATEST(ceil((b.sold - b.stock) * (1 + v_margin / 100) - COALESCE(o.q, 0) - 0.000001), 0) AS need
        FROM bn_items b
        LEFT JOIN ordered o ON o.target_inventory_id = b.id
        WHERE b.sold > b.stock
    ), lines AS (
        SELECT b.*, m.id AS garage_id, m.name AS garage_name, m.stock AS garage_stock, m.unit AS garage_unit, m.how AS garage_how
        FROM base b
        CROSS JOIN LATERAL (SELECT public.inventory_name_tokens(b.name) AS t, public.inventory_name_codes(b.name) AS c,
                                   public.inventory_name_words(b.name) AS w) bt
        LEFT JOIN LATERAL (
            SELECT x.* FROM (
                SELECT g.id, g.name, g.stock, g.unit, 'link'::text AS how, 1 AS pr, 1::numeric AS sc
                FROM public.inventory_item_links lk JOIN bn_garage g ON g.id = lk.garage_item_id
                WHERE lk.item_id = b.id AND lk.kind = 'link'
                UNION ALL
                SELECT g.id, g.name, g.stock, g.unit, 'name', 2, 1
                FROM bn_garage g WHERE g.k = b.k AND (SELECT count(*) FROM bn_garage g2 WHERE g2.k = b.k) = 1
                UNION ALL
                (SELECT g.id, g.name, g.stock, g.unit, 'approx', 3, public.inventory_name_score(bt.t, g.t)
                 FROM bn_garage g
                 WHERE g.id IN (SELECT gw.id FROM bn_gw gw WHERE gw.word = ANY(bt.w))
                   AND CASE public.inventory_codes_match(bt.c, g.c)
                           WHEN 2 THEN public.inventory_name_score(bt.t, g.t) >= 0.5
                           WHEN 1 THEN public.inventory_name_score(bt.t, g.t) >= 0.7
                           ELSE false END
                 ORDER BY public.inventory_name_score(bt.t, g.t) DESC LIMIT 1)
            ) x ORDER BY x.pr, x.sc DESC LIMIT 1) m ON b.need > 0
    )
    SELECT jsonb_build_object(
        'buyer', v_buyer, 'branches', to_jsonb(v_branches), 'margin', v_margin, 'period_from', v_from, 'period_to', v_to,
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'branch_id', l.branch_id, 'target_inventory_id', l.id, 'name', l.name, 'unit', l.unit, 'supplier', l.supplier,
                    'sold', round(l.sold, 3), 'stock', round(l.stock, 3), 'ordered', round(l.asked, 3), 'need', l.need,
                    'garage_stock', round(l.garage_stock, 3), 'garage_unit', l.garage_unit,
                    'garage_name', l.garage_name, 'garage_how', l.garage_how,
                    'garage_has', l.garage_id IS NOT NULL)
                ORDER BY l.branch_id, l.name) FROM lines l WHERE l.need > 0), '[]'))
    INTO v_out;
    RETURN v_out;
END $function$;
