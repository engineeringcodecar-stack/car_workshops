-- 20261289: «استيراد وتحديث» for staff. Updating quantities («الكميات بس») needs only
-- «استيراد وتحديث المخزن من المربع» (inventory.import) for the employee's own branch (can_import_branch);
-- «الأسعار بس» and «الكل» (prices and new items) still need both prices as well, so an employee without
-- financial permissions can update stock counts without ever writing prices.
-- Only the permission check of apply_murabba_import changes; the rest of the function stays as it is.
DO $mig$
DECLARE
    def text := pg_get_functiondef('public.apply_murabba_import(uuid,text,text,jsonb,jsonb)'::regprocedure);
    old_check text := $o$    IF NOT (public.has_permission('inventory.import') AND public.has_permission('inventory.price_sell') AND public.has_permission('inventory.price_purchase')) THEN
        RAISE EXCEPTION 'استيراد المخزن يحتاج صلاحية «يستورد ملف المخزن» مع سعر البيع وسعر الشراء.';
    END IF;$o$;
    new_check text := $n$    IF NOT public.has_permission('inventory.import') THEN
        RAISE EXCEPTION 'تحديث المخزن يحتاج صلاحية «استيراد وتحديث المخزن من المربع».';
    END IF;
    IF p_mode <> 'quantities' AND NOT (public.has_permission('inventory.price_sell') AND public.has_permission('inventory.price_purchase')) THEN
        RAISE EXCEPTION '«الأسعار بس» و«الكل» تحتاج صلاحية سعر البيع وسعر الشراء. تكدر تطبق «الكميات بس».';
    END IF;$n$;
BEGIN
    IF position(old_check IN def) = 0 THEN
        RAISE EXCEPTION 'apply_murabba_import changed since 20261289 was written: permission check not found.';
    END IF;
    EXECUTE replace(def, old_check, new_check);
END $mig$;
