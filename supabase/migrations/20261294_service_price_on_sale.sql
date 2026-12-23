-- ============================================================================
--  A service's price is set on the direct sale (2026-12-24)
--
--  Abbas: a service (item_kind = 'service') sold in البيع المباشر takes the price written on the sale,
--  as it already does in a work order. 0 is accepted only with a reason (هدية / ضمان), as the screen asks.
--  Materials keep the stock price, and the service's own price in المخزن is never changed.
--  Otherwise the same function as 20261212. Idempotent and safe to re-run.
-- ============================================================================

create or replace function public.save_inventory_sale(
  p_report_id uuid,
  p_branch_id uuid,
  p_receptionist_id uuid,
  p_contract_id uuid,
  p_total_price numeric,
  p_selected_services jsonb,
  p_lines jsonb
)
returns table(id uuid, report_number integer)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  report_row public.inspection_reports%rowtype;
  line jsonb;
  item public.inventory%rowtype;
  selected_unit text;
  base_unit text;
  f1 numeric(18,6);
  f2 numeric(18,6);
  smallest_per_unit numeric(18,6);
  smallest_per_base numeric(18,6);
  stock_qty numeric(18,6);
  sale_qty numeric(18,6);
  sale_price numeric(18,2);
  line_total numeric(18,2);
  gross_total numeric(18,2) := 0;
  discount_amount numeric(18,2) := 0;
  expected_total numeric(18,2) := 0;
  line_index integer := 0;
  product_data jsonb;
  old_lots jsonb := '{}'::jsonb;   -- "item|unit|price" → quantity the old sale had at that price
  old_key text;
  old_left numeric;
  asked_price numeric(18,2);
  gone_lots jsonb := '{}'::jsonb;  -- "name|unit|price" → quantity of old lines whose item was deleted from المخزن
