-- ============================================================================
--  Permission tree, phase 2: work orders (الاستقبال وأوامر العمل) — 2026-12-06, Abbas
--
--  Actions (src/lib/permissions.ts), checked here by the database, whatever screen sends them:
--    orders.delete       delete a work order or invoice (reception, customers' record)
--    orders.cancel       cancel an order (ملغى) or bring a cancelled one back; no screen does this,
--                        so it is not in the tree and stays with Owner/Admin
--    orders.reopen       send a finished order back to work (إرجاع للعمل); when its invoice was
--                        closed this also opens it again
--    orders.move_branch  move an order to another branch (was Owner/Admin only)
--  Owner/Admin hold all. Requests with no signed-in user (server jobs, developer repairs) pass.
--
--  Backfill: every account that could do these before keeps them (receptionists delete and
--  reopen daily); moving branches stays with Owner/Admin until it is ticked.
--  Idempotent and safe to re-run.
-- ============================================================================

UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(permissions || ARRAY['orders.delete', 'orders.reopen']) k ORDER BY k)
WHERE role::TEXT IN ('Receptionist', 'Supervisor', 'BranchManager')
  AND NOT (permissions && ARRAY['orders.delete', 'orders.reopen']);
UPDATE public.employees SET permissions = array_remove(permissions, 'orders.cancel') WHERE 'orders.cancel' = ANY (permissions);

CREATE OR REPLACE FUNCTION public.work_order_permission_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    op JSONB; np JSONB;
    need TEXT; what TEXT;
BEGIN
    IF auth.uid() IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;
    IF TG_OP = 'DELETE' THEN
        need := 'orders.delete'; what := 'حذف أمر العمل';
    ELSE
        op := (CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END) -> 'pricing';
        np := (CASE WHEN jsonb_typeof(NEW.selected_services) = 'array' THEN NEW.selected_services -> 0 ELSE NEW.selected_services END) -> 'pricing';
        IF NEW.status IS DISTINCT FROM OLD.status AND (NEW.status = 'ملغى' OR OLD.status = 'ملغى') THEN
            need := 'orders.cancel'; what := CASE WHEN NEW.status = 'ملغى' THEN 'إلغاء أمر العمل' ELSE 'إرجاع أمر ملغى' END;
        ELSIF (NEW.status IS DISTINCT FROM OLD.status AND OLD.status = 'تم الانتهاء')
           OR (COALESCE(op ->> 'accounted', '') = 'true' AND COALESCE(np ->> 'accounted', '') <> 'true') THEN
            need := 'orders.reopen'; what := 'إرجاع الأمر للعمل وفتح الفاتورة المغلقة';
        END IF;
    END IF;
    IF need IS NOT NULL AND NOT public.has_permission(need) THEN
        RAISE EXCEPTION '% يحتاج صلاحية من المالك أو المدير (الإعدادات ← الصلاحيات ← الاستقبال وأوامر العمل).', what
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN COALESCE(NEW, OLD);
END $$;
REVOKE ALL ON FUNCTION public.work_order_permission_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS work_order_permission_guard ON public.inspection_reports;
CREATE TRIGGER work_order_permission_guard BEFORE UPDATE OF status, selected_services OR DELETE ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.work_order_permission_guard();

-- Moving an order to another branch: by permission (Owner/Admin hold it) instead of by job.
CREATE OR REPLACE FUNCTION public.work_order_branch_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    new_root JSONB;
    foreign_item TEXT;
BEGIN
    IF NEW.branch_id IS NOT DISTINCT FROM OLD.branch_id OR auth.uid() IS NULL THEN
        RETURN NEW;
    END IF;
    IF NOT public.has_permission('orders.move_branch') THEN
        RAISE EXCEPTION 'نقل الأمر إلى فرع آخر يحتاج صلاحية من المالك أو المدير (الإعدادات ← الصلاحيات ← الاستقبال وأوامر العمل).' USING ERRCODE = 'insufficient_privilege';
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
