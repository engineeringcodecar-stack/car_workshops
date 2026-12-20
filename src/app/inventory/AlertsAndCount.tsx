"use client";

// Two working lists of «المخزن الموحد»:
// - ItemAlertsPanel: what is wrong with an item's record (no category, no supplier, prices, margin, negative…).
// - StockCount: cycle counting by ABC (the items that bring most of the money are counted most often),
//   a blind count sheet for this week, imported back through «استيراد وتحديث ← تحديث الكميات».
import { useMemo, useState } from "react";
import { ClipboardCheck, Download, ListChecks } from "lucide-react";
import { ALERT_ORDER, ALERTS, type AlertKind, type ItemAlert } from "./itemRules";

const en = (n: number) => Math.round(n).toLocaleString("en-US");

// ── Alerts ──────────────────────────────────────────────────────────────────────────────────────

export type AlertRow = { id: string; name: string; code: string; branch: string; alerts: ItemAlert[] };

export function ItemAlertsPanel({ rows, showBranch, onOpen, onExport }: { rows: AlertRow[]; showBranch: boolean; onOpen: (id: string) => void; onExport: (rows: AlertRow[]) => void }) {
    const [kind, setKind] = useState<AlertKind | "">("");
    const [shown, setShown] = useState(20);
    const counts = useMemo(() => {
        const m = new Map<AlertKind, number>();
        for (const r of rows) for (const a of r.alerts) m.set(a.kind, (m.get(a.kind) || 0) + 1);
        return m;
    }, [rows]);
    const list = useMemo(() => kind ? rows.filter(r => r.alerts.some(a => a.kind === kind)) : rows, [rows, kind]);
    if (!rows.length) return <p className="text-sm text-muted-foreground text-center py-6">ماكو تنبيهات: سجلات المواد كاملة.</p>;
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
                {ALERT_ORDER.filter(k => counts.get(k)).map(k => (
                    <button key={k} type="button" onClick={() => setKind(kind === k ? "" : k)} title={ALERTS[k].hint}
                        className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 ${ALERTS[k].tone} ${kind === k ? "ring-2 ring-inset ring-current" : ""}`}>
                        {ALERTS[k].label} <span className="tabular-nums opacity-80">{en(counts.get(k)!)}</span>
                    </button>
                ))}
                <button type="button" onClick={() => onExport(list)} className="mr-auto px-3 py-1.5 rounded-xl border border-emerald-500/30 text-emerald-400 text-xs font-bold flex items-center gap-1.5"><Download size={14} /> تصدير</button>
            </div>
            <div className="rounded-2xl border border-border divide-y divide-border/60 bg-background/40">
                {list.slice(0, shown).map(r => (
                    <button key={r.id} type="button" onClick={() => onOpen(r.id)} className="w-full text-right px-3 py-2 flex flex-wrap md:flex-nowrap items-center gap-2 hover:bg-muted/30">
                        <span className="flex-1 min-w-[12rem]"><span className="block text-sm font-bold truncate">{r.name}</span><span className="block text-[11px] text-muted-foreground">{[r.code, showBranch ? r.branch : ""].filter(Boolean).join(" · ")}</span></span>
                        <span className="flex flex-wrap gap-1">
                            {r.alerts.map(a => <span key={a.kind} className={`px-1.5 py-0.5 rounded-md border text-[11px] font-bold ${ALERTS[a.kind].tone}`} title={a.text}>{ALERTS[a.kind].label}</span>)}
                        </span>
                    </button>
                ))}
            </div>
            {list.length > shown && <div className="text-center"><button type="button" onClick={() => setShown(n => n + 40)} className="px-3 py-1.5 rounded-xl border border-border text-xs font-bold hover:bg-muted">عرض المزيد ({en(list.length - shown)})</button></div>}
        </div>
    );
}

// ── Stock count ─────────────────────────────────────────────────────────────────────────────────

export type CountRow = { id: string; name: string; code: string; unit: string; store: string; location: string; cls: "A" | "B" | "C"; urgent: string | null; due: boolean };

const CLASS: Record<CountRow["cls"], { title: string; every: string; tone: string }> = {
    A: { title: "صنف A", every: "كل شهر", tone: "text-rose-300" },
    B: { title: "صنف B", every: "كل 3 أشهر", tone: "text-amber-300" },
    C: { title: "صنف C", every: "كل 6 أشهر", tone: "text-sky-300" },
};

export function StockCount({ rows, branch, onExport }: { rows: CountRow[]; branch: string | null; onExport: (rows: CountRow[]) => void }) {
    const [showMethod, setShowMethod] = useState(false);
    const week = useMemo(() => rows.filter(r => r.due || r.urgent).sort((a, b) => (a.urgent ? 0 : 1) - (b.urgent ? 0 : 1)
        || a.store.localeCompare(b.store, "ar") || a.location.localeCompare(b.location, "ar") || a.name.localeCompare(b.name, "ar")), [rows]);
    const byClass = (c: CountRow["cls"]) => rows.filter(r => r.cls === c).length;
    if (!branch) return <p className="text-sm text-muted-foreground text-center py-6">الجرد يكون لفرع واحد: اختار الفرع من فوگ حتى تطلع قائمة جرده.</p>;
    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {(["A", "B", "C"] as const).map(c => (
                    <div key={c} className="rounded-2xl border border-border bg-background/40 p-3">
                        <div className={`text-xs font-bold ${CLASS[c].tone}`}>{CLASS[c].title} — يتجرد {CLASS[c].every}</div>
                        <div className="text-lg font-black tabular-nums">{en(byClass(c))}</div>
                        <div className="text-[11px] text-muted-foreground">{c === "A" ? "تجيب 80% من المبيعات" : c === "B" ? "الـ15% اللي بعدها" : "الباقي والراكد"}</div>
                    </div>
                ))}
                <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-3">
                    <div className="text-xs font-bold text-emerald-300">جرد هذا الأسبوع</div>
                    <div className="text-lg font-black tabular-nums">{en(week.length)}</div>
                    <div className="text-[11px] text-muted-foreground">منها {en(week.filter(r => r.urgent).length)} عاجلة</div>
                </div>
            </div>

            <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => onExport(week)} disabled={!week.length} className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-40"><Download size={15} /> تنزيل ورقة جرد الأسبوع ({en(week.length)})</button>
                <button type="button" onClick={() => onExport([...rows].sort((a, b) => a.store.localeCompare(b.store, "ar") || a.location.localeCompare(b.location, "ar")))} className="px-3 py-2 rounded-xl border border-border text-sm font-bold flex items-center gap-1.5"><ClipboardCheck size={15} /> ورقة جرد كامل ({en(rows.length)})</button>
                <button type="button" onClick={() => setShowMethod(v => !v)} className="px-3 py-2 rounded-xl border border-border text-sm font-bold flex items-center gap-1.5"><ListChecks size={15} /> طريقة الجرد الصحيحة</button>
            </div>

            {showMethod && (
                <ol className="rounded-2xl border border-border bg-background/40 p-4 space-y-2 text-sm list-decimal pr-5 marker:text-muted-foreground">
                    <li><b>جرد دوري مو مرة بالسنة:</b> كل أسبوع تنجرد قائمة صغيرة. A (المواد اللي تجيب أغلب الفلوس) كل شهر، B كل 3 أشهر، C كل 6 أشهر. هيج كل مادة تنجرد بوقتها بدون ما توگف الشغل.</li>
                    <li><b>العاجل أولاً:</b> الرصيد السالب، واللي انباع وهو نافد، تنجرد بنفس الأسبوع.</li>
                    <li><b>جرد أعمى:</b> ورقة الجرد ما بيها الرصيد المسجل، حتى اللي يعد يكتب اللي يشوفه بعينه مو اللي يتوقعه.</li>
                    <li><b>بالترتيب حسب المخزن والموقع:</b> الورقة مرتبة رف ورا رف، تمشي بيها بالمخزن بدون رجعة.</li>
                    <li><b>وقت ثابت وبدون حركة:</b> اجرد قبل الدوام أو بعده، أو وگف البيع على المواد اللي تنعد ساعة الجرد.</li>
                    <li><b>شخصين:</b> واحد يعد وواحد يكتب، والمادة الغالية (A) يعيد عدها شخص ثاني.</li>
                    <li><b>العدد بوحدة التعبئة المكتوبة بالورقة</b> (كارتون، قطعة، لتر). إذا ناقص من الكارتون اكتب الكسر (مثلاً 2.5).</li>
                    <li><b>الإدخال:</b> ارفع الورقة من «استيراد وتحديث ← تحديث الكميات». السطر اللي ما ينكتب عدده ما يتغير، فما يصفّر شي بالغلط. الفرق ينسجل بحركات المادة.</li>
                    <li><b>راجع الفروقات الكبيرة</b> قبل الاعتماد: فرق كبير معناه خطأ عد، أو بيع ما انسجل، أو تلف أو سرقة.</li>
                </ol>
            )}

            {week.length > 0 && (
                <div className="rounded-2xl border border-border bg-background/40 overflow-auto">
                    <table className="w-full min-w-[640px] text-sm text-right">
                        <thead className="bg-muted/50 text-muted-foreground text-xs"><tr><th className="p-2">#</th><th className="p-2">المادة</th><th className="p-2">المخزن / الموقع</th><th className="p-2">التعبئة</th><th className="p-2">الصنف</th><th className="p-2">السبب</th></tr></thead>
                        <tbody>
                            {week.slice(0, 40).map((r, i) => (
                                <tr key={r.id} className="border-t border-border/60">
                                    <td className="p-2 text-muted-foreground tabular-nums">{i + 1}</td>
                                    <td className="p-2"><b>{r.name}</b><span className="text-[11px] text-muted-foreground font-mono"> · {r.code}</span></td>
                                    <td className="p-2 text-muted-foreground">{[r.store, r.location].filter(Boolean).join(" / ") || "—"}</td>
                                    <td className="p-2">{r.unit}</td>
                                    <td className={`p-2 font-bold ${CLASS[r.cls].tone}`}>{r.cls}</td>
                                    <td className={`p-2 text-xs ${r.urgent ? "text-rose-300 font-bold" : "text-muted-foreground"}`}>{r.urgent || `دورها (${CLASS[r.cls].every})`}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {week.length > 40 && <p className="text-[11px] text-muted-foreground p-2 text-center">+{en(week.length - 40)} بالورقة</p>}
                </div>
            )}
        </div>
    );
}
