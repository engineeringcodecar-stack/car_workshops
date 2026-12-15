-- ════════════════════════════════════════════════════════════════════════════
-- 20261247 — Inventory summary, phase 1 (Migration A): main categories, brands,
-- the first-pass classification, and the dollar rate.
--
--   • product_categories: the 11 main categories («زيوت» … «أخرى»), «خدمات» is_service.
--   • brands (name + aliases): the oil brands, with spelling variants folded into one
--     (ليكي مولي / لكوي مولي → ليكوي مولي, شل هيلوكس → شل, موبيل 1 → موبيل).
--     More brands are added from «تصنيف المواد» (brand_upsert): inventory.category mixes
--     brands and suppliers, so a value becomes a brand only when the owner says it is one.
--   • inventory.main_category_id / brand_id (both nullable) + classified_by_hand.
--   • inventory_classify(): the category from the item's name, the brand from
--     inventory.category, else from a brand name in the item's name. Never touches a
--     row with classified_by_hand = true.
--   • inventory_classify_set / _reset / _stats, brand_upsert: the «تصنيف المواد» page.
--   • goal_settings.usd_rate (default 1310, the app's fixed rate in currencyService.ts)
--     + inventory_unit_cost(): the cost of one unit in dinars,
--     COALESCE(NULLIF(purchase_price,0), last_purchase_price), × usd_rate when the item's
--     purchase_currency is 'USD' (both prices are taken in that currency).
--
-- Owner and Admin only (inventory_require_manager(): the same check as goal_require_manager()). Nothing here changes an existing
-- column or function: inventory only gains three columns. The audit trigger on
-- inventory watches a fixed column list, so filling the new columns writes no audit rows.
-- Safe to run twice.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Tables ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.product_categories (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name       TEXT NOT NULL UNIQUE,
    sort       INTEGER NOT NULL DEFAULT 0,
    is_service BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.brands (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name       TEXT NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    aliases    TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID REFERENCES public.employees(id) ON DELETE SET NULL
);

ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS main_category_id UUID REFERENCES public.product_categories(id) ON DELETE SET NULL;
ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS brand_id UUID REFERENCES public.brands(id) ON DELETE SET NULL;
ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS classified_by_hand BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS inventory_main_category_idx ON public.inventory (main_category_id);
CREATE INDEX IF NOT EXISTS inventory_brand_idx ON public.inventory (brand_id);

ALTER TABLE public.goal_settings ADD COLUMN IF NOT EXISTS usd_rate NUMERIC NOT NULL DEFAULT 1310;
DO $$ BEGIN
    ALTER TABLE public.goal_settings ADD CONSTRAINT goal_settings_usd_rate_check CHECK (usd_rate > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Read: staff (the names show next to items). Write: only through the functions below.
ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS product_categories_read ON public.product_categories;
CREATE POLICY product_categories_read ON public.product_categories FOR SELECT TO authenticated USING ((SELECT public.is_staff()));
DROP POLICY IF EXISTS brands_read ON public.brands;
CREATE POLICY brands_read ON public.brands FOR SELECT TO authenticated USING ((SELECT public.is_staff()));
REVOKE ALL ON public.product_categories, public.brands FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.product_categories, public.brands FROM authenticated;
GRANT SELECT ON public.product_categories, public.brands TO authenticated;

-- ── 2. Seed ──────────────────────────────────────────────────────────────────
INSERT INTO public.product_categories (name, sort, is_service) VALUES
    ('زيوت', 1, FALSE), ('فلاتر', 2, FALSE), ('دسكات وفرامل', 3, FALSE), ('بلكات', 4, FALSE),
    ('بطاريات', 5, FALSE), ('إطارات', 6, FALSE), ('ماء راديتر', 7, FALSE), ('مضافات ومنظفات', 8, FALSE),
    ('هايدروليك', 9, FALSE), ('خدمات', 10, TRUE), ('أخرى', 11, FALSE)
ON CONFLICT (name) DO UPDATE SET sort = EXCLUDED.sort, is_service = EXCLUDED.is_service;

-- Aliases are matched after inventory_norm() (lower case, أ/إ/آ → ا, ى → ي, ة → ه).
INSERT INTO public.brands (name, aliases) VALUES
    ('كاسترول',    ARRAY['castrol']),
    ('فالفولاين',  ARRAY['valvoline', 'فالفلاين', 'فالفولين']),
    ('ليكوي مولي', ARRAY['ليكي مولي', 'لكوي مولي', 'ليكوي', 'لكوي', 'ليكي', 'liqui moly', 'liquimoly', 'liqui']),
    ('شل',         ARRAY['شل هيلوكس', 'هيلوكس', 'shell', 'helix']),
    ('موبيل',      ARRAY['موبيل 1', 'موبيل1', 'mobil', 'mobil 1', 'mobil1']),
    ('كولف',       ARRAY['gulf', 'جلف', 'غولف']),
    ('ميغوين',     ARRAY['meguin', 'ميكوين', 'ميجوين']),
    ('موتل',       ARRAY['motul', 'موتول']),
    ('ستيرلنك',    ARRAY['sterling', 'ستيرلينك', 'سترلنك']),
    ('بيزول',      ARRAY['bizol'])
ON CONFLICT (name) DO UPDATE SET aliases = (SELECT ARRAY(SELECT DISTINCT unnest(public.brands.aliases || EXCLUDED.aliases)));

-- ── 3. Matching helpers ──────────────────────────────────────────────────────
-- A name made comparable: lower case, Arabic-Indic digits → 0-9, أ/إ/آ/ٱ → ا, ى → ي, ة → ه,
-- tatweel and harakat removed, anything else but letters and digits → one space,
-- padded with a space on each side (so ' شل ' finds the word شل and not شلال).
CREATE OR REPLACE FUNCTION public.inventory_norm(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT ' ' || btrim(regexp_replace(
        translate(lower(COALESCE(p, '')),
                  '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹أإآٱىةـًٌٍَُِّْ',
                  '01234567890123456789اااايه'),
        '[^a-z0-9ء-يٱ-ۓ]+', ' ', 'g')) || ' '
$$;

-- Does the normalised name n hold any of the keywords? A keyword starting with '=' is a whole
-- word (or words); any other keyword may be part of a word («فلتر» in «فلترات»).
CREATE OR REPLACE FUNCTION public.inventory_has(n TEXT, kws TEXT[])
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT EXISTS (SELECT 1 FROM unnest(kws) k WHERE
        CASE WHEN left(k, 1) = '=' THEN strpos(n, public.inventory_norm(substr(k, 2))) > 0
             ELSE strpos(n, btrim(public.inventory_norm(k))) > 0 END)
$$;

-- The main category of an item from its name: the first rule that matches, in the spec's order.
CREATE OR REPLACE FUNCTION public.inventory_guess_category(p_name TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    WITH x AS (SELECT public.inventory_norm(p_name) AS n)
    SELECT CASE
        WHEN public.inventory_has(n, ARRAY['فلتر', 'filter']) THEN 'فلاتر'
        WHEN (public.inventory_has(n, ARRAY['كاسترول', 'castrol', 'فالفولاين', 'فالفلاين', 'valvoline', 'لكوي', 'ليكي', 'ليكوي', 'liqui',
                                           '=شل', 'shell', 'هيلوكس', 'موبيل', 'mobil', 'كولف', 'gulf', 'ميغوين', 'ميكوين', 'meguin',
                                           'موتل', 'motul', 'ستيرلنك', 'sterling', 'بيزول', 'bizol'])
              AND n ~ '[0-9]+ ?w ?[0-9]+')
          OR public.inventory_has(n, ARRAY['دراجات', 'دراجه', 'سكوتر']) THEN 'زيوت'
        WHEN public.inventory_has(n, ARRAY['هايدروليك', 'هيدروليك', '=atf', '=cvt', 'dexron', 'ديكسرون']) THEN 'هايدروليك'
        WHEN public.inventory_has(n, ARRAY['اجور', 'غسل', 'فحص', 'تصفير', 'ميزانيه', '=هزه', 'سحب زيت', 'تبديل']) THEN 'خدمات'
        WHEN public.inventory_has(n, ARRAY['بطاري']) THEN 'بطاريات'
        WHEN public.inventory_has(n, ARRAY['تاير', '=اطار', '=اطارات', 'tire', 'tyre']) THEN 'إطارات'
        WHEN public.inventory_has(n, ARRAY['دسك', 'فحمات', 'بريك', 'طبلات', 'brake']) THEN 'دسكات وفرامل'
        WHEN public.inventory_has(n, ARRAY['بلك', 'شمعات', 'spark']) THEN 'بلكات'
        WHEN public.inventory_has(n, ARRAY['ماء راديتر', 'ماي راديتر', 'ماء احمر', 'ماء اخضر', 'كولنت', 'coolant']) THEN 'ماء راديتر'
        WHEN public.inventory_has(n, ARRAY['منظف', 'محسن', 'فلاش', 'اوكتان', 'سيراميك', 'فيول سستم', 'فيول سيستم', 'مانع']) THEN 'مضافات ومنظفات'
        ELSE 'أخرى' END
    FROM x
$$;

-- The brand of an item: inventory.category when it names a brand, else a brand word in the
-- item's name. The longest alias wins («شل هيلوكس» before «شل»). NULL = «بدون براند».
CREATE OR REPLACE FUNCTION public.inventory_guess_brand(p_category TEXT, p_name TEXT)
RETURNS UUID LANGUAGE sql STABLE SET search_path = public AS $$
    WITH a AS (
        SELECT b.id, public.inventory_norm(x) AS alias
        FROM public.brands b, unnest(b.name || b.aliases) x
        WHERE btrim(public.inventory_norm(x)) <> ''
    )
    SELECT id FROM (
        SELECT id, 1 AS src, length(alias) AS l FROM a WHERE strpos(public.inventory_norm(p_category), alias) > 0
        UNION ALL
        SELECT id, 2, length(alias) FROM a WHERE strpos(public.inventory_norm(p_name), alias) > 0
    ) m ORDER BY src, l DESC LIMIT 1
$$;

-- The dollar rate for purchase prices in USD (goal_settings.usd_rate, 1310 before it is set).
CREATE OR REPLACE FUNCTION public.inventory_usd_rate()
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT usd_rate FROM public.goal_settings WHERE id), 1310)
$$;

-- The cost of one unit in dinars: COALESCE(NULLIF(purchase_price,0), last_purchase_price),
-- × usd_rate when the item is bought in dollars. NULL when the item has no price at all.
CREATE OR REPLACE FUNCTION public.inventory_unit_cost(p_purchase NUMERIC, p_last NUMERIC, p_currency TEXT)
RETURNS NUMERIC LANGUAGE sql STABLE SET search_path = public AS $$
    SELECT NULLIF(COALESCE(NULLIF(p_purchase, 0), p_last), 0)
           * CASE WHEN p_currency = 'USD' THEN public.inventory_usd_rate() ELSE 1 END
$$;

-- ── 4. The classification ────────────────────────────────────────────────────
-- Owner and Admin only: the same check as goal_require_manager(), with this page's message.
CREATE OR REPLACE FUNCTION public.inventory_require_manager()
RETURNS public.employees LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL OR me.role::text NOT IN ('Owner', 'Admin') THEN
        RAISE EXCEPTION 'تصنيف المواد للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN me;
END $$;
REVOKE ALL ON FUNCTION public.inventory_require_manager() FROM PUBLIC, anon, authenticated;

-- Internal: classify the rows that were not set by hand (all of them, or p_ids only).
-- Returns how many rows changed.
CREATE OR REPLACE FUNCTION public.inventory_classify_run(p_ids UUID[] DEFAULT NULL)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INTEGER;
BEGIN
    WITH g AS (
        SELECT i.id, c.id AS cat, public.inventory_guess_brand(i.category, i.name) AS brand
        FROM public.inventory i
        JOIN public.product_categories c ON c.name = public.inventory_guess_category(i.name)
        WHERE NOT i.classified_by_hand AND (p_ids IS NULL OR i.id = ANY (p_ids))
    )
    UPDATE public.inventory i SET main_category_id = g.cat, brand_id = g.brand
    FROM g
    WHERE i.id = g.id
      AND (i.main_category_id IS DISTINCT FROM g.cat OR i.brand_id IS DISTINCT FROM g.brand);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.inventory_classify_run(UUID[]) FROM PUBLIC, anon, authenticated;

-- Counts for the page: items per category, unclassified, by hand, without a brand, and the
-- inventory.category values with how many items carry each and the brand they map to.
CREATE OR REPLACE FUNCTION public.inventory_classify_stats()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.inventory_require_manager();
    RETURN jsonb_build_object(
        'total',        (SELECT count(*) FROM public.inventory),
        'unclassified', (SELECT count(*) FROM public.inventory WHERE main_category_id IS NULL),
        'by_hand',      (SELECT count(*) FROM public.inventory WHERE classified_by_hand),
        'no_brand',     (SELECT count(*) FROM public.inventory WHERE brand_id IS NULL),
        'usd_rate',     public.inventory_usd_rate(),
        'categories',   (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'sort', c.sort,
                                    'is_service', c.is_service, 'items', (SELECT count(*) FROM public.inventory i WHERE i.main_category_id = c.id))
                                    ORDER BY c.sort), '[]') FROM public.product_categories c),
        'sources',      (SELECT COALESCE(jsonb_agg(jsonb_build_object('value', s.category, 'items', s.n,
                                    'brand_id', public.inventory_guess_brand(s.category, NULL)) ORDER BY s.n DESC, s.category), '[]')
                         FROM (SELECT category, count(*) AS n FROM public.inventory GROUP BY category) s)
    );
