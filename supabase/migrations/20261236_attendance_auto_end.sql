-- «دوامي»: a planned end time for each employee, instead of the nightly close (pg_cron is not enabled).
-- Additive, on top of 20261235_geo_attendance.sql. Safe to run twice.
--
--  1. employees.shift_auto_end TIME (Baghdad time). NULL = no automatic end.
--  2. attendance_sessions.planned_end_at, copied when the shift starts (changing the employee's time
--     later does not move an open shift); end_reason gains 'auto_scheduled'.
--  3. shift_start: planned_end_at = today at shift_auto_end if the shift starts before it, otherwise
--     (overtime) the next Baghdad midnight; NULL when the employee has no time.
--  4. att_close_due(): closes every open shift whose planned_end_at has passed, at planned_end_at,
--     reason 'auto_scheduled'. Called first by shift_start, shift_end, my_shift_status,
--     shift_admin_totals and the admin edit/add/void, and by the «الدوامات» / «الحاضرين» page before it
--     reads, so the data is right even when nobody had the app open at the end time.
--  5. Totals count an open shift up to LEAST(now(), planned_end_at).
--  6. my_shift_status: VOLATILE (it closes due shifts); returns open.planned_end_at and last_auto_closed.
--  7. employee_set_shift_auto_end(p_employee_id, p_time): Owner/Admin only.
-- The nightly shift_auto_close() and its cron job from 20261235 are left as they are.

-- ── 1, 2. Columns ───────────────────────────────────────────────────────────
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS shift_auto_end TIME;
COMMENT ON COLUMN public.employees.shift_auto_end IS
    'Baghdad time at which this employee''s shift ends by itself (attendance). NULL = no automatic end.';

ALTER TABLE public.attendance_sessions ADD COLUMN IF NOT EXISTS planned_end_at TIMESTAMPTZ;

DO $$
DECLARE c TEXT;
BEGIN
    -- The inline CHECK of 20261235 (its name is generated): drop whichever check covers end_reason.
    FOR c IN
        SELECT con.conname FROM pg_constraint con
         WHERE con.conrelid = 'public.attendance_sessions'::regclass AND con.contype = 'c'
           AND pg_get_constraintdef(con.oid) LIKE '%end_reason%'
    LOOP
        EXECUTE format('ALTER TABLE public.attendance_sessions DROP CONSTRAINT %I', c);
    END LOOP;
END $$;
ALTER TABLE public.attendance_sessions ADD CONSTRAINT attendance_sessions_end_reason_check
    CHECK (end_reason IN ('manual', 'auto_last_activity', 'admin', 'auto_scheduled'));

CREATE INDEX IF NOT EXISTS attendance_sessions_due
    ON public.attendance_sessions (planned_end_at) WHERE ended_at IS NULL AND voided_at IS NULL;

-- ── 4. Close the shifts whose planned end has passed ───────────────────────
CREATE OR REPLACE FUNCTION public.att_close_due()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
    UPDATE public.attendance_sessions
       SET ended_at = GREATEST(started_at, planned_end_at), end_reason = 'auto_scheduled'
     WHERE ended_at IS NULL AND voided_at IS NULL
       AND planned_end_at IS NOT NULL AND planned_end_at <= now();
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
-- It only closes what is already due, for everyone, so any signed-in user may run it (the admin page
-- calls it before reading the table directly).
REVOKE ALL ON FUNCTION public.att_close_due() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.att_close_due() TO authenticated;

-- The planned end of a shift that starts at p_start for an employee whose end time is p_time.
CREATE OR REPLACE FUNCTION public.att_planned_end(p_start TIMESTAMPTZ, p_time TIME)
RETURNS TIMESTAMPTZ LANGUAGE sql STABLE SET search_path = public AS $$
    SELECT CASE
        WHEN p_time IS NULL THEN NULL
        WHEN p_start < ((public.att_day(p_start) + p_time) AT TIME ZONE 'Asia/Baghdad')
            THEN (public.att_day(p_start) + p_time) AT TIME ZONE 'Asia/Baghdad'
        ELSE ((public.att_day(p_start) + 1)::timestamp AT TIME ZONE 'Asia/Baghdad')   -- overtime: until midnight
    END
$$;

