-- «الملخص المخزني» by the Murabba classification (owner, 2026-12-21):
--   group (المجموعة)   = inventory.category  (85 names, every item has one)
--   company (الشركة)   = inventory.supplier  (36 names, 54 items have none)
-- The classification of 20261247 (main_category_id, brand_id, brands) leaves the screens and the summary's sums.
-- Its data stays in the database; inventory_summary and inventory_breakdown stay as they are (no longer called).
-- Sales take the group and the company of the item they are linked to (inventory_id, re-linked by name in
-- 20261264), never guess_category_id / guess_brand_id. A sale with no linked item: «بدون مجموعة».
-- Names are shown as they are written (trimmed); an empty name means none.
--
-- New:
--   inventory_group_lists(p_branch)   the groups and the companies with their item counts (any signed-in user
--                                     who can read the items: runs with the caller's rights).
--   inventory_group_summary(p_branch, p_days, p_supplier)  the cards (Owner/Admin).
--   inventory_group_breakdown(p_metric, p_branch, p_group, p_supplier, p_days)  a card's groups (p_group NULL) or
--                                     a group's items (p_group = its name, '' = without group) (Owner/Admin).
--   p_supplier: NULL = every company, '' = items without a company, else that company.
-- Sales sums keep sales_cutover_at() (sales_ledger). «آخر بيع» is inventory_last_sales() (20261264, no cut).

CREATE OR REPLACE FUNCTION public.inventory_group_lists(p_branch UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE sql STABLE SET search_path = public AS $$
    WITH i AS (
        SELECT NULLIF(btrim(category), '') AS grp, NULLIF(btrim(supplier), '') AS sup
        FROM public.inventory WHERE p_branch IS NULL OR branch_id = p_branch
    )
    SELECT jsonb_build_object(
        'groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', grp, 'items', c) ORDER BY c DESC, grp)
                            FROM (SELECT grp, count(*) c FROM i WHERE grp IS NOT NULL GROUP BY grp) x), '[]'),
        'suppliers', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', sup, 'items', c) ORDER BY c DESC, sup)
                               FROM (SELECT sup, count(*) c FROM i WHERE sup IS NOT NULL GROUP BY sup) x), '[]'),
        'no_group', (SELECT count(*) FROM i WHERE grp IS NULL),
        'no_supplier', (SELECT count(*) FROM i WHERE sup IS NULL))
