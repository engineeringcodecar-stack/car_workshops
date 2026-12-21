-- Checks for migration 20261249 (inventory summary). Read-only: SELECTs only.
-- Run as the database owner (the internal functions are not granted to the API roles).

-- ── 1. Stock per branch: inventory_stock_state against the inventory table itself ───────────
-- stock_*: items with quantity > 0 that are not a service, value = quantity × unit cost in the
-- item's currency. Expect: every *_diff column 0.
WITH s AS (
    SELECT branch_id, count(*) AS items, sum(value_iqd) AS v_iqd, sum(value_usd) AS v_usd,
           count(*) FILTER (WHERE stagnant) AS stagnant, sum(value_iqd) FILTER (WHERE stagnant) AS st_iqd,
           sum(value_usd) FILTER (WHERE stagnant) AS st_usd, count(*) FILTER (WHERE NOT priced) AS unpriced
    FROM public.inventory_stock_state(now(), 30) GROUP BY 1
), d AS (
    SELECT i.branch_id, count(*) AS items,
           sum(CASE WHEN i.purchase_currency = 'USD' THEN 0 ELSE i.quantity * COALESCE(public.inventory_unit_cost(i.purchase_price, i.last_purchase_price), 0) END) AS v_iqd,
           sum(CASE WHEN i.purchase_currency = 'USD' THEN i.quantity * COALESCE(public.inventory_unit_cost(i.purchase_price, i.last_purchase_price), 0) ELSE 0 END) AS v_usd
    FROM public.inventory i LEFT JOIN public.product_categories pc ON pc.id = i.main_category_id
    WHERE i.quantity > 0 AND NOT COALESCE(pc.is_service, FALSE)
    GROUP BY 1
)
SELECT b.name AS branch, s.items, s.unpriced, round(s.v_iqd) AS stock_iqd, round(s.v_usd, 2) AS stock_usd,
       s.stagnant, round(100.0 * s.stagnant / NULLIF(s.items, 0), 1) AS stagnant_pct_items,
       round(COALESCE(s.st_iqd, 0)) AS stagnant_iqd, round(COALESCE(s.st_usd, 0), 2) AS stagnant_usd,
       d.items - s.items AS items_diff, round(d.v_iqd - s.v_iqd) AS iqd_diff, round(d.v_usd - s.v_usd, 2) AS usd_diff
FROM s JOIN d ON d.branch_id IS NOT DISTINCT FROM s.branch_id
LEFT JOIN public.branches b ON b.id = s.branch_id
ORDER BY b.name;

-- ── 2. The drill-down adds up: categories = the whole, brands of each category = the category ──
-- Run as an Owner (inventory_breakdown checks it): see the dry run, which sets the claims.

-- ── 3. «كشف مبيعات» 1–13/12: materials + labour + unpriced = all sales ─────────────────────
-- (in the dry run, from sales_statement's totals: goods_sales + labour_sales + unpriced_sales = sales)

-- ── 4. Quantities as sold: system lines whose base-unit quantity is a fraction ─────────────
-- The statement shows sale_qty / sale_unit (the invoice's), «2 لتر», not «0.04 كارتون».
SELECT g.invoice_no, g.item_name, round(g.qty, 3) AS base_qty, g.unit AS base_unit, g.sale_qty, g.sale_unit, g.total
FROM public.sales_ledger g
WHERE g.source = 'system' AND g.qty <> trunc(g.qty)
ORDER BY g.sold_at DESC LIMIT 10;

-- ── 5. The snapshot: the last 12 months, all branches ───────────────────────────────────────
SELECT month, approx, sum(items_in_stock) AS items, sum(stagnant_items) AS stagnant,
       round(100.0 * sum(stagnant_items) / NULLIF(sum(items_in_stock), 0), 1) AS stagnant_pct,
       round(sum(stagnant_value_iqd)) AS stagnant_iqd, round(sum(stagnant_value_usd), 2) AS stagnant_usd
FROM public.inventory_monthly_snapshot
GROUP BY 1, 2 ORDER BY 1;

-- ── 6. The job ────────────────────────────────────────────────────────────────────────────
SELECT jobname, schedule, command FROM cron.job WHERE jobname = 'inventory-monthly-snapshot';
