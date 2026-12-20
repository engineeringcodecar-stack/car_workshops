-- 20261242_daily_tasks_announcements
-- «مهامي» = the daily tasks, «أهدافي» = the month (the sum of the daily tasks), and «التبليغات».
-- Needs 20261237..20261240 (goals). Additive; safe to run twice. Not applied by Claude: to be
-- reviewed and applied by the owner.
--
-- Daily tasks
--   Working days = every day but Friday (Baghdad calendar): goal_workdays(from, to), both ends included.
--   goals_generate(p_month), per active Receptionist/Supervisor (not attendance_exempt):
--     Regular: employed from the 1st of last month and sold the service last month.
--       base_avg     = sold last month ÷ working days of last month (the daily average, 2 decimals)
--       daily_target = round(base_avg × (1 + goal_settings.growth_pct / 100), 1), at least 0.1
--       target_value = ceil(daily_target × working days of p_month), at least 1
--     New (joined after the 1st of last month, or nothing sold last month): each service the regular
--       colleagues of the same branch and role sell (else the same role in every branch) gets their
--       average daily average, no growth (growth_pct 0 = «موظف جديد»).
--     Joined inside p_month: target_value = ceil(daily_target × working days from joining to month
--       end), month_share = those days ÷ the month's working days.
--     As before: published goals stay, an employee with something published gets no new drafts, the
--     month's exclusions stay out, drafts that no longer apply are removed.
--   my_daily_tasks(p_day): per published goal of that month, done that day, the fixed daily_target and
--     the «smart» one: ceil((target_value − done before that day) ÷ working days left including that
--     day), so a short day is made up later.
--   my_goals / goal_month_of: daily_target, expected (= daily_target × working days elapsed up to today,
--     today included, from the 1st or the joining day; at most the target), actual (= achieved), the
--     quarter marks 25/50/75/100% (end of the 7th, 15th, 23rd and the last day), and the same totals
--     over every goal.
--   A goal published before this migration has no daily_target: it is target_value ÷ its working days.
--
-- Announcements
--   announcements: Owner/Admin write them through announcement_create / announcement_archive.
--   audience: 'all' | 'branch' (branch id) | 'role' (role name) | 'employee' (employee id).
--   Active = not archived, starts_at <= now, ends_at empty or later.
--   An optional sales goal: a service key or a stock item, with a quantity. Progress counts what was
--   sold on finished orders dated (COALESCE(completed_at, created_at)) from starts_at (to ends_at), in
--   the audience's scope: everything (all), that branch's orders (branch), the sales of that role's
--   employees (role) or of that employee (employee). A service counts as in «أهدافي» (goal_sales rules);
--   a stock item counts its quantity on direct-sale lines, stock-linked service fields and stock lines.
--   announcement_reads: who marked «اطّلعت», when. announcement_readers(p_id) for Owner/Admin.

-- ── 1. Settings: the growth % ───────────────────────────────────────────────
ALTER TABLE public.goal_settings ADD COLUMN IF NOT EXISTS growth_pct NUMERIC NOT NULL DEFAULT 30;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goal_settings_growth_check') THEN
        ALTER TABLE public.goal_settings ADD CONSTRAINT goal_settings_growth_check CHECK (growth_pct >= 0 AND growth_pct <= 500);
    END IF;
END $$;

-- One function with both settings; NULL keeps a setting as it is. The old one-argument version goes
-- (two versions would make the call by name ambiguous).
DROP FUNCTION IF EXISTS public.goal_settings_set(DATE);
CREATE OR REPLACE FUNCTION public.goal_settings_set(p_discount_from DATE DEFAULT NULL, p_growth_pct NUMERIC DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v public.goal_settings%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.goal_require_manager();
    IF p_growth_pct IS NOT NULL AND (p_growth_pct < 0 OR p_growth_pct > 500) THEN
        RAISE EXCEPTION 'نسبة الزيادة لازم تكون بين 0 و 500.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v FROM public.goal_settings WHERE id;
    IF NOT FOUND AND p_discount_from IS NULL THEN
        RAISE EXCEPTION 'حدد تاريخ بداية حساب الخصم.' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.goal_settings (id, discount_from, growth_pct, updated_at, updated_by)
    VALUES (TRUE, COALESCE(p_discount_from, v.discount_from), COALESCE(p_growth_pct, v.growth_pct, 30), now(), me.id)
    ON CONFLICT (id) DO UPDATE SET discount_from = EXCLUDED.discount_from, growth_pct = EXCLUDED.growth_pct,
                                   updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
    RETURNING * INTO v;
    RETURN jsonb_build_object('discount_from', v.discount_from, 'growth_pct', v.growth_pct, 'updated_at', v.updated_at);
END $$;
REVOKE ALL ON FUNCTION public.goal_settings_set(DATE, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goal_settings_set(DATE, NUMERIC) TO authenticated;

CREATE OR REPLACE FUNCTION public.goal_growth_pct()
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT growth_pct FROM public.goal_settings WHERE id), 30)
$$;
REVOKE ALL ON FUNCTION public.goal_growth_pct() FROM PUBLIC, anon, authenticated;

-- ── 2. Working days ────────────────────────────────────────────────────────
-- Days from p_from to p_to, both included, but Fridays. 0 when p_to is before p_from.
CREATE OR REPLACE FUNCTION public.goal_workdays(p_from DATE, p_to DATE)
RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN 0 ELSE
        (SELECT count(*)::int FROM generate_series(p_from, p_to, interval '1 day') d WHERE extract(isodow FROM d) <> 5) END
