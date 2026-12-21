-- «الراكد» was wrong for two reasons (both checked on the live database, 2026-12-21):
--
-- A) sales_history.inventory_id points at an item whose name is not the line's item_name: 37,109 of the
--    45,552 linked lines (1,897 items). The «ت» import of 20/12 rewrote those items (by code) with other names,
--    so the old links now point at other materials.
--    Fix: link every line again by name, inside its own branch, with the rule of the first link:
--      1) the normalized name (inventory_norm) equals the item's normalized name;
--      2) else the same words in any order (inventory_words_key);
--      if more than one item fits, the one with the largest quantity (then the oldest).
--    A line whose current item already has its name keeps its link. A line with no item of its name is left
--    without a link (inventory_id NULL): its current link is to another material.
--    Every changed link is kept in archive.sales_history_link_20261264 (line, old item, new item, how), so it
--    can be put back:  UPDATE public.sales_history h SET inventory_id = a.old_inventory_id
--                      FROM archive.sales_history_link_20261264 a WHERE a.sales_history_id = h.id;
--
-- B) inventory_last_sales() cut the Murabba lines at sales_cutover_at() (1/12), but Murabba recorded sales up
--    to 14/12: 2,417 lines were not seen. «آخر بيع» is a latest date, not a sum, so it now takes the latest date
--    from every source with no cut. Sales totals (sales_ledger and everything built on it) keep the cutover.

CREATE OR REPLACE FUNCTION public.inventory_words_key(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(string_agg(DISTINCT w, ' ' ORDER BY w), '')
    FROM regexp_split_to_table(btrim(public.inventory_norm(p)), ' +') AS w
    WHERE w <> ''
$$;

CREATE TABLE IF NOT EXISTS archive.sales_history_link_20261264 (
    sales_history_id UUID PRIMARY KEY,
    old_inventory_id UUID,
    new_inventory_id UUID,
    how TEXT NOT NULL,
    archived_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON archive.sales_history_link_20261264 FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE archive.sales_history_link_20261264 IS
    'Links of sales_history changed by 20261264 (re-link by name after the «ت» import of 2026-12-20).';

WITH inv AS (
    SELECT i.id, i.branch_id, public.inventory_norm(i.name) AS n, public.inventory_words_key(i.name) AS k,
           i.quantity, i.created_at
    FROM public.inventory i
    WHERE btrim(public.inventory_norm(i.name)) <> ''
), lines AS (
    SELECT h.id, h.branch_id, h.inventory_id AS old_id,
           public.inventory_norm(h.item_name) AS n, public.inventory_words_key(h.item_name) AS k
    FROM public.sales_history h
    LEFT JOIN inv cur ON cur.id = h.inventory_id
    WHERE cur.n IS DISTINCT FROM public.inventory_norm(h.item_name)       -- the current item has another name (or none)
), names AS (
    SELECT DISTINCT branch_id, n, k FROM lines WHERE btrim(n) <> ''
), exact AS (
    SELECT DISTINCT ON (p.branch_id, p.n) p.branch_id, p.n, i.id,
           count(*) OVER (PARTITION BY p.branch_id, p.n) AS cnt
    FROM names p JOIN inv i ON i.branch_id = p.branch_id AND i.n = p.n
    ORDER BY p.branch_id, p.n, i.quantity DESC NULLS LAST, i.created_at NULLS LAST, i.id
), words AS (
    SELECT DISTINCT ON (p.branch_id, p.k) p.branch_id, p.k, i.id,
           count(*) OVER (PARTITION BY p.branch_id, p.k) AS cnt
    FROM (SELECT DISTINCT branch_id, k FROM names WHERE k <> '') p
    JOIN inv i ON i.branch_id = p.branch_id AND i.k = p.k
    ORDER BY p.branch_id, p.k, i.quantity DESC NULLS LAST, i.created_at NULLS LAST, i.id
), pick AS (
    SELECT l.id, l.old_id,
           COALESCE(e.id, w.id) AS new_id,
           CASE WHEN e.id IS NOT NULL THEN CASE WHEN e.cnt > 1 THEN 'name_many' ELSE 'name' END
                WHEN w.id IS NOT NULL THEN CASE WHEN w.cnt > 1 THEN 'words_many' ELSE 'words' END
                ELSE 'none' END AS how
    FROM lines l
    LEFT JOIN exact e ON e.branch_id = l.branch_id AND e.n = l.n
    LEFT JOIN words w ON w.branch_id = l.branch_id AND w.k = l.k
)
INSERT INTO archive.sales_history_link_20261264 (sales_history_id, old_inventory_id, new_inventory_id, how)
SELECT id, old_id, new_id, how FROM pick
WHERE old_id IS DISTINCT FROM new_id
ON CONFLICT (sales_history_id) DO NOTHING;

UPDATE public.sales_history h
SET inventory_id = a.new_inventory_id
FROM archive.sales_history_link_20261264 a
WHERE a.sales_history_id = h.id
  AND h.inventory_id IS DISTINCT FROM a.new_inventory_id;

CREATE OR REPLACE FUNCTION public.inventory_last_sales(p_before TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE(inventory_id UUID, last_sold_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT x.inventory_id, max(x.sold_at)
    FROM (
        SELECT h.inventory_id, max(h.sold_at) AS sold_at
        FROM public.sales_history h
        WHERE h.inventory_id IS NOT NULL AND (p_before IS NULL OR h.sold_at < p_before)
        GROUP BY h.inventory_id
        UNION ALL
        SELECT l.inventory_id, max(COALESCE(r.completed_at, r.created_at))
        FROM public.inventory_sale_lines l JOIN public.inspection_reports r ON r.id = l.report_id
        WHERE l.inventory_id IS NOT NULL
          AND (p_before IS NULL OR COALESCE(r.completed_at, r.created_at) < p_before)
        GROUP BY l.inventory_id
        UNION ALL
        SELECT s.inventory_id, max(s.sold_at)
        FROM public.sales_order_lines s
        WHERE s.inventory_id IS NOT NULL AND (p_before IS NULL OR s.sold_at < p_before)
        GROUP BY s.inventory_id
    ) x
    GROUP BY x.inventory_id
$$;

COMMENT ON FUNCTION public.inventory_last_sales(TIMESTAMPTZ) IS
    'Latest sale of each item from every source (Murabba, orders, direct sales), with no cutover: a date, not a sum (20261264).';

NOTIFY pgrst, 'reload schema';
