-- «الرقابة»: the seventh sub-tab of «الملخص المخزني» (Owner and Admin).
-- Read only, nothing is saved. Four lists of the period (the period button: 30/90/180/365 days) and the branch:
--   deleted: the items deleted (audit_log, table inventory, action delete): the item as it was, who, when.
--   prices:  edits of an item's prices (sell, purchase, last purchase, special, wholesale, the package prices).
--   items:   edits of the item itself (name, branch, category, units and their factors, minimum, supplier,
--            store, location, notes). Quantity changes are not here: they are the item's moves.
--   loss:    sold lines under cost (sales_ledger: profit in dinars below zero; services and inter-branch sales
--            left out).
-- Every edit row is the audit_log row the existing triggers write (audit_update / audit_delete on inventory):
-- who (actor_name, actor_role), when (at), and each changed field old → new.
-- Purchase prices are shown only with «سعر الشراء» (inventory.price_purchase), sell prices with «سعر البيع».

CREATE OR REPLACE FUNCTION public.inventory_oversight(p_branch UUID DEFAULT NULL, p_days INTEGER DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_days INTEGER := LEAST(GREATEST(COALESCE(p_days, 30), 1), 3650);
    v_from TIMESTAMPTZ := public.sales_day_start(public.inventory_period_from(v_days));
    v_sell BOOLEAN; v_money BOOLEAN;
    k_price CONSTANT TEXT[] := ARRAY['sell_price', 'special_price', 'price_wholesale', 'price_unit1', 'price_unit2', 'price_unit3',
                                     'purchase_price', 'last_purchase_price'];
    k_buy CONSTANT TEXT[] := ARRAY['purchase_price', 'last_purchase_price'];
    k_item CONSTANT TEXT[] := ARRAY['name', 'branch_id', 'category', 'min_quantity', 'base_unit', 'unit1', 'unit2', 'unit3',
                                    'unit1_to_unit2', 'unit2_to_unit3', 'supplier', 'store', 'location', 'notes'];
    k_hide TEXT[];
    LIM CONSTANT INTEGER := 1000;
BEGIN
    PERFORM public.inventory_require_manager();
    v_sell := public.has_permission('inventory.price_sell');
    v_money := public.has_permission('inventory.price_purchase');
    k_hide := CASE WHEN v_money THEN '{}'::text[] ELSE k_buy END
           || CASE WHEN v_sell THEN '{}'::text[] ELSE ARRAY['sell_price', 'special_price', 'price_wholesale', 'price_unit1', 'price_unit2', 'price_unit3'] END;

    RETURN (
    WITH a AS (
        SELECT l.id, l.at, l.actor_name, l.actor_role, l.branch_id, l.row_id, l.action, l.summary, l.changes, l.via
        FROM public.audit_log l
        WHERE l.table_name = 'inventory' AND l.at >= v_from AND l.action IN ('edit', 'delete')
          AND (p_branch IS NULL OR l.branch_id = p_branch)),
    e AS (
        SELECT a.*, x.key, x.value
        FROM a CROSS JOIN LATERAL jsonb_each(a.changes) x
        WHERE a.action = 'edit' AND NOT (x.key = ANY (k_hide))),
    pr AS (
        SELECT e.id, min(e.at) AS at, min(e.actor_name) AS actor_name, min(e.actor_role) AS actor_role, min(e.branch_id::text)::uuid AS branch_id,
               min(e.row_id) AS row_id, min(e.summary) AS summary, jsonb_object_agg(e.key, e.value) AS changes
        FROM e WHERE e.key = ANY (k_price) GROUP BY e.id),
    it AS (
        SELECT e.id, min(e.at) AS at, min(e.actor_name) AS actor_name, min(e.actor_role) AS actor_role, min(e.branch_id::text)::uuid AS branch_id,
               min(e.row_id) AS row_id, min(e.summary) AS summary, jsonb_object_agg(e.key, e.value) AS changes
        FROM e WHERE e.key = ANY (k_item) GROUP BY e.id),
    d AS (
        SELECT a.id, a.at, a.actor_name, a.actor_role, a.branch_id, a.row_id, a.summary, a.via,
               (SELECT COALESCE(jsonb_object_agg(x.key, x.value), '{}') FROM jsonb_each(a.changes) x
                 WHERE x.key = ANY (ARRAY['name', 'item_code', 'murabba_id', 'category', 'quantity', 'base_unit', 'unit1', 'unit2', 'unit3',
                                          'unit1_to_unit2', 'unit2_to_unit3', 'sell_price', 'purchase_price', 'purchase_currency', 'supplier'])
                   AND NOT (x.key = ANY (k_hide))) AS item
        FROM a WHERE a.action = 'delete'),
    s AS (
        SELECT g.sold_at, g.branch_id, g.source, g.invoice_no, g.customer, g.inventory_id, g.item_name,
               g.sale_qty, g.sale_unit, g.qty, g.unit, g.total, g.cost_iqd, g.profit_iqd
        FROM public.sales_ledger g
        WHERE v_money AND g.sold_at >= v_from AND (p_branch IS NULL OR g.branch_id = p_branch)
          AND NOT g.is_service AND NOT g.is_inter_branch AND g.profit_iqd < 0)
    SELECT jsonb_build_object(
        'days', v_days, 'period_from', public.inventory_period_from(v_days), 'sell', v_sell, 'money', v_money,
        'counts', jsonb_build_object('deleted', (SELECT count(*) FROM d), 'prices', (SELECT count(*) FROM pr),
                                     'items', (SELECT count(*) FROM it), 'loss', (SELECT count(*) FROM s)),
        'loss_total', jsonb_build_object('sales', (SELECT COALESCE(sum(total), 0) FROM s), 'cost', (SELECT COALESCE(sum(cost_iqd), 0) FROM s),
                                         'loss', (SELECT COALESCE(sum(profit_iqd), 0) FROM s)),
        'deleted', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.at DESC), '[]') FROM (SELECT * FROM d ORDER BY at DESC LIMIT LIM) x),
        'prices', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.at DESC), '[]') FROM (SELECT * FROM pr ORDER BY at DESC LIMIT LIM) x),
        'items', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.at DESC), '[]') FROM (SELECT * FROM it ORDER BY at DESC LIMIT LIM) x),
        'loss', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.sold_at DESC), '[]') FROM (SELECT * FROM s ORDER BY sold_at DESC LIMIT LIM) x)));
END $$;
REVOKE ALL ON FUNCTION public.inventory_oversight(UUID, INTEGER) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.inventory_oversight(UUID, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
