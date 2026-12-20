-- 20261244_goal_workdays_all_days: the branches work on Fridays (13-15% of sales), so every day counts.
-- my_daily_tasks no longer reports Friday as a day off (the UI showed «اليوم جمعة، عطلة»).
CREATE OR REPLACE FUNCTION public.goal_workdays(p_from DATE, p_to DATE)
RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $f$
    SELECT CASE WHEN p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN 0 ELSE (p_to - p_from) + 1 END
$f$;
GRANT EXECUTE ON FUNCTION public.goal_workdays(DATE, DATE) TO authenticated;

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
    RETURN jsonb_build_object('day', v_day, 'month', v_month, 'friday', FALSE,
                              'workdays_left', public.goal_workdays(v_day, v_end), 'tasks', v_rows);
END $f$;
REVOKE ALL ON FUNCTION public.my_daily_tasks(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_daily_tasks(DATE) TO authenticated;

NOTIFY pgrst, 'reload schema';
