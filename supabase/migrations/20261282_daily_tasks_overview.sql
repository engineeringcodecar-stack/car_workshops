-- 20261282_daily_tasks_overview
-- Owner, 2026-12-23: «مهيمن ممكن يتابع المهام اليومية للافرع، ما جاي تظهر بحساب المالك المهام اليومية».
-- «مهام اليوم» was only ever the signed-in employee's own (my_daily_tasks). daily_tasks_overview(p_day, p_branch)
-- gives the same figures for every employee with published service targets this month, by branch:
-- Owner/Admin every branch (or the one passed), a branch manager their own branch. Read only; same arithmetic
-- as my_daily_tasks (daily_target from goal_daily_of, done today, month to date, a «هدف الفرع» task counts the branch).

CREATE OR REPLACE FUNCTION public.daily_tasks_overview(p_day date DEFAULT NULL, p_branch uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
    me public.employees%ROWTYPE;
    v_day DATE := COALESCE(p_day, public.goal_today());
    v_month DATE := date_trunc('month', COALESCE(p_day, public.goal_today()))::date;
    v_end DATE := (date_trunc('month', COALESCE(p_day, public.goal_today())) + interval '1 month - 1 day')::date;
    v_branch UUID := p_branch;
    v_rows JSONB;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL OR me.role::text NOT IN ('Owner', 'Admin', 'BranchManager') THEN
        RAISE EXCEPTION 'متابعة مهام الأفرع للمالك والمدير ومدير الفرع.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF me.role::text = 'BranchManager' THEN v_branch := me.branch_id; END IF;
    WITH sales AS (
        SELECT * FROM public.goal_sales_days(v_month, v_day + 1)
    ), s_emp AS (
        SELECT x.employee_id, x.service_key,
               count(*) FILTER (WHERE x.day < v_day) AS before,
               count(*) FILTER (WHERE x.day = v_day) AS today
        FROM sales x GROUP BY 1, 2
    ), s_br AS (
        SELECT x.branch_id, x.service_key,
               count(*) FILTER (WHERE x.day < v_day) AS before,
               count(*) FILTER (WHERE x.day = v_day) AS today
        FROM sales x GROUP BY 1, 2
    ), g AS (
        SELECT t.employee_id, e.name AS employee_name, COALESCE(t.branch_id, e.branch_id) AS branch_id,
               t.id, t.service_filter, t.title, t.target_value, t.scope,
               public.goal_daily_of(t.daily_target, t.target_value, v_month, t.employee_id) AS daily,
               COALESCE(CASE WHEN t.scope = 'branch' THEN sb.before ELSE se.before END, 0) AS before,
               COALESCE(CASE WHEN t.scope = 'branch' THEN sb.today ELSE se.today END, 0) AS today
        FROM public.employee_targets t
        JOIN public.employees e ON e.id = t.employee_id AND e.archived_at IS NULL
        LEFT JOIN s_emp se ON se.employee_id = t.employee_id AND se.service_key = t.service_filter
        LEFT JOIN s_br sb ON sb.service_key = t.service_filter AND sb.branch_id IS NOT DISTINCT FROM t.branch_id
        WHERE t.metric_key = 'service_count' AND t.period_start = v_month
          AND t.deleted_at IS NULL AND t.status = 'published'
          AND (v_branch IS NULL OR COALESCE(t.branch_id, e.branch_id) = v_branch)
    ), emp AS (
        SELECT g.employee_id, g.employee_name, g.branch_id,
               jsonb_agg(jsonb_build_object(
                   'id', g.id, 'service_key', g.service_filter, 'title', g.title, 'scope', g.scope,
                   'daily_target', g.daily, 'done_today', g.today, 'done_month', g.before + g.today, 'target_month', g.target_value)
                   ORDER BY g.title) AS tasks,
               count(*) FILTER (WHERE g.daily > 0) AS n,
               count(*) FILTER (WHERE g.daily > 0 AND g.today >= g.daily) AS done
        FROM g GROUP BY 1, 2, 3
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'employee_id', emp.employee_id, 'name', emp.employee_name, 'branch_id', emp.branch_id, 'branch_name', b.name,
               'tasks', emp.tasks, 'n', emp.n, 'done', emp.done)
               ORDER BY b.name, emp.employee_name), '[]'::jsonb)
      INTO v_rows
    FROM emp LEFT JOIN public.branches b ON b.id = emp.branch_id;
    RETURN jsonb_build_object('day', v_day, 'month', v_month, 'workdays_left', public.goal_workdays(v_day, v_end), 'employees', v_rows);
END $function$;
REVOKE ALL ON FUNCTION public.daily_tasks_overview(date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.daily_tasks_overview(date, uuid) TO authenticated;
