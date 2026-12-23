-- 20261288: the employee page shows the published sales goals (service_count targets) with the same
-- «achieved» numbers as «أهدافي» (goal_month_of: branch goals count the whole branch, personal goals
-- count the employee's own sales). Before this, the page counted every car received (232/155).
-- Only counts: no bonus, discount or money, so a branch manager or supervisor sees nothing financial.
CREATE OR REPLACE FUNCTION public.employee_goals_of(p_employee uuid, p_month date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    emp RECORD; caller uuid; g jsonb;
BEGIN
    SELECT e.id, e.branch_id INTO emp FROM public.employees e WHERE e.id = p_employee;
    SELECT e.id INTO caller FROM public.employees e WHERE e.auth_id = auth.uid() LIMIT 1;
    IF emp.id IS NULL OR caller IS NULL OR NOT (caller = emp.id OR public.staff_manages_branch(emp.branch_id, TRUE)) THEN
        RAISE EXCEPTION 'غير مصرح.';
    END IF;
    g := public.goal_month_of(p_employee, p_month, TRUE);
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', x->'id', 'service_key', x->'service_key', 'title', x->'title',
                                            'scope', x->'scope', 'target', x->'target', 'achieved', x->'achieved'))
        FROM jsonb_array_elements(g->'goals') x), '[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION public.employee_goals_of(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.employee_goals_of(uuid, date) TO authenticated;
