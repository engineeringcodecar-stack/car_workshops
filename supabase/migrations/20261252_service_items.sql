-- «مادة خدمية» (2026-12-20). Labour and services (غسل، أجور عمل، فحص…) sit in the stock sheet next to the
-- materials and were treated as materials: a sale took them out of the balance («غسل كامل» −126), most read
-- «نافد», and some carry a purchase price.
--
-- 1) inventory.item_kind: 'product' (default) or 'service'. First filled from the category «خدمات»
--    (product_categories.is_service), except the six «بوشه ذراع» parts of فرع قطع الغيار that were put
--    in «خدمات» by mistake (they are parts with a dollar purchase price; 20261253 moves them to «أخرى»),
--    plus nine labour items that item_master calls a service but that sit in another category
--    (owner's decision, 2026-12-20).
-- 2) Taking stock skips a service: the sale line is still written (inventory_sale_lines, with its price,
--    so the sales count it) but the balance is not touched and no stock move is written.
-- 3) inventory_item_apply takes item_kind: a service is saved with balance 0, minimum 0 and no purchase price.
-- 4) sales_ledger: a service's profit is its sale, its cost 0, is_service true (item_kind decides for
--    a line linked to an item; the category only for a murabba line with no item).
--
-- Not in this file: the balances and purchase prices of the existing services are put to 0 / empty by a
-- separate data change, after the owner approves the list. The «الملخص المخزني» functions
-- (inventory_stock_state, inventory_insights, inventory_summary) still leave services out by their
-- category; they move to item_kind when the two branches are merged.
--
-- product_categories and sales_ledger come from 20261247–20261250 (branch updates/inventory-summary, applied
-- on the live database): the parts that use them run only where they exist.

ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS item_kind TEXT NOT NULL DEFAULT 'product';
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_item_kind_check') THEN
        ALTER TABLE public.inventory ADD CONSTRAINT inventory_item_kind_check CHECK (item_kind IN ('product', 'service'));
    END IF;
END $$;
COMMENT ON COLUMN public.inventory.item_kind IS 'product: a material with a balance. service: labour or a service (غسل، أجور عمل، فحص): sold with its price, never taken from stock.';

DO $$ BEGIN
    IF to_regclass('public.product_categories') IS NOT NULL THEN
        UPDATE public.inventory i SET item_kind = 'service'
        FROM public.product_categories pc
        WHERE pc.id = i.main_category_id AND pc.is_service AND i.item_kind <> 'service'
          AND i.id NOT IN (   -- «بوشه ذراع رباط اوباما» (فرع قطع الغيار): parts, left as product
              '8a953f87-fb4b-4d52-99eb-591b9d98cec5', '68ef1f66-4054-40ac-9ed0-97b183ea5056',
              '3518b2a7-dab8-46ad-ab28-18075fb9a8ab', 'b3f38cc3-7a07-4e5f-8e5e-e59e26a1c13d',
              '3e806652-3978-46e9-8816-cb250f6afb3e', '641a874a-36d7-44fb-b3d5-59581aa23088');
    END IF;
END $$;
-- The nine item_master services outside «خدمات» (they keep their category).
UPDATE public.inventory SET item_kind = 'service'
WHERE item_kind <> 'service' AND id IN (
    '249e7818-3116-4eed-940e-c77309905472',   -- تنظيف حجر البيئة (بدون فك) V6 — الصناعية
    'ee2936e1-7340-473e-8df8-797317dc5d6b',   -- تنظيف جويتر — الصناعية
    'fb90833b-5d09-4d80-94dc-02dc7d4b9b48',   -- تعديل ويل — القطاع
    '26845f78-2013-4938-9f13-0bdfe97c0280',   -- تنظيف حجر البيئة (بدون فك) V4 — الصناعية
    'b68e2a3e-07d6-411b-a0d6-e52a5b363937',   -- اجور عمل تبديل هايدروليك الكير يدوي — الصناعية
    '2c15379d-75f6-4338-8b2c-61e60bb4a688',   -- لحيم -ستد — الصناعية
    '7ad1c3d5-98da-4d02-8387-519f9619be1b',   -- اجور فحص هايدروليك الكير — القطاع
    'b173c6b1-1ced-4189-9162-25116a95a440',   -- اجور تبديل فلتر الوقود — الصناعية
    '8255f8f5-8f8b-4339-8f4b-b8d618067880');  -- اجور عمل تبديل هايدروليك الكير بالجهاز — الصناعية

-- 2) The one place a sale takes stock (direct sales through save_inventory_sale and finished work orders
--    through sync_work_order_stock both write inventory_sale_lines).
CREATE OR REPLACE FUNCTION public.apply_inventory_sale_line()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
    -- A service is sold (the line stays, with its price) but has no balance: nothing to take, no move.
    if item.item_kind = 'service' then
      return new;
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
    -- A service gives nothing back either (its balance stays 0).
    if found and item.item_kind <> 'service' then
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
$$;

