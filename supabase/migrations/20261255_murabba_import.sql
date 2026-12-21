-- 0-ب (2026-12-20). «استيراد وتحديث» reads any file from المربع: the columns are mapped on screen, and an
-- item is found by its name inside the branch, no longer by «ت» (a row number in المربع that is renumbered
-- by the filter and moves when an item is added or deleted: 702 of 1,771 in the garage's file had moved).
--
-- 1) inventory: murabba_name (the name المربع uses, kept so the next file matches even when our name changed),
--    murabba_code («رمز المادة» when the file has it: matched before the name), needs_packaging (an item
--    added from a file with no packaging: «تحتاج إكمال التعبئة», its balance is not written until then).
-- 2) import_column_presets: the column mapping saved per branch and headers; the same headers next time get
--    the same mapping.
-- 3) inventory_import_log: every import applied, with the preview it was applied from.
-- 4) apply_murabba_import: applies the preview the screen built (quantities, prices or all). Every balance
--    change is a move «استيراد من المربع» under the employee's name. Nothing is deleted: the items that are
--    not in the file are only listed on screen.
-- 5) inventory_import_status: the last import of each branch (the reminder after 7 days).
-- Same permission as before: «يستورد ملف المخزن» with both prices; without «كل الفروع» only one's own branch.
-- import_inventory_rows (the old template import) stays as it is.

ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS murabba_name TEXT;
ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS murabba_code TEXT;
ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS needs_packaging BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN public.inventory.murabba_name IS 'اسم المادة بالمربع عند آخر استيراد (المطابقة الجاية تلكاها حتى لو الاسم عدنا تغيّر).';
COMMENT ON COLUMN public.inventory.murabba_code IS '«رمز المادة» بالمربع إذا الملف بيه: يطابق قبل الاسم.';
COMMENT ON COLUMN public.inventory.needs_packaging IS 'مادة انضافت من ملف المربع بدون تعبئة: تحتاج إكمال التعبئة، ورصيدها ما ينكتب لحد ما تنكمل.';

CREATE TABLE IF NOT EXISTS public.import_column_presets (
    branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
    headers_key TEXT NOT NULL,
    headers TEXT[] NOT NULL,
    mapping JSONB NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (branch_id, headers_key)
);
COMMENT ON TABLE public.import_column_presets IS 'ربط أعمدة ملف المربع لكل فرع: headers_key العناوين بعد التطبيع، mapping {رقم العمود: الحقل}.';

CREATE TABLE IF NOT EXISTS public.inventory_import_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    branch_id UUID NOT NULL REFERENCES public.branches(id),
    file_name TEXT,
    apply_mode TEXT NOT NULL CHECK (apply_mode IN ('quantities', 'prices', 'all')),
    employee_id UUID,
    employee_name TEXT,
    counts JSONB NOT NULL DEFAULT '{}',
    preview JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_import_log_branch_idx ON public.inventory_import_log (branch_id, created_at DESC);
COMMENT ON TABLE public.inventory_import_log IS 'سجل استيراد ملفات المربع: منو، ومتى، وأي وضع، والأعداد، والمعاينة اللي انطبقت.';

ALTER TABLE public.import_column_presets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_import_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.import_column_presets, public.inventory_import_log FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.import_column_presets, public.inventory_import_log FROM authenticated;
GRANT SELECT ON public.import_column_presets, public.inventory_import_log TO authenticated;

