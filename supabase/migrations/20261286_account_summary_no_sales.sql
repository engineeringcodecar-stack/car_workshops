-- 20261286_account_summary_no_sales
-- Owner, 2026-12-23: «مجموع مبيعات الموظف ما تطلعله، المفروض فقط للإدارة، هو ما يشوف بيانات مالية».
-- my_account_summary («حسابي ← ملخص الشهر») gave every employee their sales total. It now gives it only to
-- Owner/Admin or an account with «يشوف المبالغ والإيرادات» (reports.amounts); everyone else gets sales = null and the
-- tile is not shown. Everything else unchanged (their own bonus stays).
CREATE OR REPLACE FUNCTION public.my_account_summary(p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    me public.employees%ROWTYPE;
    v_month DATE := date_trunc('month', COALESCE(p_month, now()::date))::date;
    v_next DATE := (date_trunc('month', COALESCE(p_month, now()::date)) + interval '1 month')::date;
    m JSONB;
    v_services INTEGER;
    a RECORD;
    v_hidden BOOLEAN;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    m := public.goal_month_of(me.id, v_month, TRUE);
    SELECT count(*) INTO v_services FROM public.goal_sales(v_month, v_next) s WHERE s.employee_id = me.id;
    IF to_regprocedure('public.att_totals(uuid,date,date)') IS NOT NULL THEN
        EXECUTE 'SELECT * FROM public.att_totals($1, $2, $3)' INTO a USING me.id, v_month, (v_next - 1);
    END IF;
    SELECT bool_or(NOT (x ->> 'bonus_visible')::boolean) INTO v_hidden
      FROM jsonb_array_elements(m -> 'goals') x WHERE (x ->> 'reached')::boolean;
    RETURN jsonb_build_object(
        'month', v_month,
        'orders', m -> 'orders',
        'services', v_services,
        'sales', CASE WHEN me.role::text IN ('Owner', 'Admin') OR 'reports.amounts' = ANY (COALESCE(me.permissions, '{}')) THEN m -> 'net_total' END,
        'discount_pct', m -> 'discount_pct', 'discount_limit', 5, 'bonus_cancelled', m -> 'bonus_cancelled',
        'discount_from', m -> 'discount_from',
        'attendance_hours', COALESCE(a.hours, 0), 'attendance_amount', COALESCE(a.amount, 0), 'attendance_days', COALESCE(a.days, 0),
        'goals_total', jsonb_array_length(m -> 'goals'),
        'goals_reached', (SELECT count(*) FROM jsonb_array_elements(m -> 'goals') x WHERE (x ->> 'reached')::boolean),
        'bonus_hidden', COALESCE(v_hidden, FALSE),
        'bonus', CASE WHEN COALESCE(v_hidden, FALSE) THEN NULL ELSE m -> 'bonus_due' END);
END $function$;
