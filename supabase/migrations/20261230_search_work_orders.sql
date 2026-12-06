-- ============================================================================
--  Searching work orders (2026-12-06, Abbas: «البحث مجاي يطلع هواي اشياء رغم موجودات»).
--
--  The reception search matched one field at a time, as typed:
--    * direct sales (بيع منتج, 3,192 orders) were never found by the customer's name: they
--      have no car, and the name lives on the order;
--    * «احمد» did not find «أحمد» (618 customers spelled with أ/إ/آ/ة/ى);
--    * «علي حسين» did not find «علي  حسين» (331 names with a double or trailing space);
--    * a name and a car together («احمد كامري») found nothing.
--  search_work_orders folds the spelling of both sides and wants every word somewhere in the
--  order: number, customer name and phone (or the sale's), car make, model, plate and booklet.
--  It runs as the caller, so the read rules decide what comes back. Idempotent.
-- ============================================================================

-- One spelling: أ/إ/آ/ٱ → ا, ى → ي, ة → ه, Arabic-Indic digits → 0-9, no tatweel or harakat,
-- lower case, single spaces.
CREATE OR REPLACE FUNCTION public.fold_ar(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT btrim(regexp_replace(regexp_replace(lower(translate(COALESCE(p, ''), 'أإآٱىة٠١٢٣٤٥٦٧٨٩ـ', 'اااايه0123456789')),
                                               '[ً-ْ]', '', 'g'), '\s+', ' ', 'g'))
$$;
GRANT EXECUTE ON FUNCTION public.fold_ar(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.search_work_orders(p_term TEXT, p_branch UUID DEFAULT NULL, p_limit INTEGER DEFAULT 50)
RETURNS SETOF UUID LANGUAGE sql STABLE SET search_path = public AS $$
    WITH words AS (
        -- A phone typed with the country code (+964 770…) is stored as 0770…
        SELECT CASE WHEN x ~ '^\+?(00)?964[0-9]{6,}$' THEN '0' || regexp_replace(x, '^\+?(00)?964', '') ELSE x END AS w
        FROM regexp_split_to_table(public.fold_ar(p_term), ' ') x
        WHERE x <> ''
    )
    SELECT r.id
    FROM public.inspection_reports r
    LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
    LEFT JOIN public.clients c ON c.id = v.client_id
    CROSS JOIN LATERAL (
        SELECT CASE WHEN jsonb_typeof(r.selected_services::jsonb) = 'array' THEN r.selected_services::jsonb -> 0 ELSE r.selected_services::jsonb END AS s
    ) o
    CROSS JOIN LATERAL (
        SELECT public.fold_ar(concat_ws(' ', r.report_number::text, c.name, c.phone, v.make, v.model, v.plate_number, v.booklet_serial,
                                        o.s ->> 'customerName', o.s ->> 'customerPhone')) AS hay
    ) h
    WHERE EXISTS (SELECT 1 FROM words)
      AND (p_branch IS NULL OR r.branch_id = p_branch)
      AND NOT EXISTS (SELECT 1 FROM words WHERE strpos(h.hay, words.w) = 0)
    ORDER BY r.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
$$;
REVOKE ALL ON FUNCTION public.search_work_orders(TEXT, UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_work_orders(TEXT, UUID, INTEGER) TO authenticated;
