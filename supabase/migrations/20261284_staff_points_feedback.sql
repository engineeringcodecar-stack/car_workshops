-- 20261284_staff_points_feedback
-- Owner, 2026-12-23: the employee level must count the daily tasks, and the customers' problems and praise.
-- Decisions: daily task done on its day +5; a day with every daily task done +10; a service's monthly goal
-- reached +50; a missed task takes nothing. Customer praise +15, a problem −20 (−10 once resolved), to the
-- receptionist, the technician and the shift supervisor of that work order. Opinions come automatically from
-- the WhatsApp replies (the follow-up run, SKILL3), matched to the customer's last finished work order.
--
--   service_feedback                 one customer opinion on one work order (praise | problem)
--   service_feedback_record(...)     the follow-up run writes a classified reply (service role only)
--   service_feedback_set_resolved()  a manager marks a problem resolved / open again
--   staff_points(p_employee)         the dated point events the level adds to the work points

CREATE TABLE IF NOT EXISTS public.service_feedback (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id   uuid NOT NULL REFERENCES public.inspection_reports(id),
    branch_id   uuid REFERENCES public.branches(id),
    phone       text,
    kind        text NOT NULL CHECK (kind IN ('praise', 'problem')),
    message     text,
    source      text NOT NULL DEFAULT 'whatsapp',
    received_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz,
    resolved_by uuid,
    ext_key     text UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz
);
CREATE INDEX IF NOT EXISTS service_feedback_report_idx ON public.service_feedback (report_id) WHERE deleted_at IS NULL;
ALTER TABLE public.service_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.service_feedback FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.service_feedback IS 'Customer praise / problems from the WhatsApp follow-up, on a work order; points to its receptionist, technician and supervisor (20261284).';

