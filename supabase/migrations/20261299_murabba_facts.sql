-- 20261299_murabba_facts
-- صفحة «مالية المربع» الرئيسية صارت تنقطع (statement timeout) بعد ربط القطاع: كل طلب يفك آلاف صفوف jsonb (murabba.raw).
-- الحل: جدول مختصر murabba.fx بيه الحقول اللي تحتاجها الحسابات بس، يتعبى بـ trigger من murabba.raw (إضافة/تحديث/حذف)،
-- وينملي من الموجود على دفعات بعد التطبيق بـ murabba.fx_backfill (القاعدة المجانية بطيئة: قراءة كل الصفوف مرة وحدة
-- تاخذ دقايق وتنقطع)؛ لحد ما يخلص الملي أرقام الصفحة ناقصة. العروض ledger / balances / account_info والدوال home / week صارت تقرا منه.
-- بعد الملي: ANALYZE murabba.fx (بدون إحصائيات الخطة تبطأ).
-- الأرقام نفسها (نفس الشروط)، بدون تغيير بالبرنامج على حاسبات الأفرع ولا بالمربع.

-- ===== 1) تحويل آمن من jsonb (قيمة غلط = null، ما يوكف الاستلام) =====
CREATE OR REPLACE FUNCTION murabba.j_int(p jsonb, k text) RETURNS int LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN p->>k ~ '^-?\d{1,9}$' THEN (p->>k)::int END
$$;
CREATE OR REPLACE FUNCTION murabba.j_num(p jsonb, k text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN p->>k ~ '^-?\d+(\.\d+)?([eE][-+]?\d+)?$' THEN (p->>k)::numeric END
$$;
CREATE OR REPLACE FUNCTION murabba.j_ts(p jsonb, k text) RETURNS timestamp LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN p->>k ~ '^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?)?$' THEN (p->>k)::timestamp END
$$;
CREATE OR REPLACE FUNCTION murabba.j_bool(p jsonb, k text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT coalesce(CASE WHEN p->>k IN ('true', 'false') THEN (p->>k)::boolean END, false)
$$;

-- ===== 2) الجدول المختصر =====
CREATE TABLE IF NOT EXISTS murabba.fx (
    source_id uuid NOT NULL REFERENCES murabba.sources(id) ON DELETE CASCADE,
    tbl text NOT NULL,
    pk text NOT NULL,
    gone boolean NOT NULL DEFAULT false,
    id int,            -- Id (أو AccountId للحسابات)
    d timestamp,       -- التاريخ
    op int,            -- نوع العملية
    md int,            -- movDetail (القيود)
    cur int,           -- العملة
    amt numeric,       -- المبلغ / الرصيد
    dis numeric,       -- الخصم
    cost numeric,      -- الكلفة
    acc int,           -- الحساب (من)
    acc2 int,          -- الحساب (إلى)
    num int,           -- رقم القائمة / OpId1 / نوع الحساب
    del boolean NOT NULL DEFAULT false,  -- محذوف (أو مرفوع للقوائم)
    t1 text, t2 text, t3 text, t4 text,  -- نصوص (الاسم، الهاتف، العنوان، المدينة / الشرح)
    PRIMARY KEY (source_id, tbl, pk)
);
CREATE INDEX IF NOT EXISTS fx_tbl_d_idx ON murabba.fx (tbl, source_id, d);
ALTER TABLE murabba.fx ENABLE ROW LEVEL SECURITY;   -- بدون سياسات: القراءة بس من الدوال (SECURITY DEFINER)
REVOKE ALL ON murabba.fx FROM PUBLIC, anon, authenticated;

-- صف raw → صف fx (null = جدول ما نحتاجه)
CREATE OR REPLACE FUNCTION murabba.fx_of(p_tbl text, p jsonb)
RETURNS TABLE (id int, d timestamp, op int, md int, cur int, amt numeric, dis numeric, cost numeric,
               acc int, acc2 int, num int, del boolean, t1 text, t2 text, t3 text, t4 text)
LANGUAGE sql IMMUTABLE AS $$
    SELECT * FROM (
        SELECT murabba.j_int(p, 'Id'), murabba.j_ts(p, 'Date'), murabba.j_int(p, 'OperationType'), NULL::int,
               coalesce(murabba.j_int(p, 'CurrencyId1'), 1), murabba.j_num(p, 'BillAmount1'),
               coalesce(murabba.j_num(p, 'Discount1'), 0), coalesce(murabba.j_num(p, 'Cost1'), 0),
               murabba.j_int(p, 'AccountId'), NULL::int, murabba.j_int(p, 'BillId'),
               murabba.j_bool(p, 'Deleted') OR murabba.j_bool(p, 'Removed'), NULL::text, NULL::text, NULL::text, NULL::text
        WHERE p_tbl = 'Bills'
        UNION ALL
        SELECT murabba.j_int(p, 'Id'), murabba.j_ts(p, 'Date'), murabba.j_int(p, 'OperationsType'), NULL,
               coalesce(murabba.j_int(p, 'Currency1Id'), 1), murabba.j_num(p, 'Amount1'), NULL, NULL,
               murabba.j_int(p, 'AccountFromId'), murabba.j_int(p, 'AccountToId'), NULL,
               murabba.j_bool(p, 'Deleted'), NULL, NULL, NULL, NULL
        WHERE p_tbl = 'Bonds'
        UNION ALL
        SELECT murabba.j_int(p, 'Id'), murabba.j_ts(p, 'Date'), murabba.j_int(p, 'OpType'), murabba.j_int(p, 'movDetail'),
               murabba.j_int(p, 'CurrencyId'), murabba.j_num(p, 'Amount'), NULL, NULL,
               murabba.j_int(p, 'AccountIdFrom'), murabba.j_int(p, 'AccountIdTo'), murabba.j_int(p, 'OpId1'),
               murabba.j_bool(p, 'Deleted'),
               coalesce(nullif(p->>'ExplinationTo', ''), p->>'ExplinationFrom'),
               coalesce(nullif(p->>'ExplinationFrom', ''), p->>'ExplinationTo'), NULL, NULL
        WHERE p_tbl = 'movments'
        UNION ALL
        SELECT murabba.j_int(p, 'AccountId'), murabba.j_ts(p, 'LastActive'), NULL, NULL,
               murabba.j_int(p, 'CurrencyId'), murabba.j_num(p, 'Balance'), NULL, NULL,
               murabba.j_int(p, 'AccountId'), NULL, NULL, false, NULL, NULL, NULL, NULL
        WHERE p_tbl = 'tAccounts'
        UNION ALL
        SELECT murabba.j_int(p, 'AccountId'), NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
               murabba.j_int(p, 'AccountTypeId'), murabba.j_bool(p, 'Deleted'),
               p->>'Name', nullif(p->>'Mobile', ''), nullif(p->>'Address', ''), nullif(p->>'City', '')
        WHERE p_tbl = 'accounts'
        UNION ALL
        SELECT murabba.j_int(p, 'Id'), NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false,
               p->>'Name', NULL, NULL, NULL
        WHERE p_tbl = 'accountTypes'
    ) x
$$;

CREATE OR REPLACE FUNCTION murabba.fx_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = murabba, public AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM murabba.fx WHERE source_id = OLD.source_id AND tbl = OLD.tbl AND pk = OLD.pk;
        RETURN OLD;
    END IF;
    IF NEW.tbl NOT IN ('Bills', 'Bonds', 'movments', 'tAccounts', 'accounts', 'accountTypes') THEN RETURN NEW; END IF;
    INSERT INTO murabba.fx (source_id, tbl, pk, gone, id, d, op, md, cur, amt, dis, cost, acc, acc2, num, del, t1, t2, t3, t4)
    SELECT NEW.source_id, NEW.tbl, NEW.pk, NEW.gone_at IS NOT NULL, f.* FROM murabba.fx_of(NEW.tbl, NEW.data) f
    ON CONFLICT (source_id, tbl, pk) DO UPDATE SET
        gone = EXCLUDED.gone, id = EXCLUDED.id, d = EXCLUDED.d, op = EXCLUDED.op, md = EXCLUDED.md, cur = EXCLUDED.cur,
        amt = EXCLUDED.amt, dis = EXCLUDED.dis, cost = EXCLUDED.cost, acc = EXCLUDED.acc, acc2 = EXCLUDED.acc2,
        num = EXCLUDED.num, del = EXCLUDED.del, t1 = EXCLUDED.t1, t2 = EXCLUDED.t2, t3 = EXCLUDED.t3, t4 = EXCLUDED.t4;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS raw_fx_sync ON murabba.raw;
CREATE TRIGGER raw_fx_sync AFTER INSERT OR UPDATE OR DELETE ON murabba.raw FOR EACH ROW EXECUTE FUNCTION murabba.fx_sync();

REVOKE ALL ON FUNCTION murabba.j_int(jsonb, text), murabba.j_num(jsonb, text), murabba.j_ts(jsonb, text), murabba.j_bool(jsonb, text),
                       murabba.fx_of(text, jsonb), murabba.fx_sync() FROM PUBLIC, anon, authenticated;

-- ملي من الموجود على دفعات: فرع + جدول + آخر مفتاح؛ يرجّع آخر مفتاح انملى (null = خلص هذا الجدول).
CREATE OR REPLACE FUNCTION murabba.fx_backfill(p_source uuid, p_tbl text, p_after text, p_limit int DEFAULT 3000)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = murabba, public AS $$
DECLARE v_last text;
BEGIN
    CREATE TEMP TABLE IF NOT EXISTS _fx_chunk (source_id uuid, tbl text, pk text, gone boolean, data jsonb) ON COMMIT DROP;
    TRUNCATE _fx_chunk;
    INSERT INTO _fx_chunk
    SELECT r.source_id, r.tbl, r.pk, r.gone_at IS NOT NULL, r.data FROM murabba.raw r
    WHERE r.source_id = p_source AND r.db = 'MorabaaDB' AND r.tbl = p_tbl AND r.pk > coalesce(p_after, '')
    ORDER BY r.pk LIMIT p_limit;
    INSERT INTO murabba.fx (source_id, tbl, pk, gone, id, d, op, md, cur, amt, dis, cost, acc, acc2, num, del, t1, t2, t3, t4)
    SELECT c.source_id, c.tbl, c.pk, c.gone, f.* FROM _fx_chunk c CROSS JOIN LATERAL murabba.fx_of(c.tbl, c.data) f
    ON CONFLICT (source_id, tbl, pk) DO NOTHING;
    SELECT max(pk) INTO v_last FROM _fx_chunk;
    RETURN v_last;
END $$;
REVOKE ALL ON FUNCTION murabba.fx_backfill(uuid, text, text, int) FROM PUBLIC, anon, authenticated;

-- ===== 3) العروض تقرا من fx (نفس الأعمدة) =====
CREATE OR REPLACE VIEW murabba.ledger AS
SELECT source_id, id, op AS op_type, md, d AS mv_date, acc AS acc_from, acc2 AS acc_to, cur AS currency_id,
       amt AS amount, num AS op_id, t1 AS expl_to, t2 AS expl_from
