-- ============================================================================
--  «دوامي»: attendance from the phone, checked against the branch's location (2026-12-07)
--
--  Additive only: new columns, two new tables, functions and triggers. Nothing existing is
--  removed or renamed. Safe to run more than once.
--
--  1. branches.geo_lat / geo_lng / geo_radius_m, with the five branches' locations.
--  2. employees.attendance_exempt (true for «Seif Ashraf»). Owner and Admin are exempt by role.
--  3. attendance_sessions: one row per shift. Opened only by shift_start() from inside the
--     branch (the location is checked once, at the start; nothing is tracked after it), closed by
--     shift_end(), by the nightly close at 03:00 Baghdad (at the last thing the employee did in the
--     system), or by the owner/admin. The wage is copied from hr_employees when the shift starts.
--  4. attendance_edits: every change by the owner/admin (edit, add, void) with its reason.
--  5. Functions: shift_start, shift_end, my_shift_status, shift_admin_edit, shift_admin_add,
--     shift_admin_void. Tables are read-only from the API; all writes go through these.
--  6. Last activity: a new row in work_order_events (by its actor) or in audit_log (by its actor)
--     moves last_activity_at of that employee's open shift. Opening a page does not.
--  7. The nightly close is scheduled with pg_cron only when the extension is already enabled;
--     otherwise the migration says so (NOTICE) and schedules nothing.
--  8. Every change of a shift rewrites that employee's hr_attendance row for that day (check_in,
--     check_out, calculated_hours), so the existing HR attendance page shows it.
--
--  «Day» is the Baghdad calendar day of the shift's start. Owner/Admin = المالك والمدير.
-- ============================================================================

-- ── 1. Branch locations ─────────────────────────────────────────────────────
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS geo_lat NUMERIC;
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS geo_lng NUMERIC;
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS geo_radius_m INTEGER NOT NULL DEFAULT 300;

UPDATE public.branches b SET geo_lat = v.lat, geo_lng = v.lng
FROM (VALUES ('فرع الكراج', 31.861362, 47.155297),
             ('الصناعية', 31.826687, 47.159813),
             ('فرع قطع الغيار', 31.826687, 47.159813),
             ('القطاع', 31.851188, 47.141937),
             ('المجر', 31.603987, 47.179953)) AS v(name, lat, lng)
WHERE btrim(b.name) = v.name;

-- ── 2. Exempt accounts ──────────────────────────────────────────────────────
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS attendance_exempt BOOLEAN NOT NULL DEFAULT false;
UPDATE public.employees SET attendance_exempt = true WHERE lower(btrim(name)) = 'seif ashraf';

-- ── 3. Shifts ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.attendance_sessions (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id       UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
    branch_id         UUID REFERENCES public.branches(id) ON DELETE SET NULL,
    started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at          TIMESTAMPTZ,
    end_reason        TEXT CHECK (end_reason IN ('manual', 'auto_last_activity', 'admin')),
    start_lat         NUMERIC,
    start_lng         NUMERIC,
    start_accuracy_m  NUMERIC,
    start_distance_m  NUMERIC,
    last_activity_at  TIMESTAMPTZ,
    wage_type         TEXT,
    wage_rate         NUMERIC,
    voided_at         TIMESTAMPTZ,
    voided_by         UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    void_reason       TEXT,
    created_by        UUID REFERENCES public.employees(id) ON DELETE SET NULL,   -- set for shifts added by the owner/admin
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);
-- One open shift per employee.
CREATE UNIQUE INDEX IF NOT EXISTS attendance_sessions_one_open
    ON public.attendance_sessions (employee_id) WHERE ended_at IS NULL AND voided_at IS NULL;
CREATE INDEX IF NOT EXISTS attendance_sessions_emp_start ON public.attendance_sessions (employee_id, started_at DESC);
CREATE INDEX IF NOT EXISTS attendance_sessions_start ON public.attendance_sessions (started_at DESC);

-- ── 4. Changes by the owner/admin ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.attendance_edits (
    id          BIGSERIAL PRIMARY KEY,
    session_id  UUID NOT NULL REFERENCES public.attendance_sessions(id) ON DELETE CASCADE,
    edited_by   UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    edited_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    action      TEXT NOT NULL CHECK (action IN ('edit', 'add', 'void')),
    old_values  JSONB,
    new_values  JSONB,
    reason      TEXT NOT NULL CHECK (btrim(reason) <> '')
);
CREATE INDEX IF NOT EXISTS attendance_edits_session ON public.attendance_edits (session_id, edited_at);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The signed-in, active employee account.
CREATE OR REPLACE FUNCTION public.att_me()
RETURNS public.employees LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT e.* FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1
$$;

