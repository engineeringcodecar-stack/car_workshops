-- «إضافة خدمة» داخل أمر العمل: الأجور والخدمات صارت تنختار من المخزن وتنحفظ بـ customServices
-- (سطر kind = 'stock')، حتى تنربط بالمخزن والمبيعات. wo_log_added_service چانت تعرف بس الخدمات
-- الثابتة (services) والسطور القديمة (selected_services[1..])، فتسجيل «خدمة إضافية» بسجل الأمر يفشل
-- للسطر الجديد. هنا تعرفه هم. ما تتغير أي بيانات.
CREATE OR REPLACE FUNCTION public.wo_log_added_service(p_report_id uuid, p_ref text, p_label text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
        -- سطر من المخزن انضاف أثناء العمل (customServices).
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_services -> 0 -> 'customServices') = 'array'
                                                           THEN v_services -> 0 -> 'customServices' ELSE '[]'::jsonb END) c
                   WHERE jsonb_typeof(c) = 'object' AND btrim(c ->> 'label') = btrim(COALESCE(p_ref, '')) AND c ->> 'addedDuringWork' = 'true')
    ) THEN
        RAISE EXCEPTION 'الخدمة غير موجودة على الأمر.' USING ERRCODE = 'check_violation';
    END IF;

    v_stage := COALESCE(r.workflow_stage,
                        public.wo_stage_of_status(r.status::text, public.wo_accounted(r.selected_services::jsonb), r.order_type::text));
    INSERT INTO public.work_order_events (report_id, from_stage, to_stage, actor_id, note)
    VALUES (r.id, v_stage, v_stage, me.id,
            'خدمة إضافية: ' || left(COALESCE(NULLIF(btrim(p_label), ''), btrim(p_ref)), 120));

    IF v_is_key THEN
        INSERT INTO public.service_credits (report_id, service_key, employee_id, source)
        VALUES (r.id, btrim(p_ref), me.id, 'added')
        ON CONFLICT (report_id, service_key) DO NOTHING;
    END IF;
END $function$;