-- The old used_parts path (no rows today) skips a service too.
CREATE OR REPLACE FUNCTION public.deduct_inventory_on_usage()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE inventory
    SET quantity = quantity - NEW.quantity
    WHERE id = NEW.inventory_id AND item_kind <> 'service';
    RETURN NEW;
END;
$$;

-- A finished work order: a service line is written whatever unit the order calls it (it has no packaging).
CREATE OR REPLACE FUNCTION public.sync_work_order_stock()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    lines JSONB; old_lines JSONB; done BOOLEAN; was_done BOOLEAN := FALSE;
    line JSONB; item public.inventory%ROWTYPE; per NUMERIC; price NUMERIC; qty NUMERIC;
    taken JSONB;
BEGIN
    -- Direct sales keep their own path (save_inventory_sale).
    IF COALESCE(NEW.order_type::text, '') = 'sale' THEN RETURN NEW; END IF;
    lines := public.work_order_stock_lines(CASE WHEN jsonb_typeof(NEW.selected_services::jsonb) = 'array' THEN NEW.selected_services::jsonb -> 0 ELSE NEW.selected_services::jsonb END);
    done := NEW.status::text = 'تم الانتهاء';
    IF TG_OP = 'UPDATE' THEN
        was_done := OLD.status::text = 'تم الانتهاء';
        old_lines := public.work_order_stock_lines(CASE WHEN jsonb_typeof(OLD.selected_services::jsonb) = 'array' THEN OLD.selected_services::jsonb -> 0 ELSE OLD.selected_services::jsonb END);
        IF NOT done AND NOT was_done THEN RETURN NEW; END IF;
        IF done AND was_done AND lines = old_lines AND NEW.branch_id IS NOT DISTINCT FROM OLD.branch_id THEN RETURN NEW; END IF;
    ELSIF NOT done THEN
        RETURN NEW;
    END IF;

    -- What each line took per package, kept before the lines go: a unit renamed since the sale
    -- (كارتون → تك) still converts the way it did when the order was finished.
    SELECT jsonb_object_agg(l.inventory_id::text || '|' || l.package_unit, l.stock_quantity / l.quantity) INTO taken
    FROM public.inventory_sale_lines l WHERE l.report_id = NEW.id AND l.quantity > 0 AND l.package_unit IS NOT NULL;

    -- Give back what this order took (the sale-line trigger returns it to stock) ...
    DELETE FROM public.inventory_sale_lines WHERE report_id = NEW.id;
    IF NOT done THEN RETURN NEW; END IF;

    -- ... and take what it holds now.
    FOR line IN SELECT value FROM jsonb_array_elements(lines) LOOP
        SELECT * INTO item FROM public.inventory WHERE id = (line ->> 'inventory_id')::uuid FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'المادة «%» لم تعد موجودة في المخزن. احذفها من أمر العمل أو اختر غيرها.', COALESCE(line ->> 'label', '');
        END IF;
        per := public.inventory_stock_per_package(item, line ->> 'unit');
        IF per IS NULL THEN per := (taken ->> (item.id::text || '|' || (line ->> 'unit')))::numeric; END IF;
        -- An item with a single unit: whatever the order calls it, it is that unit. A service has no packaging.
        IF per IS NULL AND (item.item_kind = 'service' OR (COALESCE(btrim(item.unit2), '') = '' AND COALESCE(btrim(item.unit3), '') = '')) THEN per := 1; END IF;
        IF per IS NULL OR per <= 0 THEN
            RAISE EXCEPTION 'التعبئة «%» غير معرفة للمادة «%».', line ->> 'unit', item.name;
        END IF;
        qty := (line ->> 'qty')::numeric;
        price := COALESCE((line ->> 'unit_price')::numeric, public.inventory_package_price(item, line ->> 'unit'), 0);
        INSERT INTO public.inventory_sale_lines (report_id, inventory_id, branch_id, item_code, item_name, package_unit, quantity, stock_quantity, unit_price, total_price)
        VALUES (NEW.id, item.id, NEW.branch_id, item.item_code, item.name, line ->> 'unit', qty, round(qty * per, 6), price, round(qty * price, 2));
    END LOOP;
    RETURN NEW;
END;
$$;

-- 3) Saving an item (add_inventory_item / update_inventory_item): item_kind is taken when sent.
--    A service: balance 0, minimum 0, and no purchase price (cleared only for whoever may write it:
--    the ledger gives a service no cost anyway).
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
END $$;

-- 4) sales_ledger: a service sells with no cost (its profit is its sale). item_kind decides for a line
--    linked to an item, the category for a murabba line with no item.
DO $outer$ BEGIN
    IF to_regclass('public.sales_ledger') IS NULL THEN RETURN; END IF;
    EXECUTE $v$
