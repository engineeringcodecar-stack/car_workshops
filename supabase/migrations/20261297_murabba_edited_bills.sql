-- 20261297_murabba_edited_bills
-- ملاحظة المالك 25/12: «الكراج ما حذف القائمة، عدّل عليها». بالمربع تعديل القائمة يعلّم الصف القديم Deleted
-- ويسوي صف جديد بنفس رقم القائمة (BillId) ونفس النوع وعليه IsEdit. فالإشعار يصير:
--   صف محذوف وعنده بديل حي بنفس BillId ونفس النوع  → «تم تعديل القائمة» (من المبلغ القديم للجديد).
--   صف محذوف بلا بديل                               → «تم حذف القائمة».
-- يغيّر دالة murabba_app_notifications بس؛ ما يلمس بيانات.

CREATE OR REPLACE FUNCTION public.murabba_app_notifications(p_source uuid DEFAULT NULL, p_limit int DEFAULT 200)
RETURNS TABLE (source_id uuid, kind text, title text, by_user text, at timestamp, ref_id int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH u AS (SELECT us.source_id, us.pk, us.data->>'Name' nm FROM murabba.raw us WHERE us.tbl = 'Users'),
    gone_bills AS (
        SELECT b.source_id, b.data, b.pk,
               (SELECT n.data FROM murabba.raw n
                WHERE n.source_id = b.source_id AND n.tbl = 'Bills' AND n.gone_at IS NULL
                  AND n.data->>'BillId' = b.data->>'BillId' AND n.data->>'OperationType' = b.data->>'OperationType'
                  AND NOT coalesce((n.data->>'Deleted')::boolean, false) AND NOT coalesce((n.data->>'Removed')::boolean, false)
                ORDER BY (n.data->>'Id')::int DESC LIMIT 1) AS live
        FROM murabba.raw b
        WHERE b.tbl = 'Bills' AND b.gone_at IS NULL AND (p_source IS NULL OR b.source_id = p_source)
          AND (coalesce((b.data->>'Deleted')::boolean, false) OR coalesce((b.data->>'Removed')::boolean, false)))
    SELECT * FROM (
        SELECT i.source_id, 'item'::text, 'تم حذف المادة ' || coalesce(i.data->>'Name', ''), u.nm, (i.data->>'DeletedTime')::timestamp, (i.data->>'Id')::int
        FROM murabba.raw i LEFT JOIN u ON u.source_id = i.source_id AND u.pk = i.data->>'DeleteUserId'
        WHERE i.tbl = 'Items' AND i.gone_at IS NULL AND coalesce((i.data->>'Deleted')::boolean, false) AND (p_source IS NULL OR i.source_id = p_source)
        UNION ALL
        SELECT g.source_id,
               (CASE WHEN g.data->>'OperationType' = '9' THEN 'purchase' ELSE 'sale' END) || CASE WHEN g.live IS NOT NULL THEN '_edit' ELSE '' END,
               CASE WHEN g.live IS NOT NULL
                    THEN 'تم تعديل ' || coalesce(g.data->>'Explanation', 'القائمة ' || (g.data->>'BillId'))
                         || CASE WHEN (g.data->>'BillAmount1')::numeric IS DISTINCT FROM (g.live->>'BillAmount1')::numeric
                                 THEN ' (من ' || to_char((g.data->>'BillAmount1')::numeric, 'FM999,999,999,990') || ' إلى '
                                      || to_char((g.live->>'BillAmount1')::numeric, 'FM999,999,999,990') || ')' ELSE '' END
                    ELSE 'تم حذف هذه القائمة: ' || coalesce(g.data->>'Explanation', '#' || (g.data->>'BillId')) END,
               u.nm, coalesce((g.data->>'RemoveDate')::timestamp, (g.data->>'Date')::timestamp),
               coalesce((g.live->>'Id')::int, (g.data->>'Id')::int)
        FROM gone_bills g LEFT JOIN u ON u.source_id = g.source_id AND u.pk = g.data->>'DeleteUserId'
        UNION ALL
        SELECT o.source_id, 'bond', 'تم حذف سند بمبلغ ' || to_char((o.data->>'Amount1')::numeric, 'FM999,999,999,990') || coalesce(' — ' || nullif(o.data->>'Reason', ''), ''),
               u.nm, coalesce((o.data->>'DeletedDate')::timestamp, (o.data->>'Date')::timestamp), (o.data->>'Id')::int
        FROM murabba.raw o LEFT JOIN u ON u.source_id = o.source_id AND u.pk = o.data->>'DeleteUserId'
        WHERE o.tbl = 'Bonds' AND o.gone_at IS NULL AND coalesce((o.data->>'Deleted')::boolean, false) AND (p_source IS NULL OR o.source_id = p_source)
    ) z ORDER BY 5 DESC NULLS LAST LIMIT least(greatest(coalesce(p_limit, 200), 1), 1000);
END $$;
REVOKE ALL ON FUNCTION public.murabba_app_notifications(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.murabba_app_notifications(uuid, int) TO authenticated;
