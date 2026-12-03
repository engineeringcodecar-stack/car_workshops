-- ============================================================================
--  Moving a work order to another branch (2026-12-14)
--
--  Reception can now move an order it is editing to another branch. The database decides:
--    * only the owner/admin (someone who manages both branches) moves an order;
--    * a sale never moves: its lines were sold from its branch's stock;
--    * every stock material on the order must come from the NEW branch's stock (the old branch's
--      materials are taken off first, then picked again from the new branch);
--    * a closed (accounted) invoice is refused by closed_invoice_guard (20261213).
--  SQL run without a signed-in user (owner maintenance) is not limited. Idempotent and safe to re-run.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.work_order_branch_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    new_root JSONB;
    foreign_item TEXT;
BEGIN
    IF NEW.branch_id IS NOT DISTINCT FROM OLD.branch_id OR auth.uid() IS NULL THEN
        RETURN NEW;
    END IF;
    IF NOT (public.staff_manages_branch(OLD.branch_id, FALSE) AND public.staff_manages_branch(NEW.branch_id, FALSE)) THEN
        RAISE EXCEPTION 'نقل الأمر إلى فرع آخر للمالك أو المدير فقط.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF COALESCE(OLD.order_type::text, '') = 'sale' OR COALESCE(NEW.order_type::text, '') = 'sale' THEN
        RAISE EXCEPTION 'فاتورة البيع لا تنتقل إلى فرع آخر: موادها بيعت من مخزن فرعها.' USING ERRCODE = 'check_violation';
    END IF;
    new_root := CASE WHEN jsonb_typeof(NEW.selected_services::jsonb) = 'array' THEN NEW.selected_services::jsonb -> 0 ELSE NEW.selected_services::jsonb END;
    SELECT COALESCE(NULLIF(l ->> 'label', ''), i.name) INTO foreign_item
      FROM jsonb_array_elements(public.work_order_stock_lines(new_root)) l
      JOIN public.inventory i ON i.id = (l ->> 'inventory_id')::uuid
     WHERE i.branch_id IS DISTINCT FROM NEW.branch_id
     LIMIT 1;
    IF foreign_item IS NOT NULL THEN
        RAISE EXCEPTION 'المادة «%» من مخزن الفرع القديم: احذفها من الأمر أولاً، ثم انقله واخترها من مخزن الفرع الجديد.', foreign_item
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.work_order_branch_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS work_order_branch_guard ON public.inspection_reports;
CREATE TRIGGER work_order_branch_guard
BEFORE UPDATE OF branch_id ON public.inspection_reports
FOR EACH ROW EXECUTE FUNCTION public.work_order_branch_guard();
