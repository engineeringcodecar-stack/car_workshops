-- 20261295_murabba_finance_sync
-- لوحة المربع المالية: نسخة كاملة (قراءة بس) من كل جداول قاعدة المربع بكل فرع، يرفعها برنامج السحب
-- (tools/murabba-agent) كل كم دقيقة، وعروض مرتبة فوكها، ودوال تقارير للإدارة بس: المبيعات، الأرباح، المشتريات،
-- المصروفات، النقد، الديون لنا وعلينا، المخزن، والفواتير المحذوفة/المعدلة. بأي تاريخ أو فترة.
--
-- معاني المربع (مؤكدة على قاعدة الكراج 25/12):
--   Bills.OperationType: 2 بيع، 9 شراء.  Bonds.OperationsType: 0 قبض، 1 دفع، 5 صرف.
--   accounts.AccountTypeId: 1610 زبائن، 2614 شركات/موردين، 1631 أفرع، 1811/1812 صناديق ونقد، 3xxx مصاريف.
--   رصيد الحساب = باقي فواتير البيع − باقي فواتير الشراء − سندات منه + سندات إله
--   (تطابق ويه كشف حساب «تاير مول» بالمربع: −24,043,250).
-- العملات ما تنجمع: كل رقم يطلع لكل عملة بروحها.
-- جداول جديدة بس؛ ما يلمس أي بيانات موجودة. قاعدة الصور (MorabaaItemImages) ما تنسحب.

CREATE SCHEMA IF NOT EXISTS murabba;
REVOKE ALL ON SCHEMA murabba FROM PUBLIC, anon, authenticated;

-- كل قاعدة مربع مربوطة (عادة وحدة لكل فرع).
CREATE TABLE murabba.sources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    branch_id uuid REFERENCES public.branches(id),
    name text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    sales_store_ids int[],                 -- مخازن البيع اللي تنحسب بالمخزن (فارغ = كلها)
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    last_sync_at timestamptz,
    last_error text,
    last_counts jsonb,
    disabled_at timestamptz
);

-- نسخة كاملة من قاعدة المربع: كل جدول وكل صف مثل ما هو (jsonb بأسماء أعمدة المربع).
-- المفتاح: القاعدة + الجدول + المفتاح الأساسي. الصف المنحذف من المربع ما ينمسح هنا: ينعلّم gone_at (أرشفة).
CREATE TABLE murabba.raw (
    source_id uuid NOT NULL REFERENCES murabba.sources(id),
    db text NOT NULL,
    tbl text NOT NULL,
    pk text NOT NULL,
    rv bigint,                               -- RowVersion إذا الجدول بيه
    data jsonb NOT NULL,
    synced_at timestamptz NOT NULL DEFAULT now(),
    gone_at timestamptz,
    PRIMARY KEY (source_id, db, tbl, pk));
CREATE INDEX ON murabba.raw (source_id, db, tbl) WHERE gone_at IS NULL;

-- فهرس الجداول اللي انسحبت: الأعمدة وأنواعها، المفتاح، آخر RowVersion (البرنامج يكمّل منه).
CREATE TABLE murabba.raw_tables (
    source_id uuid NOT NULL REFERENCES murabba.sources(id),
    db text NOT NULL,
    tbl text NOT NULL,
    columns jsonb,
    pk_cols text[],
    has_rv boolean NOT NULL DEFAULT false,
    source_rows int,
    last_rv bigint,
    synced_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_id, db, tbl));

-- عروض مرتبة للتقارير (أسماء أعمدة المربع المؤكدة على قاعدة الكراج). أي جدول ثاني نضيفله عرض وقت ما نحتاجه.
CREATE VIEW murabba.currencies AS
SELECT source_id, (data->>'Id')::int AS id, coalesce(data->>'Name', data->>'CurrencyName') AS name
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'Currencys' AND gone_at IS NULL;