-- Owner or Admin (المالك / المدير).
CREATE OR REPLACE FUNCTION public.att_is_manager()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.employees e
                   WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL AND e.role::text IN ('Owner', 'Admin'))
$$;

-- Baghdad calendar day of a moment.
CREATE OR REPLACE FUNCTION public.att_day(p_at TIMESTAMPTZ)
RETURNS DATE LANGUAGE sql IMMUTABLE AS $$ SELECT (p_at AT TIME ZONE 'Asia/Baghdad')::date $$;

-- Distance in metres between two points (haversine, earth radius 6,371 km).
CREATE OR REPLACE FUNCTION public.att_distance_m(lat1 DOUBLE PRECISION, lng1 DOUBLE PRECISION, lat2 DOUBLE PRECISION, lng2 DOUBLE PRECISION)
RETURNS DOUBLE PRECISION LANGUAGE sql IMMUTABLE AS $$
    SELECT 2 * 6371000 * asin(sqrt(
        power(sin(radians(lat2 - lat1) / 2), 2)
        + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;

-- Hours and pay of one employee's shifts that start on Baghdad days p_from..p_to (voided ones excluded;
-- an open shift counts up to now). hourly: hours × the rate copied at its start. daily: the rate once
-- per day that has a shift, whatever its length (the highest rate of that day, if it changed).
CREATE OR REPLACE FUNCTION public.att_totals(p_employee UUID, p_from DATE, p_to DATE)
RETURNS TABLE (hours NUMERIC, amount NUMERIC, days INTEGER) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH s AS (
        SELECT public.att_day(a.started_at) AS d, COALESCE(a.wage_type, 'hourly') AS wt, COALESCE(a.wage_rate, 0) AS rate,
               GREATEST(0, extract(epoch FROM (COALESCE(a.ended_at, now()) - a.started_at)) / 3600.0)::numeric AS h
        FROM public.attendance_sessions a
        WHERE a.employee_id = p_employee AND a.voided_at IS NULL
          AND public.att_day(a.started_at) BETWEEN p_from AND p_to
    ), daily AS (
        SELECT d, max(rate) AS rate FROM s WHERE wt = 'daily' GROUP BY d
    )
    SELECT round(COALESCE((SELECT sum(h) FROM s), 0), 2),
           round(COALESCE((SELECT sum(h * rate) FROM s WHERE wt = 'hourly'), 0) + COALESCE((SELECT sum(rate) FROM daily), 0), 0),
           (SELECT count(DISTINCT d)::int FROM s)
$$;

-- ── Access: read through RLS, write only through the functions ─────────────
ALTER TABLE public.attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_edits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.attendance_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.attendance_edits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.attendance_edits_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.attendance_sessions TO authenticated;
GRANT SELECT ON public.attendance_edits TO authenticated;

DROP POLICY IF EXISTS attendance_sessions_read ON public.attendance_sessions;
CREATE POLICY attendance_sessions_read ON public.attendance_sessions FOR SELECT TO authenticated
    USING (employee_id = (public.att_me()).id OR public.att_is_manager());

DROP POLICY IF EXISTS attendance_edits_read ON public.attendance_edits;
CREATE POLICY attendance_edits_read ON public.attendance_edits FOR SELECT TO authenticated
    USING (public.att_is_manager() OR EXISTS (
        SELECT 1 FROM public.attendance_sessions s WHERE s.id = attendance_edits.session_id AND s.employee_id = (public.att_me()).id));

-- ── 5. Functions ────────────────────────────────────────────────────────────
-- Start a shift. The location is checked here, once. An open shift is returned as it is.
CREATE OR REPLACE FUNCTION public.shift_start(p_lat DOUBLE PRECISION, p_lng DOUBLE PRECISION, p_accuracy DOUBLE PRECISION)
RETURNS public.attendance_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    hr public.hr_employees%ROWTYPE;
    br public.branches%ROWTYPE;
    s public.attendance_sessions%ROWTYPE;
    v_branch UUID;
    v_dist DOUBLE PRECISION;
BEGIN
    SELECT * INTO me FROM public.att_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO s FROM public.attendance_sessions
     WHERE employee_id = me.id AND ended_at IS NULL AND voided_at IS NULL LIMIT 1;
    IF FOUND THEN RETURN s; END IF;

    SELECT * INTO hr FROM public.hr_employees WHERE account_id = me.id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'حسابك غير مربوط بسجل موظف بالموارد البشرية، فما يكدر يبدأ الدوام. راجع الإدارة حتى تربطه.' USING ERRCODE = 'check_violation';
    END IF;

    v_branch := COALESCE(me.branch_id, hr.branch_id);
    IF v_branch IS NOT NULL THEN
        SELECT * INTO br FROM public.branches WHERE id = v_branch;
    END IF;
    -- A branch without a location (or no branch) does not lock anyone out: the check is skipped.
    IF br.id IS NOT NULL AND br.geo_lat IS NOT NULL AND br.geo_lng IS NOT NULL THEN
        IF p_lat IS NULL OR p_lng IS NULL THEN
            RAISE EXCEPTION 'ما وصل موقعك. اسمح للمتصفح باستخدام الموقع وحاول مرة ثانية.' USING ERRCODE = 'check_violation';
        END IF;
        IF p_accuracy IS NULL OR p_accuracy > 150 THEN
            RAISE EXCEPTION 'دقة الموقع ضعيفة (± % متر، المسموح 150). شغّل الـ GPS، اطلع لمكان مفتوح، وحاول مرة ثانية.',
                COALESCE(round(p_accuracy)::text, '؟') USING ERRCODE = 'check_violation';
        END IF;
        v_dist := public.att_distance_m(p_lat, p_lng, br.geo_lat::float8, br.geo_lng::float8);
        IF v_dist > COALESCE(br.geo_radius_m, 300) THEN
            RAISE EXCEPTION 'أنت برّا موقع فرع «%»: تبعد % متر، والمسموح % متر.',
                br.name, round(v_dist), COALESCE(br.geo_radius_m, 300) USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    INSERT INTO public.attendance_sessions (employee_id, branch_id, started_at, start_lat, start_lng, start_accuracy_m,
                                            start_distance_m, wage_type, wage_rate)
    VALUES (me.id, v_branch, now(), p_lat, p_lng, p_accuracy, round(v_dist::numeric, 1), hr.wage_type, hr.wage_rate)
    RETURNING * INTO s;
    RETURN s;
END $$;

-- End my shift (the button «إنهاء الدوام»).
CREATE OR REPLACE FUNCTION public.shift_end()
RETURNS public.attendance_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    s public.attendance_sessions%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.att_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE public.attendance_sessions SET ended_at = now(), end_reason = 'manual'
     WHERE employee_id = me.id AND ended_at IS NULL AND voided_at IS NULL
    RETURNING * INTO s;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ماكو دوام مفتوح حتى ينتهي.' USING ERRCODE = 'no_data_found';
    END IF;
    RETURN s;
END $$;

-- My shift now, and today's and this month's hours and pay.
CREATE OR REPLACE FUNCTION public.my_shift_status()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    hr public.hr_employees%ROWTYPE;
    s public.attendance_sessions%ROWTYPE;
    v_today DATE := public.att_day(now());
    t RECORD; m RECORD;
BEGIN
    SELECT * INTO me FROM public.att_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO hr FROM public.hr_employees WHERE account_id = me.id LIMIT 1;
    SELECT * INTO s FROM public.attendance_sessions
     WHERE employee_id = me.id AND ended_at IS NULL AND voided_at IS NULL LIMIT 1;
    SELECT * INTO t FROM public.att_totals(me.id, v_today, v_today);
    SELECT * INTO m FROM public.att_totals(me.id, date_trunc('month', v_today)::date, v_today);
    RETURN jsonb_build_object(
        'exempt', me.role::text IN ('Owner', 'Admin') OR me.attendance_exempt,
        'linked', hr.id IS NOT NULL,
        'wage_type', COALESCE(s.wage_type, hr.wage_type),
        'wage_rate', COALESCE(s.wage_rate, hr.wage_rate, 0),
        'open', CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object(
                    'id', s.id, 'branch_id', s.branch_id, 'started_at', s.started_at,
                    'last_activity_at', s.last_activity_at, 'wage_type', s.wage_type, 'wage_rate', s.wage_rate) END,
        'today', jsonb_build_object('hours', t.hours, 'amount', t.amount, 'days', t.days),
        'month', jsonb_build_object('hours', m.hours, 'amount', m.amount, 'days', m.days),
        'now', now());
END $$;

-- Owner/admin: the overlap check shared by edit and add.
CREATE OR REPLACE FUNCTION public.att_check_range(p_employee UUID, p_session UUID, p_start TIMESTAMPTZ, p_end TIMESTAMPTZ)
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE o public.attendance_sessions%ROWTYPE;
BEGIN
    IF p_start IS NULL THEN
        RAISE EXCEPTION 'حدد وقت البداية.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_end IS NOT NULL AND p_end <= p_start THEN
        RAISE EXCEPTION 'وقت النهاية لازم يكون بعد وقت البداية.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_start > now() + interval '5 minutes' OR (p_end IS NOT NULL AND p_end > now() + interval '5 minutes') THEN
        RAISE EXCEPTION 'ما يصير دوام بوقت جاي.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO o FROM public.attendance_sessions a
     WHERE a.employee_id = p_employee AND a.voided_at IS NULL AND a.id IS DISTINCT FROM p_session
       AND tstzrange(a.started_at, COALESCE(a.ended_at, 'infinity'::timestamptz), '[)')
           && tstzrange(p_start, COALESCE(p_end, 'infinity'::timestamptz), '[)')
     ORDER BY a.started_at LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'يتداخل ويه دوام ثاني لنفس الموظف (من % إلى %).',
            to_char(o.started_at AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD HH24:MI'),
            COALESCE(to_char(o.ended_at AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD HH24:MI'), 'هسه') USING ERRCODE = 'check_violation';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.att_require_manager(p_reason TEXT)
RETURNS public.employees LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.att_me();
    IF me.id IS NULL OR me.role::text NOT IN ('Owner', 'Admin') THEN
        RAISE EXCEPTION 'تعديل الدوامات للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
        RAISE EXCEPTION 'اكتب سبب التعديل.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN me;
END $$;

-- Owner/admin: change a shift's start and end. An open shift may stay open (p_ended_at NULL).
CREATE OR REPLACE FUNCTION public.shift_admin_edit(p_session_id UUID, p_started_at TIMESTAMPTZ, p_ended_at TIMESTAMPTZ, p_reason TEXT)
RETURNS public.attendance_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    s public.attendance_sessions%ROWTYPE;
    n public.attendance_sessions%ROWTYPE;
BEGIN
    me := public.att_require_manager(p_reason);
    SELECT * INTO s FROM public.attendance_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الدوام غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    IF s.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'هذا الدوام ملغى، ما ينعدل.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_ended_at IS NULL AND s.ended_at IS NOT NULL THEN
        RAISE EXCEPTION 'حدد وقت النهاية: الدوام مسكّر.' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.att_check_range(s.employee_id, s.id, p_started_at, p_ended_at);
    UPDATE public.attendance_sessions
       SET started_at = p_started_at,
           ended_at = p_ended_at,
           end_reason = CASE WHEN p_ended_at IS NULL THEN NULL
                             WHEN p_ended_at IS DISTINCT FROM s.ended_at THEN 'admin' ELSE s.end_reason END
     WHERE id = s.id RETURNING * INTO n;
    INSERT INTO public.attendance_edits (session_id, edited_by, action, old_values, new_values, reason)
    VALUES (s.id, me.id, 'edit',
            jsonb_build_object('started_at', s.started_at, 'ended_at', s.ended_at, 'end_reason', s.end_reason),
            jsonb_build_object('started_at', n.started_at, 'ended_at', n.ended_at, 'end_reason', n.end_reason),
            btrim(p_reason));
    RETURN n;
END $$;

-- Owner/admin: add a shift the employee did not record. The wage is the HR record's current one.
CREATE OR REPLACE FUNCTION public.shift_admin_add(p_employee_id UUID, p_branch_id UUID, p_started_at TIMESTAMPTZ, p_ended_at TIMESTAMPTZ, p_reason TEXT)
RETURNS public.attendance_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    hr public.hr_employees%ROWTYPE;
    n public.attendance_sessions%ROWTYPE;
BEGIN
    me := public.att_require_manager(p_reason);
    IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee_id) THEN
        RAISE EXCEPTION 'الموظف غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    SELECT * INTO hr FROM public.hr_employees WHERE account_id = p_employee_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'هذا الحساب غير مربوط بسجل بالموارد البشرية، فما ينحسب أجره. اربطه أولاً.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_ended_at IS NULL THEN
        RAISE EXCEPTION 'حدد وقت النهاية.' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.att_check_range(p_employee_id, NULL, p_started_at, p_ended_at);
    INSERT INTO public.attendance_sessions (employee_id, branch_id, started_at, ended_at, end_reason, wage_type, wage_rate, created_by)
    VALUES (p_employee_id, COALESCE(p_branch_id, (SELECT branch_id FROM public.employees WHERE id = p_employee_id), hr.branch_id),
            p_started_at, p_ended_at, 'admin', hr.wage_type, hr.wage_rate, me.id)
    RETURNING * INTO n;
    INSERT INTO public.attendance_edits (session_id, edited_by, action, old_values, new_values, reason)
    VALUES (n.id, me.id, 'add', NULL,
            jsonb_build_object('started_at', n.started_at, 'ended_at', n.ended_at, 'branch_id', n.branch_id), btrim(p_reason));
    RETURN n;
END $$;

-- Owner/admin: void a shift (kept, not deleted; it stops counting).
CREATE OR REPLACE FUNCTION public.shift_admin_void(p_session_id UUID, p_reason TEXT)
RETURNS public.attendance_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    s public.attendance_sessions%ROWTYPE;
    n public.attendance_sessions%ROWTYPE;
BEGIN
    me := public.att_require_manager(p_reason);
    SELECT * INTO s FROM public.attendance_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الدوام غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    IF s.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'هذا الدوام ملغى من قبل.' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.attendance_sessions SET voided_at = now(), voided_by = me.id, void_reason = btrim(p_reason)
     WHERE id = s.id RETURNING * INTO n;
    INSERT INTO public.attendance_edits (session_id, edited_by, action, old_values, new_values, reason)
    VALUES (s.id, me.id, 'void', jsonb_build_object('started_at', s.started_at, 'ended_at', s.ended_at),
            jsonb_build_object('voided_at', n.voided_at), btrim(p_reason));
    RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.att_me() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.att_is_manager() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.att_totals(UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.att_check_range(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.att_require_manager(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.att_me() TO authenticated;
GRANT EXECUTE ON FUNCTION public.att_is_manager() TO authenticated;
REVOKE ALL ON FUNCTION public.shift_start(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.shift_end() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.my_shift_status() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.shift_admin_edit(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.shift_admin_add(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.shift_admin_void(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shift_start(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO authenticated;
GRANT EXECUTE ON FUNCTION public.shift_end() TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_shift_status() TO authenticated;
GRANT EXECUTE ON FUNCTION public.shift_admin_edit(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.shift_admin_add(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.shift_admin_void(UUID, TEXT) TO authenticated;

-- Owner/admin: hours and pay per employee for a range of Baghdad days («الدوامات»).
CREATE OR REPLACE FUNCTION public.shift_admin_totals(p_from DATE, p_to DATE)
RETURNS TABLE (employee_id UUID, hours NUMERIC, amount NUMERIC, days INTEGER)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.att_is_manager() THEN
        RAISE EXCEPTION 'للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN QUERY
        SELECT e.id, t.hours, t.amount, t.days
        FROM (SELECT DISTINCT a.employee_id FROM public.attendance_sessions a
              WHERE public.att_day(a.started_at) BETWEEN p_from AND p_to) x
        JOIN public.employees e ON e.id = x.employee_id
        CROSS JOIN LATERAL public.att_totals(e.id, p_from, p_to) t;
END $$;
REVOKE ALL ON FUNCTION public.shift_admin_totals(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shift_admin_totals(DATE, DATE) TO authenticated;

-- ── 6. Last activity (from what the employee did, never from opening a page) ─
CREATE OR REPLACE FUNCTION public.att_touch(p_employee UUID)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    UPDATE public.attendance_sessions SET last_activity_at = now()
     WHERE employee_id = p_employee AND ended_at IS NULL AND voided_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.att_touch(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.att_touch_from_actor()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NEW.actor_id IS NOT NULL THEN PERFORM public.att_touch(NEW.actor_id); END IF;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS attendance_touch ON public.work_order_events;
CREATE TRIGGER attendance_touch AFTER INSERT ON public.work_order_events
    FOR EACH ROW EXECUTE FUNCTION public.att_touch_from_actor();
DROP TRIGGER IF EXISTS attendance_touch ON public.audit_log;
CREATE TRIGGER attendance_touch AFTER INSERT ON public.audit_log
    FOR EACH ROW EXECUTE FUNCTION public.att_touch_from_actor();

-- ── 7. Nightly close at 03:00 Baghdad (00:00 UTC) ───────────────────────────
-- An open shift ends at the last thing the employee did in the system (or at its start, if nothing).
CREATE OR REPLACE FUNCTION public.shift_auto_close()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
    UPDATE public.attendance_sessions
       SET ended_at = GREATEST(started_at, COALESCE(last_activity_at, started_at)), end_reason = 'auto_last_activity'
     WHERE ended_at IS NULL AND voided_at IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.shift_auto_close() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'attendance_auto_close';
        PERFORM cron.schedule('attendance_auto_close', '0 0 * * *', 'SELECT public.shift_auto_close()');
    ELSE
        RAISE NOTICE 'pg_cron غير مفعّل: الإغلاق الليلي للدوامات ما انجدول. فعّله من Supabase (Database → Extensions → pg_cron) ثم شغّل: SELECT cron.schedule(''attendance_auto_close'', ''0 0 * * *'', ''SELECT public.shift_auto_close()'');';
    END IF;
END $$;

-- ── 8. hr_attendance follows the shifts ─────────────────────────────────────
-- One row per HR employee per Baghdad day: first start, last end, hours of the day's non-voided
-- shifts. A day whose shifts were all voided loses the row only if this sync wrote it.
CREATE OR REPLACE FUNCTION public.att_sync_hr_day(p_employee UUID, p_day DATE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_hr UUID;
    v_in TIMESTAMPTZ; v_out TIMESTAMPTZ; v_open BOOLEAN; v_hours NUMERIC; v_count INTEGER;
BEGIN
    SELECT id INTO v_hr FROM public.hr_employees WHERE account_id = p_employee LIMIT 1;
    IF v_hr IS NULL OR p_day IS NULL THEN RETURN; END IF;
    SELECT min(started_at), max(ended_at), bool_or(ended_at IS NULL), count(*),
           round(COALESCE(sum(extract(epoch FROM (ended_at - started_at)) / 3600.0) FILTER (WHERE ended_at IS NOT NULL), 0)::numeric, 2)
      INTO v_in, v_out, v_open, v_count, v_hours
      FROM public.attendance_sessions
     WHERE employee_id = p_employee AND voided_at IS NULL AND public.att_day(started_at) = p_day;
    IF v_count = 0 THEN
        DELETE FROM public.hr_attendance WHERE employee_id = v_hr AND date = p_day AND note = 'دوام الموبايل';
        RETURN;
    END IF;
    INSERT INTO public.hr_attendance (employee_id, date, check_in, check_out, calculated_hours, attendance_status, note, updated_at)
    VALUES (v_hr, p_day, (v_in AT TIME ZONE 'Asia/Baghdad')::time,
            CASE WHEN v_open THEN NULL ELSE (v_out AT TIME ZONE 'Asia/Baghdad')::time END,
            v_hours, 'حاضر', 'دوام الموبايل', now())
    ON CONFLICT (employee_id, date) DO UPDATE
       SET check_in = EXCLUDED.check_in, check_out = EXCLUDED.check_out, calculated_hours = EXCLUDED.calculated_hours,
           attendance_status = 'حاضر', note = 'دوام الموبايل', updated_at = now();
END $$;
REVOKE ALL ON FUNCTION public.att_sync_hr_day(UUID, DATE) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.att_sync_hr()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    -- last_activity_at alone changes nothing on the HR page.
    IF TG_OP = 'UPDATE' AND NEW.started_at IS NOT DISTINCT FROM OLD.started_at AND NEW.ended_at IS NOT DISTINCT FROM OLD.ended_at
       AND NEW.voided_at IS NOT DISTINCT FROM OLD.voided_at THEN
        RETURN NULL;
    END IF;
    PERFORM public.att_sync_hr_day(NEW.employee_id, public.att_day(NEW.started_at));
    IF TG_OP = 'UPDATE' AND public.att_day(OLD.started_at) IS DISTINCT FROM public.att_day(NEW.started_at) THEN
        PERFORM public.att_sync_hr_day(OLD.employee_id, public.att_day(OLD.started_at));
    END IF;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS attendance_sync_hr ON public.attendance_sessions;
CREATE TRIGGER attendance_sync_hr AFTER INSERT OR UPDATE ON public.attendance_sessions
    FOR EACH ROW EXECUTE FUNCTION public.att_sync_hr();