FROM murabba.fx
WHERE tbl = 'movments' AND NOT gone AND NOT del AND md IN (0, 1);

CREATE OR REPLACE VIEW murabba.balances AS
SELECT source_id, acc AS account_id, cur AS currency_id, amt AS balance, d AS last_active
FROM murabba.fx WHERE tbl = 'tAccounts' AND NOT gone;

CREATE OR REPLACE VIEW murabba.account_info AS
SELECT a.source_id, a.id, a.t1 AS name, a.num AS type_id, ty.t1 AS type_name, a.t2 AS mobile, a.t3 AS address, a.t4 AS city, a.del AS deleted
FROM murabba.fx a
LEFT JOIN murabba.fx ty ON ty.source_id = a.source_id AND ty.tbl = 'accountTypes' AND ty.pk = a.num::text AND NOT ty.gone
WHERE a.tbl = 'accounts' AND NOT a.gone;

-- ===== 4) الرئيسية والأسبوعي من fx =====
CREATE OR REPLACE FUNCTION public.murabba_app_home(p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    SELECT coalesce(jsonb_agg(card ORDER BY s.created_at), '[]'::jsonb) INTO v
    FROM murabba.sources s
    CROSS JOIN LATERAL (
        WITH b AS (
            SELECT op, cur, amt, dis, cost FROM murabba.fx
            WHERE source_id = s.id AND tbl = 'Bills' AND NOT gone AND NOT del AND d >= p_date AND d < p_date + 1),
        ex AS (
            SELECT cur, amt FROM murabba.fx
            WHERE source_id = s.id AND tbl = 'Bonds' AND NOT gone AND NOT del AND op = 5 AND d >= p_date AND d < p_date + 1),
        bal AS (
            SELECT murabba.kind_of(ai.type_id) kind, ba.currency_id cur, ba.balance
            FROM murabba.balances_at(CASE WHEN p_date >= (now() AT TIME ZONE 'Asia/Baghdad')::date THEN NULL ELSE p_date END, s.id) ba
            JOIN murabba.account_info ai ON ai.source_id = ba.source_id AND ai.id = ba.account_id),
        per AS (
            SELECT jsonb_object_agg(c.cur, jsonb_build_object(
                'profit',    (SELECT coalesce(sum(amt - dis - cost), 0) FROM b WHERE op = 2 AND b.cur = c.cur),
                'sales',     (SELECT coalesce(sum(amt - dis), 0) FROM b WHERE op = 2 AND b.cur = c.cur),
                'purchases', (SELECT coalesce(sum(amt - dis), 0) FROM b WHERE op = 9 AND b.cur = c.cur),
                'expenses',  (SELECT coalesce(sum(amt), 0) FROM ex WHERE ex.cur = c.cur),
                'cash',      (SELECT coalesce(-sum(balance), 0) FROM bal WHERE kind = 'cash' AND bal.cur = c.cur),
                'bank',      (SELECT coalesce(sum(balance), 0) FROM bal WHERE kind = 'bank' AND bal.cur = c.cur),
                'debts_us',  (SELECT coalesce(sum(balance) FILTER (WHERE balance > 0), 0) FROM bal WHERE kind = 'debt' AND bal.cur = c.cur),
                'debts_them',(SELECT coalesce(-sum(balance) FILTER (WHERE balance < 0), 0) FROM bal WHERE kind = 'debt' AND bal.cur = c.cur)
            )) AS m
            FROM (SELECT cur FROM b UNION SELECT cur FROM ex UNION SELECT cur FROM bal WHERE kind <> 'other' AND balance <> 0) c)
        SELECT jsonb_build_object('source_id', s.id, 'name', s.name, 'branch_id', s.branch_id, 'last_sync_at', s.last_sync_at,
                                  'currencies', coalesce(per.m, '{}'::jsonb)) AS card
        FROM per
    ) x
    WHERE s.disabled_at IS NULL;
    RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.murabba_app_week(p_end date, p_source uuid DEFAULT NULL)
RETURNS TABLE (day date, profit numeric, sales numeric, expenses numeric, purchases numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH d AS (SELECT generate_series(p_end - 6, p_end, interval '1 day')::date AS day),
    b AS (
        SELECT f.d::date dd, f.op, f.amt, f.dis, f.cost FROM murabba.fx f
        WHERE f.tbl = 'Bills' AND NOT f.gone AND NOT f.del AND (p_source IS NULL OR f.source_id = p_source)
          AND f.cur = 1 AND f.d >= p_end - 6 AND f.d < p_end + 1),
    ex AS (
        SELECT f.d::date dd, f.amt FROM murabba.fx f
        WHERE f.tbl = 'Bonds' AND NOT f.gone AND NOT f.del AND (p_source IS NULL OR f.source_id = p_source)
          AND f.op = 5 AND f.cur = 1 AND f.d >= p_end - 6 AND f.d < p_end + 1)
    SELECT d.day,
        (SELECT coalesce(sum(amt - dis - cost), 0) FROM b WHERE b.dd = d.day AND op = 2),
        (SELECT coalesce(sum(amt - dis), 0) FROM b WHERE b.dd = d.day AND op = 2),
        (SELECT coalesce(sum(amt), 0) FROM ex WHERE ex.dd = d.day),
        (SELECT coalesce(sum(amt - dis), 0) FROM b WHERE b.dd = d.day AND op = 9)
    FROM d ORDER BY d.day;
END $$;
REVOKE ALL ON FUNCTION public.murabba_app_home(date), public.murabba_app_week(date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.murabba_app_home(date), public.murabba_app_week(date, uuid) TO authenticated;
