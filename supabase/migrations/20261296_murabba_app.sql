-- 20261296_murabba_app
-- شاشات «مالية المربع» بنفس ترتيب تطبيق «مربعي» (طلب المالك 25/12): الرئيسية بكارت لكل فرع، قوائم الأرباح
-- والمبيعات والمصروفات والمشتريات، النقد والديون، كشف حساب، قائمة البيع، المواد، والإشعارات (المحذوفات).
-- كلها قراءة من نسخة المربع (murabba.raw) وللإدارة بس.
--
-- 1) أمان: جدول Users بالمربع بيه عمود Password وانسحب بأول سحب. ينمسح من النسخة (بدون أرشفة: باسوردات)،
--    والسحب ما يقبل بعد أي عمود اسمه باسورد (والبرنامج نفسه صار يتجاهله).
-- 2) دفتر الحركات: movments بـ movDetail 0 و1 بس (2 تفصيل كلفة/إيراد للقائمة، و3 نسخة ثانية من السند).
--    الرصيد الحالي من tAccounts (رصيد المربع نفسه)؛ رصيد أي تاريخ سابق = الحالي − حركات بعد ذاك اليوم.
--    إشارة المربع: موجب = مدين / لنا، سالب = دائن / علينا. الصناديق رصيدها سالب = نقد موجود.
-- العملات ما تنجمع.

-- ===== 1) الباسوردات =====
UPDATE murabba.raw SET data = data - 'Password' WHERE tbl = 'Users' AND data ? 'Password';
UPDATE murabba.raw_tables SET columns = columns - 'Password' WHERE columns ? 'Password';

CREATE OR REPLACE FUNCTION murabba.strip_secrets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.data IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_object_keys(NEW.data) k WHERE k ~* '(pass(word)?|pwd|secret)') THEN
        NEW.data := (SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(NEW.data) e(k, v) WHERE k !~* '(pass(word)?|pwd|secret)');
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER raw_strip_secrets BEFORE INSERT OR UPDATE OF data ON murabba.raw FOR EACH ROW EXECUTE FUNCTION murabba.strip_secrets();

-- ===== 2) عروض =====
CREATE VIEW murabba.ledger AS
SELECT source_id, (data->>'Id')::int AS id, (data->>'OpType')::int AS op_type, (data->>'movDetail')::int AS md,
       (data->>'Date')::timestamp AS mv_date, (data->>'AccountIdFrom')::int AS acc_from, (data->>'AccountIdTo')::int AS acc_to,
       (data->>'CurrencyId')::int AS currency_id, (data->>'Amount')::numeric AS amount, (data->>'OpId1')::int AS op_id,
       coalesce(nullif(data->>'ExplinationTo', ''), data->>'ExplinationFrom') AS expl_to,
       coalesce(nullif(data->>'ExplinationFrom', ''), data->>'ExplinationTo') AS expl_from
FROM murabba.raw
WHERE tbl = 'movments' AND gone_at IS NULL AND NOT coalesce((data->>'Deleted')::boolean, false) AND (data->>'movDetail') IN ('0', '1');

CREATE VIEW murabba.balances AS
SELECT t.source_id, (t.data->>'AccountId')::int AS account_id, (t.data->>'CurrencyId')::int AS currency_id,
       (t.data->>'Balance')::numeric AS balance, (t.data->>'LastActive')::timestamp AS last_active
FROM murabba.raw t WHERE t.tbl = 'tAccounts' AND t.gone_at IS NULL;

CREATE VIEW murabba.account_info AS
SELECT a.source_id, (a.data->>'AccountId')::int AS id, a.data->>'Name' AS name, (a.data->>'AccountTypeId')::int AS type_id,
       ty.data->>'Name' AS type_name, nullif(a.data->>'Mobile', '') AS mobile, nullif(a.data->>'Address', '') AS address,
       nullif(a.data->>'City', '') AS city, coalesce((a.data->>'Deleted')::boolean, false) AS deleted
