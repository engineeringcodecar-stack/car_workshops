-- 20261246_goals_zero_archive: a monthly task can be removed, published or not.
-- * goals_archive(p_target_id): archives the task (deleted_at), for the whole branch when it is a branch task.
--   Nothing is deleted; the rows stay for the record.
-- * goals_update: a target of 0 (monthly or daily) archives the task the same way.

CREATE OR REPLACE FUNCTION public.goals_archive(p_target_id UUID)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    t public.employee_targets%ROWTYPE;
    n INTEGER;
BEGIN
    PERFORM public.goal_require_manager();
    SELECT * INTO t FROM public.employee_targets
     WHERE id = p_target_id AND metric_key = 'service_count' AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'المهمة غير موجودة.' USING ERRCODE = 'no_data_found';
    END IF;
    UPDATE public.employee_targets x SET deleted_at = now()
     WHERE x.deleted_at IS NULL
       AND (x.id = t.id
            OR (t.scope = 'branch' AND x.scope = 'branch' AND x.metric_key = 'service_count'
                AND x.branch_id IS NOT DISTINCT FROM t.branch_id AND x.service_filter = t.service_filter
                AND x.period_start = t.period_start));
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.goals_archive(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_archive(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.goals_update(p_target_id UUID, p_target_value NUMERIC, p_bonus_amount NUMERIC,
                                               p_bonus_visible BOOLEAN, p_daily_target NUMERIC DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    t public.employee_targets%ROWTYPE;
    v_target NUMERIC;
    v_daily NUMERIC;
    v_days INTEGER;
BEGIN
    PERFORM public.goal_require_manager();
    IF p_target_value IS NULL OR p_target_value < 0 THEN
        RAISE EXCEPTION 'الهدف ما يكون بالسالب.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_bonus_amount IS NOT NULL AND p_bonus_amount < 0 THEN
        RAISE EXCEPTION 'المكافأة ما تكون بالسالب.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_daily_target IS NOT NULL AND p_daily_target < 0 THEN
        RAISE EXCEPTION 'الهدف اليومي ما يكون بالسالب.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO t FROM public.employee_targets WHERE id = p_target_id AND metric_key = 'service_count' AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الهدف غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;

    -- 0 removes the task (the whole branch line for a branch task).
    IF round(p_target_value) = 0 OR (p_daily_target IS NOT NULL AND round(p_daily_target, 1) = 0) THEN
        PERFORM public.goals_archive(p_target_id);
        RETURN;
    END IF;

    v_days := public.goal_workdays(t.period_start, t.period_end);
    IF p_daily_target IS NOT NULL AND round(p_daily_target, 1) IS DISTINCT FROM t.daily_target THEN
        v_daily := round(p_daily_target, 1);
        v_target := GREATEST(1, ceil(v_daily * v_days));
    ELSIF round(p_target_value) = t.target_value THEN
        v_target := t.target_value;
        v_daily := t.daily_target;
    ELSIF t.scope = 'branch' THEN
        v_target := round(p_target_value);
        v_daily := round(v_target / NULLIF(v_days, 0), 1);
    ELSE
        v_target := round(p_target_value);
        v_daily := public.goal_daily_of(NULL, v_target, t.period_start, t.employee_id);
    END IF;

    UPDATE public.employee_targets x
       SET target_value = v_target, daily_target = v_daily,
           bonus_amount = p_bonus_amount, bonus_visible = COALESCE(p_bonus_visible, FALSE)
     WHERE x.id = t.id
        OR (t.scope = 'branch' AND x.scope = 'branch' AND x.metric_key = 'service_count' AND x.deleted_at IS NULL
            AND x.branch_id IS NOT DISTINCT FROM t.branch_id AND x.service_filter = t.service_filter
            AND x.period_start = t.period_start);
END $$;
REVOKE ALL ON FUNCTION public.goals_update(UUID, NUMERIC, NUMERIC, BOOLEAN, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_update(UUID, NUMERIC, NUMERIC, BOOLEAN, NUMERIC) TO authenticated;

NOTIFY pgrst, 'reload schema';
