-- ============================================================================
--  Permission tree, phase 2: customers and contracts (العملاء، العقود) — 2026-12-06, Abbas
--
--  Actions (src/lib/permissions.ts), checked here by the database:
--    customers.delete         delete a customer (with their cars; their visits need orders.delete too)
--    customers.move_contract  move a car and its visits between the customers' record and a contract
--    contracts.payment_add    record a payment from the contract's party
--    contracts.payment_delete delete or change a recorded payment
--    contracts.received       turn the amount received on a closed contract invoice into credit
--    contracts.share          create, change or stop the contract's view link for the party
--  Owner/Admin hold all. Requests with no signed-in user (server jobs, developer repairs) pass.
--
--  Backfill: recording a payment stays with whoever has the contracts tab; the rest were
--  Owner/Admin only on screen, so nobody else gets them until they are ticked.
--  Idempotent and safe to re-run.
-- ============================================================================

UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(permissions || ARRAY['contracts.payment_add']) k ORDER BY k)
WHERE jsonb_typeof(allowed_pages) = 'array' AND allowed_pages ? 'contracts' AND role::TEXT <> 'Technician'
  AND NOT ('contracts.payment_add' = ANY (permissions));

-- One message for every refusal: what was tried, and where the owner gives it.
CREATE OR REPLACE FUNCTION public.require_permission(p_key TEXT, p_what TEXT, p_tab TEXT)
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF auth.uid() IS NOT NULL AND NOT public.has_permission(p_key) THEN
        RAISE EXCEPTION '% يحتاج صلاحية من المالك أو المدير (الإعدادات ← الصلاحيات ← %).', p_what, p_tab
            USING ERRCODE = 'insufficient_privilege';
    END IF;
END $$;
REVOKE ALL ON FUNCTION public.require_permission(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- Customers
CREATE OR REPLACE FUNCTION public.client_permission_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.require_permission('customers.delete', 'حذف العميل', 'سجل العملاء والمركبات');
    RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.client_permission_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS client_permission_guard ON public.clients;
CREATE TRIGGER client_permission_guard BEFORE DELETE ON public.clients
    FOR EACH ROW EXECUTE FUNCTION public.client_permission_guard();

-- A work order changing contract (only «نقل إلى عقد» / «إرجاع إلى العملاء» does this; the
-- reception keeps an order's contract when editing it).
CREATE OR REPLACE FUNCTION public.work_order_contract_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NEW.contract_id IS DISTINCT FROM OLD.contract_id THEN
        PERFORM public.require_permission('customers.move_contract', 'نقل السيارة بين سجل العملاء والعقود', 'سجل العملاء والمركبات');
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.work_order_contract_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS work_order_contract_guard ON public.inspection_reports;
CREATE TRIGGER work_order_contract_guard BEFORE UPDATE OF contract_id ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.work_order_contract_guard();

-- The amount received on a closed contract invoice (مراجعة الواصل → تحويل إلى آجل).
CREATE OR REPLACE FUNCTION public.contract_received_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    op JSONB := (CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END) -> 'pricing';
    np JSONB := (CASE WHEN jsonb_typeof(NEW.selected_services) = 'array' THEN NEW.selected_services -> 0 ELSE NEW.selected_services END) -> 'pricing';
BEGIN
    IF NEW.contract_id IS NOT NULL
       AND COALESCE(op ->> 'accounted', '') = 'true' AND COALESCE(np ->> 'accounted', '') = 'true'
       AND public.invoice_num(op ->> 'amountReceived') IS DISTINCT FROM public.invoice_num(np ->> 'amountReceived') THEN
        PERFORM public.require_permission('contracts.received', 'تغيير الواصل على فاتورة عقد مغلقة', 'العقود');
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.contract_received_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS contract_received_guard ON public.inspection_reports;
CREATE TRIGGER contract_received_guard BEFORE UPDATE OF selected_services ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.contract_received_guard();

-- Contract payments
CREATE OR REPLACE FUNCTION public.contract_payment_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public.require_permission('contracts.payment_add', 'تسجيل دفعة على العقد', 'العقود');
    ELSE
        PERFORM public.require_permission('contracts.payment_delete', CASE WHEN TG_OP = 'DELETE' THEN 'حذف دفعة العقد' ELSE 'تعديل دفعة العقد' END, 'العقود');
    END IF;
    RETURN COALESCE(NEW, OLD);
END $$;
REVOKE ALL ON FUNCTION public.contract_payment_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS contract_payment_guard ON public.contract_payments;
CREATE TRIGGER contract_payment_guard BEFORE INSERT OR UPDATE OR DELETE ON public.contract_payments
    FOR EACH ROW EXECUTE FUNCTION public.contract_payment_guard();

-- The contract's view link for the party
CREATE OR REPLACE FUNCTION public.contract_share_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NEW.share_token IS DISTINCT FROM OLD.share_token THEN
        PERFORM public.require_permission('contracts.share', 'رابط مشاهدة العقد للجهة', 'العقود');
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.contract_share_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS contract_share_guard ON public.contracts;
CREATE TRIGGER contract_share_guard BEFORE UPDATE OF share_token ON public.contracts
    FOR EACH ROW EXECUTE FUNCTION public.contract_share_guard();
