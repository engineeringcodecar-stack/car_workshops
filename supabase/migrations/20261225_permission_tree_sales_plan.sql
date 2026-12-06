-- ============================================================================
--  Permission tree, phase 2: خطة المبيعات — 2026-12-06, Abbas
--
--    sales_plan.edit  set the month's target and its items for the account's own branch
--                     (Owner/Admin: every branch, as before)
--  The screen let a branch manager edit while the database allowed Owner/Admin only; both now
--  follow the permission. Nobody holds it yet (no branch managers exist). Idempotent.
-- ============================================================================

DROP POLICY IF EXISTS sales_plans_manage ON public.sales_plans;
CREATE POLICY sales_plans_manage ON public.sales_plans FOR ALL TO authenticated
    USING (public.staff_manages_branch(branch_id, FALSE)
           OR (public.has_permission('sales_plan.edit') AND branch_id = (SELECT s.branch_id FROM public.staff_role_and_branch() s)))
    WITH CHECK (public.staff_manages_branch(branch_id, FALSE)
           OR (public.has_permission('sales_plan.edit') AND branch_id = (SELECT s.branch_id FROM public.staff_role_and_branch() s)));

DROP POLICY IF EXISTS sales_plan_items_manage ON public.sales_plan_items;
CREATE POLICY sales_plan_items_manage ON public.sales_plan_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.sales_plans p WHERE p.id = sales_plan_items.plan_id
           AND (public.staff_manages_branch(p.branch_id, FALSE)
                OR (public.has_permission('sales_plan.edit') AND p.branch_id = (SELECT s.branch_id FROM public.staff_role_and_branch() s)))))
    WITH CHECK (EXISTS (SELECT 1 FROM public.sales_plans p WHERE p.id = sales_plan_items.plan_id
           AND (public.staff_manages_branch(p.branch_id, FALSE)
                OR (public.has_permission('sales_plan.edit') AND p.branch_id = (SELECT s.branch_id FROM public.staff_role_and_branch() s)))));
