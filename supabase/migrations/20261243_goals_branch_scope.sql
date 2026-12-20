-- 20261243_goals_branch_scope: a task can be on the whole branch (scope='branch').
-- Its count is every sale of that service in the branch, and every employee of the branch sees the same target and progress.
-- Additive: the default stays 'employee', so nothing changes for the other tasks.

ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'employee';
DO $c$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_targets_scope_check') THEN
        ALTER TABLE public.employee_targets ADD CONSTRAINT employee_targets_scope_check CHECK (scope IN ('employee', 'branch'));
    END IF;
END $c$;
GRANT SELECT (scope) ON public.employee_targets TO authenticated;

CREATE OR REPLACE FUNCTION public.goal_month_of(p_employee UUID, p_month DATE, p_published_only BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $f$
DECLARE
    v_month DATE := date_trunc('month', p_month)::date;
    v_next DATE := (date_trunc('month', p_month) + interval '1 month')::date;
    v_end DATE := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_start DATE := GREATEST(date_trunc('month', p_month)::date, public.goal_joined(p_employee));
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
    ), done_b AS (
        SELECT s.branch_id, s.service_key, count(*) AS n FROM public.goal_sales_days(v_month, v_next) s
        GROUP BY s.branch_id, s.service_key
    ), g0 AS (
        SELECT t.*,
               COALESCE(CASE WHEN t.scope = 'branch' THEN db.n ELSE done.n END, 0) AS achieved,
               public.goal_daily_of(t.daily_target, t.target_value, v_month, p_employee) AS daily
        FROM public.employee_targets t
        LEFT JOIN done ON done.service_key = t.service_filter
        LEFT JOIN done_b db ON db.service_key = t.service_filter AND db.branch_id IS NOT DISTINCT FROM t.branch_id
        WHERE t.employee_id = p_employee AND t.metric_key = 'service_count' AND t.period_start = v_month
          AND t.deleted_at IS NULL AND (NOT p_published_only OR t.status = 'published')
    ), g AS (
        SELECT g0.*, LEAST(g0.target_value, round(COALESCE(g0.daily, 0) * v_elapsed, 1)) AS expected FROM g0
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', g.id, 'service_key', g.service_filter, 'title', g.title, 'status', g.status, 'scope', g.scope,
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
END $f$;
REVOKE ALL ON FUNCTION public.goal_month_of(UUID, DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.my_goals(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $f$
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
                    'id', x ->> 'id', 'service_key', x ->> 'service_key', 'title', x ->> 'title', 'scope', x ->> 'scope',
                    'target', x -> 'target', 'achieved', x -> 'achieved', 'pct', x -> 'pct', 'reached', x -> 'reached',
                    'daily_target', x -> 'daily_target', 'expected', x -> 'expected', 'actual', x -> 'actual',
                    'quarter_marks', x -> 'quarter_marks',
                    'bonus', CASE WHEN (x ->> 'bonus_visible')::boolean THEN x -> 'bonus_amount' ELSE NULL END,
                    'hidden', NOT (x ->> 'bonus_visible')::boolean))
                   FROM jsonb_array_elements(m -> 'goals') x), '[]'::jsonb));
END $f$;
REVOKE ALL ON FUNCTION public.my_goals(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_goals(DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.my_daily_tasks(p_day DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $f$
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
    v_left := GREATEST(1, public.goal_workdays(v_day, v_end));
    WITH sales AS (
        SELECT * FROM public.goal_sales_days(v_month, v_day + 1)
    ), s_emp AS (
        SELECT x.service_key,
               count(*) FILTER (WHERE x.day < v_day) AS before,
               count(*) FILTER (WHERE x.day = v_day) AS today
        FROM sales x WHERE x.employee_id = me.id GROUP BY x.service_key
    ), s_br AS (
        SELECT x.branch_id, x.service_key,
               count(*) FILTER (WHERE x.day < v_day) AS before,
               count(*) FILTER (WHERE x.day = v_day) AS today
        FROM sales x GROUP BY x.branch_id, x.service_key
    ), g AS (
        SELECT t.id, t.service_filter, t.title, t.target_value, t.scope,
               public.goal_daily_of(t.daily_target, t.target_value, v_month, me.id) AS daily,
               COALESCE(CASE WHEN t.scope = 'branch' THEN sb.before ELSE se.before END, 0) AS before,
               COALESCE(CASE WHEN t.scope = 'branch' THEN sb.today ELSE se.today END, 0) AS today
        FROM public.employee_targets t
        LEFT JOIN s_emp se ON se.service_key = t.service_filter
        LEFT JOIN s_br sb ON sb.service_key = t.service_filter AND sb.branch_id IS NOT DISTINCT FROM t.branch_id
        WHERE t.employee_id = me.id AND t.metric_key = 'service_count' AND t.period_start = v_month
          AND t.deleted_at IS NULL AND t.status = 'published'
    ), x AS (
        SELECT g.*, GREATEST(0, ceil((g.target_value - g.before) / v_left::numeric)) AS smart FROM g
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', x.id, 'service_key', x.service_filter, 'title', x.title, 'scope', x.scope,
               'daily_target', x.daily, 'smart_target', x.smart,
               'done_today', x.today, 'done_month', x.before + x.today, 'target_month', x.target_value,
               'pct', CASE WHEN x.smart > 0 THEN round(x.today * 100.0 / x.smart, 1) ELSE 100 END)
               ORDER BY x.title), '[]'::jsonb)
      INTO v_rows FROM x;
    RETURN jsonb_build_object('day', v_day, 'month', v_month, 'friday', extract(isodow FROM v_day) = 5,
                              'workdays_left', public.goal_workdays(v_day, v_end), 'tasks', v_rows);
END $f$;
REVOKE ALL ON FUNCTION public.my_daily_tasks(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_daily_tasks(DATE) TO authenticated;

NOTIFY pgrst, 'reload schema';