$$;
GRANT EXECUTE ON FUNCTION public.goal_workdays(DATE, DATE) TO authenticated;

-- Today in Baghdad.
CREATE OR REPLACE FUNCTION public.goal_today()
RETURNS DATE LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Asia/Baghdad')::date $$;

-- The day an employee joined (Baghdad), for the «جزء من الشهر» rules.
CREATE OR REPLACE FUNCTION public.goal_joined(p_employee UUID)
RETURNS DATE LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT (e.created_at AT TIME ZONE 'Asia/Baghdad')::date FROM public.employees e WHERE e.id = p_employee), DATE '1900-01-01')
$$;
REVOKE ALL ON FUNCTION public.goal_joined(UUID) FROM PUBLIC, anon, authenticated;

-- Sold services by Baghdad DAY: as goal_sales (same rules, same credit), for the days [p_from, p_to).
CREATE OR REPLACE FUNCTION public.goal_sales_days(p_from DATE, p_to DATE)
RETURNS TABLE (report_id UUID, day DATE, service_key TEXT, employee_id UUID, branch_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT r.id,
           (COALESCE(r.completed_at, r.created_at) AT TIME ZONE 'Asia/Baghdad')::date,
           s.key,
           COALESCE(c.employee_id, r.opened_by, r.receptionist_id),
           r.branch_id
    FROM public.inspection_reports r
    CROSS JOIN LATERAL jsonb_each(
        CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array'
              AND jsonb_typeof(r.selected_services::jsonb -> 0 -> 'services') = 'object'
             THEN r.selected_services::jsonb -> 0 -> 'services' ELSE '{}'::jsonb END) AS s(key, val)
    LEFT JOIN public.service_credits c ON c.report_id = r.id AND c.service_key = s.key
    WHERE r.status::text = 'تم الانتهاء'
      AND ((r.completed_at >= (p_from::timestamp AT TIME ZONE 'Asia/Baghdad') AND r.completed_at < (p_to::timestamp AT TIME ZONE 'Asia/Baghdad'))
        OR (r.completed_at IS NULL AND r.created_at >= (p_from::timestamp AT TIME ZONE 'Asia/Baghdad') AND r.created_at < (p_to::timestamp AT TIME ZONE 'Asia/Baghdad')))
      AND jsonb_typeof(s.val) = 'object'
      AND public.goal_num(s.val ->> 'price') > 0
$$;
REVOKE ALL ON FUNCTION public.goal_sales_days(DATE, DATE) FROM PUBLIC, anon, authenticated;

-- ── 3. employee_targets.daily_target and goals_generate ────────────────────
ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS daily_target NUMERIC;
GRANT SELECT (daily_target) ON public.employee_targets TO authenticated;

-- A goal's daily figure: stored, or (published before this migration) its target over its working days.
CREATE OR REPLACE FUNCTION public.goal_daily_of(p_daily NUMERIC, p_target NUMERIC, p_month DATE, p_employee UUID)
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE(p_daily, round(p_target / NULLIF(public.goal_workdays(
        GREATEST(date_trunc('month', p_month)::date, public.goal_joined(p_employee)),
        (date_trunc('month', p_month) + interval '1 month - 1 day')::date), 0), 1))
$$;
REVOKE ALL ON FUNCTION public.goal_daily_of(NUMERIC, NUMERIC, DATE, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.goals_generate(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_month DATE := date_trunc('month', p_month)::date;
    v_end DATE := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_prev DATE := (date_trunc('month', p_month) - interval '1 month')::date;
    v_prev_days INTEGER;
    v_days INTEGER;
    v_growth NUMERIC := public.goal_growth_pct();
    v_g RECORD;
    t public.employee_targets%ROWTYPE;
    n_new INTEGER := 0; n_upd INTEGER := 0; n_kept INTEGER := 0; n_del INTEGER := 0; n_skip INTEGER := 0; n_staff INTEGER := 0; n_excl INTEGER := 0;
BEGIN
    me := public.goal_require_manager();
    IF p_month IS NULL THEN
        RAISE EXCEPTION 'حدد الشهر.' USING ERRCODE = 'check_violation';
    END IF;
    v_prev_days := public.goal_workdays(v_prev, v_month - 1);
    v_days := public.goal_workdays(v_month, v_end);

    CREATE TEMP TABLE IF NOT EXISTS goal_gen3_tmp (
        employee_id UUID, branch_id UUID, service_key TEXT, avg NUMERIC, daily NUMERIC, target NUMERIC, growth NUMERIC, share NUMERIC
    ) ON COMMIT DROP;
    TRUNCATE goal_gen3_tmp;

    WITH staff AS (
        SELECT e.id, e.branch_id, e.role::text AS role,
               COALESCE((e.created_at AT TIME ZONE 'Asia/Baghdad')::date, DATE '1900-01-01') AS joined
        FROM public.employees e
        WHERE e.archived_at IS NULL AND e.role::text IN ('Receptionist', 'Supervisor')
          AND NOT COALESCE(e.attendance_exempt, FALSE)
          AND COALESCE((e.created_at AT TIME ZONE 'Asia/Baghdad')::date, DATE '1900-01-01') <= v_end
    ), st AS (
        SELECT s.*,
               -- working days this month from the joining day (the whole month for everyone else)
               public.goal_workdays(GREATEST(v_month, s.joined), v_end) AS my_days
        FROM staff s
    ), regular AS (
        SELECT st.id, st.branch_id, st.role, st.my_days, sa.service_key,
               count(*)::numeric / NULLIF(v_prev_days, 0) AS avg
        FROM st JOIN public.goal_sales(v_prev, v_month) sa ON sa.employee_id = st.id
        WHERE st.joined <= v_prev AND sa.service_key <> 'workshopNotes'
        GROUP BY st.id, st.branch_id, st.role, st.my_days, sa.service_key
    ), newbie AS (
        SELECT st.* FROM st WHERE NOT EXISTS (SELECT 1 FROM regular r WHERE r.id = st.id)
    ), peer AS (
        SELECT n.id, n.branch_id, n.my_days, r.service_key, avg(r.avg) AS avg
        FROM newbie n JOIN regular r ON r.role = n.role
         AND (r.branch_id IS NOT DISTINCT FROM n.branch_id
              OR NOT EXISTS (SELECT 1 FROM regular r2 WHERE r2.role = n.role AND r2.branch_id IS NOT DISTINCT FROM n.branch_id))
        GROUP BY n.id, n.branch_id, n.my_days, r.service_key
    ), daily AS (
        SELECT id, branch_id, my_days, service_key, avg, GREATEST(0.1, round(avg * (1 + v_growth / 100), 1)) AS daily, v_growth AS growth FROM regular
        UNION ALL
        SELECT id, branch_id, my_days, service_key, avg, GREATEST(0.1, round(avg, 1)), 0 FROM peer
    )
    INSERT INTO goal_gen3_tmp
        SELECT id, branch_id, service_key, round(avg, 2), daily,
               GREATEST(1, ceil(daily * my_days)), growth,
               CASE WHEN my_days < v_days AND v_days > 0 THEN round(my_days::numeric / v_days, 4) END
        FROM daily WHERE avg > 0;

    DELETE FROM goal_gen3_tmp gt
     WHERE EXISTS (SELECT 1 FROM public.goal_excluded_services x
                    WHERE x.month = v_month AND x.service_key = gt.service_key
                      AND (x.employee_id IS NULL OR x.employee_id = gt.employee_id));
    GET DIAGNOSTICS n_excl = ROW_COUNT;

    SELECT count(DISTINCT employee_id) INTO n_staff FROM goal_gen3_tmp WHERE growth = 0;

    FOR v_g IN SELECT * FROM goal_gen3_tmp LOOP
        SELECT * INTO t FROM public.employee_targets
         WHERE employee_id = v_g.employee_id AND metric_key = 'service_count' AND service_filter = v_g.service_key
           AND period_start = v_month AND deleted_at IS NULL;
        IF NOT FOUND THEN
            IF EXISTS (SELECT 1 FROM public.employee_targets x
                        WHERE x.employee_id = v_g.employee_id AND x.metric_key = 'service_count' AND x.period_start = v_month
                          AND x.status = 'published' AND x.deleted_at IS NULL) THEN
                n_skip := n_skip + 1;
                CONTINUE;
            END IF;
            INSERT INTO public.employee_targets (employee_id, metric_key, title, target_value, unit, period_start, period_end,
                                                 branch_id, service_filter, created_by, base_avg, growth_pct, month_share, daily_target, status)
            VALUES (v_g.employee_id, 'service_count', public.goal_service_name(v_g.service_key), v_g.target, 'خدمة', v_month, v_end,
                    v_g.branch_id, v_g.service_key, me.id, v_g.avg, v_g.growth, v_g.share, v_g.daily, 'draft');
            n_new := n_new + 1;
        ELSIF t.status = 'published' THEN
            n_kept := n_kept + 1;
        ELSE
            UPDATE public.employee_targets SET base_avg = v_g.avg, growth_pct = v_g.growth, target_value = v_g.target,
                   daily_target = v_g.daily, month_share = v_g.share,
                   title = public.goal_service_name(v_g.service_key), branch_id = v_g.branch_id
             WHERE id = t.id;
            n_upd := n_upd + 1;
        END IF;
    END LOOP;

    DELETE FROM public.employee_targets x
     WHERE x.metric_key = 'service_count' AND x.period_start = v_month AND x.status = 'draft' AND x.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM goal_gen3_tmp gt WHERE gt.employee_id = x.employee_id AND gt.service_key = x.service_filter);
    GET DIAGNOSTICS n_del = ROW_COUNT;

    RETURN jsonb_build_object('created', n_new, 'updated', n_upd, 'published_kept', n_kept, 'removed_drafts', n_del,
                              'skipped', n_skip, 'new_staff', n_staff, 'excluded', n_excl,
                              'growth_pct', v_growth, 'workdays', v_days, 'prev_workdays', v_prev_days);
END $$;
REVOKE ALL ON FUNCTION public.goals_generate(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_generate(DATE) TO authenticated;

-- goals_update: as before; a changed target keeps the daily figure in step (target ÷ working days).
CREATE OR REPLACE FUNCTION public.goals_update(p_target_id UUID, p_target_value NUMERIC, p_bonus_amount NUMERIC, p_bonus_visible BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t public.employee_targets%ROWTYPE;
BEGIN
    PERFORM public.goal_require_manager();
    IF p_target_value IS NULL OR p_target_value < 1 THEN
        RAISE EXCEPTION 'الهدف لازم يكون 1 أو أكثر.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_bonus_amount IS NOT NULL AND p_bonus_amount < 0 THEN
        RAISE EXCEPTION 'المكافأة ما تكون بالسالب.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO t FROM public.employee_targets WHERE id = p_target_id AND metric_key = 'service_count' AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الهدف غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    UPDATE public.employee_targets
       SET target_value = round(p_target_value), bonus_amount = p_bonus_amount, bonus_visible = COALESCE(p_bonus_visible, FALSE),
           daily_target = CASE WHEN round(p_target_value) = t.target_value THEN t.daily_target
                               ELSE public.goal_daily_of(NULL, round(p_target_value), t.period_start, t.employee_id) END
     WHERE id = t.id;
END $$;
REVOKE ALL ON FUNCTION public.goals_update(UUID, NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_update(UUID, NUMERIC, NUMERIC, BOOLEAN) TO authenticated;

-- ── 4. The month: expected vs actual, and the quarter marks ────────────────
-- Quarter marks of a month: 25% by the end of the 7th, 50% the 15th, 75% the 23rd, 100% the last day.
CREATE OR REPLACE FUNCTION public.goal_quarter_marks(p_month DATE, p_target NUMERIC)
RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
    SELECT jsonb_agg(jsonb_build_object('pct', q.pct, 'date', q.d, 'value', ceil(COALESCE(p_target, 0) * q.pct / 100.0)) ORDER BY q.pct)
    FROM (VALUES (25, date_trunc('month', p_month)::date + 6), (50, date_trunc('month', p_month)::date + 14),
                 (75, date_trunc('month', p_month)::date + 22),
                 (100, (date_trunc('month', p_month) + interval '1 month - 1 day')::date)) AS q(pct, d)
$$;

-- goal_month_of as in 20261240, plus daily_target, expected and the quarter marks on each goal, and
-- the totals over every goal (expected, actual, target).
CREATE OR REPLACE FUNCTION public.goal_month_of(p_employee UUID, p_month DATE, p_published_only BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_month DATE := date_trunc('month', p_month)::date;
    v_next DATE := (date_trunc('month', p_month) + interval '1 month')::date;
    v_end DATE := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_start DATE := GREATEST(date_trunc('month', p_month)::date, public.goal_joined(p_employee));
    -- working days elapsed up to today (today included); the whole month once it is over
    v_elapsed INTEGER := public.goal_workdays(GREATEST(date_trunc('month', p_month)::date, public.goal_joined(p_employee)),
                                              LEAST((date_trunc('month', p_month) + interval '1 month - 1 day')::date, public.goal_today()));
    d RECORD;
    v_goals JSONB;
    v_due NUMERIC;
    v_tt NUMERIC; v_te NUMERIC; v_ta NUMERIC;
BEGIN
    SELECT * INTO d FROM public.goal_discounts(v_month, v_next) x WHERE x.employee_id = p_employee;
    WITH done AS (
        SELECT s.service_key, count(*) AS n FROM public.goal_sales(v_month, v_next) s
        WHERE s.employee_id = p_employee GROUP BY s.service_key
    ), g0 AS (
        SELECT t.*, COALESCE(done.n, 0) AS achieved,
               public.goal_daily_of(t.daily_target, t.target_value, v_month, p_employee) AS daily
        FROM public.employee_targets t LEFT JOIN done ON done.service_key = t.service_filter
        WHERE t.employee_id = p_employee AND t.metric_key = 'service_count' AND t.period_start = v_month
          AND t.deleted_at IS NULL AND (NOT p_published_only OR t.status = 'published')
    ), g AS (
        SELECT g0.*, LEAST(g0.target_value, round(COALESCE(g0.daily, 0) * v_elapsed, 1)) AS expected FROM g0
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', g.id, 'service_key', g.service_filter, 'title', g.title, 'status', g.status,
               'base_avg', g.base_avg, 'growth_pct', g.growth_pct,
               'target', g.target_value, 'achieved', g.achieved,
               'pct', CASE WHEN g.target_value > 0 THEN round(g.achieved * 100.0 / g.target_value, 1) ELSE 0 END,
               'reached', g.achieved >= g.target_value,
               'month_share', g.month_share, 'new_staff', g.growth_pct = 0,
               'daily_target', g.daily, 'expected', g.expected, 'actual', g.achieved,
               'quarter_marks', public.goal_quarter_marks(v_month, g.target_value),
               'bonus_amount', g.bonus_amount, 'bonus_visible', COALESCE(g.bonus_visible, FALSE),
               'bonus_earned', CASE WHEN g.status = 'published' AND g.achieved >= g.target_value
                                    THEN COALESCE(g.bonus_amount, 0) ELSE 0 END)
               ORDER BY g.title), '[]'::jsonb),
           COALESCE(sum(CASE WHEN g.status = 'published' AND g.achieved >= g.target_value
                             THEN COALESCE(g.bonus_amount, 0) ELSE 0 END), 0),
           COALESCE(sum(g.target_value), 0), COALESCE(sum(g.expected), 0), COALESCE(sum(g.achieved), 0)
      INTO v_goals, v_due, v_tt, v_te, v_ta
      FROM g;
    RETURN jsonb_build_object(
        'month', v_month,
        'orders', COALESCE(d.orders, 0),
        'discount', COALESCE(d.discount, 0), 'grand_total', COALESCE(d.grand_total, 0), 'net_total', COALESCE(d.net_total, 0),
        'discount_pct', COALESCE(d.pct, 0), 'discount_limit', 5, 'bonus_cancelled', FALSE,
        'discount_from', public.goal_discount_from(),
        'workdays', public.goal_workdays(v_start, v_end), 'workdays_elapsed', v_elapsed,
        'total', jsonb_build_object('target', v_tt, 'expected', v_te, 'actual', v_ta,
                                    'quarter_marks', public.goal_quarter_marks(v_month, v_tt)),
        'goals', v_goals, 'bonus_due', v_due);
END $$;
REVOKE ALL ON FUNCTION public.goal_month_of(UUID, DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- my_goals as in 20261237, plus daily_target / expected / actual / quarter_marks and the totals.
CREATE OR REPLACE FUNCTION public.my_goals(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    m JSONB;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    m := public.goal_month_of(me.id, COALESCE(p_month, public.goal_today()), TRUE);
    RETURN jsonb_build_object(
        'month', m -> 'month',
        'discount_pct', m -> 'discount_pct', 'discount_limit', 5, 'bonus_cancelled', m -> 'bonus_cancelled',
        'discount_from', m -> 'discount_from',
        'workdays', m -> 'workdays', 'workdays_elapsed', m -> 'workdays_elapsed', 'total', m -> 'total',
        'goals', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'id', x ->> 'id', 'service_key', x ->> 'service_key', 'title', x ->> 'title',
                    'target', x -> 'target', 'achieved', x -> 'achieved', 'pct', x -> 'pct', 'reached', x -> 'reached',
                    'daily_target', x -> 'daily_target', 'expected', x -> 'expected', 'actual', x -> 'actual',
                    'quarter_marks', x -> 'quarter_marks',
                    'bonus', CASE WHEN (x ->> 'bonus_visible')::boolean THEN x -> 'bonus_amount' ELSE NULL END,
                    'hidden', NOT (x ->> 'bonus_visible')::boolean))
                   FROM jsonb_array_elements(m -> 'goals') x), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.my_goals(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_goals(DATE) TO authenticated;

-- ── 5. my_daily_tasks: the day, per published goal ─────────────────────────
CREATE OR REPLACE FUNCTION public.my_daily_tasks(p_day DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_day DATE := COALESCE(p_day, public.goal_today());
    v_month DATE := date_trunc('month', COALESCE(p_day, public.goal_today()))::date;
    v_end DATE := (date_trunc('month', COALESCE(p_day, public.goal_today())) + interval '1 month - 1 day')::date;
    v_left INTEGER;
    v_rows JSONB;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- working days left, the day itself included (a Friday counts as one, so its figure is not ÷ 0)
    v_left := GREATEST(1, public.goal_workdays(v_day, v_end));
    WITH s AS (
        SELECT x.service_key,
               count(*) FILTER (WHERE x.day < v_day) AS before,
               count(*) FILTER (WHERE x.day = v_day) AS today
        FROM public.goal_sales_days(v_month, v_day + 1) x
        WHERE x.employee_id = me.id GROUP BY x.service_key
    ), g AS (
        SELECT t.id, t.service_filter, t.title, t.target_value,
               public.goal_daily_of(t.daily_target, t.target_value, v_month, me.id) AS daily,
               COALESCE(s.before, 0) AS before, COALESCE(s.today, 0) AS today
        FROM public.employee_targets t LEFT JOIN s ON s.service_key = t.service_filter
        WHERE t.employee_id = me.id AND t.metric_key = 'service_count' AND t.period_start = v_month
          AND t.deleted_at IS NULL AND t.status = 'published'
    ), x AS (
        SELECT g.*, GREATEST(0, ceil((g.target_value - g.before) / v_left::numeric)) AS smart FROM g
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', x.id, 'service_key', x.service_filter, 'title', x.title,
               'daily_target', x.daily, 'smart_target', x.smart,
               'done_today', x.today, 'done_month', x.before + x.today, 'target_month', x.target_value,
               'pct', CASE WHEN x.smart > 0 THEN round(x.today * 100.0 / x.smart, 1) ELSE 100 END)
               ORDER BY x.title), '[]'::jsonb)
      INTO v_rows FROM x;
    RETURN jsonb_build_object('day', v_day, 'month', v_month, 'friday', extract(isodow FROM v_day) = 5,
                              'workdays_left', public.goal_workdays(v_day, v_end), 'tasks', v_rows);
END $$;
REVOKE ALL ON FUNCTION public.my_daily_tasks(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_daily_tasks(DATE) TO authenticated;

-- ── 6. Announcements ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.announcements (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind                TEXT NOT NULL DEFAULT 'general' CHECK (kind IN ('urgent', 'package', 'product', 'general')),
    title               TEXT NOT NULL CHECK (btrim(title) <> ''),
    body                TEXT,
    audience            TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'branch', 'role', 'employee')),
    audience_value      TEXT,
    starts_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    ends_at             TIMESTAMPTZ,
    target_service_key  TEXT,
    target_inventory_id UUID REFERENCES public.inventory(id) ON DELETE SET NULL,
    target_qty          NUMERIC CHECK (target_qty IS NULL OR target_qty > 0),
    created_by          UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    archived_at         TIMESTAMPTZ,
    CONSTRAINT announcements_audience_value CHECK ((audience = 'all') = (audience_value IS NULL)),
    CONSTRAINT announcements_period CHECK (ends_at IS NULL OR ends_at > starts_at),
    CONSTRAINT announcements_one_target CHECK (target_service_key IS NULL OR target_inventory_id IS NULL),
    CONSTRAINT announcements_target_qty CHECK ((target_qty IS NULL) = (target_service_key IS NULL AND target_inventory_id IS NULL))
);
CREATE INDEX IF NOT EXISTS announcements_active ON public.announcements (starts_at) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS public.announcement_reads (
    announcement_id UUID NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE,
    employee_id     UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
    read_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (announcement_id, employee_id)
);

-- Is the announcement for this employee (audience only; the time window is checked separately)?
CREATE OR REPLACE FUNCTION public.ann_for(a public.announcements, e public.employees)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT e.id IS NOT NULL AND CASE a.audience
        WHEN 'all' THEN TRUE
        WHEN 'branch' THEN e.branch_id IS NOT NULL AND a.audience_value = e.branch_id::text
        WHEN 'role' THEN a.audience_value = e.role::text
        WHEN 'employee' THEN a.audience_value = e.id::text
        ELSE FALSE END
$$;
CREATE OR REPLACE FUNCTION public.ann_active(a public.announcements)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT a.archived_at IS NULL AND a.starts_at <= now() AND (a.ends_at IS NULL OR a.ends_at > now())
$$;
CREATE OR REPLACE FUNCTION public.ann_is_manager()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.goal_me() me WHERE me.id IS NOT NULL AND me.role::text IN ('Owner', 'Admin'))
$$;
CREATE OR REPLACE FUNCTION public.ann_visible(p_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.ann_is_manager() OR EXISTS (
        SELECT 1 FROM public.announcements a, public.goal_me() me
        WHERE a.id = p_id AND public.ann_active(a) AND public.ann_for(a, me))
$$;
-- The signed-in employee's id (NULL for none), for the read-receipts policy.
CREATE OR REPLACE FUNCTION public.ann_me_id()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT me.id FROM public.goal_me() me
$$;
REVOKE ALL ON FUNCTION public.ann_me_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ann_me_id() TO authenticated;
REVOKE ALL ON FUNCTION public.ann_is_manager() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ann_visible(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ann_is_manager() TO authenticated;
GRANT EXECUTE ON FUNCTION public.ann_visible(UUID) TO authenticated;

-- An employee reads only what is meant for them (and active); Owner/Admin read everything.
-- No direct writes: everything goes through the functions below.
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcement_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.announcements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.announcement_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.announcements TO authenticated;
GRANT SELECT ON public.announcement_reads TO authenticated;
DROP POLICY IF EXISTS announcements_read ON public.announcements;
CREATE POLICY announcements_read ON public.announcements FOR SELECT TO authenticated USING (public.ann_visible(id));
DROP POLICY IF EXISTS announcement_reads_read ON public.announcement_reads;
CREATE POLICY announcement_reads_read ON public.announcement_reads FOR SELECT TO authenticated USING (
    public.ann_is_manager() OR employee_id = public.ann_me_id());

-- Realtime: the card follows new / archived announcements (rows still filtered by the policy).
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'announcements') THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.announcements;
    END IF;
END $$;

-- What the sales goal of an announcement has reached (see the header for the rules).
CREATE OR REPLACE FUNCTION public.ann_progress(a public.announcements)
RETURNS NUMERIC LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_from TIMESTAMPTZ := a.starts_at;
    v_to TIMESTAMPTZ := LEAST(COALESCE(a.ends_at, now()), now());
    v NUMERIC := 0;
BEGIN
    IF a.target_qty IS NULL THEN RETURN NULL; END IF;
    IF a.target_service_key IS NOT NULL THEN
        SELECT count(*) INTO v
        FROM public.inspection_reports r
        CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array'
                                        THEN r.selected_services::jsonb -> 0 -> 'services' -> a.target_service_key END AS val) s
        LEFT JOIN public.service_credits c ON c.report_id = r.id AND c.service_key = a.target_service_key
        LEFT JOIN public.employees e ON e.id = COALESCE(c.employee_id, r.opened_by, r.receptionist_id)
        WHERE r.status::text = 'تم الانتهاء'
          AND COALESCE(r.completed_at, r.created_at) >= v_from AND COALESCE(r.completed_at, r.created_at) < v_to
          AND jsonb_typeof(s.val) = 'object' AND public.goal_num(s.val ->> 'price') > 0
          AND CASE a.audience
                WHEN 'all' THEN TRUE
                WHEN 'branch' THEN r.branch_id::text = a.audience_value
                WHEN 'role' THEN e.role::text = a.audience_value
                WHEN 'employee' THEN e.id::text = a.audience_value
                ELSE FALSE END;
        RETURN v;
    END IF;
    -- A stock item: direct-sale lines, stock-linked service fields and stock lines of finished orders.
    WITH r AS (
        SELECT r.id, r.branch_id, COALESCE(r.opened_by, r.receptionist_id) AS emp,
               CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb -> 0
                    WHEN jsonb_typeof(r.selected_services::jsonb) = 'object' THEN r.selected_services::jsonb END AS svc
        FROM public.inspection_reports r
        WHERE r.status::text = 'تم الانتهاء'
          AND COALESCE(r.completed_at, r.created_at) >= v_from AND COALESCE(r.completed_at, r.created_at) < v_to
    ), scoped AS (
        SELECT r.* FROM r LEFT JOIN public.employees e ON e.id = r.emp
        WHERE CASE a.audience
                WHEN 'all' THEN TRUE
                WHEN 'branch' THEN r.branch_id::text = a.audience_value
                WHEN 'role' THEN e.role::text = a.audience_value
                WHEN 'employee' THEN r.emp::text = a.audience_value
                ELSE FALSE END
    ), lines AS (
        SELECT COALESCE(NULLIF(public.goal_num(p ->> 'qty'), 0), 1) AS qty
        FROM scoped, jsonb_array_elements(CASE WHEN jsonb_typeof(scoped.svc -> 'products') = 'array' THEN scoped.svc -> 'products' ELSE '[]'::jsonb END) p
        WHERE p ->> 'inventory_id' = a.target_inventory_id::text
        UNION ALL
        SELECT COALESCE(NULLIF(public.goal_num(CASE WHEN st.key LIKE 'prod\_%' THEN sv.val -> 'details' ->> ('qty_' || substr(st.key, 6))
                                                    ELSE COALESCE(sv.val -> 'details' ->> 'qty', sv.val -> 'details' ->> 'liters') END), 0), 1)
        FROM scoped,
             jsonb_each(CASE WHEN jsonb_typeof(scoped.svc -> 'services') = 'object' THEN scoped.svc -> 'services' ELSE '{}'::jsonb END) sv(key, val),
             jsonb_each(CASE WHEN jsonb_typeof(sv.val -> 'stock') = 'object' THEN sv.val -> 'stock' ELSE '{}'::jsonb END) st(key, val)
        WHERE jsonb_typeof(st.val) = 'object' AND st.val ->> 'inventory_id' = a.target_inventory_id::text
        UNION ALL
        SELECT COALESCE(NULLIF(public.goal_num(cs -> 'stock' ->> 'qty'), 0), 1)
        FROM scoped, jsonb_array_elements(CASE WHEN jsonb_typeof(scoped.svc -> 'customServices') = 'array' THEN scoped.svc -> 'customServices' ELSE '[]'::jsonb END) cs
        WHERE cs -> 'stock' ->> 'inventory_id' = a.target_inventory_id::text
    )
    SELECT COALESCE(sum(qty), 0) INTO v FROM lines;
    RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.ann_progress(public.announcements) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ann_json(a public.announcements)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT jsonb_build_object(
        'id', a.id, 'kind', a.kind, 'title', a.title, 'body', a.body,
        'audience', a.audience, 'audience_value', a.audience_value,
        'audience_label', CASE a.audience
            WHEN 'all' THEN 'الكل'
            WHEN 'branch' THEN COALESCE((SELECT b.name FROM public.branches b WHERE b.id::text = a.audience_value), 'فرع')
            WHEN 'role' THEN CASE a.audience_value WHEN 'Receptionist' THEN 'الاستقبال' WHEN 'Supervisor' THEN 'المشرفين'
                                 WHEN 'Technician' THEN 'الفنيين' WHEN 'BranchManager' THEN 'مدراء الفروع' ELSE a.audience_value END
            WHEN 'employee' THEN COALESCE((SELECT e.name FROM public.employees e WHERE e.id::text = a.audience_value), 'موظف') END,
        'starts_at', a.starts_at, 'ends_at', a.ends_at, 'created_at', a.created_at, 'archived_at', a.archived_at,
        'active', public.ann_active(a),
        'target_service_key', a.target_service_key, 'target_inventory_id', a.target_inventory_id,
        'target_name', CASE WHEN a.target_service_key IS NOT NULL THEN public.goal_service_name(a.target_service_key)
                            WHEN a.target_inventory_id IS NOT NULL THEN (SELECT i.name FROM public.inventory i WHERE i.id = a.target_inventory_id) END,
        'target_qty', a.target_qty, 'progress', public.ann_progress(a),
        'created_by', (SELECT e.name FROM public.employees e WHERE e.id = a.created_by))
$$;
REVOKE ALL ON FUNCTION public.ann_json(public.announcements) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.announcement_create(
    p_kind TEXT, p_title TEXT, p_body TEXT, p_audience TEXT, p_audience_value TEXT,
    p_starts_at TIMESTAMPTZ, p_ends_at TIMESTAMPTZ,
    p_target_service_key TEXT DEFAULT NULL, p_target_inventory_id UUID DEFAULT NULL, p_target_qty NUMERIC DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    a public.announcements%ROWTYPE;
    v_aud TEXT := COALESCE(NULLIF(btrim(p_audience), ''), 'all');
    v_val TEXT := NULLIF(btrim(COALESCE(p_audience_value, '')), '');
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL OR me.role::text NOT IN ('Owner', 'Admin') THEN
        RAISE EXCEPTION 'التبليغات للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NULLIF(btrim(COALESCE(p_title, '')), '') IS NULL THEN
        RAISE EXCEPTION 'اكتب عنوان التبليغ.' USING ERRCODE = 'check_violation';
    END IF;
    IF v_aud = 'all' THEN v_val := NULL;
    ELSIF v_val IS NULL THEN
        RAISE EXCEPTION 'اختر لمين التبليغ.' USING ERRCODE = 'check_violation';
    END IF;
    IF v_aud = 'branch' AND NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id::text = v_val) THEN
        RAISE EXCEPTION 'الفرع غير موجود.' USING ERRCODE = 'check_violation';
    END IF;
    IF v_aud = 'employee' AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id::text = v_val AND e.archived_at IS NULL) THEN
        RAISE EXCEPTION 'الموظف غير موجود.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_ends_at IS NOT NULL AND p_ends_at <= COALESCE(p_starts_at, now()) THEN
        RAISE EXCEPTION 'تاريخ النهاية لازم يكون بعد البداية.' USING ERRCODE = 'check_violation';
    END IF;
    IF NULLIF(btrim(COALESCE(p_target_service_key, '')), '') IS NOT NULL AND p_target_inventory_id IS NOT NULL THEN
        RAISE EXCEPTION 'هدف البيع يا خدمة يا منتج، مو الاثنين.' USING ERRCODE = 'check_violation';
    END IF;
    IF (NULLIF(btrim(COALESCE(p_target_service_key, '')), '') IS NOT NULL OR p_target_inventory_id IS NOT NULL)
       AND (p_target_qty IS NULL OR p_target_qty <= 0) THEN
        RAISE EXCEPTION 'اكتب كمية هدف البيع.' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.announcements (kind, title, body, audience, audience_value, starts_at, ends_at,
                                      target_service_key, target_inventory_id, target_qty, created_by)
    VALUES (COALESCE(NULLIF(p_kind, ''), 'general'), btrim(p_title), NULLIF(btrim(COALESCE(p_body, '')), ''), v_aud, v_val,
            COALESCE(p_starts_at, now()), p_ends_at,
            NULLIF(btrim(COALESCE(p_target_service_key, '')), ''), p_target_inventory_id,
            CASE WHEN NULLIF(btrim(COALESCE(p_target_service_key, '')), '') IS NOT NULL OR p_target_inventory_id IS NOT NULL THEN p_target_qty END,
            me.id)
    RETURNING * INTO a;
    RETURN public.ann_json(a);
END $$;

CREATE OR REPLACE FUNCTION public.announcement_archive(p_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.ann_is_manager() THEN
        RAISE EXCEPTION 'التبليغات للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE public.announcements SET archived_at = now() WHERE id = p_id AND archived_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'التبليغ غير موجود أو مؤرشف من قبل.' USING ERRCODE = 'no_data_found';
    END IF;
END $$;

-- The employee's active announcements: urgent first, then newest; read or not; progress.
CREATE OR REPLACE FUNCTION public.my_announcements()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL THEN RETURN '[]'::jsonb; END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(public.ann_json(a) || jsonb_build_object('read_at', r.read_at)
                         ORDER BY (a.kind = 'urgent') DESC, a.starts_at DESC)
        FROM public.announcements a
        LEFT JOIN public.announcement_reads r ON r.announcement_id = a.id AND r.employee_id = me.id
        WHERE public.ann_active(a) AND public.ann_for(a, me)), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.announcement_mark_read(p_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    a public.announcements%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO a FROM public.announcements WHERE id = p_id;
    IF NOT FOUND OR NOT public.ann_for(a, me) THEN
        RAISE EXCEPTION 'التبليغ غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    INSERT INTO public.announcement_reads (announcement_id, employee_id) VALUES (p_id, me.id)
    ON CONFLICT (announcement_id, employee_id) DO NOTHING;
END $$;

-- Everyone the announcement is for (active employees), read or not (Owner/Admin).
CREATE OR REPLACE FUNCTION public.announcement_readers(p_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a public.announcements%ROWTYPE;
BEGIN
    IF NOT public.ann_is_manager() THEN
        RAISE EXCEPTION 'التبليغات للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO a FROM public.announcements WHERE id = p_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'التبليغ غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('employee_id', e.id, 'name', e.name, 'role', e.role::text,
                                            'branch', b.name, 'read_at', r.read_at)
                         ORDER BY r.read_at IS NULL DESC, e.name)
        FROM public.employees e
        LEFT JOIN public.branches b ON b.id = e.branch_id
        LEFT JOIN public.announcement_reads r ON r.announcement_id = a.id AND r.employee_id = e.id
        WHERE e.archived_at IS NULL AND public.ann_for(a, e)), '[]'::jsonb);
