-- ============================================================================
--  Wages and attendance are private (2026-12-08)
--
--  hr_employees (wages, phones) and hr_attendance were open to every signed-in staff member
--  through the API; only the screens hid them. Now: the owner and admins see and edit all of
--  them; a branch manager can READ the records of their own branch (never change them, so no one
--  raises their own wage); nobody else sees anything.
--  The HR screens stay Owner/Admin. Server actions use the service key and are not affected.
--
--  Idempotent and safe to re-run.
-- ============================================================================

DROP POLICY IF EXISTS authenticated_all_access ON public.hr_employees;
DROP POLICY IF EXISTS hr_managers_only ON public.hr_employees;
DROP POLICY IF EXISTS hr_read ON public.hr_employees;
DROP POLICY IF EXISTS hr_write ON public.hr_employees;
-- Read: owner/admin everything, a branch manager their own branch.
CREATE POLICY hr_read ON public.hr_employees FOR SELECT TO authenticated
    USING (public.staff_manages_branch(branch_id, false));
-- Write: owner/admin only (staff_manages_branch with no branch is true only for them).
CREATE POLICY hr_write ON public.hr_employees FOR ALL TO authenticated
    USING (public.staff_manages_branch(NULL, false))
    WITH CHECK (public.staff_manages_branch(NULL, false));

DROP POLICY IF EXISTS authenticated_all_access ON public.hr_attendance;
DROP POLICY IF EXISTS hr_managers_only ON public.hr_attendance;
DROP POLICY IF EXISTS hr_read ON public.hr_attendance;
DROP POLICY IF EXISTS hr_write ON public.hr_attendance;
CREATE POLICY hr_read ON public.hr_attendance FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.hr_employees h
                   WHERE h.id = hr_attendance.employee_id AND public.staff_manages_branch(h.branch_id, false)));
CREATE POLICY hr_write ON public.hr_attendance FOR ALL TO authenticated
    USING (public.staff_manages_branch(NULL, false))
    WITH CHECK (public.staff_manages_branch(NULL, false));