CREATE VIEW murabba.stores AS
SELECT source_id, (data->>'Id')::int AS id, data->>'Name' AS name, coalesce((data->>'Deleted')::boolean, false) AS deleted
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'Stores' AND gone_at IS NULL;

CREATE VIEW murabba.accounts AS
SELECT source_id, (data->>'AccountId')::int AS id, (data->>'AccountTypeId')::int AS type_id, data->>'Name' AS name,
       coalesce((data->>'IsCash')::boolean, false) AS is_cash, data->>'Mobile' AS mobile,
       coalesce((data->>'Deleted')::boolean, false) AS deleted
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'accounts' AND gone_at IS NULL;

CREATE VIEW murabba.bills AS
SELECT source_id, (data->>'Id')::int AS id, (data->>'BillId')::int AS bill_no, (data->>'Date')::timestamp AS bill_date,
       (data->>'OperationType')::int AS op_type, (data->>'AccountId')::int AS account_id, (data->>'StoreId')::int AS store_id,
       (data->>'CurrencyId1')::int AS currency_id, (data->>'BillAmount1')::numeric AS amount, (data->>'Paid1')::numeric AS paid,
       (data->>'Remain1')::numeric AS remain, (data->>'Discount1')::numeric AS discount,
       coalesce((data->>'Deleted')::boolean, false) AS deleted, coalesce((data->>'Removed')::boolean, false) AS removed,
       (data->>'RemoveDate')::timestamp AS removed_at, coalesce((data->>'IsEdit')::boolean, false) AS is_edit,
       (data->>'DeleteUserId')::int AS delete_user_id, data->>'Note' AS note
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'Bills' AND gone_at IS NULL;

CREATE VIEW murabba.bill_items AS
SELECT source_id, (data->>'Id')::int AS id, (data->>'BillId')::int AS bill_no, (data->>'OperationsType')::int AS op_type,
       (data->>'ItemId')::int AS item_id, (data->>'FillingId')::int AS filling_id, (data->>'StoreId')::int AS store_id,
       (data->>'Date')::timestamp AS item_date, (data->>'Number')::numeric AS qty, (data->>'SinglePrice')::numeric AS price,
       (data->>'BuyPrice')::numeric AS buy_price, (data->>'Discount')::numeric AS discount,
       coalesce((data->>'Deleted')::boolean, false) AS deleted
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'BillItems' AND gone_at IS NULL;

CREATE VIEW murabba.bonds AS
SELECT source_id, (data->>'Id')::int AS id, (data->>'OperationsType')::int AS op_type, (data->>'Date')::timestamp AS bond_date,
       (data->>'AccountFromId')::int AS account_from, (data->>'AccountToId')::int AS account_to,
       (data->>'Currency1Id')::int AS currency_id, (data->>'Amount1')::numeric AS amount, coalesce(data->>'Disacount', data->>'Disacount2')::numeric AS discount,
       data->>'Reason' AS reason, data->>'Note' AS note,
       coalesce((data->>'Deleted')::boolean, false) AS deleted, coalesce((data->>'IsEdit')::boolean, false) AS is_edit
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'Bonds' AND gone_at IS NULL;

CREATE VIEW murabba.items AS
SELECT source_id, (data->>'Id')::int AS id, data->>'Name' AS name, data->>'ItemCode' AS code, (data->>'GroupId')::int AS group_id,
       (data->>'CompanyId')::int AS company_id, (data->>'BuyPrice')::numeric AS buy_price, (data->>'BuyCurrencyId')::int AS buy_currency_id,
       (data->>'LastBuyPrice')::numeric AS last_buy_price, (data->>'SalePrice1')::numeric AS sale_price,
       (data->>'SaleCurrencyId')::int AS sale_currency_id, (data->>'Minimum')::numeric AS minimum,
       coalesce((data->>'Deleted')::boolean, false) AS deleted
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'Items' AND gone_at IS NULL;

