"use client";

// «الحساب» of one client (الآجل): balance, every ledger line with its running balance, the
// invoices still open after FIFO, and — for whoever closes invoices — «تسجيل دفعة» with a
// printable receipt. Voiding a line and a manual settlement are Owner / Admin only (the
// database checks the same in client_ledger_void / client_adjustment_add).
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, HandCoins, Printer, Ban, Scale, Wallet, FileText } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { useCan } from "@/lib/useCan";
import { Modal } from "@/components/shared/Modal";
import { StatTile } from "@/components/shared/StatTile";
import { showError, showSuccess } from "@/lib/alerts";
import { withCommas, digitsOnly } from "@/lib/format";
import {
    addAdjustment, addPayment, clientAccount, voidEntry, iqd, dmyhmBaghdad, dmyBaghdad, paidOnVoidedInvoices,
    KIND_AR, METHOD_AR, type ClientAccount as Account, type CreditMethod, type LedgerEntry,
} from "@/lib/credit";

type Receipt = { client: string; phone: string | null; amount: number; method: CreditMethod; before: number; after: number; at: string; employee: string; note: string };

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

function printReceipt(r: Receipt) {
    const w = window.open("", "_blank", "width=420,height=640");
    if (!w) { showError("الطباعة", "المتصفح منع نافذة الطباعة. اسمح بالنوافذ المنبثقة وحاول مرة ثانية."); return; }
    const row = (k: string, v: string) => `<tr><td>${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`;
    w.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>وصل استلام دفعة</title>
<style>body{font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;margin:0;padding:18px;color:#000}
h1{font-size:18px;margin:0 0 4px;text-align:center}p.s{margin:0 0 12px;text-align:center;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:13px}td{padding:7px 4px;border-bottom:1px dashed #999}
td:last-child{text-align:left}.big td{font-size:16px}.sig{margin-top:36px;display:flex;justify-content:space-between;font-size:12px}</style></head>
<body><h1>هندسة السيارات</h1><p class="s">وصل استلام دفعة آجل</p><table>
${row("الزبون", r.client)}${r.phone ? row("الهاتف", r.phone) : ""}
<tr class="big"><td>المبلغ المستلم</td><td><b>${esc(iqd(r.amount))}</b></td></tr>
${row("طريقة الدفع", METHOD_AR[r.method])}${row("الرصيد قبل", iqd(r.before))}${row("الرصيد بعد", iqd(r.after))}
${row("التاريخ", dmyhmBaghdad(r.at))}${row("الموظف", r.employee)}${r.note ? row("ملاحظة", r.note) : ""}
</table><div class="sig"><span>توقيع المستلم: __________</span><span>توقيع الزبون: __________</span></div>
<script>window.onload=function(){window.print();}</script></body></html>`);
    w.document.close();
}

export function ClientAccount({ clientId, clientName, clientPhone }: { clientId: string; clientName: string; clientPhone?: string | null }) {
    const { employeeRole, employeeBranchId, employeeName } = useAuth();
    const can = useCan();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const canPay = can("audit.close");

    const [acc, setAcc] = useState<Account | null>(null);
    const [state, setState] = useState<"loading" | "ok" | "missing" | "denied">("loading");
    const [err, setErr] = useState<string | null>(null);
    const [showVoided, setShowVoided] = useState(false);

    const [payOpen, setPayOpen] = useState(false);
    const [payAmount, setPayAmount] = useState("");
    const [payMethod, setPayMethod] = useState<CreditMethod>("cash");
    const [payNote, setPayNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [receipt, setReceipt] = useState<Receipt | null>(null);

    const [voidTarget, setVoidTarget] = useState<LedgerEntry | null>(null);
    const [voidReason, setVoidReason] = useState("");
    const [adjOpen, setAdjOpen] = useState(false);
    const [adjAmount, setAdjAmount] = useState("");
    const [adjSign, setAdjSign] = useState<1 | -1>(1);
    const [adjNote, setAdjNote] = useState("");

    // Bumped after every change, to read the account again.
    const [tick, setTick] = useState(0);
    const load = useCallback(() => setTick(t => t + 1), []);
    useEffect(() => {
        let live = true;
        clientAccount(clientId).then(r => {
            if (!live) return;
            if (r.missing) { setState("missing"); return; }
            if (r.error) { setErr(r.error); setState("denied"); return; }
            setAcc(r.data); setState("ok"); setErr(null);
        });
        return () => { live = false; };
    }, [clientId, tick]);

    const balance = acc?.balance ?? 0;

    const submitPayment = async () => {
        const amount = Number(digitsOnly(payAmount)) || 0;
        if (amount <= 0) { showError("المبلغ", "اكتب مبلغ الدفعة."); return; }
        if (amount > balance) { showError("المبلغ", `أكبر من رصيد الزبون (${iqd(balance)}).`); return; }
        setBusy(true);
        const r = await addPayment(clientId, amount, payMethod, employeeBranchId || null, payNote.trim());
        setBusy(false);
        if (r.error || !r.data) { showError("ما انسجلت الدفعة", r.error || "حدث خطأ."); return; }
        setPayOpen(false);
        setReceipt({
            client: clientName, phone: clientPhone || null, amount, method: payMethod,
            before: Number(r.data.balance_before), after: Number(r.data.balance_after),
            at: r.data.entry?.entry_at || new Date().toISOString(), employee: employeeName || "—", note: payNote.trim(),
        });
        setPayAmount(""); setPayNote(""); setPayMethod("cash");
        load();
    };

    const submitVoid = async () => {
        if (!voidTarget) return;
        if (!voidReason.trim()) { showError("السبب", "سبب الإلغاء إجباري."); return; }
        setBusy(true);
        const r = await voidEntry(voidTarget.id, voidReason.trim());
        setBusy(false);
        if (r.error) { showError("ما انلغت الحركة", r.error); return; }
        setVoidTarget(null); setVoidReason("");
        showSuccess("انلغت الحركة", `الرصيد هسه ${iqd(r.data?.balance)}`);
        load();
    };

    const submitAdjustment = async () => {
        const amount = (Number(digitsOnly(adjAmount)) || 0) * adjSign;
        if (!amount) { showError("المبلغ", "اكتب مبلغ التسوية."); return; }
        if (!adjNote.trim()) { showError("الملاحظة", "اكتب سبب التسوية."); return; }
        setBusy(true);
        const r = await addAdjustment(clientId, amount, adjNote.trim());
        setBusy(false);
        if (r.error) { showError("ما انسجلت التسوية", r.error); return; }
        setAdjOpen(false); setAdjAmount(""); setAdjNote(""); setAdjSign(1);
        showSuccess("انسجلت التسوية", `الرصيد هسه ${iqd(r.data?.balance)}`);
        load();
    };

    if (state === "loading") return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (state === "missing") return <div className="glass-card rounded-2xl border border-border p-8 text-center text-sm text-muted-foreground">حساب الآجل غير مفعّل بعد (تحديث قاعدة البيانات ما انطبق).</div>;
    if (state === "denied") return <div className="glass-card rounded-2xl border border-border p-8 text-center text-sm text-muted-foreground">{err || "ما عندك صلاحية تشوف حساب الزبون."}</div>;

    const entries = (acc?.entries || []).filter(e => showVoided || !e.voided_at);
    const open = acc?.open || [];
    const voidedCount = (acc?.entries || []).filter(e => e.voided_at).length;
    const paidVoided = paidOnVoidedInvoices(acc?.entries || []);

    return (
        <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <StatTile icon={<Wallet size={18} />} tone={balance < 0 ? "text-emerald-400 bg-emerald-500/10" : "text-rose-400 bg-rose-500/10"}
                    title={balance < 0 ? "رصيد للزبون" : "الرصيد (عليه)"}
                    valueClass={balance > 0 ? "text-rose-400" : balance < 0 ? "text-emerald-400" : "text-foreground"}
                    value={<span dir="ltr">{iqd(Math.abs(balance))}</span>}
                    hint={balance < 0 ? `رصيد للزبون ${iqd(-balance)}: دافع أكثر من اللي عليه.` : balance === 0 ? "ما عليه شي." : undefined} />
                <StatTile icon={<FileText size={18} />} tone="text-amber-400 bg-amber-500/10" title="فواتير غير مسددة" value={open.length}
                    hint={open[0] ? `أقدمها ${dmyBaghdad(open[0].entry_at)}` : undefined} />
                <div className="glass-card rounded-2xl border border-border p-4 flex flex-col gap-2 justify-center">
                    {canPay && (
                        <button disabled={balance <= 0} onClick={() => { setPayAmount(""); setPayOpen(true); }}
                            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                            <HandCoins size={16} /> تسجيل دفعة
                        </button>
                    )}
                    {isManager && (
                        <button onClick={() => setAdjOpen(true)} className="w-full py-2 rounded-xl bg-muted hover:bg-muted/70 border border-border text-sm font-bold flex items-center justify-center gap-2">
                            <Scale size={15} /> تسوية يدوية
                        </button>
                    )}
                    {!canPay && !isManager && <p className="text-xs text-muted-foreground text-center">تسجيل الدفعات يحتاج صلاحية «يغلق ويحاسب الفاتورة».</p>}
                </div>
            </div>

            {paidVoided.length > 0 && (
                <div role="alert" className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm space-y-1">
                    <p className="font-bold text-amber-400">الزبون دافع مبالغ على فاتورة ملغاة</p>
                    {paidVoided.map(v => (
                        <p key={v.report_id} className="text-xs">
                            دافع <b dir="ltr">{iqd(v.paid)}</b> على الأمر{" "}
                            <Link href={`/work-orders/${v.report_id}`} className="font-mono font-bold text-blue-400 hover:underline">#{v.report_number ?? "—"}</Link>
                            {" "}وفاتورته الآجلة انلغت. راجع الحساب: رجّع المبلغ للزبون أو سوِّ تسوية.
                        </p>
                    ))}
                </div>
            )}

            {open.length > 0 && (
                <div className="glass-card rounded-2xl border border-border overflow-hidden">
                    <div className="p-4 border-b border-border font-bold">الفواتير غير المسددة <span className="text-xs text-muted-foreground font-normal">(الدفعة تسدّ الأقدم أولاً)</span></div>
                    <div className="divide-y divide-border">
                        {open.map(d => (
                            <div key={d.entry_id} className="p-3 flex flex-wrap items-center gap-3 text-sm">
                                {d.report_id
                                    ? <Link href={`/work-orders/${d.report_id}`} className="font-mono font-bold text-blue-400 hover:underline">#{d.report_number ?? "—"}</Link>
                                    : <span className="font-bold">{KIND_AR[d.kind]}</span>}
                                <span className="text-muted-foreground">{dmyBaghdad(d.entry_at)}</span>
                                <span className="flex-1" />
                                <span className="text-xs text-muted-foreground" dir="ltr">من {iqd(d.amount)}</span>
                                <span className="font-black text-rose-400" dir="ltr">{iqd(d.remaining)}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <div className="glass-card rounded-2xl border border-border overflow-hidden">
                <div className="p-4 border-b border-border flex items-center justify-between gap-3">
                    <span className="font-bold">كشف الحساب</span>
                    {voidedCount > 0 && (
                        <label className="text-xs text-muted-foreground flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" checked={showVoided} onChange={e => setShowVoided(e.target.checked)} /> إظهار الملغاة ({voidedCount})
                        </label>
                    )}
                </div>
                {entries.length === 0 ? (
                    <p className="p-8 text-center text-sm text-muted-foreground">ماكو حركات على حساب هذا الزبون.</p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm text-right">
                            <thead className="bg-muted/40 text-xs text-muted-foreground">
                                <tr>
                                    <th className="p-3">التاريخ</th><th className="p-3">الحركة</th><th className="p-3">التفاصيل</th>
                                    <th className="p-3">المبلغ</th><th className="p-3">الرصيد</th><th className="p-3">الموظف</th>
                                    {isManager && <th className="p-3" />}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {entries.map(e => {
                                    const voided = !!e.voided_at;
                                    return (
                                        <tr key={e.id} className={voided ? "opacity-50" : ""}>
                                            <td className="p-3 whitespace-nowrap" dir="ltr">{dmyhmBaghdad(e.entry_at)}</td>
                                            <td className="p-3 whitespace-nowrap">
                                                <span className={`text-xs font-bold px-2 py-0.5 rounded-full border ${e.kind === "payment" ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : e.kind === "invoice" ? "bg-rose-500/10 text-rose-400 border-rose-500/30" : "bg-blue-500/10 text-blue-400 border-blue-500/30"}`}>
                                                    {KIND_AR[e.kind]}
                                                </span>
                                                {voided && <span className="mr-1 text-xs text-rose-400 font-bold">ملغاة</span>}
                                            </td>
                                            <td className="p-3 text-xs">
                                                {e.report_id && <Link href={`/work-orders/${e.report_id}`} className="font-mono font-bold text-blue-400 hover:underline">#{e.report_number ?? "—"}</Link>}
                                                {e.method && <span>{METHOD_AR[e.method]}</span>}
                                                {e.branch && <span className="text-muted-foreground"> · {e.branch}</span>}
                                                {e.note && <div className="text-muted-foreground">{e.note}</div>}
                                                {voided && <div className="text-rose-400">سبب الإلغاء: {e.void_reason}{e.voided_by ? ` (${e.voided_by})` : ""}</div>}
                                            </td>
                                            <td className={`p-3 font-bold whitespace-nowrap ${voided ? "line-through" : e.amount < 0 ? "text-emerald-400" : "text-rose-400"}`} dir="ltr">{iqd(e.amount)}</td>
                                            <td className="p-3 font-bold whitespace-nowrap" dir="ltr">{voided ? "—" : iqd(e.running)}</td>
                                            <td className="p-3 text-xs text-muted-foreground">{e.created_by || "—"}</td>
                                            {isManager && (
                                                <td className="p-3">
                                                    {!voided && (
                                                        <button onClick={() => { setVoidTarget(e); setVoidReason(""); }} title="إلغاء الحركة"
                                                            className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/30"><Ban size={14} /></button>
                                                    )}
                                                </td>
                                            )}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* تسجيل دفعة */}
            <Modal isOpen={payOpen} onClose={() => !busy && setPayOpen(false)} title={`تسجيل دفعة — ${clientName}`} size="sm"
                footer={<button disabled={busy} onClick={submitPayment} className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                    {busy ? <Loader2 className="animate-spin" size={16} /> : <HandCoins size={16} />} حفظ الدفعة
                </button>}>
                <div className="space-y-4">
                    <div className="text-sm flex justify-between"><span className="text-muted-foreground">الرصيد الحالي</span><b dir="ltr">{iqd(balance)}</b></div>
                    <div>
                        <label className="text-xs text-muted-foreground block mb-1">المبلغ (د.ع)</label>
                        <div className="flex gap-2">
                            <input inputMode="numeric" dir="ltr" autoFocus value={withCommas(payAmount)} onChange={e => setPayAmount(digitsOnly(e.target.value))} placeholder="0"
                                className="flex-1 min-w-0 bg-muted/50 border border-border rounded-xl p-2.5 text-right font-bold focus:outline-none focus:border-emerald-500" />
                            <button type="button" onClick={() => setPayAmount(String(Math.max(0, balance)))} className="px-3 rounded-xl bg-muted border border-border text-xs font-bold whitespace-nowrap hover:bg-muted/70">كامل الرصيد</button>
                        </div>
                        {Number(payAmount) > 0 && Number(payAmount) <= balance && <p className="text-xs text-muted-foreground mt-1">الرصيد بعد الدفعة: <b dir="ltr">{iqd(balance - Number(payAmount))}</b></p>}
                        {Number(payAmount) > balance && <p className="text-xs text-rose-400 font-bold mt-1">أكبر من الرصيد.</p>}
                    </div>
                    <div>
                        <label className="text-xs text-muted-foreground block mb-1">الطريقة</label>
                        <div className="grid grid-cols-3 gap-2">
                            {(Object.keys(METHOD_AR) as CreditMethod[]).map(m => (
                                <button key={m} type="button" onClick={() => setPayMethod(m)}
                                    className={`py-2 rounded-xl text-sm font-bold border ${payMethod === m ? "bg-emerald-600 border-emerald-500 text-white" : "bg-muted/50 border-border text-muted-foreground"}`}>{METHOD_AR[m]}</button>
                            ))}
                        </div>
                    </div>
                    <div>
                        <label className="text-xs text-muted-foreground block mb-1">ملاحظة (اختياري)</label>
                        <input value={payNote} onChange={e => setPayNote(e.target.value)} className="w-full bg-muted/50 border border-border rounded-xl p-2.5 text-sm focus:outline-none" />
                    </div>
                </div>
            </Modal>

            {/* الوصل */}
            <Modal isOpen={!!receipt} onClose={() => setReceipt(null)} title="انسجلت الدفعة" size="sm"
                footer={<button onClick={() => receipt && printReceipt(receipt)} className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold flex items-center justify-center gap-2"><Printer size={16} /> طباعة الوصل</button>}>
                {receipt && (
                    <div className="space-y-2 text-sm">
                        {([
                            ["الزبون", receipt.client], ["المبلغ", iqd(receipt.amount)], ["الطريقة", METHOD_AR[receipt.method]],
                            ["الرصيد قبل", iqd(receipt.before)], ["الرصيد بعد", iqd(receipt.after)], ["التاريخ", dmyhmBaghdad(receipt.at)], ["الموظف", receipt.employee],
                        ] as const).map(([k, v]) => (
                            <div key={k} className="flex justify-between border-b border-border/50 pb-1.5"><span className="text-muted-foreground">{k}</span><b dir={k === "الزبون" || k === "الطريقة" || k === "الموظف" ? undefined : "ltr"}>{v}</b></div>
                        ))}
                    </div>
                )}
            </Modal>

            {/* إلغاء حركة */}
            <Modal isOpen={!!voidTarget} onClose={() => !busy && setVoidTarget(null)} title="إلغاء حركة" size="sm"
                footer={<button disabled={busy} onClick={submitVoid} className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                    {busy ? <Loader2 className="animate-spin" size={16} /> : <Ban size={16} />} إلغاء الحركة
                </button>}>
                {voidTarget && (
                    <div className="space-y-3 text-sm">
                        <p>{KIND_AR[voidTarget.kind]} بمبلغ <b dir="ltr">{iqd(voidTarget.amount)}</b> بتاريخ {dmyBaghdad(voidTarget.entry_at)}. الحركة تبقى بالسجل مؤشّرة «ملغاة».</p>
                        {voidTarget.kind === "invoice" && <p className="text-xs text-amber-400">ملاحظة: فاتورة الآجل ترجع تنكتب إذا انعادت محاسبة الأمر أو تغيّر مبلغه الآجل.</p>}
                        <div>
                            <label className="text-xs text-muted-foreground block mb-1">السبب (إجباري)</label>
                            <input autoFocus value={voidReason} onChange={e => setVoidReason(e.target.value)} className="w-full bg-muted/50 border border-border rounded-xl p-2.5 text-sm focus:outline-none" />
                        </div>
                    </div>
                )}
            </Modal>

            {/* تسوية */}
            <Modal isOpen={adjOpen} onClose={() => !busy && setAdjOpen(false)} title={`تسوية يدوية — ${clientName}`} size="sm"
                footer={<button disabled={busy} onClick={submitAdjustment} className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                    {busy ? <Loader2 className="animate-spin" size={16} /> : <Scale size={16} />} حفظ التسوية
                </button>}>
                <div className="space-y-4 text-sm">
                    <p className="text-xs text-muted-foreground">للرصيد الافتتاحي (دين قديم) أو تصحيح. التسوية ما تنحسب دخل.</p>
                    <div className="grid grid-cols-2 gap-2">
                        <button type="button" onClick={() => setAdjSign(1)} className={`py-2 rounded-xl font-bold border ${adjSign === 1 ? "bg-rose-600 border-rose-500 text-white" : "bg-muted/50 border-border text-muted-foreground"}`}>زيادة على الزبون</button>
                        <button type="button" onClick={() => setAdjSign(-1)} className={`py-2 rounded-xl font-bold border ${adjSign === -1 ? "bg-emerald-600 border-emerald-500 text-white" : "bg-muted/50 border-border text-muted-foreground"}`}>تنزيل من رصيده</button>
                    </div>
                    <div>
                        <label className="text-xs text-muted-foreground block mb-1">المبلغ (د.ع)</label>
                        <input inputMode="numeric" dir="ltr" value={withCommas(adjAmount)} onChange={e => setAdjAmount(digitsOnly(e.target.value))} placeholder="0" className="w-full bg-muted/50 border border-border rounded-xl p-2.5 text-right font-bold focus:outline-none" />
                    </div>
                    <div>
                        <label className="text-xs text-muted-foreground block mb-1">السبب (إجباري)</label>
                        <input value={adjNote} onChange={e => setAdjNote(e.target.value)} className="w-full bg-muted/50 border border-border rounded-xl p-2.5 text-sm focus:outline-none" />
                    </div>
                </div>
            </Modal>
        </div>
    );
}
