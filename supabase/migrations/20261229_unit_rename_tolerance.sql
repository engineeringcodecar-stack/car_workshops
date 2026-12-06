-- ============================================================================
--  Renaming a unit after it was sold (2026-12-06). A finished order keeps the unit name it was
--  sold in; once the item's unit is renamed (كارتون → تك) or removed, editing or re-finishing
--  that order failed with «التعبئة غير معرفة» until the item was picked again.
--  Now: the order converts the way it did at its last finish, and an item with a single unit
--  takes any name as that unit. Multi-unit items whose unit is gone still ask for the item to be
--  picked again (the factor cannot be guessed). Renames stay free: no import is blocked.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sync_work_order_stock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
        -- An item with a single unit: whatever the order calls it, it is that unit.
        IF per IS NULL AND COALESCE(btrim(item.unit2), '') = '' AND COALESCE(btrim(item.unit3), '') = '' THEN per := 1; END IF;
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
$function$;
