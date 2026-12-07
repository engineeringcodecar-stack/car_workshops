-- «أهدافي»: monthly per-service goals for reception and supervisors, with a bonus the employee never sees
-- unless the owner/admin chooses to show it. Additive; safe to run twice.
-- Needs 20261234_work_order_workflow*.sql (wo_log_added_service, redefined here) and
-- 20261235_geo_attendance.sql (att_totals, used by my_account_summary).
--
-- What counts
--   A «sold service» is a key of selected_services[0].services on an order whose status is
--   «تم الانتهاء», with price > 0 (price with everything but digits removed; Arabic digits read as 0-9).
--   An order's date is COALESCE(completed_at, created_at): direct sales (order_type 'sale') are finished
--   without completed_at, so they fall back to created_at. Its month is the Baghdad month of that date.
--   Direct sales carry no services, so they count only in the discount share, order count and sales.
--   It is credited to whoever added it from «إضافة خدمة» (service_credits), otherwise to whoever
--   opened the order (opened_by, or receptionist_id for older orders).
-- Goals
--   goal = ceil(average per month over the 3 full months before × (1 + growth_pct/100)), at least 1;
--   a service averaging 0 gets no goal. Stored in employee_targets (metric_key 'service_count',
--   service_filter = the service key, period = the month), as drafts until published.
-- Discount
--   An employee's month: sum(pricing.discount) / sum(pricing.grandTotal) of the finished orders they
--   opened. Above 5%, every bonus of that month is cancelled. Only orders dated on or after
--   goal_settings.discount_from (a Baghdad day, set by the owner/admin; 2026-12-08 to start) count in the
--   discount share; earlier orders count for nobody's discount. The order count and sales stay whole-month.
-- Privacy
--   bonus_amount is readable only through these functions: the column is not granted to API users,
--   and my_goals / my_account_summary return it only when bonus_visible. Employees see only
--   published goals of this kind.

