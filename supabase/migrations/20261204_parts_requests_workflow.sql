-- Spare-parts requests: the follow-up steps Abbas described, 2026-12-04. Run after 20261202
-- (and 20261203). Safe to run more than once.
--
--   تحتاج طلب ← انطلبت من المورد ← وصلت ← تم التبليغ ← مكتمل      (or مؤجل / ملغى at any step)
--   Priority: عاجل / متوسط / عادي. Postponing is a status now, not a priority.
--
-- Each step is stamped by the database (when and by which account), a request is tied to the
-- work order it came from (once, and only to an order of the same branch), and the order shows
-- the request's status to reception.

-- 1. Old values → new ones, then the new rules.
DO $$
DECLARE c RECORD;
BEGIN
    FOR c IN SELECT conname FROM pg_constraint
             WHERE conrelid = 'public.parts_requests'::regclass AND contype = 'c'
               AND (pg_get_constraintdef(oid) ILIKE '%priority%' OR pg_get_constraintdef(oid) ILIKE '%status%')
    LOOP
        EXECUTE format('ALTER TABLE public.parts_requests DROP CONSTRAINT %I', c.conname);
    END LOOP;
END $$;

ALTER TABLE public.parts_requests DISABLE TRIGGER USER;
UPDATE public.parts_requests SET status = 'مؤجل'
 WHERE priority = 'مؤجل' AND status IN ('بانتظار التوفر', 'نبحث عن مورد');
UPDATE public.parts_requests SET priority = 'عادي' WHERE priority = 'مؤجل';
UPDATE public.parts_requests SET status = CASE status
    WHEN 'بانتظار التوفر' THEN 'تحتاج طلب'
    WHEN 'نبحث عن مورد'  THEN 'تحتاج طلب'
    WHEN 'تم التواصل'     THEN 'تم التبليغ'
    WHEN 'تم التسليم'     THEN 'مكتمل'
    ELSE status END
 WHERE status IN ('بانتظار التوفر', 'نبحث عن مورد', 'تم التواصل', 'تم التسليم');
ALTER TABLE public.parts_requests ENABLE TRIGGER USER;

ALTER TABLE public.parts_requests
    ALTER COLUMN status SET DEFAULT 'تحتاج طلب',
    ALTER COLUMN priority SET DEFAULT 'متوسط',
    ADD COLUMN IF NOT EXISTS ordered_at   TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS arrived_at   TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS status_by    UUID REFERENCES public.employees(id) ON DELETE SET NULL;
ALTER TABLE public.parts_requests ADD CONSTRAINT parts_requests_priority_check
    CHECK (priority IN ('عاجل', 'متوسط', 'عادي'));
ALTER TABLE public.parts_requests ADD CONSTRAINT parts_requests_status_check
    CHECK (status IN ('تحتاج طلب', 'انطلبت من المورد', 'وصلت', 'تم التبليغ', 'مكتمل', 'مؤجل', 'ملغى'));
CREATE INDEX IF NOT EXISTS parts_requests_report_idx ON public.parts_requests (source_report_id);

-- 2. Stamps and guards.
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
    -- A request is tied to one work order of its own branch, and stays tied to it.
    IF TG_OP = 'UPDATE' AND OLD.source_report_id IS NOT NULL THEN NEW.source_report_id := OLD.source_report_id; END IF;
    IF NEW.source_report_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.source_report_id IS NULL) AND NOT EXISTS (
        SELECT 1 FROM public.inspection_reports r WHERE r.id = NEW.source_report_id AND r.branch_id IS NOT DISTINCT FROM NEW.branch_id) THEN
        RAISE EXCEPTION 'أمر العمل المرتبط لا يتبع هذا الفرع.';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF auth.uid() IS NOT NULL THEN NEW.created_by := me; END IF;
        NEW.created_at := now(); NEW.deleted_at := NULL;
        NEW.contacted_at := NULL; NEW.contacted_by := NULL;
        NEW.ordered_at := NULL; NEW.arrived_at := NULL; NEW.completed_at := NULL; NEW.status_by := NULL;
    ELSE
        NEW.request_number := OLD.request_number; NEW.created_by := OLD.created_by; NEW.created_at := OLD.created_at;
        NEW.ordered_at := OLD.ordered_at; NEW.arrived_at := OLD.arrived_at; NEW.completed_at := OLD.completed_at;
        NEW.contacted_at := OLD.contacted_at; NEW.contacted_by := OLD.contacted_by; NEW.status_by := OLD.status_by;
        IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at AND auth.uid() IS NOT NULL
           AND NOT public.staff_manages_branch(OLD.branch_id, TRUE) THEN
            RAISE EXCEPTION 'أرشفة الطلب للمدير أو المشرف فقط.';
        END IF;
        NEW.updated_at := now();
    END IF;

    -- Each step: when, and by whom (the call to the customer is «تم التبليغ»).
    IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
        IF TG_OP = 'UPDATE' THEN NEW.status_by := me; END IF;
        IF NEW.status = 'انطلبت من المورد' THEN NEW.ordered_at := now();
        ELSIF NEW.status = 'وصلت' THEN NEW.arrived_at := now(); NEW.ordered_at := COALESCE(NEW.ordered_at, now());
        ELSIF NEW.status = 'تم التبليغ' THEN
            NEW.contacted_at := now(); NEW.contacted_by := me; NEW.arrived_at := COALESCE(NEW.arrived_at, now());
        ELSIF NEW.status = 'مكتمل' THEN NEW.completed_at := now();
        END IF;
    ELSIF NEW.contact_note IS DISTINCT FROM OLD.contact_note THEN
        NEW.contacted_at := now(); NEW.contacted_by := me;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS parts_request_guard ON public.parts_requests;
CREATE TRIGGER parts_request_guard BEFORE INSERT OR UPDATE ON public.parts_requests
    FOR EACH ROW EXECUTE FUNCTION public.parts_request_guard();
