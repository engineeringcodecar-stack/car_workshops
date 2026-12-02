-- ============================================================================
--  Checks on the server, not only in the screens (2026-12-06)
--
--  1. A CLOSED work-order invoice (pricing.accounted) never has its total lowered by an edit. It is
--     lowered only after reopening it («إرجاع للعمل»), which is recorded in الرقابة. Direct sales
--     (order_type 'sale') keep their own edit path.
--  2. A customer's phone, when it is entered or changed: 07 + 9 digits. Contract cars keep the
--     car's number after «/» (07809873635/92). Spaces, dashes, Arabic digits and +964 are cleaned.
--  3. A car's model year, when the model is entered or changed: 1950 … next year («20112» refused).
--  4. A direct sale with a line at price 0 is written to الرقابة with its reason (هدية / ضمان).
--
--  Old rows are left as they are: each check runs only when its own value changes.
--  Idempotent and safe to re-run.
-- ============================================================================

-- 1. Closed invoice total -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.closed_invoice_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    old_p JSONB := (CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END) -> 'pricing';
    new_p JSONB := (CASE WHEN jsonb_typeof(NEW.selected_services) = 'array' THEN NEW.selected_services -> 0 ELSE NEW.selected_services END) -> 'pricing';
BEGIN
    IF NEW.order_type IS DISTINCT FROM 'sale'
       AND COALESCE(old_p ->> 'accounted', '') = 'true' AND COALESCE(new_p ->> 'accounted', '') = 'true'
       AND COALESCE(NEW.total_price, 0) < COALESCE(OLD.total_price, 0) THEN
        RAISE EXCEPTION 'الفاتورة محاسَبة ومغلقة ولا يُنزَّل مجموعها بالتعديل. أعد فتحها أولاً بزر «إرجاع للعمل»، ثم عدّل السعر.'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS closed_invoice_guard ON public.inspection_reports;
CREATE TRIGGER closed_invoice_guard BEFORE UPDATE OF total_price, selected_services ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.closed_invoice_guard();

-- 2. Customer phone -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.client_phone_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE p TEXT;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.phone IS NOT DISTINCT FROM OLD.phone THEN RETURN NEW; END IF;
    IF NULLIF(btrim(COALESCE(NEW.phone, '')), '') IS NULL THEN RETURN NEW; END IF;
    p := regexp_replace(translate(NEW.phone, '٠١٢٣٤٥٦٧٨٩', '0123456789'), '[[:space:]-]', '', 'g');
    IF p LIKE '+964%' THEN p := '0' || substr(p, 5);
    ELSIF p LIKE '00964%' THEN p := '0' || substr(p, 6);
    END IF;
    IF p !~ '^07[0-9]{9}(/[0-9]{1,4})?$' THEN
        RAISE EXCEPTION 'رقم الهاتف غير صحيح: يجب أن يكون 11 رقماً ويبدأ بـ 07 (لسيارات العقود يُكتب رقم السيارة بعده: 07701234567/12).'
            USING ERRCODE = 'check_violation';
    END IF;
    NEW.phone := p;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS client_phone_guard ON public.clients;
CREATE TRIGGER client_phone_guard BEFORE INSERT OR UPDATE OF phone ON public.clients
    FOR EACH ROW EXECUTE FUNCTION public.client_phone_guard();

-- 3. Model year -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.vehicle_model_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    y TEXT;
    max_year INT := extract(year FROM now())::int + 1;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.model IS NOT DISTINCT FROM OLD.model THEN RETURN NEW; END IF;
    -- A standalone number that reads as a year (19xx, 2xxx, or a mistyped longer one such as 20112).
    FOR y IN SELECT (regexp_matches(translate(COALESCE(NEW.model, ''), '٠١٢٣٤٥٦٧٨٩', '0123456789'),
                     '(?:^|[^0-9A-Za-z_])(1[89][0-9]{2,}|2[0-9]{3,})(?=$|[^0-9A-Za-z_])', 'g'))[1] LOOP
        IF y::numeric < 1950 OR y::numeric > max_year THEN
            RAISE EXCEPTION 'سنة الموديل % غير منطقية. المسموح من 1950 إلى %.', y, max_year
                USING ERRCODE = 'check_violation';
        END IF;
    END LOOP;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS vehicle_model_guard ON public.vehicles;
CREATE TRIGGER vehicle_model_guard BEFORE INSERT OR UPDATE OF model ON public.vehicles
    FOR EACH ROW EXECUTE FUNCTION public.vehicle_model_guard();

-- 4. Zero-price sale lines ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sale_zero_lines(svc JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('name', p ->> 'name', 'reason', COALESCE(NULLIF(p ->> 'freeReason', ''), 'بدون سبب'))
                              ORDER BY p ->> 'name'), '[]'::jsonb)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(svc -> 'products') = 'array' THEN svc -> 'products' ELSE '[]'::jsonb END) p
    WHERE COALESCE(NULLIF(regexp_replace(COALESCE(p ->> 'price', ''), '[^0-9.]', '', 'g'), '')::numeric, 0) = 0
$$;

CREATE OR REPLACE FUNCTION public.zero_price_sale_log()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    zero JSONB;
BEGIN
    IF NEW.order_type IS DISTINCT FROM 'sale' THEN RETURN NEW; END IF;
    zero := public.sale_zero_lines(CASE WHEN jsonb_typeof(NEW.selected_services) = 'array' THEN NEW.selected_services -> 0 ELSE NEW.selected_services END);
    IF jsonb_array_length(zero) = 0 THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND zero = public.sale_zero_lines(CASE WHEN jsonb_typeof(OLD.selected_services) = 'array' THEN OLD.selected_services -> 0 ELSE OLD.selected_services END) THEN
        RETURN NEW;
    END IF;
    PERFORM public.audit_write('inspection_reports', NEW.id::text, NEW.branch_id, 'zero_price',
        format('بيع #%s بسعر صفر — %s', NEW.report_number,
               (SELECT string_agg((z ->> 'name') || ' (' || (z ->> 'reason') || ')', '، ') FROM jsonb_array_elements(zero) z)),
        NULL, NULL);
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zero_price_sale_log ON public.inspection_reports;
CREATE TRIGGER zero_price_sale_log AFTER INSERT OR UPDATE OF selected_services ON public.inspection_reports
    FOR EACH ROW EXECUTE FUNCTION public.zero_price_sale_log();
