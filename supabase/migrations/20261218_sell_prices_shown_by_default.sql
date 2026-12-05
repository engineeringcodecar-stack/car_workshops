-- ============================================================================
--  Selling prices shown to the staff by default (2026-12-18)
--
--  Abbas (voice note, 2026-12-05): the selling price must show for the staff; only the other
--  prices are hidden. Every account that has no inventory price chosen yet gets the selling
--  prices (سعر العام and the packaging prices), and so does every new account.
--  Idempotent and safe to re-run.
-- ============================================================================

ALTER TABLE public.employees ALTER COLUMN inventory_price_fields
    SET DEFAULT ARRAY['sell_price','price_unit1','price_unit2','price_unit3']::TEXT[];

UPDATE public.employees
SET inventory_price_fields = ARRAY['sell_price','price_unit1','price_unit2','price_unit3']::TEXT[]
WHERE inventory_price_fields = '{}' AND role::TEXT NOT IN ('Owner', 'Admin');
