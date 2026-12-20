"use client";

// «الراكد وخطة التصريف»: the stock that did not sell in the period, in detail, and what to do with each item.
// Everything here is worked out on screen from the stock and the sales ledger; nothing is saved.
// Actions, in this order of preference:
//   transfer — the same item sells in another branch: move it there (no money spent).
//   offer    — to the sales department, as a service package: a consumable (oil, filters…) the supervisors
//              offer on the yard cars at the next service.
//   discount — to the sales department, as an offer: a sale price, never under the purchase price.
//   watch    — little money in it: leave it and look again later.
import { useMemo, useState } from "react";
import { ArrowLeftRight, BadgePercent, Download, Eye, Wrench } from "lucide-react";

export type StagnantAction = "transfer" | "offer" | "discount" | "watch";
export type StagnantRow = {
    id: string; name: string; code: string; branch: string; category: string;
    stock: string; qty: number; unit: string;
    /** Purchase value in dinars (0 when unknown or not allowed); dollar-bought items are kept apart. */
    value: number; usd: number; sellValue: number;
    lastSale: string | null; ageDays: number | null; supplier: string | null;
    action: StagnantAction; actionText: string; price: string | null;
};

const en = (n: number) => Math.round(n).toLocaleString("en-US");
const iqd = (n: number) => `${en(n)} د.ع`;

export const ACTIONS: Record<StagnantAction, { label: string; icon: React.ReactNode; tone: string }> = {
    transfer: { label: "نقل لفرع ثاني", icon: <ArrowLeftRight size={14} />, tone: "text-sky-300 bg-sky-500/15 border-sky-500/30" },
    offer: { label: "للمبيعات: باقة صيانة", icon: <Wrench size={14} />, tone: "text-emerald-300 bg-emerald-500/15 border-emerald-500/30" },
    discount: { label: "للمبيعات: عرض سعر", icon: <BadgePercent size={14} />, tone: "text-amber-300 bg-amber-500/15 border-amber-500/30" },
    watch: { label: "مراقبة", icon: <Eye size={14} />, tone: "text-muted-foreground bg-muted/60 border-border" },
};
const ORDER: StagnantAction[] = ["transfer", "offer", "discount", "watch"];

const ageLabel = (d: number | null) => d === null ? "—" : d >= 365 ? `${(d / 365).toFixed(1)} سنة` : d >= 60 ? `${Math.round(d / 30)} شهر` : `${Math.round(d)} يوم`;

function Bars({ title, rows, money }: { title: string; rows: { label: string; n: number; v: number }[]; money: boolean }) {
    const max = Math.max(1, ...rows.map(r => money ? r.v : r.n));
    return (
        <div className="rounded-2xl border border-border bg-background/40 p-3 min-w-0">
            <h4 className="text-xs font-bold text-muted-foreground mb-2">{title}</h4>
            <ul className="space-y-1.5">
                {rows.map(r => (
                    <li key={r.label} className="text-xs">
                        <div className="flex items-center justify-between gap-2">
                            <span className="truncate">{r.label}</span>
                            <span className="tabular-nums text-muted-foreground shrink-0">{en(r.n)} مادة{money && r.v ? ` • ${iqd(r.v)}` : ""}</span>
                        </div>
                        <div className="h-1.5 mt-1 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full bg-sky-500/70" style={{ width: `${Math.max(3, (money ? r.v : r.n) / max * 100)}%` }} /></div>
                    </li>
                ))}
            </ul>
        </div>
    );
}

