-- 20261283_pre_merge_hardening
-- The pre-merge test (2026-12-23) found inventory_require_access (20261281) callable straight from the app.
-- It only reads the caller's own row, but it is a guard used inside the screen functions (which run as their
-- owner), so nobody needs to call it directly.
-- (Not done: a fixed search_path on inventory_name_codes / _words / inventory_codes_match. It stops Postgres from
--  inlining them and made «طلبيات الأفرع» 3 s → 4 s; they are pure text functions with no table access.)
REVOKE ALL ON FUNCTION public.inventory_require_access(text) FROM PUBLIC, anon, authenticated;