-- Whoever may import into that branch reads its presets and its log (they are written by the functions below).
CREATE OR REPLACE FUNCTION public.can_import_branch(p_branch UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.has_permission('inventory.import')
       AND (public.has_permission('inventory.all_branches')
            OR p_branch = (SELECT e.branch_id FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1));
$$;
REVOKE ALL ON FUNCTION public.can_import_branch(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.can_import_branch(UUID) TO authenticated;

DROP POLICY IF EXISTS import_column_presets_read ON public.import_column_presets;
CREATE POLICY import_column_presets_read ON public.import_column_presets FOR SELECT TO authenticated
    USING ((SELECT public.can_import_branch(branch_id)));
DROP POLICY IF EXISTS inventory_import_log_read ON public.inventory_import_log;
CREATE POLICY inventory_import_log_read ON public.inventory_import_log FOR SELECT TO authenticated
    USING ((SELECT public.can_import_branch(branch_id)));

CREATE OR REPLACE FUNCTION public.save_import_preset(p_branch UUID, p_key TEXT, p_headers TEXT[], p_mapping JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول.'; END IF;
    IF NOT public.can_import_branch(p_branch) THEN RAISE EXCEPTION 'تستورد لفرعك فقط، وبصلاحية «يستورد ملف المخزن».'; END IF;
    IF NULLIF(btrim(p_key), '') IS NULL OR jsonb_typeof(p_mapping) <> 'object' THEN RAISE EXCEPTION 'ربط الأعمدة غير صالح.'; END IF;
    INSERT INTO public.import_column_presets (branch_id, headers_key, headers, mapping, updated_by, updated_at)
    VALUES (p_branch, p_key, p_headers, p_mapping,
            (SELECT e.name FROM public.employees e WHERE e.auth_id = auth.uid() LIMIT 1), now())
    ON CONFLICT (branch_id, headers_key) DO UPDATE
        SET headers = excluded.headers, mapping = excluded.mapping, updated_by = excluded.updated_by, updated_at = now();
END $$;
REVOKE ALL ON FUNCTION public.save_import_preset(UUID, TEXT, TEXT[], JSONB) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.save_import_preset(UUID, TEXT, TEXT[], JSONB) TO authenticated;

-- p_rows: one object per line to apply, as the preview built it:
--   matched: inventory_id, murabba_id, murabba_name, murabba_code?, quantity? (in the item's balance unit),
--            sell_price? purchase_price? purchase_currency? last_purchase_price? price_wholesale? special_price?
--            price_unit1? price_unit2? price_unit3?
--   new (mode «all» only, no inventory_id): name, murabba_id, murabba_name, murabba_code?, unit1? unit2? unit3?
--            unit1_to_unit2? unit2_to_unit3? base_unit? quantity? category? supplier? location? min_quantity?
--            stock_text? and the prices.
CREATE OR REPLACE FUNCTION public.apply_murabba_import(p_branch UUID, p_mode TEXT, p_file TEXT, p_rows JSONB, p_preview JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    r JSONB;
    item public.inventory%ROWTYPE;
    v_emp_id UUID; v_emp_name TEXT;
    v_qty NUMERIC; v_new_id UUID; v_unit1 TEXT; v_no_pack BOOLEAN;
    n_qty INT := 0; n_price INT := 0; n_new INT := 0; n_pending INT := 0; n_same INT := 0;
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
                           'prices', n_price, 'new', n_new, 'needs_packaging', n_pending),
        p_preview);
    RETURN jsonb_build_object('quantities_changed', n_qty, 'quantities_same', n_same, 'prices', n_price, 'new', n_new, 'needs_packaging', n_pending);
END $$;
REVOKE ALL ON FUNCTION public.apply_murabba_import(UUID, TEXT, TEXT, JSONB, JSONB) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.apply_murabba_import(UUID, TEXT, TEXT, JSONB, JSONB) TO authenticated;

-- The last import of each branch the caller may see (its own branch, or every branch with «كل الفروع»):
-- the new log first, then the moves the old import wrote.
CREATE OR REPLACE FUNCTION public.inventory_import_status()
RETURNS TABLE (branch_id UUID, branch_name TEXT, last_import_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT b.id, b.name, GREATEST(
        (SELECT max(l.created_at) FROM public.inventory_import_log l WHERE l.branch_id = b.id),
        (SELECT max(t.created_at) FROM public.inventory_transactions t
          WHERE t.branch_id = b.id AND t.transaction_type IN ('استيراد رصيد', 'تحديث كمية', 'استيراد من المربع')))
    FROM public.branches b
    WHERE public.is_staff()
      AND (public.has_permission('inventory.all_branches')
           OR b.id = (SELECT e.branch_id FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1));
$$;
REVOKE ALL ON FUNCTION public.inventory_import_status() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.inventory_import_status() TO authenticated;

NOTIFY pgrst, 'reload schema';
