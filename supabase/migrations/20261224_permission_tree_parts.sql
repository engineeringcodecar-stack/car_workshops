-- ============================================================================
--  Permission tree, phase 2: طلبات قطع الغيار — 2026-12-06, Abbas
--
--    parts.cancel   cancel a parts request (ملغى) or bring it back
--    parts.archive  archive a request (hides it; was Owner/Admin/Supervisor by job)
--  Owner/Admin hold all. Backfill: cancel for every account that could before (receptionists,
--  supervisors, branch managers); archive for supervisors and branch managers.
--  parts_request_guard is otherwise unchanged. Idempotent and safe to re-run.
-- ============================================================================

UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(permissions || ARRAY['parts.cancel']
        || CASE WHEN role::TEXT IN ('Supervisor', 'BranchManager') THEN ARRAY['parts.archive'] ELSE ARRAY[]::TEXT[] END) k ORDER BY k)
WHERE role::TEXT IN ('Receptionist', 'Supervisor', 'BranchManager')
  AND NOT (permissions && ARRAY['parts.cancel', 'parts.archive']);

CREATE OR REPLACE FUNCTION public.parts_request_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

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

        IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
            PERFORM public.require_permission('parts.archive', 'أرشفة طلب القطعة', 'طلبات قطع الغيار');
        END IF;
        IF NEW.status IS DISTINCT FROM OLD.status AND (NEW.status = 'ملغى' OR OLD.status = 'ملغى') THEN
            PERFORM public.require_permission('parts.cancel', 'إلغاء طلب القطعة أو إرجاعه', 'طلبات قطع الغيار');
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

END $function$;
