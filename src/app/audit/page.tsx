"use client";

import { transitionOrder } from "@/lib/workflow";
import { useBranchFilter } from "@/lib/useBranchFilter";
import { useEffect, useState, useMemo, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { useCan } from "@/lib/useCan";
import { discountProblem, useDiscountCap } from "@/lib/discount";
import { invoiceLines } from "@/lib/invoiceLines";
import { showSuccess, showError, showConfirm } from "@/lib/alerts";
import { withCommas, digitsOnly } from "@/lib/format";
import {
    ClipboardCheck, Loader2, Car, User, Receipt, ChevronDown, ChevronUp,
    CheckCircle2, Wallet, Percent, HandCoins, Plus, Printer, Trash2, Clock, RotateCcw,
} from "lucide-react";
import { AUDIT_EXCLUDED_PATH, pendingAccountingBase } from "@/lib/awaitingAccounting";
import { StatTile } from "@/components/shared/StatTile";
import { clientBalances, paymentsBetween, METHOD_AR, type CreditMethod } from "@/lib/credit";

type Order = any;
type PayMode = 'cash' | 'credit' | 'partial';
const PAY_MODES: { key: PayMode; label: string }[] = [
    { key: 'cash', label: 'نقد كامل' }, { key: 'credit', label: 'آجل كامل' }, { key: 'partial', label: 'دفعة جزئية' },
];
// The order's client id (vehicles.client_id), through the vehicles → clients join.
const orderClientId = (o: any): string | null => {
    const v = Array.isArray(o?.vehicles) ? o.vehicles[0] : o?.vehicles;
    const c = v ? (Array.isArray(v.clients) ? v.clients[0] : v.clients) : null;
    return c?.id || null;
};

const num = (v: any) => parseFloat(String(v ?? "").replace(/[^\d.]/g, "")) || 0;

// An invoice manually removed from the accounting page (excluded from pending, closed, income).
const isAuditExcluded = (o: any) =>
    (Array.isArray(o.selected_services) ? o.selected_services[0] : o.selected_services)?.pricing?.auditExcluded === true;

// A 0 total is real (not missing) when reception discounted the whole invoice: it then saved a
// discount and its own totalPrice "0". Only a genuinely missing total may fall back to the
// service-line sum — otherwise a 100%-discounted car closed at full price.
const zeroTotalOnPurpose = (totalPrice: unknown, pricing: Record<string, unknown> | null | undefined) =>
    totalPrice !== null && totalPrice !== undefined && totalPrice !== "" &&
    (num(pricing?.discount) > 0 || String(pricing?.totalPrice ?? "") === "0");

// Format an ISO timestamp as "DD/MM/YYYY H:MM ص/م" in Iraq time (UTC+3), en digits.
const fmtDateTime = (iso?: string) => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    const iraq = new Date(d.getTime() + 3 * 3600 * 1000);
    const dd = String(iraq.getUTCDate()).padStart(2, '0');
    const mm = String(iraq.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = iraq.getUTCFullYear();
    let h = iraq.getUTCHours();
    const min = String(iraq.getUTCMinutes()).padStart(2, '0');
    const ampm = h >= 12 ? 'م' : 'ص';
    h = h % 12 || 12;
    return `${dd}/${mm}/${yyyy} ${h}:${min} ${ampm}`;
};

const getLocalDateString = (date = new Date()) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export default function AuditPage() {
    const { employeeBranchId, employeeRole, loading: authLoading } = useAuth();
    const can = useCan();
    const discountCap = useDiscountCap();
    const [selectedDate, setSelectedDate] = useState(getLocalDateString());
    const [pendingOrders, setPendingOrders] = useState<Order[]>([]);
    const [closedOrders, setClosedOrders] = useState<Order[]>([]);
    const [loading, setLoading] = useState(true);
    const [tab, setTab] = useState<'pending' | 'closed'>('pending');
    const [showDeleted, setShowDeleted] = useState(false);
    const [expanded, setExpanded] = useState<string | null>(null);
    const [savingId, setSavingId] = useState<string | null>(null);
    // Per-order accounting inputs, keyed by order id.
    // mode (الآجل): «نقد كامل» (default, as before) / «آجل كامل» / «دفعة جزئية».
    const [inputs, setInputs] = useState<Record<string, { discount: string; received: string; mode?: PayMode }>>({});
    // Credit (client_ledger, migration 20261241): null until known; false = not set up yet, the
    // close options then stay as they were. balances = what each pending client already owes.
    const [creditOn, setCreditOn] = useState<boolean | null>(null);
    const [balances, setBalances] = useState<Record<string, number>>({});
    // Client payments received on the selected day: income on the day they are received.
    const [dayPayments, setDayPayments] = useState<{ id: string; amount: number; method: CreditMethod; entry_at: string; note: string | null; client: { name: string } | null }[]>([]);
    const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
    const [selectedBranchId, setSelectedBranchId] = useBranchFilter(); // the sidebar's branch
    // Monotonic fetch token: a fetch for the OLD date/branch that resolves late must not
    // overwrite the state written by a newer fetch (latest-wins).
    const fetchToken = useRef(0);

    // Deep links from «بانتظار المحاسبة» (home page, «يحتاج انتباهك», /work-orders):
    // ?branch=<id> picks that branch (Owner / Admin, as the branch picker does; others stay on
    // their own branch) and ?order=<id> opens that invoice and scrolls to it, once.
    const [focusOrderId, setFocusOrderId] = useState<string | null>(null);
    const [highlightId, setHighlightId] = useState<string | null>(null);
    useEffect(() => {
        if (authLoading) return;
        const q = new URLSearchParams(window.location.search);
        const b = q.get('branch');
        if (b && (employeeRole === 'Owner' || employeeRole === 'Admin') && b !== selectedBranchId) setSelectedBranchId(b);
        const o = q.get('order');
        if (o) setFocusOrderId(o);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the account is known
    }, [authLoading]);
    useEffect(() => {
        if (!focusOrderId || !pendingOrders.some(o => o.id === focusOrderId)) return;
        setTab('pending');
        setShowDeleted(false);
        setExpanded(focusOrderId);
        setHighlightId(focusOrderId);
        setFocusOrderId(null);
        const id = focusOrderId;
        setTimeout(() => document.getElementById(`audit-order-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
        setTimeout(() => setHighlightId(h => (h === id ? null : h)), 4000);
    }, [focusOrderId, pendingOrders]);

    useEffect(() => {
        const fetchBranches = async () => {
            const { data } = await supabase.from('branches').select('id, name');
            if (data) setBranches(data);
        };
        fetchBranches();
    }, []);

    // `silent` keeps the current list on screen while the data refreshes underneath.
    // Without it every realtime event (any order changing anywhere in the workshop)
    // blanked the whole page to a spinner — collapsing the invoice the accountant had
    // open and throwing them back to the top of the list mid-audit.
    const fetchOrders = async (silent = false) => {
        const token = ++fetchToken.current;
        if (!silent) setLoading(true);
        try {
            const activeBranchId = (employeeBranchId && employeeRole !== 'Owner') ? employeeBranchId : selectedBranchId;

            // 1. Fetch pending orders (status = 'تم الانتهاء', order_type !== 'sale', and accounted is not true)
            // Removed-from-audit rows stay unaccounted forever, so they are fetched separately:
            // mixed in, they piled up past Supabase's 1000-row cap and pushed the oldest REAL
            // pending invoices off the list. Real pending rows are paged in full.
            // Shared with the home page, «يحتاج انتباهك» and /work-orders (src/lib/awaitingAccounting.ts).
            const EXCL = AUDIT_EXCLUDED_PATH;
            const pendingQuery = () => {
                let q = pendingAccountingBase(supabase.from('inspection_reports')
                    .select(`id, report_number, status, order_type, created_at, completed_at, total_price, odometer_reading, selected_services, branch_id, contract_id, contract:contracts(name), vehicles(make, model, plate_number, clients(id, name, phone)), branches(name), receptionist:receptionist_id(name)`)
                    // status 'تم الانتهاء', not a sale, accounted NULL or not 'true' (pendingAccountingBase).
                    );
                if (activeBranchId) q = q.eq('branch_id', activeBranchId);
                return q;
            };
            const fetchPending = async () => {
                const PAGE = 1000;
                const rows: Order[] = [];
                for (let from = 0; from < 100000; from += PAGE) {
                    // auditExcluded is only ever set to true or removed, so "absent" = not excluded.
                    const { data, error } = await pendingQuery().is(EXCL, null) // = awaitingAccounting()
                        .order('completed_at', { ascending: false }).order('id').range(from, from + PAGE - 1);
                    if (error) return { data: null, error };
                    rows.push(...(data || []));
                    if (!data || data.length < PAGE) break;
                }
                return { data: rows, error: null };
            };
            // The excluded ones are only listed for the "المحذوفة" restore view — newest 1000 is plenty.
            const qPendingExcluded = pendingQuery().eq(EXCL, 'true')
                .order('completed_at', { ascending: false }).limit(1000);

            // 2. Fetch closed orders for the selected date (status = 'تم الانتهاء', and accountedAt is on the selected date)
            // Calculate UTC range matching Iraq timezone (UTC+3) explicitly, independent of client device timezone
            const startDateLocal = new Date(`${selectedDate}T00:00:00Z`);
            startDateLocal.setUTCHours(startDateLocal.getUTCHours() - 3);
            const startUTC = startDateLocal.toISOString();

            const endDateLocal = new Date(`${selectedDate}T23:59:59.999Z`);
            endDateLocal.setUTCHours(endDateLocal.getUTCHours() - 3);
            const endUTC = endDateLocal.toISOString();

            // Closed = only invoices actually accounted (pricing.accounted = true), filtered by the
            // ACCOUNTING date (pricing.accountedAt) — one day at a time — because the money enters
            // the income on the day it was collected/accounted, not the day the car was received.
            let qClosed = supabase.from('inspection_reports')
                .select(`id, report_number, status, order_type, created_at, completed_at, total_price, odometer_reading, selected_services, branch_id, contract_id, contract:contracts(name), vehicles(make, model, plate_number, clients(id, name, phone)), branches(name), receptionist:receptionist_id(name)`)
                .eq('status', 'تم الانتهاء')
                .eq('selected_services->0->pricing->>accounted', 'true')
                .gte('selected_services->0->pricing->>accountedAt', startUTC)
                .lte('selected_services->0->pricing->>accountedAt', endUTC)
                .order('completed_at', { ascending: false });

            if (activeBranchId) {
                qClosed = qClosed.eq('branch_id', activeBranchId);
            }

            // Product sales (بيع منتج) are cash-settled at the point of sale, so they count as
            // income on their SALE date (created_at) — included in the daily "closed" income.
            let qSales = supabase.from('inspection_reports')
                .select(`id, report_number, status, order_type, created_at, completed_at, total_price, odometer_reading, selected_services, branch_id, contract_id, contract:contracts(name), vehicles(make, model, plate_number, clients(id, name, phone)), branches(name), receptionist:receptionist_id(name)`)
                .eq('order_type', 'sale')
                .gte('created_at', startUTC)
                .lte('created_at', endUTC)
                .order('created_at', { ascending: false });

            if (activeBranchId) {
                qSales = qSales.eq('branch_id', activeBranchId);
            }

            const [resPending, resPendingExcluded, resClosed, resSales, payments] = await Promise.all([fetchPending(), qPendingExcluded, qClosed, qSales, paymentsBetween(startUTC, endUTC, activeBranchId || null)]);

            // Stale response: a newer fetch (different date/branch) started after this one — bail
            // out before any setState so the wrong day's data can never land on screen.
            if (token !== fetchToken.current) return;

            if (resPending.error) throw resPending.error;
            if (resPendingExcluded.error) throw resPendingExcluded.error;
            if (resClosed.error) throw resClosed.error;
            if (resSales.error) throw resSales.error;

            // De-duplicate by id: an order can match more than one query (e.g. an accounted sale
            // shows in both the closed and the sales query), which would render — and delete — twice.
            const dedupe = (arr: Order[]) => {
                const seen = new Set<string>();
                return arr.filter(o => (seen.has(o.id) ? false : (seen.add(o.id), true)));
            };
            // Keep excluded invoices in state (so they can be shown + restored); they are hidden
            // from the normal view and the income totals, but surfaced under the "المحذوفة" toggle.
            setPendingOrders(dedupe([...(resPending.data || []), ...(resPendingExcluded.data || [])]));
            setDayPayments(payments);
            // What the pending invoices' clients already owe (the «عليه آجل سابق» warning).
            const ids = (resPending.data || []).filter((o: Order) => !o.contract_id).map((o: Order) => orderClientId(o));
            clientBalances(ids).then(b => {
                if (token !== fetchToken.current) return;
                setCreditOn(b !== null);
                setBalances(b || {});
            });
            // Daily income = accounted maintenance invoices + product sales for the day.
            setClosedOrders(dedupe([...(resClosed.data || []), ...(resSales.data || [])]));
        } catch (err: any) {
            if (token !== fetchToken.current) return; // stale fetch — a newer one owns the UI now
            console.error("Error fetching orders:", err);
            showError("خطأ", err.message || "تعذر جلب البيانات.");
        } finally {
            if (token === fetchToken.current) setLoading(false);
        }
    };

    useEffect(() => {
        if (authLoading) return;
        fetchOrders();

        // Throttled refresh. This page's pending query is the heaviest in the app — it
        // scans every completed unaccounted order and carries each one's full
        // selected_services payload — and it was re-run 500ms after ANY order changing
        // in ANY branch. On a busy day that is a constant, workshop-wide amplification
        // on the database. Collapse those bursts into one refresh every 30s instead;
        // the accountant's own actions still refresh immediately below.
        let timer: ReturnType<typeof setTimeout> | null = null;
        const channel = supabase.channel('audit_realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'inspection_reports' }, () => {
                if (timer) return;
                timer = setTimeout(() => { timer = null; fetchOrders(true); }, 30000);
            })
            .subscribe();

        return () => {
            if (timer) clearTimeout(timer);
            supabase.removeChannel(channel);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authLoading, employeeBranchId, selectedDate, selectedBranchId]);

    useEffect(() => {
        const handleMessage = (e: MessageEvent) => {
            if (e.data?.type === 'print_complete') {
                const el = document.getElementById('print-iframe');
                if (el) {
                    try {
                        document.body.removeChild(el);
                    } catch (err) {
                        console.error("Error removing print iframe:", err);
                    }
                }
            }
        };
        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, []);

    // Split into pending (not yet accounted) vs closed (accounted).
    const isAccounted = (o: Order) => {
        if (o.order_type === 'sale') return true;
        const p = (Array.isArray(o.selected_services) ? o.selected_services[0] : o.selected_services)?.pricing;
        return p?.accounted === true;
    };
    
    const rawList = tab === 'pending' ? pendingOrders : closedOrders;
    // Normal view hides excluded ("محذوفة") invoices; the "المحذوفة" toggle shows only those (to restore).
    const list = showDeleted ? rawList.filter(isAuditExcluded) : rawList.filter(o => !isAuditExcluded(o));
    const pendingCount = pendingOrders.filter(o => !isAuditExcluded(o)).length;
    const closedCount = closedOrders.filter(o => !isAuditExcluded(o)).length;
    const deletedCount = rawList.filter(isAuditExcluded).length;

    // Financial summary for the closed orders (المحاسبة): totals + collected vs discounted.
    const summary = useMemo(() => {
        let grand = 0, discount = 0, received = 0, remaining = 0;
        closedOrders.filter(o => !isAuditExcluded(o)).forEach(o => {
            const p = (Array.isArray(o.selected_services) ? o.selected_services[0] : o.selected_services)?.pricing || {};
            const g = num(p.grandTotal ?? o.total_price), d = num(p.discount);
            const r = num(p.amountReceived ?? (o.order_type === 'sale' ? o.total_price : 0));
            grand += g; discount += d; received += r;
            // What is still owed on each invoice after its discount (contract invoices are آجل).
            remaining += Math.max(0, g - d - r);
        });
        // ذمم intentionally excluded from the daily summary — it produced misleading readings
        // (a discount is a discount, not a debt), per the client's request.
        // Debt repaid today (client_ledger payments) is income today; the credit part of an
        // invoice (amountOwedByClient) is not, until it is paid.
        const repaid = dayPayments.reduce((s, x) => s + x.amount, 0);
        return { grand, discount, received, remaining, net: grand - discount, repaid, income: received + repaid };
    }, [closedOrders, dayPayments]);

    // Build the invoice line-items for an order (original services + services added during work).
    const vehicleOf = (o: Order) => (Array.isArray(o.vehicles) ? o.vehicles[0] : o.vehicles);
    const clientOf = (o: Order) => { const v = vehicleOf(o); return v ? (Array.isArray(v.clients) ? v.clients[0] : v.clients) : null; };
    const clientIdOf = orderClientId;
    const pricingOf = (o: Order) => (Array.isArray(o.selected_services) ? o.selected_services[0] : o.selected_services)?.pricing || {};

    const getInput = (o: Order) => {
        const p = pricingOf(o);
        // NOTE: do NOT prefill the discount from reception's pricing.discount — total_price is
        // already net of that discount, so prefilling deducted it a second time and the phantom
        // difference showed up as fake ذمم. The accountant enters an extra discount only if any.
        // A contract (آجل) invoice starts at nothing received: reception's figure is not
        // carried over, or it silently closed as paid (and printed as paid on the sheet).
        return inputs[o.id] ?? { discount: "", received: o.contract_id ? "" : String(p.amountReceived ?? ""), mode: 'cash' as PayMode };
    };
    const setInput = (id: string, field: 'discount' | 'received' | 'mode', value: string) =>
        setInputs(prev => ({ ...prev, [id]: { ...(prev[id] ?? { discount: "", received: "", mode: 'cash' as PayMode }), [field]: value } }));
    // The credit modes apply to an ordinary client's invoice only: not a contract (its own
    // balance), not a sale, and never before the credit tables exist.
    const creditAllowed = (o: Order) => creditOn === true && !o.contract_id && o.order_type !== 'sale';
    const modeOf = (o: Order): PayMode => (creditAllowed(o) && clientIdOf(o) ? (getInput(o).mode || 'cash') : 'cash');

    // Read the freshest selected_services (and total_price) right before a write, so a stale
    // list row (the order may have been edited elsewhere since this page fetched) can never
    // overwrite newer data.
    const freshRowOf = async (o: Order): Promise<{ services: any[]; totalPrice: number | null; rawTotal: unknown }> => {
        const { data } = await supabase.from('inspection_reports').select('selected_services, total_price').eq('id', o.id).single();
        const raw = data?.selected_services ?? o.selected_services;
        const arr = [...(Array.isArray(raw) ? raw : [raw])].filter(Boolean);
        if (arr.length === 0) arr.push({ is_paper_v2_format: true, services: {} });
        return { services: arr, totalPrice: data ? num(data.total_price) : null, rawTotal: data?.total_price };
    };
    const freshServicesOf = async (o: Order): Promise<any[]> => (await freshRowOf(o)).services;

    const closeAccounting = async (o: Order) => {
        setSavingId(o.id);
        try {
            // Base every figure on the FRESH row, not the rendered one — the list row can
            // lag behind (silent refresh in flight, realtime throttled), and closing on a
            // stale total wrote a grandTotal that contradicted the stored total_price.
            const { services, totalPrice: freshTotal, rawTotal } = await freshRowOf(o);

            // Money is only ever closed against a CONFIRMED fresh read — on a network
            // blip the fallback inside freshRowOf is the stale row, and closing on that
            // is exactly the hazard this path exists to remove.
            if (freshTotal === null) {
                showError("خطأ", "تعذّر قراءة أحدث نسخة من الفاتورة. تحقق من الاتصال وحاول مجدداً.");
                return;
            }

            // Already closed from another device/tab? Never account twice.
            if (services[0]?.pricing?.accounted === true) {
                showError("مُحاسَبة مسبقاً", `الفاتورة #${o.report_number} تم إغلاقها بالفعل (ربما من جهاز آخر). حدّثت القائمة.`);
                fetchOrders(true);
                return;
            }

            // total_price is already net of the discount reception gave (pricing.discount). Closing
            // used to overwrite that discount with the accountant's (usually empty) one: the total
            // stayed reduced but the discount read 0 (#10896: 108,600 → 90,000, then خصم 0).
            // Now reception's discount is kept and the accountant's is added on top of it.
            const recDiscount = Math.max(0, num(services[0]?.pricing?.discount));
            // The fresh total wins even when it is 0 on purpose (fully discounted at reception);
            // only a missing total falls back to the service lines (which are before any discount).
            const base = freshTotal
                || (zeroTotalOnPurpose(rawTotal, services[0]?.pricing) ? 0 : Math.max(0, invoiceLines(o).reduce((s, l) => s + l.price, 0) - recDiscount));
            const inp = getInput(o);
            const discount = num(inp.discount);
            // A contract (آجل) invoice is closed onto the contract's balance: nothing is
            // collected at the desk unless the accountant types an amount. Everyone else
            // defaults to paying the full net, as before.
            const mode = modeOf(o);
            if (mode !== 'cash' && !clientIdOf(o)) { showError("ما ينفع آجل", "الأمر بدون زبون. اختر «نقد كامل» أو اربط السيارة بزبون."); return; }
            const received = mode === 'credit' ? 0
                : inp.received === "" ? (mode === 'partial' ? -1 : o.contract_id ? 0 : base - discount) : num(inp.received);
            if (mode === 'partial' && (received <= 0 || received >= base - discount)) {
                showError("دفعة جزئية", "اكتب المبلغ المستلم: أكبر من صفر وأقل من صافي الفاتورة. للدفع الكامل اختر «نقد كامل»، ولا شيء مستلم اختر «آجل كامل».");
                return;
            }
            // The account's limit covers the invoice's WHOLE discount (reception's + this one) out of its
            // grand total, the way the database checks it (check_invoice_discount); checking only the
            // accountant's part let the screen accept a discount the database then refused.
            if (discount > base) { showError("الخصم غير مسموح", "الخصم أكبر من صافي الفاتورة."); return; }
            const dp = discount > 0 ? discountProblem(recDiscount + discount, base + recDiscount, discountCap) : null;
            if (dp) { showError("الخصم غير مسموح", recDiscount > 0 ? `${dp} (الحد يشمل خصم الاستقبال ${recDiscount.toLocaleString("en-US")} د.ع)` : dp); return; }
            if (received > (base - discount)) { showError("خطأ", "المبلغ الواصل أكبر من الصافي المطلوب."); return; }
            const net = base - discount;
            const grand = base + recDiscount;
            if (mode === 'credit' && net <= 0) { showError("آجل كامل", "صافي الفاتورة صفر، ماكو شي يصير آجل."); return; }
            // The credit part: the database writes it onto the client's account (client_ledger).
            const owed = mode === 'cash' ? 0 : net - received;

            services[0] = {
                ...services[0],
                pricing: {
                    ...(services[0]?.pricing || {}),
                    grandTotal: String(grand),
                    discount: String(recDiscount + discount),
                    ...(recDiscount > 0 ? { receptionDiscount: String(recDiscount) } : {}),
                    amountReceived: String(received),
                    // Only an ordinary client's invoice is set here; a contract's is left as it was.
                    // «نقد كامل» always writes 0, so an old invoice carrying a stale amount is fixed
                    // when it is closed. A contract's invoice is left as it was.
                    ...(!o.contract_id ? { amountOwedByClient: String(owed) } : {}),
                    accounted: true,
                    // Actual moment of accounting — the daily "closed" view filters on this.
                    accountedAt: new Date().toISOString(),
                },
            };
            // The not-yet-accounted condition rides ON the update itself (same filter
            // string the pending query uses), so two devices racing to close the same
            // invoice can't both win — the loser matches 0 rows instead of silently
            // overwriting the first closing's figures and accountedAt.
            const { data: updatedRows, error } = await supabase.from('inspection_reports')
                .update({ selected_services: services, total_price: net })
                .eq('id', o.id)
                .or('selected_services->0->pricing->>accounted.is.null,selected_services->0->pricing->>accounted.neq.true')
                .select('id');
            if (error) throw error;
            if (!updatedRows || updatedRows.length === 0) {
                showError("مُحاسَبة مسبقاً", `الفاتورة #${o.report_number} أُغلقت للتو من جهاز آخر — لم يتم الحفظ مرتين.`);
                fetchOrders(true);
                return;
            }
            // The order's stage follows: بانتظار المحاسبة → مُحاسَبة ومغلقة. The database already moves
            // it when the accounting is saved; this call confirms it and is harmless when done.
            // The invoice is closed either way, so a refusal here is only logged.
            const { error: stageError } = await transitionOrder(o.id, 'closed');
            if (stageError) console.warn("wo_transition closed:", stageError);
            showSuccess("تمت المحاسبة", `تم إغلاق الفاتورة #${o.report_number}. الصافي ${net.toLocaleString('en-US')} د.ع.`
                + (owed > 0 ? ` آجل على الزبون ${owed.toLocaleString('en-US')} د.ع.` : ''));
            // Silent: the success toast is the feedback — no need to blank the list and
            // lose the accountant's place in it.
            fetchOrders(true);
        } catch (err: any) {
            console.error(err);
            showError("خطأ", err.message || "تعذر حفظ المحاسبة.");
        } finally {
            setSavingId(null);
        }
    };

    // Remove an invoice from the accounting page (junk / wrong entries). Non-destructive: the work
    // order itself is kept — it's just flagged so it drops out of pending, closed, and the income.
    const removeFromAudit = async (o: Order) => {
        const ok = await showConfirm(
            "حذف من المحاسبة",
            `حذف الفاتورة #${o.report_number} من صفحة المحاسبة؟ (لن تُحذف السيارة أو أمر العمل — فقط تُستبعد من التدقيق والدخل)`,
            "نعم، حذف",
            false
        );
        if (!ok) return;
        setSavingId(o.id);
        try {
            const services = await freshServicesOf(o);
            services[0] = { ...services[0], pricing: { ...(services[0]?.pricing || {}), auditExcluded: true } };
            const { error } = await supabase.from('inspection_reports').update({ selected_services: services }).eq('id', o.id);
            if (error) throw error;
            showSuccess("تم الحذف", `تم حذف الفاتورة #${o.report_number} من المحاسبة.`);
            fetchOrders(true);
        } catch (err: any) {
            console.error(err);
            showError("خطأ", err.message || "تعذر حذف الفاتورة من المحاسبة.");
        } finally {
            setSavingId(null);
        }
    };

    // Undo a "حذف من المحاسبة": bring the invoice back into the accounting page + income.
    const restoreToAudit = async (o: Order) => {
        setSavingId(o.id);
        try {
            const services = await freshServicesOf(o);
            const pricing = { ...(services[0]?.pricing || {}) };
            delete pricing.auditExcluded;
            services[0] = { ...services[0], pricing };
            const { error } = await supabase.from('inspection_reports').update({ selected_services: services }).eq('id', o.id);
            if (error) throw error;
            showSuccess("تم الاسترجاع", `تم إرجاع الفاتورة #${o.report_number} إلى المحاسبة.`);
            fetchOrders(true);
        } catch (err: any) {
            console.error(err);
            showError("خطأ", err.message || "تعذر استرجاع الفاتورة.");
        } finally {
            setSavingId(null);
        }
    };

    const printReport = (id: string, mode: 'short' | 'full' = 'short') => {
        const existing = document.getElementById('print-iframe');
        if (existing) {
            try {
                document.body.removeChild(existing);
            } catch (err) {
                console.error(err);
            }
        }

        const iframe = document.createElement('iframe');
        iframe.id = 'print-iframe';
        iframe.style.position = 'fixed';
        iframe.style.left = '-9999px';
        iframe.style.top = '-9999px';
        iframe.style.width = '1024px';
        iframe.style.height = '768px';
        iframe.style.border = '0';
        iframe.src = `/print/${id}?mode=${mode}`;
        
        document.body.appendChild(iframe);

        // Fallback cleanup
        setTimeout(() => {
            const el = document.getElementById('print-iframe');
            if (el) {
                try {
                    document.body.removeChild(el);
                } catch (err) {
                    console.error(err);
                }
            }
        }, 45000);
    };

    if (authLoading || loading) {
        return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-emerald-500" size={40} /></div>;
    }

    return (
        <div className="p-4 md:p-8 font-ibm" dir="rtl">
        <div className="space-y-6 print:hidden">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl md:text-3xl font-display font-bold text-foreground mb-1 flex items-center gap-3">
                        <ClipboardCheck className="text-emerald-500" size={30} /> التدقيق والمحاسبة
                    </h1>
                    <p className="text-muted-foreground text-sm">المركبات المنتهية بانتظار التدقيق والمحاسبة، مع تفاصيل الفواتير والمبالغ.</p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    {/* Branch Dropdown */}
                    {branches.length > 0 && (employeeRole === 'Owner' || employeeRole === 'Admin') && (
                        <div className="flex items-center gap-2 bg-card border border-border rounded-xl px-4 py-2">
                            <span className="text-xs font-bold text-muted-foreground">الفرع:</span>
                            <select
                                value={selectedBranchId}
                                onChange={(e) => setSelectedBranchId(e.target.value)}
                                className="bg-transparent text-sm text-foreground focus:outline-none font-bold cursor-pointer"
                            >
                                <option value="" className="bg-card text-foreground">كل الفروع</option>
                                {branches.map(b => (
                                    <option key={b.id} value={b.id} className="bg-card text-foreground">{b.name}</option>
                                ))}
                            </select>
                        </div>
                    )}
                    <div className="flex items-center gap-2 bg-card border border-border rounded-xl px-4 py-2">
                        <span className="text-xs font-bold text-muted-foreground">تاريخ المحاسبة:</span>
                        <input
                            type="date"
                            value={selectedDate}
                            onChange={(e) => setSelectedDate(e.target.value)}
                            className="bg-transparent text-sm text-foreground focus:outline-none font-bold"
                        />
                    </div>
                    <button onClick={() => window.print()} className="px-4 py-2 rounded-xl bg-card hover:bg-muted border border-border text-foreground text-sm font-bold flex items-center gap-2 transition-colors" title="طباعة تقرير إغلاق اليوم">
                        <Printer size={15} /> تقرير اليوم
                    </button>
                </div>
            </div>

            {/* Financial summary (closed orders) — ذمم removed per client request (misleading readings) */}
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
                <SummaryCard icon={<Wallet size={18} />} label="المجموع الكلي (المُحاسَب)" value={summary.grand} color="text-blue-400" />
                <SummaryCard icon={<Percent size={18} />} label="إجمالي الخصم" value={summary.discount} color="text-amber-400" />
                <SummaryCard icon={<HandCoins size={18} />} label="إجمالي الواصل" value={summary.income} color="text-emerald-400"
                    hint={summary.repaid > 0 ? `منها تسديد آجل ${summary.repaid.toLocaleString('en-US')} د.ع (${dayPayments.length} دفعة)` : undefined} />
                <SummaryCard icon={<Clock size={18} />} label="المتبقي / الآجل" value={summary.remaining} color="text-rose-400" hint="الصافي بعد الخصم ناقص الواصل، ومنه فواتير العقود والآجل. ما ينحسب دخل لحد ما ينسدّ." />
            </div>

            {/* Tabs */}
            <div className="flex flex-wrap gap-2">
                <button onClick={() => { setTab('pending'); setShowDeleted(false); }} className={`px-4 py-2 rounded-xl text-sm font-bold border transition-colors ${tab === 'pending' && !showDeleted ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-card border-border text-muted-foreground hover:bg-muted'}`}>
                    بانتظار المحاسبة ({pendingCount})
                </button>
                <button onClick={() => { setTab('closed'); setShowDeleted(false); }} className={`px-4 py-2 rounded-xl text-sm font-bold border transition-colors ${tab === 'closed' && !showDeleted ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-card border-border text-muted-foreground hover:bg-muted'}`}>
                    مُحاسَبة ومغلقة ({closedCount})
                </button>
                <button onClick={() => setShowDeleted(v => !v)} className={`px-4 py-2 rounded-xl text-sm font-bold border transition-colors flex items-center gap-1.5 ${showDeleted ? 'bg-rose-600 border-rose-500 text-white' : 'bg-card border-border text-muted-foreground hover:bg-muted'}`} title="عرض الفواتير المحذوفة من المحاسبة لاسترجاعها">
                    <Trash2 size={14} /> المحذوفة ({deletedCount})
                </button>
            </div>

            {/* Orders */}
            {list.length === 0 ? (
                <div className="text-center text-muted-foreground py-16 glass-card rounded-2xl">لا توجد فواتير في هذه القائمة.</div>
            ) : (
                <div className="space-y-3">
                    {list.map(o => {
                        const v = vehicleOf(o); const c = clientOf(o);
                        const lines = invoiceLines(o);
                        const p = pricingOf(o);
                        const accounted = isAccounted(o);
                        const lineSum = lines.reduce((s, l) => s + l.price, 0);
                        // A CLOSED invoice derives every figure from the accountant's own
                        // snapshot (grandTotal/discount) so المجموع/الخصم/الصافي always agree.
                        // total_price alone is NOT trusted for closed rows: it is the NET, and
                        // an edit after closing could have rewritten it — which is exactly how
                        // cards ended up showing مجموع 95,000, خصم 0, صافي 80,000 at once.
                        // Before closing: total_price is net of reception's discount, so المجموع adds it back
                        // and the accountant's discount comes on top (same figures closeAccounting saves).
                        const recDiscount = accounted ? 0 : Math.max(0, num(p.discount));
                        const base = accounted
                            ? (num(p.grandTotal) || num(o.total_price) || (String(p.grandTotal ?? '') === '0' ? 0 : lineSum))
                            : (num(o.total_price) || (zeroTotalOnPurpose(o.total_price, p) ? 0 : Math.max(0, lineSum - recDiscount)));
                        const grand = base + recDiscount;
                        const inp = getInput(o);
                        const net = base - num(inp.discount);
                        // Same rule as closing (and the database): the account's limit covers reception's discount
                        // plus this one, out of the grand total.
                        const extraDiscount = num(inp.discount);
                        const discountError = accounted || !extraDiscount ? null
                            : extraDiscount > base ? "الخصم أكبر من صافي الفاتورة."
                            : (() => { const dp = discountProblem(recDiscount + extraDiscount, grand, discountCap); return dp && recDiscount > 0 ? `${dp} (الحد يشمل خصم الاستقبال ${recDiscount.toLocaleString('en-US')} د.ع)` : dp; })();
                        // What the accountant may still add on top of reception's discount.
                        const discountRoom = discountCap === null ? null : Math.max(0, Math.floor(grand * discountCap / 100) - recDiscount);
                        const open = expanded === o.id;
                        const cid = clientIdOf(o);
                        const priorDebt = cid ? (balances[cid] || 0) : 0;
                        const mode = modeOf(o);
                        // The credit on a closed invoice, as the database counts it: never more than
                        // what is unpaid (net − received), whatever an old amountOwedByClient says.
                        const owedShown = Math.max(0, Math.min(num(p.amountOwedByClient), grand - num(p.discount) - num(p.amountReceived)));
                        const partialBad = mode === 'partial' && (num(inp.received) <= 0 || num(inp.received) >= net);
                        return (
                            <div key={o.id} id={`audit-order-${o.id}`} className={`glass-card rounded-2xl border overflow-hidden transition-shadow ${highlightId === o.id ? 'border-indigo-500 ring-2 ring-indigo-500/40' : 'border-border'}`}>
                                {/* Row header */}
                                <div className="p-4 flex flex-wrap items-center gap-4">
                                    <div className="flex flex-col gap-1 shrink-0">
                                        <span className="text-xs font-mono bg-muted px-2 py-1 rounded-lg text-muted-foreground text-center">#{o.report_number}</span>
                                        {(() => {
                                            const stampIso = o.order_type === 'sale' ? o.created_at
                                                : accounted ? (p.accountedAt || o.completed_at)
                                                : (o.completed_at || o.created_at);
                                            const stampLabel = o.order_type === 'sale' ? 'وقت البيع'
                                                : accounted ? 'وقت المحاسبة' : 'وقت الإنهاء';
                                            return (
                                                <>
                                                <span className="text-xs text-muted-foreground whitespace-nowrap flex items-center gap-1" title={stampLabel}>
                                                    <Clock size={10} /> {fmtDateTime(stampIso)}
                                                </span>
                                                {!accounted && !isAuditExcluded(o) && <WaitAge iso={stampIso} />}
                                                </>
                                            );
                                        })()}
                                    </div>
                                    <div className="flex items-center gap-2 min-w-[140px] flex-1">
                                        <User size={16} className="text-blue-400 shrink-0" />
                                        <span className="font-bold text-sm truncate">{c?.name || "عميل نقدي"}</span>
                                        {o.contract_id && (
                                            <span className="shrink-0 text-xs font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30" title="فاتورة آجلة على العقد">
                                                عقد {o.contract?.name || ""} · آجل
                                            </span>
                                        )}
                                        {!accounted && priorDebt > 0 && (
                                            <span className="shrink-0 text-xs font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30" dir="rtl">
                                                عليه آجل سابق {priorDebt.toLocaleString('en-US')} د.ع
                                            </span>
                                        )}
                                        {accounted && owedShown > 0 && !o.contract_id && (
                                            <span className="shrink-0 text-xs font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30">
                                                آجل {owedShown.toLocaleString('en-US')} د.ع
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2 min-w-[140px] flex-1">
                                        <Car size={16} className="text-rose-400 shrink-0" />
                                        <span className="text-sm text-muted-foreground truncate">{o.order_type === 'sale' ? 'بيع منتج' : `${v?.make || ''} ${v?.model || ''}`}</span>
                                    </div>
                                    <div className="text-left shrink-0">
                                        <div className="text-xs text-muted-foreground">المبلغ المستحق</div>
                                        <div className="font-black text-emerald-500">{!accounted && (discountError || net < 0) ? '—' : `${(accounted ? grand - num(p.discount) : net).toLocaleString('en-US')} د.ع`}</div>
                                    </div>
                                    <button onClick={() => setExpanded(open ? null : o.id)} className="px-3 py-2 rounded-xl bg-muted hover:bg-muted/70 text-sm font-bold flex items-center gap-1 border border-border">
                                        <Receipt size={15} /> تفاصيل الفاتورة {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                    </button>
                                    {!can('audit.exclude') ? null : isAuditExcluded(o) ? (
                                        <button onClick={() => restoreToAudit(o)} disabled={savingId === o.id} title="استرجاع إلى المحاسبة" className="px-3 py-2 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500 hover:text-white transition-all disabled:opacity-60 text-sm font-bold flex items-center gap-1">
                                            <RotateCcw size={14} /> استرجاع
                                        </button>
                                    ) : (
                                        <button onClick={() => removeFromAudit(o)} disabled={savingId === o.id} title="حذف من المحاسبة" className="p-2 rounded-xl bg-rose-500/10 text-rose-400 border border-rose-500/20 hover:bg-rose-500 hover:text-white transition-all disabled:opacity-60">
                                            <Trash2 size={15} />
                                        </button>
                                    )}
                                </div>

                                {/* Expanded invoice details + accounting */}
                                {open && (
                                    <div className="border-t border-border p-4 space-y-4 bg-background/40">
                                        {/* Line items */}
                                        <div className="space-y-1.5">
                                            <h4 className="text-xs font-bold text-muted-foreground mb-2">الخدمات المنفّذة</h4>
                                            {lines.length === 0 && <div className="text-xs text-muted-foreground">لا توجد خدمات مسجّلة.</div>}
                                            {lines.map((l, i) => (
                                                <div key={i} className="flex items-center justify-between text-sm py-1 border-b border-border/40">
                                                    <span className="flex items-center gap-2">
                                                        {l.label}
                                                        {l.added && <span className="text-xs bg-amber-500/15 text-amber-400 border border-amber-500/30 rounded px-1.5 py-0.5 flex items-center gap-1"><Plus size={10} /> أُضيفت أثناء العمل</span>}
                                                        {l.note && <span className="text-xs text-muted-foreground">({l.note})</span>}
                                                    </span>
                                                    <span className="font-mono text-muted-foreground">{l.price.toLocaleString('en-US')} د.ع</span>
                                                </div>
                                            ))}
                                        </div>

                                        {/* Accounting */}
                                        <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                                            <div className="flex items-center justify-between text-sm">
                                                <span className="text-muted-foreground">المجموع الكلي</span>
                                                <span className="font-black text-blue-400">{grand.toLocaleString('en-US')} د.ع</span>
                                            </div>
                                            {accounted ? (
                                                <>
                                                    <Row label={o.order_type === 'sale' ? 'وقت البيع' : 'وقت المحاسبة'} value={fmtDateTime(o.order_type === 'sale' ? o.created_at : (p.accountedAt || o.completed_at))} />
                                                    <Row label="الخصم" value={`${num(p.discount).toLocaleString('en-US')} د.ع`} />
                                                    <Row label="الواصل" value={`${num(p.amountReceived).toLocaleString('en-US')} د.ع`} />
                                                    {!o.contract_id && owedShown > 0 && <Row label="آجل على الزبون" value={`${owedShown.toLocaleString('en-US')} د.ع`} />}
                                                    <Row label="الصافي" value={`${(grand - num(p.discount)).toLocaleString('en-US')} د.ع`} strong />
                                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-border/40">
                                                        <div className="flex items-center gap-2 text-emerald-400 text-sm font-bold"><CheckCircle2 size={16} /> تمت المحاسبة والإغلاق</div>
                                                        <button
                                                            onClick={() => printReport(o.id, 'short')}
                                                            className="px-3.5 py-1.5 bg-blue-600/10 hover:bg-blue-600 hover:text-white text-blue-400 rounded-xl text-xs font-bold transition-all border border-blue-500/20 flex items-center justify-center gap-1.5"
                                                        >
                                                            <Printer size={13} /> طباعة ورقة العمل
                                                        </button>
                                                    </div>
                                                </>
                                            ) : (
                                                <>
                                                    {recDiscount > 0 && <Row label="خصم الاستقبال" value={`${recDiscount.toLocaleString('en-US')} د.ع`} />}
                                                    {creditAllowed(o) && (
                                                        <div className="space-y-2">
                                                            <div className="text-xs text-muted-foreground">طريقة السداد</div>
                                                            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="طريقة السداد">
                                                                {PAY_MODES.map(m => {
                                                                    const blocked = m.key !== 'cash' && !cid;
                                                                    const on = mode === m.key;
                                                                    return (
                                                                        <button key={m.key} type="button" role="radio" aria-checked={on} disabled={blocked}
                                                                            title={blocked ? 'الأمر بدون زبون: الآجل ما ينفع' : undefined}
                                                                            onClick={() => { setInput(o.id, 'mode', m.key); if (m.key === 'partial' && mode !== 'partial') setInput(o.id, 'received', ''); }}
                                                                            className={`py-2 rounded-xl text-sm font-bold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${on ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-muted/50 border-border text-muted-foreground hover:bg-muted'}`}>
                                                                            {m.label}
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                            {!cid && <p className="text-xs text-muted-foreground">الأمر بدون زبون، فالآجل والدفعة الجزئية ما ينسمحون.</p>}
                                                            {priorDebt > 0 && (
                                                                <p role="status" className="text-xs font-bold text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                                                                    عليه آجل سابق {priorDebt.toLocaleString('en-US')} د.ع
                                                                </p>
                                                            )}
                                                        </div>
                                                    )}
                                                    <div className="grid grid-cols-2 gap-3">
                                                        <div>
                                                            <label className="text-xs text-muted-foreground block mb-1">{recDiscount > 0 ? 'خصم إضافي (د.ع)' : 'الخصم (د.ع)'}</label>
                                                            <input inputMode="numeric" dir="ltr" value={withCommas(inp.discount)} onChange={e => setInput(o.id, 'discount', digitsOnly(e.target.value))} placeholder="0" className="w-full bg-muted/50 border border-border rounded-xl p-2.5 text-sm text-right focus:outline-none focus:border-amber-500 font-bold" />
                                                        </div>
                                                        <div>
                                                            <label className="text-xs text-muted-foreground block mb-1">{mode === 'partial' ? 'المبلغ المستلم (د.ع)' : 'المبلغ الواصل (د.ع)'}</label>
                                                            {mode === 'credit' ? (
                                                                <div className="w-full bg-muted/30 border border-border rounded-xl p-2.5 text-sm text-right font-bold text-muted-foreground" dir="ltr">0</div>
                                                            ) : (
                                                            <input inputMode="numeric" dir="ltr" value={withCommas(inp.received)} onChange={e => setInput(o.id, 'received', digitsOnly(e.target.value))} placeholder={mode === 'partial' ? "المبلغ المستلم" : o.contract_id || discountError || net < 0 ? "0" : withCommas(net)} className="w-full bg-muted/50 border border-border rounded-xl p-2.5 text-sm text-right focus:outline-none focus:border-emerald-500 font-bold" />
                                                            )}
                                                        </div>
                                                    </div>
                                                    {o.contract_id && (
                                                        <p className="text-xs text-amber-400 leading-relaxed">
                                                            فاتورة آجلة على عقد {o.contract?.name || ""}: تُغلق بصفر واصل ويُضاف صافيها إلى رصيد العقد. اكتب مبلغاً فقط إذا دُفع شيء الآن.
                                                        </p>
                                                    )}
                                                    {discountError && <p role="alert" className="text-xs font-bold text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">{discountError}</p>}
                                                    {!discountError && discountCap !== null && discountRoom !== null && <p className="text-xs text-muted-foreground">أعلى خصم مسموح لحسابك: {discountCap}% — يمكنك إضافة {discountRoom.toLocaleString('en-US')} د.ع{recDiscount > 0 ? ` (بعد خصم الاستقبال ${recDiscount.toLocaleString('en-US')})` : ''}</p>}
                                                    <div className="flex items-center justify-between text-sm pt-1 border-t border-border/60">
                                                        <span className="text-muted-foreground">الصافي بعد الخصم</span>
                                                        <span className={`font-bold ${net < 0 ? 'text-rose-400' : 'text-foreground'}`}>{discountError ? '—' : `${net.toLocaleString('en-US')} د.ع`}</span>
                                                    </div>
                                                    {mode !== 'cash' && !discountError && net > 0 && (() => {
                                                        const rec = mode === 'credit' ? 0 : num(inp.received);
                                                        const bad = mode === 'partial' && (rec <= 0 || rec >= net);
                                                        return (
                                                            <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs space-y-1">
                                                                <div className="flex justify-between"><span className="text-muted-foreground">الواصل الآن</span><span className="font-bold" dir="ltr">{rec.toLocaleString('en-US')} د.ع</span></div>
                                                                <div className="flex justify-between"><span className="text-muted-foreground">يصير آجل على الزبون</span><span className="font-black text-amber-400" dir="ltr">{bad ? '—' : `${(net - rec).toLocaleString('en-US')} د.ع`}</span></div>
                                                                {bad && <p className="text-rose-400 font-bold">المبلغ المستلم لازم يكون أكبر من صفر وأقل من الصافي.</p>}
                                                                {priorDebt > 0 && !bad && <div className="flex justify-between"><span className="text-muted-foreground">رصيده بعد الإغلاق</span><span className="font-bold" dir="ltr">{(priorDebt + net - rec).toLocaleString('en-US')} د.ع</span></div>}
                                                            </div>
                                                        );
                                                    })()}
                                                    {can('audit.close') ? (
                                                    <button disabled={savingId === o.id || !!discountError || partialBad} onClick={() => closeAccounting(o)} className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                                                        {savingId === o.id ? <Loader2 className="animate-spin" size={16} /> : <CheckCircle2 size={16} />} إغلاق ومحاسبة الفاتورة
                                                    </button>
                                                    ) : <p className="text-xs text-muted-foreground text-center">إغلاق الفاتورة يحتاج صلاحية «يغلق ويحاسب الفاتورة».</p>}
                                                </>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>

        {/* ── Daily closing report (print only) ── */}
        <div className="hidden print:block text-black bg-white p-6" dir="rtl" style={{ fontFamily: "'IBM Plex Sans Arabic', sans-serif" }}>
            {(() => {
                const rows = closedOrders.filter(o => !isAuditExcluded(o));
                const branchName = selectedBranchId ? (branches.find(b => b.id === selectedBranchId)?.name || '') : 'كل الفروع';
                const [yy, mm, dd] = selectedDate.split('-');
                return (
                    <>
                        <div className="flex items-center justify-between border-b-2 border-black pb-3 mb-4">
                            <div>
                                <h1 className="text-xl font-black">هندسة السيارات — تقرير الإغلاق اليومي</h1>
                                <p className="text-xs mt-1">الفرع: {branchName}</p>
                            </div>
                            <div className="text-left text-xs">
                                <p>تاريخ المحاسبة: <b>{dd}/{mm}/{yy}</b></p>
                                <p>عدد الفواتير: <b>{rows.length}</b></p>
                            </div>
                        </div>
                        <table className="w-full text-right border-collapse text-xs">
                            <thead>
                                <tr className="bg-gray-200">
                                    <th className="p-1.5 border border-gray-500">#</th>
                                    <th className="p-1.5 border border-gray-500">الوقت</th>
                                    <th className="p-1.5 border border-gray-500">الزبون</th>
                                    <th className="p-1.5 border border-gray-500">السيارة</th>
                                    <th className="p-1.5 border border-gray-500">المجموع</th>
                                    <th className="p-1.5 border border-gray-500">الخصم</th>
                                    <th className="p-1.5 border border-gray-500">الواصل</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map(o => {
                                    const v = vehicleOf(o); const c = clientOf(o); const p = pricingOf(o);
                                    const g = num(p.grandTotal ?? o.total_price);
                                    const disc = num(p.discount);
                                    const rec = num(p.amountReceived ?? (o.order_type === 'sale' ? o.total_price : 0));
                                    const stamp = o.order_type === 'sale' ? o.created_at : (p.accountedAt || o.completed_at);
                                    return (
                                        <tr key={o.id}>
                                            <td className="p-1.5 border border-gray-500 font-bold">#{o.report_number}</td>
                                            <td className="p-1.5 border border-gray-500" dir="ltr">{fmtDateTime(stamp).split(' ').slice(1).join(' ')}</td>
                                            <td className="p-1.5 border border-gray-500">{c?.name || (o.order_type === 'sale' ? 'عميل نقدي' : '—')}</td>
                                            <td className="p-1.5 border border-gray-500">{o.order_type === 'sale' ? 'بيع منتج' : `${v?.make || ''} ${v?.model || ''}`.trim()}</td>
                                            <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{g.toLocaleString('en-US')}</td>
                                            <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{disc.toLocaleString('en-US')}</td>
                                            <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{rec.toLocaleString('en-US')}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                            <tfoot>
                                <tr className="bg-gray-200 font-black">
                                    <td className="p-1.5 border border-gray-500" colSpan={4}>المجموع الكلي لليوم</td>
                                    <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{summary.grand.toLocaleString('en-US')}</td>
                                    <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{summary.discount.toLocaleString('en-US')}</td>
                                    <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{summary.received.toLocaleString('en-US')}</td>
                                </tr>
                            </tfoot>
                        </table>
                        {dayPayments.length > 0 && (
                            <>
                                <h2 className="text-sm font-black mt-5 mb-2">تسديدات الآجل المستلمة باليوم</h2>
                                <table className="w-full text-right border-collapse text-xs">
                                    <thead>
                                        <tr className="bg-gray-200">
                                            <th className="p-1.5 border border-gray-500">الوقت</th>
                                            <th className="p-1.5 border border-gray-500">الزبون</th>
                                            <th className="p-1.5 border border-gray-500">الطريقة</th>
                                            <th className="p-1.5 border border-gray-500">المبلغ</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {dayPayments.map(x => (
                                            <tr key={x.id}>
                                                <td className="p-1.5 border border-gray-500" dir="ltr">{fmtDateTime(x.entry_at).split(' ').slice(1).join(' ')}</td>
                                                <td className="p-1.5 border border-gray-500">{x.client?.name || '—'}</td>
                                                <td className="p-1.5 border border-gray-500">{METHOD_AR[x.method] || x.method}</td>
                                                <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{x.amount.toLocaleString('en-US')}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                    <tfoot>
                                        <tr className="bg-gray-200 font-black">
                                            <td className="p-1.5 border border-gray-500" colSpan={3}>مجموع التسديدات</td>
                                            <td className="p-1.5 border border-gray-500 text-center" dir="ltr">{summary.repaid.toLocaleString('en-US')}</td>
                                        </tr>
                                    </tfoot>
                                </table>
                            </>
                        )}
                        <p className="mt-4 text-sm font-black">دخل اليوم (الواصل من الفواتير + تسديدات الآجل): <span dir="ltr">{summary.income.toLocaleString('en-US')}</span> د.ع</p>
                        <div className="flex justify-between mt-10 text-xs font-bold">
                            <div>توقيع المحاسب: ______________________</div>
                            <div>توقيع الإدارة: ______________________</div>
                        </div>
                    </>
                );
            })()}
        </div>
        </div>
    );
}

function SummaryCard({ icon, label, value, color, hint }: { icon: React.ReactNode; label: string; value: number; color: string; hint?: string }) {
    return <StatTile icon={icon} tone={`${color} bg-muted/40`} title={label} valueClass={color} hint={hint}
        value={<>{value.toLocaleString('en-US')} <span className="text-sm">د.ع</span></>} />;
}

// How long a finished invoice has waited for the accountant: green today, amber from one day, red from three.
function WaitAge({ iso }: { iso?: string | null }) {
    if (!iso) return null;
    const hours = Math.max(0, (Date.now() - new Date(iso).getTime()) / 36e5);
    const days = Math.floor(hours / 24);
    const text = days === 0 ? (hours < 1 ? "أقل من ساعة" : `منذ ${Math.floor(hours)} ساعة`) : days === 1 ? "منذ يوم" : days === 2 ? "منذ يومين" : days <= 10 ? `منذ ${days} أيام` : `منذ ${days} يوماً`;
    const cls = days >= 3 ? "bg-rose-500/15 text-rose-400 border-rose-500/30" : days >= 1 ? "bg-amber-500/15 text-amber-400 border-amber-500/30" : "bg-emerald-500/10 text-emerald-400 border-emerald-500/30";
    return <span className={`text-xs font-bold text-center rounded-full px-2 py-0.5 border whitespace-nowrap ${cls}`} title="مدة الانتظار بدون محاسبة">{text}</span>;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
    return (
        <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{label}</span>
            <span className={strong ? "font-black text-foreground" : "font-mono text-muted-foreground"}>{value}</span>
        </div>
    );
}
