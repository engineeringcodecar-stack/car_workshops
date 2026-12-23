-- 20261279_sales_name_map
-- «المبيعات … N سطر ما انحسب» (owner, 2026-12-23: «انت حل المشكلة»).
-- 249 sales lines over 90 days (80 names) were not counted in the orders. A name map decides them once per
-- branch + name (+ unit): «ignore» (a service, an outside purchase, an item the branch no longer keeps) or «link»
-- (the system item it is, with how much of that item's stock unit one sold unit is). Lines already counted are
-- never touched; the map only answers lines that were skipped.
--   inventory_order_sales_lines_raw  = the function as it was (20261276), renamed.
--   inventory_order_sales_lines      = raw + the map; every caller (branch needs, purchase order, sales check) gets it.
-- Also, with no map row: a name starting «اجور» or ending «خارجي» is a service / outside purchase and drops out.

CREATE TABLE IF NOT EXISTS public.inventory_sales_name_map (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    branch_id   uuid NOT NULL REFERENCES public.branches(id),
    name_key    text NOT NULL,                     -- btrim(inventory_norm(sold name))
    unit_key    text NOT NULL DEFAULT '',          -- '' = any unit, else the sold unit as written
    action      text NOT NULL CHECK (action IN ('ignore', 'link')),
    target_id   uuid REFERENCES public.inventory(id),
    factor      numeric CHECK (factor > 0),        -- stock units of target per 1 sold unit; NULL = the item's own units
    note        text,
    created_by  uuid DEFAULT auth.uid(),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (branch_id, name_key, unit_key),
    CHECK (action = 'ignore' OR target_id IS NOT NULL)
);
ALTER TABLE public.inventory_sales_name_map ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_sales_name_map FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.inventory_order_sales_lines(date, date, uuid[]) RENAME TO inventory_order_sales_lines_raw;
REVOKE ALL ON FUNCTION public.inventory_order_sales_lines_raw(date, date, uuid[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.inventory_order_sales_lines(p_from date, p_to date, p_branches uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(branch_id uuid, inventory_id uuid, base_qty numeric, src text, sold_day date, item_name text, qty numeric, unit text, total numeric, why text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
    WITH r AS (SELECT * FROM public.inventory_order_sales_lines_raw(p_from, p_to, p_branches)),
    j AS (
        SELECT r.*, m.action, m.target_id, m.factor,
               CASE WHEN m.action = 'link' THEN COALESCE(r.qty * m.factor, public.inventory_ledger_base_qty(t, r.qty, r.unit)) END AS mq
        FROM r
        LEFT JOIN LATERAL (
            SELECT x.action, x.target_id, x.factor FROM public.inventory_sales_name_map x
            WHERE r.why IS NOT NULL AND x.branch_id = r.branch_id AND x.name_key = btrim(public.inventory_norm(r.item_name))
              AND x.unit_key IN ('', btrim(COALESCE(r.unit, '')))
            ORDER BY x.unit_key DESC LIMIT 1) m ON true
        LEFT JOIN public.inventory t ON t.id = m.target_id
    )
    SELECT j.branch_id,
           CASE WHEN j.action = 'link' THEN j.target_id ELSE j.inventory_id END,
           CASE WHEN j.action = 'link' THEN j.mq ELSE j.base_qty END,
           j.src, j.sold_day, j.item_name, j.qty, j.unit, j.total,
           CASE WHEN j.action = 'link' THEN CASE WHEN j.mq IS NULL THEN 'unit' END ELSE j.why END
    FROM j
    WHERE NOT (j.why IS NOT NULL AND (j.action = 'ignore'
               OR (j.action IS NULL AND (j.item_name ~ '^\s*(اجور|أجور)(\s|$)' OR j.item_name ~ 'خارجي\s*$'))))
$function$;
REVOKE ALL ON FUNCTION public.inventory_order_sales_lines(date, date, uuid[]) FROM PUBLIC, anon, authenticated;

-- The decisions (from the 90 days to 23/12; name, unit sold, price per unit against the item's price).
INSERT INTO public.inventory_sales_name_map (branch_id, name_key, unit_key, action, target_id, factor, note)
SELECT v.b::uuid, btrim(public.inventory_norm(v.n)), v.u, v.a, v.t::uuid, v.f, v.note
FROM (VALUES
    -- الصناعية: services and one-off outside purchases
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'جلي لايتات', '', 'ignore', NULL, NULL::numeric, 'خدمة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'تقسيم لايت', '', 'ignore', NULL, NULL, 'خدمة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'شراء بكره لكزز', '', 'ignore', NULL, NULL, 'شراء من برة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'حدادية بزون', '', 'ignore', NULL, NULL, 'قطعة مرة وحدة، ما مخزونة'),
    -- الصناعية: sold in Murabba, no item in the system any more
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'كوست شمسي H7 T100', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'كشافات ليد طلقة', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'مصباح (H4) شمسي AKE', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'مصباح (H1) شمسي AKE', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'مصباح (H11) شمسي AKE', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'مصباح (9005) مستر ليد ابيض', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'مصباح (H11)  مستر ليد ابيض', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'مصباح (H4) مستر ليد ابيض', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'عدسات القردة ليزر', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'واشر قبق ولفات ماليبو', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر بانزين 21200', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'شمعات الاحتراق: بلك 41-51', '', 'ignore', NULL, NULL, 'مكتوبة باليد، ما معروفة المادة'),
    -- الصناعية: links
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'شمعات الاحتراق: بلك 55/10060', '', 'link', 'a6b31f74-876f-44e3-a89c-deba03acf517', 1, 'بلك 0060/55، نفس السعر'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فالفولاين ATF ماكس  لايف MULTE VEACHLE', '', 'link', '01f99742-6e9d-4243-803b-c86b901237fa', 1.0/6, 'لتر = قطعة، الكارتون 6'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر شوته موبس L1000', '', 'link', '4f382b50-7518-4484-a1ca-910e53ccb5a3', 1, 'فلتر شوته L1000 موبس'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فيول سست�� وسط', '', 'link', 'fc5b9b59-a894-4b0c-959e-4211607d6be5', 1, 'فيول سستم وسط'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'ماء احمر مانول 5L', '', 'link', '43452cfd-7939-4022-abd4-5fe8ca6a014f', 0.25, 'دبة، الكارتون 4'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'ماء اخضر مانول 5L', '', 'link', '311dedda-c03a-47f0-a568-52041733f90a', 0.25, 'دبة، الكارتون 4'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'ماء مانول اخضر 5L مخفف', '', 'link', '311dedda-c03a-47f0-a568-52041733f90a', 0.25, 'دبة، الكارتون 4'),
    -- الصناعية: the item's only unit «كارتون» is one piece (its price is the piece price)
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت WOLF (35504)', 'قطعة', 'link', '3c9d5476-5c52-4fd7-814b-a21c492147ce', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت WOLF (PF-48 )', 'قطعة', 'link', '36139001-245e-45a6-9238-87392a979b19', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت جارجر 3600 349AB CAR4U', 'قطعة', 'link', '0b97658d-d437-48be-ba5b-7e65e4e53bc5', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت كارتون WOLF (349)', 'قطعة', 'link', '2c548525-1ddc-48b0-8061-a1d07ad4a709', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت WOLF (2M000)', 'قطعة', 'link', '9aeb9c8a-cb07-4f0c-a91d-e4726aa11652', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت WOLF (31U0B)', 'قطعة', 'link', 'f88cd01f-8d9f-4d00-8df0-a7f46f65f9e2', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر دهن لاندكروز 6 سلندر ( A210664 )', 'قطعة', 'link', '1bee3cf7-f7d5-4bca-8fd4-0ea09ee9f64f', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت نيسان طويل 31U00 CAR4U', 'قطعة', 'link', '78ff372a-c3f5-4585-ba8e-f3081aaf6736', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر بانزين 50150', 'قطعة', 'link', 'b700232c-57e4-494f-9284-de1ebac6af94', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر زيت فولدكس كارتون 2S000', 'قطعة', 'link', '9919f560-4b73-4e61-8b77-81b6fc955f08', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'فلتر تبريد KEEP L1000', 'قطعة', 'link', 'f3df54b6-b960-4d26-92f3-88086699bcf5', 1, 'كارتون = قطعة'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'تاير اسكلير 2026 235/50/18', 'تك', 'link', '45b6a758-512f-4dae-982c-e169b0bef2e1', 1, 'كارتون = تاير'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'شمعات الاحتراق: 75*85', 'خدمة', 'link', 'e6247e06-d87f-4a87-8059-eaec244bf1ce', 1, 'نفس السعر'),
    ('a9d32e9b-57ba-4d58-aced-8fe797113ea7', 'هايدروليك الكير: دهن هايدروليك ستيرلنك ATF LV', 'خدمة', 'link', '1b74afe6-fdca-495b-bca3-2f4693a34cf2', 4, '100,000 = 4 × 25,000'),
    -- القطاع: services and items it no longer keeps
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'تبديل زيت خارجي', '', 'ignore', NULL, NULL, 'خدمة'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'car 4U PF63', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فلتر 570', '', 'ignore', NULL, NULL, 'بلا سعر وبلا مادة'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فلتر شوته KEEP 2G000', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'ماء احمر مانول 1L', '', 'ignore', NULL, NULL, 'ما لها مادة بالنظام'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'الماسحات: vp حجم 16+26', '', 'ignore', NULL, NULL, 'مادتين بسطر واحد'),
    -- القطاع: links
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فلتر زيت ايراني 1109.N2', '', 'link', '81627b9c-f8f6-49fd-890f-bb592ba8a0a5', 1, 'فلتر زيت ايراني WOLF (1109N2)'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فلتر دراجات بوكسر', '', 'link', '864ccf15-c92b-4aa7-a475-7570295fa2f2', 1, 'فلتر دهن بوكسر'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فالفولاين احمر 1L 5w30', '', 'link', 'b23a70af-0362-46a5-b754-03e465d2dbbc', NULL, 'فالفولاين احمر 5w30 (لتر)'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فالفولاين رصاصي 10W30 1L', '', 'link', '4475c19d-992f-4f30-a497-59f6cd932d25', 1/14.19, 'فالفولاين رصاصي 10w30، لتر'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فالفو لاين 10W30 رصاصي بريميوم', '', 'link', '8710de64-c1c7-4802-9a74-681ee8c0c653', 1/14.19, 'فالفولاين 10W30 رصاصي بريميوم، لتر'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'الماسحات: ماسحه خلفيه حجم 12', '', 'link', 'eb011c54-8ab8-4282-a3d7-479d79475ad3', 0.05, 'ماسحة جوكر خلفية 12، الكارتون 20'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فلتر زيت المحرك: فلتر دهن لبة كيا موهافي 4U', '', 'link', 'b76f845b-ab37-41b6-9fda-b6bae4ffc562', 1, 'فلتر دهن لبة كيا موهافي (3C250)'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فلتر شوته Keep (3M000)', '', 'link', 'ef211b4f-7f32-403b-ad52-bb864b3a0f9b', 1, 'فلتر تبريد Keep ( 3M000)'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'قلتر زيت تيباو 48', '', 'link', 'fd2884df-0e41-4c3a-839d-78e1f44d67b8', 1, 'فلتر زيت تيباو PF48'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فلتر زيت فورد CAR4U AA5Z LS500', '', 'link', 'd3220e6e-a919-4948-a3c7-aa71775fdf56', 1, 'فلتر زيت فورد CAR4U AA5Z 714، نفس السعر'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'فالفولاين 10W40 دراجات', 'لتر', 'link', '69b02e32-4666-434e-afd2-a970e12a6d66', 1.0/6, 'لتر = دبة، الكارتون 6'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'كولف 10W30', 'لتر', 'link', '8bc871e5-a1e8-4513-84a7-3373d4caf112', 1, 'لتر = قنينة'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'موتل 8100 0w20', 'لتر', 'link', '46fbd1b5-0f38-4467-908b-a22ba2bec870', 0.05, 'كارتون 4 دبة × 5 لتر'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'موتل 8100 5W30', 'لتر', 'link', '32ddbfb9-4adb-4f6c-9b47-42d1791ffe14', 0.05, 'كارتون 4 دبة × 5 لتر'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'موتل 8100 5W30', 'دبة', 'link', '32ddbfb9-4adb-4f6c-9b47-42d1791ffe14', 0.25, 'كارتون 4 دبة'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'ميغوين 5w30 احمر', 'لتر', 'link', 'b950b23c-a7f4-4594-b5bc-c3460353b4c9', 0.05, 'كارتون 4 دبة × 5 لتر'),
    ('62d96405-eab3-4f45-b337-f131f8f42540', 'موتل 6100 5w20', 'لتر', 'link', '4892bf55-cda7-41fe-b3a3-eb1caf913189', 0.0625, 'الكارتون 16 لتر (208,000 ÷ 13,000)'),
    -- المجر
    ('71228c07-ec29-41fe-87e3-5cb618d499c6', 'كاسنرول دراجات 20W50GTX', '', 'link', '47cf0d44-6bae-4223-986f-244ccd2874d8', 1, 'كاسترول gtx 20w50')
) AS v(b, n, u, a, t, f, note)
ON CONFLICT (branch_id, name_key, unit_key) DO NOTHING;
