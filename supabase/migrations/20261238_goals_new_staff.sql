-- «أهدافي»: goals for new and recent staff, and for someone joining mid-month. Additive; safe to run twice.
-- Needs 20261237_goals_bonus.sql (goals_generate and goal_month_of, redefined here) and
-- 20261235_geo_attendance.sql (employees.attendance_exempt).
--
-- goals_generate(p_month), for every active Receptionist/Supervisor who is not attendance_exempt and
-- joined (employees.created_at, Baghdad day) by the last day of p_month:
--   Full months = how many of the 3 months before p_month they were employed from the 1st.
--   Regular: 1-3 full months and at least one sold service in them. avg = services sold in the full
--     months ÷ full months (not ÷ 3); goal = ceil(avg × 1.3), at least 1; growth_pct 30.
--   New: no full month, or nothing sold in the full months. Each service gets the average of the
--     regular colleagues' avg (same branch and role, in this same run); with no regular colleague in
--     that branch and role, of the same role in every branch. goal = ceil(that), at least 1, no growth;
--     base_avg = the colleagues' average, growth_pct = 0 (the «موظف جديد» mark).
--   Joined inside p_month: goal = ceil(goal × days from joining to month end ÷ days in month), at
--     least 1; month_share keeps that fraction (NULL for a whole month) for the «جزء من الشهر» mark.
-- Running it again: drafts are refreshed as before, and published goals stay. An employee who already
-- has a published goal that month gets no new drafts; one without (a new joiner) gets their drafts.

ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS month_share NUMERIC;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_targets_month_share_check') THEN
        ALTER TABLE public.employee_targets ADD CONSTRAINT employee_targets_month_share_check
            CHECK (month_share IS NULL OR (month_share > 0 AND month_share <= 1));
    END IF;
END $$;
GRANT SELECT (month_share) ON public.employee_targets TO authenticated;

CREATE OR REPLACE FUNCTION public.goals_generate(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_month DATE := date_trunc('month', p_month)::date;
    v_end DATE := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_from DATE := (date_trunc('month', p_month) - interval '3 months')::date;
    v_g RECORD;
    t public.employee_targets%ROWTYPE;
    n_new INTEGER := 0; n_upd INTEGER := 0; n_kept INTEGER := 0; n_del INTEGER := 0; n_skip INTEGER := 0; n_staff INTEGER := 0;
BEGIN
    me := public.goal_require_manager();
    IF p_month IS NULL THEN
        RAISE EXCEPTION 'حدد الشهر.' USING ERRCODE = 'check_violation';
    END IF;

    CREATE TEMP TABLE IF NOT EXISTS goal_gen2_tmp (
        employee_id UUID, branch_id UUID, service_key TEXT, avg NUMERIC, target NUMERIC, growth NUMERIC, share NUMERIC
    ) ON COMMIT DROP;
    TRUNCATE goal_gen2_tmp;

    WITH staff AS (
        SELECT e.id, e.branch_id, e.role::text AS role,
               COALESCE((e.created_at AT TIME ZONE 'Asia/Baghdad')::date, DATE '1900-01-01') AS joined
        FROM public.employees e
        WHERE e.archived_at IS NULL AND e.role::text IN ('Receptionist', 'Supervisor')
          AND NOT COALESCE(e.attendance_exempt, FALSE)
          AND COALESCE((e.created_at AT TIME ZONE 'Asia/Baghdad')::date, DATE '1900-01-01') <= v_end
    ), st AS (
        SELECT s.*,
               (SELECT count(*) FROM generate_series(v_from, (v_month - interval '1 month')::date, interval '1 month') m
                 WHERE s.joined <= m::date)::int AS full_m,
               CASE WHEN s.joined > v_month THEN (v_end - s.joined + 1)::numeric / (v_end - v_month + 1) ELSE 1 END AS share
        FROM staff s
    ), regular AS (
        SELECT st.id, st.branch_id, st.role, st.share, sa.service_key, count(*)::numeric / st.full_m AS avg
        FROM st JOIN public.goal_sales(v_from, v_month) sa ON sa.employee_id = st.id
        WHERE st.full_m > 0 AND sa.service_key <> 'workshopNotes'
          AND sa.month >= (v_month - make_interval(months => st.full_m))::date
        GROUP BY st.id, st.branch_id, st.role, st.share, sa.service_key, st.full_m
    ), newbie AS (
        SELECT st.* FROM st WHERE NOT EXISTS (SELECT 1 FROM regular r WHERE r.id = st.id)
    ), peer AS (
        -- colleagues in the same branch and role when there are any, else the same role everywhere
        SELECT n.id, n.branch_id, n.share, r.service_key, avg(r.avg) AS avg
        FROM newbie n JOIN regular r ON r.role = n.role
         AND (r.branch_id IS NOT DISTINCT FROM n.branch_id
              OR NOT EXISTS (SELECT 1 FROM regular r2 WHERE r2.role = n.role AND r2.branch_id IS NOT DISTINCT FROM n.branch_id))
        GROUP BY n.id, n.branch_id, n.share, r.service_key
    )
    INSERT INTO goal_gen2_tmp
        SELECT id, branch_id, service_key, round(avg, 2),
               GREATEST(1, ceil(GREATEST(1, ceil(avg * 1.3)) * share)), 30, NULLIF(round(share, 4), 1)
        FROM regular
        UNION ALL
        SELECT id, branch_id, service_key, round(avg, 2),
               GREATEST(1, ceil(GREATEST(1, ceil(avg)) * share)), 0, NULLIF(round(share, 4), 1)
        FROM peer;

    SELECT count(DISTINCT employee_id) INTO n_staff FROM goal_gen2_tmp WHERE growth = 0;

    FOR v_g IN SELECT * FROM goal_gen2_tmp LOOP
        SELECT * INTO t FROM public.employee_targets
         WHERE employee_id = v_g.employee_id AND metric_key = 'service_count' AND service_filter = v_g.service_key
           AND period_start = v_month AND deleted_at IS NULL;
        IF NOT FOUND THEN
            -- After publishing, only someone with nothing published this month gets new drafts.
            IF EXISTS (SELECT 1 FROM public.employee_targets x
                        WHERE x.employee_id = v_g.employee_id AND x.metric_key = 'service_count' AND x.period_start = v_month
                          AND x.status = 'published' AND x.deleted_at IS NULL) THEN
                n_skip := n_skip + 1;
                CONTINUE;
            END IF;
            INSERT INTO public.employee_targets (employee_id, metric_key, title, target_value, unit, period_start, period_end,
                                                 branch_id, service_filter, created_by, base_avg, growth_pct, month_share, status)
            VALUES (v_g.employee_id, 'service_count', public.goal_service_name(v_g.service_key), v_g.target, 'خدمة', v_month, v_end,
                    v_g.branch_id, v_g.service_key, me.id, v_g.avg, v_g.growth, v_g.share, 'draft');
            n_new := n_new + 1;
        ELSIF t.status = 'published' THEN
            n_kept := n_kept + 1;
        ELSE
            UPDATE public.employee_targets SET base_avg = v_g.avg, growth_pct = v_g.growth, target_value = v_g.target,
                   month_share = v_g.share, title = public.goal_service_name(v_g.service_key), branch_id = v_g.branch_id
             WHERE id = t.id;
            n_upd := n_upd + 1;
        END IF;
    END LOOP;

    DELETE FROM public.employee_targets x
     WHERE x.metric_key = 'service_count' AND x.period_start = v_month AND x.status = 'draft' AND x.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM goal_gen2_tmp gt WHERE gt.employee_id = x.employee_id AND gt.service_key = x.service_filter);
    GET DIAGNOSTICS n_del = ROW_COUNT;

    RETURN jsonb_build_object('created', n_new, 'updated', n_upd, 'published_kept', n_kept, 'removed_drafts', n_del,
                              'skipped', n_skip, 'new_staff', n_staff);
