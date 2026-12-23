-- 20261278 — Security (found 2026-12-23 in the pre-merge review): public.exec_sql(sql text) runs ANY SQL as the
-- database owner (SECURITY DEFINER), and anon and authenticated can execute it again: anyone holding the site's public
-- key could read, change or drop every table. It was locked in 20260620_security_lockdown and _mig/setup.sql (service
-- role only), but a later re-creation (supabase/booklet-serial-migration.sql) gave the grants back. The app never calls it.
-- Also save_inventory_sale (writes sales and moves stock) is executable by anon; only signed-in staff use it.
-- Execute is taken from PUBLIC, anon and authenticated on exec_sql (service_role keeps it), and from PUBLIC and anon on
-- save_inventory_sale (authenticated keeps it). Nothing else changes.
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig FROM pg_proc WHERE proname = 'exec_sql' AND pronamespace = 'public'::regnamespace LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
    END LOOP;
    FOR r IN SELECT oid::regprocedure AS sig FROM pg_proc WHERE proname = 'save_inventory_sale' AND pronamespace = 'public'::regnamespace LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
    END LOOP;
END $$;
