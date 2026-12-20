"use client";

// One item, opened from anywhere on «المخزن الموحد»: its stock in every branch, prices and margin,
// supplier, sales month by month (a year), what to do with it, its alerts, and its movements
// (inventory_transactions: opening stock, sales, returns, edits).
import { useEffect, useMemo, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, History, Loader2, Pencil, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { ALERTS, DECISIONS, marginOf, type Decision, type ItemAlert, type RuleItem } from "./itemRules";

const en = (n: number) => Math.round(n).toLocaleString("en-US");
const DAY = 86_400_000;

export type DetailItem = RuleItem & {
    item_code: string; murabba_id: string | null; category: string | null; store: string | null; location: string | null;
    base_unit: string | null; unit1: string | null; created_at: string | null; notes: string | null;
};
type Movement = { id: string; transaction_type: string; quantity_changed: number; quantity_before: number; quantity_after: number; user_name: string | null; created_at: string };

export function ItemDetails({ item, rows, siblings, lines, now, stockOf, branchName, category, period, sold, profit, cover, decision, order, alerts, canSell, canCost, canEdit, onEdit, onClose }: {
    item: DetailItem;
    /** The rows the figures are for: the branch opened, or every branch in «كل الفروع». */
    rows: DetailItem[];
    /** The item in every branch it is in, for «بالفروع». */
    siblings: DetailItem[];
    /** Sales buckets of the rows shown (stock units). */
    lines: { t: number; q: number; rev: number }[];
    /** «Now» as the page read the sales (rendering stays pure). */
    now: number;
    stockOf: (i: DetailItem) => string;
    branchName: (i: DetailItem) => string;
    category: string;
    period: number;
    sold: { qty: number; rev: number; last: string | null };
    profit: { profit: number; rev: number } | null;
    cover: number | null;
    decision: Decision;
    order: number;
    alerts: ItemAlert[];
    canSell: boolean; canCost: boolean; canEdit: boolean;
    onEdit: (i: DetailItem) => void;
    onClose: () => void;
}) {
    const unit = item.base_unit || item.unit1 || "قطعة";
    const ids = useMemo(() => rows.map(r => r.id), [rows]);
    const [moves, setMoves] = useState<Movement[] | null>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    useEffect(() => {
        let gone = false;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_transactions is not in the generated types
        (supabase as any).from("inventory_transactions")
            .select("id,transaction_type,quantity_changed,quantity_before,quantity_after,user_name,created_at,inventory_id")
            .in("inventory_id", ids).order("created_at", { ascending: false }).limit(80)
            .then(({ data }: { data: Movement[] | null }) => { if (!gone) setMoves(data || []); });
        return () => { gone = true; };
    }, [ids]);

    // Twelve months, oldest first, from the sales buckets.
    const months = useMemo(() => {
        const today = new Date(now || 0);
        const list = Array.from({ length: 12 }, (_, k) => {
            const d = new Date(today.getFullYear(), today.getMonth() - 11 + k, 1);
            return { key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleDateString("ar-IQ", { month: "short" }), q: 0, rev: 0 };
        });
        const at = new Map(list.map((m, i) => [m.key, i]));
        for (const l of lines) {
            const d = new Date(l.t);
            const i = at.get(`${d.getFullYear()}-${d.getMonth()}`);
            if (i !== undefined) { list[i].q += l.q; list[i].rev += l.rev; }
        }
        return list;
    }, [lines, now]);
    const peak = Math.max(1, ...months.map(m => m.q));
    const total12 = months.reduce((s, m) => s + m.q, 0);
    const margin = canSell && canCost ? marginOf(item) : null;
    const age = item.created_at && now ? (now - new Date(item.created_at).getTime()) / DAY : null;

    const tile = (title: string, value: string, hint?: string, tone = "") => (
        <div className="rounded-2xl border border-border bg-background/50 p-3 min-w-0">
            <div className="text-[11px] text-muted-foreground">{title}</div>
            <div className={`text-base font-black tabular-nums truncate ${tone}`}>{value}</div>
            {hint && <div className="text-[11px] text-muted-foreground truncate">{hint}</div>}
        </div>
    );

    return (
        <div className="fixed inset-0 z-[150] flex" dir="rtl">
            <button type="button" aria-label="إغلاق" onClick={onClose} className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
            <aside className="relative mr-0 ml-auto h-full w-full max-w-xl bg-background border-l border-border shadow-2xl overflow-y-auto">
                <header className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border p-4 flex items-start gap-3">
                    <div className="flex-1 min-w-0">
                        <h2 className="text-lg font-bold leading-snug">{item.name}</h2>
                        <p className="text-xs text-muted-foreground mt-1">{[item.murabba_id || item.item_code, category, item.category, item.supplier].filter(Boolean).join(" · ")}</p>
                        <span className={`inline-flex mt-2 px-2 py-1 rounded-lg border text-xs font-bold ${DECISIONS[decision].tone}`}>
                            {DECISIONS[decision].label}{decision === "buy" && order ? ` — ${en(order)} ${unit}` : ""}
                        </span>
                    </div>
                    {canEdit && rows.length === 1 && <button type="button" onClick={() => onEdit(item)} className="p-2 rounded-xl border border-border hover:bg-muted" title="تعديل المادة" aria-label="تعديل المادة"><Pencil size={16} /></button>}
                    <button type="button" onClick={onClose} className="p-2 rounded-xl border border-border hover:bg-muted" aria-label="إغلاق"><X size={16} /></button>
                </header>

                <div className="p-4 space-y-4">
                    <div className="grid grid-cols-2 gap-2.5">
                        {tile("الرصيد", rows.length > 1 ? `${en(rows.reduce((s, r) => s + Number(r.quantity || 0), 0))} ${unit}` : stockOf(item), rows.length > 1 ? `${rows.length} فروع` : branchName(item))}
                        {tile(`انباع آخر ${period} يوم`, sold.qty ? `${en(sold.qty)} ${unit}` : "ما انباع", sold.last ? `آخر بيع ${new Date(sold.last).toLocaleDateString("en-GB")}` : undefined, sold.qty ? "text-emerald-400" : "text-sky-400")}
                        {tile("شكد تكفي", cover !== null ? (cover >= 365 ? "+سنة" : `${en(Math.max(1, cover))} يوم`) : "—", "بسرعة البيع الحالية", cover !== null && cover < 14 ? "text-rose-400" : "")}
                        {profit ? tile(`الربح (${period} يوم)`, `${en(profit.profit)} د.ع`, profit.rev ? `هامش فعلي ${Math.round(profit.profit / profit.rev * 100)}%` : undefined, "text-amber-400")
                            : tile("عمر المادة", age === null ? "—" : age >= 365 ? `${(age / 365).toFixed(1)} سنة` : `${en(age)} يوم`)}
                    </div>

                    {alerts.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {alerts.map(a => <span key={a.kind} className={`px-2 py-1 rounded-lg border text-xs font-bold ${ALERTS[a.kind].tone}`} title={ALERTS[a.kind].hint}>{ALERTS[a.kind].label}: {a.text}</span>)}
                        </div>
                    )}

                    <section className="rounded-2xl border border-border p-3">
                        <h3 className="text-sm font-bold mb-3 flex items-center justify-between">المبيعات شهر بشهر <span className="text-xs text-muted-foreground font-normal">سنة: {en(total12)} {unit}</span></h3>
                        <div className="flex items-end gap-1 h-28" role="img" aria-label="مبيعات آخر 12 شهر">
                            {months.map(m => (
                                <div key={m.key} className="flex-1 flex flex-col items-center gap-1 min-w-0 h-full justify-end" title={`${m.label}: ${en(m.q)} ${unit}${canSell && m.rev ? ` • ${en(m.rev)} د.ع` : ""}`}>
                                    <span className="text-[9px] text-muted-foreground tabular-nums">{m.q ? en(m.q) : ""}</span>
                                    <div className={`w-full rounded-t ${m.q ? "bg-emerald-500/70" : "bg-muted"}`} style={{ height: `${m.q ? Math.max(6, m.q / peak * 80) : 3}%` }} />
                                    <span className="text-[9px] text-muted-foreground truncate w-full text-center">{m.label}</span>
                                </div>
                            ))}
                        </div>
                    </section>

                    <section className="rounded-2xl border border-border p-3">
                        <h3 className="text-sm font-bold mb-2">بالفروع</h3>
                        <table className="w-full text-sm text-right">
                            <tbody>
                                {siblings.map(r => (
                                    <tr key={r.id} className={`border-t border-border/60 first:border-0 ${rows.some(x => x.id === r.id) ? "" : "opacity-70"}`}>
                                        <td className="py-1.5">{branchName(r)}</td>
                                        <td className={`py-1.5 font-bold ${Number(r.quantity) <= 0 ? "text-rose-400" : ""}`}>{Number(r.quantity) <= 0 ? "نافد" : stockOf(r)}</td>
                                        <td className="py-1.5 text-xs text-muted-foreground">{[r.store, r.location].filter(Boolean).join(" • ") || "—"}</td>
                                        {canEdit && (rows.length > 1 || siblings.length > 1) && <td className="py-1.5 w-8"><button type="button" onClick={() => onEdit(r)} className="p-1.5 rounded-lg border border-border" aria-label={`تعديل ${branchName(r)}`}><Pencil size={13} /></button></td>}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </section>

                    {(canSell || canCost) && (
                        <section className="rounded-2xl border border-border p-3 grid grid-cols-3 gap-2 text-center">
                            {canSell && <div><div className="text-[11px] text-muted-foreground">سعر البيع</div><div className="font-bold tabular-nums">{item.sell_price ? `${en(Number(item.sell_price))} د.ع` : "—"}</div></div>}
                            {canCost && <div><div className="text-[11px] text-muted-foreground">سعر الشراء</div><div className="font-bold tabular-nums">{item.purchase_price ? (item.purchase_currency === "USD" ? `$${Number(item.purchase_price).toLocaleString("en-US")}` : `${en(Number(item.purchase_price))} د.ع`) : "—"}</div></div>}
                            {margin !== null && <div><div className="text-[11px] text-muted-foreground">الهامش</div><div className={`font-bold tabular-nums ${margin < 0.1 ? "text-rose-400" : margin > 0.75 ? "text-violet-300" : "text-emerald-400"}`}>{Math.round(margin * 100)}%</div></div>}
                        </section>
                    )}

                    <section className="rounded-2xl border border-border p-3">
                        <h3 className="text-sm font-bold mb-2 flex items-center gap-2"><History size={15} /> الحركات</h3>
                        {moves === null ? <div className="py-6 text-center text-sm text-muted-foreground"><Loader2 className="animate-spin inline ml-2" size={16} />جارٍ التحميل...</div>
                            : moves.length === 0 ? <p className="text-sm text-muted-foreground py-4 text-center">ماكو حركات مسجلة بالنظام الجديد.</p>
                            : <ul className="divide-y divide-border/60">
                                {moves.map(m => {
                                    const up = Number(m.quantity_changed) > 0;
                                    return (
                                        <li key={m.id} className="py-2 flex items-center gap-2.5 text-sm">
                                            <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${up ? "bg-emerald-500/10 text-emerald-400" : "bg-rose-500/10 text-rose-400"}`}>{up ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}</span>
                                            <div className="flex-1 min-w-0">
                                                <div className="font-bold truncate">{m.transaction_type}</div>
                                                <div className="text-[11px] text-muted-foreground truncate">{new Date(m.created_at).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}{m.user_name ? ` • ${m.user_name}` : ""}{rows.length > 1 ? ` • ${branchName(rows.find(r => r.id === (m as Movement & { inventory_id?: string }).inventory_id) || item)}` : ""}</div>
                                            </div>
                                            <div className="text-left shrink-0">
                                                <div className={`font-black tabular-nums ${up ? "text-emerald-400" : "text-rose-400"}`} dir="ltr">{up ? "+" : ""}{m.quantity_changed}</div>
                                                <div className="text-[10px] text-muted-foreground tabular-nums" dir="ltr">{m.quantity_before} → {m.quantity_after}</div>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>}
                        <p className="text-[11px] text-muted-foreground mt-2">الحركات تبدأ من تشغيل النظام الجديد (12/2026). المبيعات القديمة داخلة بالرسم فوق.</p>
                    </section>
                </div>
            </aside>
        </div>
    );
}