-- ── 5. Totals: an open shift counts up to its planned end at most ──────────
CREATE OR REPLACE FUNCTION public.att_totals(p_employee UUID, p_from DATE, p_to DATE)
RETURNS TABLE (hours NUMERIC, amount NUMERIC, days INTEGER) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH s AS (
        SELECT public.att_day(a.started_at) AS d, COALESCE(a.wage_type, 'hourly') AS wt, COALESCE(a.wage_rate, 0) AS rate,
               GREATEST(0, extract(epoch FROM (COALESCE(a.ended_at, LEAST(now(), a.planned_end_at)) - a.started_at)) / 3600.0)::numeric AS h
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
REVOKE ALL ON FUNCTION public.att_totals(UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;

-- ── 3. shift_start: as in 20261235, plus att_close_due() and planned_end_at ─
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
    PERFORM public.att_close_due();   -- a shift past its planned end is closed first; a new one starts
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
    -- A branch without a location (all of them now) does not check anything.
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
                                            start_distance_m, wage_type, wage_rate, planned_end_at)
    VALUES (me.id, v_branch, now(), p_lat, p_lng, p_accuracy, round(v_dist::numeric, 1), hr.wage_type, hr.wage_rate,
            public.att_planned_end(now(), me.shift_auto_end))
    RETURNING * INTO s;
    RETURN s;
END $$;

-- shift_end: a shift already past its planned end is closed at that time, not now.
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
    PERFORM public.att_close_due();
    UPDATE public.attendance_sessions SET ended_at = now(), end_reason = 'manual'
     WHERE employee_id = me.id AND ended_at IS NULL AND voided_at IS NULL
    RETURNING * INTO s;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ماكو دوام مفتوح حتى ينتهي.' USING ERRCODE = 'no_data_found';
    END IF;
    RETURN s;
END $$;

-- ── 6. my_shift_status: VOLATILE now (it closes due shifts) ────────────────
-- CREATE OR REPLACE can change the volatility; the signature and grants stay.
CREATE OR REPLACE FUNCTION public.my_shift_status()
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    hr public.hr_employees%ROWTYPE;
    s public.attendance_sessions%ROWTYPE;
    l public.attendance_sessions%ROWTYPE;
    v_today DATE := public.att_day(now());
    t RECORD; m RECORD;
BEGIN
    SELECT * INTO me FROM public.att_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM public.att_close_due();
    SELECT * INTO hr FROM public.hr_employees WHERE account_id = me.id LIMIT 1;
    SELECT * INTO s FROM public.attendance_sessions
     WHERE employee_id = me.id AND ended_at IS NULL AND voided_at IS NULL LIMIT 1;
    -- The last shift that ended by its planned time in the past 24 hours, if nothing started after it.
    SELECT * INTO l FROM public.attendance_sessions a
     WHERE a.employee_id = me.id AND a.voided_at IS NULL AND a.end_reason = 'auto_scheduled'
       AND a.ended_at > now() - interval '24 hours'
       AND NOT EXISTS (SELECT 1 FROM public.attendance_sessions b
                        WHERE b.employee_id = me.id AND b.voided_at IS NULL AND b.started_at > a.started_at)
     ORDER BY a.ended_at DESC LIMIT 1;
    SELECT * INTO t FROM public.att_totals(me.id, v_today, v_today);
    SELECT * INTO m FROM public.att_totals(me.id, date_trunc('month', v_today)::date, v_today);
    RETURN jsonb_build_object(
        'exempt', me.role::text IN ('Owner', 'Admin') OR me.attendance_exempt,
        'linked', hr.id IS NOT NULL,
        'wage_type', COALESCE(s.wage_type, hr.wage_type),
        'wage_rate', COALESCE(s.wage_rate, hr.wage_rate, 0),
        'open', CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object(
                    'id', s.id, 'branch_id', s.branch_id, 'started_at', s.started_at,
                    'last_activity_at', s.last_activity_at, 'wage_type', s.wage_type, 'wage_rate', s.wage_rate,
                    'planned_end_at', s.planned_end_at) END,
        'last_auto_closed', CASE WHEN l.id IS NULL THEN NULL ELSE jsonb_build_object('id', l.id, 'ended_at', l.ended_at) END,
        'today', jsonb_build_object('hours', t.hours, 'amount', t.amount, 'days', t.days),
        'month', jsonb_build_object('hours', m.hours, 'amount', m.amount, 'days', m.days),
        'now', now());
END $$;

-- Admin edit/add/void all start with att_require_manager: close what is due there, so an open shift
-- past its planned end is not edited (or overlap-checked) as if it were still open.
CREATE OR REPLACE FUNCTION public.att_require_manager(p_reason TEXT)
RETURNS public.employees LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.att_me();
    IF me.id IS NULL OR me.role::text NOT IN ('Owner', 'Admin') THEN
        RAISE EXCEPTION 'تعديل الدوامات للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
        RAISE EXCEPTION 'اكتب سبب التعديل.' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.att_close_due();
    RETURN me;
END $$;
REVOKE ALL ON FUNCTION public.att_require_manager(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.shift_admin_totals(p_from DATE, p_to DATE)
RETURNS TABLE (employee_id UUID, hours NUMERIC, amount NUMERIC, days INTEGER)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.att_is_manager() THEN
        RAISE EXCEPTION 'للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM public.att_close_due();
    RETURN QUERY
        SELECT e.id, t.hours, t.amount, t.days
        FROM (SELECT DISTINCT a.employee_id FROM public.attendance_sessions a
              WHERE public.att_day(a.started_at) BETWEEN p_from AND p_to) x
        JOIN public.employees e ON e.id = x.employee_id
        CROSS JOIN LATERAL public.att_totals(e.id, p_from, p_to) t;
END $$;

-- ── 7. Set an employee's end time (Owner/Admin) ─────────────────────────────
-- The account form saves through a server action; this column is written here instead, so that
-- action is unchanged. Open shifts keep the planned end they started with.
CREATE OR REPLACE FUNCTION public.employee_set_shift_auto_end(p_employee_id UUID, p_time TIME)
RETURNS public.employees LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.employees%ROWTYPE;
BEGIN
    IF NOT public.att_is_manager() THEN
        RAISE EXCEPTION 'تحديد وقت نهاية الدوام للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE public.employees SET shift_auto_end = p_time WHERE id = p_employee_id RETURNING * INTO e;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الموظف غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    RETURN e;
END $$;
REVOKE ALL ON FUNCTION public.employee_set_shift_auto_end(UUID, TIME) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.employee_set_shift_auto_end(UUID, TIME) TO authenticated;

REVOKE ALL ON FUNCTION public.att_planned_end(TIMESTAMPTZ, TIME) FROM PUBLIC, anon, authenticated;
