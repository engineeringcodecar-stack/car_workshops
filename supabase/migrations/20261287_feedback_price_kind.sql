-- 20261287_feedback_price_kind
-- Owner, 2026-12-23: «مشكلة غلاء الأسعار حالة استثنائية، ما تنحسب على الموظفين». A customer complaint that is only
-- about prices is kind 'price': kept and shown, no points. The 9 December complaints that were only about prices
-- (read one by one) move to 'price'; the other 16 stay problems. staff_points counts praise and problem only.
ALTER TABLE public.service_feedback DROP CONSTRAINT IF EXISTS service_feedback_kind_check;
ALTER TABLE public.service_feedback ADD CONSTRAINT service_feedback_kind_check CHECK (kind IN ('praise', 'problem', 'price'));

UPDATE public.service_feedback SET kind = 'price'
WHERE kind = 'problem' AND ext_key IN (
    'sheet:الصناعية:9647727083191:2026-12-04',  -- غالين جدا… تحسبون كل سيارة عطلانة
    'sheet:القطاع:9647710577357:2026-12-01',    -- ياريت الأسعار شويه تخفظوهه
    'sheet:القطاع:9647706517144:2026-12-02',    -- شويه السعر غالي
    'sheet:القطاع:9647836841721:2026-12-09',    -- الأسعار للي ما عنده دفتر
    'sheet:القطاع:9647705540922:2026-12-11',    -- سعر دهن اللكي مولي
    'sheet:القطاع:9647700336444:2026-12-13',    -- الأسعار مبالغ بيها
    'sheet:القطاع:9647765034336:2026-12-18',    -- اسعاركم مصعدية
    'sheet:القطاع:9647708645678:2026-12-23',    -- مغلين السعر
    'sheet:المجر:9647700141077:2026-12-03'      -- شويه الأسعار غالية
);

CREATE OR REPLACE FUNCTION public.service_feedback_record(p_phone text, p_kind text, p_message text,
    p_received_at timestamptz DEFAULT now(), p_ext_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
    v_kind text := CASE WHEN p_kind IN ('praise', 'راضي', 'راضٍ', 'راضي جدا عن الخدمة') THEN 'praise'
                        WHEN p_kind IN ('problem', 'مشكلة', 'لديه مشكلة') THEN 'problem'
                        WHEN p_kind IN ('price', 'سعر', 'غلاء الأسعار') THEN 'price' END;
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

DO $$
DECLARE def text;
BEGIN
    def := pg_get_functiondef('public.staff_points(uuid)'::regprocedure);
    IF position('FROM public.service_feedback f JOIN sp_orders o ON o.id = f.report_id
        WHERE f.deleted_at IS NULL' IN def) = 0 THEN RAISE EXCEPTION 'staff_points text changed'; END IF;
    EXECUTE replace(def, 'FROM public.service_feedback f JOIN sp_orders o ON o.id = f.report_id
        WHERE f.deleted_at IS NULL', 'FROM public.service_feedback f JOIN sp_orders o ON o.id = f.report_id
        WHERE f.deleted_at IS NULL AND f.kind IN (''praise'', ''problem'')');
END $$;