END $$;
REVOKE ALL ON FUNCTION public.inventory_classify_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_classify_stats() TO authenticated;

-- «إعادة التصنيف التلقائي»: classify every row not set by hand.
CREATE OR REPLACE FUNCTION public.inventory_classify()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INTEGER;
BEGIN
    PERFORM public.inventory_require_manager();
    v_n := public.inventory_classify_run(NULL);
    RETURN jsonb_build_object('changed', v_n);
END $$;
REVOKE ALL ON FUNCTION public.inventory_classify() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_classify() TO authenticated;

-- Bulk assign from the page. p_category NULL keeps each item's category; p_brand_mode:
-- 'keep' keeps the brand, 'set' sets p_brand, 'none' clears it («بدون براند»).
-- Every row touched becomes classified_by_hand, so inventory_classify() leaves it alone.
CREATE OR REPLACE FUNCTION public.inventory_classify_set(p_ids UUID[], p_category UUID DEFAULT NULL,
                                                         p_brand UUID DEFAULT NULL, p_brand_mode TEXT DEFAULT 'keep')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INTEGER;
BEGIN
    PERFORM public.inventory_require_manager();
    IF COALESCE(cardinality(p_ids), 0) = 0 THEN
        RAISE EXCEPTION 'اختار مادة وحدة على الأقل.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_brand_mode NOT IN ('keep', 'set', 'none') THEN
        RAISE EXCEPTION 'p_brand_mode: keep / set / none' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_category IS NULL AND p_brand_mode = 'keep' THEN
        RAISE EXCEPTION 'اختار القسم أو البراند.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_brand_mode = 'set' AND p_brand IS NULL THEN
        RAISE EXCEPTION 'اختار البراند.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_category IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.product_categories WHERE id = p_category) THEN
        RAISE EXCEPTION 'القسم غير موجود.' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF p_brand_mode = 'set' AND NOT EXISTS (SELECT 1 FROM public.brands WHERE id = p_brand) THEN
        RAISE EXCEPTION 'البراند غير موجود.' USING ERRCODE = 'foreign_key_violation';
    END IF;
    UPDATE public.inventory SET
        main_category_id   = COALESCE(p_category, main_category_id),
        brand_id           = CASE p_brand_mode WHEN 'set' THEN p_brand WHEN 'none' THEN NULL ELSE brand_id END,
        classified_by_hand = TRUE
    WHERE id = ANY (p_ids);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN jsonb_build_object('changed', v_n);
