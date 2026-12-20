-- «المهام الشهرية»: deleting from the draft. Additive; safe to run twice.
-- Needs 20261238_goals_new_staff.sql (goals_generate, redefined here with the exclusions).
--
-- A draft has never been shown to anyone, so deleting it is a real DELETE. So that «توليد الأهداف» does
-- not bring it back in the same month, each delete is recorded in goal_excluded_services:
--   (month, service_key, employee_id)  one employee's draft line;
--   (month, service_key, NULL)         the service for every employee that month.
-- goals_restore_excluded(month) clears the month's exclusions («إرجاع المحذوفات»); the next
-- «توليد الأهداف» brings the services back. Published goals are never touched.

CREATE TABLE IF NOT EXISTS public.goal_excluded_services (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    month       DATE NOT NULL,
    service_key TEXT NOT NULL,
    employee_id UUID REFERENCES public.employees(id) ON DELETE CASCADE,
    created_by  UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS goal_excluded_services_once
    ON public.goal_excluded_services (month, service_key, COALESCE(employee_id, '00000000-0000-0000-0000-000000000000'::uuid));
ALTER TABLE public.goal_excluded_services ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.goal_excluded_services FROM PUBLIC, anon, authenticated;   -- through the functions only

-- One employee's draft line.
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
    INSERT INTO public.goal_excluded_services (month, service_key, employee_id, created_by)
    VALUES (t.period_start, t.service_filter, t.employee_id, me.id)
    ON CONFLICT DO NOTHING;
    DELETE FROM public.employee_targets WHERE id = t.id;
END $$;

-- The service from every employee's draft of the month. Returns how many lines went.
CREATE OR REPLACE FUNCTION public.goals_delete_service_drafts(p_month DATE, p_service_key TEXT)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_month DATE := date_trunc('month', p_month)::date;
    n INTEGER;
BEGIN
    me := public.goal_require_manager();
    IF p_month IS NULL OR COALESCE(btrim(p_service_key), '') = '' THEN
        RAISE EXCEPTION 'حدد الشهر والخدمة.' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.goal_excluded_services (month, service_key, employee_id, created_by)
    VALUES (v_month, p_service_key, NULL, me.id)
    ON CONFLICT DO NOTHING;
    DELETE FROM public.employee_targets
     WHERE metric_key = 'service_count' AND period_start = v_month AND service_filter = p_service_key
       AND status = 'draft' AND deleted_at IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;

-- «إرجاع المحذوفات»: clears the month's exclusions. Returns how many.
CREATE OR REPLACE FUNCTION public.goals_restore_excluded(p_month DATE)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
    PERFORM public.goal_require_manager();
    DELETE FROM public.goal_excluded_services WHERE month = date_trunc('month', p_month)::date;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;

-- How many exclusions the month has (for the button).
CREATE OR REPLACE FUNCTION public.goals_excluded_count(p_month DATE)
RETURNS INTEGER LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.goal_require_manager();
    RETURN (SELECT count(*) FROM public.goal_excluded_services WHERE month = date_trunc('month', p_month)::date);
END $$;

REVOKE ALL ON FUNCTION public.goals_delete_draft(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.goals_delete_service_drafts(DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.goals_restore_excluded(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.goals_excluded_count(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_delete_draft(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.goals_delete_service_drafts(DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.goals_restore_excluded(DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.goals_excluded_count(DATE) TO authenticated;

-- goals_generate as in 20261238, skipping the month's exclusions.
CREATE OR REPLACE FUNCTION public.goals_generate(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_month DATE := date_trunc('month', p_month)::date;
    v_end DATE := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_from DATE := (date_trunc('month', p_month) - interval '3 months')::date;
    v_g RECORD;
    t public.employee_targets%ROWTYPE;
    n_new INTEGER := 0; n_upd INTEGER := 0; n_kept INTEGER := 0; n_del INTEGER := 0; n_skip INTEGER := 0; n_staff INTEGER := 0; n_excl INTEGER := 0;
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

    -- Services the owner/admin deleted from this month's drafts stay out (goal_excluded_services).
    DELETE FROM goal_gen2_tmp gt
     WHERE EXISTS (SELECT 1 FROM public.goal_excluded_services x
                    WHERE x.month = v_month AND x.service_key = gt.service_key
                      AND (x.employee_id IS NULL OR x.employee_id = gt.employee_id));
    GET DIAGNOSTICS n_excl = ROW_COUNT;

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
                              'skipped', n_skip, 'new_staff', n_staff, 'excluded', n_excl);
END $$;
REVOKE ALL ON FUNCTION public.goals_generate(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_generate(DATE) TO authenticated;