CREATE VIEW murabba.quantities AS
SELECT source_id, coalesce(data->>'ID', data->>'Id')::int AS id, (data->>'ItemId')::int AS item_id, (data->>'StoreId')::int AS store_id,
       (data->>'Number')::numeric AS qty, coalesce((data->>'Deleted')::boolean, false) AS deleted
FROM murabba.raw WHERE db = 'MorabaaDB' AND tbl = 'Quantities' AND gone_at IS NULL;

-- ===== الإدارة بس =====
CREATE OR REPLACE FUNCTION murabba.can_read() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.has_permission('murabba.finance')
$$;

-- ربط قاعدة جديدة: يرجّع الرمز مرة وحدة (ينحفظ بإعدادات برنامج السحب). Owner/Admin بس.
CREATE OR REPLACE FUNCTION public.murabba_create_source(p_branch uuid, p_name text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_token text;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL AND e.role::text IN ('Owner','Admin')) THEN
        RAISE EXCEPTION 'ربط المربع للإدارة بس';
    END IF;
    v_token := 'mrb_' || encode(gen_random_bytes(24), 'hex');
    INSERT INTO murabba.sources (branch_id, name, token_hash, created_by)
    VALUES (p_branch, btrim(p_name), encode(digest(v_token, 'sha256'), 'hex'), auth.uid());
    RETURN v_token;
