-- 20261298_murabba_min_date
-- الخطة المجانية بـ Supabase حدها 500 ميغا، وقاعدة القطاع كاملة (~372 ألف صف) تعبره وتوكف الموقع كله.
-- قرار المالك 25/12 («وسّعه»)، كله من جهة الموقع بدون ما نلمس البرنامج على حاسبات الأفرع:
--  1) القطاع من 1/1/2026 بس: murabba.sources.min_date؛ صفوف جداول الحركات بس (Bills، BillItems، Bonds، movments،
--     WaitingBills، WaitingBillItems، ItemsLog) اللي تاريخها قبله ما تنخزن. الجداول الثابتة (الحسابات، المواد، الأرصدة…) كاملة. الأرصدة صحيحة (tAccounts)؛ كشف الحساب يبدي من min_date.
--  2) جداول ما تستخدمها أي شاشة ما تنخزن لأي فرع: LogFiles، ItemMovments، MyIndices، MyIndexForSales، MyIndexForWaitingSales.
--  3) كل صف ينخزن بدون الحقول الفارغة: null، نص فارغ، وتواريخ 1900/0001 الافتراضية.
--     الأرقام (حتى الصفر) والـ true/false تبقى كما هي، حتى الحسابات (مبلغ − خصم − كلفة) ما تتغير.
-- الحذف بدون أرشفة: نسخة، والأصل بقاعدة المربع؛ الأرشفة تلغي توفير المساحة.
-- بعد التطبيق: VACUUM FULL murabba.raw (صيانة، مو تغيير بيانات) حتى ترجع المساحة فعلاً.

ALTER TABLE murabba.sources ADD COLUMN IF NOT EXISTS min_date date;
UPDATE murabba.sources SET min_date = DATE '2026-01-01'
WHERE branch_id = '62d96405-eab3-4f45-b337-f131f8f42540';   -- القطاع

-- تاريخ صف الحركة (null = جدول ثابت، ما ينفلتر حتى لو بيه عمود تاريخ).
CREATE OR REPLACE FUNCTION murabba.row_date(p_tbl text, p jsonb) RETURNS timestamp LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN p_tbl IN ('Bills', 'BillItems', 'Bonds', 'movments', 'WaitingBills', 'WaitingBillItems') THEN (nullif(p->>'Date', ''))::timestamp
        WHEN p_tbl = 'ItemsLog' THEN (nullif(p->>'EditTime', ''))::timestamp
    END
$$;

CREATE OR REPLACE FUNCTION murabba.skipped_table(p_tbl text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT p_tbl IN ('LogFiles', 'ItemMovments', 'MyIndices', 'MyIndexForSales', 'MyIndexForWaitingSales')
$$;

-- الصف بدون الحقول الفارغة.
CREATE OR REPLACE FUNCTION murabba.compact(p jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
    SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb)
    FROM jsonb_each(p) e(k, v)
    WHERE NOT (
        jsonb_typeof(v) = 'null'
        OR v = '""'::jsonb
        OR (jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^(1900-01-01|0001-01-01)')
    )
$$;

-- الـ trigger: يشيل الباسوردات (20261296) ويصغّر الصف.
CREATE OR REPLACE FUNCTION murabba.strip_secrets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.data IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(NEW.data) k WHERE k ~* '(pass(word)?|pwd|secret)') THEN
            NEW.data := (SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(NEW.data) e(k, v) WHERE k !~* '(pass(word)?|pwd|secret)');
        END IF;
        NEW.data := murabba.compact(NEW.data);
    END IF;
    RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION murabba.row_date(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION murabba.skipped_table(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION murabba.compact(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.murabba_ingest(p_token text, p_db text, p_tbl text, p_rows jsonb)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_src uuid := murabba.source_of(p_token); v_min date; n int := 0;
BEGIN
    IF v_src IS NULL THEN RAISE EXCEPTION 'رمز المربع غير صحيح'; END IF;
    IF jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 1000 THEN RAISE EXCEPTION 'الدفعة لازم مصفوفة بحد 1000 صف'; END IF;
    SELECT min_date INTO v_min FROM murabba.sources WHERE id = v_src;
    IF NOT murabba.skipped_table(p_tbl) THEN
        INSERT INTO murabba.raw (source_id, db, tbl, pk, rv, data)
        SELECT v_src, p_db, p_tbl, r.k, r.rv, r.d FROM jsonb_to_recordset(p_rows) r(k text, rv bigint, d jsonb)
        WHERE r.k IS NOT NULL AND r.d IS NOT NULL
          AND (v_min IS NULL OR murabba.row_date(p_tbl, r.d) IS NULL OR murabba.row_date(p_tbl, r.d) >= v_min)
        ON CONFLICT (source_id, db, tbl, pk) DO UPDATE SET rv = EXCLUDED.rv, data = EXCLUDED.data, synced_at = now(), gone_at = NULL;
        GET DIAGNOSTICS n = ROW_COUNT;
    END IF;
    -- آخر RowVersion يتسجل حتى للصفوف المتروكة، حتى البرنامج يكمّل وما يعيد إرسالها.
    UPDATE murabba.raw_tables t SET last_rv = greatest(coalesce(t.last_rv, 0), (SELECT max(r.rv) FROM jsonb_to_recordset(p_rows) r(rv bigint))),
           synced_at = now()
    WHERE t.source_id = v_src AND t.db = p_db AND t.tbl = p_tbl AND EXISTS (SELECT 1 FROM jsonb_to_recordset(p_rows) r(rv bigint) WHERE r.rv IS NOT NULL);
    UPDATE murabba.sources SET last_sync_at = now() WHERE id = v_src;
    RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.murabba_ingest(text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.murabba_ingest(text, text, text, jsonb) TO anon, authenticated;

-- اللي انخزن: الجداول المتروكة، وصفوف الحركات قبل min_date.
-- الصفوف الباقية ما نعيد كتابتها هسه (إعادة كتابة كل الجدول تولّد مساحة ميتة)؛ تتصغر لما تتحدث.
DELETE FROM murabba.raw WHERE murabba.skipped_table(tbl);
DELETE FROM murabba.raw r USING murabba.sources s
WHERE r.source_id = s.id AND s.min_date IS NOT NULL
  AND murabba.row_date(r.tbl, r.data) IS NOT NULL AND murabba.row_date(r.tbl, r.data) < s.min_date;
