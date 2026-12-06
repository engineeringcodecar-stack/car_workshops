-- ============================================================================
--  The permission tree, phase 1: the stock (2026-12-20)
--
--  Abbas: «أريد كل شيء وكل تبويب يصير بي صلاحيات تفصيلية، بشكل متسلسل ومرتّب».
--  The tabs stay in employees.allowed_pages; the actions inside them are keys in the new
--  employees.permissions, listed in src/lib/permissions.ts. public.has_permission(key) is the
--  one check the database uses (Owner/Admin hold every key). Phase 1 puts the stock under it:
--    inventory.price_sell / inventory.price_purchase  which prices the account sees and edits
--    inventory.add / inventory.edit / inventory.delete add_inventory_item, update_inventory_item,
--                                                      delete_inventory_item
--    inventory.import                                 import_inventory_rows (with both prices)
--    inventory.all_branches                           without it: the account's own branch only
--    reports.amounts                                  kept in step with permission_inventory_prices,
--                                                      which the report functions read
--  Existing accounts keep what they had (backfill below). Idempotent and safe to re-run.
-- ============================================================================

ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS permissions TEXT[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.has_permission(p_key TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE(bool_or(e.role::TEXT IN ('Owner', 'Admin') OR p_key = ANY (e.permissions)), FALSE)
    FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.has_permission(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(TEXT) TO authenticated;

-- Backfill (only keys not there yet): what each account could do before the tree.
UPDATE public.employees e SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(e.permissions || ARRAY_REMOVE(ARRAY[
        CASE WHEN 'sell_price' = ANY (e.inventory_price_fields) THEN 'inventory.price_sell' END,
        CASE WHEN 'purchase_price' = ANY (e.inventory_price_fields) THEN 'inventory.price_purchase' END,
        CASE WHEN COALESCE(e.permission_inventory_prices, FALSE) THEN 'reports.amounts' END,
        CASE WHEN e.role::TEXT = 'BranchManager' THEN 'inventory.edit' END
    ], NULL)) k ORDER BY k);
-- The stock tab was opened to every account (2026-12-06): it becomes a ticked tab.
UPDATE public.employees SET allowed_pages = allowed_pages || '["inventory"]'::JSONB
WHERE jsonb_typeof(allowed_pages) = 'array' AND NOT (allowed_pages ? 'inventory') AND role::TEXT <> 'Technician';

-- The prices an account may write: the columns of the price permissions it holds.
CREATE OR REPLACE FUNCTION public.inventory_price_columns_allowed()
RETURNS TEXT[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT CASE WHEN public.has_permission('inventory.price_sell')
                THEN ARRAY['sell_price','price_unit1','price_unit2','price_unit3','special_price','price_wholesale'] ELSE '{}' END
        || CASE WHEN public.has_permission('inventory.price_purchase')
                THEN ARRAY['purchase_price','last_purchase_price'] ELSE '{}' END
$$;
REVOKE ALL ON FUNCTION public.inventory_price_columns_allowed() FROM PUBLIC, anon, authenticated;

-- The checked write of one material, shared by add and edit (not callable by the app itself).
CREATE OR REPLACE FUNCTION public.inventory_item_apply(p_id UUID, p_data JSONB, p_actor TEXT, p_log TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.inventory_item_apply(UUID, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- The account's own branch, or NULL when it may work on every branch.
CREATE OR REPLACE FUNCTION public.inventory_branch_scope()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT CASE WHEN public.has_permission('inventory.all_branches') THEN NULL
                ELSE (SELECT e.branch_id FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1) END
$$;
REVOKE ALL ON FUNCTION public.inventory_branch_scope() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.update_inventory_item(p_id UUID, p_data JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_branch UUID;
    all_prices CONSTANT TEXT[] := ARRAY['sell_price','purchase_price','special_price','price_wholesale','price_unit1','price_unit2','price_unit3','last_purchase_price'];
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول.'; END IF;
    SELECT * INTO me FROM public.employees WHERE auth_id = auth.uid() AND archived_at IS NULL LIMIT 1;
    IF NOT FOUND OR NOT public.has_permission('inventory.edit') THEN
        RAISE EXCEPTION 'تعديل المواد يحتاج صلاحية «يعدّل المادة».';
    END IF;
    SELECT branch_id INTO v_branch FROM public.inventory WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'المادة لم تعد موجودة.'; END IF;
    IF public.inventory_branch_scope() IS NOT NULL AND v_branch IS DISTINCT FROM public.inventory_branch_scope() THEN
        RAISE EXCEPTION 'تعدّل مواد فرعك فقط.';
    END IF;
    -- A price the editor may not see is never written: its key is dropped from the data.
    p_data := p_data - ARRAY(SELECT unnest(all_prices) EXCEPT SELECT unnest(public.inventory_price_columns_allowed()));
    PERFORM public.inventory_item_apply(p_id, p_data, COALESCE(me.name, auth.uid()::TEXT), 'تعديل مادة');
END $$;
REVOKE ALL ON FUNCTION public.update_inventory_item(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_inventory_item(UUID, JSONB) TO authenticated;

-- A new material: its ت (item number) is the one written, or the next free number of the branch.
CREATE OR REPLACE FUNCTION public.add_inventory_item(p_branch UUID, p_data JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    v_code TEXT := NULLIF(btrim(p_data ->> 'murabba_id'), '');
    v_id UUID;
    all_prices CONSTANT TEXT[] := ARRAY['sell_price','purchase_price','special_price','price_wholesale','price_unit1','price_unit2','price_unit3','last_purchase_price'];
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول.'; END IF;
    SELECT * INTO me FROM public.employees WHERE auth_id = auth.uid() AND archived_at IS NULL LIMIT 1;
    IF NOT FOUND OR NOT public.has_permission('inventory.add') THEN
        RAISE EXCEPTION 'إضافة المواد تحتاج صلاحية «يضيف مادة جديدة».';
    END IF;
    IF p_branch IS NULL OR NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch) THEN RAISE EXCEPTION 'اختر الفرع.'; END IF;
    IF public.inventory_branch_scope() IS NOT NULL AND p_branch IS DISTINCT FROM public.inventory_branch_scope() THEN
        RAISE EXCEPTION 'تضيف لمخزن فرعك فقط.';
    END IF;
    IF NULLIF(btrim(p_data ->> 'name'), '') IS NULL THEN RAISE EXCEPTION 'اسم المادة مطلوب.'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('inventory_code:' || p_branch::TEXT));
    IF v_code IS NULL THEN
        SELECT (COALESCE(MAX(murabba_id::BIGINT), 0) + 1)::TEXT INTO v_code
        FROM public.inventory WHERE branch_id = p_branch AND murabba_id ~ '^[0-9]{1,15}$';
    ELSIF EXISTS (SELECT 1 FROM public.inventory WHERE branch_id = p_branch AND murabba_id = v_code) THEN
        RAISE EXCEPTION 'الرقم ت % موجود بمخزن هذا الفرع.', v_code;
    END IF;
    INSERT INTO public.inventory (branch_id, murabba_id, item_code, name, category, quantity, sell_price, base_unit, unit1)
    VALUES (p_branch, v_code, v_code, btrim(p_data ->> 'name'), 'غير مصنف', 0, 0, 'قطعة', 'قطعة')
    RETURNING id INTO v_id;
    p_data := p_data - ARRAY(SELECT unnest(all_prices) EXCEPT SELECT unnest(public.inventory_price_columns_allowed()));
    PERFORM public.inventory_item_apply(v_id, p_data, COALESCE(me.name, auth.uid()::TEXT), 'رصيد افتتاحي');
    RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.add_inventory_item(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_inventory_item(UUID, JSONB) TO authenticated;

-- Deleting a material: refused while orders or sales still point at it (zero its balance instead).
CREATE OR REPLACE FUNCTION public.delete_inventory_item(p_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_branch UUID;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول.'; END IF;
    IF NOT public.has_permission('inventory.delete') THEN RAISE EXCEPTION 'حذف المواد يحتاج صلاحية «يحذف مادة».'; END IF;
    SELECT branch_id INTO v_branch FROM public.inventory WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'المادة لم تعد موجودة.'; END IF;
    IF public.inventory_branch_scope() IS NOT NULL AND v_branch IS DISTINCT FROM public.inventory_branch_scope() THEN
        RAISE EXCEPTION 'تحذف من مخزن فرعك فقط.';
    END IF;
    BEGIN
        DELETE FROM public.inventory WHERE id = p_id;
    EXCEPTION WHEN foreign_key_violation THEN
        RAISE EXCEPTION 'المادة مستعملة بأوامر عمل أو مبيعات، فما تنحذف. صفّر رصيدها بدل الحذف.';
    END;
END $$;
REVOKE ALL ON FUNCTION public.delete_inventory_item(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_inventory_item(UUID) TO authenticated;

-- The file import: the same permission check (body otherwise as in 20261120).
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
      supplier, store, location, special_price, notes, created_at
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
      nullif(row_data->>'special_price','')::numeric, nullif(btrim(row_data->>'notes'),''), nullif(row_data->>'created_at','')::timestamptz
    ) on conflict (branch_id, murabba_id) where murabba_id is not null and murabba_id <> '' do update set
      item_code = excluded.item_code, name = excluded.name, category = excluded.category,
      purchase_price = excluded.purchase_price, sell_price = excluded.sell_price, quantity = excluded.quantity,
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

DROP TRIGGER IF EXISTS audit_update ON public.employees;
CREATE TRIGGER audit_update AFTER UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(
    'name,username,role,branch_id,permission_dashboard,permission_reception,permission_work_orders,permission_customers,permission_reports,permission_employees,permission_inventory_prices,inventory_price_fields,permissions,allowed_pages,max_discount_percent');
