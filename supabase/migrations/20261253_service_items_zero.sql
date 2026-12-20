-- Data change (owner approval needed on the list first): the existing services (item_kind = 'service',
-- set by 20261252) get balance 0, minimum 0 and no purchase price. Each balance change is kept in
-- inventory_transactions as «تحويل إلى خدمة» (nothing is deleted).
INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
    quantity_changed, quantity_before, quantity_after, user_name)
SELECT i.branch_id, i.id, i.item_code, i.name, 'تحويل إلى خدمة', -i.quantity, i.quantity, 0, 'مادة خدمية (20261253)'
FROM public.inventory i
WHERE i.item_kind = 'service' AND COALESCE(i.quantity, 0) <> 0;

UPDATE public.inventory
SET quantity = 0, min_quantity = 0, purchase_price = NULL, last_purchase_price = NULL
WHERE item_kind = 'service'
  AND (COALESCE(quantity, 0) <> 0 OR COALESCE(min_quantity, 0) <> 0 OR purchase_price IS NOT NULL OR last_purchase_price IS NOT NULL);
