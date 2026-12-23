-- 20261281_staff_inventory_tabs_and_branches
-- Owner, 2026-12-23: «ضيفلنا تبويب الملخص المخزني وطلب البضاعة للصلاحيات نكدر ننطيها للموظف» and
-- «نخلي الموظف يفتح اكثر من فرع … فرعين او 3 مو شرط كل الفروع».
--
-- 1. Two new action keys (الإعدادات → الصلاحيات → المخزن):
--      inventory.summary  «الملخص المخزني»  (summary, group breakdown, oversight, top sellers)
--      inventory.orders   «طلب البضاعة»     (company and branch orders, review, links, move company, exclude)
--    The functions behind each screen checked inventory_require_manager() (Owner/Admin). They now check
--    inventory_require_access(key): Owner/Admin, or an account holding that key. Every other caller of
--    inventory_require_manager() (classification, brands, sales import…) is unchanged.
--    Both screens cover every branch, as they did for the owner.
-- 2. employees.branch_ids: the branches an account may switch between. Empty = its one branch, as before.
--    switch_my_branch(p_branch) moves the account's branch_id to one of them, so every page, rule and
--    report keeps working on «the account's branch» unchanged. Owner/Admin keep choosing any branch.

CREATE OR REPLACE FUNCTION public.inventory_require_access(p_key text)
RETURNS public.employees LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.goal_me();
    IF me.id IS NULL OR NOT (me.role::text IN ('Owner', 'Admin') OR p_key = ANY (COALESCE(me.permissions, '{}'))) THEN
        RAISE EXCEPTION 'هالشاشة تحتاج صلاحية «%» من الإعدادات.',
            CASE p_key WHEN 'inventory.summary' THEN 'الملخص المخزني' WHEN 'inventory.orders' THEN 'طلب البضاعة' ELSE p_key END
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN me;
END $$;
REVOKE ALL ON FUNCTION public.inventory_require_access(text) FROM PUBLIC, anon;

DO $$
DECLARE r record; def text; n int := 0;
BEGIN
    FOR r IN
        SELECT p.oid, v.key
        FROM pg_proc p
        JOIN (VALUES
            ('inventory_group_summary', 'inventory.summary'), ('inventory_group_breakdown', 'inventory.summary'),
            ('inventory_oversight', 'inventory.summary'), ('inventory_snapshot_guard', 'inventory.summary'),
            ('top_sellers', 'inventory.summary'),
            ('inventory_branch_needs', 'inventory.orders'), ('inventory_branch_item_search', 'inventory.orders'),
            ('inventory_purchase_order', 'inventory.orders'), ('inventory_order_review', 'inventory.orders'),
            ('inventory_order_sales_check', 'inventory.orders'), ('inventory_item_link_set', 'inventory.orders'),
            ('inventory_item_links_list', 'inventory.orders'), ('inventory_link_suggestions', 'inventory.orders'),
            ('inventory_set_supplier', 'inventory.orders'), ('inventory_set_order_excluded', 'inventory.orders'),
            ('supplier_note_set', 'inventory.orders'), ('branch_order_create', 'inventory.orders'),
            ('branch_order_set_qty', 'inventory.orders'), ('branch_order_set_status', 'inventory.orders'),
            ('branch_orders_list', 'inventory.orders')
        ) AS v(fn, key) ON v.fn = p.proname
        WHERE p.pronamespace = 'public'::regnamespace
    LOOP
        def := pg_get_functiondef(r.oid);
        IF position('inventory_require_manager()' IN def) = 0 THEN
            RAISE EXCEPTION 'no inventory_require_manager() in %', r.oid::regprocedure;
        END IF;
        EXECUTE replace(def, 'inventory_require_manager()', format('inventory_require_access(%L)', r.key));
        n := n + 1;
    END LOOP;
    IF n <> 20 THEN RAISE EXCEPTION 'expected 20 functions, changed %', n; END IF;
END $$;

ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS branch_ids uuid[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN public.employees.branch_ids IS 'The branches this account may switch between (switch_my_branch); empty = its branch_id only (20261281).';

CREATE OR REPLACE FUNCTION public.switch_my_branch(p_branch uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1;
    IF me.id IS NULL THEN RAISE EXCEPTION 'ما لگيت الحساب.' USING ERRCODE = 'insufficient_privilege'; END IF;
    IF p_branch IS NULL OR NOT (p_branch = me.branch_id OR p_branch = ANY (me.branch_ids)) THEN
        RAISE EXCEPTION 'هذا الفرع مو من فروعك.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE public.employees SET branch_id = p_branch WHERE id = me.id AND branch_id IS DISTINCT FROM p_branch;
    RETURN p_branch;
END $$;
REVOKE ALL ON FUNCTION public.switch_my_branch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.switch_my_branch(uuid) TO authenticated;
