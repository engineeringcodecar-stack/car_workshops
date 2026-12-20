-- Data change (approved by the owner, 2026-12-20): the services (item_kind = 'service', set by 20261252:
-- 76 from «خدمات» + 9 from item_master) get balance 0, minimum 0 and no purchase price. Each balance change
-- is kept in inventory_transactions as «تحويل إلى خدمة» (nothing is deleted).
INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
    quantity_changed, quantity_before, quantity_after, user_name)
SELECT i.branch_id, i.id, i.item_code, i.name, 'تحويل إلى خدمة', -i.quantity, i.quantity, 0, 'مادة خدمية (20261253)'
FROM public.inventory i
WHERE i.item_kind = 'service' AND COALESCE(i.quantity, 0) <> 0;

UPDATE public.inventory
SET quantity = 0, min_quantity = 0, purchase_price = NULL, last_purchase_price = NULL
WHERE item_kind = 'service'
  AND (COALESCE(quantity, 0) <> 0 OR COALESCE(min_quantity, 0) <> 0 OR purchase_price IS NOT NULL OR last_purchase_price IS NOT NULL);

-- The six «بوشه ذراع رباط اوباما» parts (فرع قطع الغيار) stay materials: out of «خدمات» into «أخرى», marked
-- as classified by hand so the automatic classifier leaves them there.
DO $$ BEGIN
    IF to_regclass('public.product_categories') IS NOT NULL THEN
        UPDATE public.inventory
        SET main_category_id = (SELECT id FROM public.product_categories WHERE name = 'أخرى' LIMIT 1), classified_by_hand = TRUE
        WHERE id IN ('8a953f87-fb4b-4d52-99eb-591b9d98cec5', '68ef1f66-4054-40ac-9ed0-97b183ea5056',
                     '3518b2a7-dab8-46ad-ab28-18075fb9a8ab', 'b3f38cc3-7a07-4e5f-8e5e-e59e26a1c13d',
                     '3e806652-3978-46e9-8816-cb250f6afb3e', '641a874a-36d7-44fb-b3d5-59581aa23088')
          AND EXISTS (SELECT 1 FROM public.product_categories WHERE name = 'أخرى');
    END IF;
END $$;
