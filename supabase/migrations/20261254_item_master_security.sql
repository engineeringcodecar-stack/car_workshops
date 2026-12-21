-- 0-أ (2026-12-20). The unified item list (item_master*, 20261220001420) was readable by every staff member
-- (is_staff()), purchase_price_iqd included. It is read by the owner and the manager (Owner, Admin) only.
-- No page of the system reads these tables today, so no list without the price is added (a view comes with
-- the page that needs it).
--
-- 1) The four read policies: Owner / Admin instead of is_staff().
-- 2) Table rights: anon had every right and authenticated could write; RLS already refused all of it (no
--    policy but reading), the rights now say the same: authenticated reads, nobody else.
-- 3) The one-off loader _tmp_load_item_master (20261220001729) is dropped: the list is loaded, nobody may run it.

DROP POLICY IF EXISTS item_master_read ON public.item_master;
DROP POLICY IF EXISTS item_master_units_read ON public.item_master_units;
DROP POLICY IF EXISTS item_master_links_read ON public.item_master_links;
DROP POLICY IF EXISTS item_master_merge_candidates_read ON public.item_master_merge_candidates;

CREATE POLICY item_master_read ON public.item_master FOR SELECT TO authenticated
    USING ((SELECT role FROM public.staff_role_and_branch()) IN ('Owner', 'Admin'));
CREATE POLICY item_master_units_read ON public.item_master_units FOR SELECT TO authenticated
    USING ((SELECT role FROM public.staff_role_and_branch()) IN ('Owner', 'Admin'));
CREATE POLICY item_master_links_read ON public.item_master_links FOR SELECT TO authenticated
    USING ((SELECT role FROM public.staff_role_and_branch()) IN ('Owner', 'Admin'));
CREATE POLICY item_master_merge_candidates_read ON public.item_master_merge_candidates FOR SELECT TO authenticated
    USING ((SELECT role FROM public.staff_role_and_branch()) IN ('Owner', 'Admin'));

REVOKE ALL ON public.item_master, public.item_master_units, public.item_master_links, public.item_master_merge_candidates FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
    ON public.item_master, public.item_master_units, public.item_master_links, public.item_master_merge_candidates FROM authenticated;

DROP FUNCTION IF EXISTS public._tmp_load_item_master(text);

NOTIFY pgrst, 'reload schema';