FROM murabba.raw a
LEFT JOIN murabba.raw ty ON ty.source_id = a.source_id AND ty.tbl = 'accountTypes' AND ty.pk = a.data->>'AccountTypeId' AND ty.gone_at IS NULL
WHERE a.tbl = 'accounts' AND a.gone_at IS NULL;

-- نوع الحساب للشاشات: صندوق (1811/1812)، بنك (18xx)، ديون (16xx أفراد/أفرع/زبائن، 26xx مجهزين)، أو غيره
-- (25xx حسابات مؤقتة ورأس المال والمصاريف والإيرادات ما تنحسب ديون).
CREATE OR REPLACE FUNCTION murabba.kind_of(p_type int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN p_type IN (1811, 1812) THEN 'cash'
                WHEN p_type BETWEEN 1800 AND 1899 THEN 'bank'
                WHEN p_type BETWEEN 1600 AND 1699 OR p_type BETWEEN 2600 AND 2699 THEN 'debt'
                ELSE 'other' END
$$;

-- رصيد كل حساب بنهاية يوم (null = هسه).
CREATE OR REPLACE FUNCTION murabba.balances_at(p_as_of date, p_source uuid)
RETURNS TABLE (source_id uuid, account_id int, currency_id int, balance numeric)
LANGUAGE sql STABLE AS $$
    WITH later AS (
        SELECT l.source_id, x.acc, l.currency_id, sum(x.v) AS v
        FROM murabba.ledger l
        CROSS JOIN LATERAL (VALUES (l.acc_to, l.amount), (l.acc_from, -l.amount)) x(acc, v)
        WHERE p_as_of IS NOT NULL AND l.mv_date >= p_as_of + 1 AND (p_source IS NULL OR l.source_id = p_source)
        GROUP BY 1, 2, 3)
    SELECT coalesce(b.source_id, la.source_id), coalesce(b.account_id, la.acc), coalesce(b.currency_id, la.currency_id),
           coalesce(b.balance, 0) - coalesce(la.v, 0)
    FROM (SELECT * FROM murabba.balances WHERE p_source IS NULL OR source_id = p_source) b
    FULL JOIN later la ON la.source_id = b.source_id AND la.acc = b.account_id AND la.currency_id = b.currency_id
$$;

-- ===== 3) دوال الشاشات =====
-- الرئيسية: كارت لكل فرع ليوم واحد.
CREATE OR REPLACE FUNCTION public.murabba_app_home(p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    SELECT coalesce(jsonb_agg(card ORDER BY s.created_at), '[]'::jsonb) INTO v
    FROM murabba.sources s
    CROSS JOIN LATERAL (
        WITH b AS (
            SELECT (data->>'OperationType')::int op, coalesce((data->>'CurrencyId1')::int, 1) cur,
                   (data->>'BillAmount1')::numeric amt, coalesce((data->>'Discount1')::numeric, 0) dis, coalesce((data->>'Cost1')::numeric, 0) cost
            FROM murabba.raw WHERE source_id = s.id AND tbl = 'Bills' AND gone_at IS NULL
              AND NOT coalesce((data->>'Deleted')::boolean, false) AND NOT coalesce((data->>'Removed')::boolean, false)
              AND (data->>'Date')::timestamp >= p_date AND (data->>'Date')::timestamp < p_date + 1),
        ex AS (
            SELECT coalesce((data->>'Currency1Id')::int, 1) cur, (data->>'Amount1')::numeric amt
            FROM murabba.raw WHERE source_id = s.id AND tbl = 'Bonds' AND gone_at IS NULL AND (data->>'OperationsType') = '5'
              AND NOT coalesce((data->>'Deleted')::boolean, false)
              AND (data->>'Date')::timestamp >= p_date AND (data->>'Date')::timestamp < p_date + 1),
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

-- الأداء الأسبوعي: 7 أيام لحد p_end (الدينار).
CREATE OR REPLACE FUNCTION public.murabba_app_week(p_end date, p_source uuid DEFAULT NULL)
RETURNS TABLE (day date, profit numeric, sales numeric, expenses numeric, purchases numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH d AS (SELECT generate_series(p_end - 6, p_end, interval '1 day')::date AS day),
    b AS (
        SELECT (data->>'Date')::date dd, (data->>'OperationType')::int op, (data->>'BillAmount1')::numeric amt,
               coalesce((data->>'Discount1')::numeric, 0) dis, coalesce((data->>'Cost1')::numeric, 0) cost
        FROM murabba.raw WHERE tbl = 'Bills' AND gone_at IS NULL AND (p_source IS NULL OR source_id = p_source)
          AND coalesce((data->>'CurrencyId1')::int, 1) = 1
          AND NOT coalesce((data->>'Deleted')::boolean, false) AND NOT coalesce((data->>'Removed')::boolean, false)
          AND (data->>'Date')::timestamp >= p_end - 6 AND (data->>'Date')::timestamp < p_end + 1),
    ex AS (
        SELECT (data->>'Date')::date dd, (data->>'Amount1')::numeric amt
        FROM murabba.raw WHERE tbl = 'Bonds' AND gone_at IS NULL AND (p_source IS NULL OR source_id = p_source)
          AND (data->>'OperationsType') = '5' AND coalesce((data->>'Currency1Id')::int, 1) = 1
          AND NOT coalesce((data->>'Deleted')::boolean, false)
          AND (data->>'Date')::timestamp >= p_end - 6 AND (data->>'Date')::timestamp < p_end + 1)
    SELECT d.day,
        (SELECT coalesce(sum(amt - dis - cost), 0) FROM b WHERE b.dd = d.day AND op = 2),
        (SELECT coalesce(sum(amt - dis), 0) FROM b WHERE b.dd = d.day AND op = 2),
        (SELECT coalesce(sum(amt), 0) FROM ex WHERE ex.dd = d.day),
        (SELECT coalesce(sum(amt - dis), 0) FROM b WHERE b.dd = d.day AND op = 9)
    FROM d ORDER BY d.day;
END $$;

-- قائمة الأرباح / المبيعات / المصروفات / المشتريات لفرع وفترة.
CREATE OR REPLACE FUNCTION public.murabba_app_list(p_source uuid, p_kind text, p_from date, p_to date)
RETURNS TABLE (ref_id int, at timestamp, amount numeric, currency_id int, title text, subtitle text, bill_no int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    IF p_kind IN ('profit', 'sales', 'purchases') THEN
        RETURN QUERY
        SELECT (r.data->>'Id')::int, (r.data->>'Date')::timestamp,
               CASE p_kind WHEN 'profit' THEN (r.data->>'BillAmount1')::numeric - coalesce((r.data->>'Discount1')::numeric, 0) - coalesce((r.data->>'Cost1')::numeric, 0)
                           WHEN 'sales' THEN (r.data->>'BillAmount1')::numeric - coalesce((r.data->>'Discount1')::numeric, 0)
                           ELSE -((r.data->>'BillAmount1')::numeric - coalesce((r.data->>'Discount1')::numeric, 0)) END,
               coalesce((r.data->>'CurrencyId1')::int, 1),
               coalesce(ai.name, r.data->>'Explanation'), r.data->>'Explanation', (r.data->>'BillId')::int
        FROM murabba.raw r
        LEFT JOIN murabba.account_info ai ON ai.source_id = r.source_id AND ai.id = (r.data->>'AccountId')::int
        WHERE r.source_id = p_source AND r.tbl = 'Bills' AND r.gone_at IS NULL
          AND (r.data->>'OperationType')::int = CASE WHEN p_kind = 'purchases' THEN 9 ELSE 2 END
          AND NOT coalesce((r.data->>'Deleted')::boolean, false) AND NOT coalesce((r.data->>'Removed')::boolean, false)
          AND (r.data->>'Date')::timestamp >= p_from AND (r.data->>'Date')::timestamp < p_to + 1
        ORDER BY 2 DESC LIMIT 1000;
    ELSIF p_kind = 'expenses' THEN
        RETURN QUERY
        SELECT (r.data->>'Id')::int, (r.data->>'Date')::timestamp, (r.data->>'Amount1')::numeric, coalesce((r.data->>'Currency1Id')::int, 1),
               'صرف من حساب .. ' || coalesce(ai.name, ''), nullif(btrim(coalesce(r.data->>'Reason', '') || ' ' || coalesce(r.data->>'Note', '')), ''), NULL::int
        FROM murabba.raw r
        LEFT JOIN murabba.account_info ai ON ai.source_id = r.source_id AND ai.id = (r.data->>'AccountToId')::int
        WHERE r.source_id = p_source AND r.tbl = 'Bonds' AND r.gone_at IS NULL AND (r.data->>'OperationsType') = '5'
          AND NOT coalesce((r.data->>'Deleted')::boolean, false)
          AND (r.data->>'Date')::timestamp >= p_from AND (r.data->>'Date')::timestamp < p_to + 1
        ORDER BY 2 DESC LIMIT 1000;
    ELSE
        RAISE EXCEPTION 'نوع غير معروف: %', p_kind;
    END IF;
END $$;

-- الحسابات: p_kind = cash | bank | us | them | all، بنهاية يوم p_as_of (null = هسه).
CREATE OR REPLACE FUNCTION public.murabba_app_accounts(p_source uuid, p_kind text, p_search text DEFAULT NULL, p_as_of date DEFAULT NULL)
RETURNS TABLE (source_id uuid, account_id int, name text, type_name text, mobile text, address text, currency_id int, balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    SELECT ba.source_id, ba.account_id, ai.name, ai.type_name, ai.mobile, coalesce(ai.address, ai.city), ba.currency_id, ba.balance
    FROM murabba.balances_at(CASE WHEN p_as_of >= (now() AT TIME ZONE 'Asia/Baghdad')::date THEN NULL ELSE p_as_of END, p_source) ba
    JOIN murabba.account_info ai ON ai.source_id = ba.source_id AND ai.id = ba.account_id
    WHERE abs(ba.balance) >= 0.01
      AND CASE p_kind WHEN 'cash' THEN murabba.kind_of(ai.type_id) = 'cash'
                      WHEN 'bank' THEN murabba.kind_of(ai.type_id) = 'bank'
                      WHEN 'us' THEN murabba.kind_of(ai.type_id) = 'debt' AND ba.balance > 0
                      WHEN 'them' THEN murabba.kind_of(ai.type_id) = 'debt' AND ba.balance < 0
                      ELSE true END
      AND (p_search IS NULL OR btrim(p_search) = '' OR ai.name ILIKE '%' || btrim(p_search) || '%'
           OR coalesce(ai.mobile, '') ILIKE '%' || btrim(p_search) || '%' OR coalesce(ai.address, '') ILIKE '%' || btrim(p_search) || '%')
    ORDER BY abs(ba.balance) DESC LIMIT 2000;
END $$;

-- إجمالي الحسابات (مدين لنا / دائن علينا) لكل عملة.
CREATE OR REPLACE FUNCTION public.murabba_app_accounts_total(p_source uuid DEFAULT NULL)
RETURNS TABLE (currency_id int, debit numeric, credit numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    SELECT b.currency_id, coalesce(sum(b.balance) FILTER (WHERE b.balance > 0), 0), coalesce(-sum(b.balance) FILTER (WHERE b.balance < 0), 0)
    FROM murabba.balances b JOIN murabba.account_info ai ON ai.source_id = b.source_id AND ai.id = b.account_id
    WHERE (p_source IS NULL OR b.source_id = p_source) AND murabba.kind_of(ai.type_id) IN ('debt', 'cash', 'bank')
    GROUP BY b.currency_id ORDER BY 1;
END $$;

-- كشف حساب: آخر 500 حركة ويه الرصيد بعد كل حركة (محسوب رجوعاً من رصيد المربع الحالي).
CREATE OR REPLACE FUNCTION public.murabba_app_statement(p_source uuid, p_account int, p_currency int)
RETURNS TABLE (mv_id int, at timestamp, op_type int, amount numeric, balance_after numeric, explanation text, bill_ref int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_now numeric;
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    SELECT coalesce(sum(balance), 0) INTO v_now FROM murabba.balances WHERE source_id = p_source AND account_id = p_account AND currency_id = p_currency;
    RETURN QUERY
    WITH m AS (
        SELECT l.id, l.mv_date, l.op_type, l.op_id,
               CASE WHEN l.acc_to = p_account THEN l.amount ELSE -l.amount END AS v,
               CASE WHEN l.acc_to = p_account THEN l.expl_to ELSE l.expl_from END AS ex
        FROM murabba.ledger l
        WHERE l.source_id = p_source AND l.currency_id = p_currency AND (l.acc_to = p_account OR l.acc_from = p_account)
          AND NOT (l.acc_to = p_account AND l.acc_from = p_account)),
    o AS (SELECT m.*, v_now - coalesce(sum(m.v) OVER (ORDER BY m.mv_date DESC, m.id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS after FROM m)
    SELECT o.id, o.mv_date, o.op_type, o.v, o.after, o.ex,
           (SELECT (b.data->>'Id')::int FROM murabba.raw b WHERE b.source_id = p_source AND b.tbl = 'Bills' AND b.gone_at IS NULL
              AND (b.data->>'OpId1')::int = o.op_id LIMIT 1)
    FROM o ORDER BY o.mv_date DESC, o.id DESC LIMIT 500;
END $$;

-- قائمة بيع/شراء واحدة ويه موادها.
CREATE OR REPLACE FUNCTION public.murabba_app_bill(p_source uuid, p_bill int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    SELECT jsonb_build_object(
        'id', (b.data->>'Id')::int, 'bill_no', (b.data->>'BillId')::int, 'op_type', (b.data->>'OperationType')::int,
        'date', b.data->>'Date', 'account', ai.name, 'currency_id', coalesce((b.data->>'CurrencyId1')::int, 1),
        'amount', (b.data->>'BillAmount1')::numeric, 'discount', (b.data->>'Discount1')::numeric, 'paid', (b.data->>'Paid1')::numeric,
        'remain', (b.data->>'Remain1')::numeric, 'cost', (b.data->>'Cost1')::numeric, 'note', nullif(b.data->>'Note', ''),
        'deleted', coalesce((b.data->>'Deleted')::boolean, false) OR coalesce((b.data->>'Removed')::boolean, false),
        'items', coalesce((
            SELECT jsonb_agg(jsonb_build_object('name', coalesce(it.data->>'Name', '#' || (bi.data->>'ItemId')), 'qty', (bi.data->>'Number')::numeric,
                                                'price', (bi.data->>'SinglePrice')::numeric, 'unit', nullif(fl.data->>'Name', '')) ORDER BY (bi.data->>'Id')::int)
            FROM murabba.raw bi
            LEFT JOIN murabba.raw it ON it.source_id = bi.source_id AND it.tbl = 'Items' AND it.pk = bi.data->>'ItemId'
            LEFT JOIN murabba.raw fl ON fl.source_id = bi.source_id AND fl.tbl = 'Fillings' AND fl.pk = bi.data->>'FillingId'
            WHERE bi.source_id = b.source_id AND bi.tbl = 'BillItems' AND bi.gone_at IS NULL
              AND bi.data->>'BillId' = b.data->>'BillId' AND bi.data->>'OperationsType' = b.data->>'OperationType'
              AND (NOT coalesce((bi.data->>'Deleted')::boolean, false) OR coalesce((b.data->>'Deleted')::boolean, false))), '[]'::jsonb))
    INTO v
    FROM murabba.raw b LEFT JOIN murabba.account_info ai ON ai.source_id = b.source_id AND ai.id = (b.data->>'AccountId')::int
    WHERE b.source_id = p_source AND b.tbl = 'Bills' AND b.pk = p_bill::text;
    RETURN v;
END $$;

-- المواد: بحث، مجموعة، ترتيب (default | price_desc | price_asc | newest | oldest | az | za).
CREATE OR REPLACE FUNCTION public.murabba_app_items(p_source uuid DEFAULT NULL, p_search text DEFAULT NULL, p_group int DEFAULT NULL,
                                                   p_sort text DEFAULT 'default', p_limit int DEFAULT 60, p_offset int DEFAULT 0)
RETURNS TABLE (source_id uuid, item_id int, name text, code text, group_name text, qty numeric, unit text,
               sale_price numeric, buy_price numeric, whole_price numeric, private_price numeric, sale_currency_id int, buy_currency_id int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH it AS (
        SELECT i.source_id, (i.data->>'Id')::int id, i.data->>'Name' nm, nullif(i.data->>'ItemCode', '') cd, (i.data->>'GroupId')::int gid,
               (i.data->>'Fill1')::text f1, (i.data->>'SalePrice1')::numeric sp, (i.data->>'BuyPrice')::numeric bp,
               (i.data->>'SalePriceWhole')::numeric wp, (i.data->>'SalePricePrivate')::numeric pp,
               (i.data->>'SaleCurrencyId')::int sc, (i.data->>'BuyCurrencyId')::int bc, (i.data->>'DateAdded')::timestamp added
        FROM murabba.raw i
        WHERE i.tbl = 'Items' AND i.gone_at IS NULL AND NOT coalesce((i.data->>'Deleted')::boolean, false)
          AND (p_source IS NULL OR i.source_id = p_source) AND (p_group IS NULL OR (i.data->>'GroupId')::int = p_group)
          AND (p_search IS NULL OR btrim(p_search) = '' OR i.data->>'Name' ILIKE '%' || btrim(p_search) || '%'
               OR coalesce(i.data->>'ItemCode', '') ILIKE '%' || btrim(p_search) || '%'
               OR EXISTS (SELECT 1 FROM murabba.raw bc WHERE bc.source_id = i.source_id AND bc.tbl = 'Barcodes' AND bc.gone_at IS NULL
                          AND bc.data->>'ItemId' = i.pk AND bc.data::text ILIKE '%' || btrim(p_search) || '%')))
    SELECT it.source_id, it.id, it.nm, it.cd, g.data->>'Name',
           coalesce((SELECT sum(qq.qty) FROM murabba.quantities qq JOIN murabba.sources s ON s.id = qq.source_id
                     WHERE qq.source_id = it.source_id AND qq.item_id = it.id AND NOT qq.deleted
                       AND (s.sales_store_ids IS NULL OR qq.store_id = ANY (s.sales_store_ids))), 0),
           nullif(fl.data->>'Name', ''), it.sp, it.bp, it.wp, it.pp, it.sc, it.bc
    FROM it
    LEFT JOIN murabba.raw g ON g.source_id = it.source_id AND g.tbl = 'Groups' AND g.pk = it.gid::text
    LEFT JOIN murabba.raw fl ON fl.source_id = it.source_id AND fl.tbl = 'Fillings' AND fl.pk = it.f1
    ORDER BY CASE WHEN p_sort = 'price_desc' THEN -it.sp WHEN p_sort = 'price_asc' THEN it.sp END NULLS LAST,
             CASE WHEN p_sort = 'newest' THEN it.added END DESC NULLS LAST,
             CASE WHEN p_sort = 'oldest' THEN it.added END ASC NULLS LAST,
             CASE WHEN p_sort = 'za' THEN it.nm END DESC,
             CASE WHEN p_sort IN ('az', 'default') THEN it.nm END ASC,
             it.id
    LIMIT least(greatest(coalesce(p_limit, 60), 1), 500) OFFSET greatest(coalesce(p_offset, 0), 0);
END $$;

CREATE OR REPLACE FUNCTION public.murabba_app_groups(p_source uuid DEFAULT NULL)
RETURNS TABLE (source_id uuid, group_id int, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY SELECT g.source_id, (g.data->>'Id')::int, g.data->>'Name' FROM murabba.raw g
    WHERE g.tbl = 'Groups' AND g.gone_at IS NULL AND NOT coalesce((g.data->>'Deleted')::boolean, false)
      AND (p_source IS NULL OR g.source_id = p_source) ORDER BY 3;
END $$;

-- الإشعارات: المواد وقوائم البيع/الشراء والسندات المحذوفة، الأحدث أول.
CREATE OR REPLACE FUNCTION public.murabba_app_notifications(p_source uuid DEFAULT NULL, p_limit int DEFAULT 200)
RETURNS TABLE (source_id uuid, kind text, title text, by_user text, at timestamp, ref_id int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH u AS (SELECT us.source_id, us.pk, us.data->>'Name' nm FROM murabba.raw us WHERE us.tbl = 'Users')
    SELECT * FROM (
        SELECT i.source_id, 'item'::text, 'تم حذف المادة ' || coalesce(i.data->>'Name', ''), u.nm, (i.data->>'DeletedTime')::timestamp, (i.data->>'Id')::int
        FROM murabba.raw i LEFT JOIN u ON u.source_id = i.source_id AND u.pk = i.data->>'DeleteUserId'
        WHERE i.tbl = 'Items' AND i.gone_at IS NULL AND coalesce((i.data->>'Deleted')::boolean, false) AND (p_source IS NULL OR i.source_id = p_source)
        UNION ALL
        SELECT b.source_id, CASE WHEN b.data->>'OperationType' = '9' THEN 'purchase' ELSE 'sale' END,
               'تم حذف هذه القائمة: ' || coalesce(b.data->>'Explanation', '#' || (b.data->>'BillId')), u.nm,
               coalesce((b.data->>'RemoveDate')::timestamp, (b.data->>'Date')::timestamp), (b.data->>'Id')::int
        FROM murabba.raw b LEFT JOIN u ON u.source_id = b.source_id AND u.pk = b.data->>'DeleteUserId'
        WHERE b.tbl = 'Bills' AND b.gone_at IS NULL AND (coalesce((b.data->>'Deleted')::boolean, false) OR coalesce((b.data->>'Removed')::boolean, false))
          AND (p_source IS NULL OR b.source_id = p_source)
        UNION ALL
        SELECT o.source_id, 'bond', 'تم حذف سند بمبلغ ' || to_char((o.data->>'Amount1')::numeric, 'FM999,999,999,990') || coalesce(' — ' || nullif(o.data->>'Reason', ''), ''),
               u.nm, coalesce((o.data->>'DeletedDate')::timestamp, (o.data->>'Date')::timestamp), (o.data->>'Id')::int
        FROM murabba.raw o LEFT JOIN u ON u.source_id = o.source_id AND u.pk = o.data->>'DeleteUserId'
        WHERE o.tbl = 'Bonds' AND o.gone_at IS NULL AND coalesce((o.data->>'Deleted')::boolean, false) AND (p_source IS NULL OR o.source_id = p_source)
    ) z ORDER BY 5 DESC NULLS LAST LIMIT least(greatest(coalesce(p_limit, 200), 1), 1000);
END $$;

DO $$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY['murabba_app_home(date)', 'murabba_app_week(date,uuid)', 'murabba_app_list(uuid,text,date,date)',
        'murabba_app_accounts(uuid,text,text,date)', 'murabba_app_accounts_total(uuid)', 'murabba_app_statement(uuid,int,int)',
        'murabba_app_bill(uuid,int)', 'murabba_app_items(uuid,text,int,text,int,int)', 'murabba_app_groups(uuid)',
        'murabba_app_notifications(uuid,int)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
    END LOOP;
END $$;
REVOKE ALL ON FUNCTION murabba.kind_of(int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION murabba.balances_at(date, uuid) FROM PUBLIC, anon, authenticated;
