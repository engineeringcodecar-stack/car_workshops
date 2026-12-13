-- 20261241_client_credit
-- «الآجل»: what an ordinary client (not a contract) owes, and what they pay back.
--
-- Until now pricing.amountOwedByClient was always written "0" by reception and the credit was kept
-- outside the system. From here:
--   * The accountant decides at /audit, when closing the invoice: نقد كامل / آجل كامل / دفعة جزئية.
--     The audit writes pricing.amountReceived and pricing.amountOwedByClient.
--   * A trigger on inspection_reports turns an accounted invoice with amountOwedByClient > 0 into an
--     'invoice' line of client_ledger (positive), and keeps it in step (void + new on a change, void
--     when the accounting is undone, the invoice is removed from the audit or cancelled).
--   * Payments are 'payment' lines (negative), against the client's whole balance: they settle the
--     oldest debt first (FIFO), computed on reading, never stored.
--   * 'adjustment' lines (either sign) are the owner's manual settlement / opening balance.
--   * A payment is income on the day it is received (entry_at).
-- Contracts (contracts + contract_payments) are a separate model and are not touched.
--
-- Nothing is written directly: the table is read-only through RLS, every write goes through the
-- trigger or the SECURITY DEFINER functions below. Starts empty (no old debts are imported).
--
-- Not applied by Claude: to be reviewed, tried and applied by the owner.

-- ── Table ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.client_ledger (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id   UUID NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
    branch_id   UUID REFERENCES public.branches(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('invoice', 'payment', 'adjustment')),
    -- invoice > 0, payment < 0, adjustment either sign.
    amount      NUMERIC NOT NULL CHECK (amount <> 0),
    report_id   UUID REFERENCES public.inspection_reports(id) ON DELETE RESTRICT,
    method      TEXT CHECK (method IS NULL OR method IN ('cash', 'card', 'transfer')),
    note        TEXT,
    entry_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by  UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    voided_at   TIMESTAMPTZ,
    voided_by   UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    void_reason TEXT,
    CONSTRAINT client_ledger_sign CHECK (
        (kind = 'invoice' AND amount > 0 AND report_id IS NOT NULL)
        OR (kind = 'payment' AND amount < 0 AND method IS NOT NULL)
        OR kind = 'adjustment'),
    CONSTRAINT client_ledger_void CHECK (voided_at IS NULL OR void_reason IS NOT NULL)
);
-- One live invoice line per work order.
CREATE UNIQUE INDEX IF NOT EXISTS client_ledger_one_invoice
    ON public.client_ledger (report_id) WHERE kind = 'invoice' AND voided_at IS NULL;
CREATE INDEX IF NOT EXISTS client_ledger_client ON public.client_ledger (client_id, entry_at);
CREATE INDEX IF NOT EXISTS client_ledger_payments_day ON public.client_ledger (entry_at) WHERE kind = 'payment' AND voided_at IS NULL;

-- ── Who may read / write ────────────────────────────────────────────────────
-- Read: Owner/Admin, the «التدقيق والمحاسبة», «سجل العملاء» or «التقارير المالية» tab, or the
-- audit.close permission. Accounts saved before per-tab permissions (allowed_pages NULL) follow the
-- old sidebar rule for those tabs.
CREATE OR REPLACE FUNCTION public.credit_can_read()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE(bool_or(
        e.role::text IN ('Owner', 'Admin')
        OR 'audit.close' = ANY (COALESCE(e.permissions, '{}'))
        OR (jsonb_typeof(e.allowed_pages) = 'array'
            AND (e.allowed_pages ? 'audit' OR e.allowed_pages ? 'customers' OR e.allowed_pages ? 'financial-reports'))
        OR (e.allowed_pages IS NULL OR jsonb_typeof(e.allowed_pages) <> 'array') AND (
            e.role::text IN ('Supervisor', 'BranchManager')
            OR COALESCE(e.permission_reception, TRUE) OR COALESCE(e.permission_work_orders, TRUE)
            OR COALESCE(e.permission_customers, TRUE))
    ), FALSE)
    FROM public.employees e
    WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL AND e.role::text <> 'Technician'
$$;
REVOKE ALL ON FUNCTION public.credit_can_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credit_can_read() TO authenticated;

