-- ============================================================================
--  Permission tree, phase 2: الموارد البشرية (الموظفون) — 2026-12-06, Abbas
--
--  The HR records were Owner/Admin only. Now the owner may open them to an account, for its own
--  branch only:
--    tab «الموظفون» (allowed_pages 'hr')  read the records and attendance of the own branch
--    hr.edit        add, edit and import records (own branch)
--    hr.attendance  record, change and delete attendance (own branch)
--    hr.delete      delete a record (own branch)
--  Owner/Admin keep everything on every branch. Nobody else holds any of it yet: the tab was
--  ticked for no other account. Idempotent and safe to re-run.
-- ============================================================================

-- The account has this tab ticked (Owner/Admin: every tab).
CREATE OR REPLACE FUNCTION public.has_page(p_page TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE(bool_or(e.role::TEXT IN ('Owner', 'Admin')
                            OR (jsonb_typeof(e.allowed_pages) = 'array' AND e.allowed_pages ? p_page)), FALSE)
    FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.has_page(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_page(TEXT) TO authenticated;

-- The account's own branch (NULL when it has none: then nothing matches).
CREATE OR REPLACE FUNCTION public.my_branch()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT e.branch_id FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.my_branch() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_branch() TO authenticated;

-- Records
DROP POLICY IF EXISTS hr_read ON public.hr_employees;
CREATE POLICY hr_read ON public.hr_employees FOR SELECT TO authenticated
    USING (public.staff_manages_branch(branch_id, FALSE) OR (public.has_page('hr') AND branch_id = public.my_branch()));
DROP POLICY IF EXISTS hr_branch_add ON public.hr_employees;
CREATE POLICY hr_branch_add ON public.hr_employees FOR INSERT TO authenticated
    WITH CHECK (public.has_page('hr') AND public.has_permission('hr.edit') AND branch_id = public.my_branch());
DROP POLICY IF EXISTS hr_branch_edit ON public.hr_employees;
CREATE POLICY hr_branch_edit ON public.hr_employees FOR UPDATE TO authenticated
    USING (public.has_page('hr') AND public.has_permission('hr.edit') AND branch_id = public.my_branch())
    WITH CHECK (public.has_page('hr') AND public.has_permission('hr.edit') AND branch_id = public.my_branch());
DROP POLICY IF EXISTS hr_branch_delete ON public.hr_employees;
CREATE POLICY hr_branch_delete ON public.hr_employees FOR DELETE TO authenticated
    USING (public.has_page('hr') AND public.has_permission('hr.delete') AND branch_id = public.my_branch());

-- Attendance, through its employee's branch
DROP POLICY IF EXISTS hr_read ON public.hr_attendance;
CREATE POLICY hr_read ON public.hr_attendance FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.hr_employees h WHERE h.id = hr_attendance.employee_id
                   AND (public.staff_manages_branch(h.branch_id, FALSE) OR (public.has_page('hr') AND h.branch_id = public.my_branch()))));
DROP POLICY IF EXISTS hr_branch_attendance ON public.hr_attendance;
CREATE POLICY hr_branch_attendance ON public.hr_attendance FOR ALL TO authenticated
    USING (public.has_page('hr') AND public.has_permission('hr.attendance')
           AND EXISTS (SELECT 1 FROM public.hr_employees h WHERE h.id = hr_attendance.employee_id AND h.branch_id = public.my_branch()))
    WITH CHECK (public.has_page('hr') AND public.has_permission('hr.attendance')
           AND EXISTS (SELECT 1 FROM public.hr_employees h WHERE h.id = hr_attendance.employee_id AND h.branch_id = public.my_branch()));

-- The employee numbers and linked login accounts already used on every branch, so a branch
-- account adding records picks a free number and does not link an account twice. Nothing else
-- of the other branches' records is returned.
CREATE OR REPLACE FUNCTION public.hr_used_keys()
RETURNS TABLE (id UUID, employee_code TEXT, account_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT h.id, h.employee_code, h.account_id FROM public.hr_employees h WHERE public.has_page('hr')
$$;
REVOKE ALL ON FUNCTION public.hr_used_keys() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_used_keys() TO authenticated;
