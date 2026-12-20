"use client";

// «المشتريات»: what sells and is running out becomes an order, enough for N days at the period's pace,
// raised by the growth you expect; grouped by supplier, so each supplier gets one list.
// What sells and has enough stays «تحت المراقبة»; what has stock and does not sell goes to the sales department.
// A plan on screen (and in Excel): nothing is saved or sent.
import { useMemo, useState } from "react";
import { ArrowLeftRight, Download, Eye, ShoppingCart, Snowflake, Truck } from "lucide-react";
import type { BuyPlan } from "./itemRules";

const en = (n: number) => Math.round(n).toLocaleString("en-US");

export type BuyRow = {
    id: string; name: string; code: string; branch: string; supplier: string; stock: string; out: boolean; unit: string;
    /** Sold per 30 days at the period's pace. */
    month: number; cover: number | null; order: number;
    /** Other branches holding it: move it from there first. */
    elsewhere: string;
    /** Estimated cost of the order (purchase price): dinars, dollars; null when not allowed. */
    cost: number | null; costUsd: number | null;
};

const COVER = [15, 30, 45, 60, 90];
const GROWTH = [0, 10, 20, 30, 50];

export function PurchasePlan({ rows, plan, onPlan, watch, sales, money, onOpen, onExport, onGoSales }: {
    rows: BuyRow[]; plan: BuyPlan; onPlan: (p: BuyPlan) => void;
    watch: number; sales: number; money: boolean;
    onOpen: (id: string) => void; onExport: (rows: BuyRow[]) => void; onGoSales: () => void;
}) {
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const groups = useMemo(() => {
        const m = new Map<string, BuyRow[]>();
        for (const r of rows) { const k = r.supplier || ""; const g = m.get(k); if (g) g.push(r); else m.set(k, [r]); }
        return [...m.entries()].map(([supplier, list]) => ({
            supplier, list,
            cost: list.reduce((s, r) => s + (r.cost || 0), 0), usd: list.reduce((s, r) => s + (r.costUsd || 0), 0),
        })).sort((a, b) => (a.supplier ? 0 : 1) - (b.supplier ? 0 : 1) || b.cost - a.cost || b.list.length - a.list.length);
    }, [rows]);
    const totalCost = groups.reduce((s, g) => s + g.cost, 0), totalUsd = groups.reduce((s, g) => s + g.usd, 0);
    const noSupplier = rows.filter(r => !r.supplier).length;
    const transferable = rows.filter(r => r.elsewhere).length;

    const pick = (values: number[], value: number, set: (v: number) => void, fmt: (v: number) => string) => (
        <div className="flex rounded-xl border border-border overflow-hidden text-xs font-bold">
            {values.map(v => <button key={v} type="button" onClick={() => set(v)} aria-pressed={value === v}
                className={`px-2.5 py-1.5 tabular-nums ${value === v ? "bg-amber-500 text-black" : "bg-card text-muted-foreground hover:bg-muted"}`}>{fmt(v)}</button>)}
        </div>
    );
    const tile = (icon: React.ReactNode, title: string, value: string, hint: string, tone: string, onClick?: () => void) => (
        <button type="button" onClick={onClick} disabled={!onClick} className="rounded-2xl border border-border bg-background/40 p-3 text-right min-w-0 enabled:hover:border-muted-foreground/40">
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground"><span className={tone}>{icon}</span>{title}</div>
            <div className={`text-lg font-black tabular-nums truncate ${tone}`}>{value}</div>
            <div className="text-[11px] text-muted-foreground truncate">{hint}</div>
        </button>
    );

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                <span className="flex items-center gap-2"><span className="text-muted-foreground font-bold">يكفي لـ</span>{pick(COVER, plan.coverDays, v => onPlan({ ...plan, coverDays: v }), v => `${v} يوم`)}</span>
                <span className="flex items-center gap-2"><span className="text-muted-foreground font-bold">نمو متوقع</span>{pick(GROWTH, Math.round(plan.growth * 100), v => onPlan({ ...plan, growth: v / 100 }), v => `${v}%`)}</span>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {tile(<ShoppingCart size={15} />, "يحتاج شراء", en(rows.length), money && (totalCost || totalUsd) ? `تقريباً ${en(totalCost)} د.ع${totalUsd ? ` + $${en(totalUsd)}` : ""}` : `${groups.length} مورد`, "text-amber-400")}
                {tile(<ArrowLeftRight size={15} />, "تگدر تنقلها بدل الشراء", en(transferable), "موجودة بفرع ثاني", "text-sky-400")}
                {tile(<Eye size={15} />, "تحت المراقبة", en(watch), "تنباع ورصيدها كافي", "text-emerald-400")}
                {tile(<Snowflake size={15} />, "لقسم المبيعات", en(sales), "عندها رصيد وما تنباع ← التصريف", "text-sky-300", onGoSales)}
            </div>
            {noSupplier > 0 && <p className="text-xs text-amber-300/90">{en(noSupplier)} مادة تحتاج شراء بس ما إلها مورد مسجل: سجّل المورد حتى تنضاف لطلبيته.</p>}

            {rows.length === 0 ? <p className="text-sm text-muted-foreground text-center py-6">ماكو شي يحتاج شراء بهاي الإعدادات: كل اللي ينباع رصيده يكفي {plan.coverDays} يوم.</p> : (
                <div className="space-y-2.5">
                    <div className="flex justify-end">
                        <button type="button" onClick={() => onExport(rows)} className="px-3 py-1.5 rounded-xl border border-emerald-500/30 text-emerald-400 text-sm font-bold flex items-center gap-1.5"><Download size={15} /> تصدير الطلبيات (ورقة لكل مورد)</button>
                    </div>
                    {groups.map(g => {
                        const key = g.supplier || "—";
                        const expanded = open[key] ?? groups.length <= 3;
                        const shown = expanded ? g.list : g.list.slice(0, 3);
                        return (
                            <div key={key} className="rounded-2xl border border-border bg-background/40 overflow-hidden">
                                <button type="button" onClick={() => setOpen(o => ({ ...o, [key]: !expanded }))} className="w-full flex flex-wrap items-center gap-2 px-3 py-2.5 text-right hover:bg-muted/30">
                                    <Truck size={16} className={g.supplier ? "text-amber-400" : "text-muted-foreground"} />
                                    <span className="font-bold">{g.supplier || "بدون مورد"}</span>
                                    <span className="text-xs text-muted-foreground tabular-nums">{en(g.list.length)} مادة</span>
                                    {money && (g.cost > 0 || g.usd > 0) && <span className="text-xs text-amber-300 tabular-nums mr-auto">{en(g.cost)} د.ع{g.usd ? ` + $${en(g.usd)}` : ""}</span>}
                                    {!expanded && g.list.length > 3 && <span className={`text-xs text-muted-foreground ${money && g.cost ? "" : "mr-auto"}`}>+{en(g.list.length - 3)} — عرض الكل</span>}
                                </button>
                                <div className="divide-y divide-border/60">
                                    <div className="hidden md:grid grid-cols-[minmax(0,2.2fr)_1fr_1fr_1fr_1.2fr] gap-x-3 px-3 py-1.5 text-[11px] text-muted-foreground bg-muted/30">
                                        <span>المادة</span><span>الرصيد</span><span>البيع بالشهر</span><span>تكفي</span><span>المطلوب{money ? " / الكلفة" : ""}</span>
                                    </div>
                                    {shown.map(r => (
                                        <button key={r.id} type="button" onClick={() => onOpen(r.id)} className="w-full text-right px-3 py-2 grid grid-cols-[1fr_auto] md:grid-cols-[minmax(0,2.2fr)_1fr_1fr_1fr_1.2fr] gap-x-3 gap-y-0.5 items-center hover:bg-muted/30 text-sm">
                                            <span className="min-w-0"><span className="font-bold block truncate">{r.name}</span><span className="text-[11px] text-muted-foreground block truncate">{[r.code, r.branch].filter(Boolean).join(" · ")}{r.elsewhere ? <span className="text-sky-300"> · موجودة: {r.elsewhere}</span> : null}</span></span>
                                            <span className="font-black text-amber-400 tabular-nums text-left md:text-right md:order-last">{en(r.order)} {r.unit}{money && r.cost ? <span className="block text-[10px] text-muted-foreground font-normal">{en(r.cost)} د.ع</span> : null}</span>
                                            <span className={`text-xs ${r.out ? "text-rose-400 font-bold" : ""}`}><span className="text-muted-foreground md:hidden">الرصيد </span>{r.out ? "نافد" : r.stock}</span>
                                            <span className="text-xs tabular-nums"><span className="text-muted-foreground md:hidden">بالشهر </span>{en(r.month)} {r.unit}</span>
                                            <span className={`text-xs tabular-nums ${r.cover !== null && r.cover < 7 ? "text-rose-400" : ""}`}><span className="text-muted-foreground md:hidden">تكفي </span>{r.cover === null ? "—" : `${en(Math.max(0, r.cover))} يوم`}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        );
                    })}
                    <p className="text-[11px] text-muted-foreground">الكمية = بيع {plan.coverDays} يوم بنفس السرعة{plan.growth ? ` + ${Math.round(plan.growth * 100)}% نمو` : ""} (أو الحد الأدنى) ناقص الموجود. الكلفة تقديرية بسعر الشراء الحالي.</p>
                </div>
            )}
        </div>
    );
}
