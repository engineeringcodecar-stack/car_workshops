-- 1) «استيراد وتحديث» (apply_murabba_import, 20261255: matched by the name inside the branch): an item whose balance
--    is negative now (sold before it was counted; selling below zero stays allowed) gets the file's number plus
--    that balance, so the sales are not lost:  balance −5, the file says 15 -> 10.  Balance 0 or more: the file's
--    number, as before. Quantities and «الكل» only; prices and purchases do not change.
--    The move is written as before: inventory_transactions «استيراد من المربع» (before and after), audit_log (the
--    audit trigger on inventory) and inventory_import_log. counts and the result add negative_offset (how many).
--    Nothing else in the function changes.
-- 2) The old template import import_inventory_rows (matched by «ت», a row number in المربع that moves; it wrote
--    the balances of 20/12) is closed: no one in the app may run it any more (anon, authenticated). Its body
--    stays as it is, and the server roles keep it.

CREATE OR REPLACE FUNCTION public.apply_murabba_import(p_branch UUID, p_mode TEXT, p_file TEXT, p_rows JSONB, p_preview JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    r JSONB;
    item public.inventory%ROWTYPE;
    v_emp_id UUID; v_emp_name TEXT;
    v_qty NUMERIC; v_new_id UUID; v_unit1 TEXT; v_no_pack BOOLEAN;
    n_qty INT := 0; n_price INT := 0; n_new INT := 0; n_pending INT := 0; n_same INT := 0; n_negative INT := 0;
    do_qty BOOLEAN := p_mode IN ('quantities', 'all');
    do_price BOOLEAN := p_mode IN ('prices', 'all');
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول.'; END IF;
    IF NOT (public.has_permission('inventory.import') AND public.has_permission('inventory.price_sell') AND public.has_permission('inventory.price_purchase')) THEN
        RAISE EXCEPTION 'استيراد المخزن يحتاج صلاحية «يستورد ملف المخزن» مع سعر البيع وسعر الشراء.';
    END IF;
    IF NOT public.can_import_branch(p_branch) THEN RAISE EXCEPTION 'تستورد لفرعك فقط.'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch) THEN RAISE EXCEPTION 'الفرع المحدد غير موجود.'; END IF;
    IF p_mode NOT IN ('quantities', 'prices', 'all') THEN RAISE EXCEPTION 'وضع التطبيق: الكميات، الأسعار، أو الكل.'; END IF;
    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN RAISE EXCEPTION 'ماكو أسطر للتطبيق.'; END IF;
    IF jsonb_array_length(p_rows) > 10000 THEN RAISE EXCEPTION 'الملف يتجاوز 10,000 سطر.'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE NULLIF(x ->> 'inventory_id', '') IS NOT NULL
               GROUP BY x ->> 'inventory_id' HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'مادة وحدة انطابقت ويه أكثر من سطر بالملف.';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE NULLIF(x ->> 'inventory_id', '') IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.id = (x ->> 'inventory_id')::uuid AND i.branch_id = p_branch)) THEN
        RAISE EXCEPTION 'سطر مطابق لمادة مو من هذا الفرع.';
    END IF;
    IF p_mode <> 'all' AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE NULLIF(x ->> 'inventory_id', '') IS NULL) THEN
        RAISE EXCEPTION 'المواد الجديدة تنضاف بوضع «الكل» بس.';
    END IF;
    SELECT e.id, e.name INTO v_emp_id, v_emp_name FROM public.employees e WHERE e.auth_id = auth.uid() LIMIT 1;

    -- «ت» is a row number that moves: the numbers in this file are freed first (from any item of the branch
    -- holding one), then written on the items they belong to now.
    UPDATE public.inventory SET murabba_id = NULL
    WHERE branch_id = p_branch AND murabba_id IN (SELECT NULLIF(btrim(x ->> 'murabba_id'), '') FROM jsonb_array_elements(p_rows) x);
    UPDATE public.inventory SET murabba_id = NULL
    WHERE branch_id = p_branch AND id IN (SELECT (x ->> 'inventory_id')::uuid FROM jsonb_array_elements(p_rows) x WHERE NULLIF(x ->> 'inventory_id', '') IS NOT NULL);

    FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
        IF NULLIF(r ->> 'inventory_id', '') IS NOT NULL THEN
            SELECT * INTO item FROM public.inventory WHERE id = (r ->> 'inventory_id')::uuid FOR UPDATE;
            UPDATE public.inventory SET
                murabba_id = NULLIF(btrim(r ->> 'murabba_id'), ''),
                murabba_name = COALESCE(NULLIF(btrim(r ->> 'murabba_name'), ''), murabba_name),
                murabba_code = COALESCE(NULLIF(btrim(r ->> 'murabba_code'), ''), murabba_code)
            WHERE id = item.id;
            IF do_qty AND NULLIF(r ->> 'quantity', '') IS NOT NULL AND NOT item.needs_packaging THEN
                v_qty := (r ->> 'quantity')::NUMERIC;
                IF COALESCE(item.quantity, 0) <> v_qty THEN
                    -- 20261262: a negative balance (sold before it was counted) comes off the counted number:
                    -- −5 and the file 15 -> 10. A line that does not change the balance (the same number) stays as it is.
                    IF COALESCE(item.quantity, 0) < 0 THEN
                        v_qty := v_qty + item.quantity;
                        n_negative := n_negative + 1;
                    END IF;
                    UPDATE public.inventory SET quantity = v_qty WHERE id = item.id;
                    INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
                        quantity_changed, quantity_before, quantity_after, user_name)
                    VALUES (p_branch, item.id, item.item_code, item.name, 'استيراد من المربع',
                        v_qty - COALESCE(item.quantity, 0), COALESCE(item.quantity, 0), v_qty, COALESCE(v_emp_name, auth.uid()::text));
                    n_qty := n_qty + 1;
                ELSE
                    n_same := n_same + 1;
                END IF;
            END IF;
            IF do_price THEN
                UPDATE public.inventory SET
                    sell_price = COALESCE(NULLIF(r ->> 'sell_price', '')::NUMERIC, sell_price),
                    special_price = COALESCE(NULLIF(r ->> 'special_price', '')::NUMERIC, special_price),
                    price_wholesale = COALESCE(NULLIF(r ->> 'price_wholesale', '')::NUMERIC, price_wholesale),
                    purchase_price = COALESCE(NULLIF(r ->> 'purchase_price', '')::NUMERIC, purchase_price),
                    -- The dinar and the dollar are never mixed: an item keeps its purchase currency unless the
                    -- file names one («$» in the cell).
                    purchase_currency = CASE WHEN NULLIF(r ->> 'purchase_price', '') IS NOT NULL AND r ->> 'purchase_currency' IN ('IQD', 'USD')
                                             THEN r ->> 'purchase_currency' ELSE purchase_currency END,
                    last_purchase_price = COALESCE(NULLIF(r ->> 'last_purchase_price', '')::NUMERIC, last_purchase_price),
                    price_unit1 = COALESCE(NULLIF(r ->> 'price_unit1', '')::NUMERIC, price_unit1),
                    price_unit2 = CASE WHEN unit2 IS NULL THEN price_unit2 ELSE COALESCE(NULLIF(r ->> 'price_unit2', '')::NUMERIC, price_unit2) END,
                    price_unit3 = CASE WHEN unit3 IS NULL THEN price_unit3 ELSE COALESCE(NULLIF(r ->> 'price_unit3', '')::NUMERIC, price_unit3) END
                WHERE id = item.id;
                n_price := n_price + 1;
            END IF;
            CONTINUE;
        END IF;

        -- A new item (mode «all»).
        IF NULLIF(btrim(r ->> 'name'), '') IS NULL THEN RAISE EXCEPTION 'مادة جديدة بدون اسم.'; END IF;
        v_unit1 := NULLIF(btrim(r ->> 'unit1'), '');
        v_no_pack := v_unit1 IS NULL;
        IF NOT v_no_pack AND ((NULLIF(btrim(r ->> 'unit2'), '') IS NOT NULL AND COALESCE(NULLIF(r ->> 'unit1_to_unit2', '')::NUMERIC, 0) <= 0)
            OR (NULLIF(btrim(r ->> 'unit3'), '') IS NOT NULL AND (NULLIF(btrim(r ->> 'unit2'), '') IS NULL OR COALESCE(NULLIF(r ->> 'unit2_to_unit3', '')::NUMERIC, 0) <= 0))) THEN
            v_no_pack := TRUE;   -- packaging with a missing factor: added, to be completed
            v_unit1 := NULL;
        END IF;
        v_qty := CASE WHEN v_no_pack THEN 0 ELSE COALESCE(NULLIF(r ->> 'quantity', '')::NUMERIC, 0) END;
        INSERT INTO public.inventory (branch_id, murabba_id, murabba_name, murabba_code, item_code, name, category,
            base_unit, unit1, unit2, unit3, unit1_to_unit2, unit2_to_unit3, quantity, min_quantity,
            sell_price, special_price, price_wholesale, purchase_price, purchase_currency, last_purchase_price,
            price_unit1, price_unit2, price_unit3, supplier, location, notes, needs_packaging)
        VALUES (p_branch, NULLIF(btrim(r ->> 'murabba_id'), ''), NULLIF(btrim(r ->> 'murabba_name'), ''), NULLIF(btrim(r ->> 'murabba_code'), ''),
            COALESCE(NULLIF(btrim(r ->> 'murabba_code'), ''), NULLIF(btrim(r ->> 'murabba_id'), ''), 'M-' || substr(md5(random()::text), 1, 8)),
            btrim(r ->> 'name'), COALESCE(NULLIF(btrim(r ->> 'category'), ''), 'غير مصنف'),
            CASE WHEN v_no_pack THEN 'قطعة' ELSE COALESCE(NULLIF(btrim(r ->> 'base_unit'), ''), v_unit1) END,
            COALESCE(v_unit1, 'قطعة'),
            CASE WHEN v_no_pack THEN NULL ELSE NULLIF(btrim(r ->> 'unit2'), '') END,
            CASE WHEN v_no_pack THEN NULL ELSE NULLIF(btrim(r ->> 'unit3'), '') END,
            CASE WHEN v_no_pack OR NULLIF(btrim(r ->> 'unit2'), '') IS NULL THEN NULL ELSE NULLIF(r ->> 'unit1_to_unit2', '')::NUMERIC END,
            CASE WHEN v_no_pack OR NULLIF(btrim(r ->> 'unit3'), '') IS NULL THEN NULL ELSE NULLIF(r ->> 'unit2_to_unit3', '')::NUMERIC END,
            v_qty, COALESCE(NULLIF(r ->> 'min_quantity', '')::NUMERIC, 5),
            COALESCE(NULLIF(r ->> 'sell_price', '')::NUMERIC, 0), NULLIF(r ->> 'special_price', '')::NUMERIC, NULLIF(r ->> 'price_wholesale', '')::NUMERIC,
            NULLIF(r ->> 'purchase_price', '')::NUMERIC, public.inventory_purchase_currency(r), NULLIF(r ->> 'last_purchase_price', '')::NUMERIC,
            NULLIF(r ->> 'price_unit1', '')::NUMERIC,
            CASE WHEN v_no_pack THEN NULL ELSE NULLIF(r ->> 'price_unit2', '')::NUMERIC END,
            CASE WHEN v_no_pack THEN NULL ELSE NULLIF(r ->> 'price_unit3', '')::NUMERIC END,
            NULLIF(btrim(r ->> 'supplier'), ''), NULLIF(btrim(r ->> 'location'), ''),
            CASE WHEN v_no_pack AND NULLIF(btrim(r ->> 'stock_text'), '') IS NOT NULL THEN 'رصيد المربع: ' || btrim(r ->> 'stock_text') END,
            v_no_pack)
        RETURNING id INTO v_new_id;
        n_new := n_new + 1;
        IF v_no_pack THEN n_pending := n_pending + 1; END IF;
        IF v_qty <> 0 THEN
            INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
                quantity_changed, quantity_before, quantity_after, user_name)
            SELECT p_branch, i.id, i.item_code, i.name, 'استيراد من المربع', v_qty, 0, v_qty, COALESCE(v_emp_name, auth.uid()::text)
            FROM public.inventory i WHERE i.id = v_new_id;
        END IF;
    END LOOP;

    INSERT INTO public.inventory_import_log (branch_id, file_name, apply_mode, employee_id, employee_name, counts, preview)
    VALUES (p_branch, NULLIF(btrim(p_file), ''), p_mode, v_emp_id, v_emp_name,
        jsonb_build_object('rows', jsonb_array_length(p_rows), 'quantities_changed', n_qty, 'quantities_same', n_same,
                           'prices', n_price, 'new', n_new, 'needs_packaging', n_pending, 'negative_offset', n_negative),
        p_preview);
    RETURN jsonb_build_object('quantities_changed', n_qty, 'quantities_same', n_same, 'prices', n_price, 'new', n_new, 'needs_packaging', n_pending,
                              'negative_offset', n_negative);
END $$;

COMMENT ON FUNCTION public.import_inventory_rows(text, jsonb) IS
    'الاستيراد القديم بـ «ت» (الفرع + رقم السطر بالمربع، والرقم يتغيّر). مسدود من 20261262: محد بالتطبيق يشغله، والاستيراد صار بـ apply_murabba_import (بالاسم).';
REVOKE EXECUTE ON FUNCTION public.import_inventory_rows(text, jsonb) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