END $$;
REVOKE ALL ON FUNCTION public.inventory_classify_set(UUID[], UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_classify_set(UUID[], UUID, UUID, TEXT) TO authenticated;

-- «رجوع للتلقائي»: drop the hand mark and classify those rows again.
CREATE OR REPLACE FUNCTION public.inventory_classify_reset(p_ids UUID[])
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INTEGER;
BEGIN
    PERFORM public.inventory_require_manager();
    UPDATE public.inventory SET classified_by_hand = FALSE WHERE id = ANY (p_ids) AND classified_by_hand;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    PERFORM public.inventory_classify_run(p_ids);
    RETURN jsonb_build_object('changed', v_n);
END $$;
REVOKE ALL ON FUNCTION public.inventory_classify_reset(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_classify_reset(UUID[]) TO authenticated;

-- Add a brand, or add aliases to one, then classify again (rows set by hand stay as they are).
CREATE OR REPLACE FUNCTION public.brand_upsert(p_name TEXT, p_aliases TEXT[] DEFAULT '{}')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v public.brands%ROWTYPE;
    v_name TEXT := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
    v_al TEXT[];
BEGIN
    SELECT * INTO me FROM public.inventory_require_manager();
    IF v_name = '' THEN
        RAISE EXCEPTION 'اكتب اسم البراند.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT COALESCE(array_agg(DISTINCT btrim(a)) FILTER (WHERE btrim(a) <> '' AND btrim(a) <> v_name), '{}')
      INTO v_al FROM unnest(COALESCE(p_aliases, '{}')) a;
    INSERT INTO public.brands (name, aliases, created_by) VALUES (v_name, v_al, me.id)
    ON CONFLICT (name) DO UPDATE SET aliases = (SELECT ARRAY(SELECT DISTINCT unnest(public.brands.aliases || EXCLUDED.aliases)))
    RETURNING * INTO v;
    RETURN jsonb_build_object('id', v.id, 'name', v.name, 'aliases', v.aliases,
                              'changed', public.inventory_classify_run(NULL));
END $$;
REVOKE ALL ON FUNCTION public.brand_upsert(TEXT, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brand_upsert(TEXT, TEXT[]) TO authenticated;

-- «سعر الدولار»: the rate for items bought in dollars.
CREATE OR REPLACE FUNCTION public.inventory_usd_rate_set(p_rate NUMERIC)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE; v NUMERIC;
BEGIN
    SELECT * INTO me FROM public.inventory_require_manager();
    IF p_rate IS NULL OR p_rate <= 0 OR p_rate > 100000 THEN
        RAISE EXCEPTION 'سعر الدولار غير صحيح.' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.goal_settings SET usd_rate = p_rate, updated_at = now(), updated_by = me.id WHERE id
    RETURNING usd_rate INTO v;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'احفظ إعدادات «المهام الشهرية» أول مرة، بعدين سعر الدولار.' USING ERRCODE = 'no_data_found';
    END IF;
    RETURN jsonb_build_object('usd_rate', v);
END $$;
REVOKE ALL ON FUNCTION public.inventory_usd_rate_set(NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_usd_rate_set(NUMERIC) TO authenticated;

REVOKE ALL ON FUNCTION public.inventory_usd_rate() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_usd_rate() TO authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_unit_cost(NUMERIC, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_norm(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_guess_category(TEXT) TO authenticated;

-- ── 5. First pass ────────────────────────────────────────────────────────────
SELECT public.inventory_classify_run(NULL);

NOTIFY pgrst, 'reload schema';
