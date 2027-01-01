-- 20261312_workshop_parts_lines
-- «قطع لأوامر الورشة»: فرع قطع الغيار يضيف مواد من مخزنه لأمر عمل مفتوح بفرع مربوط بيه (الصناعية).
-- • المادة تنقص من مخزن قطع الغيار فوراً (حركة مخزن «سحب لأمر ورشة»)، وترجع إذا انشال السطر («إرجاع من أمر ورشة»).
-- • السطر محفوظ بجدول مستقل (work_order_branch_lines) مو داخل selected_services، فشغل الصناعية على الأمر
--   ما يمسحه، وسحب مخزن الصناعية (sync_work_order_stock) ما يلمسه، ومبيعات الصناعية ما تحسبه.
--   وما يلمس inventory_sale_lines أصلاً.
-- • الإضافة والحذف بس عن طريق الدوال؛ لموظف فرع المصدر أو Owner/Admin، وعلى أمر مو منتهي ولا ملغى ولا محاسَب.
-- المرحلة الجاية: الفاتورة بجزئين بالمحاسبة، أمانة الصناعية لقطع الغيار، وإرجاع السطور لو انلغى الأمر.
-- ماكو تغيير على بيانات موجودة.

-- 1) أي فرع يكدر يضيف لأوامر أي فرع
CREATE TABLE IF NOT EXISTS public.branch_stock_links (
    source_branch_id uuid NOT NULL REFERENCES public.branches(id),
    target_branch_id uuid NOT NULL REFERENCES public.branches(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_branch_id, target_branch_id),
    CHECK (source_branch_id <> target_branch_id)
);
ALTER TABLE public.branch_stock_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_stock_links_read ON public.branch_stock_links;
CREATE POLICY branch_stock_links_read ON public.branch_stock_links FOR SELECT TO authenticated USING ((SELECT public.is_staff()));
INSERT INTO public.branch_stock_links (source_branch_id, target_branch_id)
VALUES ('2ba82a90-b12a-4432-88ab-b406a433352b', 'a9d32e9b-57ba-4d58-aced-8fe797113ea7')  -- قطع الغيار → الصناعية
ON CONFLICT DO NOTHING;

-- 2) السطور
CREATE TABLE IF NOT EXISTS public.work_order_branch_lines (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL REFERENCES public.inspection_reports(id) ON DELETE CASCADE,
    source_branch_id uuid NOT NULL REFERENCES public.branches(id),
    inventory_id uuid NOT NULL REFERENCES public.inventory(id),
    item_name text NOT NULL,
    item_code text,
    package_unit text NOT NULL,
    quantity numeric NOT NULL CHECK (quantity > 0),
    unit_price numeric NOT NULL CHECK (unit_price >= 0),
    total_price numeric NOT NULL,
    stock_quantity numeric NOT NULL DEFAULT 0,   -- كم نقص من الرصيد (الكمية × حجم التعبئة)
    added_by uuid REFERENCES public.employees(id),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_order_branch_lines_report_idx ON public.work_order_branch_lines(report_id);
CREATE INDEX IF NOT EXISTS work_order_branch_lines_source_idx ON public.work_order_branch_lines(source_branch_id, created_at DESC);
ALTER TABLE public.work_order_branch_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS work_order_branch_lines_read ON public.work_order_branch_lines;
CREATE POLICY work_order_branch_lines_read ON public.work_order_branch_lines FOR SELECT TO authenticated USING ((SELECT public.is_staff()));

-- حركة المخزن: الإضافة تنقص رصيد فرع المصدر، والحذف يرجعه (نفس منطق apply_inventory_sale_line؛
-- المادة الخدمية ما إلها رصيد). حذف أمر العمل يحذف سطوره (CASCADE) فترجع الكمية هم.
CREATE OR REPLACE FUNCTION public.apply_workshop_parts_line()
 RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE item public.inventory%ROWTYPE; before_qty numeric(18,6); after_qty numeric(18,6);
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT * INTO item FROM public.inventory WHERE id = NEW.inventory_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'المادة المخزنية لم تعد موجودة.'; END IF;
        IF item.branch_id IS DISTINCT FROM NEW.source_branch_id THEN RAISE EXCEPTION 'المادة لا تتبع فرع المصدر.'; END IF;
        IF item.item_kind = 'service' THEN RETURN NEW; END IF;
        before_qty := COALESCE(item.quantity, 0);
        after_qty := before_qty - NEW.stock_quantity;   -- البيع بالسالب مسموح
        UPDATE public.inventory SET quantity = after_qty WHERE id = item.id;
        INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
            quantity_changed, quantity_before, quantity_after, reference_id, user_name)
        VALUES (NEW.source_branch_id, item.id, item.item_code, item.name, 'سحب لأمر ورشة',
            -NEW.stock_quantity, before_qty, after_qty, NEW.report_id, 'قطع لأوامر الورشة');
        RETURN NEW;
    END IF;
    SELECT * INTO item FROM public.inventory WHERE id = OLD.inventory_id FOR UPDATE;
    IF FOUND AND COALESCE(item.item_kind, '') <> 'service' THEN
        before_qty := COALESCE(item.quantity, 0);
        after_qty := before_qty + OLD.stock_quantity;
        UPDATE public.inventory SET quantity = after_qty WHERE id = item.id;
        INSERT INTO public.inventory_transactions (branch_id, inventory_id, item_code, item_name, transaction_type,
            quantity_changed, quantity_before, quantity_after, reference_id, user_name)
        VALUES (OLD.source_branch_id, item.id, OLD.item_code, OLD.item_name, 'إرجاع من أمر ورشة',
            OLD.stock_quantity, before_qty, after_qty, OLD.report_id, 'قطع لأوامر الورشة');
    END IF;
    RETURN OLD;
