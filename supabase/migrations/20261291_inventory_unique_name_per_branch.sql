-- 20261291: an item name is unique inside its branch (owner, 2026-12-23: «الفرع مسموحله اسم واحد للمادة غير قابل
-- للتكرار وهذا مطبق بالمربع؛ تكرار الاسم بفرع ثاني عادي»). After 20261290 there are no duplicates left; this keeps it so.
-- Names are compared the way the المربع import matches them: letters and digits only, أ/إ/آ = ا، ى = ي، ة = ه,
-- tatweel dropped, lower case — so «فلتر لبة (X)» and «فلتر لبه X» count as the same name.
-- Every path that writes an item is covered (add_inventory_item, update_inventory_item, apply_murabba_import,
-- direct writes): a friendly message from the trigger, and a unique index under it.

CREATE OR REPLACE FUNCTION public.inventory_name_key(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
    SELECT regexp_replace(translate(lower(COALESCE(p_name, '')), 'أإآىةـ', 'اايه'), '[^[:alnum:]]', '', 'g');
$$;

CREATE OR REPLACE FUNCTION public.inventory_unique_name_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE other text;
BEGIN
    IF public.inventory_name_key(NEW.name) = '' THEN RETURN NEW; END IF;
    SELECT i.name INTO other FROM public.inventory i
    WHERE i.branch_id IS NOT DISTINCT FROM NEW.branch_id AND i.id <> NEW.id
      AND public.inventory_name_key(i.name) = public.inventory_name_key(NEW.name)
    LIMIT 1;
    IF other IS NOT NULL THEN
        RAISE EXCEPTION 'المادة «%» موجودة بهذا الفرع باسم «%». الاسم ما يتكرر بنفس الفرع.', NEW.name, other
            USING ERRCODE = 'unique_violation';
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS inventory_unique_name ON public.inventory;
CREATE TRIGGER inventory_unique_name BEFORE INSERT OR UPDATE OF name, branch_id ON public.inventory
    FOR EACH ROW EXECUTE FUNCTION public.inventory_unique_name_guard();

CREATE UNIQUE INDEX IF NOT EXISTS inventory_branch_name_key_uidx
    ON public.inventory (branch_id, public.inventory_name_key(name))
    WHERE public.inventory_name_key(name) <> '';
