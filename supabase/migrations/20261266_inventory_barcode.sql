-- «إضافة مادة» in the order of Murabba's card (owner, 2026-12-21) has a barcode (الباركود) next to the code (ت).
-- The stock had no place for it: a new column, empty for every item, written by add_inventory_item and
-- update_inventory_item through inventory_item_apply when the form sends it (key «barcode»). Nothing else in
-- inventory_item_apply changes (same body, one line added). No existing row is changed.

ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS barcode TEXT;
COMMENT ON COLUMN public.inventory.barcode IS 'الباركود (20261266): typed on «إضافة مادة» / the item card; optional.';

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
    v_kind TEXT;
    v_service BOOLEAN;
BEGIN
    SELECT * INTO item FROM public.inventory WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'المادة لم تعد موجودة.'; END IF;
    IF v_name IS NULL THEN RAISE EXCEPTION 'اسم المادة مطلوب.'; END IF;
    v_kind := COALESCE(NULLIF(btrim(p_data ->> 'item_kind'), ''), item.item_kind, 'product');
    IF v_kind NOT IN ('product', 'service') THEN RAISE EXCEPTION 'نوع المادة: مادة أو خدمة.'; END IF;
    v_service := v_kind = 'service';
    IF v_service THEN
        -- A service has no packaging: the units it had stay as they are (or «قطعة» when none was sent).
        u1 := COALESCE(u1, NULLIF(btrim(item.unit1), ''), 'قطعة');
    END IF;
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
    IF v_service THEN v_qty := 0; v_min := 0; END IF;
    IF v_qty IS NULL THEN RAISE EXCEPTION 'الرصيد مطلوب (اكتب 0 إذا لا يوجد).'; END IF;
    IF v_min IS NOT NULL AND v_min < 0 THEN RAISE EXCEPTION 'الحد الأدنى لا يكون سالباً.'; END IF;

    UPDATE public.inventory SET
        name = v_name,
        item_kind = v_kind,
        category = COALESCE(NULLIF(btrim(p_data ->> 'category'), ''), 'غير مصنف'),
        supplier = NULLIF(btrim(p_data ->> 'supplier'), ''),
        store = NULLIF(btrim(p_data ->> 'store'), ''),
        location = NULLIF(btrim(p_data ->> 'location'), ''),
        notes = NULLIF(btrim(p_data ->> 'notes'), ''),
        barcode = CASE WHEN p_data ? 'barcode' THEN NULLIF(btrim(p_data ->> 'barcode'), '') ELSE barcode END,
        min_quantity = COALESCE(v_min, min_quantity),
        base_unit = v_base, unit1 = u1, unit2 = u2, unit3 = u3,
        unit1_to_unit2 = f1, unit2_to_unit3 = f2,
        quantity = v_qty,
        sell_price = CASE WHEN p_data ? 'sell_price' THEN COALESCE(NULLIF(p_data ->> 'sell_price', '')::NUMERIC, 0) ELSE sell_price END,
        purchase_price = CASE WHEN v_service AND p_data ? 'purchase_price' THEN NULL
                              WHEN p_data ? 'purchase_price' THEN NULLIF(p_data ->> 'purchase_price', '')::NUMERIC ELSE purchase_price END,
        last_purchase_price = CASE WHEN v_service AND p_data ? 'purchase_price' THEN NULL ELSE last_purchase_price END,
        -- Written with the purchase price only (that key is dropped for whoever may not see it).
        purchase_currency = CASE WHEN p_data ? 'purchase_price' AND p_data ->> 'purchase_currency' IN ('IQD', 'USD') THEN p_data ->> 'purchase_currency' ELSE purchase_currency END,
        special_price = CASE WHEN p_data ? 'special_price' THEN NULLIF(p_data ->> 'special_price', '')::NUMERIC ELSE special_price END,
        price_wholesale = CASE WHEN p_data ? 'price_wholesale' THEN NULLIF(p_data ->> 'price_wholesale', '')::NUMERIC ELSE price_wholesale END,
        price_unit1 = CASE WHEN p_data ? 'price_unit1' THEN NULLIF(p_data ->> 'price_unit1', '')::NUMERIC ELSE price_unit1 END,
        price_unit2 = CASE WHEN p_data ? 'price_unit2' AND u2 IS NOT NULL THEN NULLIF(p_data ->> 'price_unit2', '')::NUMERIC WHEN u2 IS NULL THEN NULL ELSE price_unit2 END,
        price_unit3 = CASE WHEN p_data ? 'price_unit3' AND u3 IS NOT NULL THEN NULLIF(p_data ->> 'price_unit3', '')::NUMERIC WHEN u3 IS NULL THEN NULL ELSE price_unit3 END
    WHERE id = item.id;

    -- The balance change is logged (an item turned into a service is logged once, to 0).
    IF COALESCE(item.quantity, 0) <> v_qty THEN
        INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
            quantity_changed, quantity_before, quantity_after, user_name)
        VALUES (item.branch_id, item.id, item.item_code, v_name,
            CASE WHEN v_service AND item.item_kind IS DISTINCT FROM 'service' THEN 'تحويل إلى خدمة' ELSE p_log END,
            v_qty - COALESCE(item.quantity, 0), COALESCE(item.quantity, 0), v_qty, p_actor);
    END IF;
END $function$;

NOTIFY pgrst, 'reload schema';