END $function$;
DROP TRIGGER IF EXISTS workshop_parts_line_stock ON public.work_order_branch_lines;
CREATE TRIGGER workshop_parts_line_stock BEFORE INSERT OR DELETE ON public.work_order_branch_lines
    FOR EACH ROW EXECUTE FUNCTION public.apply_workshop_parts_line();

-- 3) فروع المصدر اللي يشتغل بيها المستخدم (Owner/Admin: كل فروع المصدر)
CREATE OR REPLACE FUNCTION public.workshop_parts_my_sources()
 RETURNS SETOF uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
    SELECT DISTINCT l.source_branch_id
    FROM public.branch_stock_links l
    JOIN public.employees e ON e.auth_id = auth.uid() AND e.archived_at IS NULL AND e.role::text <> 'Technician'
    WHERE e.role::text IN ('Owner', 'Admin')
       OR l.source_branch_id = e.branch_id
       OR l.source_branch_id = ANY (COALESCE(e.branch_ids, '{}'::uuid[]));
$function$;

-- 4) الأوامر المفتوحة بالفروع المربوطة
CREATE OR REPLACE FUNCTION public.workshop_parts_open_orders(p_source uuid)
 RETURNS TABLE(report_id uuid, report_number integer, branch_id uuid, branch_name text, created_at timestamptz,
               workflow_stage text, customer text, car text, plate text, lines integer, lines_total numeric)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
    SELECT r.id, r.report_number, r.branch_id, b.name, r.created_at, r.workflow_stage,
           cl.name, concat_ws(' ', v.make, v.model), v.plate_number,
           (SELECT count(*)::int FROM public.work_order_branch_lines x WHERE x.report_id = r.id AND x.source_branch_id = p_source),
           (SELECT COALESCE(sum(x.total_price), 0) FROM public.work_order_branch_lines x WHERE x.report_id = r.id AND x.source_branch_id = p_source)
    FROM public.branch_stock_links l
    JOIN public.inspection_reports r ON r.branch_id = l.target_branch_id
    JOIN public.branches b ON b.id = r.branch_id
    LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
    LEFT JOIN public.clients cl ON cl.id = v.client_id
    WHERE l.source_branch_id = p_source
      AND p_source IN (SELECT public.workshop_parts_my_sources())
      AND r.status::text NOT IN ('تم الانتهاء', 'ملغى')
      AND COALESCE(r.order_type::text, '') <> 'sale'
      AND r.created_at > now() - interval '45 days'
    ORDER BY r.created_at DESC;
$function$;

-- 5) إضافة سطر
CREATE OR REPLACE FUNCTION public.workshop_parts_add(p_report uuid, p_inventory uuid, p_unit text, p_qty numeric)
 RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
    r public.inspection_reports%ROWTYPE; item public.inventory%ROWTYPE;
    per numeric; price numeric; me uuid; line_id uuid; unit text := btrim(COALESCE(p_unit, ''));
