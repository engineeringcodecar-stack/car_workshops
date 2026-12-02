-- ============================================================================
--  A closed invoice is locked (2026-12-07, Abbas 2026-12-02)
--
--  Once a work order's invoice is closed («إغلاق ومحاسبة الفاتورة», pricing.accounted), neither its
--  total nor its discount changes — up or down — while it stays closed. To change them it is opened
--  again («فتح فاتورة مغلقة» / «إرجاع للعمل»), which is recorded in الرقابة. Replaces the 20261206
--  rule, which only refused lowering the total. Other fields (amount received, notes, exclusion
--  from the audit page) can still be changed. Direct sales (order_type 'sale') keep their own path.
--
--  A data repair run by the developer may lift the lock for its own transaction only:
--      PERFORM set_config('app.closed_edit', 'on', true);
--
--  Idempotent and safe to re-run.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pricing_num(v TEXT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(NULLIF(regexp_replace(COALESCE(v, ''), '[^0-9.]', '', 'g'), '')::numeric, 0)
$$;

CREATE OR REPLACE FUNCTION public.closed_invoice_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    old_p JSONB := (CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END) -> 'pricing';
    new_p JSONB := (CASE WHEN jsonb_typeof(NEW.selected_services) = 'array' THEN NEW.selected_services -> 0 ELSE NEW.selected_services END) -> 'pricing';
BEGIN
    IF NEW.order_type IS DISTINCT FROM 'sale'
       AND COALESCE(old_p ->> 'accounted', '') = 'true' AND COALESCE(new_p ->> 'accounted', '') = 'true'
       AND COALESCE(current_setting('app.closed_edit', true), '') <> 'on'
       AND (COALESCE(NEW.total_price, 0) <> COALESCE(OLD.total_price, 0)
            OR public.pricing_num(new_p ->> 'discount') <> public.pricing_num(old_p ->> 'discount')) THEN
        RAISE EXCEPTION 'الفاتورة محاسَبة ومغلقة: لا يتغيّر مجموعها ولا خصمها. افتحها أولاً بزر «فتح فاتورة مغلقة» أو «إرجاع للعمل» (يُسجَّل في الرقابة)، ثم عدّل.'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS closed_invoice_guard ON public.inspection_reports;
CREATE TRIGGER closed_invoice_guard BEFORE UPDATE OF total_price, selected_services ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.closed_invoice_guard();
