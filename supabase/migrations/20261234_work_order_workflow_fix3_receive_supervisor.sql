-- ============================================================================
--  Work-order journey, phase 1 fix 3 (2026-12-07): the supervisor picked when receiving.
--
--  Follows 20261234_work_order_workflow_fix1.sql. Only public.wo_transition changes, and only the
--  step to «تجهيز المواد» (preparing), where the order's supervisor_id is now set as follows:
--    1. payload.supervisor_id (the supervisor picked in «استلام وتجهيز المواد»), when given: it must
--       be an active Supervisor or BranchManager account of the order's branch, else the step is refused;
--    2. otherwise the receiving account, if it is a Supervisor or BranchManager;
--    3. otherwise (owner, admin, receptionist) the order keeps the value it has, or none.
--  This includes opened → preparing done directly by the owner or the admin, which before this
--  wrote the receiving account (the owner) as the supervisor. handed_over_at on that direct step
--  is still stamped. Everything else in the function is the same as fix1. Safe to run more than once.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.wo_transition(p_report_id UUID, p_to TEXT, p_note TEXT DEFAULT NULL, p_payload JSONB DEFAULT '{}'::jsonb)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    r public.inspection_reports%ROWTYPE;
    me public.employees%ROWTYPE;
    target public.employees%ROWTYPE;
    v_from TEXT;
    need TEXT;
    v_now TIMESTAMPTZ := now();
    v_payload JSONB := COALESCE(p_payload, '{}'::jsonb);
    v_uuid_re CONSTANT TEXT := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
    v_text TEXT;
    v_est INTEGER;
    rec RECORD;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'يجب تسجيل الدخول.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO me FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_to IS NULL OR p_to NOT IN ('opened', 'awaiting_supervisor', 'preparing', 'in_progress', 'awaiting_accounting', 'closed', 'cancelled') THEN
        RAISE EXCEPTION 'مرحلة غير معروفة: %.', COALESCE(p_to, '—') USING ERRCODE = 'check_violation';
    END IF;
    IF jsonb_typeof(v_payload) <> 'object' THEN v_payload := '{}'::jsonb; END IF;

    SELECT * INTO r FROM public.inspection_reports WHERE id = p_report_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'أمر العمل غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;

    -- Staff work their own branch; Owner/Admin and accounts without a branch work every branch.
    IF me.role::text NOT IN ('Owner', 'Admin') AND me.branch_id IS NOT NULL AND r.branch_id IS NOT NULL
       AND me.branch_id <> r.branch_id THEN
        RAISE EXCEPTION 'هذا الأمر يتبع فرعاً آخر.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_from := COALESCE(r.workflow_stage,
                       public.wo_stage_of_status(r.status::text, public.wo_accounted(r.selected_services::jsonb), r.order_type::text));

    -- Closing twice is harmless: the audit may call this after the order is already closed.
    IF v_from = 'closed' AND p_to = 'closed' THEN RETURN 'closed'; END IF;

    need := CASE
        WHEN v_from = 'opened' AND p_to = 'awaiting_supervisor' THEN 'orders.handover'
        WHEN v_from IN ('opened', 'awaiting_supervisor') AND p_to = 'preparing' THEN 'orders.receive'
        WHEN v_from = 'preparing' AND p_to = 'in_progress' THEN 'orders.start'
        WHEN v_from = 'in_progress' AND p_to = 'awaiting_accounting' THEN 'orders.finish'
        WHEN v_from = 'awaiting_accounting' AND p_to = 'closed' THEN 'audit.close'
        WHEN v_from IN ('opened', 'awaiting_supervisor', 'preparing', 'in_progress') AND p_to = 'cancelled' THEN 'orders.cancel'
    END;
    IF need IS NULL THEN
        RAISE EXCEPTION 'لا يمكن نقل الأمر من «%» إلى «%». حدّث الصفحة: ربما تغيّرت مرحلته من جهاز آخر.',
            public.wo_stage_label(v_from), public.wo_stage_label(p_to) USING ERRCODE = 'check_violation';
    END IF;
    IF NOT public.has_permission(need) THEN
        RAISE EXCEPTION 'نقل الأمر إلى «%» يحتاج صلاحية من المالك أو المدير (الإعدادات ← الصلاحيات ← الاستقبال وأوامر العمل).',
            public.wo_stage_label(p_to) USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- No shortcut past the supervisor: an order still «مفتوح» is received directly only by a
    -- supervisor (or a branch manager, the owner, the admin), i.e. whoever would receive it anyway.
    -- Anyone else with orders.receive (the receptionist, for now) hands it over first.
    IF v_from = 'opened' AND p_to = 'preparing'
       AND me.role::text NOT IN ('Supervisor', 'BranchManager', 'Owner', 'Admin') THEN
        RAISE EXCEPTION 'سلّم الأمر للمشرف أولاً: الاستلام المباشر من «مفتوح» للمشرف بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- What each step writes.
    IF p_to = 'awaiting_supervisor' THEN
        v_text := NULLIF(btrim(COALESCE(v_payload ->> 'supervisor_id', '')), '');
        IF v_text IS NULL THEN
            -- «تسليم بدون مشرف»: allowed only while the order's branch has no active supervisor account.
            IF EXISTS (SELECT 1 FROM public.employees e
                       WHERE e.role::text = 'Supervisor' AND e.archived_at IS NULL
                         AND r.branch_id IS NOT NULL AND e.branch_id = r.branch_id) THEN
                RAISE EXCEPTION 'اختر المشرف اللي يستلم الأمر.' USING ERRCODE = 'check_violation';
            END IF;
            r.supervisor_id := NULL;
        ELSE
            IF v_text !~ v_uuid_re THEN
                RAISE EXCEPTION 'اختر المشرف اللي يستلم الأمر.' USING ERRCODE = 'check_violation';
            END IF;
            SELECT * INTO target FROM public.employees e WHERE e.id = v_text::uuid AND e.archived_at IS NULL;
            IF NOT FOUND
               OR NOT (target.role::text IN ('Supervisor', 'BranchManager', 'Owner', 'Admin') OR 'orders.receive' = ANY (target.permissions))
               OR (target.branch_id IS NOT NULL AND r.branch_id IS NOT NULL AND target.branch_id <> r.branch_id) THEN
                RAISE EXCEPTION 'المشرف المختار غير موجود أو لا يتبع فرع الأمر.' USING ERRCODE = 'check_violation';
            END IF;
            r.supervisor_id := target.id;
        END IF;
        r.handed_over_at := v_now;

    ELSIF p_to = 'preparing' THEN
        IF v_from = 'opened' THEN
            -- Opened and received in one step: no hand-over step.
            r.handed_over_at := v_now;
        END IF;
        -- fix3: who supervises the order, in this order:
        --   1. payload.supervisor_id, the supervisor picked in «استلام وتجهيز المواد»: an active
        --      Supervisor or BranchManager account of the order's branch (anything else is refused);
        --   2. else the receiving account, if it is a Supervisor or BranchManager;
        --   3. else (owner, admin, receptionist) the value already on the order, or none.
        -- Also for opened → preparing done directly by the owner or the admin.
        v_text := NULLIF(btrim(COALESCE(v_payload ->> 'supervisor_id', '')), '');
        IF v_text IS NOT NULL THEN
            IF v_text !~ v_uuid_re THEN
                RAISE EXCEPTION 'المشرف المختار غير موجود أو لا يتبع فرع الأمر.' USING ERRCODE = 'check_violation';
            END IF;
            SELECT * INTO target FROM public.employees e WHERE e.id = v_text::uuid AND e.archived_at IS NULL;
            IF NOT FOUND
               OR target.role::text NOT IN ('Supervisor', 'BranchManager')
               OR (target.branch_id IS NOT NULL AND r.branch_id IS NOT NULL AND target.branch_id <> r.branch_id) THEN
                RAISE EXCEPTION 'المشرف المختار غير موجود أو لا يتبع فرع الأمر.' USING ERRCODE = 'check_violation';
            END IF;
            r.supervisor_id := target.id;
        ELSIF me.role::text IN ('Supervisor', 'BranchManager') THEN
            r.supervisor_id := me.id;
        END IF;
        r.received_at := v_now;
        IF v_payload ? 'technician_id' THEN
            v_text := NULLIF(btrim(v_payload ->> 'technician_id'), '');
            IF v_text IS NULL THEN
                r.technician_id := NULL;
            ELSIF v_text !~ v_uuid_re OR NOT EXISTS (
                SELECT 1 FROM public.employees e WHERE e.id = v_text::uuid AND e.archived_at IS NULL
                  AND (e.branch_id IS NULL OR r.branch_id IS NULL OR e.branch_id = r.branch_id)) THEN
                RAISE EXCEPTION 'الفني المختار غير موجود أو لا يتبع فرع الأمر.' USING ERRCODE = 'check_violation';
            ELSE
                r.technician_id := v_text::uuid;
            END IF;
        END IF;
        IF v_payload ? 'bay_number' THEN
            r.bay_number := NULLIF(btrim(v_payload ->> 'bay_number'), '');
        END IF;

    ELSIF p_to = 'in_progress' THEN
        r.start_time := v_now;
        IF COALESCE(v_payload ->> 'estimated_duration', '') ~ '^[0-9]{1,6}$' THEN
            v_est := (v_payload ->> 'estimated_duration')::integer;
            IF v_est > 0 THEN r.estimated_duration := v_est; END IF;
        END IF;
        IF v_payload ? 'bay_number' THEN
            r.bay_number := NULLIF(btrim(v_payload ->> 'bay_number'), '');
        END IF;

    ELSIF p_to = 'awaiting_accounting' THEN
        -- Same as the finish button did: time on the floor so far, late or not, and the finish time.
        r.elapsed_time := COALESCE(r.elapsed_time, 0)
            + CASE WHEN r.start_time IS NOT NULL THEN GREATEST(0, floor(extract(epoch FROM (v_now - r.start_time)) / 60))::integer ELSE 0 END;
        r.is_delayed := r.elapsed_time > COALESCE(r.estimated_duration, 0);
        r.completed_at := v_now;
        r.end_time := v_now;

    ELSIF p_to = 'closed' THEN
        IF NOT public.wo_accounted(r.selected_services::jsonb) THEN
            RAISE EXCEPTION 'الفاتورة لم تُحاسَب بعد: احفظ المحاسبة أولاً.' USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    r.workflow_stage := p_to;
    r.status := public.wo_status_of_stage(p_to);   -- assigned through the column's own type

    -- Tell the compatibility trigger that this change is a checked transition.
    PERFORM set_config('app.wo_transition', '1', true);
    UPDATE public.inspection_reports SET
        workflow_stage = r.workflow_stage,
        status = r.status,
        supervisor_id = r.supervisor_id,
        technician_id = r.technician_id,
        bay_number = r.bay_number,
        handed_over_at = r.handed_over_at,
        received_at = r.received_at,
        start_time = r.start_time,
        end_time = r.end_time,
        completed_at = r.completed_at,
        elapsed_time = r.elapsed_time,
        is_delayed = r.is_delayed,
        estimated_duration = r.estimated_duration
    WHERE id = r.id;
    PERFORM set_config('app.wo_transition', '', true);

    INSERT INTO public.work_order_events (report_id, from_stage, to_stage, actor_id, note)
    VALUES (r.id, v_from, p_to, me.id, NULLIF(btrim(COALESCE(p_note, '')), ''));

    -- Whoever holds the next step hears about it.
    IF p_to = 'awaiting_supervisor' AND r.supervisor_id IS DISTINCT FROM me.id THEN
        PERFORM public.wo_notify(r.supervisor_id, r, 'أمر عمل بانتظار استلامك',
            concat_ws(' — ', public.wo_car_text(r), 'سلّمه ' || COALESCE(NULLIF(btrim(me.name), ''), 'الاستقبال')));
    ELSIF p_to = 'awaiting_accounting' THEN
        FOR rec IN
            SELECT DISTINCT e.id FROM public.employees e
            WHERE e.archived_at IS NULL AND e.id <> me.id
              AND ((e.role::text = 'Receptionist' AND r.branch_id IS NOT NULL AND e.branch_id = r.branch_id)
                   OR e.id = r.receptionist_id)
        LOOP
            PERFORM public.wo_notify(rec.id, r, 'أمر عمل انتهى وبانتظار المحاسبة', public.wo_car_text(r));
        END LOOP;
    END IF;

    RETURN p_to;
END $$;

REVOKE ALL ON FUNCTION public.wo_transition(UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wo_transition(UUID, TEXT, TEXT, JSONB) TO authenticated;