CREATE OR REPLACE VIEW public.sales_ledger WITH (security_invoker = true) AS
 WITH cut AS (
         SELECT sales_cutover_at() AS at
        )
 SELECT h.branch_id,
    h.sold_at,
    'murabba'::text AS source,
    h.invoice_no,
    h.customer,
    h.inventory_id,
    h.item_name,
    COALESCE(i.main_category_id, h.guess_category_id) AS main_category_id,
        CASE
            WHEN i.id IS NOT NULL THEN i.brand_id
            ELSE h.guess_brand_id
        END AS brand_id,
    h.qty,
    h.unit,
    h.total,
        CASE
            WHEN k.svc THEN 0::numeric
            ELSE h.cost_iqd
        END AS cost_iqd,
        CASE
            WHEN k.svc THEN 0::numeric
            ELSE h.cost_usd
        END AS cost_usd,
        CASE
            WHEN k.svc THEN h.total
            WHEN h.buy_currency = 'IQD'::text THEN h.total - h.cost_iqd
            ELSE NULL::numeric
        END AS profit_iqd,
    k.svc AS is_service,
    h.is_inter_branch,
        CASE
            WHEN k.svc THEN 'IQD'::text
            ELSE h.buy_currency
        END AS cost_currency,
    h.qty AS sale_qty,
    h.unit AS sale_unit
   FROM sales_history h
     CROSS JOIN cut
     LEFT JOIN inventory i ON i.id = h.inventory_id
     LEFT JOIN product_categories pc ON pc.id = COALESCE(i.main_category_id, h.guess_category_id)
     CROSS JOIN LATERAL (SELECT COALESCE(i.item_kind = 'service'::text, pc.is_service, false) AS svc) k
  WHERE h.sold_at < cut.at
UNION ALL
 SELECT l.branch_id,
    COALESCE(r.completed_at, r.created_at) AS sold_at,
    'system'::text AS source,
    r.report_number::text AS invoice_no,
    sales_order_customer(r.selected_services, cl.name) AS customer,
    l.inventory_id,
    l.item_name,
    i.main_category_id,
    i.brand_id,
    l.stock_quantity AS qty,
    COALESCE(NULLIF(btrim(i.base_unit), ''::text), NULLIF(btrim(i.unit1), ''::text), l.package_unit) AS unit,
    l.total_price AS total,
        CASE
            WHEN k.svc THEN 0::numeric
            WHEN i.purchase_currency = 'IQD'::text THEN l.stock_quantity * inventory_unit_cost(i.purchase_price, i.last_purchase_price)
            ELSE 0::numeric
        END AS cost_iqd,
        CASE
            WHEN k.svc THEN 0::numeric
            WHEN i.purchase_currency = 'USD'::text THEN l.stock_quantity * inventory_unit_cost(i.purchase_price, i.last_purchase_price)
            ELSE 0::numeric
        END AS cost_usd,
        CASE
            WHEN k.svc THEN l.total_price
            WHEN i.purchase_currency = 'IQD'::text THEN l.total_price - l.stock_quantity * inventory_unit_cost(i.purchase_price, i.last_purchase_price)
            ELSE NULL::numeric
        END AS profit_iqd,
    k.svc AS is_service,
    sales_is_inter_branch(sales_order_customer(r.selected_services, cl.name)) AS is_inter_branch,
        CASE
            WHEN k.svc THEN 'IQD'::text
            ELSE i.purchase_currency
        END AS cost_currency,
    l.quantity AS sale_qty,
    COALESCE(NULLIF(btrim(l.package_unit), ''::text), NULLIF(btrim(i.base_unit), ''::text), NULLIF(btrim(i.unit1), ''::text)) AS sale_unit
   FROM inventory_sale_lines l
     CROSS JOIN cut
     JOIN inspection_reports r ON r.id = l.report_id
     LEFT JOIN vehicles v ON v.id = r.vehicle_id
     LEFT JOIN clients cl ON cl.id = v.client_id
     LEFT JOIN inventory i ON i.id = l.inventory_id
     LEFT JOIN product_categories pc ON pc.id = i.main_category_id
     CROSS JOIN LATERAL (SELECT COALESCE(i.item_kind = 'service'::text, pc.is_service, false) AS svc) k
  WHERE COALESCE(r.completed_at, r.created_at) >= cut.at
UNION ALL
 SELECT s.branch_id,
    s.sold_at,
    s.source,
    s.invoice_no,
    s.customer,
    s.inventory_id,
    s.item_name,
    s.main_category_id,
    s.brand_id,
    s.qty,
    s.unit,
    s.total,
    s.cost_iqd,
    s.cost_usd,
    s.profit_iqd,
    s.is_service,
    s.is_inter_branch,
    s.cost_currency,
    s.sale_qty,
    s.sale_unit
   FROM sales_order_lines s
     CROSS JOIN cut
  WHERE s.sold_at >= cut.at
$v$;
END $outer$;

NOTIFY pgrst, 'reload schema';