$$;
REVOKE EXECUTE ON FUNCTION public.inventory_group_lists(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_group_lists(UUID) TO authenticated;

-- An item's company matches the filter (NULL: all; '': without company).
CREATE OR REPLACE FUNCTION public.inventory_supplier_is(p_value TEXT, p_filter TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT p_filter IS NULL OR COALESCE(NULLIF(btrim(p_value), ''), '') = btrim(p_filter)
$$;

CREATE OR REPLACE FUNCTION public.inventory_group_summary(p_branch UUID DEFAULT NULL, p_days INTEGER DEFAULT 30, p_supplier TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_days INTEGER := GREATEST(COALESCE(p_days, 30), 1);
    v_stock JSONB; v_top JSONB; v_profit JSONB; v_share JSONB; v_monthly JSONB; v_neg INTEGER;
BEGIN
    PERFORM public.inventory_require_manager();
    SELECT jsonb_build_object(
        'stock_value_iqd', COALESCE(sum(s.value_iqd), 0), 'stock_value_usd', COALESCE(sum(s.value_usd), 0),
        'stock_items', count(*),
        'stock_items_iqd', count(*) FILTER (WHERE s.currency = 'IQD'), 'stock_items_usd', count(*) FILTER (WHERE s.currency = 'USD'),
        'unpriced_items', count(*) FILTER (WHERE NOT s.priced),
        'stagnant_value_iqd', COALESCE(sum(s.value_iqd) FILTER (WHERE s.stagnant), 0),
        'stagnant_value_usd', COALESCE(sum(s.value_usd) FILTER (WHERE s.stagnant), 0),
        'stagnant_items', count(*) FILTER (WHERE s.stagnant),
        'stagnant_pct_value_iqd', round(100 * sum(s.value_iqd) FILTER (WHERE s.stagnant) / NULLIF(sum(s.value_iqd), 0), 1),
        'stagnant_pct_value_usd', round(100 * sum(s.value_usd) FILTER (WHERE s.stagnant) / NULLIF(sum(s.value_usd), 0), 1),
        'stagnant_pct_items', round(100.0 * count(*) FILTER (WHERE s.stagnant) / NULLIF(count(*), 0), 1))
    INTO v_stock
    FROM public.inventory_stock_state(now(), v_days) s
    JOIN public.inventory i ON i.id = s.inventory_id
    WHERE (p_branch IS NULL OR s.branch_id = p_branch) AND public.inventory_supplier_is(i.supplier, p_supplier);

    SELECT count(*) INTO v_neg FROM public.inventory i
    WHERE i.quantity < 0 AND i.item_kind IS DISTINCT FROM 'service'
      AND (p_branch IS NULL OR i.branch_id = p_branch) AND public.inventory_supplier_is(i.supplier, p_supplier);

    IF to_regclass('pg_temp.inventory_gsum_tmp') IS NOT NULL THEN DROP TABLE pg_temp.inventory_gsum_tmp; END IF;
    CREATE TEMP TABLE inventory_gsum_tmp ON COMMIT DROP AS
    SELECT g.inventory_id, g.item_name, g.sold_at, g.qty, g.total, g.cost_iqd, g.cost_usd, g.profit_iqd, g.is_service,
           NULLIF(btrim(i.category), '') AS grp
    FROM public.sales_ledger g
    LEFT JOIN public.inventory i ON i.id = g.inventory_id
    WHERE (p_branch IS NULL OR g.branch_id = p_branch) AND NOT g.is_inter_branch
      AND g.sold_at >= public.sales_day_start(v_from) AND g.sold_at < public.sales_day_start(v_to + 1)
      AND (p_supplier IS NULL OR (i.id IS NOT NULL AND public.inventory_supplier_is(i.supplier, p_supplier)));

    WITH items AS (
        SELECT g.inventory_id,
               (array_agg(g.item_name ORDER BY g.sold_at DESC))[1] AS item_name,
               (array_agg(g.grp ORDER BY g.sold_at DESC))[1] AS grp,
               bool_or(g.is_service) AS is_service,
               sum(g.qty) AS qty, sum(g.total) AS sales, sum(g.cost_iqd) AS cost_iqd, sum(g.cost_usd) AS cost_usd,
               sum(g.profit_iqd) AS profit_iqd, count(*) FILTER (WHERE g.profit_iqd IS NULL) AS unpriced_profit_lines,
               count(*) AS lines, max(g.sold_at) AS last_sold_at
        FROM inventory_gsum_tmp g
        GROUP BY COALESCE(g.inventory_id::text, 'name:' || btrim(public.inventory_norm(g.item_name))), g.inventory_id
    ), tot AS (SELECT NULLIF(sum(sales), 0) AS s FROM items),
    j AS (
        SELECT i.sales, i.profit_iqd, i.item_name, jsonb_build_object(
            'inventory_id', i.inventory_id, 'item_name', i.item_name, 'group', i.grp, 'is_service', i.is_service,
            'qty', i.qty, 'sales', i.sales, 'cost_iqd', i.cost_iqd, 'cost_usd', i.cost_usd, 'profit_iqd', i.profit_iqd,
            'unpriced_profit_lines', i.unpriced_profit_lines, 'lines', i.lines, 'last_sold_at', i.last_sold_at,
            'share_pct', round(100 * i.sales / (SELECT s FROM tot), 2)) AS o
        FROM items i
    )
    SELECT (SELECT COALESCE(jsonb_agg(o ORDER BY sales DESC, item_name), '[]') FROM (SELECT * FROM j ORDER BY sales DESC, item_name LIMIT 5) a),
           (SELECT COALESCE(jsonb_agg(o ORDER BY profit_iqd DESC, sales DESC, item_name), '[]')
              FROM (SELECT * FROM j WHERE profit_iqd IS NOT NULL ORDER BY profit_iqd DESC, sales DESC, item_name LIMIT 5) b)
    INTO v_top, v_profit;

    WITH g AS (SELECT COALESCE(grp, '') AS id, sum(total) AS sales FROM inventory_gsum_tmp GROUP BY 1),
    t AS (SELECT NULLIF(sum(sales), 0) AS s FROM g)
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'name', COALESCE(NULLIF(g.id, ''), 'بدون مجموعة'), 'sales', g.sales,
                                                 'pct', round(100 * g.sales / t.s, 1)) ORDER BY g.sales DESC), '[]')
    INTO v_share FROM g CROSS JOIN t;

    -- The monthly chart is kept per branch (inventory_monthly_snapshot), not per company.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'month', x.month, 'items_in_stock', x.items, 'stagnant_items', x.stagnant,
               'stagnant_pct', round(100.0 * x.stagnant / NULLIF(x.items, 0), 1),
               'stagnant_value_iqd', x.sv_iqd, 'stagnant_value_usd', x.sv_usd,
               'stock_value_iqd', x.v_iqd, 'stock_value_usd', x.v_usd, 'approx', x.approx) ORDER BY x.month), '[]')
    INTO v_monthly
    FROM (SELECT s.month, sum(s.items_in_stock) AS items, sum(s.stagnant_items) AS stagnant,
                 sum(s.stagnant_value_iqd) AS sv_iqd, sum(s.stagnant_value_usd) AS sv_usd,
                 sum(s.stock_value_iqd) AS v_iqd, sum(s.stock_value_usd) AS v_usd, bool_or(s.approx) AS approx
          FROM public.inventory_monthly_snapshot s
          WHERE (p_branch IS NULL OR s.branch_id = p_branch)
            AND s.month >= (date_trunc('month', v_to) - INTERVAL '12 months')::date
          GROUP BY s.month) x;

    RETURN v_stock || jsonb_build_object(
        'negative_items', v_neg, 'stagnant_days', v_days, 'supplier', p_supplier,
        'monthly_all_suppliers', p_supplier IS NOT NULL,
        'period_from', v_from, 'period_to', v_to,
        'sales_total', COALESCE((SELECT sum((e ->> 'sales')::numeric) FROM jsonb_array_elements(v_share) e), 0),
        'top_sellers', v_top, 'top_profit', v_profit, 'best_item', v_profit -> 0,
        'sales_share', v_share, 'stagnant_monthly', v_monthly);
