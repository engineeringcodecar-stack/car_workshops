-- ============================================================================
--  Two inventory price permissions: selling and purchase (2026-12-19)
--
--  Abbas: «اكو سعر بيع وسعر شراء» — an account is given the selling price and/or the purchase
--  price, nothing per packaging. In employees.inventory_price_fields:
--    selling  = sell_price, price_unit1..3, special_price, price_wholesale
--    purchase = purchase_price, last_purchase_price
--  Accounts that see the selling price get the whole selling group; the default follows.
--  Idempotent and safe to re-run.
-- ============================================================================

ALTER TABLE public.employees ALTER COLUMN inventory_price_fields
    SET DEFAULT ARRAY['sell_price','price_unit1','price_unit2','price_unit3','special_price','price_wholesale']::TEXT[];

UPDATE public.employees e
SET inventory_price_fields = ARRAY(
    SELECT f FROM unnest(ARRAY['sell_price','purchase_price','special_price','price_wholesale','price_unit1','price_unit2','price_unit3','last_purchase_price']) f
    WHERE f = ANY (e.inventory_price_fields)
       OR (f IN ('sell_price','price_unit1','price_unit2','price_unit3','special_price','price_wholesale') AND 'sell_price' = ANY (e.inventory_price_fields))
       OR (f IN ('purchase_price','last_purchase_price') AND 'purchase_price' = ANY (e.inventory_price_fields)))
WHERE e.inventory_price_fields <> '{}';
