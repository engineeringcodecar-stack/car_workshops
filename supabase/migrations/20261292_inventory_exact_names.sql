-- 20261292: an item name is unique in its branch EXACTLY as in المربع (owner, 2026-12-24: «الاقواس هن الاختلاف بين
-- المادتين لازم يكون exact match»). Two fixes:
--
-- 1) public.inventory_name_key becomes the exact rule: the same text, outer spaces trimmed, runs of spaces as one,
--    letter case ignored. Brackets, ة/ه, أ/ا and every other character count. (The 20261291 key also had a
--    translate() slip: آ→ي، ى→ه and ة dropped.) The unique index is rebuilt on the new key; the import screen
--    matches by the same rule (exactName in src/lib/murabbaImport.ts).
--
-- 2) 20261290 merged 14 rows whose exact names differ from the row it kept (قطع الغيار 11, القطاع 3) — distinct
--    items in المربع. They come back from archive.inventory_dedup_20261290 with their ids and data as archived
--    (all of them had 0 stock). Their few history rows stay on the kept item. The archive row is marked restored_at.
--    (That migration stored keeper_row as the name key by mistake, not the kept row; the kept row is still in
--    public.inventory under keeper_id.)

ALTER TABLE archive.inventory_dedup_20261290 ADD COLUMN IF NOT EXISTS restored_at timestamptz;

DROP INDEX IF EXISTS public.inventory_branch_name_key_uidx;

CREATE OR REPLACE FUNCTION public.inventory_name_key(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
    SELECT lower(regexp_replace(btrim(normalize(COALESCE(p_name, ''), NFC)), '\s+', ' ', 'g'));
$$;

-- 2) bring back the rows that were not the same name
CREATE TEMP TABLE dd_back ON COMMIT DROP AS
SELECT a.removed_id, a.removed_row
FROM archive.inventory_dedup_20261290 a JOIN public.inventory k ON k.id = a.keeper_id
WHERE a.restored_at IS NULL
  AND public.inventory_name_key(a.removed_row ->> 'name') <> public.inventory_name_key(k.name)
  AND NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.id = a.removed_id);

INSERT INTO public.inventory
SELECT (jsonb_populate_record(NULL::public.inventory, b.removed_row)).* FROM dd_back b;

UPDATE archive.inventory_dedup_20261290 a SET restored_at = now() FROM dd_back b WHERE a.removed_id = b.removed_id;

CREATE UNIQUE INDEX inventory_branch_name_key_uidx
    ON public.inventory (branch_id, public.inventory_name_key(name))
    WHERE public.inventory_name_key(name) <> '';
