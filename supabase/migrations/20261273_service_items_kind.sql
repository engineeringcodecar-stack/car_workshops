-- 20261273 — Service items recorded as products (owner, 2026-12-22: «اكو بالصناعية مواد خدمية جاي تصير ضمن الطلبية»).
-- 40 stock items are labour, not goods: «اجور…», «فحص…», «تصفير فلنجات…», «تنظيف…», «تبديل…», «ميزانية…», «هزه»,
-- «بلنص اطار», «فتح عبوة/كيس», «سحب من بطاقة الورشة», «بيع دهن محروق», «لحيم -ستد». 35 at الصناعية, 2 at القطاع,
-- 1 at المجر (+ 2 at الصناعية named by hand). Chosen by name AND no purchase price ever (purchase and last purchase 0),
-- so no material with a cost is touched; «فرع قطع الغيار» (car parts like «بوشه … ميزانيه») is left out.
-- They become item_kind 'service': out of the orders and the stock summary, sold as labour. The trigger
-- inventory_service_no_stock sets their quantity and minimum to 0; the old values are kept in
-- archive.inventory_kind_20261273 first. Nothing is deleted.
CREATE SCHEMA IF NOT EXISTS archive;
CREATE TABLE IF NOT EXISTS archive.inventory_kind_20261273 AS
SELECT i.id, i.branch_id, i.name, i.item_kind, i.quantity, i.min_quantity, now() AS archived_at
FROM public.inventory i WHERE false;

WITH ids(id) AS (VALUES
    ('d34467f7-1852-4ac9-aae7-2aec050aaa6b'::uuid),
    ('eb11ba5e-297e-4a1e-b0f6-6b328209e446'::uuid),
    ('f1bf0c74-0332-4952-ab81-01af6905a38b'::uuid),
    ('d9590245-f8c6-4af5-9d5b-af4ce64f9797'::uuid),
    ('ad3fbe4e-9084-4377-b81f-23c0c6a30665'::uuid),
    ('16981e5c-dd65-4b81-8dd7-e4f8507712de'::uuid),
    ('b08b6505-39ce-4b8c-93d2-c7b3139a30be'::uuid),
    ('fc2d0e12-dcbb-4c99-b3d2-21308c9f1a19'::uuid),
    ('dcc2795a-104d-475a-a4cb-7422af7fe5f1'::uuid),
    ('17f29a09-e86a-48c7-948c-31b226a070ba'::uuid),
    ('38786336-a6b0-4a2f-982d-ab4adf804e66'::uuid),
    ('3d19db13-5bdc-4a59-8143-c8191d4334b0'::uuid),
    ('7178cb28-4ce2-4626-9faa-7c5e5e092593'::uuid),
    ('b2270906-b243-4f81-ba52-d5d0b152460c'::uuid),
    ('399545b7-3bfc-496f-8d96-d65111e07da7'::uuid),
    ('af063ea4-2e44-490c-93e0-79489c8a71b6'::uuid),
    ('ab53e6c6-b0d5-4eaa-8097-72a343311baa'::uuid),
    ('b2a6f2fd-d7a9-46e8-8436-79bc5d66a555'::uuid),
    ('c098c1f3-7e9e-4b7e-901a-d7769d1d1a18'::uuid),
    ('c3ce9494-24d3-450e-bb92-14fbbe25b1cb'::uuid),
    ('ca1bddd9-fa31-4d6c-b39d-1dd126b14738'::uuid),
    ('563e5a9a-20b3-446a-89af-973cfebb4ef4'::uuid),
    ('4e80b807-f9df-4c80-8add-6aa90424e367'::uuid),
    ('b5a021dc-3f1c-4402-baf7-fbc50a4998c2'::uuid),
    ('c69487ef-e823-463b-9959-e98c895fed4c'::uuid),
    ('e0f2683c-d357-452d-a1da-ca73126105a3'::uuid),
    ('a628b2fc-1e3f-4553-ad28-2f3ca1491a10'::uuid),
    ('08c937d3-d7b8-4c80-b763-616c40b46a37'::uuid),
    ('5708a649-a4a8-4e4d-b42f-d251a2bf7e41'::uuid),
    ('dcad4b4d-edae-4e32-b16e-a24e2bca6e82'::uuid),
    ('f266a1cf-9e42-4c5a-bb24-4bf143ec72dd'::uuid),
    ('945b4e0d-db8c-4910-b33e-6d5f2e6fbedb'::uuid),
    ('3b0a4d90-36cd-496c-9796-2991fe58a42a'::uuid),
    ('31986879-67fa-4993-b9ec-671cac75dd5c'::uuid),
    ('88aa5afa-71f9-41cf-ac4b-c235b8c449b2'::uuid),
    ('38cbcb18-0938-48c7-9b1a-c9a7cbd8109e'::uuid),
    ('9d802cd9-fe69-4749-bd18-a79b815ac2a2'::uuid),
    ('06255aa8-f9d8-432a-8f93-bf11f3d33e8e'::uuid),
    ('d8c66986-6a37-4c57-8f00-7d99b9bf1a90'::uuid),
    ('917d4346-a81d-41a9-9d9a-0f7e61ad009d'::uuid)
), arch AS (
    INSERT INTO archive.inventory_kind_20261273 (id, branch_id, name, item_kind, quantity, min_quantity, archived_at)
    SELECT i.id, i.branch_id, i.name, i.item_kind, i.quantity, i.min_quantity, now()
    FROM public.inventory i JOIN ids USING (id)
    WHERE i.item_kind IS DISTINCT FROM 'service'
      AND NOT EXISTS (SELECT 1 FROM archive.inventory_kind_20261273 a WHERE a.id = i.id)
    RETURNING id
)
UPDATE public.inventory i SET item_kind = 'service'
FROM arch WHERE arch.id = i.id;

REVOKE ALL ON archive.inventory_kind_20261273 FROM PUBLIC, anon, authenticated;
