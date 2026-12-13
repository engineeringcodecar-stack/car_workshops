// «الآجل»: what an ordinary client owes and pays back (supabase/migrations/20261241_client_credit.sql).
// The ledger (client_ledger) is read-only from the browser: invoices come from the audit (a trigger on
// the accounted invoice), payments / voids / settlements go through the database functions below.
// Before the migration is applied every call here fails quietly and the credit screens stay off.
import { supabase } from "@/lib/supabase";
import { attendanceMissing, dbMessage, enNum, rpc } from "@/lib/attendance";

export type CreditKind = "invoice" | "payment" | "adjustment";
export type CreditMethod = "cash" | "card" | "transfer";

export type LedgerEntry = {
    id: string; kind: CreditKind; amount: number; method: CreditMethod | null; note: string | null;
    entry_at: string; branch_id: string | null; branch: string | null;
    report_id: string | null; report_number: number | null;
    created_by: string | null; voided_at: string | null; void_reason: string | null; voided_by: string | null;
    running: number;
};
export type OpenDebt = { entry_id: string; kind: CreditKind; report_id: string | null; report_number: number | null; entry_at: string; amount: number; remaining: number };
export type ClientAccount = { client_id: string; balance: number; entries: LedgerEntry[]; open: OpenDebt[] };

export type Bucket = "0-30" | "31-60" | "60+";
export type OverviewRow = { client_id: string; name: string; phone: string | null; balance: number; oldest: string | null; age_days: number; bucket: Bucket };
export type CreditOverview = { rows: OverviewRow[]; total: number; clients: number; buckets: Record<Bucket, number> };

export const METHOD_AR: Record<CreditMethod, string> = { cash: "نقد", card: "بطاقة", transfer: "تحويل" };
export const KIND_AR: Record<CreditKind, string> = { invoice: "فاتورة آجل", payment: "دفعة", adjustment: "تسوية" };
export const BUCKET_AR: Record<Bucket, string> = { "0-30": "0 - 30 يوم", "31-60": "31 - 60 يوم", "60+": "أكثر من 60 يوم" };

/** 150,000 د.ع (digits 0-9). */
export const iqd = (n: number | null | undefined) => `${enNum(Number(n) || 0)} د.ع`;

/** dd/mm/yyyy in Baghdad time. */
export const dmyBaghdad = (iso: string | null | undefined) => {
    if (!iso) return "—";
    const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Baghdad", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(new Date(iso));
    const g = (t: string) => p.find(x => x.type === t)?.value || "";
    return `${g("day")}/${g("month")}/${g("year")}`;
};
export const dmyhmBaghdad = (iso: string | null | undefined) => {
    if (!iso) return "—";
    const t = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Baghdad", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
    return `${dmyBaghdad(iso)} ${t}`;
};

type Res<T> = { data: T | null; error: string | null; missing: boolean };
async function call<T>(fn: string, args: Record<string, unknown>): Promise<Res<T>> {
    const r = await rpc(fn, args);
    if (r.error) return { data: null, error: dbMessage(r.error), missing: attendanceMissing(r.error, r.status) };
    return { data: r.data as T, error: null, missing: false };
}

export const creditOverview = (branchId: string | null) => call<CreditOverview>("credit_overview", { p_branch_id: branchId || null });
export const clientAccount = (clientId: string) => call<ClientAccount>("client_balance", { p_client_id: clientId });
export const addPayment = (clientId: string, amount: number, method: CreditMethod, branchId: string | null, note: string) =>
    call<{ entry: LedgerEntry; balance_before: number; balance_after: number }>("client_payment_add",
        { p_client_id: clientId, p_amount: amount, p_method: method, p_branch_id: branchId || null, p_note: note || null });
export const voidEntry = (entryId: string, reason: string) => call<{ balance: number }>("client_ledger_void", { p_entry_id: entryId, p_reason: reason });
export const addAdjustment = (clientId: string, amount: number, note: string) => call<{ balance: number }>("client_adjustment_add", { p_client_id: clientId, p_amount: amount, p_note: note });

/** Balances of a few clients ({ id: balance }, only the non-zero ones). null when credit is not set up yet. */
export async function clientBalances(ids: (string | null | undefined)[]): Promise<Record<string, number> | null> {
    const list = [...new Set(ids.filter(Boolean) as string[])];
    if (list.length === 0) return {};
    const r = await call<Record<string, number>>("client_balances", { p_client_ids: list });
    if (r.error) return null;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(r.data || {})) out[k] = Number(v) || 0;
    return out;
}

/** Client payments received in [fromIso, toIso] (income on the day they are received). */
export async function paymentsBetween(fromIso: string, toIso: string, branchId: string | null) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- client_ledger is newer than the generated types
    let q = (supabase as any).from("client_ledger")
        .select("id, amount, method, entry_at, note, branch_id, client:clients(name)")
        .eq("kind", "payment").is("voided_at", null)
        .gte("entry_at", fromIso).lte("entry_at", toIso)
        .order("entry_at", { ascending: false });
    if (branchId) q = q.eq("branch_id", branchId);
    const { data, error } = await q;
    if (error) return [] as { id: string; amount: number; method: CreditMethod; entry_at: string; note: string | null; branch_id: string | null; client: { name: string } | null }[];
    // A payment is stored negative; the income is its size.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (data || []).map((r: any) => ({ ...r, amount: Math.abs(Number(r.amount) || 0) }));
}

/** Money the client paid onto invoices that were later voided and not replaced (the work order
 *  has no live credit line any more): the payments are FIFO-allocated as they happened, a voided
 *  invoice taking payments only until it was voided. One row per such work order. */
export function paidOnVoidedInvoices(entries: LedgerEntry[]): { report_id: string; report_number: number | null; paid: number }[] {
    type Debt = { e: LedgerEntry; left: number; paid: number; until: number };
    const t = (iso: string | null) => (iso ? new Date(iso).getTime() : Infinity);
    const debts: Debt[] = entries
        .filter(e => e.amount > 0 && e.kind !== "payment")
        .map(e => ({ e, left: e.amount, paid: 0, until: t(e.voided_at) }))
        .sort((a, b) => t(a.e.entry_at) - t(b.e.entry_at));
    const credits = entries
        .filter(e => e.amount < 0 && !e.voided_at)
        .sort((a, b) => t(a.entry_at) - t(b.entry_at));
    for (const c of credits) {
        let amt = -c.amount;
        const at = t(c.entry_at);
        for (const d of debts) {
            if (amt <= 0) break;
            if (t(d.e.entry_at) > at || d.until <= at || d.left <= 0) continue;
            const x = Math.min(amt, d.left);
            d.left -= x; d.paid += x; amt -= x;
        }
    }
    const live = new Set(entries.filter(e => e.kind === "invoice" && !e.voided_at && e.report_id).map(e => e.report_id));
    const out = new Map<string, { report_id: string; report_number: number | null; paid: number }>();
    for (const d of debts) {
        const r = d.e.report_id;
        if (d.e.kind !== "invoice" || !d.e.voided_at || !r || live.has(r) || d.paid <= 0) continue;
        const row = out.get(r) || { report_id: r, report_number: d.e.report_number, paid: 0 };
        row.paid += d.paid;
        out.set(r, row);
    }
    return [...out.values()];
}
