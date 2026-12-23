-- 20261290: one item per name inside a branch (owner, 2026-12-23: «احذف التكرار خلي المواد فريده… التكرار لنفس الفرع»).
-- A duplicate = two rows of public.inventory in the same branch whose names are equal after the import's
-- normalisation (letters and digits only, أ/إ/آ = ا، ى = ي، ة = ه, lower case). Found: القطاع 35 names
-- (34 empty copies added in المربع on 10/6/2026 + copies imported twice), قطع الغيار 11, الصناعية 1, الكراج 1.
--
-- Per name one row stays (the keeper), chosen in this order: has its packaging (unit1, not needs_packaging) →
-- has stock → most history (references) → lowest «ت». The keeper's name, quantity and prices stay as they are
-- (the next المربع import sets the count). Every reference to the other rows moves to the keeper: stock
-- movements, sales, used parts, targets, the sales plan, parts requests, announcements, name map, branch orders,
-- garage links, sales_order_lines, and the item id inside work orders' products (selected_services) — only the id,
-- nothing else of the work order changes. Then the other rows are removed.
--
-- Archive first, nothing is lost: archive.inventory_dedup_20261290 (every removed row, whole, with its keeper),
-- archive.inventory_dedup_20261290_reports (selected_services of every work order before the id change),
-- archive.inventory_dedup_20261290_refs (link / branch-order rows dropped because the keeper already had one).

CREATE TABLE IF NOT EXISTS archive.inventory_dedup_20261290 (
    removed_id uuid PRIMARY KEY, keeper_id uuid NOT NULL, branch_id uuid, name_key text,
    removed_row jsonb NOT NULL, keeper_row jsonb NOT NULL, archived_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS archive.inventory_dedup_20261290_reports (
    report_id uuid PRIMARY KEY, selected_services jsonb, archived_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS archive.inventory_dedup_20261290_refs (
    tbl text NOT NULL, row_data jsonb NOT NULL, archived_at timestamptz NOT NULL DEFAULT now());

CREATE TEMP TABLE dd_rows ON COMMIT DROP AS
WITH b AS (
    SELECT i.*, regexp_replace(translate(lower(i.name), 'أإآىةـ', 'اايه'), '[^[:alnum:]]', '', 'g') AS k
    FROM public.inventory i
), g AS (SELECT branch_id, k FROM b WHERE k <> '' GROUP BY 1, 2 HAVING count(*) > 1)
SELECT b.id, b.branch_id, b.k, b.quantity, b.murabba_id, b.unit1, b.needs_packaging, 0::int AS refs
FROM b JOIN g USING (branch_id, k);

UPDATE dd_rows d SET refs =
      (SELECT count(*) FROM public.inventory_transactions x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.used_parts x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.sales_history x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.inventory_sale_lines x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.sales_order_lines x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.employee_targets x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.sales_plan_items x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.parts_requests x WHERE x.inventory_id = d.id)
    + (SELECT count(*) FROM public.inventory_item_links x WHERE x.item_id = d.id OR x.garage_item_id = d.id)
    + (SELECT count(*) FROM public.branch_order_lines x WHERE x.source_inventory_id = d.id OR x.target_inventory_id = d.id);

CREATE TEMP TABLE dd_map ON COMMIT DROP AS
SELECT r.id AS removed_id, k.id AS keeper_id, r.branch_id, r.k
FROM (SELECT d.*, row_number() OVER (PARTITION BY branch_id, k ORDER BY
          (unit1 IS NOT NULL AND NOT COALESCE(needs_packaging, FALSE)) DESC, (COALESCE(quantity, 0) <> 0) DESC, refs DESC,
          CASE WHEN murabba_id ~ '^[0-9]+$' THEN murabba_id::bigint END NULLS LAST, id) AS rn
      FROM dd_rows d) r
JOIN (SELECT DISTINCT ON (branch_id, k) d.id, d.branch_id, d.k FROM dd_rows d
      ORDER BY branch_id, k, (unit1 IS NOT NULL AND NOT COALESCE(needs_packaging, FALSE)) DESC, (COALESCE(quantity, 0) <> 0) DESC, refs DESC,
          CASE WHEN murabba_id ~ '^[0-9]+$' THEN murabba_id::bigint END NULLS LAST, id) k
  ON k.branch_id = r.branch_id AND k.k = r.k
WHERE r.rn > 1;
CREATE UNIQUE INDEX ON dd_map (removed_id);

-- 1) archive the rows that go
INSERT INTO archive.inventory_dedup_20261290 (removed_id, keeper_id, branch_id, name_key, removed_row, keeper_row)
SELECT m.removed_id, m.keeper_id, m.branch_id, m.k, to_jsonb(r), to_jsonb(k)
FROM dd_map m JOIN public.inventory r ON r.id = m.removed_id JOIN public.inventory k ON k.id = m.keeper_id
ON CONFLICT (removed_id) DO NOTHING;

-- 2) references with no uniqueness: move to the keeper
UPDATE public.inventory_transactions x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.used_parts x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.sales_history x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.inventory_sale_lines x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.sales_order_lines x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.employee_targets x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.sales_plan_items x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.parts_requests x SET inventory_id = m.keeper_id FROM dd_map m WHERE x.inventory_id = m.removed_id;
UPDATE public.announcements x SET target_inventory_id = m.keeper_id FROM dd_map m WHERE x.target_inventory_id = m.removed_id;
UPDATE public.inventory_sales_name_map x SET target_id = m.keeper_id FROM dd_map m WHERE x.target_id = m.removed_id;
UPDATE public.branch_order_lines x SET source_inventory_id = m.keeper_id FROM dd_map m WHERE x.source_inventory_id = m.removed_id;
UPDATE public.inventory_item_links x SET garage_item_id = m.keeper_id FROM dd_map m WHERE x.garage_item_id = m.removed_id;