-- ── 1. employee_targets: the new columns ───────────────────────────────────
ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS base_avg NUMERIC;
ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS growth_pct NUMERIC DEFAULT 30;
ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS bonus_amount NUMERIC;
ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS bonus_visible BOOLEAN DEFAULT FALSE;
ALTER TABLE public.employee_targets ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'draft';
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_targets_status_check') THEN
        ALTER TABLE public.employee_targets ADD CONSTRAINT employee_targets_status_check CHECK (status IN ('draft', 'published'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_targets_bonus_check') THEN
        ALTER TABLE public.employee_targets ADD CONSTRAINT employee_targets_bonus_check CHECK (bonus_amount IS NULL OR bonus_amount >= 0);
    END IF;
END $$;

-- One goal per employee, service and month.
CREATE UNIQUE INDEX IF NOT EXISTS employee_targets_service_goal
    ON public.employee_targets (employee_id, service_filter, period_start)
    WHERE metric_key = 'service_count' AND deleted_at IS NULL;

-- The bonus never reaches the browser through the table: SELECT is granted column by column, without
-- bonus_amount. The new columns are written only by the goals_* functions (no INSERT/UPDATE grant on
-- them), so the targets screen in the employee's page keeps working on its own columns.
REVOKE ALL ON public.employee_targets FROM anon;
REVOKE SELECT, INSERT, UPDATE ON public.employee_targets FROM authenticated;
GRANT SELECT (id, employee_id, metric_key, title, target_value, unit, period_start, period_end, branch_id,
              inventory_id, service_filter, created_by, created_at, deleted_at, deleted_by,
              base_avg, growth_pct, bonus_visible, status) ON public.employee_targets TO authenticated;
GRANT INSERT (id, employee_id, metric_key, title, target_value, unit, period_start, period_end, branch_id,
              inventory_id, service_filter, created_by, created_at, deleted_at, deleted_by) ON public.employee_targets TO authenticated;
GRANT UPDATE (metric_key, title, target_value, unit, period_start, period_end, branch_id,
              inventory_id, service_filter, deleted_at, deleted_by) ON public.employee_targets TO authenticated;

-- An employee sees their own targets as before, except the per-service goals still in draft.
DROP POLICY IF EXISTS employee_targets_read ON public.employee_targets;
CREATE POLICY employee_targets_read ON public.employee_targets FOR SELECT TO authenticated USING (
    (deleted_at IS NULL AND employee_id = (SELECT employee_id FROM public.staff_role_and_branch())
        AND (metric_key IS DISTINCT FROM 'service_count' OR status = 'published'))
    OR public.staff_manages_branch(branch_id, TRUE)
);

-- ── 2. service_credits: services added during the work, and who added them ─
CREATE TABLE IF NOT EXISTS public.service_credits (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id   UUID NOT NULL REFERENCES public.inspection_reports(id) ON DELETE CASCADE,
    service_key TEXT NOT NULL,
    employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    source      TEXT NOT NULL DEFAULT 'added' CHECK (source IN ('added')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (report_id, service_key)
);
CREATE INDEX IF NOT EXISTS service_credits_employee ON public.service_credits (employee_id);
ALTER TABLE public.service_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.service_credits FROM PUBLIC, anon, authenticated;   -- written and read by the functions only

-- The month queries read finished orders by completed_at, or by created_at when completed_at is empty.
CREATE INDEX IF NOT EXISTS inspection_reports_completed_at ON public.inspection_reports (completed_at);
-- Only the rows without completed_at (direct sales) are read by created_at, so the index holds those alone.
CREATE INDEX IF NOT EXISTS inspection_reports_created_at_open ON public.inspection_reports (created_at) WHERE completed_at IS NULL;

-- ── Settings: one row. discount_from = the first Baghdad day whose orders count in the discount share ──
CREATE TABLE IF NOT EXISTS public.goal_settings (
    id            BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    discount_from DATE NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by    UUID REFERENCES public.employees(id) ON DELETE SET NULL
);
INSERT INTO public.goal_settings (id, discount_from) VALUES (TRUE, DATE '2026-12-08') ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.goal_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.goal_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.goal_settings TO authenticated;             -- changed only through goal_settings_set
DROP POLICY IF EXISTS goal_settings_read ON public.goal_settings;
CREATE POLICY goal_settings_read ON public.goal_settings FOR SELECT TO authenticated USING (TRUE);

-- ── Helpers ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.goal_num(p TEXT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(substring(regexp_replace(translate(COALESCE(p, ''), '٠١٢٣٤٥٦٧٨٩٫', '0123456789.'), '[^0-9.]', '', 'g')
                              FROM '[0-9]+(?:\.[0-9]+)?')::numeric, 0)
$$;

CREATE OR REPLACE FUNCTION public.goal_service_name(p_key TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(jsonb_build_object(
        'engineOil','زيت المحرك','oilFilter','فلتر زيت المحرك','airFilter','فلتر الهواء','acFilter','فلتر التبريد',
        'brakeFluid','زيت المكابح','coolant','ماء الراديتر','battery','البطارية','engineBelts','قايش المحرك',
        'brakePads','دسكات السيارة','sparkPlugs','شمعات الاحتراق','gearboxHydraulic','هايدروليك الكير','gearboxFilter','فلتر الكير',
        'wipers','الماسحات','additives','المضافات والمحسنات','engineFlash','فلاش محرك','engineCeramic','سيراميك محرك',
        'linerCleaner','منظف بطانة (جكجكة)','oilLeakPreventer','مانع تسريب زيت','smokePreventer','مانع دخان / نقص زيت',
        'gearboxFlash','فلاش كير','gearboxOil','زيت كير','gearboxCeramic','سيراميك كير','gearboxAntiSlip','مانع انزلاق الكير',
        'acCleaner','منظف دورة التبريد','injectorCleaner','منظف بخاخات','fuelSystemCleaner','منظف نظام الوقود',
        'octaneBooster','أوكتان بنزين','batteryFilter','فلتر البطارية','windshieldFluid','سائل غسيل جام','tires','إطارات',
        'transOil','زيت الفتيس (ناقل الحركة)','brakeCable','تيل الفرامل','shockAbsorbers','المساعدين',
        'hydraulics','الهيدروليك والمصمات') ->> p_key, p_key)
$$;

CREATE OR REPLACE FUNCTION public.goal_me()
RETURNS public.employees LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT e.* FROM public.employees e WHERE e.auth_id = auth.uid() AND auth.uid() IS NOT NULL AND e.archived_at IS NULL LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.goal_require_manager()
RETURNS public.employees LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL OR me.role::text NOT IN ('Owner', 'Admin') THEN
        RAISE EXCEPTION 'الأهداف والمكافآت للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN me;
END $$;

-- Baghdad month bounds as timestamptz, so the completed_at / created_at indexes are used.
CREATE OR REPLACE FUNCTION public.goal_month_from(p_month DATE)
RETURNS TIMESTAMPTZ LANGUAGE sql IMMUTABLE AS $$
    SELECT (date_trunc('month', p_month)::date)::timestamp AT TIME ZONE 'Asia/Baghdad'
$$;

-- The start of goal_settings.discount_from in Baghdad (no row: every order counts).
CREATE OR REPLACE FUNCTION public.goal_discount_from()
RETURNS DATE LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT (SELECT discount_from FROM public.goal_settings WHERE id)
$$;

CREATE OR REPLACE FUNCTION public.goal_settings_set(p_discount_from DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v public.goal_settings%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.goal_require_manager();
    IF p_discount_from IS NULL THEN
        RAISE EXCEPTION 'حدد تاريخ بداية حساب الخصم.' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.goal_settings (id, discount_from, updated_at, updated_by)
    VALUES (TRUE, p_discount_from, now(), me.id)
    ON CONFLICT (id) DO UPDATE SET discount_from = EXCLUDED.discount_from, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
    RETURNING * INTO v;
    RETURN jsonb_build_object('discount_from', v.discount_from, 'updated_at', v.updated_at);
END $$;

-- Every sold service of the finished orders dated (COALESCE(completed_at, created_at)) in [p_from, p_to) (Baghdad months), with who it
-- counts for and its month.
CREATE OR REPLACE FUNCTION public.goal_sales(p_from DATE, p_to DATE)
RETURNS TABLE (report_id UUID, month DATE, service_key TEXT, employee_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT r.id,
           date_trunc('month', COALESCE(r.completed_at, r.created_at) AT TIME ZONE 'Asia/Baghdad')::date,
           s.key,
           COALESCE(c.employee_id, r.opened_by, r.receptionist_id)
    FROM public.inspection_reports r
    CROSS JOIN LATERAL jsonb_each(
        CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array'
              AND jsonb_typeof(r.selected_services::jsonb -> 0 -> 'services') = 'object'
             THEN r.selected_services::jsonb -> 0 -> 'services' ELSE '{}'::jsonb END) AS s(key, val)
    LEFT JOIN public.service_credits c ON c.report_id = r.id AND c.service_key = s.key
    WHERE r.status::text = 'تم الانتهاء'
      AND ((r.completed_at >= public.goal_month_from(p_from) AND r.completed_at < public.goal_month_from(p_to))
        OR (r.completed_at IS NULL AND r.created_at >= public.goal_month_from(p_from) AND r.created_at < public.goal_month_from(p_to)))
      AND jsonb_typeof(s.val) = 'object'
      AND public.goal_num(s.val ->> 'price') > 0
$$;

-- Discount share, order count and sales per employee for the finished orders they opened, direct sales
-- included, dated (COALESCE(completed_at, created_at)) in [p_from, p_to). orders and net_total are the
-- whole month; discount, grand_total and pct only the orders dated from goal_settings.discount_from.
CREATE OR REPLACE FUNCTION public.goal_discounts(p_from DATE, p_to DATE)
RETURNS TABLE (employee_id UUID, month DATE, orders INTEGER, discount NUMERIC, grand_total NUMERIC, net_total NUMERIC, pct NUMERIC)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH o AS (
        SELECT COALESCE(r.opened_by, r.receptionist_id) AS emp,
               date_trunc('month', COALESCE(r.completed_at, r.created_at) AT TIME ZONE 'Asia/Baghdad')::date AS m,
               public.goal_num(CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array'
                                    THEN r.selected_services::jsonb -> 0 -> 'pricing' ->> 'discount' END) AS disc,
               public.goal_num(CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array'
                                    THEN r.selected_services::jsonb -> 0 -> 'pricing' ->> 'grandTotal' END) AS grand,
               COALESCE(r.total_price, 0)::numeric AS net,
               COALESCE(COALESCE(r.completed_at, r.created_at) >= f.ts, TRUE) AS counted
        FROM public.inspection_reports r
        CROSS JOIN (SELECT public.goal_discount_from()::timestamp AT TIME ZONE 'Asia/Baghdad' AS ts) f
        WHERE r.status::text = 'تم الانتهاء'
          AND ((r.completed_at >= public.goal_month_from(p_from) AND r.completed_at < public.goal_month_from(p_to))
            OR (r.completed_at IS NULL AND r.created_at >= public.goal_month_from(p_from) AND r.created_at < public.goal_month_from(p_to)))
    )
    SELECT emp, m, count(*)::int,
           COALESCE(sum(disc) FILTER (WHERE counted), 0), COALESCE(sum(grand) FILTER (WHERE counted), 0), sum(net),
           CASE WHEN COALESCE(sum(grand) FILTER (WHERE counted), 0) > 0
                THEN round(sum(disc) FILTER (WHERE counted) * 100 / sum(grand) FILTER (WHERE counted), 2) ELSE 0 END
    FROM o WHERE emp IS NOT NULL GROUP BY emp, m
$$;

REVOKE ALL ON FUNCTION public.goal_num(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.goal_me() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.goal_require_manager() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.goal_sales(DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.goal_discounts(DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.goal_discount_from() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.goal_settings_set(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goal_settings_set(DATE) TO authenticated;

-- ── «إضافة خدمة»: as in fix2, plus the credit to whoever added the service ──
CREATE OR REPLACE FUNCTION public.wo_log_added_service(p_report_id UUID, p_ref TEXT, p_label TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    r public.inspection_reports%ROWTYPE;
    me public.employees%ROWTYPE;
    v_services JSONB;
    v_stage TEXT;
    v_is_key BOOLEAN;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'يجب تسجيل الدخول.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO me FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO r FROM public.inspection_reports WHERE id = p_report_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'أمر العمل غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    IF me.role::text NOT IN ('Owner', 'Admin') AND me.branch_id IS NOT NULL AND r.branch_id IS NOT NULL
       AND me.branch_id <> r.branch_id THEN
        RAISE EXCEPTION 'هذا الأمر يتبع فرعاً آخر.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_services := CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb ELSE '[]'::jsonb END;
    v_is_key := COALESCE(v_services -> 0 -> 'services' -> btrim(COALESCE(p_ref, '')) ->> 'addedDuringWork', '') = 'true';
    IF NOT (
        v_is_key
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_services) e
                   WHERE jsonb_typeof(e) = 'object' AND e ->> 'name' = btrim(COALESCE(p_ref, '')) AND e ->> 'addedDuringWork' = 'true')
    ) THEN
        RAISE EXCEPTION 'الخدمة غير موجودة على الأمر.' USING ERRCODE = 'check_violation';
    END IF;

    v_stage := COALESCE(r.workflow_stage,
                        public.wo_stage_of_status(r.status::text, public.wo_accounted(r.selected_services::jsonb), r.order_type::text));
    INSERT INTO public.work_order_events (report_id, from_stage, to_stage, actor_id, note)
    VALUES (r.id, v_stage, v_stage, me.id,
            'خدمة إضافية: ' || left(COALESCE(NULLIF(btrim(p_label), ''), btrim(p_ref)), 120));

    -- «أهدافي»: a reception service added during the work counts for whoever added it (the first one).
    IF v_is_key THEN
        INSERT INTO public.service_credits (report_id, service_key, employee_id, source)
        VALUES (r.id, btrim(p_ref), me.id, 'added')
        ON CONFLICT (report_id, service_key) DO NOTHING;
    END IF;
END $$;
REVOKE ALL ON FUNCTION public.wo_log_added_service(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wo_log_added_service(UUID, TEXT, TEXT) TO authenticated;

-- ── 3. goals_generate: drafts for the month ────────────────────────────────
-- For every active Receptionist/Supervisor: each service they sold in the 3 full months before
-- p_month gets a draft goal. Published goals are left alone. Running it again refreshes the drafts
-- (average and goal; bonus and visibility stay) and removes drafts that no longer apply.
CREATE OR REPLACE FUNCTION public.goals_generate(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_month DATE := date_trunc('month', p_month)::date;
    v_end DATE := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_g RECORD;
    t public.employee_targets%ROWTYPE;
    n_new INTEGER := 0; n_upd INTEGER := 0; n_kept INTEGER := 0; n_del INTEGER := 0;
BEGIN
    me := public.goal_require_manager();
    IF p_month IS NULL THEN
        RAISE EXCEPTION 'حدد الشهر.' USING ERRCODE = 'check_violation';
    END IF;

    CREATE TEMP TABLE IF NOT EXISTS goal_gen_tmp (employee_id UUID, branch_id UUID, service_key TEXT, avg NUMERIC, target NUMERIC) ON COMMIT DROP;
    TRUNCATE goal_gen_tmp;
    INSERT INTO goal_gen_tmp
        SELECT e.id, e.branch_id, s.service_key, round(count(*) / 3.0, 2),
               GREATEST(1, ceil(count(*) / 3.0 * 1.3))
        FROM public.goal_sales((v_month - interval '3 months')::date, v_month) s
        JOIN public.employees e ON e.id = s.employee_id
        WHERE e.archived_at IS NULL AND e.role::text IN ('Receptionist', 'Supervisor')
          AND s.service_key <> 'workshopNotes'
        GROUP BY e.id, e.branch_id, s.service_key;

    FOR v_g IN SELECT * FROM goal_gen_tmp LOOP
        SELECT * INTO t FROM public.employee_targets
         WHERE employee_id = v_g.employee_id AND metric_key = 'service_count' AND service_filter = v_g.service_key
           AND period_start = v_month AND deleted_at IS NULL;
        IF NOT FOUND THEN
            INSERT INTO public.employee_targets (employee_id, metric_key, title, target_value, unit, period_start, period_end,
                                                 branch_id, service_filter, created_by, base_avg, growth_pct, status)
            VALUES (v_g.employee_id, 'service_count', public.goal_service_name(v_g.service_key), v_g.target, 'خدمة', v_month, v_end,
                    v_g.branch_id, v_g.service_key, me.id, v_g.avg, 30, 'draft');
            n_new := n_new + 1;
        ELSIF t.status = 'published' THEN
            n_kept := n_kept + 1;
        ELSE
            UPDATE public.employee_targets SET base_avg = v_g.avg, growth_pct = 30, target_value = v_g.target,
                   title = public.goal_service_name(v_g.service_key), branch_id = v_g.branch_id
             WHERE id = t.id;
            n_upd := n_upd + 1;
        END IF;
    END LOOP;

    DELETE FROM public.employee_targets x
     WHERE x.metric_key = 'service_count' AND x.period_start = v_month AND x.status = 'draft' AND x.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM goal_gen_tmp gt WHERE gt.employee_id = x.employee_id AND gt.service_key = x.service_filter);
    GET DIAGNOSTICS n_del = ROW_COUNT;

    RETURN jsonb_build_object('created', n_new, 'updated', n_upd, 'published_kept', n_kept, 'removed_drafts', n_del);
END $$;

-- ── goals_update / goals_publish ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.goals_update(p_target_id UUID, p_target_value NUMERIC, p_bonus_amount NUMERIC, p_bonus_visible BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.goal_require_manager();
    IF p_target_value IS NULL OR p_target_value < 1 THEN
        RAISE EXCEPTION 'الهدف لازم يكون 1 أو أكثر.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_bonus_amount IS NOT NULL AND p_bonus_amount < 0 THEN
        RAISE EXCEPTION 'المكافأة ما تكون بالسالب.' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.employee_targets
       SET target_value = round(p_target_value), bonus_amount = p_bonus_amount, bonus_visible = COALESCE(p_bonus_visible, FALSE)
     WHERE id = p_target_id AND metric_key = 'service_count' AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الهدف غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.goals_publish(p_month DATE)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
    PERFORM public.goal_require_manager();
    UPDATE public.employee_targets SET status = 'published'
     WHERE metric_key = 'service_count' AND period_start = date_trunc('month', p_month)::date
       AND status = 'draft' AND deleted_at IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;

-- ── One employee's month: goals with achievement, discount and bonus (internal) ─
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

-- ── my_goals: the employee's published goals; the bonus only when shown ────
CREATE OR REPLACE FUNCTION public.my_goals(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    m JSONB;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    m := public.goal_month_of(me.id, COALESCE(p_month, now()::date), TRUE);
    RETURN jsonb_build_object(
        'month', m -> 'month',
        'discount_pct', m -> 'discount_pct', 'discount_limit', 5, 'bonus_cancelled', m -> 'bonus_cancelled',
        'discount_from', m -> 'discount_from',
        'goals', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'id', x ->> 'id', 'service_key', x ->> 'service_key', 'title', x ->> 'title',
                    'target', x -> 'target', 'achieved', x -> 'achieved', 'pct', x -> 'pct', 'reached', x -> 'reached',
                    'bonus', CASE WHEN (x ->> 'bonus_visible')::boolean THEN x -> 'bonus_amount' ELSE NULL END,
                    'hidden', NOT (x ->> 'bonus_visible')::boolean))
                   FROM jsonb_array_elements(m -> 'goals') x), '[]'::jsonb));
END $$;

-- ── goals_overview: every employee's month (Owner/Admin) ───────────────────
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
        WHERE (e.archived_at IS NULL AND e.role::text IN ('Receptionist', 'Supervisor'))
           OR EXISTS (SELECT 1 FROM public.employee_targets t WHERE t.employee_id = e.id AND t.metric_key = 'service_count'
                       AND t.period_start = v_month AND t.deleted_at IS NULL)
    ), '[]'::jsonb);
END $$;

-- ── my_account_summary: the employee's month in figures ────────────────────
CREATE OR REPLACE FUNCTION public.my_account_summary(p_month DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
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
    -- Hidden when any reached goal's bonus is not shown: the total would give it away.
    SELECT bool_or(NOT (x ->> 'bonus_visible')::boolean) INTO v_hidden
      FROM jsonb_array_elements(m -> 'goals') x WHERE (x ->> 'reached')::boolean;
    RETURN jsonb_build_object(
        'month', v_month,
        'orders', m -> 'orders',
        'services', v_services,
        'sales', m -> 'net_total',
        'discount_pct', m -> 'discount_pct', 'discount_limit', 5, 'bonus_cancelled', m -> 'bonus_cancelled',
        'discount_from', m -> 'discount_from',
        'attendance_hours', COALESCE(a.hours, 0), 'attendance_amount', COALESCE(a.amount, 0), 'attendance_days', COALESCE(a.days, 0),
        'goals_total', jsonb_array_length(m -> 'goals'),
        'goals_reached', (SELECT count(*) FROM jsonb_array_elements(m -> 'goals') x WHERE (x ->> 'reached')::boolean),
        'bonus_hidden', COALESCE(v_hidden, FALSE),
        'bonus', CASE WHEN COALESCE(v_hidden, FALSE) THEN NULL ELSE m -> 'bonus_due' END);
END $$;

REVOKE ALL ON FUNCTION public.goals_generate(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.goals_update(UUID, NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.goals_publish(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.my_goals(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.goals_overview(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.my_account_summary(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.goals_generate(DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.goals_update(UUID, NUMERIC, NUMERIC, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.goals_publish(DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_goals(DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.goals_overview(DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_account_summary(DATE) TO authenticated;
