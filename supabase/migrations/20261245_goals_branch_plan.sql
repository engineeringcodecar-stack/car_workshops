-- 20261245_goals_branch_plan: «توليد الأهداف» على الفرع.
-- Needs 20261243 (employee_targets.scope) and 20261244 (goal_workdays: every day counts).
--
-- * goals_generate makes branch tasks (scope = 'branch'): one target per (branch, service), and one row of it
--   for each counted employee of the branch, all with the same numbers.
--     branch daily = branch sales of the service last month ÷ base days × (1 + growth ÷ 100)
--     base days    = from the branch's first sale day (when it started inside last month) to the end of last month
--     growth       = goal_branch_growth.growth_pct of the branch, else goal_settings.growth_pct
--     month target = ceil(daily × days of the month)
-- * Counted employees: Receptionist, Supervisor, BranchManager; not archived; not attendance_exempt; not goals_exempt.
-- * employees.goals_exempt: new, FALSE for everyone. Nothing here turns it on.
-- * goal_branch_growth: the growth per branch, set from the generate page (goal_branch_growth_set).
-- * goals_update: a new p_daily_target; on a branch task every change goes to all the branch's rows.
-- * goals_delete_draft: on a branch task it removes the whole branch line (and remembers it for each employee).
-- * goals_overview: lists BranchManager too, and leaves out the goals_exempt.
-- Published tasks are never touched. Safe to run twice.

-- ── 1. employees.goals_exempt ─────────────────────────────────────────────
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS goals_exempt BOOLEAN NOT NULL DEFAULT FALSE;

-- ── 2. Growth per branch ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.goal_branch_growth (
    branch_id  UUID PRIMARY KEY REFERENCES public.branches(id) ON DELETE CASCADE,
    growth_pct NUMERIC NOT NULL CHECK (growth_pct >= 0 AND growth_pct <= 500),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by UUID REFERENCES public.employees(id) ON DELETE SET NULL
);
ALTER TABLE public.goal_branch_growth ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.goal_branch_growth FROM PUBLIC, anon, authenticated;   -- through the functions only

CREATE OR REPLACE FUNCTION public.goal_branch_growth_of(p_branch UUID)
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT g.growth_pct FROM public.goal_branch_growth g WHERE g.branch_id = p_branch), public.goal_growth_pct())
$$;
REVOKE ALL ON FUNCTION public.goal_branch_growth_of(UUID) FROM PUBLIC, anon, authenticated;

-- Sets the branch's growth. NULL removes it, and the branch goes back to the general growth.
CREATE OR REPLACE FUNCTION public.goal_branch_growth_set(p_branch_id UUID, p_growth_pct NUMERIC)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    me := public.goal_require_manager();
    IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch_id) THEN
        RAISE EXCEPTION 'الفرع غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    IF p_growth_pct IS NULL THEN
        DELETE FROM public.goal_branch_growth WHERE branch_id = p_branch_id;
        RETURN;
    END IF;
    IF p_growth_pct < 0 OR p_growth_pct > 500 THEN
        RAISE EXCEPTION 'نسبة الزيادة لازم تكون بين 0 و500.' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.goal_branch_growth (branch_id, growth_pct, updated_at, updated_by)
    VALUES (p_branch_id, p_growth_pct, now(), me.id)
    ON CONFLICT (branch_id) DO UPDATE SET growth_pct = EXCLUDED.growth_pct, updated_at = now(), updated_by = me.id;
END $$;
REVOKE ALL ON FUNCTION public.goal_branch_growth_set(UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goal_branch_growth_set(UUID, NUMERIC) TO authenticated;

-- Every branch: its growth (own or general), and whether it has its own.
CREATE OR REPLACE FUNCTION public.goal_branch_growth_list()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.goal_require_manager();
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('branch_id', b.id, 'branch', b.name,
                                            'growth_pct', COALESCE(g.growth_pct, public.goal_growth_pct()),
                                            'own', g.branch_id IS NOT NULL) ORDER BY b.name)
        FROM public.branches b LEFT JOIN public.goal_branch_growth g ON g.branch_id = b.id
    ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.goal_branch_growth_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goal_branch_growth_list() TO authenticated;

