-- ============================================================================
--  A closed invoice's materials are locked too (2026-12-11)
--
--  20261207 froze a closed invoice's total and discount. A material could still be swapped for
--  another at the same price (A → B, both 20,000): the total stayed, so the lock let it through,
--  and the stock sync gave A back and took B on an invoice the accountant had already closed.
--  Now the stock lines (work_order_stock_lines: custom materials and service-row materials) of a
--  closed work order do not change either until it is reopened. Same bypass as 20261207.
--
--  Idempotent and safe to re-run.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.closed_invoice_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    old_root JSONB := CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END;
    new_root JSONB := CASE WHEN jsonb_typeof(NEW.selected_services) = 'array' THEN NEW.selected_services -> 0 ELSE NEW.selected_services END;
    old_p JSONB := old_root -> 'pricing';
    new_p JSONB := new_root -> 'pricing';
BEGIN
    IF NEW.order_type IS DISTINCT FROM 'sale'
       AND COALESCE(old_p ->> 'accounted', '') = 'true' AND COALESCE(new_p ->> 'accounted', '') = 'true'
       AND COALESCE(current_setting('app.closed_edit', true), '') <> 'on' THEN
        IF COALESCE(NEW.total_price, 0) <> COALESCE(OLD.total_price, 0)
           OR public.pricing_num(new_p ->> 'discount') <> public.pricing_num(old_p ->> 'discount') THEN
            RAISE EXCEPTION 'الفاتورة محاسَبة ومغلقة: لا يتغيّر مجموعها ولا خصمها. افتحها أولاً بزر «فتح فاتورة مغلقة» أو «إرجاع للعمل» (يُسجَّل في الرقابة)، ثم عدّل.'
                USING ERRCODE = 'check_violation';
        END IF;
        IF public.work_order_stock_lines(new_root) IS DISTINCT FROM public.work_order_stock_lines(old_root) THEN
            RAISE EXCEPTION 'الفاتورة محاسَبة ومغلقة: لا تتغيّر موادها من المخزن. افتحها أولاً بزر «إرجاع للعمل» (يُسجَّل في الرقابة)، ثم عدّل.'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS closed_invoice_guard ON public.inspection_reports;
CREATE TRIGGER closed_invoice_guard BEFORE UPDATE OF total_price, selected_services ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.closed_invoice_guard();
