-- ============================================================================
--  Work-order journey, phase 1 addition (2026-12-07): «خدمة إضافية» in the order's history.
--
--  Follows 20261234_work_order_workflow.sql. «إضافة خدمة» on the work-order page saves the service
--  into selected_services (marked addedDuringWork) and then calls this function, which writes one
--  row to work_order_events (from_stage = to_stage = the order's current stage, the note names the
--  service). Clients cannot insert events themselves, so the function checks that the service it is
--  told about is really on the order and marked as added, and that the caller works that branch.
--  Nothing else changes. Safe to run more than once.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.wo_log_added_service(p_report_id UUID, p_ref TEXT, p_label TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    r public.inspection_reports%ROWTYPE;
    me public.employees%ROWTYPE;
    v_services JSONB;
    v_stage TEXT;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'يجب تسجيل الدخول.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO me FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO r FROM public.inspection_reports WHERE id = p_report_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'أمر العمل غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    IF me.role::text NOT IN ('Owner', 'Admin') AND me.branch_id IS NOT NULL AND r.branch_id IS NOT NULL
       AND me.branch_id <> r.branch_id THEN
        RAISE EXCEPTION 'هذا الأمر يتبع فرعاً آخر.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- The service must be on the order, marked as added: a reception service key in
    -- selected_services[0].services, or a custom line (selected_services[1..]) by its name.
    v_services := CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb ELSE '[]'::jsonb END;
    IF NOT (
        COALESCE(v_services -> 0 -> 'services' -> btrim(COALESCE(p_ref, '')) ->> 'addedDuringWork', '') = 'true'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_services) e
                   WHERE jsonb_typeof(e) = 'object' AND e ->> 'name' = btrim(COALESCE(p_ref, '')) AND e ->> 'addedDuringWork' = 'true')
    ) THEN
        RAISE EXCEPTION 'الخدمة غير موجودة على الأمر.' USING ERRCODE = 'check_violation';
    END IF;

    v_stage := COALESCE(r.workflow_stage,
                        public.wo_stage_of_status(r.status::text, public.wo_accounted(r.selected_services::jsonb), r.order_type::text));
    INSERT INTO public.work_order_events (report_id, from_stage, to_stage, actor_id, note)
    VALUES (r.id, v_stage, v_stage, me.id,
            'خدمة إضافية: ' || left(COALESCE(NULLIF(btrim(p_label), ''), btrim(p_ref)), 120));
END $$;

REVOKE ALL ON FUNCTION public.wo_log_added_service(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wo_log_added_service(UUID, TEXT, TEXT) TO authenticated;