-- Record a payment: the audit's key (audit.close), Owner/Admin always (has_permission).
CREATE OR REPLACE FUNCTION public.credit_require(p_what TEXT)
RETURNS UUID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    me public.employees%ROWTYPE;
BEGIN
    SELECT * INTO me FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1;
    IF me.id IS NULL THEN
        RAISE EXCEPTION 'حسابك غير مرتبط بموظف فعّال.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_what = 'read' AND NOT public.credit_can_read() THEN
        RAISE EXCEPTION 'ما عندك صلاحية تشوف حسابات الآجل.' USING ERRCODE = 'insufficient_privilege';
    ELSIF p_what = 'pay' AND NOT public.has_permission('audit.close') THEN
        RAISE EXCEPTION 'تسجيل الدفعات يحتاج صلاحية «يغلق ويحاسب الفاتورة».' USING ERRCODE = 'insufficient_privilege';
    ELSIF p_what = 'manage' AND me.role::text NOT IN ('Owner', 'Admin') THEN
        RAISE EXCEPTION 'الإلغاء والتسوية للمالك والمدير بس.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN me.id;
END $$;
REVOKE ALL ON FUNCTION public.credit_require(TEXT) FROM PUBLIC, anon, authenticated;

ALTER TABLE public.client_ledger ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS client_ledger_read ON public.client_ledger;
CREATE POLICY client_ledger_read ON public.client_ledger FOR SELECT TO authenticated
    USING (public.credit_can_read());