-- ── 3. Who counts ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.goal_counted(e public.employees)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT e.archived_at IS NULL AND e.role::text IN ('Receptionist', 'Supervisor', 'BranchManager')
       AND NOT COALESCE(e.attendance_exempt, FALSE) AND NOT COALESCE(e.goals_exempt, FALSE)
$$;
REVOKE ALL ON FUNCTION public.goal_counted(public.employees) FROM PUBLIC, anon, authenticated;

-- ── 4. goals_generate: on the branch ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.goals_generate(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_month DATE := date_trunc('month', p_month)::date;
    v_end DATE := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_prev DATE := (date_trunc('month', p_month) - interval '1 month')::date;
    v_prev_days INTEGER;
    v_days INTEGER;
    v_g RECORD;
    t public.employee_targets%ROWTYPE;
    n_new INTEGER := 0; n_upd INTEGER := 0; n_kept INTEGER := 0; n_del INTEGER := 0; n_skip INTEGER := 0; n_excl INTEGER := 0;
    n_branches INTEGER := 0; n_staff INTEGER := 0;
BEGIN
    me := public.goal_require_manager();
    IF p_month IS NULL THEN
        RAISE EXCEPTION 'حدد الشهر.' USING ERRCODE = 'check_violation';
    END IF;
    v_prev_days := public.goal_workdays(v_prev, v_month - 1);
    v_days := public.goal_workdays(v_month, v_end);

    -- The branch lines: (branch, service) with the numbers.
    CREATE TEMP TABLE IF NOT EXISTS goal_gen4_br (
        branch_id UUID, service_key TEXT, sold INTEGER, base_start DATE, base_days INTEGER,
        avg NUMERIC, growth NUMERIC, daily NUMERIC, target NUMERIC
    ) ON COMMIT DROP;
    TRUNCATE goal_gen4_br;
    -- The rows: one per counted employee of the branch.
    CREATE TEMP TABLE IF NOT EXISTS goal_gen4_tmp (
        employee_id UUID, branch_id UUID, service_key TEXT, avg NUMERIC, daily NUMERIC, target NUMERIC, growth NUMERIC
    ) ON COMMIT DROP;
    TRUNCATE goal_gen4_tmp;

    WITH staff AS (
        SELECT e.id, e.branch_id FROM public.employees e
        WHERE public.goal_counted(e) AND e.branch_id IS NOT NULL
          AND COALESCE((e.created_at AT TIME ZONE 'Asia/Baghdad')::date, DATE '1900-01-01') <= v_end
    ), br AS (
        SELECT DISTINCT branch_id FROM staff
    ), sales AS (
        SELECT s.branch_id, s.service_key, s.day FROM public.goal_sales_days(v_prev, v_month) s
        WHERE s.service_key <> 'workshopNotes' AND s.branch_id IN (SELECT branch_id FROM br)
    ), first_day AS (
        -- Last month in full when the branch sold before it; else from its first sale day of last month.
        SELECT br.branch_id,
               CASE WHEN EXISTS (
                        SELECT 1 FROM public.inspection_reports r
                        WHERE r.branch_id = br.branch_id AND r.status::text = 'تم الانتهاء'
                          AND COALESCE(r.completed_at, r.created_at) < (v_prev::timestamp AT TIME ZONE 'Asia/Baghdad'))
                    THEN v_prev
                    ELSE (SELECT min(x.day) FROM sales x WHERE x.branch_id = br.branch_id) END AS base_start
        FROM br
    ), sold AS (
        SELECT x.branch_id, x.service_key, count(*)::int AS sold FROM sales x GROUP BY x.branch_id, x.service_key
    ), calc AS (
        SELECT s.branch_id, s.service_key, s.sold, f.base_start,
               public.goal_workdays(f.base_start, v_month - 1) AS base_days,
               public.goal_branch_growth_of(s.branch_id) AS growth
        FROM sold s JOIN first_day f ON f.branch_id = s.branch_id
        WHERE f.base_start IS NOT NULL
    )
    INSERT INTO goal_gen4_br
        SELECT c.branch_id, c.service_key, c.sold, c.base_start, c.base_days,
               round(c.sold::numeric / c.base_days, 2),
               c.growth,
               GREATEST(0.1, round(c.sold::numeric * (1 + c.growth / 100) / c.base_days, 1)),
               NULL
        FROM calc c WHERE c.base_days > 0 AND c.sold > 0;
    UPDATE goal_gen4_br SET target = GREATEST(1, ceil(daily * v_days));

    INSERT INTO goal_gen4_tmp
        SELECT e.id, b.branch_id, b.service_key, b.avg, b.daily, b.target, b.growth
        FROM goal_gen4_br b
        JOIN public.employees e ON e.branch_id = b.branch_id AND public.goal_counted(e)
         AND COALESCE((e.created_at AT TIME ZONE 'Asia/Baghdad')::date, DATE '1900-01-01') <= v_end;

    DELETE FROM goal_gen4_tmp gt
     WHERE EXISTS (SELECT 1 FROM public.goal_excluded_services x
                    WHERE x.month = v_month AND x.service_key = gt.service_key
                      AND (x.employee_id IS NULL OR x.employee_id = gt.employee_id));
    GET DIAGNOSTICS n_excl = ROW_COUNT;

    SELECT count(DISTINCT branch_id), count(DISTINCT employee_id) INTO n_branches, n_staff FROM goal_gen4_tmp;

    FOR v_g IN SELECT * FROM goal_gen4_tmp LOOP
        SELECT * INTO t FROM public.employee_targets
         WHERE employee_id = v_g.employee_id AND metric_key = 'service_count' AND service_filter = v_g.service_key
           AND period_start = v_month AND deleted_at IS NULL;
        IF NOT FOUND THEN
            -- An employee whose month is already published keeps it as it is.
            IF EXISTS (SELECT 1 FROM public.employee_targets x
                        WHERE x.employee_id = v_g.employee_id AND x.metric_key = 'service_count' AND x.period_start = v_month
                          AND x.status = 'published' AND x.deleted_at IS NULL) THEN
                n_skip := n_skip + 1;
                CONTINUE;
            END IF;
            INSERT INTO public.employee_targets (employee_id, metric_key, title, target_value, unit, period_start, period_end,
                                                 branch_id, service_filter, created_by, base_avg, growth_pct, month_share,
                                                 daily_target, status, scope)
            VALUES (v_g.employee_id, 'service_count', public.goal_service_name(v_g.service_key), v_g.target, 'خدمة', v_month, v_end,
                    v_g.branch_id, v_g.service_key, me.id, v_g.avg, v_g.growth, NULL, v_g.daily, 'draft', 'branch');
            n_new := n_new + 1;
        ELSIF t.status = 'published' THEN
            n_kept := n_kept + 1;
        ELSE
            UPDATE public.employee_targets SET base_avg = v_g.avg, growth_pct = v_g.growth, target_value = v_g.target,
                   daily_target = v_g.daily, month_share = NULL, scope = 'branch',
                   title = public.goal_service_name(v_g.service_key), branch_id = v_g.branch_id
             WHERE id = t.id;
            n_upd := n_upd + 1;
        END IF;
    END LOOP;

    -- Drafts this run did not make (employee tasks of the old plan included).
    DELETE FROM public.employee_targets x
     WHERE x.metric_key = 'service_count' AND x.period_start = v_month AND x.status = 'draft' AND x.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM goal_gen4_tmp gt WHERE gt.employee_id = x.employee_id AND gt.service_key = x.service_filter);
    GET DIAGNOSTICS n_del = ROW_COUNT;

    RETURN jsonb_build_object('created', n_new, 'updated', n_upd, 'published_kept', n_kept, 'removed_drafts', n_del,
                              'skipped', n_skip, 'excluded', n_excl, 'new_staff', 0,
                              'branches', n_branches, 'staff', n_staff,
                              'growth_pct', public.goal_growth_pct(), 'workdays', v_days, 'prev_workdays', v_prev_days,
                              'base', COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object(
                                          'branch_id', b.branch_id, 'base_start', b.base_start, 'base_days', b.base_days,
                                          'growth_pct', b.growth)) FROM goal_gen4_br b), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.goals_generate(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_generate(DATE) TO authenticated;

-- ── 5. goals_update: the daily figure, and the whole branch at once ──────
-- p_daily_target: when given (and different), the month target becomes ceil(daily × days of the month).
-- Else a changed target keeps the daily figure in step, as before.
-- A branch task: the change goes to every row of (branch, service, month, scope 'branch'), drafts and published alike
-- (each row keeps its status).
DROP FUNCTION IF EXISTS public.goals_update(UUID, NUMERIC, NUMERIC, BOOLEAN);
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
    IF p_target_value IS NULL OR p_target_value < 1 THEN
        RAISE EXCEPTION 'الهدف لازم يكون 1 أو أكثر.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_bonus_amount IS NOT NULL AND p_bonus_amount < 0 THEN
        RAISE EXCEPTION 'المكافأة ما تكون بالسالب.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_daily_target IS NOT NULL AND p_daily_target <= 0 THEN
        RAISE EXCEPTION 'الهدف اليومي لازم يكون أكثر من صفر.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO t FROM public.employee_targets WHERE id = p_target_id AND metric_key = 'service_count' AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الهدف غير موجود.' USING ERRCODE = 'no_data_found';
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

-- ── 6. goals_delete_draft: a branch line goes for the whole branch ───────
CREATE OR REPLACE FUNCTION public.goals_delete_draft(p_target_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    t public.employee_targets%ROWTYPE;
BEGIN
    me := public.goal_require_manager();
    SELECT * INTO t FROM public.employee_targets
     WHERE id = p_target_id AND metric_key = 'service_count' AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'المهمة غير موجودة.' USING ERRCODE = 'no_data_found';
    END IF;
    IF t.status = 'published' THEN
        RAISE EXCEPTION 'هاي المهمة منشورة، ما تنحذف من المسودة.' USING ERRCODE = 'check_violation';
    END IF;
    IF t.scope = 'branch' THEN
        INSERT INTO public.goal_excluded_services (month, service_key, employee_id, created_by)
        SELECT x.period_start, x.service_filter, x.employee_id, me.id
          FROM public.employee_targets x
         WHERE x.scope = 'branch' AND x.metric_key = 'service_count' AND x.status = 'draft' AND x.deleted_at IS NULL
           AND x.branch_id IS NOT DISTINCT FROM t.branch_id AND x.service_filter = t.service_filter
           AND x.period_start = t.period_start
        ON CONFLICT DO NOTHING;
        DELETE FROM public.employee_targets x
         WHERE x.scope = 'branch' AND x.metric_key = 'service_count' AND x.status = 'draft' AND x.deleted_at IS NULL
           AND x.branch_id IS NOT DISTINCT FROM t.branch_id AND x.service_filter = t.service_filter
           AND x.period_start = t.period_start;
        RETURN;
    END IF;
    INSERT INTO public.goal_excluded_services (month, service_key, employee_id, created_by)
    VALUES (t.period_start, t.service_filter, t.employee_id, me.id)
    ON CONFLICT DO NOTHING;
    DELETE FROM public.employee_targets WHERE id = t.id;
END $$;
REVOKE ALL ON FUNCTION public.goals_delete_draft(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_delete_draft(UUID) TO authenticated;

-- ── 7. goals_overview: BranchManager in, goals_exempt out ────────────────
CREATE OR REPLACE FUNCTION public.goals_overview(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_month DATE := date_trunc('month', p_month)::date;
BEGIN
    PERFORM public.goal_require_manager();
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('employee_id', e.id, 'name', e.name, 'role', e.role::text,
                                            'branch_id', e.branch_id, 'branch', b.name)
                         || public.goal_month_of(e.id, v_month, FALSE)
                         ORDER BY b.name NULLS LAST, e.name)
        FROM public.employees e LEFT JOIN public.branches b ON b.id = e.branch_id
        WHERE public.goal_counted(e)
           OR EXISTS (SELECT 1 FROM public.employee_targets t WHERE t.employee_id = e.id AND t.metric_key = 'service_count'
                       AND t.period_start = v_month AND t.deleted_at IS NULL)
    ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.goals_overview(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_overview(DATE) TO authenticated;
