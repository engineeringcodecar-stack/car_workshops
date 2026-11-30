-- Fixes from the system review (2026-12-01). Depends on 20261131. Safe to run more than once.
--
-- 1. Discount limits, enforced by the database for every screen (audit, reception, direct sale):
--    a discount can never be negative or larger than the invoice, and an account may carry its own
--    ceiling as a percentage (employees.max_discount_percent; empty = no ceiling of its own).
--    Owner/Admin have no ceiling. Only a CHANGED discount is checked, so old invoices still save.
-- 2. الرقابة الإدارية records more:
--    - additions, not only deletes: HR employees, attendance, contracts and their payments, stock
--      items and branches;
--    - every changed field of an HR employee, an attendance day and a contract;
--    - the amount received on a closed invoice (the field is amountReceived — the old trigger
--      watched a name that does not exist, so those edits were missed), and the invoice total;
--    - the products of a direct sale when they are edited (before and after).
--    Attendance is filed under the employee's branch so a branch manager sees it.

-- 1. Discount ------------------------------------------------------------------------------------
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS max_discount_percent NUMERIC;
DO $$ BEGIN
    ALTER TABLE public.employees ADD CONSTRAINT employees_max_discount_percent_range
        CHECK (max_discount_percent IS NULL OR (max_discount_percent >= 0 AND max_discount_percent <= 100));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION public.invoice_num(v TEXT) RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN btrim(COALESCE(v, '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN btrim(v)::numeric ELSE 0 END
$$;

CREATE OR REPLACE FUNCTION public.check_invoice_discount()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    np JSONB := CASE WHEN jsonb_typeof(to_jsonb(NEW.selected_services)) = 'array' THEN to_jsonb(NEW.selected_services) -> 0 ELSE to_jsonb(NEW.selected_services) END -> 'pricing';
    op JSONB;
    d NUMERIC; od NUMERIC := 0; grand NUMERIC; cap NUMERIC; who_role TEXT;
BEGIN
    IF np IS NULL OR jsonb_typeof(np) <> 'object' THEN RETURN NEW; END IF;
    d := public.invoice_num(np ->> 'discount');
    IF TG_OP = 'UPDATE' THEN
        op := CASE WHEN jsonb_typeof(to_jsonb(OLD.selected_services)) = 'array' THEN to_jsonb(OLD.selected_services) -> 0 ELSE to_jsonb(OLD.selected_services) END -> 'pricing';
        IF op IS NOT NULL AND jsonb_typeof(op) = 'object' THEN od := public.invoice_num(op ->> 'discount'); END IF;
    END IF;
    IF d = od OR d = 0 THEN RETURN NEW; END IF;       -- unchanged or no discount: nothing to check
    IF d < 0 THEN RAISE EXCEPTION 'الخصم لا يمكن أن يكون سالباً.'; END IF;
    -- The amount the discount is taken from: the accountant's / sale's grand total when recorded,
    -- otherwise the reception figure (total_price is already net of the reception discount).
    grand := CASE WHEN public.invoice_num(np ->> 'grandTotal') > 0 OR btrim(COALESCE(np ->> 'grandTotal', '')) = '0'
                  THEN public.invoice_num(np ->> 'grandTotal')
                  ELSE COALESCE(NEW.total_price, 0) + d END;
    IF d > grand THEN
        RAISE EXCEPTION 'الخصم (%) أكبر من مجموع الفاتورة (%).', to_char(d, 'FM999,999,999,990'), to_char(grand, 'FM999,999,999,990');
    END IF;
    SELECT e.role::text, e.max_discount_percent INTO who_role, cap FROM public.employees e WHERE e.auth_id = auth.uid() LIMIT 1;
    IF cap IS NOT NULL AND COALESCE(who_role, '') NOT IN ('Owner', 'Admin') AND grand > 0 AND d > grand * cap / 100 THEN
        RAISE EXCEPTION 'الخصم أكبر من المسموح لحسابك (% بالمئة = % د.ع). اطلب من المدير.', to_char(cap, 'FM990.##'), to_char(floor(grand * cap / 100), 'FM999,999,999,990');
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS check_invoice_discount ON public.inspection_reports;
CREATE TRIGGER check_invoice_discount BEFORE INSERT OR UPDATE ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.check_invoice_discount();

-- 2. Oversight ----------------------------------------------------------------------------------
-- Readable lines for the newly logged records.
CREATE OR REPLACE FUNCTION public.audit_summary(p_table TEXT, r JSONB)
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    s TEXT; who TEXT;
    uuid_re CONSTANT TEXT := '^[0-9a-fA-F-]{36}$';
BEGIN
    IF p_table = 'inspection_reports' THEN
        SELECT concat_ws(' — ', NULLIF(c.name, ''), NULLIF(btrim(concat_ws(' ', v.make, v.model, v.plate_number)), ''))
          INTO who FROM public.vehicles v LEFT JOIN public.clients c ON c.id = v.client_id
         WHERE (r ->> 'vehicle_id') ~ uuid_re AND v.id = (r ->> 'vehicle_id')::uuid;
        IF who IS NULL AND r ->> 'order_type' = 'sale' THEN
            who := NULLIF(btrim(COALESCE(CASE WHEN jsonb_typeof(r -> 'selected_services') = 'array' THEN r -> 'selected_services' -> 0 ELSE r -> 'selected_services' END ->> 'customerName', '')), '');
        END IF;
        s := concat_ws(' — ',
            CASE WHEN r ->> 'order_type' = 'sale' THEN 'بيع مباشر' ELSE 'أمر عمل' END || ' #' || COALESCE(r ->> 'report_number', '?'),
            who, r ->> 'status', public.audit_money(r ->> 'total_price') || ' د.ع');
    ELSIF p_table = 'clients' THEN
        s := concat_ws(' — ', r ->> 'name', r ->> 'phone');
    ELSIF p_table = 'vehicles' THEN
        s := btrim(concat_ws(' ', r ->> 'make', r ->> 'model', r ->> 'plate_number'));
    ELSIF p_table = 'inventory' THEN
        s := concat_ws(' — ', r ->> 'name', NULLIF(COALESCE(r ->> 'murabba_id', r ->> 'item_code'), ''));
    ELSIF p_table = 'employees' THEN
        s := concat_ws(' — ', r ->> 'name', r ->> 'username', CASE r ->> 'role' WHEN 'Owner' THEN 'المالك' WHEN 'Admin' THEN 'مدير النظام' WHEN 'BranchManager' THEN 'مدير فرع' WHEN 'Supervisor' THEN 'مشرف شفت' WHEN 'Receptionist' THEN 'استقبال' WHEN 'Technician' THEN 'فني' ELSE r ->> 'role' END);
    ELSIF p_table = 'hr_employees' THEN
        s := concat_ws(' — ', r ->> 'full_name', NULLIF(r ->> 'job_title', ''), NULLIF(r ->> 'employee_code', ''));
    ELSIF p_table = 'hr_attendance' THEN
        SELECT concat_ws(' — ', 'دوام ' || COALESCE(r ->> 'date', ''), h.full_name, r ->> 'attendance_status')
          INTO s FROM (SELECT 1) one LEFT JOIN public.hr_employees h ON (r ->> 'employee_id') ~ uuid_re AND h.id = (r ->> 'employee_id')::uuid;
        RETURN left(COALESCE(NULLIF(s, ''), r ->> 'id', ''), 300);
    ELSIF p_table = 'contract_payments' THEN
        SELECT concat_ws(' — ', 'دفعة ' || public.audit_money(r ->> 'amount') || ' د.ع', ct.name, r ->> 'note')
          INTO s FROM (SELECT 1) one LEFT JOIN public.contracts ct ON (r ->> 'contract_id') ~ uuid_re AND ct.id = (r ->> 'contract_id')::uuid;
    ELSE
        s := COALESCE(r ->> 'name', r ->> 'title', r ->> 'label', r ->> 'description', r ->> 'note', r ->> 'notes', '');
    END IF;
    IF p_table NOT IN ('employees', 'hr_employees') AND (r ->> 'employee_id') ~ uuid_re THEN
        SELECT concat_ws(' — ', NULLIF(s, ''), e.name) INTO s FROM public.employees e WHERE e.id = (r ->> 'employee_id')::uuid;
    END IF;
    RETURN left(COALESCE(NULLIF(s, ''), r ->> 'id', ''), 300);
END $$;
REVOKE ALL ON FUNCTION public.audit_summary(TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- Watched list '*' = every column except bookkeeping ones. On insert the watched columns (or the
-- whole row for '*') are kept. A row without its own branch takes its HR employee's branch.
CREATE OR REPLACE FUNCTION public.audit_row_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    o JSONB := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
    n JSONB := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
    watched TEXT[] := CASE WHEN TG_NARGS > 0 AND TG_ARGV[0] <> '' THEN string_to_array(TG_ARGV[0], ',') ELSE '{}'::text[] END;
    skip CONSTANT TEXT[] := ARRAY['id', 'created_at', 'updated_at', 'photo'];
    diff JSONB := '{}'::jsonb;
    k TEXT; act TEXT; via TEXT; r JSONB; br TEXT; fk RECORD; gone BOOLEAN;
BEGIN
    IF watched = ARRAY['*'] THEN
        SELECT COALESCE(array_agg(key), '{}') INTO watched FROM jsonb_object_keys(COALESCE(n, o)) key WHERE key <> ALL (skip);
    END IF;
    IF TG_OP = 'DELETE' THEN
        act := 'delete'; diff := o;
        FOR fk IN SELECT a.attname AS col, c.confrelid::regclass AS ref, ra.attname AS refcol
                  FROM pg_constraint c
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                  JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = c.confkey[1]
                  WHERE c.conrelid = TG_RELID AND c.contype = 'f' AND c.confdeltype = 'c' AND array_length(c.conkey, 1) = 1 LOOP
            CONTINUE WHEN o ->> fk.col IS NULL;
            EXECUTE format('SELECT NOT EXISTS (SELECT 1 FROM %s WHERE %I::text = $1)', fk.ref, fk.refcol) INTO gone USING o ->> fk.col;
            IF gone THEN via := 'cascade'; EXIT; END IF;
        END LOOP;
    ELSE
        IF pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
        IF TG_OP = 'INSERT' THEN
            act := 'create';
            FOREACH k IN ARRAY watched LOOP
                IF n ? k AND n -> k <> 'null'::jsonb THEN diff := diff || jsonb_build_object(k, n -> k); END IF;
            END LOOP;
        ELSIF (o ? 'deleted_at' AND o ->> 'deleted_at' IS NULL AND n ->> 'deleted_at' IS NOT NULL)
           OR (o ? 'archived_at' AND o ->> 'archived_at' IS NULL AND n ->> 'archived_at' IS NOT NULL) THEN
            act := 'delete'; diff := o;
        ELSE
            FOREACH k IN ARRAY watched LOOP
                IF (o -> k) IS DISTINCT FROM (n -> k) THEN
                    diff := diff || jsonb_build_object(k, jsonb_build_object('old', o -> k, 'new', n -> k));
                END IF;
            END LOOP;
            IF diff = '{}'::jsonb THEN RETURN NULL; END IF;
            act := 'edit';
        END IF;
    END IF;
    r := COALESCE(n, o);
    br := r ->> 'branch_id';
    IF br IS NULL AND TG_TABLE_NAME = 'hr_attendance' AND (r ->> 'employee_id') ~ '^[0-9a-fA-F-]{36}$' THEN
        SELECT h.branch_id::text INTO br FROM public.hr_employees h WHERE h.id = (r ->> 'employee_id')::uuid;
    END IF;
    PERFORM public.audit_write(TG_TABLE_NAME, r ->> 'id',
        CASE WHEN br ~ '^[0-9a-fA-F-]{36}$' THEN br::uuid END,
        act, public.audit_summary(TG_TABLE_NAME, CASE WHEN TG_OP = 'DELETE' THEN o ELSE r END), diff, via);
    RETURN NULL;
END $$;

-- A product list as one readable line: «دهن 5W30 ×2 (30,000)، فلتر ×1 (8,000)».
CREATE OR REPLACE FUNCTION public.audit_products(p JSONB) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(string_agg(concat(x ->> 'name', ' ×', COALESCE(x ->> 'qty', '1'), COALESCE(' ' || NULLIF(x ->> 'packageUnit', ''), ''),
                                      ' (', public.audit_money(x ->> 'price'), ')'), '، '), '—')
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]'::jsonb END) x
$$;

CREATE OR REPLACE FUNCTION public.audit_work_order_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    o0 JSONB := CASE WHEN jsonb_typeof(to_jsonb(OLD.selected_services)) = 'array' THEN to_jsonb(OLD.selected_services) -> 0 ELSE to_jsonb(OLD.selected_services) END;
    n0 JSONB := CASE WHEN jsonb_typeof(to_jsonb(NEW.selected_services)) = 'array' THEN to_jsonb(NEW.selected_services) -> 0 ELSE to_jsonb(NEW.selected_services) END;
    op JSONB; np JSONB;
    os TEXT := OLD.status::text; ns TEXT := NEW.status::text;
    was_closed BOOLEAN; diff JSONB := '{}'::jsonb; act TEXT;
BEGIN
    IF pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
    IF o0 IS NULL OR jsonb_typeof(o0) <> 'object' THEN o0 := '{}'::jsonb; END IF;
    IF n0 IS NULL OR jsonb_typeof(n0) <> 'object' THEN n0 := '{}'::jsonb; END IF;
    op := CASE WHEN jsonb_typeof(o0 -> 'pricing') = 'object' THEN o0 -> 'pricing' ELSE '{}'::jsonb END;
    np := CASE WHEN jsonb_typeof(n0 -> 'pricing') = 'object' THEN n0 -> 'pricing' ELSE '{}'::jsonb END;
    was_closed := COALESCE(op ->> 'accounted', '') = 'true';

    IF os IS DISTINCT FROM ns THEN
        IF ns = 'ملغى' THEN act := 'cancel';
        ELSIF os = 'ملغى' THEN act := 'restore';
        ELSIF os = 'تم الانتهاء' THEN act := 'reopen';
        END IF;
        IF act IS NOT NULL THEN diff := jsonb_build_object('status', jsonb_build_object('old', os, 'new', ns)); END IF;
    END IF;
    IF OLD.total_price IS DISTINCT FROM NEW.total_price AND (os = 'تم الانتهاء' OR was_closed) THEN
        diff := diff || jsonb_build_object('total_price', jsonb_build_object('old', OLD.total_price, 'new', NEW.total_price));
    END IF;
    IF public.invoice_num(op ->> 'discount') IS DISTINCT FROM public.invoice_num(np ->> 'discount') THEN
        diff := diff || jsonb_build_object('discount', jsonb_build_object('old', op -> 'discount', 'new', np -> 'discount'));
        act := COALESCE(act, 'discount');
    END IF;
    IF was_closed AND public.invoice_num(op ->> 'grandTotal') IS DISTINCT FROM public.invoice_num(np ->> 'grandTotal') THEN
        diff := diff || jsonb_build_object('grandTotal', jsonb_build_object('old', op -> 'grandTotal', 'new', np -> 'grandTotal'));
    END IF;
    IF was_closed AND public.invoice_num(op ->> 'amountReceived') IS DISTINCT FROM public.invoice_num(np ->> 'amountReceived') THEN
        diff := diff || jsonb_build_object('received', jsonb_build_object('old', op -> 'amountReceived', 'new', np -> 'amountReceived'));
    END IF;
    IF was_closed AND (o0 -> 'products') IS DISTINCT FROM (n0 -> 'products') THEN
        diff := diff || jsonb_build_object('products', jsonb_build_object('old', public.audit_products(o0 -> 'products'), 'new', public.audit_products(n0 -> 'products')));
    END IF;
    IF was_closed AND COALESCE(np ->> 'accounted', '') <> 'true' THEN
        diff := diff || jsonb_build_object('accounted', jsonb_build_object('old', TRUE, 'new', FALSE));
        act := COALESCE(act, 'unclose');
    END IF;
    IF COALESCE(op ->> 'auditExcluded', 'false') IS DISTINCT FROM COALESCE(np ->> 'auditExcluded', 'false') THEN
        diff := diff || jsonb_build_object('auditExcluded', jsonb_build_object('old', COALESCE(op -> 'auditExcluded', 'false'::jsonb), 'new', COALESCE(np -> 'auditExcluded', 'false'::jsonb)));
        act := COALESCE(act, 'exclude');
    END IF;
    IF diff = '{}'::jsonb THEN RETURN NULL; END IF;
    PERFORM public.audit_write('inspection_reports', NEW.id::text, NEW.branch_id, COALESCE(act, 'edit'),
        public.audit_summary('inspection_reports', to_jsonb(NEW)), diff, NULL);
    RETURN NULL;
END $$;

DO $$
DECLARE t RECORD;
BEGIN
    FOR t IN SELECT * FROM (VALUES
        -- table,              watched on update,  logged on insert
        ('hr_employees',       '*',                '*'),
        ('hr_attendance',      '*',                '*'),
        ('contracts',          '*',                'name,is_active'),
        ('contract_payments',  'amount,paid_at,note', 'amount,paid_at,note,contract_id'),
        ('inventory',          NULL,               'name,item_code,murabba_id,quantity,sell_price,purchase_price,base_unit'),
        ('branches',           NULL,               'name'),
        ('employees',          'name,username,role,branch_id,permission_dashboard,permission_reception,permission_work_orders,permission_customers,permission_reports,permission_employees,permission_inventory_prices,allowed_pages,max_discount_percent',
                               'role,branch_id,username,max_discount_percent')
    ) AS x(tbl, upd, ins) LOOP
        CONTINUE WHEN to_regclass('public.' || t.tbl) IS NULL;
        IF t.upd IS NOT NULL THEN
            EXECUTE format('DROP TRIGGER IF EXISTS audit_update ON public.%I', t.tbl);
            EXECUTE format('CREATE TRIGGER audit_update AFTER UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(%L)', t.tbl, t.upd);
        END IF;
        EXECUTE format('DROP TRIGGER IF EXISTS audit_insert ON public.%I', t.tbl);
        EXECUTE format('CREATE TRIGGER audit_insert AFTER INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(%L)', t.tbl, t.ins);
    END LOOP;
END $$;