END $$;
REVOKE ALL ON FUNCTION public.murabba_create_source(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.murabba_create_source(uuid, text) TO authenticated;

-- برنامج السحب (tools/murabba-agent). كل الدوال تاخذ رمز القاعدة.
CREATE OR REPLACE FUNCTION murabba.source_of(p_token text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
    SELECT id FROM murabba.sources WHERE token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex') AND disabled_at IS NULL
$$;
REVOKE ALL ON FUNCTION murabba.source_of(text) FROM PUBLIC, anon, authenticated;

-- فهرس الجداول: البرنامج يرسل أعمدة كل جدول، ويرجعله آخر RowVersion انحفظ (حتى يكمّل من وين وكف).
CREATE OR REPLACE FUNCTION public.murabba_catalog(p_token text, p_tables jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_src uuid := murabba.source_of(p_token);
BEGIN
    IF v_src IS NULL THEN RAISE EXCEPTION 'رمز المربع غير صحيح'; END IF;
    INSERT INTO murabba.raw_tables (source_id, db, tbl, columns, pk_cols, has_rv, source_rows)
    SELECT v_src, t.db, t.tbl, t.columns, t.pk_cols, coalesce(t.has_rv, false), t.source_rows
    FROM jsonb_to_recordset(p_tables) t(db text, tbl text, columns jsonb, pk_cols text[], has_rv boolean, source_rows int)
    ON CONFLICT (source_id, db, tbl) DO UPDATE SET columns = EXCLUDED.columns, pk_cols = EXCLUDED.pk_cols,
        has_rv = EXCLUDED.has_rv, source_rows = EXCLUDED.source_rows, synced_at = now();
    UPDATE murabba.sources SET last_sync_at = now() WHERE id = v_src;
    RETURN coalesce((SELECT jsonb_object_agg(r.db || '.' || r.tbl, r.last_rv) FROM murabba.raw_tables r
                     WHERE r.source_id = v_src AND r.last_rv IS NOT NULL), '{}'::jsonb);
END $$;

-- صفوف جدول: [{"k":"<المفتاح>","rv":<رقم أو null>,"d":{...الصف...}}]، حد 1000 بالدفعة.
CREATE OR REPLACE FUNCTION public.murabba_ingest(p_token text, p_db text, p_tbl text, p_rows jsonb)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_src uuid := murabba.source_of(p_token); n int;
BEGIN
    IF v_src IS NULL THEN RAISE EXCEPTION 'رمز المربع غير صحيح'; END IF;
    IF jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 1000 THEN RAISE EXCEPTION 'الدفعة لازم مصفوفة بحد 1000 صف'; END IF;
    INSERT INTO murabba.raw (source_id, db, tbl, pk, rv, data)
    SELECT v_src, p_db, p_tbl, r.k, r.rv, r.d FROM jsonb_to_recordset(p_rows) r(k text, rv bigint, d jsonb)
    WHERE r.k IS NOT NULL AND r.d IS NOT NULL
    ON CONFLICT (source_id, db, tbl, pk) DO UPDATE SET rv = EXCLUDED.rv, data = EXCLUDED.data, synced_at = now(), gone_at = NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE murabba.raw_tables t SET last_rv = greatest(coalesce(t.last_rv, 0), (SELECT max(r.rv) FROM jsonb_to_recordset(p_rows) r(rv bigint))),
           synced_at = now()
    WHERE t.source_id = v_src AND t.db = p_db AND t.tbl = p_tbl AND EXISTS (SELECT 1 FROM jsonb_to_recordset(p_rows) r(rv bigint) WHERE r.rv IS NOT NULL);
    UPDATE murabba.sources SET last_sync_at = now() WHERE id = v_src;
    RETURN n;
END $$;

-- صفوف انحذفت من المربع: تنعلّم gone_at (ما تنمسح).
CREATE OR REPLACE FUNCTION public.murabba_gone(p_token text, p_db text, p_tbl text, p_keys jsonb)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_src uuid := murabba.source_of(p_token); n int;
BEGIN
    IF v_src IS NULL THEN RAISE EXCEPTION 'رمز المربع غير صحيح'; END IF;
    IF jsonb_typeof(p_keys) <> 'array' OR jsonb_array_length(p_keys) > 5000 THEN RAISE EXCEPTION 'المفاتيح لازم مصفوفة بحد 5000'; END IF;
    UPDATE murabba.raw SET gone_at = now()
    WHERE source_id = v_src AND db = p_db AND tbl = p_tbl AND gone_at IS NULL AND pk IN (SELECT jsonb_array_elements_text(p_keys));
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;

-- نهاية كل دورة سحب: الأعداد وآخر خطأ.
CREATE OR REPLACE FUNCTION public.murabba_status(p_token text, p_counts jsonb, p_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_src uuid := murabba.source_of(p_token);
BEGIN
    IF v_src IS NULL THEN RAISE EXCEPTION 'رمز المربع غير صحيح'; END IF;
    UPDATE murabba.sources SET last_sync_at = now(), last_error = p_error, last_counts = coalesce(p_counts, last_counts) WHERE id = v_src;
END $$;

DO $$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY['murabba_catalog(text,jsonb)', 'murabba_ingest(text,text,text,jsonb)', 'murabba_gone(text,text,text,jsonb)',
        'murabba_status(text,jsonb,text)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO anon, authenticated', f);
    END LOOP;
END $$;

-- ===== التقارير =====
-- القواعد المربوطة وحالة آخر سحب.
CREATE OR REPLACE FUNCTION public.murabba_sources()
RETURNS TABLE (id uuid, branch_id uuid, name text, last_sync_at timestamptz, last_error text, last_counts jsonb, disabled boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY SELECT s.id, s.branch_id, s.name, s.last_sync_at, s.last_error, s.last_counts, s.disabled_at IS NOT NULL
                 FROM murabba.sources s ORDER BY s.created_at;
END $$;

-- ملخص الفترة لكل عملة: المبيعات، النقدي والآجل، الخصم، الأرباح، المشتريات، المصروفات، القبض والدفع، حركة النقد.
CREATE OR REPLACE FUNCTION public.murabba_summary(p_from date, p_to date, p_source uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    WITH b AS (
        SELECT * FROM murabba.bills WHERE NOT deleted AND NOT removed AND bill_date >= p_from AND bill_date < p_to + 1
          AND (p_source IS NULL OR source_id = p_source)),
    cash_acc AS (
        SELECT source_id, id FROM murabba.accounts WHERE type_id IN (1811, 1812) OR is_cash),
    bd AS (
        SELECT o.*, (ca_to.id IS NOT NULL) AS to_cash, (ca_from.id IS NOT NULL) AS from_cash
        FROM murabba.bonds o
        LEFT JOIN cash_acc ca_to ON ca_to.source_id = o.source_id AND ca_to.id = o.account_to
        LEFT JOIN cash_acc ca_from ON ca_from.source_id = o.source_id AND ca_from.id = o.account_from
        WHERE NOT o.deleted AND o.bond_date >= p_from AND o.bond_date < p_to + 1 AND (p_source IS NULL OR o.source_id = p_source)),
    prof AS (
        SELECT coalesce(hb.currency_id, 0) AS cur,
               sum((coalesce(i.price,0) - coalesce(i.buy_price,0)) * coalesce(i.qty,0) - coalesce(i.discount,0)) AS gross,
               sum(coalesce(i.buy_price,0) * coalesce(i.qty,0)) AS cost
        FROM murabba.bill_items i
        JOIN LATERAL (SELECT x.currency_id FROM murabba.bills x WHERE x.source_id = i.source_id AND x.bill_no = i.bill_no
                      AND x.op_type = i.op_type AND NOT x.deleted AND NOT x.removed ORDER BY x.id DESC LIMIT 1) hb ON true
        WHERE NOT i.deleted AND i.op_type = 2 AND i.item_date >= p_from AND i.item_date < p_to + 1
          AND (p_source IS NULL OR i.source_id = p_source)
        GROUP BY 1),
    curs AS (
        SELECT coalesce(currency_id,0) cur FROM b UNION SELECT coalesce(currency_id,0) FROM bd UNION SELECT cur FROM prof),
    per AS (
        SELECT c.cur,
            (SELECT max(name) FROM murabba.currencies WHERE id = c.cur) AS currency,
            (SELECT count(*) FROM b WHERE op_type = 2 AND coalesce(currency_id,0) = c.cur) AS sales_count,
            (SELECT coalesce(sum(amount),0) FROM b WHERE op_type = 2 AND coalesce(currency_id,0) = c.cur) AS sales,
            (SELECT coalesce(sum(paid),0) FROM b WHERE op_type = 2 AND coalesce(currency_id,0) = c.cur) AS sales_paid,
            (SELECT coalesce(sum(remain),0) FROM b WHERE op_type = 2 AND coalesce(currency_id,0) = c.cur) AS sales_credit,
            (SELECT coalesce(sum(discount),0) FROM b WHERE op_type = 2 AND coalesce(currency_id,0) = c.cur) AS sales_discount,
            (SELECT coalesce(sum(gross),0) FROM prof WHERE prof.cur = c.cur)
              - (SELECT coalesce(sum(discount),0) FROM b WHERE op_type = 2 AND coalesce(currency_id,0) = c.cur) AS profit,
            (SELECT coalesce(sum(cost),0) FROM prof WHERE prof.cur = c.cur) AS sales_cost,
            (SELECT count(*) FROM b WHERE op_type = 9 AND coalesce(currency_id,0) = c.cur) AS purchases_count,
            (SELECT coalesce(sum(amount),0) FROM b WHERE op_type = 9 AND coalesce(currency_id,0) = c.cur) AS purchases,
            (SELECT coalesce(sum(paid),0) FROM b WHERE op_type = 9 AND coalesce(currency_id,0) = c.cur) AS purchases_paid,
            (SELECT coalesce(sum(remain),0) FROM b WHERE op_type = 9 AND coalesce(currency_id,0) = c.cur) AS purchases_credit,
            (SELECT coalesce(sum(amount),0) FROM bd WHERE op_type = 5 AND coalesce(currency_id,0) = c.cur) AS expenses,
            (SELECT coalesce(sum(amount),0) FROM bd WHERE op_type = 0 AND coalesce(currency_id,0) = c.cur) AS receipts,
            (SELECT coalesce(sum(amount),0) FROM bd WHERE op_type = 1 AND coalesce(currency_id,0) = c.cur) AS payments,
            (SELECT coalesce(sum(paid),0) FROM b WHERE op_type = 2 AND coalesce(currency_id,0) = c.cur)
              - (SELECT coalesce(sum(paid),0) FROM b WHERE op_type = 9 AND coalesce(currency_id,0) = c.cur)
              + (SELECT coalesce(sum(amount),0) FROM bd WHERE to_cash AND NOT from_cash AND coalesce(currency_id,0) = c.cur)
              - (SELECT coalesce(sum(amount),0) FROM bd WHERE from_cash AND NOT to_cash AND coalesce(currency_id,0) = c.cur) AS cash_flow
        FROM curs c)
    SELECT jsonb_build_object(
        'from', p_from, 'to', p_to,
        'currencies', coalesce((SELECT jsonb_agg(to_jsonb(per) ORDER BY per.cur) FROM per), '[]'::jsonb),
        'expenses_by_account', coalesce((
            SELECT jsonb_agg(jsonb_build_object('account', x.name, 'currency_id', x.cur, 'amount', x.amt) ORDER BY x.amt DESC)
            FROM (SELECT coalesce(a.name, '#' || bd.account_to) AS name, coalesce(bd.currency_id,0) AS cur, sum(bd.amount) AS amt
                  FROM bd LEFT JOIN murabba.accounts a ON a.source_id = bd.source_id AND a.id = bd.account_to
                  WHERE bd.op_type = 5 GROUP BY 1, 2) x), '[]'::jsonb),
        'deleted_sales', (SELECT count(*) FROM murabba.bills x WHERE x.op_type = 2 AND (x.deleted OR x.removed)
                          AND x.bill_date >= p_from AND x.bill_date < p_to + 1 AND (p_source IS NULL OR x.source_id = p_source)),
        'edited_sales', (SELECT count(*) FROM b WHERE op_type = 2 AND is_edit)
    ) INTO v;
    RETURN v;
END $$;

-- أرقام كل يوم (للرسم والجدول).
CREATE OR REPLACE FUNCTION public.murabba_daily(p_from date, p_to date, p_source uuid DEFAULT NULL)
RETURNS TABLE (day date, currency_id int, sales numeric, sales_paid numeric, profit numeric, purchases numeric, expenses numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    IF p_to - p_from > 400 THEN RAISE EXCEPTION 'الفترة طويلة (حد 400 يوم)'; END IF;
    RETURN QUERY
    WITH b AS (
        SELECT bill_date::date d, coalesce(x.currency_id,0) cur, op_type, amount, paid, discount FROM murabba.bills x
        WHERE NOT deleted AND NOT removed AND bill_date >= p_from AND bill_date < p_to + 1 AND (p_source IS NULL OR source_id = p_source)),
    pr AS (
        SELECT i.item_date::date d, coalesce(hb.currency_id,0) cur,
               sum((coalesce(i.price,0) - coalesce(i.buy_price,0)) * coalesce(i.qty,0) - coalesce(i.discount,0)) g
        FROM murabba.bill_items i
        JOIN LATERAL (SELECT x.currency_id FROM murabba.bills x WHERE x.source_id = i.source_id AND x.bill_no = i.bill_no
                      AND x.op_type = i.op_type AND NOT x.deleted AND NOT x.removed ORDER BY x.id DESC LIMIT 1) hb ON true
        WHERE NOT i.deleted AND i.op_type = 2 AND i.item_date >= p_from AND i.item_date < p_to + 1 AND (p_source IS NULL OR i.source_id = p_source)
        GROUP BY 1, 2),
    ex AS (
        SELECT bond_date::date d, coalesce(o.currency_id,0) cur, sum(amount) a FROM murabba.bonds o
        WHERE NOT deleted AND op_type = 5 AND bond_date >= p_from AND bond_date < p_to + 1 AND (p_source IS NULL OR source_id = p_source)
        GROUP BY 1, 2),
    k AS (SELECT d, cur FROM b UNION SELECT d, cur FROM pr UNION SELECT d, cur FROM ex)
    SELECT k.d, k.cur,
        coalesce((SELECT sum(amount) FROM b WHERE b.d = k.d AND b.cur = k.cur AND op_type = 2), 0),
        coalesce((SELECT sum(paid) FROM b WHERE b.d = k.d AND b.cur = k.cur AND op_type = 2), 0),
        coalesce((SELECT sum(g) FROM pr WHERE pr.d = k.d AND pr.cur = k.cur), 0)
          - coalesce((SELECT sum(discount) FROM b WHERE b.d = k.d AND b.cur = k.cur AND op_type = 2), 0),
        coalesce((SELECT sum(amount) FROM b WHERE b.d = k.d AND b.cur = k.cur AND op_type = 9), 0),
        coalesce((SELECT sum(a) FROM ex WHERE ex.d = k.d AND ex.cur = k.cur), 0)
    FROM k ORDER BY 1, 2;
END $$;

-- أرصدة الحسابات لحد تاريخ (الديون لنا موجب، علينا سالب)، لكل عملة. الصناديق: رصيد السندات والفواتير النقدية.
CREATE OR REPLACE FUNCTION public.murabba_balances(p_as_of date, p_source uuid DEFAULT NULL)
RETURNS TABLE (source_id uuid, account_id int, name text, type_id int, currency_id int, balance numeric, last_move timestamp)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH mv AS (
        SELECT x.source_id s, x.account_id acc, coalesce(x.currency_id,0) cur,
               CASE x.op_type WHEN 2 THEN coalesce(x.remain,0) WHEN 9 THEN -coalesce(x.remain,0) ELSE 0 END amt, x.bill_date dt
        FROM murabba.bills x WHERE NOT x.deleted AND NOT x.removed AND x.bill_date < p_as_of + 1 AND x.op_type IN (2, 9)
          AND (p_source IS NULL OR x.source_id = p_source)
        UNION ALL
        SELECT o.source_id, o.account_from, coalesce(o.currency_id,0), -coalesce(o.amount,0), o.bond_date
        FROM murabba.bonds o WHERE NOT o.deleted AND o.bond_date < p_as_of + 1 AND (p_source IS NULL OR o.source_id = p_source)
        UNION ALL
        SELECT o.source_id, o.account_to, coalesce(o.currency_id,0), coalesce(o.amount,0), o.bond_date
        FROM murabba.bonds o WHERE NOT o.deleted AND o.bond_date < p_as_of + 1 AND (p_source IS NULL OR o.source_id = p_source))
    SELECT mv.s, mv.acc, a.name, a.type_id, mv.cur, sum(mv.amt), max(mv.dt)
    FROM mv LEFT JOIN murabba.accounts a ON a.source_id = mv.s AND a.id = mv.acc
    WHERE mv.acc IS NOT NULL
    GROUP BY mv.s, mv.acc, a.name, a.type_id, mv.cur
    HAVING abs(sum(mv.amt)) >= 1
    ORDER BY abs(sum(mv.amt)) DESC;
END $$;

-- المخزن: الأرصدة الحالية وقيمتها بسعر الشراء.
CREATE OR REPLACE FUNCTION public.murabba_stock(p_source uuid DEFAULT NULL, p_search text DEFAULT NULL, p_limit int DEFAULT 300)
RETURNS TABLE (source_id uuid, item_id int, name text, code text, qty numeric, buy_price numeric, buy_currency_id int,
               sale_price numeric, sale_currency_id int, minimum numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    SELECT it.source_id, it.id, it.name, it.code,
           coalesce((SELECT sum(q.qty) FROM murabba.quantities q JOIN murabba.sources s ON s.id = q.source_id
                     WHERE q.source_id = it.source_id AND q.item_id = it.id AND NOT q.deleted
                       AND (s.sales_store_ids IS NULL OR q.store_id = ANY (s.sales_store_ids))), 0),
           it.buy_price, it.buy_currency_id, it.sale_price, it.sale_currency_id, it.minimum
    FROM murabba.items it
    WHERE NOT it.deleted AND (p_source IS NULL OR it.source_id = p_source)
      AND (p_search IS NULL OR btrim(p_search) = '' OR it.name ILIKE '%' || btrim(p_search) || '%' OR it.code ILIKE '%' || btrim(p_search) || '%')
    ORDER BY it.name
    LIMIT least(greatest(coalesce(p_limit, 300), 1), 2000);
END $$;

CREATE OR REPLACE FUNCTION public.murabba_stock_value(p_source uuid DEFAULT NULL)
RETURNS TABLE (currency_id int, items int, value numeric, negative_items int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH q AS (
        SELECT it.source_id, it.id, coalesce(it.buy_currency_id,0) cur, coalesce(it.buy_price,0) bp, sum(qt.qty) qty
        FROM murabba.items it
        JOIN murabba.sources s ON s.id = it.source_id
        JOIN murabba.quantities qt ON qt.source_id = it.source_id AND qt.item_id = it.id AND NOT qt.deleted
             AND (s.sales_store_ids IS NULL OR qt.store_id = ANY (s.sales_store_ids))
        WHERE NOT it.deleted AND (p_source IS NULL OR it.source_id = p_source)
        GROUP BY 1, 2, 3, 4)
    SELECT q.cur, count(*) FILTER (WHERE q.qty > 0)::int, sum(greatest(q.qty,0) * q.bp), count(*) FILTER (WHERE q.qty < 0)::int
    FROM q GROUP BY q.cur ORDER BY 1;
END $$;

-- كل الجداول اللي انسحبت (للتطوير: نشوف شنو موجود ونختار).
CREATE OR REPLACE FUNCTION public.murabba_tables(p_source uuid DEFAULT NULL)
RETURNS TABLE (source_id uuid, db text, tbl text, columns jsonb, has_rv boolean, source_rows int, stored_rows bigint, synced_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    SELECT t.source_id, t.db, t.tbl, t.columns, t.has_rv, t.source_rows,
           (SELECT count(*) FROM murabba.raw r WHERE r.source_id = t.source_id AND r.db = t.db AND r.tbl = t.tbl AND r.gone_at IS NULL),
           t.synced_at
    FROM murabba.raw_tables t WHERE p_source IS NULL OR t.source_id = p_source
    ORDER BY t.db, t.tbl;
END $$;

-- الفواتير المحذوفة والمعدلة بالفترة.
CREATE OR REPLACE FUNCTION public.murabba_bill_changes(p_from date, p_to date, p_source uuid DEFAULT NULL)
RETURNS TABLE (source_id uuid, id int, bill_no int, op_type int, bill_date timestamp, account text, currency_id int, amount numeric,
               deleted boolean, removed_at timestamp, is_edit boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    SELECT x.source_id, x.id, x.bill_no, x.op_type, x.bill_date, a.name, x.currency_id, x.amount, (x.deleted OR x.removed), x.removed_at, x.is_edit
    FROM murabba.bills x LEFT JOIN murabba.accounts a ON a.source_id = x.source_id AND a.id = x.account_id
    WHERE (x.deleted OR x.removed OR x.is_edit) AND x.bill_date >= p_from AND x.bill_date < p_to + 1
      AND (p_source IS NULL OR x.source_id = p_source)
    ORDER BY x.bill_date DESC LIMIT 500;
END $$;

DO $$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY['murabba_sources()', 'murabba_summary(date,date,uuid)', 'murabba_daily(date,date,uuid)',
        'murabba_balances(date,uuid)', 'murabba_stock(uuid,text,int)', 'murabba_stock_value(uuid)', 'murabba_bill_changes(date,date,uuid)', 'murabba_tables(uuid)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
    END LOOP;
END $$;
REVOKE ALL ON FUNCTION murabba.can_read() FROM PUBLIC, anon, authenticated;