END $$;

-- Every announcement with how many it is for and how many read it (Owner/Admin).
CREATE OR REPLACE FUNCTION public.announcements_list(p_include_archived BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.ann_is_manager() THEN
        RAISE EXCEPTION 'التبليغات للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(public.ann_json(a) || jsonb_build_object(
                   'audience_count', (SELECT count(*) FROM public.employees e WHERE e.archived_at IS NULL AND public.ann_for(a, e)),
                   'read_count', (SELECT count(*) FROM public.announcement_reads r JOIN public.employees e ON e.id = r.employee_id
                                   WHERE r.announcement_id = a.id AND e.archived_at IS NULL AND public.ann_for(a, e)))
                         ORDER BY a.archived_at IS NOT NULL, a.created_at DESC)
        FROM public.announcements a
        WHERE p_include_archived OR a.archived_at IS NULL), '[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION public.announcement_create(TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.announcement_archive(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.my_announcements() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.announcement_mark_read(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.announcement_readers(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.announcements_list(BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.announcement_create(TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.announcement_archive(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_announcements() TO authenticated;
GRANT EXECUTE ON FUNCTION public.announcement_mark_read(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.announcement_readers(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.announcements_list(BOOLEAN) TO authenticated;

NOTIFY pgrst, 'reload schema';
