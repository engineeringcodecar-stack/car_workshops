-- Abbas (2026-12-06): «سعر الشراء دولار، مجاي يقبله المخزن، يعرضه دينار».
-- Purchase prices are written in dollars for most bought parts (tyres, batteries, the spare-parts
-- branch: 905 items under 1000) while selling prices are in dinars. Each item now keeps the
-- currency of its purchase price; nothing is converted (no exchange rate is stored).
ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS purchase_currency TEXT NOT NULL DEFAULT 'IQD';
DO $$ BEGIN
    ALTER TABLE public.inventory ADD CONSTRAINT inventory_purchase_currency_check CHECK (purchase_currency IN ('IQD', 'USD'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The currency of an imported row: the file's «عملة الشراء» column when given, otherwise dollars
-- for a price under 1000 (no part is bought for under 1000 dinars, apart from round 250s).
CREATE OR REPLACE FUNCTION public.inventory_purchase_currency(row_data JSONB)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $f$
    SELECT CASE
        WHEN row_data->>'purchase_currency' IN ('IQD', 'USD') THEN row_data->>'purchase_currency'
        WHEN nullif(row_data->>'purchase_price', '')::NUMERIC > 0 AND nullif(row_data->>'purchase_price', '')::NUMERIC < 1000
             AND NOT (nullif(row_data->>'purchase_price', '')::NUMERIC >= 250 AND nullif(row_data->>'purchase_price', '')::NUMERIC % 250 = 0) THEN 'USD'
        ELSE 'IQD' END
$f$;

-- The prices already in the stock, by the same rule.
UPDATE public.inventory SET purchase_currency = 'USD'
WHERE purchase_currency = 'IQD' AND purchase_price > 0 AND purchase_price < 1000 AND NOT (purchase_price >= 250 AND purchase_price % 250 = 0);

CREATE OR REPLACE FUNCTION public.inventory_item_apply(p_id uuid, p_data jsonb, p_actor text, p_log text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    item public.inventory%ROWTYPE;
    v_name TEXT := NULLIF(btrim(p_data ->> 'name'), '');
    u1 TEXT := NULLIF(btrim(p_data ->> 'unit1'), '');
    u2 TEXT := NULLIF(btrim(p_data ->> 'unit2'), '');
    u3 TEXT := NULLIF(btrim(p_data ->> 'unit3'), '');
    f1 NUMERIC; f2 NUMERIC;
    v_base TEXT := NULLIF(btrim(p_data ->> 'base_unit'), '');
    v_qty NUMERIC;
    v_min NUMERIC;
BEGIN
    SELECT * INTO item FROM public.inventory WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'المادة لم تعد موجودة.'; END IF;
    IF v_name IS NULL THEN RAISE EXCEPTION 'اسم المادة مطلوب.'; END IF;
    IF u1 IS NULL THEN RAISE EXCEPTION 'التعبئة الأولى مطلوبة (أو «قطعة» للمادة بدون تعبئة).'; END IF;
    IF u3 IS NOT NULL AND u2 IS NULL THEN RAISE EXCEPTION 'التعبئة الثالثة تحتاج التعبئة الثانية.'; END IF;
    IF u1 = u2 OR u1 = u3 OR u2 = u3 THEN RAISE EXCEPTION 'أسماء التعبئات يجب أن تختلف.'; END IF;
    BEGIN
        f1 := NULLIF(p_data ->> 'unit1_to_unit2', '')::NUMERIC;
        f2 := NULLIF(p_data ->> 'unit2_to_unit3', '')::NUMERIC;
        v_qty := NULLIF(p_data ->> 'quantity', '')::NUMERIC;
        v_min := NULLIF(p_data ->> 'min_quantity', '')::NUMERIC;
    EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'رقم غير صالح في العدد أو الرصيد.';
    END;
    IF u2 IS NOT NULL AND (f1 IS NULL OR f1 <= 0) THEN RAISE EXCEPTION 'اكتب كم % في % (رقم أكبر من صفر).', u2, u1; END IF;
    IF u3 IS NOT NULL AND (f2 IS NULL OR f2 <= 0) THEN RAISE EXCEPTION 'اكتب كم % في % (رقم أكبر من صفر).', u3, u2; END IF;
    IF u2 IS NULL THEN f1 := NULL; END IF;
    IF u3 IS NULL THEN f2 := NULL; END IF;
    v_base := COALESCE(v_base, u1);
    IF v_base IS DISTINCT FROM u1 AND v_base IS DISTINCT FROM u2 AND v_base IS DISTINCT FROM u3 THEN
        RAISE EXCEPTION 'وحدة الرصيد يجب أن تكون إحدى تعبئات المادة.';
    END IF;
    IF v_qty IS NULL THEN RAISE EXCEPTION 'الرصيد مطلوب (اكتب 0 إذا لا يوجد).'; END IF;
    IF v_min IS NOT NULL AND v_min < 0 THEN RAISE EXCEPTION 'الحد الأدنى لا يكون سالباً.'; END IF;

    UPDATE public.inventory SET
        name = v_name,
        category = COALESCE(NULLIF(btrim(p_data ->> 'category'), ''), 'غير مصنف'),
        supplier = NULLIF(btrim(p_data ->> 'supplier'), ''),
        store = NULLIF(btrim(p_data ->> 'store'), ''),
        location = NULLIF(btrim(p_data ->> 'location'), ''),
        notes = NULLIF(btrim(p_data ->> 'notes'), ''),
        min_quantity = COALESCE(v_min, min_quantity),
        base_unit = v_base, unit1 = u1, unit2 = u2, unit3 = u3,
        unit1_to_unit2 = f1, unit2_to_unit3 = f2,
        quantity = v_qty,
        sell_price = CASE WHEN p_data ? 'sell_price' THEN COALESCE(NULLIF(p_data ->> 'sell_price', '')::NUMERIC, 0) ELSE sell_price END,
        purchase_price = CASE WHEN p_data ? 'purchase_price' THEN NULLIF(p_data ->> 'purchase_price', '')::NUMERIC ELSE purchase_price END,
        -- Written with the purchase price only (that key is dropped for whoever may not see it).
        purchase_currency = CASE WHEN p_data ? 'purchase_price' AND p_data ->> 'purchase_currency' IN ('IQD', 'USD') THEN p_data ->> 'purchase_currency' ELSE purchase_currency END,
        special_price = CASE WHEN p_data ? 'special_price' THEN NULLIF(p_data ->> 'special_price', '')::NUMERIC ELSE special_price END,
        price_wholesale = CASE WHEN p_data ? 'price_wholesale' THEN NULLIF(p_data ->> 'price_wholesale', '')::NUMERIC ELSE price_wholesale END,
        price_unit1 = CASE WHEN p_data ? 'price_unit1' THEN NULLIF(p_data ->> 'price_unit1', '')::NUMERIC ELSE price_unit1 END,
        price_unit2 = CASE WHEN p_data ? 'price_unit2' AND u2 IS NOT NULL THEN NULLIF(p_data ->> 'price_unit2', '')::NUMERIC WHEN u2 IS NULL THEN NULL ELSE price_unit2 END,
        price_unit3 = CASE WHEN p_data ? 'price_unit3' AND u3 IS NOT NULL THEN NULLIF(p_data ->> 'price_unit3', '')::NUMERIC WHEN u3 IS NULL THEN NULL ELSE price_unit3 END
    WHERE id = item.id;

    IF COALESCE(item.quantity, 0) <> v_qty THEN
        INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
            quantity_changed, quantity_before, quantity_after, user_name)
        VALUES (item.branch_id, item.id, item.item_code, v_name, p_log,
            v_qty - COALESCE(item.quantity, 0), COALESCE(item.quantity, 0), v_qty, p_actor);
    END IF;
END $function$;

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
      purchase_price = excluded.purchase_price, purchase_currency = excluded.purchase_currency, sell_price = excluded.sell_price, quantity = excluded.quantity,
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
      if coalesce(existing.quantity,0) <> (row_data->>'quantity')::numeric then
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

  return jsonb_build_object('inserted', inserted_count, 'updated', updated_count, 'missing', missing_count);
end;
$function$;
