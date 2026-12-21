-- Import / count update: an item whose balance is negative now (sold before it was counted; selling below zero
-- stays allowed) gets the counted number plus that negative balance, so the sales are not lost:
--   balance -5, the file says 15 -> 10.   Balance 0 or more: the file's number, as before.
-- Applies to every mode that sets the count (full, new, quantities); prices and purchases do not change.
-- The movement is written as before: inventory_transactions (استيراد رصيد / تحديث كمية, before and after) and
-- audit_log (the existing audit trigger on inventory). The result adds negative_offset: how many items it applied to.
-- Nothing else in the function changes.

CREATE OR REPLACE FUNCTION public.import_inventory_rows(p_mode text, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  row_data jsonb;
  branch_key uuid;
  item_key text;
  existing public.inventory%rowtype;
  existed_before boolean;
  before_qty numeric(18,6);
  after_qty numeric(18,6);
  inserted_count integer := 0;
  updated_count integer := 0;
  missing_count integer := 0;
  offset_count integer := 0;
begin
  if auth.uid() is null then raise exception 'يجب تسجيل الدخول.'; end if;
  -- الصلاحيات: «يستورد ملف المخزن» with both prices (a file carries every price); without
  -- «كل الفروع» only the account's own branch.
  if not (public.has_permission('inventory.import') and public.has_permission('inventory.price_sell') and public.has_permission('inventory.price_purchase')) then
    raise exception 'استيراد المخزن يحتاج صلاحية «يستورد ملف المخزن» مع سعر البيع وسعر الشراء.';
  end if;
  if not public.has_permission('inventory.all_branches') and exists (
    select 1 from jsonb_to_recordset(p_rows) as x(branch_id uuid)
    where x.branch_id is distinct from (select e.branch_id from public.employees e where e.auth_id = auth.uid() and e.archived_at is null limit 1)
  ) then
    raise exception 'تستورد لفرعك فقط.';
  end if;
  if p_mode not in ('full','new','quantities','prices') then raise exception 'نوع الاستيراد غير معروف.'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'لا توجد صفوف صالحة للاستيراد.';
  end if;
  if jsonb_array_length(p_rows) > 10000 then raise exception 'الملف يتجاوز حد 10,000 صف في الدفعة الواحدة.'; end if;

  if exists (
    select 1 from jsonb_to_recordset(p_rows) as x(branch_id uuid, murabba_id text)
    group by x.branch_id, btrim(x.murabba_id) having count(*) > 1
  ) then raise exception 'يوجد مفتاح فرع + ت مكرر داخل الملف.'; end if;

  for row_data in select value from jsonb_array_elements(p_rows)
  loop
    branch_key := nullif(row_data->>'branch_id','')::uuid;
    item_key := nullif(btrim(row_data->>'murabba_id'),'');
    if branch_key is null or item_key is null then raise exception 'كل صف يحتاج الفرع ورقم ت.'; end if;
    if not exists (select 1 from public.branches where id = branch_key) then raise exception 'الفرع المحدد غير موجود.'; end if;
    select * into existing from public.inventory where branch_id = branch_key and murabba_id = item_key for update;
    existed_before := found;

    if p_mode = 'quantities' then
      if not found then raise exception 'المادة رقم % غير موجودة في الفرع المحدد.', item_key; end if;
      if nullif(row_data->>'quantity','') is null then raise exception 'الكمية الجديدة فارغة للمادة رقم %.', item_key; end if;
      before_qty := coalesce(existing.quantity,0);
      after_qty := (row_data->>'quantity')::numeric;
      if after_qty < 0 then raise exception 'الكمية لا يمكن أن تكون سالبة (ت=%).', item_key; end if;
      -- 20261262: a negative balance (sold before it was counted) comes off the counted number: -5 and 15 -> 10.
      if before_qty < 0 then after_qty := after_qty + before_qty; offset_count := offset_count + 1; end if;
      update public.inventory set quantity = after_qty where id = existing.id;
      insert into public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type, quantity_changed, quantity_before, quantity_after, user_name)
      values (branch_key, existing.id, existing.item_code, existing.name, 'تحديث كمية', after_qty-before_qty, before_qty, after_qty, auth.uid()::text);
      updated_count := updated_count + 1;
      continue;
    end if;

    if p_mode = 'prices' then
      if not found then raise exception 'المادة رقم % غير موجودة في الفرع المحدد.', item_key; end if;
      update public.inventory set
        sell_price = coalesce(nullif(row_data->>'sell_price','')::numeric, sell_price),
        special_price = coalesce(nullif(row_data->>'special_price','')::numeric, special_price),
        purchase_price = coalesce(nullif(row_data->>'purchase_price','')::numeric, purchase_price),
        purchase_currency = CASE WHEN nullif(row_data->>'purchase_price','') IS NULL THEN purchase_currency ELSE public.inventory_purchase_currency(row_data) END,
        price_wholesale = coalesce(nullif(row_data->>'price_wholesale','')::numeric, price_wholesale),
        last_purchase_price = coalesce(nullif(row_data->>'last_purchase_price','')::numeric, last_purchase_price),
        price_unit1 = coalesce(nullif(row_data->>'price_unit1','')::numeric, price_unit1),
        price_unit2 = coalesce(nullif(row_data->>'price_unit2','')::numeric, price_unit2),
        price_unit3 = coalesce(nullif(row_data->>'price_unit3','')::numeric, price_unit3)
      where id = existing.id;
      updated_count := updated_count + 1;
      continue;
    end if;

    if nullif(btrim(row_data->>'name'),'') is null or nullif(row_data->>'sell_price','') is null then
      raise exception 'اسم المادة وسعر العام إلزاميان (ت=%).', item_key;
    end if;
    if nullif(row_data->>'quantity','') is null or (row_data->>'quantity')::numeric < 0 then
      raise exception 'العدد مطلوب ولا يمكن أن يكون سالباً (ت=%).', item_key;
    end if;
    if (nullif(row_data->>'unit1_to_unit2','') is not null and (row_data->>'unit1_to_unit2')::numeric <= 0)
       or (nullif(row_data->>'unit2_to_unit3','') is not null and (row_data->>'unit2_to_unit3')::numeric <= 0)
       or (nullif(btrim(row_data->>'unit2'),'') is not null and nullif(row_data->>'unit1_to_unit2','') is null)
       or (nullif(btrim(row_data->>'unit3'),'') is not null and (nullif(btrim(row_data->>'unit2'),'') is null or nullif(row_data->>'unit2_to_unit3','') is null)) then
      raise exception 'عوامل التعبئة يجب أن تكون أكبر من صفر (ت=%).', item_key;
    end if;
    if nullif(btrim(row_data->>'unit1'),'') is null then raise exception 'تعبئة1 مطلوبة للمادة (ت=%).', item_key; end if;
    if coalesce(nullif(btrim(row_data->>'base_unit'),''),nullif(btrim(row_data->>'unit1'),'')) is distinct from nullif(btrim(row_data->>'unit1'),'')
       and coalesce(nullif(btrim(row_data->>'base_unit'),''),nullif(btrim(row_data->>'unit1'),'')) is distinct from nullif(btrim(row_data->>'unit2'),'')
       and coalesce(nullif(btrim(row_data->>'base_unit'),''),nullif(btrim(row_data->>'unit1'),'')) is distinct from nullif(btrim(row_data->>'unit3'),'') then
      raise exception 'التعبئة الأساسية يجب أن تطابق إحدى وحدات المادة (ت=%).', item_key;
    end if;

    insert into public.inventory (
      branch_id, murabba_id, item_code, name, category, purchase_price, sell_price,
      quantity, min_quantity, base_unit, unit1, unit2, unit3, unit1_to_unit2, unit2_to_unit3,
      price_unit1, price_unit2, price_unit3, price_wholesale, last_purchase_price,
      supplier, store, location, special_price, notes, created_at, purchase_currency
    ) values (
      branch_key, item_key, item_key, btrim(row_data->>'name'), coalesce(nullif(btrim(row_data->>'category'),''),'غير مصنف'),
      nullif(row_data->>'purchase_price','')::numeric, (row_data->>'sell_price')::numeric,
      (row_data->>'quantity')::numeric, coalesce(nullif(row_data->>'min_quantity','')::numeric,5),
      coalesce(nullif(btrim(row_data->>'base_unit'),''),nullif(btrim(row_data->>'unit1'),''),'قطعة'),
      nullif(btrim(row_data->>'unit1'),''), nullif(btrim(row_data->>'unit2'),''), nullif(btrim(row_data->>'unit3'),''),
      nullif(row_data->>'unit1_to_unit2','')::numeric, nullif(row_data->>'unit2_to_unit3','')::numeric,
      nullif(row_data->>'price_unit1','')::numeric, nullif(row_data->>'price_unit2','')::numeric, nullif(row_data->>'price_unit3','')::numeric,
      nullif(row_data->>'price_wholesale','')::numeric, nullif(row_data->>'last_purchase_price','')::numeric,
      nullif(btrim(row_data->>'supplier'),''), nullif(btrim(row_data->>'store'),''), nullif(btrim(row_data->>'location'),''),
      nullif(row_data->>'special_price','')::numeric, nullif(btrim(row_data->>'notes'),''), nullif(row_data->>'created_at','')::timestamptz,
      public.inventory_purchase_currency(row_data)
    ) on conflict (branch_id, murabba_id) where murabba_id is not null and murabba_id <> '' do update set
      item_code = excluded.item_code, name = excluded.name, category = excluded.category,
      purchase_price = excluded.purchase_price, purchase_currency = excluded.purchase_currency, sell_price = excluded.sell_price,
      quantity = excluded.quantity + least(coalesce(public.inventory.quantity,0),0), -- 20261262: as above
      min_quantity = excluded.min_quantity, base_unit = excluded.base_unit, unit1 = excluded.unit1,
      unit2 = excluded.unit2, unit3 = excluded.unit3, unit1_to_unit2 = excluded.unit1_to_unit2,
      unit2_to_unit3 = excluded.unit2_to_unit3, price_unit1 = excluded.price_unit1,
      price_unit2 = excluded.price_unit2, price_unit3 = excluded.price_unit3,
      price_wholesale = excluded.price_wholesale, last_purchase_price = excluded.last_purchase_price,
      supplier = excluded.supplier, store = excluded.store, location = excluded.location,
      special_price = excluded.special_price, notes = excluded.notes,
      created_at = coalesce(excluded.created_at, public.inventory.created_at);
    if existed_before then
      updated_count := updated_count + 1;
      if coalesce(existing.quantity,0) < 0 then offset_count := offset_count + 1; end if;
      if coalesce(existing.quantity,0) <> (row_data->>'quantity')::numeric + least(coalesce(existing.quantity,0),0) then
        insert into public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type, quantity_changed, quantity_before, quantity_after, user_name)
        select branch_key, i.id, i.item_code, i.name, 'استيراد رصيد', i.quantity-existing.quantity, existing.quantity, i.quantity, auth.uid()::text
          from public.inventory i where i.branch_id = branch_key and i.murabba_id = item_key;
      end if;
    else
      inserted_count := inserted_count + 1;
      insert into public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type, quantity_changed, quantity_before, quantity_after, user_name)
      select branch_key, i.id, i.item_code, i.name, 'رصيد افتتاحي', i.quantity, 0, i.quantity, auth.uid()::text
        from public.inventory i where i.branch_id = branch_key and i.murabba_id = item_key;
    end if;
  end loop;

  return jsonb_build_object('inserted', inserted_count, 'updated', updated_count, 'missing', missing_count, 'negative_offset', offset_count);
end;
$function$;
