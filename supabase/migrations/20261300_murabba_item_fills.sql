-- 20261300_murabba_item_fills
-- تعبئات المواد مثل «مربعي»: كل مادة بالمربع بيها لحد 3 تعبئات (Fill1/Fill2/Fill3 = Fillings.Id، FillNumber = كم تعبئة مستعملة)،
-- VS1 = كم من التعبئة الثانية بالأولى، VS2 = كم من الثالثة بالثانية، وSalePrice1/2/3 سعر بيع كل تعبئة.
-- الكمية (Quantities.Number) وسعر الشراء (BuyPrice) بالتعبئة الأولى (الكبيرة).
-- murabba_app_items يرجّع هسه عمود fills: [{unit, per (كم منها بالتعبئة الأولى), price}] حتى الشاشة تعرض الرصيد
-- مفصّل (2 كارتون + 2 دبة + 2 لتر) أو بالتعبئة الكبيرة أو الصغيرة. بس قراءة؛ ما تتغير أي بيانات.

DROP FUNCTION IF EXISTS public.murabba_app_items(uuid, text, int, text, int, int);
CREATE FUNCTION public.murabba_app_items(p_source uuid DEFAULT NULL, p_search text DEFAULT NULL, p_group int DEFAULT NULL,
                                         p_sort text DEFAULT 'default', p_limit int DEFAULT 60, p_offset int DEFAULT 0)
RETURNS TABLE (source_id uuid, item_id int, name text, code text, group_name text, qty numeric, unit text,
               sale_price numeric, buy_price numeric, whole_price numeric, private_price numeric, sale_currency_id int, buy_currency_id int,
               fills jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT murabba.can_read() THEN RAISE EXCEPTION 'للإدارة بس'; END IF;
    RETURN QUERY
    WITH it AS (
        SELECT i.source_id, (i.data->>'Id')::int id, i.data->>'Name' nm, nullif(i.data->>'ItemCode', '') cd, (i.data->>'GroupId')::int gid,
               (i.data->>'Fill1')::text f1, (i.data->>'Fill2')::text f2, (i.data->>'Fill3')::text f3,
               coalesce(murabba.j_int(i.data, 'FillNumber'), 1) fn,
               coalesce(murabba.j_num(i.data, 'VS1'), 0) vs1, coalesce(murabba.j_num(i.data, 'VS2'), 0) vs2,
               (i.data->>'SalePrice1')::numeric sp, murabba.j_num(i.data, 'SalePrice2') sp2, murabba.j_num(i.data, 'SalePrice3') sp3,
               (i.data->>'BuyPrice')::numeric bp,
               (i.data->>'SalePriceWhole')::numeric wp, (i.data->>'SalePricePrivate')::numeric pp,
               (i.data->>'SaleCurrencyId')::int sc, (i.data->>'BuyCurrencyId')::int bc, (i.data->>'DateAdded')::timestamp added
        FROM murabba.raw i
        WHERE i.tbl = 'Items' AND i.gone_at IS NULL AND NOT coalesce((i.data->>'Deleted')::boolean, false)
          AND (p_source IS NULL OR i.source_id = p_source) AND (p_group IS NULL OR (i.data->>'GroupId')::int = p_group)
          AND (p_search IS NULL OR btrim(p_search) = '' OR i.data->>'Name' ILIKE '%' || btrim(p_search) || '%'
               OR coalesce(i.data->>'ItemCode', '') ILIKE '%' || btrim(p_search) || '%'
               OR EXISTS (SELECT 1 FROM murabba.raw bc WHERE bc.source_id = i.source_id AND bc.tbl = 'Barcodes' AND bc.gone_at IS NULL
                          AND bc.data->>'ItemId' = i.pk AND bc.data::text ILIKE '%' || btrim(p_search) || '%')))
    SELECT it.source_id, it.id, it.nm, it.cd, g.data->>'Name',
           coalesce((SELECT sum(qq.qty) FROM murabba.quantities qq JOIN murabba.sources s ON s.id = qq.source_id
                     WHERE qq.source_id = it.source_id AND qq.item_id = it.id AND NOT qq.deleted
                       AND (s.sales_store_ids IS NULL OR qq.store_id = ANY (s.sales_store_ids))), 0),
           nullif(fl1.data->>'Name', ''), it.sp, it.bp, it.wp, it.pp, it.sc, it.bc,
           jsonb_build_array(jsonb_build_object('unit', nullif(fl1.data->>'Name', ''), 'per', 1, 'price', it.sp))
           || CASE WHEN it.fn >= 2 AND it.vs1 > 0
                   THEN jsonb_build_array(jsonb_build_object('unit', nullif(fl2.data->>'Name', ''), 'per', it.vs1, 'price', it.sp2)) ELSE '[]'::jsonb END
           || CASE WHEN it.fn >= 3 AND it.vs1 > 0 AND it.vs2 > 0
                   THEN jsonb_build_array(jsonb_build_object('unit', nullif(fl3.data->>'Name', ''), 'per', it.vs1 * it.vs2, 'price', it.sp3)) ELSE '[]'::jsonb END
    FROM it
    LEFT JOIN murabba.raw g ON g.source_id = it.source_id AND g.tbl = 'Groups' AND g.pk = it.gid::text
    LEFT JOIN murabba.raw fl1 ON fl1.source_id = it.source_id AND fl1.tbl = 'Fillings' AND fl1.pk = it.f1
    LEFT JOIN murabba.raw fl2 ON fl2.source_id = it.source_id AND fl2.tbl = 'Fillings' AND fl2.pk = it.f2
    LEFT JOIN murabba.raw fl3 ON fl3.source_id = it.source_id AND fl3.tbl = 'Fillings' AND fl3.pk = it.f3
    ORDER BY CASE WHEN p_sort = 'price_desc' THEN -it.sp WHEN p_sort = 'price_asc' THEN it.sp END NULLS LAST,
             CASE WHEN p_sort = 'newest' THEN it.added END DESC NULLS LAST,
             CASE WHEN p_sort = 'oldest' THEN it.added END ASC NULLS LAST,
             CASE WHEN p_sort = 'za' THEN it.nm END DESC,
             CASE WHEN p_sort IN ('az', 'default') THEN it.nm END ASC,
             it.id
    LIMIT least(greatest(coalesce(p_limit, 60), 1), 500) OFFSET greatest(coalesce(p_offset, 0), 0);
END $$;
REVOKE ALL ON FUNCTION public.murabba_app_items(uuid, text, int, text, int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.murabba_app_items(uuid, text, int, text, int, int) TO authenticated;
