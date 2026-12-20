-- inventory_transactions: quantities as numeric.
--
-- quantity_changed / quantity_before / quantity_after were integer, so every
-- movement on a litre or partial-carton item was rounded when it was logged
-- (a sale of 4.917 was saved as 5, a balance of 12.5 as 13). The writers
-- (apply_inventory_sale_line, inventory_item_apply, import_inventory_rows,
-- apply_murabba_import) already pass numeric values; only the columns cut them.
--
-- integer -> numeric is lossless: existing rows keep their values exactly.
-- Rows logged before this change stay rounded (the true fraction was never
-- stored), nothing here rewrites them. No view depends on these columns.

ALTER TABLE public.inventory_transactions
    ALTER COLUMN quantity_changed TYPE numeric,
    ALTER COLUMN quantity_before  TYPE numeric,
    ALTER COLUMN quantity_after   TYPE numeric;

NOTIFY pgrst, 'reload schema';