BEGIN
    SELECT * INTO item FROM public.inventory WHERE id = p_inventory;
    IF NOT FOUND THEN RAISE EXCEPTION 'المادة ما موجودة بالمخزن.'; END IF;
    IF item.branch_id NOT IN (SELECT public.workshop_parts_my_sources()) THEN
        RAISE EXCEPTION 'ما عندك صلاحية تضيف من مخزن هذا الفرع.';
    END IF;
    SELECT * INTO r FROM public.inspection_reports WHERE id = p_report FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'أمر العمل ما موجود.'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.branch_stock_links WHERE source_branch_id = item.branch_id AND target_branch_id = r.branch_id) THEN
        RAISE EXCEPTION 'هذا الفرع مو مربوط بفرع أمر العمل.';
    END IF;
    IF r.status::text IN ('تم الانتهاء', 'ملغى') THEN RAISE EXCEPTION 'أمر العمل منتهي أو ملغى.'; END IF;
    IF COALESCE((CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb -> 0 ELSE r.selected_services::jsonb END) -> 'pricing' ->> 'accounted', '') = 'true' THEN
        RAISE EXCEPTION 'فاتورة هذا الأمر محاسَبة.';
    END IF;
    IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'الكمية لازم تكون أكثر من صفر.'; END IF;
    IF unit = '' THEN unit := COALESCE(NULLIF(btrim(item.base_unit), ''), NULLIF(btrim(item.unit1), ''), 'قطعة'); END IF;

    per := public.inventory_stock_per_package(item, unit);
    IF per IS NULL AND (item.item_kind = 'service' OR (COALESCE(btrim(item.unit2), '') = '' AND COALESCE(btrim(item.unit3), '') = '')) THEN per := 1; END IF;
    IF per IS NULL OR per <= 0 THEN RAISE EXCEPTION 'التعبئة «%» غير معرفة للمادة «%».', unit, item.name; END IF;
    price := COALESCE(public.inventory_package_price(item, unit), 0);

    SELECT e.id INTO me FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1;

    -- السحب من مخزن فرع المصدر يصير بالـ trigger
    INSERT INTO public.work_order_branch_lines (report_id, source_branch_id, inventory_id, item_name, item_code, package_unit, quantity, unit_price, total_price, stock_quantity, added_by)
    VALUES (r.id, item.branch_id, item.id, item.name, item.item_code, unit, p_qty, price, round(p_qty * price, 2), round(p_qty * per, 6), me)
    RETURNING id INTO line_id;

    RETURN line_id;
END $function$;

-- 6) حذف سطر (الكمية ترجع للمخزن)
CREATE OR REPLACE FUNCTION public.workshop_parts_remove(p_line uuid)
 RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE x public.work_order_branch_lines%ROWTYPE; r public.inspection_reports%ROWTYPE;
BEGIN
    SELECT * INTO x FROM public.work_order_branch_lines WHERE id = p_line;
    IF NOT FOUND THEN RETURN; END IF;
    IF x.source_branch_id NOT IN (SELECT public.workshop_parts_my_sources()) THEN
        RAISE EXCEPTION 'ما عندك صلاحية على سطور هذا الفرع.';
    END IF;
    SELECT * INTO r FROM public.inspection_reports WHERE id = x.report_id FOR UPDATE;
    IF r.status::text = 'تم الانتهاء' OR COALESCE((CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb -> 0 ELSE r.selected_services::jsonb END) -> 'pricing' ->> 'accounted', '') = 'true' THEN
        RAISE EXCEPTION 'أمر العمل منتهي أو محاسَب؛ ما ينشال منه.';
    END IF;
    DELETE FROM public.work_order_branch_lines WHERE id = p_line;   -- الكمية ترجع بالـ trigger
END $function$;

REVOKE ALL ON FUNCTION public.workshop_parts_my_sources() FROM public, anon;
REVOKE ALL ON FUNCTION public.workshop_parts_open_orders(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.workshop_parts_add(uuid, uuid, text, numeric) FROM public, anon;
REVOKE ALL ON FUNCTION public.workshop_parts_remove(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.workshop_parts_my_sources() TO authenticated;
GRANT EXECUTE ON FUNCTION public.workshop_parts_open_orders(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.workshop_parts_add(uuid, uuid, text, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.workshop_parts_remove(uuid) TO authenticated;
