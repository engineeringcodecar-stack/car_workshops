-- Checks for migration 20261248 (sales_history + sales_ledger). Read-only: SELECTs only.
-- Run as the database owner (sales_ledger is not granted to the API roles), e.g. in the SQL editor.
-- Days are Baghdad days. The window: goal_settings.sales_cutover … 2026-12-13.

-- ── 1. Ledger against the finished work orders, per branch ──────────────────────────────────
-- ledger_total: the system lines («ب» + «ج») of the window, without inter-branch sales.
-- orders_total_price: sum(total_price) of the finished work orders of the window (the net after the
--   audit discount), without inter-branch customers. orders_gross: their grandTotal (before the
--   discount; total_price when grandTotal is missing), which is what the ledger lines add up to.
-- diff_pct_*: (ledger − orders) ÷ orders. Target: within ±3%.
WITH win AS (
    SELECT public.sales_cutover_at() AS f,
           ((DATE '2026-12-13' + 1)::timestamp AT TIME ZONE 'Asia/Baghdad') AS t
), led AS (
    SELECT g.branch_id, sum(g.total) AS ledger_total, count(*) AS ledger_lines
    FROM public.sales_ledger g, win
    WHERE g.source IN ('system', 'service') AND NOT g.is_inter_branch
      AND g.sold_at >= win.f AND g.sold_at < win.t
    GROUP BY 1
), ord AS (
    SELECT r.branch_id,
           sum(r.total_price) AS orders_total_price,
           sum(CASE WHEN btrim(COALESCE(p.p ->> 'grandTotal', '')) <> '' THEN public.sales_num(p.p ->> 'grandTotal') ELSE r.total_price END) AS orders_gross,
           sum(public.sales_num(p.p ->> 'discount')) AS orders_discount,
           count(*) AS orders
    FROM public.inspection_reports r
    CROSS JOIN win
    CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb -> 0
                                    ELSE r.selected_services::jsonb END -> 'pricing' AS p) p
    LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
    LEFT JOIN public.clients cl ON cl.id = v.client_id
    WHERE r.status::text = 'تم الانتهاء' AND r.completed_at >= win.f AND r.completed_at < win.t
      AND NOT public.sales_is_inter_branch(cl.name)
    GROUP BY 1
)
SELECT b.name AS branch,
       COALESCE(o.orders, 0) AS orders,
       COALESCE(l.ledger_lines, 0) AS ledger_lines,
       COALESCE(l.ledger_total, 0) AS ledger_total,
       COALESCE(o.orders_total_price, 0) AS orders_total_price,
       COALESCE(o.orders_gross, 0) AS orders_gross,
       COALESCE(o.orders_discount, 0) AS orders_discount,
       round(100 * (COALESCE(l.ledger_total, 0) - o.orders_total_price) / NULLIF(o.orders_total_price, 0), 2) AS diff_pct_total_price,
       round(100 * (COALESCE(l.ledger_total, 0) - o.orders_gross) / NULLIF(o.orders_gross, 0), 2) AS diff_pct_gross
FROM public.branches b
LEFT JOIN led l ON l.branch_id = b.id
LEFT JOIN ord o ON o.branch_id = b.id
WHERE l.branch_id IS NOT NULL OR o.branch_id IS NOT NULL
ORDER BY b.name;

-- ── 2. Lines of each part, per branch and day, 1–13 December ────────────────────────────────
-- a_murabba: «أ» (Murabba, before the cutover), b_system: «ب» (inventory_sale_lines),
-- c_labour: «ج» labour, c_unlinked: «ج» materials named on a service with no stock link.
-- Expect: no b_system before stock deduction began (2026-12-06); those days' materials show in
-- c_unlinked instead. inter_branch: the lines of the day that the pages leave out by default.
WITH days AS (
    SELECT d::date AS day FROM generate_series(DATE '2026-12-01', DATE '2026-12-13', interval '1 day') d
), g AS (
    SELECT branch_id, (sold_at AT TIME ZONE 'Asia/Baghdad')::date AS day, source, is_service, is_inter_branch, total
    FROM public.sales_ledger
    WHERE sold_at >= (DATE '2026-12-01'::timestamp AT TIME ZONE 'Asia/Baghdad')
      AND sold_at < (DATE '2026-12-14'::timestamp AT TIME ZONE 'Asia/Baghdad')
)
SELECT b.name AS branch, d.day,
       count(g.*) FILTER (WHERE g.source = 'murabba') AS a_murabba,
       count(g.*) FILTER (WHERE g.source = 'system') AS b_system,
       count(g.*) FILTER (WHERE g.source = 'service' AND g.is_service) AS c_labour,
       count(g.*) FILTER (WHERE g.source = 'service' AND NOT g.is_service) AS c_unlinked,
       count(g.*) FILTER (WHERE g.is_inter_branch) AS inter_branch,
       COALESCE(sum(g.total) FILTER (WHERE NOT g.is_inter_branch), 0) AS total_without_inter
FROM public.branches b
CROSS JOIN days d
LEFT JOIN g ON g.branch_id = b.id AND g.day = d.day
GROUP BY b.name, d.day
ORDER BY b.name, d.day;

-- ── 3. Finished orders of 1–13 December that the ledger misses entirely ────────────────────
-- Orders with a price but not one ledger line (e.g. a direct sale finished before stock deduction
-- began: its items were never written to inventory_sale_lines).
SELECT b.name AS branch, r.report_number, r.order_type, (r.completed_at AT TIME ZONE 'Asia/Baghdad')::date AS day, r.total_price
FROM public.inspection_reports r
JOIN public.branches b ON b.id = r.branch_id
WHERE r.status::text = 'تم الانتهاء'
  AND r.completed_at >= public.sales_cutover_at()
  AND r.completed_at < (DATE '2026-12-14'::timestamp AT TIME ZONE 'Asia/Baghdad')
  AND r.total_price > 0
  AND NOT EXISTS (SELECT 1 FROM public.sales_ledger g
                  WHERE g.source IN ('system', 'service') AND g.invoice_no = r.report_number::text AND g.branch_id = r.branch_id)
ORDER BY 1, 4, 2;
