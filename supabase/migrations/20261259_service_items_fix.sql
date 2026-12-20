-- Service items, put right (owner, 2026-12-20).
--
-- On 2026-12-20 16:07–16:10 the old template import («استيراد رصيد») wrote balances onto 32 items marked
-- item_kind = 'service'. The list was reviewed by the owner:
--   1) 28 are real materials (tyres, oils, coolant, filters, discs, wipers), and 5 more with no balance
--      (WD40, SP1546, three «شرح» front shocks): back to item_kind 'product', the balance is kept, and the main category moves out of «خدمات» to the right one (classified by hand,
--      so the automatic classifier leaves it there).
--   2) 4 are real services (اجور فتح كيس، تعديل ويل، سحب زيت محترك ×2): balance 0 and minimum 0, each change
--      kept in inventory_transactions as «تحويل إلى خدمة». «تعديل ويل» moves from «أخرى» to «خدمات».
--   3) A guard on inventory: an item with item_kind = 'service' is always saved with quantity 0 and
--      min_quantity 0, whatever writes it (the old import that is still on the site included).
--   4) A guard on inventory_transactions: no movement is written for a service (the old import would log
--      «0 ← 9» while the balance stays 0). The one row kept is the change to 0 itself (quantity_after 0,
--      quantity_changed not 0): «تحويل إلى خدمة» when an item becomes a service, so its last balance stays
--      on record.
-- Nothing is deleted.

DO $$
DECLARE v_n INTEGER;
BEGIN
    -- 1) Materials back to 'product', each into its category.
    WITH m(id, cat) AS (VALUES
        ('a6f07014-29c5-4a5d-a57b-a1bae1323bf0'::uuid, 'فلاتر'),   -- K_N فلتر زيت SO-7026
        ('c8a09558-2fc8-4134-ae0b-442acb998cc9', 'فلاتر'),         -- K-N فلتر زيت SO-1002
        ('616fa735-ac19-414f-8d3d-112175df14fd', 'فلاتر'),         -- PF45 WOLF
        ('2c15379d-75f6-4338-8b2c-61e60bb4a688', 'فلاتر'),         -- فلتر كير جورني + افنجر + كرفان 3600خاكي 181
        ('bfcad230-d589-44df-9077-bf170e21e21d', 'إطارات'),        -- تاير اسكلير 2026 195/65/15
        ('62c542bc-34ec-43eb-b1bf-bcc12f8a993d', 'إطارات'),        -- 205/55/16
        ('13ed45a1-3d65-4014-b675-26eb20620c8f', 'إطارات'),        -- 205/65/15
        ('8ce7bd52-18ba-4aff-b4e3-80dad0646ac9', 'إطارات'),        -- 205/70/15
        ('bbd3891d-2cea-48cf-811f-c043cf56f8d7', 'إطارات'),        -- 215/60/16
        ('39a75ddf-3d9e-4fbb-953e-c9da2c232f5d', 'إطارات'),        -- 225/55/17
        ('b622beeb-0296-4afe-8cd3-c518e33f7173', 'إطارات'),        -- 225/60/17
        ('45b6a758-512f-4dae-982c-e169b0bef2e1', 'إطارات'),        -- 235/50/18
        ('8f5f566e-d070-4f48-a5e4-731312be096b', 'إطارات'),        -- 235/55/19
        ('ee2936e1-7340-473e-8df8-797317dc5d6b', 'إطارات'),        -- 235/60/16
        ('26845f78-2013-4938-9f13-0bdfe97c0280', 'إطارات'),        -- 245/45/20
        ('249e7818-3116-4eed-940e-c77309905472', 'إطارات'),        -- 255/50/20
        ('e48f2c0c-21d9-4984-ab43-c4cc65bc74e8', 'دسكات وفرامل'),  -- دسكات سورنتو
        ('4af379d8-024b-4c18-a887-b9fe64b132ac', 'زيوت'),          -- شل (SL)10w30 HX5
        ('e898a9b4-4880-4741-b531-37d4465f721f', 'زيوت'),          -- شل 0W30 ULTRA X (SP)
        ('fb2bb056-8d4f-47f9-bfbd-e204a89b9558', 'زيوت'),          -- شل 0W40 ULTRA (SP)
        ('600b5140-15f0-4379-9fb6-302474703eec', 'زيوت'),          -- شل 10W40 HX6 (SP)
        ('9926fcd8-1265-4005-9906-369d8fe5473a', 'زيوت'),          -- شل 5W20 HX7 (SP)
        ('73ddaf55-aafa-4299-988a-73be056a9ba2', 'زيوت'),          -- شل 5W30 HX8 (SP)
        ('9ee4b5d5-3036-47cf-abc7-2648119416a1', 'زيوت'),          -- شل 5w30 ULTRA
        ('199f03fb-f0fd-4145-a671-dde22d87b45b', 'ماء راديتر'),    -- ماء اخضر مانول 1L
        ('6a4d40f9-96c2-4e50-a1eb-fdc52f5e4495', 'ماء راديتر'),    -- ماء امريكي 1L احمر
        ('d99419f7-68c0-4b94-8653-52aa8f062717', 'ماء راديتر'),    -- ماء امريكي 1L اخضر
        ('9912ea70-6050-40aa-9508-79fe3424056d', 'ماسحات'),        -- ماسحات بوش جوكر حجم 24
        -- five more with no balance (owner, 2026-12-20)
        ('b173c6b1-1ced-4189-9162-25116a95a440', 'مضافات ومنظفات'), -- WD40
        ('346d665d-6a81-41af-9f27-284101f01647', 'أخرى'),          -- SP1546
        ('10247e35-cb82-467e-86d5-a469fe88c270', 'أخرى'),          -- شرح لاريدو 2016 امامي مكسيكا 36ملم
        ('e46d6a40-b245-4a80-8ea2-578b352d2ca4', 'أخرى'),          -- شرح ماليبو امامي
        ('de447aff-03d4-43ef-8f97-4f8e3c5ad91f', 'أخرى'))          -- شرح ماليبو امامي 477 كيس شفاف
    UPDATE public.inventory i
    SET item_kind = 'product', main_category_id = c.id, classified_by_hand = TRUE
    FROM m JOIN public.product_categories c ON c.name = m.cat
    WHERE i.id = m.id AND i.item_kind = 'service';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 33 THEN RAISE EXCEPTION '20261259: expected 33 materials, found %', v_n; END IF;

    -- 2) The four real services: balance and minimum to 0, the change logged.
    INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
        quantity_changed, quantity_before, quantity_after, user_name)
    SELECT i.branch_id, i.id, i.item_code, i.name, 'تحويل إلى خدمة', -i.quantity, i.quantity, 0, 'تصحيح الخدمات (20261259)'
    FROM public.inventory i
    WHERE i.id IN ('112e5001-0f34-453c-bbff-dc426d269ed6', 'fb90833b-5d09-4d80-94dc-02dc7d4b9b48',
                   '8b1f14d7-bd63-45cc-89a7-b0b6f76495b2', 'f9441278-4707-4003-a2ff-540553b4df79')
      AND i.item_kind = 'service' AND COALESCE(i.quantity, 0) <> 0;

    UPDATE public.inventory
    SET quantity = 0, min_quantity = 0,
        main_category_id = CASE WHEN id = 'fb90833b-5d09-4d80-94dc-02dc7d4b9b48'
                                THEN (SELECT id FROM public.product_categories WHERE name = 'خدمات' LIMIT 1)
                                ELSE main_category_id END
    WHERE id IN ('112e5001-0f34-453c-bbff-dc426d269ed6', 'fb90833b-5d09-4d80-94dc-02dc7d4b9b48',
                 '8b1f14d7-bd63-45cc-89a7-b0b6f76495b2', 'f9441278-4707-4003-a2ff-540553b4df79')
      AND item_kind = 'service';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 4 THEN RAISE EXCEPTION '20261259: expected 4 services, found %', v_n; END IF;