END $$;
REVOKE EXECUTE ON FUNCTION public.inventory_group_summary(UUID, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_group_summary(UUID, INTEGER, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.inventory_group_breakdown(p_metric TEXT, p_branch UUID DEFAULT NULL, p_group TEXT DEFAULT NULL,
                                                           p_supplier TEXT DEFAULT NULL, p_days INTEGER DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_to DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
    v_from DATE := public.inventory_period_from(p_days);
    v_days INTEGER := GREATEST(COALESCE(p_days, 30), 1);
    v_item BOOLEAN := p_group IS NOT NULL;
    v_out JSONB;
BEGIN
    PERFORM public.inventory_require_manager();
    IF p_metric NOT IN ('stock_value', 'stock_items', 'stagnant_value', 'stagnant_items', 'sales', 'profit', 'qty') THEN
        RAISE EXCEPTION 'p_metric: stock_value / stock_items / stagnant_value / stagnant_items / sales / profit / qty' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF to_regclass('pg_temp.inventory_gbd_tmp') IS NOT NULL THEN DROP TABLE pg_temp.inventory_gbd_tmp; END IF;
    CREATE TEMP TABLE inventory_gbd_tmp (grp TEXT, key TEXT, inventory_id UUID, name TEXT,
                                         value_iqd NUMERIC, value_usd NUMERIC, cnt INTEGER, unpriced INTEGER, sold_at TIMESTAMPTZ) ON COMMIT DROP;
    IF p_metric IN ('stock_value', 'stock_items', 'stagnant_value', 'stagnant_items') THEN
        INSERT INTO inventory_gbd_tmp
        SELECT COALESCE(NULLIF(btrim(i.category), ''), ''), s.inventory_id::text, s.inventory_id, s.item_name,
               s.value_iqd, s.value_usd, 1, CASE WHEN s.priced THEN 0 ELSE 1 END, NULL
        FROM public.inventory_stock_state(now(), v_days) s
        JOIN public.inventory i ON i.id = s.inventory_id
        WHERE (p_branch IS NULL OR s.branch_id = p_branch) AND public.inventory_supplier_is(i.supplier, p_supplier)
          AND (p_metric IN ('stock_value', 'stock_items') OR s.stagnant);
    ELSE
        INSERT INTO inventory_gbd_tmp
        SELECT COALESCE(NULLIF(btrim(i.category), ''), ''),
               COALESCE(g.inventory_id::text, 'name:' || btrim(public.inventory_norm(g.item_name))), g.inventory_id, g.item_name,
               CASE p_metric WHEN 'sales' THEN g.total WHEN 'profit' THEN g.profit_iqd
                             ELSE CASE WHEN i.id IS NULL THEN g.qty ELSE public.inventory_ledger_base_qty(i, g.qty, g.unit) END END, 0,
               1, CASE WHEN g.profit_iqd IS NULL THEN 1 ELSE 0 END, g.sold_at
        FROM public.sales_ledger g
        LEFT JOIN public.inventory i ON i.id = g.inventory_id
        WHERE (p_branch IS NULL OR g.branch_id = p_branch) AND NOT g.is_inter_branch
          AND g.sold_at >= public.sales_day_start(v_from) AND g.sold_at < public.sales_day_start(v_to + 1)
          AND (p_supplier IS NULL OR (i.id IS NOT NULL AND public.inventory_supplier_is(i.supplier, p_supplier)));
    END IF;
    WITH f AS (
        SELECT * FROM inventory_gbd_tmp WHERE NOT v_item OR grp = btrim(p_group)
    ), grp AS (
        SELECT CASE WHEN v_item THEN key ELSE grp END AS id,
               (array_agg(inventory_id) FILTER (WHERE inventory_id IS NOT NULL))[1] AS inventory_id,
               (array_agg(name ORDER BY sold_at DESC NULLS LAST))[1] AS item_name,
               COALESCE(sum(value_iqd), 0) AS value_iqd, COALESCE(sum(value_usd), 0) AS value_usd,
               sum(cnt)::int AS cnt, sum(unpriced)::int AS unpriced, max(sold_at) AS last_in_period
        FROM f GROUP BY 1
    ), tot AS (SELECT NULLIF(sum(value_iqd), 0) AS t_iqd, NULLIF(sum(value_usd), 0) AS t_usd, NULLIF(sum(cnt), 0) AS t_cnt FROM grp),
    extra AS (
        SELECT g.id, i.quantity AS stock, COALESCE(NULLIF(btrim(i.base_unit), ''), NULLIF(btrim(i.unit1), '')) AS unit,
               NULLIF(btrim(i.supplier), '') AS supplier
        FROM grp g JOIN public.inventory i ON i.id = g.inventory_id
        WHERE v_item
    ), sold AS (
        SELECT l.inventory_id, sum(public.inventory_ledger_base_qty(i, l.qty, l.unit)) AS sold_qty
        FROM public.sales_ledger l
        JOIN public.inventory i ON i.id = l.inventory_id
        WHERE v_item AND NOT l.is_inter_branch
          AND l.sold_at >= public.sales_day_start(v_from) AND l.sold_at < public.sales_day_start(v_to + 1)
          AND l.inventory_id IN (SELECT inventory_id FROM grp WHERE inventory_id IS NOT NULL)
          AND (p_branch IS NULL OR l.branch_id = p_branch)
        GROUP BY 1
    ), last AS (
        SELECT ls.inventory_id, ls.last_sold_at FROM public.inventory_last_sales(NULL) ls
        WHERE v_item AND ls.inventory_id IN (SELECT inventory_id FROM grp WHERE inventory_id IS NOT NULL)
    )
    SELECT jsonb_build_object(
        'metric', p_metric, 'level', CASE WHEN v_item THEN 'item' ELSE 'group' END, 'group', p_group, 'supplier', p_supplier,
        'period_from', v_from, 'period_to', v_to,
        'total_iqd', COALESCE((SELECT t_iqd FROM tot), 0), 'total_usd', COALESCE((SELECT t_usd FROM tot), 0),
        'total_count', COALESCE((SELECT t_cnt FROM tot), 0),
        'rows', COALESCE(jsonb_agg(jsonb_build_object(
            'id', g.id,
            'name', CASE WHEN v_item THEN g.item_name ELSE COALESCE(NULLIF(g.id, ''), 'بدون مجموعة') END,
            'value_iqd', g.value_iqd, 'value_usd', g.value_usd, 'count', g.cnt, 'unpriced', g.unpriced,
            'pct_iqd', round(100 * g.value_iqd / (SELECT t_iqd FROM tot), 1),
            'pct_usd', round(100 * g.value_usd / (SELECT t_usd FROM tot), 1),
            'pct_count', round(100.0 * g.cnt / (SELECT t_cnt FROM tot), 1),
            'inventory_id', CASE WHEN v_item THEN g.inventory_id END, 'stock', e.stock, 'unit', e.unit, 'supplier', e.supplier,
            'sold_qty', s.sold_qty, 'last_sold_at', COALESCE(ls.last_sold_at, g.last_in_period))
            ORDER BY CASE WHEN p_metric IN ('stock_items', 'stagnant_items') THEN g.cnt::numeric ELSE g.value_iqd END DESC,
                     g.value_usd DESC, g.cnt DESC, g.item_name), '[]'))
    INTO v_out
    FROM grp g
    LEFT JOIN extra e ON e.id = g.id
    LEFT JOIN sold s ON s.inventory_id = g.inventory_id
    LEFT JOIN last ls ON ls.inventory_id = g.inventory_id;
    RETURN v_out;
END $$;
REVOKE EXECUTE ON FUNCTION public.inventory_group_breakdown(TEXT, UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_group_breakdown(TEXT, UUID, TEXT, TEXT, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
