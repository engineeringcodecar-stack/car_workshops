-- ============================================================================
--  Selling below zero (2026-12-15)
--
--  Abbas: a material whose balance is 0 can still be sold; the balance then reads negative.
--  * inventory.quantity may go below zero (check_quantity_non_negative dropped);
--  * the sale-line trigger takes the quantity without the «الكمية غير كافية» refusal.
--  The import file still has to give a balance of 0 or more. Idempotent and safe to re-run.
-- ============================================================================

ALTER TABLE public.inventory DROP CONSTRAINT IF EXISTS check_quantity_non_negative;

CREATE OR REPLACE FUNCTION public.apply_inventory_sale_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  item public.inventory%rowtype;
  before_qty numeric(18,6);
  after_qty numeric(18,6);
begin
  if tg_op = 'INSERT' then
    select * into item from public.inventory where id = new.inventory_id for update;
    if not found then
      raise exception 'المادة المخزنية لم تعد موجودة.';
    end if;
    if item.branch_id is distinct from new.branch_id then
      raise exception 'المادة المحددة لا تتبع فرع الفاتورة.';
    end if;
    before_qty := coalesce(item.quantity, 0);
    -- No shortage check: a material is sold even when its balance is 0, and the balance goes negative
    -- (it is put right at the next stock count or purchase).
    after_qty := before_qty - new.stock_quantity;
    update public.inventory set quantity = after_qty where id = item.id;
    insert into public.inventory_transactions (
      branch_id, inventory_id, item_code, item_name, transaction_type,
      quantity_changed, quantity_before, quantity_after, reference_id, user_name
    ) values (
      new.branch_id, item.id, item.item_code, item.name, 'بيع منتج',
      -new.stock_quantity, before_qty, after_qty, new.report_id, 'نظام المبيعات'
    );
    return new;
  end if;

  if tg_op = 'DELETE' and old.inventory_id is not null then
    select * into item from public.inventory where id = old.inventory_id for update;
    if found then
      before_qty := coalesce(item.quantity, 0);
      after_qty := before_qty + old.stock_quantity;
      update public.inventory set quantity = after_qty where id = item.id;
      insert into public.inventory_transactions (
        branch_id, inventory_id, item_code, item_name, transaction_type,
        quantity_changed, quantity_before, quantity_after, reference_id, user_name
      ) values (
        old.branch_id, item.id, old.item_code, old.item_name, 'إرجاع بيع محذوف',
        old.stock_quantity, before_qty, after_qty, old.report_id, 'نظام المبيعات'
      );
    end if;
    return old;
  end if;
  return null;
end;
$function$;