END $$;

-- 3) The guard: a service never holds stock.
CREATE OR REPLACE FUNCTION public.inventory_service_no_stock()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.item_kind = 'service' THEN
        NEW.quantity := 0;
        NEW.min_quantity := 0;
    END IF;
    RETURN NEW;
END $$;
COMMENT ON FUNCTION public.inventory_service_no_stock() IS
    'BEFORE INSERT OR UPDATE on inventory: an item with item_kind = service is saved with quantity 0 and min_quantity 0 (20261259).';

DROP TRIGGER IF EXISTS inventory_service_no_stock ON public.inventory;
CREATE TRIGGER inventory_service_no_stock
    BEFORE INSERT OR UPDATE ON public.inventory
    FOR EACH ROW EXECUTE FUNCTION public.inventory_service_no_stock();

-- 4) The guard on the moves: a service has no stock movements.
CREATE OR REPLACE FUNCTION public.inventory_transactions_skip_service()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.inventory_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.inventory i WHERE i.id = NEW.inventory_id AND i.item_kind = 'service')
       AND NOT (COALESCE(NEW.quantity_after, 0) = 0 AND COALESCE(NEW.quantity_changed, 0) <> 0) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END $$;
COMMENT ON FUNCTION public.inventory_transactions_skip_service() IS
    'BEFORE INSERT on inventory_transactions: a movement of a service is not written, except its change to 0 (20261259).';

DROP TRIGGER IF EXISTS inventory_transactions_skip_service ON public.inventory_transactions;
CREATE TRIGGER inventory_transactions_skip_service
    BEFORE INSERT ON public.inventory_transactions
    FOR EACH ROW EXECUTE FUNCTION public.inventory_transactions_skip_service();