begin
  if auth.uid() is null then
    raise exception 'يجب تسجيل الدخول لتسجيل البيع.';
  end if;
  if p_branch_id is null or p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'اختر الفرع وأرسل قائمة المواد المخزنية.';
  end if;
  if jsonb_typeof(p_selected_services) is distinct from 'array'
     or jsonb_typeof(p_selected_services->0->'products') is distinct from 'array' then
    raise exception 'تفاصيل المنتجات ناقصة.';
  end if;
  if jsonb_array_length(p_selected_services->0->'products') <> jsonb_array_length(p_lines) then
    raise exception 'تفاصيل المنتجات لا تطابق أسطر المخزن.';
  end if;

  if p_report_id is null then
    insert into public.inspection_reports (
      branch_id, vehicle_id, receptionist_id, order_type, contract_id,
      status, odometer_reading, total_price, selected_services
    ) values (
      p_branch_id, null, p_receptionist_id, 'sale', p_contract_id,
      'تم الانتهاء', 0, coalesce(p_total_price, 0), coalesce(p_selected_services, '[]'::jsonb)
    ) returning * into report_row;
  else
    select * into report_row from public.inspection_reports where inspection_reports.id = p_report_id for update;
    if not found or report_row.order_type <> 'sale' then
      raise exception 'فاتورة البيع غير موجودة.';
    end if;
    if report_row.branch_id is distinct from p_branch_id then
      raise exception 'لا يمكن تغيير فرع فاتورة البيع.';
    end if;
    -- Editing a sale may keep the price each item was sold at, up to the quantity sold then (a later
    -- price change used to make the old sale impossible to save, e.g. to fix a phone number).
    select coalesce(jsonb_object_agg(k, q), '{}'::jsonb) into old_lots
      from (select l.inventory_id::text || '|' || l.package_unit || '|' || round(l.unit_price, 2)::text as k, sum(l.quantity) as q
              from public.inventory_sale_lines l
             where l.report_id = p_report_id and l.inventory_id is not null and l.package_unit is not null and l.unit_price is not null
             group by 1) lots;
    -- Lines whose item was deleted from المخزن (link lost) stay on the sale as they were: nothing to give
    -- back or take, and their record is kept. They may be saved again unchanged (or with less).
    select coalesce(jsonb_object_agg(k, q), '{}'::jsonb) into gone_lots
      from (select coalesce(l.item_name, '') || '|' || coalesce(l.package_unit, '') || '|' || round(coalesce(l.unit_price, 0), 2)::text as k, sum(l.quantity) as q
              from public.inventory_sale_lines l
             where l.report_id = p_report_id and l.inventory_id is null
             group by 1) g;
    delete from public.inventory_sale_lines where report_id = p_report_id and inventory_id is not null;
    update public.inspection_reports
      set contract_id = p_contract_id,
          total_price = coalesce(p_total_price, 0),
          selected_services = coalesce(p_selected_services, '[]'::jsonb)
      where inspection_reports.id = p_report_id
      returning * into report_row;
  end if;

  for line in select value from jsonb_array_elements(p_lines) with ordinality as lines(value, ord) order by ord
  loop
    line_index := line_index + 1;
    select * into item
      from public.inventory
      where id = nullif(line->>'inventory_id', '')::uuid
      for update;
    if not found then
      product_data := p_selected_services->0->'products'->(line_index-1);
      sale_qty := nullif(line->>'quantity', '')::numeric;
      asked_price := round(nullif(product_data->>'price', '')::numeric, 2);
      old_key := coalesce(product_data->>'name', '') || '|' || coalesce(btrim(line->>'package_unit'), '') || '|' || coalesce(asked_price, 0)::text;
      old_left := nullif(gone_lots ->> old_key, '')::numeric;
      if p_report_id is not null and old_left is not null and sale_qty > 0 and old_left >= sale_qty then
        gone_lots := jsonb_set(gone_lots, array[old_key], to_jsonb(old_left - sale_qty));
        line_total := round(sale_qty * coalesce(asked_price, 0), 2);
        gross_total := gross_total + line_total;
        continue;
      end if;
      raise exception 'المادة "%" لم تعد موجودة في المخزن: تبقى في الفاتورة كما بيعت فقط (نفس السعر وبدون زيادة الكمية)، أو احذف سطرها.', coalesce(product_data->>'name', '');
    end if;
    if item.branch_id is distinct from p_branch_id then
      raise exception 'المادة "%" لا تتبع الفرع المحدد.', item.name;
    end if;

    sale_qty := nullif(line->>'quantity', '')::numeric;
    selected_unit := nullif(btrim(line->>'package_unit'), '');
    base_unit := coalesce(nullif(btrim(item.base_unit), ''), nullif(btrim(item.unit1), ''), 'قطعة');
    if sale_qty is null or sale_qty <= 0 or selected_unit is null then
      raise exception 'الكمية ووحدة التعبئة مطلوبة للمادة "%".', item.name;
    end if;
    if selected_unit <> base_unit and selected_unit is distinct from item.unit1
       and selected_unit is distinct from item.unit2 and selected_unit is distinct from item.unit3 then
      raise exception 'وحدة التعبئة المحددة غير معرفة للمادة "%".', item.name;
    end if;

    f1 := coalesce(nullif(item.unit1_to_unit2, 0), 1);
    f2 := coalesce(nullif(item.unit2_to_unit3, 0), 1);
    smallest_per_unit := case
      when selected_unit is not null and selected_unit = item.unit1 then case when item.unit3 is not null and item.unit3 <> '' then f1 * f2 when item.unit2 is not null and item.unit2 <> '' then f1 else 1 end
      when selected_unit is not null and selected_unit = item.unit2 then case when item.unit3 is not null and item.unit3 <> '' then f2 else 1 end
      when selected_unit is not null and selected_unit = item.unit3 then 1
      when selected_unit = base_unit then case
        when base_unit = item.unit1 then case when item.unit3 is not null and item.unit3 <> '' then f1 * f2 when item.unit2 is not null and item.unit2 <> '' then f1 else 1 end
        when base_unit = item.unit2 then case when item.unit3 is not null and item.unit3 <> '' then f2 else 1 end
        else 1
      end
      else 0
    end;
    smallest_per_base := case
      when base_unit = item.unit1 then case when item.unit3 is not null and item.unit3 <> '' then f1 * f2 when item.unit2 is not null and item.unit2 <> '' then f1 else 1 end
      when base_unit = item.unit2 then case when item.unit3 is not null and item.unit3 <> '' then f2 else 1 end
      else 1
    end;
    if smallest_per_unit <= 0 or smallest_per_base <= 0 then
      raise exception 'معاملات التعبئة غير صالحة للمادة "%".', item.name;
    end if;
    stock_qty := round(sale_qty * smallest_per_unit / smallest_per_base, 6);

    sale_price := case
      when selected_unit = base_unit then item.sell_price
      when selected_unit = item.unit1 then coalesce(item.price_unit1, round(item.sell_price * smallest_per_unit / smallest_per_base, 2))
      when selected_unit = item.unit2 then coalesce(item.price_unit2, round(item.sell_price * smallest_per_unit / smallest_per_base, 2))
      when selected_unit = item.unit3 then coalesce(item.price_unit3, round(item.sell_price * smallest_per_unit / smallest_per_base, 2))
      else null
    end;
    product_data := p_selected_services->0->'products'->(line_index-1);
    asked_price := round(nullif(product_data->>'price', '')::numeric, 2);
    if item.item_kind = 'service' and (asked_price > 0
       or (asked_price = 0 and nullif(btrim(product_data->>'freeReason'), '') is not null)) then
      sale_price := asked_price;   -- a service is priced on the sale itself; its stock price stays as it is
    elsif asked_price is distinct from sale_price and asked_price is not null then
      old_key := item.id::text || '|' || selected_unit || '|' || asked_price::text;
      old_left := nullif(old_lots ->> old_key, '')::numeric;
      if old_left is not null and old_left >= sale_qty then
        sale_price := asked_price;   -- the price this sale was made at, for no more than it sold then
        old_lots := jsonb_set(old_lots, array[old_key], to_jsonb(old_left - sale_qty));
      elsif old_left is not null then
        raise exception 'المادة "%" بيعت في هذه الفاتورة بسعرها القديم لكمية % فقط. الكمية الزائدة تُباع بسعر اليوم: أضفها سطراً جديداً.', item.name, trim(to_char(old_left, 'FM999999990.######'));
      end if;
    end if;
    if sale_price is null then
      raise exception 'سعر وحدة "%" غير محدد للمادة "%".', selected_unit, item.name;
    end if;
    line_total := round(sale_qty * sale_price, 2);
    gross_total := gross_total + line_total;
    if nullif(product_data->>'inventory_id','')::uuid is distinct from item.id
       or product_data->>'packageUnit' is distinct from selected_unit
       or round((product_data->>'qty')::numeric,6) is distinct from round(sale_qty,6)
       or round((product_data->>'price')::numeric,2) is distinct from sale_price then
      raise exception 'تفاصيل المنتج لا تطابق المادة وسعر التعبئة الحاليين للمادة "%".', item.name;
    end if;

    insert into public.inventory_sale_lines (
      report_id, inventory_id, branch_id, item_code, item_name,
      package_unit, quantity, stock_quantity, unit_price, total_price
    ) values (
      report_row.id, item.id, item.branch_id, item.item_code, item.name,
      selected_unit, sale_qty, stock_qty, sale_price, line_total
    );
  end loop;

  discount_amount := greatest(0, coalesce(nullif(p_selected_services->0->'pricing'->>'discount','')::numeric,0));
  expected_total := greatest(0, gross_total-discount_amount);
  if round(coalesce(p_total_price,0),2) is distinct from expected_total then
    raise exception 'إجمالي الفاتورة لا يطابق أسعار التعبئة والكميات. أعد مراجعة البيع.';
  end if;
  update public.inspection_reports set total_price = expected_total where inspection_reports.id = report_row.id;

  return query select report_row.id, report_row.report_number;
end;
$$;

revoke all on function public.save_inventory_sale(uuid, uuid, uuid, uuid, numeric, jsonb, jsonb) from public;
grant execute on function public.save_inventory_sale(uuid, uuid, uuid, uuid, numeric, jsonb, jsonb) to authenticated;
