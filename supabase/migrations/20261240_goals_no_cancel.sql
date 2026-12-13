-- 20261240_goals_no_cancel
-- The owner dropped the rule «discount above 5% cancels the month's bonuses»: a bonus is earned for
-- every published goal that is reached, whatever the discount.
--
-- Only goal_month_of changes (last defined in 20261238): the v_cancel check is gone, so bonus_earned
-- and bonus_due are no longer zeroed by the discount. Everything else is as in 20261238:
--   * discount_pct is still computed and returned (shown for information).
--   * bonus_cancelled stays in the JSON, always FALSE, so older screens keep working.
--   * discount_limit stays 5 in the JSON (unused by the UI now).
-- my_goals, goals_overview and my_account_summary read bonus_cancelled / bonus_due from
-- goal_month_of, so they follow without being redefined.
--
-- Not applied by Claude: to be reviewed and applied by the owner.

CREATE OR REPLACE FUNCTION public.goal_month_of(p_employee UUID, p_month DATE, p_published_only BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_month DATE := date_trunc('month', p_month)::date;
    v_next DATE := (date_trunc('month', p_month) + interval '1 month')::date;
    d RECORD;
    v_goals JSONB;
    v_due NUMERIC;
BEGIN
    SELECT * INTO d FROM public.goal_discounts(v_month, v_next) x WHERE x.employee_id = p_employee;
    WITH done AS (
        SELECT s.service_key, count(*) AS n FROM public.goal_sales(v_month, v_next) s
        WHERE s.employee_id = p_employee GROUP BY s.service_key
    ), g AS (
        SELECT t.*, COALESCE(done.n, 0) AS achieved
        FROM public.employee_targets t LEFT JOIN done ON done.service_key = t.service_filter
        WHERE t.employee_id = p_employee AND t.metric_key = 'service_count' AND t.period_start = v_month
          AND t.deleted_at IS NULL AND (NOT p_published_only OR t.status = 'published')
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', g.id, 'service_key', g.service_filter, 'title', g.title, 'status', g.status,
               'base_avg', g.base_avg, 'growth_pct', g.growth_pct,
               'target', g.target_value, 'achieved', g.achieved,
               'pct', CASE WHEN g.target_value > 0 THEN round(g.achieved * 100.0 / g.target_value, 1) ELSE 0 END,
               'reached', g.achieved >= g.target_value,
               'month_share', g.month_share, 'new_staff', g.growth_pct = 0,
               'bonus_amount', g.bonus_amount, 'bonus_visible', COALESCE(g.bonus_visible, FALSE),
               'bonus_earned', CASE WHEN g.status = 'published' AND g.achieved >= g.target_value
                                    THEN COALESCE(g.bonus_amount, 0) ELSE 0 END)
               ORDER BY g.title), '[]'::jsonb),
           COALESCE(sum(CASE WHEN g.status = 'published' AND g.achieved >= g.target_value
                             THEN COALESCE(g.bonus_amount, 0) ELSE 0 END), 0)
      INTO v_goals, v_due
      FROM g;
    RETURN jsonb_build_object(
        'month', v_month,
        'orders', COALESCE(d.orders, 0),
        'discount', COALESCE(d.discount, 0), 'grand_total', COALESCE(d.grand_total, 0), 'net_total', COALESCE(d.net_total, 0),
        'discount_pct', COALESCE(d.pct, 0), 'discount_limit', 5, 'bonus_cancelled', FALSE,
        'discount_from', public.goal_discount_from(),
        'goals', v_goals, 'bonus_due', v_due);
END $$;
REVOKE ALL ON FUNCTION public.goal_month_of(UUID, DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;
