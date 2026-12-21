-- The manager's stock features are taken out of «الملخص المخزني» (owner, 2026-12-21). Their two functions,
-- from 20261251, are archived: moved to the schema «archive» (as the item_master tables were) and no longer
-- callable by the app. Nothing is dropped; no table, column or row changes.
--   inventory_insights(p_days)  : the six sub-tabs (البيع والربح، المشتريات، الراكد، الجرد، التنبيهات، حالة المخزن)
--   inventory_item_detail(p_id) : the item screen
-- What stays in public: inventory_summary, inventory_breakdown, inventory_ledger_base_qty, inventory_stock_state,
-- inventory_last_sales (the original summary uses them) and inventory_oversight («الرقابة», kept).
-- To bring one back: ALTER FUNCTION archive.<name>(...) SET SCHEMA public; GRANT EXECUTE ... TO authenticated.

CREATE SCHEMA IF NOT EXISTS archive;

REVOKE ALL ON FUNCTION public.inventory_insights(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_item_detail(UUID) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.inventory_insights(INTEGER) SET SCHEMA archive;
ALTER FUNCTION public.inventory_item_detail(UUID) SET SCHEMA archive;
COMMENT ON FUNCTION archive.inventory_insights(INTEGER) IS 'Archived 2026-12-21 (20261260): the manager''s sub-tabs, taken out of «الملخص المخزني».';
COMMENT ON FUNCTION archive.inventory_item_detail(UUID) IS 'Archived 2026-12-21 (20261260): the manager''s item screen, taken out of «الملخص المخزني».';

NOTIFY pgrst, 'reload schema';
