-- ============================================================================
--  A closed invoice stays in its branch (2026-12-13)
--
--  Its income is counted on the branch it was closed in; moving it afterwards shifted closed revenue
--  between branches. Same guard as 20261211 plus the branch, and the trigger now also fires on
--  branch_id. Same bypass. Idempotent and safe to re-run.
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
        IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
            RAISE EXCEPTION 'الفاتورة محاسَبة ومغلقة ولا تنتقل إلى فرع آخر (دخلها محسوب على فرعها). افتحها أولاً بزر «إرجاع للعمل».'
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
CREATE TRIGGER closed_invoice_guard BEFORE UPDATE OF total_price, selected_services, branch_id ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.closed_invoice_guard();