END $$;
REVOKE ALL ON FUNCTION public.goals_generate(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_generate(DATE) TO authenticated;

-- goal_month_of as in 20261237, plus month_share and new_staff on each goal.
CREATE OR REPLACE FUNCTION public.goal_month_of(p_employee UUID, p_month DATE, p_published_only BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_month DATE := date_trunc('month', p_month)::date;
    v_next DATE := (date_trunc('month', p_month) + interval '1 month')::date;
    d RECORD;
    v_cancel BOOLEAN;
    v_goals JSONB;
    v_due NUMERIC;
BEGIN
    SELECT * INTO d FROM public.goal_discounts(v_month, v_next) x WHERE x.employee_id = p_employee;
    v_cancel := COALESCE(d.pct, 0) > 5;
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
               'bonus_earned', CASE WHEN g.status = 'published' AND g.achieved >= g.target_value AND NOT v_cancel
                                    THEN COALESCE(g.bonus_amount, 0) ELSE 0 END)
               ORDER BY g.title), '[]'::jsonb),
           COALESCE(sum(CASE WHEN g.status = 'published' AND g.achieved >= g.target_value AND NOT v_cancel
                             THEN COALESCE(g.bonus_amount, 0) ELSE 0 END), 0)
      INTO v_goals, v_due
      FROM g;
    RETURN jsonb_build_object(
        'month', v_month,
        'orders', COALESCE(d.orders, 0),
        'discount', COALESCE(d.discount, 0), 'grand_total', COALESCE(d.grand_total, 0), 'net_total', COALESCE(d.net_total, 0),
        'discount_pct', COALESCE(d.pct, 0), 'discount_limit', 5, 'bonus_cancelled', v_cancel,
        'discount_from', public.goal_discount_from(),
        'goals', v_goals, 'bonus_due', v_due);
END $$;
REVOKE ALL ON FUNCTION public.goal_month_of(UUID, DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;
