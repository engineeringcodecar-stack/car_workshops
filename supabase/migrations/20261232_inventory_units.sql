-- Abbas (2026-12-06): packaging names added by the staff to the suggestions of the add/edit
-- material window (on top of the built-in ones in src/lib/inventory.ts). Any name was already
-- accepted on an item; this list only makes the new ones show up for everybody.
CREATE TABLE IF NOT EXISTS public.inventory_units (
    name TEXT PRIMARY KEY CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 30),
    created_by UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.inventory_units ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_units_read ON public.inventory_units;
CREATE POLICY inventory_units_read ON public.inventory_units FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS inventory_units_add ON public.inventory_units;
CREATE POLICY inventory_units_add ON public.inventory_units FOR INSERT TO authenticated
    WITH CHECK (public.has_permission('inventory.add') OR public.has_permission('inventory.edit'));
DROP POLICY IF EXISTS inventory_units_remove ON public.inventory_units;
CREATE POLICY inventory_units_remove ON public.inventory_units FOR DELETE TO authenticated
    USING (public.has_permission('inventory.add') OR public.has_permission('inventory.edit'));
REVOKE ALL ON public.inventory_units FROM anon;
GRANT SELECT, INSERT, DELETE ON public.inventory_units TO authenticated;
