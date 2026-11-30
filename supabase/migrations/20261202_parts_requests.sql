-- Spare-parts requests (طلبات قطع الغيار), 2026-12-02. Depends on 20261201. Safe to run more than once.
--
-- A customer asks for a part the parts branch does not have: reception records the need here,
-- the team follows it up (searching a supplier, calling the customer back) and the summary
-- report adds up how many of each part are wanted. A request may point to a stock item; its
-- availability is then read live from the stock, nothing is copied.
--
-- Who sees what: the staff of the request's branch, plus Owner/Admin, the branch manager and
-- the shift supervisor (the same rule as the other branch records). The account that adds a
-- request and the account that records the call are stamped by the database, not the browser.
-- Requests are never deleted, only cancelled or archived (deleted_at), and every addition and
-- change goes to الرقابة الإدارية.

CREATE TABLE IF NOT EXISTS public.parts_requests (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_number   BIGSERIAL UNIQUE,
    branch_id        UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
    part_name        TEXT NOT NULL CHECK (btrim(part_name) <> ''),
    part_number      TEXT,
    inventory_id     UUID REFERENCES public.inventory(id) ON DELETE SET NULL,
    quantity         NUMERIC NOT NULL DEFAULT 1 CHECK (quantity > 0 AND quantity <= 10000),
    customer_name    TEXT,
    customer_phone   TEXT,
    car              TEXT,
    priority         TEXT NOT NULL DEFAULT 'متوسط' CHECK (priority IN ('عاجل', 'متوسط', 'مؤجل')),
    status           TEXT NOT NULL DEFAULT 'بانتظار التوفر'
                     CHECK (status IN ('بانتظار التوفر', 'نبحث عن مورد', 'تم التواصل', 'تم التسليم', 'ملغى')),
    note             TEXT,
    contact_note     TEXT,
    contacted_at     TIMESTAMPTZ,
    contacted_by     UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    source_report_id UUID REFERENCES public.inspection_reports(id) ON DELETE SET NULL,
    created_by       UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS parts_requests_branch_idx ON public.parts_requests (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS parts_requests_inventory_idx ON public.parts_requests (inventory_id);

-- Stamps and guards. The stock item must belong to the request's branch; the branch never
-- changes; only a manager (Owner/Admin/branch manager/supervisor) may archive a request.
CREATE OR REPLACE FUNCTION public.parts_request_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me UUID := (SELECT e.id FROM public.employees e WHERE e.auth_id = auth.uid() LIMIT 1);
BEGIN
    NEW.part_name := btrim(NEW.part_name);
    IF TG_OP = 'UPDATE' AND NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN RAISE EXCEPTION 'لا يمكن نقل الطلب إلى فرع آخر.'; END IF;
    IF NEW.inventory_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.inventory i WHERE i.id = NEW.inventory_id AND i.branch_id IS NOT DISTINCT FROM NEW.branch_id) THEN
        RAISE EXCEPTION 'القطعة المختارة لا تتبع مخزن هذا الفرع.';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF auth.uid() IS NOT NULL THEN NEW.created_by := me; END IF;
        NEW.created_at := now(); NEW.deleted_at := NULL;
        NEW.contacted_at := NULL; NEW.contacted_by := NULL;
        IF NEW.status = 'تم التواصل' THEN NEW.contacted_at := now(); NEW.contacted_by := me; END IF;
    ELSE
        NEW.request_number := OLD.request_number; NEW.created_by := OLD.created_by; NEW.created_at := OLD.created_at;
        IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at AND auth.uid() IS NOT NULL
           AND NOT public.staff_manages_branch(OLD.branch_id, TRUE) THEN
            RAISE EXCEPTION 'أرشفة الطلب للمدير أو المشرف فقط.';
        END IF;
        -- The call is recorded by whoever records it, at that moment.
        IF NEW.contacted_at IS DISTINCT FROM OLD.contacted_at OR NEW.contact_note IS DISTINCT FROM OLD.contact_note
           OR (NEW.status = 'تم التواصل' AND OLD.status IS DISTINCT FROM 'تم التواصل') THEN
            NEW.contacted_at := now(); NEW.contacted_by := me;
        ELSE
            NEW.contacted_by := OLD.contacted_by;
        END IF;
        NEW.updated_at := now();
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS parts_request_guard ON public.parts_requests;
CREATE TRIGGER parts_request_guard BEFORE INSERT OR UPDATE ON public.parts_requests
    FOR EACH ROW EXECUTE FUNCTION public.parts_request_guard();

ALTER TABLE public.parts_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.parts_requests FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.parts_requests TO authenticated;
REVOKE DELETE ON public.parts_requests FROM authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.parts_requests_request_number_seq TO authenticated;

CREATE OR REPLACE FUNCTION public.parts_request_visible(p_branch UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.staff_manages_branch(p_branch, TRUE)
        OR EXISTS (SELECT 1 FROM public.employees e WHERE e.auth_id = auth.uid()
                   AND e.archived_at IS NULL AND e.branch_id = p_branch)
$$;
REVOKE ALL ON FUNCTION public.parts_request_visible(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.parts_request_visible(UUID) TO authenticated;

DROP POLICY IF EXISTS parts_requests_read ON public.parts_requests;
CREATE POLICY parts_requests_read ON public.parts_requests FOR SELECT TO authenticated
    USING (public.parts_request_visible(branch_id));
DROP POLICY IF EXISTS parts_requests_add ON public.parts_requests;
CREATE POLICY parts_requests_add ON public.parts_requests FOR INSERT TO authenticated
    WITH CHECK (public.parts_request_visible(branch_id));
DROP POLICY IF EXISTS parts_requests_edit ON public.parts_requests;
CREATE POLICY parts_requests_edit ON public.parts_requests FOR UPDATE TO authenticated
    USING (public.parts_request_visible(branch_id)) WITH CHECK (public.parts_request_visible(branch_id));

-- Oversight: a readable line for these requests, and every addition / change logged.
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
    ELSIF p_table = 'parts_requests' THEN
        s := concat_ws(' — ', 'طلب قطعة PR-' || lpad(COALESCE(r ->> 'request_number', '?'), 4, '0'),
            r ->> 'part_name', '×' || COALESCE(r ->> 'quantity', '1'), NULLIF(r ->> 'customer_name', ''), r ->> 'status');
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

DROP TRIGGER IF EXISTS audit_delete ON public.parts_requests;
CREATE TRIGGER audit_delete AFTER DELETE ON public.parts_requests FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
DROP TRIGGER IF EXISTS audit_update ON public.parts_requests;
CREATE TRIGGER audit_update AFTER UPDATE ON public.parts_requests FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('*');
DROP TRIGGER IF EXISTS audit_insert ON public.parts_requests;
CREATE TRIGGER audit_insert AFTER INSERT ON public.parts_requests FOR EACH ROW
    EXECUTE FUNCTION public.audit_row_change('part_name,part_number,quantity,priority,status,customer_name,customer_phone,car,note');
