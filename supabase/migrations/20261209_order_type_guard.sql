-- ============================================================================
--  An order does not switch between work order and direct sale once it holds money or stock (2026-12-09)
--
--  The closed-invoice lock (20261207) and the work-order stock sync (20261129) both step aside for
--  direct sales (order_type 'sale'). Turning a closed or stock-holding work order into a sale through
--  the API would therefore slip past both: the total could change and the materials it took would
--  never be given back. The screens never switch the type on edit; this refuses it on the server.
--
--  Idempotent and safe to re-run.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.order_type_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    old_p JSONB := (CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END) -> 'pricing';
BEGIN
    IF NEW.order_type IS DISTINCT FROM OLD.order_type
       AND COALESCE(current_setting('app.closed_edit', true), '') <> 'on' THEN
        IF COALESCE(old_p ->> 'accounted', '') = 'true' THEN
            RAISE EXCEPTION 'الفاتورة محاسَبة ومغلقة ولا يتغيّر نوعها (أمر عمل / بيع مباشر). افتحها أولاً بزر «إرجاع للعمل».'
                USING ERRCODE = 'check_violation';
        END IF;
        IF EXISTS (SELECT 1 FROM public.inventory_sale_lines l WHERE l.report_id = OLD.id) THEN
            RAISE EXCEPTION 'هذا الطلب صرف مواد من المخزن، فلا يتغيّر نوعه (أمر عمل / بيع مباشر). أنشئ طلباً جديداً بالنوع الصحيح.'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS order_type_guard ON public.inspection_reports;
CREATE TRIGGER order_type_guard BEFORE UPDATE OF order_type ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.order_type_guard();