-- No INSERT / UPDATE / DELETE policy: writes only through the trigger and the functions.
REVOKE ALL ON public.client_ledger FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.client_ledger FROM authenticated;
GRANT SELECT ON public.client_ledger TO authenticated;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- A money text as the screens write it ("150,000", "١٥٠٠٠٠", "", NULL) → numeric (0 when empty).
CREATE OR REPLACE FUNCTION public.credit_num(p TEXT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE SET search_path = public AS $$
    SELECT COALESCE(NULLIF(regexp_replace(translate(COALESCE(p, ''), '٠١٢٣٤٥٦٧٨٩٫', '0123456789.'), '[^0-9.]', '', 'g'), '')::numeric, 0)
$$;

CREATE OR REPLACE FUNCTION public.credit_me()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT e.id FROM public.employees e WHERE e.auth_id = auth.uid() AND e.archived_at IS NULL LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.credit_me() FROM PUBLIC, anon, authenticated;

-- The client's balance (what they owe; > 0 = debt). Live lines only.
CREATE OR REPLACE FUNCTION public.credit_balance_of(p_client UUID)
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE(sum(amount), 0) FROM public.client_ledger WHERE client_id = p_client AND voided_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.credit_balance_of(UUID) FROM PUBLIC, anon, authenticated;

-- ── Trigger: the accounted invoice ↔ its ledger line ────────────────────────
CREATE OR REPLACE FUNCTION public.client_ledger_sync_invoice()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    p JSONB := NEW.selected_services -> 0 -> 'pricing';
    v_owed NUMERIC := public.credit_num(p ->> 'amountOwedByClient');
    -- What is really left unpaid on the invoice: its net (grandTotal − discount, or total_price —
    -- the net after closing — when grandTotal is missing) minus what was received. The credit is
    -- never more than that, whatever amountOwedByClient says: an old field holding the full total
    -- on an invoice received in full (#93) wrote a phantom debt.
    v_net NUMERIC := CASE WHEN NULLIF(btrim(COALESCE(p ->> 'grandTotal', '')), '') IS NOT NULL
                          THEN public.credit_num(p ->> 'grandTotal') - public.credit_num(p ->> 'discount')
                          ELSE COALESCE(NEW.total_price, 0)::numeric END;
    v_unpaid NUMERIC := GREATEST(0, v_net - public.credit_num(p ->> 'amountReceived'));
    v_want NUMERIC := 0;
    v_client UUID;
    v_at TIMESTAMPTZ;
    cur public.client_ledger%ROWTYPE;
    v_reason TEXT;
BEGIN
    IF COALESCE(p ->> 'accounted', '') = 'true'
       AND COALESCE(p ->> 'auditExcluded', '') <> 'true'
       AND NEW.status::text <> 'ملغى'
       AND COALESCE(NEW.order_type::text, '') <> 'sale'
       AND v_owed > 0 THEN
        v_want := GREATEST(0, LEAST(v_owed, v_unpaid));
    END IF;
    SELECT v.client_id INTO v_client FROM public.vehicles v WHERE v.id = NEW.vehicle_id;
    SELECT * INTO cur FROM public.client_ledger
     WHERE report_id = NEW.id AND kind = 'invoice' AND voided_at IS NULL;

    -- Already right: nothing to do.
    IF cur.id IS NOT NULL AND v_want > 0 AND cur.amount = v_want AND cur.client_id IS NOT DISTINCT FROM v_client THEN
        RETURN NEW;
    END IF;
    IF cur.id IS NULL AND v_want = 0 THEN
        RETURN NEW;
    END IF;

    IF v_want > 0 AND v_client IS NULL THEN
        RAISE EXCEPTION 'ما ينفع آجل على الأمر #% : الأمر بدون زبون. اختر «نقد كامل» أو اربط السيارة بزبون.', NEW.report_number
            USING ERRCODE = 'check_violation';
    END IF;

    IF cur.id IS NOT NULL THEN
        v_reason := CASE
            WHEN v_want = 0 AND COALESCE(p ->> 'accounted', '') <> 'true' THEN 'أُلغيت محاسبة الفاتورة'
            WHEN v_want = 0 AND COALESCE(p ->> 'auditExcluded', '') = 'true' THEN 'حُذفت الفاتورة من التدقيق'
            WHEN v_want = 0 AND NEW.status::text = 'ملغى' THEN 'أُلغي أمر العمل'
            WHEN v_want = 0 AND v_owed > 0 THEN 'الفاتورة مستلمة كاملة'
            WHEN v_want = 0 THEN 'صار المبلغ الآجل صفر'
            WHEN cur.client_id IS DISTINCT FROM v_client THEN 'تغيّر زبون السيارة'
            ELSE 'تغيّر المبلغ الآجل من ' || cur.amount::text || ' إلى ' || v_want::text
        END;
        UPDATE public.client_ledger
           SET voided_at = now(), voided_by = public.credit_me(), void_reason = v_reason
         WHERE id = cur.id;
    END IF;

    IF v_want > 0 THEN
        v_at := COALESCE(NULLIF(p ->> 'accountedAt', '')::timestamptz, now());
        INSERT INTO public.client_ledger (client_id, branch_id, kind, amount, report_id, note, entry_at, created_by)
        VALUES (v_client, NEW.branch_id, 'invoice', v_want, NEW.id,
                'فاتورة #' || NEW.report_number, v_at, public.credit_me());
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.client_ledger_sync_invoice() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS client_ledger_sync_invoice ON public.inspection_reports;
CREATE TRIGGER client_ledger_sync_invoice
    AFTER UPDATE ON public.inspection_reports
    FOR EACH ROW
    WHEN (OLD.selected_services IS DISTINCT FROM NEW.selected_services
          OR OLD.status IS DISTINCT FROM NEW.status
          OR OLD.vehicle_id IS DISTINCT FROM NEW.vehicle_id)
    EXECUTE FUNCTION public.client_ledger_sync_invoice();

-- ── Writes ──────────────────────────────────────────────────────────────────
-- A payment against the whole balance (settles the oldest debt first). Returns the line and the
-- balance before / after.
CREATE OR REPLACE FUNCTION public.client_payment_add(p_client_id UUID, p_amount NUMERIC, p_method TEXT, p_branch_id UUID, p_note TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_me UUID := public.credit_require('pay');
    v_before NUMERIC;
    r public.client_ledger%ROWTYPE;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'مبلغ الدفعة لازم يكون أكبر من صفر.' USING ERRCODE = 'check_violation';
    END IF;
    IF p_method IS NULL OR p_method NOT IN ('cash', 'card', 'transfer') THEN
        RAISE EXCEPTION 'اختر طريقة الدفع (نقد، بطاقة، تحويل).' USING ERRCODE = 'check_violation';
    END IF;
    -- One payment at a time per client, so two desks cannot both take the last of the balance.
    PERFORM 1 FROM public.clients WHERE id = p_client_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الزبون غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    v_before := public.credit_balance_of(p_client_id);
    IF p_amount > v_before THEN
        RAISE EXCEPTION 'الدفعة (%) أكبر من رصيد الزبون (%).', p_amount, v_before USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.client_ledger (client_id, branch_id, kind, amount, method, note, created_by)
    VALUES (p_client_id, p_branch_id, 'payment', -p_amount, p_method, NULLIF(btrim(COALESCE(p_note, '')), ''), v_me)
    RETURNING * INTO r;
    RETURN jsonb_build_object('entry', to_jsonb(r), 'balance_before', v_before, 'balance_after', v_before - p_amount);
END $$;
REVOKE ALL ON FUNCTION public.client_payment_add(UUID, NUMERIC, TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_payment_add(UUID, NUMERIC, TEXT, UUID, TEXT) TO authenticated;

-- Void a line (Owner/Admin, reason required). An invoice line is voided here only by mistake fixes:
-- the next change to its work order re-creates it if the invoice is still on credit.
CREATE OR REPLACE FUNCTION public.client_ledger_void(p_entry_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_me UUID := public.credit_require('manage');
    r public.client_ledger%ROWTYPE;
BEGIN
    IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
        RAISE EXCEPTION 'سبب الإلغاء إجباري.' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.client_ledger SET voided_at = now(), voided_by = v_me, void_reason = btrim(p_reason)
     WHERE id = p_entry_id AND voided_at IS NULL
    RETURNING * INTO r;
    IF r.id IS NULL THEN
        RAISE EXCEPTION 'الحركة غير موجودة أو ملغاة من قبل.' USING ERRCODE = 'no_data_found';
    END IF;
    RETURN jsonb_build_object('entry', to_jsonb(r), 'balance', public.credit_balance_of(r.client_id));
END $$;
REVOKE ALL ON FUNCTION public.client_ledger_void(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_ledger_void(UUID, TEXT) TO authenticated;

-- A manual settlement or opening balance (Owner/Admin). > 0 adds to the debt, < 0 takes off.
CREATE OR REPLACE FUNCTION public.client_adjustment_add(p_client_id UUID, p_amount NUMERIC, p_note TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_me UUID := public.credit_require('manage');
    r public.client_ledger%ROWTYPE;
BEGIN
    IF p_amount IS NULL OR p_amount = 0 THEN
        RAISE EXCEPTION 'مبلغ التسوية ما يكون صفر.' USING ERRCODE = 'check_violation';
    END IF;
    IF NULLIF(btrim(COALESCE(p_note, '')), '') IS NULL THEN
        RAISE EXCEPTION 'اكتب سبب التسوية.' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM public.clients WHERE id = p_client_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الزبون غير موجود.' USING ERRCODE = 'no_data_found';
    END IF;
    INSERT INTO public.client_ledger (client_id, kind, amount, note, created_by)
    VALUES (p_client_id, 'adjustment', p_amount, btrim(p_note), v_me)
    RETURNING * INTO r;
    RETURN jsonb_build_object('entry', to_jsonb(r), 'balance', public.credit_balance_of(p_client_id));
END $$;
REVOKE ALL ON FUNCTION public.client_adjustment_add(UUID, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_adjustment_add(UUID, NUMERIC, TEXT) TO authenticated;

-- ── Reads ───────────────────────────────────────────────────────────────────
-- The debts of a client (invoices and positive adjustments), oldest first, with what is still unpaid
-- of each once every credit (payments, negative adjustments) has gone to the oldest debt first.
CREATE OR REPLACE FUNCTION public.credit_open_debts(p_client UUID)
RETURNS TABLE (entry_id UUID, kind TEXT, report_id UUID, entry_at TIMESTAMPTZ, amount NUMERIC, remaining NUMERIC)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH live AS (
        SELECT * FROM public.client_ledger WHERE client_id = p_client AND voided_at IS NULL
    ), paid AS (
        SELECT COALESCE(-sum(amount), 0) AS total FROM live WHERE amount < 0
    ), debts AS (
        SELECT l.id, l.kind, l.report_id, l.entry_at, l.amount,
               sum(l.amount) OVER (ORDER BY l.entry_at, l.created_at, l.id) AS upto
        FROM live l WHERE l.amount > 0
    )
    SELECT d.id, d.kind, d.report_id, d.entry_at, d.amount,
           LEAST(d.amount, GREATEST(0, d.upto - paid.total)) AS remaining
    FROM debts d, paid
    WHERE d.upto - paid.total > 0
    ORDER BY d.entry_at, d.id
$$;
REVOKE ALL ON FUNCTION public.credit_open_debts(UUID) FROM PUBLIC, anon, authenticated;

-- The client's account: balance, every line with a running balance, and the unpaid invoices.
CREATE OR REPLACE FUNCTION public.client_balance(p_client_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.credit_require('read');
    RETURN jsonb_build_object(
        'client_id', p_client_id,
        'balance', public.credit_balance_of(p_client_id),
        'entries', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', x.id, 'kind', x.kind, 'amount', x.amount, 'method', x.method, 'note', x.note,
                       'entry_at', x.entry_at, 'branch_id', x.branch_id, 'branch', b.name,
                       'report_id', x.report_id, 'report_number', ir.report_number,
                       'created_by', emp.name, 'voided_at', x.voided_at, 'void_reason', x.void_reason,
                       'voided_by', vemp.name,
                       -- Running balance over the live lines (a voided line keeps the one before it).
                       'running', x.running)
                   ORDER BY x.entry_at, x.created_at, x.id)
            FROM (
                SELECT l.*, sum(CASE WHEN l.voided_at IS NULL THEN l.amount ELSE 0 END)
                            OVER (ORDER BY l.entry_at, l.created_at, l.id) AS running
                FROM public.client_ledger l WHERE l.client_id = p_client_id
            ) x
            LEFT JOIN public.branches b ON b.id = x.branch_id
            LEFT JOIN public.inspection_reports ir ON ir.id = x.report_id
            LEFT JOIN public.employees emp ON emp.id = x.created_by
            LEFT JOIN public.employees vemp ON vemp.id = x.voided_by
        ), '[]'::jsonb),
        'open', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'entry_id', d.entry_id, 'kind', d.kind, 'report_id', d.report_id,
                       'report_number', ir.report_number, 'entry_at', d.entry_at,
                       'amount', d.amount, 'remaining', d.remaining)
                   ORDER BY d.entry_at)
            FROM public.credit_open_debts(p_client_id) d
            LEFT JOIN public.inspection_reports ir ON ir.id = d.report_id
        ), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.client_balance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_balance(UUID) TO authenticated;

-- Every client who owes something: balance, oldest unpaid debt, its age bucket, and the totals.
-- p_branch_id: only clients with a debt line raised in that branch (their balance stays the whole one).
CREATE OR REPLACE FUNCTION public.credit_overview(p_branch_id UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_rows JSONB;
BEGIN
    PERFORM public.credit_require('read');
    WITH bal AS (
        SELECT l.client_id, sum(l.amount) AS balance
        FROM public.client_ledger l WHERE l.voided_at IS NULL
        GROUP BY l.client_id HAVING sum(l.amount) > 0
    ), scoped AS (
        SELECT bal.* FROM bal
        WHERE p_branch_id IS NULL OR EXISTS (
            SELECT 1 FROM public.client_ledger l
            WHERE l.client_id = bal.client_id AND l.voided_at IS NULL AND l.amount > 0 AND l.branch_id = p_branch_id)
    ), aged AS (
        SELECT s.client_id, s.balance,
               (SELECT min(d.entry_at) FROM public.credit_open_debts(s.client_id) d) AS oldest
        FROM scoped s
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'client_id', a.client_id, 'name', c.name, 'phone', c.phone,
               'balance', a.balance, 'oldest', a.oldest,
               'age_days', GREATEST(0, (now()::date - (a.oldest AT TIME ZONE 'Asia/Baghdad')::date)),
               'bucket', CASE
                   WHEN (now()::date - (a.oldest AT TIME ZONE 'Asia/Baghdad')::date) <= 30 THEN '0-30'
                   WHEN (now()::date - (a.oldest AT TIME ZONE 'Asia/Baghdad')::date) <= 60 THEN '31-60'
                   ELSE '60+' END)
             ORDER BY a.balance DESC), '[]'::jsonb)
      INTO v_rows
      FROM aged a JOIN public.clients c ON c.id = a.client_id;

    RETURN jsonb_build_object(
        'rows', v_rows,
        'total', COALESCE((SELECT sum((r ->> 'balance')::numeric) FROM jsonb_array_elements(v_rows) r), 0),
        'clients', jsonb_array_length(v_rows),
        'buckets', jsonb_build_object(
            '0-30',  COALESCE((SELECT sum((r ->> 'balance')::numeric) FROM jsonb_array_elements(v_rows) r WHERE r ->> 'bucket' = '0-30'), 0),
            '31-60', COALESCE((SELECT sum((r ->> 'balance')::numeric) FROM jsonb_array_elements(v_rows) r WHERE r ->> 'bucket' = '31-60'), 0),
            '60+',   COALESCE((SELECT sum((r ->> 'balance')::numeric) FROM jsonb_array_elements(v_rows) r WHERE r ->> 'bucket' = '60+'), 0)));
END $$;
REVOKE ALL ON FUNCTION public.credit_overview(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credit_overview(UUID) TO authenticated;

-- The balances of a few clients at once (the audit and reception badges «عليه آجل …»). Any active
-- employee but a technician: reception sees the badge even without the credit pages. Only the
-- balance comes back, never the lines. Anyone else gets an empty object.
CREATE OR REPLACE FUNCTION public.client_balances(p_client_ids UUID[])
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.auth_id = auth.uid()
                                  AND e.archived_at IS NULL AND e.role::text <> 'Technician')
           THEN '{}'::jsonb ELSE COALESCE((
        SELECT jsonb_object_agg(client_id, balance) FROM (
            SELECT l.client_id, sum(l.amount) AS balance FROM public.client_ledger l
            WHERE l.voided_at IS NULL AND l.client_id = ANY (p_client_ids)
            GROUP BY l.client_id HAVING sum(l.amount) <> 0) t), '{}'::jsonb) END
$$;
REVOKE ALL ON FUNCTION public.client_balances(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_balances(UUID[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