-- The follow-up run (SKILL3) calls this for every classified reply. p_kind: praise|problem (or راضي / مشكلة).
-- The reply goes on the customer's last finished work order before it (90 days). ext_key (the WhatsApp message
-- id) makes a second call for the same reply do nothing.
CREATE OR REPLACE FUNCTION public.service_feedback_record(p_phone text, p_kind text, p_message text,
    p_received_at timestamptz DEFAULT now(), p_ext_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
    v_kind text := CASE WHEN p_kind IN ('praise', 'راضي', 'راضٍ', 'راضي جدا عن الخدمة') THEN 'praise'
                        WHEN p_kind IN ('problem', 'مشكلة', 'لديه مشكلة') THEN 'problem' END;
    v_key text := right(regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g'), 10);
    v_at timestamptz := COALESCE(p_received_at, now());
    r record; v_id uuid;
BEGIN
    IF v_kind IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'kind'); END IF;
    IF length(v_key) < 10 THEN RETURN jsonb_build_object('ok', false, 'reason', 'phone'); END IF;
    IF p_ext_key IS NOT NULL AND EXISTS (SELECT 1 FROM public.service_feedback WHERE ext_key = p_ext_key) THEN
        RETURN jsonb_build_object('ok', true, 'duplicate', true);
    END IF;
    SELECT ir.id, ir.report_number, ir.branch_id INTO r
    FROM public.inspection_reports ir
    JOIN public.vehicles v ON v.id = ir.vehicle_id
    JOIN public.clients c ON c.id = v.client_id
    WHERE right(regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g'), 10) = v_key
      AND ir.status::text = 'تم الانتهاء'
      AND COALESCE(ir.completed_at, ir.created_at) <= v_at
      AND COALESCE(ir.completed_at, ir.created_at) > v_at - interval '90 days'
    ORDER BY COALESCE(ir.completed_at, ir.created_at) DESC LIMIT 1;
    IF r.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_order'); END IF;
    INSERT INTO public.service_feedback (report_id, branch_id, phone, kind, message, received_at, ext_key)
    VALUES (r.id, r.branch_id, p_phone, v_kind, NULLIF(btrim(COALESCE(p_message, '')), ''), v_at, p_ext_key)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'report_number', r.report_number, 'kind', v_kind);
END $$;
REVOKE ALL ON FUNCTION public.service_feedback_record(text, text, text, timestamptz, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.service_feedback_set_resolved(p_id uuid, p_resolved boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f public.service_feedback%ROWTYPE; me uuid;
BEGIN
    SELECT * INTO f FROM public.service_feedback WHERE id = p_id AND deleted_at IS NULL;
    IF f.id IS NULL OR f.kind <> 'problem' THEN RAISE EXCEPTION 'ما لگيت المشكلة.'; END IF;
    IF NOT public.staff_manages_branch(f.branch_id, TRUE) THEN
        RAISE EXCEPTION 'حل المشاكل للمدير ومشرف الفرع.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT e.id INTO me FROM public.employees e WHERE e.auth_id = auth.uid() LIMIT 1;
    UPDATE public.service_feedback SET resolved_at = CASE WHEN p_resolved THEN now() END, resolved_by = CASE WHEN p_resolved THEN me END
    WHERE id = p_id;
END $$;
REVOKE ALL ON FUNCTION public.service_feedback_set_resolved(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.service_feedback_set_resolved(uuid, boolean) TO authenticated;

-- The dated point events of one employee (the profile adds them to the work points, by period).
-- Who may read: the employee, or whoever manages their branch (employee_work_orders checks the same).
CREATE OR REPLACE FUNCTION public.staff_points(p_employee uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
    v_today date := public.goal_today();
    v_first date;
    v_events jsonb; v_feedback jsonb;
BEGIN
    SELECT min(t.period_start) INTO v_first FROM public.employee_targets t
    WHERE t.employee_id = p_employee AND t.metric_key = 'service_count' AND t.status = 'published' AND t.deleted_at IS NULL;

    CREATE TEMP TABLE IF NOT EXISTS sp_orders (id uuid PRIMARY KEY) ON COMMIT DROP;
    TRUNCATE sp_orders;
    -- employee_work_orders raises «غير مصرح» for anyone else: the same rule here.
    INSERT INTO sp_orders SELECT w.id FROM public.employee_work_orders(p_employee) w ON CONFLICT DO NOTHING;

    WITH sales AS (
        SELECT * FROM public.goal_sales_days(COALESCE(v_first, v_today), v_today + 1)
    ), t AS (
        SELECT x.id, x.service_filter, x.scope, x.branch_id, x.target_value, x.period_start AS m,
               public.goal_daily_of(x.daily_target, x.target_value, x.period_start, p_employee) AS daily
        FROM public.employee_targets x
        WHERE x.employee_id = p_employee AND x.metric_key = 'service_count' AND x.status = 'published' AND x.deleted_at IS NULL
    ), days AS (
        SELECT t.*, d::date AS day
        FROM t CROSS JOIN LATERAL generate_series(GREATEST(t.m, public.goal_joined(p_employee)),
                                                  LEAST((t.m + interval '1 month - 1 day')::date, v_today), interval '1 day') d
    ), done AS (
        SELECT dy.*, (SELECT count(*) FROM sales s
                      WHERE s.day = dy.day AND s.service_key = dy.service_filter
                        AND CASE WHEN dy.scope = 'branch' THEN s.branch_id IS NOT DISTINCT FROM dy.branch_id ELSE s.employee_id = p_employee END) AS n
        FROM days dy
    ), cum AS (
        SELECT d.*, sum(d.n) OVER (PARTITION BY d.id ORDER BY d.day) AS total FROM done d
    ), ev AS (
        -- a daily task done on its day
        SELECT c.day, 5 AS pts, 'daily' AS kind FROM cum c WHERE c.daily > 0 AND c.n >= c.daily
        UNION ALL
        -- every daily task of the day done
        SELECT c.day, 10, 'full_day' FROM cum c WHERE c.daily > 0
        GROUP BY c.day HAVING bool_and(c.n >= c.daily)
        UNION ALL
        -- the month's goal of a service, on the day it is reached
        SELECT min(c.day), 50, 'month_goal' FROM cum c WHERE c.target_value > 0 AND c.total >= c.target_value GROUP BY c.id
        UNION ALL
        -- customers' opinions on this employee's work orders
        SELECT (f.received_at AT TIME ZONE 'Asia/Baghdad')::date,
               CASE WHEN f.kind = 'praise' THEN 15 WHEN f.resolved_at IS NOT NULL THEN -10 ELSE -20 END,
               CASE WHEN f.kind = 'praise' THEN 'praise' ELSE 'problem' END
        FROM public.service_feedback f JOIN sp_orders o ON o.id = f.report_id
        WHERE f.deleted_at IS NULL
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('at', ev.day, 'pts', ev.pts, 'kind', ev.kind) ORDER BY ev.day), '[]'::jsonb)
      INTO v_events FROM ev;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'report_id', f.report_id, 'report_number', ir.report_number,
               'kind', f.kind, 'message', f.message, 'received_at', f.received_at, 'resolved_at', f.resolved_at)
               ORDER BY f.received_at DESC), '[]'::jsonb)
      INTO v_feedback
    FROM public.service_feedback f JOIN sp_orders o ON o.id = f.report_id
    JOIN public.inspection_reports ir ON ir.id = f.report_id
    WHERE f.deleted_at IS NULL;

    RETURN jsonb_build_object('events', v_events, 'feedback', v_feedback);
END $$;
REVOKE ALL ON FUNCTION public.staff_points(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_points(uuid) TO authenticated;
