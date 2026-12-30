-- 20261310_murabba_notifications_speed
-- تبويب «الإشعارات» بمالية المربع كان يعلّق (القطاع >60 ثانية): لكل قائمة محذوفة يدوّر بكل قوائم الفرع
-- عن نسختها الحية (استعلام مرتبط على jsonb بلا فهرس). نفس النتيجة بالضبط بس:
--  • القوائم تنقرا من murabba.fx (الجدول المضغوط) والنسخة الحية تنحسب مرة وحدة (DISTINCT ON).
--  • فهرس (tbl, source_id) للصفوف الحية حتى ما ينقرا كل جدول الفرع.
-- ماكو تغيير بيانات.
CREATE INDEX IF NOT EXISTS raw_tbl_source_live_idx ON murabba.raw (tbl, source_id) WHERE gone_at IS NULL;

CREATE OR REPLACE FUNCTION public.murabba_app_notifications(p_source uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 200)
 RETURNS TABLE(source_id uuid, kind text, title text, by_user text, at timestamp without time zone, ref_id integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH u AS (SELECT us.source_id, us.pk, us.data->>'Name' nm FROM murabba.raw us WHERE us.tbl = 'Users'),
    -- القوائم من الجدول المضغوط murabba.fx (del = Deleted أو Removed، num = BillId)؛ jsonb ينقرا بس للمحذوفة.
    dead AS (
        SELECT f.source_id, f.pk, f.num, f.op FROM murabba.fx f
        WHERE f.tbl = 'Bills' AND NOT coalesce(f.gone, false) AND f.del AND (p_source IS NULL OR f.source_id = p_source)),
    live AS (
        SELECT DISTINCT ON (f.source_id, f.num, f.op) f.source_id, f.num, f.op, f.id, f.amt
        FROM murabba.fx f
        WHERE f.tbl = 'Bills' AND NOT coalesce(f.gone, false) AND NOT f.del AND (p_source IS NULL OR f.source_id = p_source)
          AND (f.source_id, f.num, f.op) IN (SELECT dd.source_id, dd.num, dd.op FROM dead dd)
        ORDER BY f.source_id, f.num, f.op, f.id DESC),
    gone_bills AS (
        SELECT r.source_id, r.data, lv.id AS live_id, lv.amt AS live_amt
        FROM dead d
        JOIN murabba.raw r ON r.source_id = d.source_id AND r.tbl = 'Bills' AND r.pk = d.pk AND r.gone_at IS NULL
        LEFT JOIN live lv ON lv.source_id = d.source_id AND lv.num = d.num AND lv.op = d.op)
    SELECT * FROM (
        SELECT i.source_id, 'item'::text, 'تم حذف المادة ' || coalesce(i.data->>'Name', ''), u.nm, (i.data->>'DeletedTime')::timestamp, (i.data->>'Id')::int
        FROM murabba.raw i LEFT JOIN u ON u.source_id = i.source_id AND u.pk = i.data->>'DeleteUserId'
        WHERE i.tbl = 'Items' AND i.gone_at IS NULL AND coalesce((i.data->>'Deleted')::boolean, false) AND (p_source IS NULL OR i.source_id = p_source)
        UNION ALL
        SELECT g.source_id,
               (CASE WHEN g.data->>'OperationType' = '9' THEN 'purchase' ELSE 'sale' END) || CASE WHEN g.live_id IS NOT NULL THEN '_edit' ELSE '' END,
               CASE WHEN g.live_id IS NOT NULL
                    THEN 'تم تعديل ' || coalesce(g.data->>'Explanation', 'القائمة ' || (g.data->>'BillId'))
                         || CASE WHEN (g.data->>'BillAmount1')::numeric IS DISTINCT FROM g.live_amt
                                 THEN ' (من ' || to_char((g.data->>'BillAmount1')::numeric, 'FM999,999,999,990') || ' إلى '
                                      || to_char(g.live_amt, 'FM999,999,999,990') || ')' ELSE '' END
                    ELSE 'تم حذف هذه القائمة: ' || coalesce(g.data->>'Explanation', '#' || (g.data->>'BillId')) END,
               u.nm, coalesce((g.data->>'RemoveDate')::timestamp, (g.data->>'Date')::timestamp),
               coalesce(g.live_id, (g.data->>'Id')::int)
        FROM gone_bills g LEFT JOIN u ON u.source_id = g.source_id AND u.pk = g.data->>'DeleteUserId'
        UNION ALL
        SELECT o.source_id, 'bond', 'تم حذف سند بمبلغ ' || to_char((o.data->>'Amount1')::numeric, 'FM999,999,999,990') || coalesce(' — ' || nullif(o.data->>'Reason', ''), ''),
               u.nm, coalesce((o.data->>'DeletedDate')::timestamp, (o.data->>'Date')::timestamp), (o.data->>'Id')::int
        FROM murabba.raw o LEFT JOIN u ON u.source_id = o.source_id AND u.pk = o.data->>'DeleteUserId'
        WHERE o.tbl = 'Bonds' AND o.gone_at IS NULL AND coalesce((o.data->>'Deleted')::boolean, false) AND (p_source IS NULL OR o.source_id = p_source)
    ) z ORDER BY 5 DESC NULLS LAST LIMIT least(greatest(coalesce(p_limit, 200), 1), 1000);
END $function$;
