-- ============================================================================
--  Wages and attendance are private (2026-12-08)
--
--  hr_employees (wages, phones) and hr_attendance were open to every signed-in staff member
--  through the API; only the screens hid them. Now: the owner and admins see and edit all of
--  them, a branch manager only the records of their own branch, and nobody else.
--  The HR screens stay Owner/Admin. Server actions use the service key and are not affected.
--
--  Idempotent and safe to re-run.
-- ============================================================================

DROP POLICY IF EXISTS authenticated_all_access ON public.hr_employees;
DROP POLICY IF EXISTS hr_managers_only ON public.hr_employees;
CREATE POLICY hr_managers_only ON public.hr_employees FOR ALL TO authenticated
    USING (public.staff_manages_branch(branch_id, false))
    WITH CHECK (public.staff_manages_branch(branch_id, false));

DROP POLICY IF EXISTS authenticated_all_access ON public.hr_attendance;
DROP POLICY IF EXISTS hr_managers_only ON public.hr_attendance;
CREATE POLICY hr_managers_only ON public.hr_attendance FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.hr_employees h
                   WHERE h.id = hr_attendance.employee_id AND public.staff_manages_branch(h.branch_id, false)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.hr_employees h
                        WHERE h.id = hr_attendance.employee_id AND public.staff_manages_branch(h.branch_id, false)));
