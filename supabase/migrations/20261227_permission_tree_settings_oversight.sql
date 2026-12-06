-- ============================================================================
--  Permission tree, phase 2: الإعدادات (accounts) and الرقابة الإدارية — 2026-12-06, Abbas
--
--  Accounts (checked by the server actions in src/app/actions/admin.ts, which hold the service key):
--    settings.users_add / settings.users_edit / settings.users_delete
--  Still for the own branch only and never on Owner/Admin/branch-manager accounts, as before.
--  Backfill: branch managers and the accounts that managed accounts before (permission_employees)
--  keep all three.
--
--  الرقابة الإدارية becomes a tab (allowed_pages 'oversight'): an account given it reads the log
--  of its own branch, like a branch manager. Branch managers keep it whatever the tab list says.
--  Idempotent and safe to re-run.
-- ============================================================================

UPDATE public.employees SET permissions = ARRAY(SELECT DISTINCT k FROM unnest(permissions || ARRAY['settings.users_add', 'settings.users_edit', 'settings.users_delete']) k ORDER BY k)
WHERE role::TEXT NOT IN ('Owner', 'Admin', 'Technician')
  AND (role::TEXT = 'BranchManager' OR COALESCE(permission_employees, FALSE))
  AND NOT (permissions && ARRAY['settings.users_add', 'settings.users_edit', 'settings.users_delete']);

CREATE OR REPLACE FUNCTION public.audit_log_scope(OUT allowed BOOLEAN, OUT all_branches BOOLEAN, OUT branch UUID, OUT prices BOOLEAN)
RETURNS RECORD LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE(bool_or(e.role::text IN ('Owner','Admin')
                            OR (e.branch_id IS NOT NULL AND (e.role::text = 'BranchManager'
                                OR (jsonb_typeof(e.allowed_pages) = 'array' AND e.allowed_pages ? 'oversight')))), FALSE),
           COALESCE(bool_or(e.role::text IN ('Owner','Admin')), FALSE),
           (array_agg(e.branch_id))[1],
           COALESCE(bool_or(e.role::text IN ('Owner','Admin') OR COALESCE(e.permission_inventory_prices, FALSE)), FALSE)
    FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL
$$;
