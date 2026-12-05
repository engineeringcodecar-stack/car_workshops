-- ============================================================================
--  The stock for every account, and each inventory price allowed on its own (2026-12-17)
--
--  Abbas: the stock page shows for every account, not only the owner's; and the prices are
--  allowed one by one («كل سعر وحده ينخفي مو الكل»).
--    * employees.inventory_price_fields: the inventory price columns this account sees
--      (sell_price, purchase_price, special_price, price_wholesale, price_unit1..3,
--      last_purchase_price). Owner/Admin always see all of them.
--    * Accounts that had the old single switch (permission_inventory_prices) keep every price.
--      The old switch stays and still controls the money figures in the reports.
--    * update_inventory_item drops any price key the editor may not see.
--    * The oversight log records changes of the new column.
--  Idempotent and safe to re-run.
-- ============================================================================

ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS inventory_price_fields TEXT[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employees_inventory_price_fields_known') THEN
        ALTER TABLE public.employees ADD CONSTRAINT employees_inventory_price_fields_known CHECK (inventory_price_fields <@
            ARRAY['sell_price','purchase_price','special_price','price_wholesale','price_unit1','price_unit2','price_unit3','last_purchase_price']::TEXT[]);
    END IF;
END $$;

-- Once: accounts with the old switch keep seeing every price (only where nothing was chosen yet).
UPDATE public.employees
SET inventory_price_fields = ARRAY['sell_price','purchase_price','special_price','price_wholesale','price_unit1','price_unit2','price_unit3','last_purchase_price']
WHERE COALESCE(permission_inventory_prices, FALSE) AND inventory_price_fields = '{}';

CREATE OR REPLACE FUNCTION public.update_inventory_item(p_id UUID, p_data JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
    all_prices CONSTANT TEXT[] := ARRAY['sell_price','purchase_price','special_price','price_wholesale','price_unit1','price_unit2','price_unit3','last_purchase_price'];
    may_see TEXT[];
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
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول.'; END IF;
    SELECT * INTO me FROM public.employees WHERE auth_id = auth.uid() AND archived_at IS NULL LIMIT 1;
    IF NOT FOUND OR me.role NOT IN ('Owner', 'Admin', 'BranchManager') THEN
        RAISE EXCEPTION 'تعديل المواد متاح للمالك والمدير ومدير الفرع فقط.';
    END IF;
    SELECT * INTO item FROM public.inventory WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'المادة لم تعد موجودة.'; END IF;
    IF me.role = 'BranchManager' AND item.branch_id IS DISTINCT FROM me.branch_id THEN
        RAISE EXCEPTION 'مدير الفرع يعدّل مواد فرعه فقط.';
    END IF;
    -- A price the editor may not see is never written: its key is dropped from the data.
    may_see := CASE WHEN me.role IN ('Owner', 'Admin') THEN all_prices ELSE COALESCE(me.inventory_price_fields, '{}') END;
    p_data := p_data - ARRAY(SELECT unnest(all_prices) EXCEPT SELECT unnest(may_see));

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
        VALUES (item.branch_id, item.id, item.item_code, v_name, 'تعديل مادة',
            v_qty - COALESCE(item.quantity, 0), COALESCE(item.quantity, 0), v_qty, COALESCE(me.name, auth.uid()::TEXT));
    END IF;
END $$;
REVOKE ALL ON FUNCTION public.update_inventory_item(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_inventory_item(UUID, JSONB) TO authenticated;

DROP TRIGGER IF EXISTS audit_update ON public.employees;
CREATE TRIGGER audit_update AFTER UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(
    'name,username,role,branch_id,permission_dashboard,permission_reception,permission_work_orders,permission_customers,permission_reports,permission_employees,permission_inventory_prices,inventory_price_fields,allowed_pages,max_discount_percent');