-- 3) unique ones: branch order lines (one line per item per order) and garage links (one per item)
INSERT INTO archive.inventory_dedup_20261290_refs (tbl, row_data)
SELECT 'branch_order_lines', to_jsonb(x) FROM public.branch_order_lines x JOIN dd_map m ON x.target_inventory_id = m.removed_id
WHERE EXISTS (SELECT 1 FROM public.branch_order_lines y WHERE y.order_id = x.order_id AND y.target_inventory_id = m.keeper_id);
DELETE FROM public.branch_order_lines x USING dd_map m
WHERE x.target_inventory_id = m.removed_id
  AND EXISTS (SELECT 1 FROM public.branch_order_lines y WHERE y.order_id = x.order_id AND y.target_inventory_id = m.keeper_id);
UPDATE public.branch_order_lines x SET target_inventory_id = m.keeper_id FROM dd_map m WHERE x.target_inventory_id = m.removed_id;

INSERT INTO archive.inventory_dedup_20261290_refs (tbl, row_data)
SELECT 'inventory_item_links', to_jsonb(x) FROM public.inventory_item_links x JOIN dd_map m ON x.item_id = m.removed_id
WHERE EXISTS (SELECT 1 FROM public.inventory_item_links y WHERE y.item_id = m.keeper_id);
DELETE FROM public.inventory_item_links x USING dd_map m
WHERE x.item_id = m.removed_id AND EXISTS (SELECT 1 FROM public.inventory_item_links y WHERE y.item_id = m.keeper_id);
UPDATE public.inventory_item_links x SET item_id = m.keeper_id FROM dd_map m WHERE x.item_id = m.removed_id;

-- 4) work orders: the item id inside products (selected_services), archived before. Their sale lines already
-- moved to the keeper (step 2), so the stock trigger is paused for this step only: re-syncing an old order would
-- recount every line with today's packaging (the dry run showed two items moving). Closed invoices allow it
-- through app.closed_edit (only the id changes: no total, discount or branch). Every item's quantity is
-- compared before and after: any change stops the whole migration.
CREATE TEMP TABLE dd_qty ON COMMIT DROP AS SELECT i.id, i.quantity FROM public.inventory i;
ALTER TABLE public.inspection_reports DISABLE TRIGGER work_order_stock;
SELECT set_config('app.closed_edit', 'on', true);
CREATE TEMP TABLE dd_reports ON COMMIT DROP AS
SELECT r.id, r.selected_services FROM public.inspection_reports r
WHERE r.selected_services IS NOT NULL
  AND EXISTS (SELECT 1 FROM dd_map m WHERE r.selected_services::text LIKE '%' || m.removed_id::text || '%');
INSERT INTO archive.inventory_dedup_20261290_reports (report_id, selected_services)
SELECT id, selected_services FROM dd_reports ON CONFLICT (report_id) DO NOTHING;
DO $r$
DECLARE rep record; m record; t text;
BEGIN
    FOR rep IN SELECT id, selected_services::text AS s FROM dd_reports LOOP
        t := rep.s;
        FOR m IN SELECT removed_id, keeper_id FROM dd_map LOOP
            IF position(m.removed_id::text IN t) > 0 THEN t := replace(t, m.removed_id::text, m.keeper_id::text); END IF;
        END LOOP;
        UPDATE public.inspection_reports SET selected_services = t::jsonb WHERE id = rep.id;  -- one update per order
    END LOOP;
END $r$;

SELECT set_config('app.closed_edit', '', true);
ALTER TABLE public.inspection_reports ENABLE TRIGGER work_order_stock;
DO $q$
DECLARE n int;
BEGIN
    SELECT count(*) INTO n FROM dd_qty q JOIN public.inventory i ON i.id = q.id WHERE i.quantity IS DISTINCT FROM q.quantity;
    IF n > 0 THEN RAISE EXCEPTION '20261290: % item quantities changed while moving work-order ids; nothing applied.', n; END IF;
END $q$;

-- 5) the removed rows go (whole rows are in archive.inventory_dedup_20261290)
DELETE FROM public.inventory i USING dd_map m WHERE i.id = m.removed_id;