export function StagnantPlan({ rows, period, newCount, money, stockValue, showBranches, ledgerDays, onFind, onExport }: {
    rows: StagnantRow[];
    period: number;
    /** Items added within the period: not counted as stagnant yet. */
    newCount: number;
    /** The account may see purchase prices: values and money-ordered lists. */
    money: boolean;
    /** Purchase value of all the stock (dinars), for the share. */
    stockValue: number;
    showBranches: boolean;
    ledgerDays: number | null;
    onFind: (text: string) => void;
    onExport: (rows: StagnantRow[]) => void;
}) {
    const [action, setAction] = useState<StagnantAction | "">("");
    const [shown, setShown] = useState(15);

    const sums = useMemo(() => {
        const value = rows.reduce((s, r) => s + r.value, 0), usd = rows.reduce((s, r) => s + r.usd, 0), sell = rows.reduce((s, r) => s + r.sellValue, 0);
        const by = (key: (r: StagnantRow) => string) => {
            const m = new Map<string, { label: string; n: number; v: number }>();
            for (const r of rows) { const k = key(r); const c = m.get(k) || { label: k, n: 0, v: 0 }; c.n++; c.v += r.value; m.set(k, c); }
            return [...m.values()].sort((a, b) => money ? b.v - a.v || b.n - a.n : b.n - a.n).slice(0, 6);
        };
        const age = (r: StagnantRow) => r.ageDays === null ? "غير معروف" : r.ageDays >= 365 ? "أكثر من سنة" : r.ageDays >= 180 ? "6 – 12 شهر" : r.ageDays >= 90 ? "3 – 6 أشهر" : "أقل من 3 أشهر";
        const actions = new Map<StagnantAction, { n: number; v: number }>();
        for (const r of rows) { const c = actions.get(r.action) || { n: 0, v: 0 }; c.n++; c.v += r.value; actions.set(r.action, c); }
        return {
            value, usd, sell, never: rows.filter(r => !r.lastSale).length,
            byCategory: by(r => r.category || "بدون قسم"), byBranch: by(r => r.branch || "—"), byAge: by(age), actions,
        };
    }, [rows, money]);

    const list = useMemo(() => action ? rows.filter(r => r.action === action) : rows, [rows, action]);
    if (!rows.length) return <p className="text-sm text-muted-foreground text-center py-6">ماكو مواد راكدة خلال آخر {period} يوم{newCount ? ` (${en(newCount)} مادة جديدة ما انحسبت)` : ""}.</p>;

    const kpi = (title: string, value: string, hint?: string, tone = "") => (
        <div className="rounded-2xl border border-border bg-background/40 p-3 min-w-0">
            <div className="text-[11px] text-muted-foreground">{title}</div>
            <div className={`text-lg font-black tabular-nums truncate ${tone}`}>{value}</div>
            {hint && <div className="text-[11px] text-muted-foreground truncate">{hint}</div>}
        </div>
    );

    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {kpi("مواد راكدة", en(rows.length), `${en(sums.never)} منها ما انباعت أبداً بالسجل`, "text-sky-400")}
                {money ? kpi("فلوس واگفة (سعر الشراء)", iqd(sums.value), sums.usd ? `+ $${en(sums.usd)} مواد بالدولار` : undefined, "text-amber-400")
                    : kpi("مواد جديدة ما انحسبت", en(newCount), `انضافت خلال ${period} يوم`)}
                {sums.sell ? kpi("قيمتها بسعر البيع", iqd(sums.sell)) : kpi("مواد جديدة ما انحسبت", en(newCount), `انضافت خلال ${period} يوم`)}
                {money && stockValue ? kpi("نسبتها من المخزن", `${Math.round(sums.value / stockValue * 100)}%`, "من قيمة الرصيد بالدينار") : kpi("الفترة", `${period} يوم`, ledgerDays !== null && ledgerDays < period ? `السجل عمره ${ledgerDays} يوم بس` : undefined)}
            </div>

            <div className={`grid grid-cols-1 md:grid-cols-2 ${showBranches ? "xl:grid-cols-3" : ""} gap-2.5`}>
                <Bars title="حسب القسم" rows={sums.byCategory} money={money} />
                {showBranches && <Bars title="حسب الفرع" rows={sums.byBranch} money={money} />}
                <Bars title="عمر المادة بالمخزن" rows={sums.byAge} money={money} />
            </div>

            <div className="rounded-2xl border border-border bg-background/40 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h4 className="font-bold text-sm">خطة التصريف</h4>
                        <p className="text-[11px] text-muted-foreground mt-0.5">اللي ما تنباع بفرعها: تنتقل للفرع اللي يبيعها، أو تتحول لقسم المبيعات يسويلها خطة بيع (باقة ويه الصيانة أو عرض سعر).</p>
                    </div>
                    <button type="button" onClick={() => onExport(list)} className="px-3 py-1.5 rounded-xl border border-emerald-500/30 text-emerald-400 text-sm font-bold flex items-center gap-1.5"><Download size={15} /> تصدير لقسم المبيعات</button>
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                    <button type="button" onClick={() => setAction("")} className={`shrink-0 px-3 py-1.5 rounded-xl border text-xs font-bold ${action === "" ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-muted-foreground"}`}>الكل {en(rows.length)}</button>
                    {ORDER.filter(a => sums.actions.get(a)?.n).map(a => {
                        const c = sums.actions.get(a)!;
                        return <button key={a} type="button" onClick={() => setAction(action === a ? "" : a)}
                            className={`shrink-0 px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 ${ACTIONS[a].tone} ${action === a ? "ring-2 ring-inset ring-current" : ""}`}>
                            {ACTIONS[a].icon} {ACTIONS[a].label} <span className="tabular-nums opacity-80">{en(c.n)}{money && c.v ? ` • ${iqd(c.v)}` : ""}</span>
                        </button>;
                    })}
                </div>
                {ledgerDays !== null && ledgerDays < 60 && <p className="text-[11px] text-amber-300/90">سجل المبيعات عمره {ledgerDays} يوم بس، فالخطة أولية: كل ما يطول السجل تصير أدق.</p>}

                {/* Phone: cards; wider: a table. Ordered by the money in each item. */}
                <div className="md:hidden space-y-2">
                    {list.slice(0, shown).map((r, i) => (
                        <button key={r.id} type="button" onClick={() => onFind(r.id)} className="w-full text-right rounded-xl border border-border p-3 bg-card/60">
                            <div className="flex items-start gap-2">
                                <span className="text-[11px] text-muted-foreground tabular-nums mt-0.5">{i + 1}</span>
                                <div className="flex-1 min-w-0">
                                    <div className="font-bold text-sm leading-snug">{r.name}</div>
                                    <div className="text-[11px] text-muted-foreground truncate">{[r.code, r.branch, r.category].filter(Boolean).join(" · ")}</div>
                                </div>
                                {money && r.value > 0 && <span className="text-xs font-bold text-amber-400 tabular-nums shrink-0">{iqd(r.value)}</span>}
                            </div>
                            <div className="flex flex-wrap gap-x-3 text-[11px] text-muted-foreground mt-1.5">
                                <span>الرصيد {r.stock}</span><span>عمرها {ageLabel(r.ageDays)}</span><span>آخر بيع {r.lastSale ? new Date(r.lastSale).toLocaleDateString("en-GB") : "ما انباعت"}</span>
                            </div>
                            <div className={`mt-2 inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-bold ${ACTIONS[r.action].tone}`}>{ACTIONS[r.action].icon} {r.actionText}</div>
                            {r.price && <div className="text-[11px] text-amber-300 mt-1">سعر مقترح: {r.price}</div>}
                        </button>
                    ))}
                </div>
                <div className="hidden md:block overflow-auto">
                    <table className="w-full min-w-[960px] text-sm text-right">
                        <thead className="bg-muted/50 text-muted-foreground text-xs">
                            <tr>
                                <th className="p-2">#</th><th className="p-2">المادة</th>{showBranches && <th className="p-2">الفرع</th>}<th className="p-2">الرصيد</th>
                                {money && <th className="p-2">القيمة</th>}<th className="p-2">عمرها</th><th className="p-2">آخر بيع</th><th className="p-2">الإجراء المقترح</th><th className="p-2">سعر مقترح</th>
                            </tr>
                        </thead>
                        <tbody>
                            {list.slice(0, shown).map((r, i) => (
                                <tr key={r.id} className="border-t border-border/70 hover:bg-muted/30 cursor-pointer" onClick={() => onFind(r.id)} title="عرضها بالقائمة">
                                    <td className="p-2 text-muted-foreground tabular-nums">{i + 1}</td>
                                    <td className="p-2"><div className="font-bold">{r.name}</div><div className="text-[11px] text-muted-foreground">{[r.code, r.category].filter(Boolean).join(" · ")}</div></td>
                                    {showBranches && <td className="p-2 text-muted-foreground whitespace-nowrap">{r.branch}</td>}
                                    <td className="p-2 whitespace-nowrap">{r.stock}</td>
                                    {money && <td className="p-2 font-bold text-amber-400 tabular-nums whitespace-nowrap">{r.value ? iqd(r.value) : r.usd ? `$${en(r.usd)}` : "—"}</td>}
                                    <td className="p-2 whitespace-nowrap text-muted-foreground">{ageLabel(r.ageDays)}</td>
                                    <td className="p-2 whitespace-nowrap text-muted-foreground">{r.lastSale ? new Date(r.lastSale).toLocaleDateString("en-GB") : "ما انباعت"}</td>
                                    <td className="p-2"><span className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs font-bold ${ACTIONS[r.action].tone}`}>{ACTIONS[r.action].icon} {r.actionText}</span></td>
                                    <td className="p-2 text-xs text-amber-300 whitespace-nowrap">{r.price || "—"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {list.length > shown && (
                    <div className="flex items-center justify-center gap-3 text-xs text-muted-foreground">
                        <span>معروض {en(shown)} من {en(list.length)}</span>
                        <button type="button" onClick={() => setShown(n => n + 50)} className="px-3 py-1.5 rounded-xl border border-border font-bold text-foreground hover:bg-muted">عرض المزيد</button>
                    </div>
                )}
            </div>
        </div>
    );
}
