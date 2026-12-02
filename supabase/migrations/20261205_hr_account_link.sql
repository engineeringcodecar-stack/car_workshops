-- ============================================================================
--  HR record ↔ login account (2026-12-05)
--
--  hr_employees (wages, attendance) and employees (login accounts, roles) were two separate lists
--  with no link. account_id ties one HR record to at most one login account, so the HR profile can
--  open the account page and the two lists stop drifting apart. Optional: workers without a login
--  keep it NULL. Deleting the account clears the link (ON DELETE SET NULL); archiving it from
--  الإعدادات clears it in deleteEmployeeAccount. The HR record itself is never removed.
--
--  Idempotent and safe to re-run.
-- ============================================================================

ALTER TABLE public.hr_employees
    ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES public.employees(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS hr_employees_account_id_key
    ON public.hr_employees (account_id) WHERE account_id IS NOT NULL;

-- First pass: link the obvious pairs (same phone, exactly one active account and one HR record).
WITH acc AS (
    SELECT e.id, regexp_replace(e.phone, '\D', '', 'g') AS ph
    FROM public.employees e
    WHERE e.archived_at IS NULL AND COALESCE(e.phone, '') <> ''
), hr AS (
    SELECT h.id, regexp_replace(h.phone, '\D', '', 'g') AS ph
    FROM public.hr_employees h
    WHERE h.account_id IS NULL AND COALESCE(h.phone, '') <> ''
), pairs AS (
    SELECT hr.id AS hr_id, acc.id AS acc_id
    FROM hr JOIN acc ON right(hr.ph, 10) = right(acc.ph, 10) AND length(hr.ph) >= 10
    WHERE (SELECT count(*) FROM acc a2 WHERE right(a2.ph, 10) = right(hr.ph, 10)) = 1
      AND (SELECT count(*) FROM hr h2 WHERE right(h2.ph, 10) = right(hr.ph, 10)) = 1
      AND NOT EXISTS (SELECT 1 FROM public.hr_employees x WHERE x.account_id = acc.id)
)
UPDATE public.hr_employees h SET account_id = p.acc_id
FROM pairs p WHERE h.id = p.hr_id;
