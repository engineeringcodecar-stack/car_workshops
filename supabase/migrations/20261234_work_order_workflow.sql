-- ============================================================================
--  Work-order journey, phase 1: stages, history and notifications (2026-12-07)
--
--  The owner fixed the stages of a work order: reception opens it and hands it to a supervisor;
--  the supervisor receives it and prepares the materials, starts, and finishes. Finishing sends
--  it straight to التدقيق والمحاسبة, as today.
--
--  report_status and user_role are NOT touched. A new column, workflow_stage, carries the detail;
--  status stays the general state that the stock trigger, the audit and the reports read:
--
--    workflow_stage        المعنى              status
--    opened                مفتوح               تم الاستلام
--    awaiting_supervisor   بانتظار المشرف      تم الاستلام
--    preparing             تجهيز المواد        تم الاستلام
--    in_progress           قيد العمل           قيد العمل
--    awaiting_accounting   بانتظار المحاسبة    تم الانتهاء
--    closed                مُحاسَبة ومغلقة     تم الانتهاء
--    cancelled             ملغى                ملغى
--
--  * public.wo_transition() is the one way the new screens move a stage (checked, locked, logged,
--    and it notifies whoever holds the next step).
--  * A compatibility trigger keeps workflow_stage in step when an older screen writes status
--    directly (about 8 places on main), so main keeps working and the data stays consistent.
--  * work_order_events: the order's history. notifications: per-account notifications, with
--    Realtime.
--  * The value «متأخر» is not used; lateness stays in is_delayed.
--  * Closed orders (finished and accounted, or a finished direct sale) keep workflow_stage = NULL:
--    inspection_reports is in the supabase_realtime publication, so the backfill only touches the
--    orders still moving, not every row. NULL reads as the stage its status gives
--    (public.wo_stage_of_status, and effectiveStage() in src/lib/workflow.ts), so it shows as
--    «مُحاسَبة ومغلقة».
--
--  Adds only: nothing existing is changed or dropped. Idempotent and safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Columns on inspection_reports
-- ----------------------------------------------------------------------------
ALTER TABLE public.inspection_reports ADD COLUMN IF NOT EXISTS workflow_stage TEXT;
ALTER TABLE public.inspection_reports ADD COLUMN IF NOT EXISTS opened_by UUID REFERENCES public.employees(id) ON DELETE SET NULL;
ALTER TABLE public.inspection_reports ADD COLUMN IF NOT EXISTS handed_over_at TIMESTAMPTZ;
ALTER TABLE public.inspection_reports ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspection_reports_workflow_stage_chk') THEN
        ALTER TABLE public.inspection_reports ADD CONSTRAINT inspection_reports_workflow_stage_chk
            CHECK (workflow_stage IS NULL OR workflow_stage IN
                ('opened', 'awaiting_supervisor', 'preparing', 'in_progress', 'awaiting_accounting', 'closed', 'cancelled'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS inspection_reports_branch_stage_idx ON public.inspection_reports (branch_id, workflow_stage);

-- ----------------------------------------------------------------------------
-- 2. Helpers
-- ----------------------------------------------------------------------------
-- Arabic name of a stage, for messages, notifications and the history.
CREATE OR REPLACE FUNCTION public.wo_stage_label(p_stage TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE p_stage
        WHEN 'opened' THEN 'مفتوح'
        WHEN 'awaiting_supervisor' THEN 'بانتظار المشرف'
        WHEN 'preparing' THEN 'تجهيز المواد'
        WHEN 'in_progress' THEN 'قيد العمل'
        WHEN 'awaiting_accounting' THEN 'بانتظار المحاسبة'
        WHEN 'closed' THEN 'مُحاسَبة ومغلقة'
        WHEN 'cancelled' THEN 'ملغى'
        ELSE COALESCE(p_stage, '—') END
$$;

-- The general status a stage stands for.
CREATE OR REPLACE FUNCTION public.wo_status_of_stage(p_stage TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN p_stage IN ('opened', 'awaiting_supervisor', 'preparing') THEN 'تم الاستلام'
        WHEN p_stage = 'in_progress' THEN 'قيد العمل'
        WHEN p_stage IN ('awaiting_accounting', 'closed') THEN 'تم الانتهاء'
        WHEN p_stage = 'cancelled' THEN 'ملغى'
    END
$$;

-- Is the invoice accounted (selected_services[0].pricing.accounted = true)?
CREATE OR REPLACE FUNCTION public.wo_accounted(p_services JSONB)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE((CASE WHEN jsonb_typeof(p_services) = 'array' THEN p_services -> 0 ELSE p_services END)
                    -> 'pricing' ->> 'accounted', '') = 'true'
$$;

-- The stage an older screen means when it writes status directly (and for the backfill).
-- A direct sale has no accounting step (the audit leaves sales out), so a finished sale is closed.
CREATE OR REPLACE FUNCTION public.wo_stage_of_status(p_status TEXT, p_accounted BOOLEAN, p_order_type TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE p_status
        WHEN 'تم الاستلام' THEN 'awaiting_supervisor'
        WHEN 'قيد العمل' THEN 'in_progress'
        WHEN 'متأخر' THEN 'in_progress'
        WHEN 'تم الانتهاء' THEN CASE WHEN COALESCE(p_accounted, FALSE) OR p_order_type = 'sale' THEN 'closed' ELSE 'awaiting_accounting' END
        WHEN 'ملغى' THEN 'cancelled'
        WHEN 'ملغي' THEN 'cancelled'
        WHEN 'cancelled' THEN 'cancelled'
    END
$$;

-- The signed-in account's employees.id (NULL for server jobs).
CREATE OR REPLACE FUNCTION public.wo_my_employee_id()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT e.id FROM public.employees e WHERE e.auth_id = auth.uid() AND auth.uid() IS NOT NULL ORDER BY e.archived_at NULLS FIRST LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.wo_my_employee_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wo_my_employee_id() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. work_order_events: the order's history (read by staff, written by the database only)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.work_order_events (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id  UUID NOT NULL REFERENCES public.inspection_reports(id) ON DELETE CASCADE,
    from_stage TEXT,
    to_stage   TEXT NOT NULL,
    actor_id   UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    note       TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_order_events_report_idx ON public.work_order_events (report_id, created_at);

ALTER TABLE public.work_order_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS work_order_events_staff_read ON public.work_order_events;
CREATE POLICY work_order_events_staff_read ON public.work_order_events
    FOR SELECT TO authenticated USING ((SELECT public.is_staff()));
REVOKE ALL ON public.work_order_events FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.work_order_events FROM authenticated;
GRANT SELECT ON public.work_order_events TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. notifications: one row per account; each account reads its own and marks it read
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
    branch_id   UUID REFERENCES public.branches(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    body        TEXT,
    link        TEXT,
    report_id   UUID REFERENCES public.inspection_reports(id) ON DELETE CASCADE,
    read_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_employee_idx ON public.notifications (employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_employee_unread_idx ON public.notifications (employee_id) WHERE read_at IS NULL;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notifications_read_own ON public.notifications;
CREATE POLICY notifications_read_own ON public.notifications
    FOR SELECT TO authenticated USING (employee_id = (SELECT public.wo_my_employee_id()));
DROP POLICY IF EXISTS notifications_mark_own ON public.notifications;
CREATE POLICY notifications_mark_own ON public.notifications
    FOR UPDATE TO authenticated
    USING (employee_id = (SELECT public.wo_my_employee_id()))
    WITH CHECK (employee_id = (SELECT public.wo_my_employee_id()));
REVOKE ALL ON public.notifications FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.notifications FROM authenticated;
GRANT SELECT ON public.notifications TO authenticated;
GRANT UPDATE (read_at) ON public.notifications TO authenticated;   -- only read_at can change

-- Realtime: the bell listens to its own rows.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifications') THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    END IF;
END $$;

-- Write one notification (not callable by the app).
CREATE OR REPLACE FUNCTION public.wo_notify(p_employee UUID, p_report public.inspection_reports, p_title TEXT, p_body TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF p_employee IS NULL THEN RETURN; END IF;
    INSERT INTO public.notifications (employee_id, branch_id, title, body, link, report_id)
    VALUES (p_employee, p_report.branch_id, p_title, p_body, '/work-orders/' || p_report.id::text, p_report.id);
END $$;
REVOKE ALL ON FUNCTION public.wo_notify(UUID, public.inspection_reports, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- Short text naming the car of an order, for notification bodies.
CREATE OR REPLACE FUNCTION public.wo_car_text(p_report public.inspection_reports)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT concat_ws(' — ', '#' || p_report.report_number::text,
                     NULLIF(btrim(concat_ws(' ', v.make, v.model)), ''), NULLIF(btrim(v.plate_number), ''))
    FROM (SELECT 1) one
    LEFT JOIN public.vehicles v ON v.id = p_report.vehicle_id
$$;
REVOKE ALL ON FUNCTION public.wo_car_text(public.inspection_reports) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. wo_transition: move an order to the next stage
-- ----------------------------------------------------------------------------
--  opened              → awaiting_supervisor  orders.handover  payload.supervisor_id, required while the branch has an
--                                                              active supervisor account; notifies the supervisor
--  opened              → preparing            orders.receive   a supervisor who opens the order receives it himself
--  awaiting_supervisor → preparing            orders.receive   payload.technician_id, payload.bay_number; stamps received_at
--  preparing           → in_progress          orders.start     stamps start_time; payload.estimated_duration, payload.bay_number
--  in_progress         → awaiting_accounting  orders.finish    stamps end_time, completed_at, elapsed_time, is_delayed;
--                                                              notifies the branch reception
--  awaiting_accounting → closed               audit.close      only once the invoice is accounted (the audit saves it first)
--  any stage before awaiting_accounting → cancelled  orders.cancel
--  Owner/Admin hold every permission (public.has_permission). Returns the new stage.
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
            -- Opened and received by the same supervisor: no hand-over step.
            r.supervisor_id := me.id;
            r.handed_over_at := v_now;
        ELSIF me.role::text = 'Supervisor' THEN
            -- Whoever receives the order supervises it.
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

-- ----------------------------------------------------------------------------
-- 6. Compatibility: screens that write status directly keep workflow_stage in step
-- ----------------------------------------------------------------------------
--  Outside wo_transition:
--   * INSERT: opened_by is the signed-in account; the stage is 'opened' when the screen asks for it
--     on a received order, otherwise it follows status (تم الاستلام → awaiting_supervisor, …).
--   * UPDATE of status: the stage follows it (تم الانتهاء → closed when the invoice is accounted).
--   * The audit closing or reopening an invoice (pricing.accounted) on a finished order:
--     awaiting_accounting ↔ closed.
--   * Anything else: workflow_stage, opened_by, handed_over_at and received_at cannot be written
--     directly; they keep their value (a closed order left NULL by the backfill stays NULL).
CREATE OR REPLACE FUNCTION public.wo_stage_sync()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    acc_new BOOLEAN;
    derived TEXT;
    me UUID;
BEGIN
    IF COALESCE(current_setting('app.wo_transition', true), '') = '1' THEN RETURN NEW; END IF;
    acc_new := public.wo_accounted(NEW.selected_services::jsonb);
    derived := public.wo_stage_of_status(NEW.status::text, acc_new, NEW.order_type::text);

    IF TG_OP = 'INSERT' THEN
        me := public.wo_my_employee_id();
        IF me IS NOT NULL THEN NEW.opened_by := me; END IF;
        IF NOT (NEW.workflow_stage IS NOT DISTINCT FROM 'opened' AND NEW.status::text = 'تم الاستلام') THEN
            NEW.workflow_stage := derived;
        END IF;
        NEW.handed_over_at := NULL;
        NEW.received_at := NULL;
        RETURN NEW;
    END IF;

    NEW.opened_by := OLD.opened_by;
    NEW.handed_over_at := OLD.handed_over_at;
    NEW.received_at := OLD.received_at;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        NEW.workflow_stage := derived;
    ELSIF NEW.status::text = 'تم الانتهاء'
          AND acc_new IS DISTINCT FROM public.wo_accounted(OLD.selected_services::jsonb)
          AND COALESCE(OLD.workflow_stage, 'awaiting_accounting') IN ('awaiting_accounting', 'closed') THEN
        NEW.workflow_stage := CASE WHEN acc_new OR NEW.order_type::text = 'sale' THEN 'closed' ELSE 'awaiting_accounting' END;
    ELSE
        NEW.workflow_stage := OLD.workflow_stage;
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wo_stage_sync() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS wo_stage_sync ON public.inspection_reports;
CREATE TRIGGER wo_stage_sync BEFORE INSERT OR UPDATE ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.wo_stage_sync();

-- History of stage changes that did not go through wo_transition (that one logs its own).
CREATE OR REPLACE FUNCTION public.wo_stage_log()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF COALESCE(current_setting('app.wo_transition', true), '') = '1' OR NEW.workflow_stage IS NULL THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' AND NEW.workflow_stage IS NOT DISTINCT FROM OLD.workflow_stage THEN RETURN NULL; END IF;
    INSERT INTO public.work_order_events (report_id, from_stage, to_stage, actor_id, note)
    VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.workflow_stage END, NEW.workflow_stage, public.wo_my_employee_id(),
            CASE WHEN TG_OP = 'INSERT' THEN NULL
                 WHEN NEW.status IS DISTINCT FROM OLD.status THEN 'تلقائي: تغيّرت حالة الأمر إلى «' || NEW.status::text || '»'
                 ELSE 'تلقائي: تغيّرت المحاسبة' END);
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.wo_stage_log() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS wo_stage_log ON public.inspection_reports;
CREATE TRIGGER wo_stage_log AFTER INSERT OR UPDATE ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.wo_stage_log();

-- ----------------------------------------------------------------------------
-- 7. Backfill the orders still moving (no history rows, no other trigger effect)
-- ----------------------------------------------------------------------------
--  Closed orders are left NULL on purpose: each updated row is one Realtime event to every open
--  browser, and the closed ones are most of the table.
DO $$
BEGIN
    PERFORM set_config('app.wo_transition', '1', true);
    UPDATE public.inspection_reports
       SET workflow_stage = public.wo_stage_of_status(status::text, public.wo_accounted(selected_services::jsonb), order_type::text)
     WHERE workflow_stage IS NULL
       AND NOT (status::text = 'تم الانتهاء'
                AND (public.wo_accounted(selected_services::jsonb) OR order_type::text = 'sale'));
    PERFORM set_config('app.wo_transition', '', true);
END $$;

-- ----------------------------------------------------------------------------
-- 8. Permissions: the new action keys go to the matching jobs (only where missing)
-- ----------------------------------------------------------------------------
-- Receptionists start and finish orders themselves today, so for now they also receive, start and
-- finish. The owner removes these in الإعدادات ← الصلاحيات once the supervisors have accounts.
UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(COALESCE(permissions, '{}') || ARRAY['orders.create', 'orders.handover', 'orders.receive', 'orders.start', 'orders.finish']) k ORDER BY k)
WHERE role::text = 'Receptionist' AND NOT (COALESCE(permissions, '{}') @> ARRAY['orders.create', 'orders.handover', 'orders.receive', 'orders.start', 'orders.finish']);
UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(COALESCE(permissions, '{}') || ARRAY['orders.create', 'orders.receive', 'orders.start', 'orders.finish']) k ORDER BY k)
WHERE role::text = 'Supervisor' AND NOT (COALESCE(permissions, '{}') @> ARRAY['orders.create', 'orders.receive', 'orders.start', 'orders.finish']);
-- A branch manager could start and finish orders before; he keeps that, and can hand over too.
UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(COALESCE(permissions, '{}') || ARRAY['orders.create', 'orders.handover', 'orders.receive', 'orders.start', 'orders.finish']) k ORDER BY k)
WHERE role::text = 'BranchManager' AND NOT (COALESCE(permissions, '{}') @> ARRAY['orders.create', 'orders.handover', 'orders.receive', 'orders.start', 'orders.finish']);
