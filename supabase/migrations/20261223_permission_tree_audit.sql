-- ============================================================================
--  Permission tree, phase 2: التدقيق والمحاسبة — 2026-12-06, Abbas
--
--    audit.close    close and account a work order's invoice (إغلاق ومحاسبة الفاتورة); direct
--                   sales are recorded closed at the counter and are not checked here
--    audit.exclude  take an invoice off the accounting page, or bring it back
--  The discount given while closing stays under the account's discount cap (max_discount_percent).
--  Owner/Admin hold all; no signed-in user (server jobs, repairs) passes.
--  Backfill: receptionists, supervisors and branch managers did both before, so they keep them.
--  Idempotent and safe to re-run.
-- ============================================================================

UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(permissions || ARRAY['audit.close', 'audit.exclude']) k ORDER BY k)
WHERE role::TEXT IN ('Receptionist', 'Supervisor', 'BranchManager')
  AND NOT (permissions && ARRAY['audit.close', 'audit.exclude']);

CREATE OR REPLACE FUNCTION public.audit_permission_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    op JSONB := (CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END) -> 'pricing';
    np JSONB := (CASE WHEN jsonb_typeof(NEW.selected_services) = 'array' THEN NEW.selected_services -> 0 ELSE NEW.selected_services END) -> 'pricing';
BEGIN
    IF NEW.order_type IS DISTINCT FROM 'sale'
       AND COALESCE(op ->> 'accounted', '') <> 'true' AND COALESCE(np ->> 'accounted', '') = 'true' THEN
        PERFORM public.require_permission('audit.close', 'إغلاق ومحاسبة الفاتورة', 'التدقيق والمحاسبة');
    END IF;
    IF COALESCE(op ->> 'auditExcluded', 'false') IS DISTINCT FROM COALESCE(np ->> 'auditExcluded', 'false') THEN
        PERFORM public.require_permission('audit.exclude', 'حذف الفاتورة من المحاسبة أو إرجاعها', 'التدقيق والمحاسبة');
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.audit_permission_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS audit_permission_guard ON public.inspection_reports;
CREATE TRIGGER audit_permission_guard BEFORE UPDATE OF selected_services ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.audit_permission_guard();
