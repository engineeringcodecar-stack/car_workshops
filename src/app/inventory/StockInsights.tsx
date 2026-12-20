"use client";

// The decision layer of «المخزن الموحد», above the list of materials:
// - BranchPicker: the branch first (الكل = every branch, quantities added up per item).
// - PeriodPicker: one period for the sales figures, «راكدة» and «تكفي».
// - InsightPanels: الأكثر مبيعاً، الأكثر ربحاً، قريب ينفد (شكد تكفي)، الراكد — each row opens the item in the list.
import type { ReactNode } from "react";
import { Building2, CalendarDays, ChevronDown, Hourglass, Snowflake, TrendingUp, Trophy } from "lucide-react";

const en = (n: number) => Math.round(n).toLocaleString("en-US");

// ── Section frame ───────────────────────────────────────────────────────────────────────────────

/** One block of the page: a coloured icon, a title, its own tools on the left, then the content.
 *  With onToggle it folds: the title and a button open and close it, and its tools hide while closed. */
export function Section({ id, title, sub, icon, tone, actions, children, open = true, onToggle }: {
    id?: string; title: string; sub?: ReactNode; icon: ReactNode; tone: string; actions?: ReactNode; children?: ReactNode;
    open?: boolean; onToggle?: () => void;
}) {
    return (
        <section id={id} className={`rounded-3xl border border-border bg-card/40 p-3 md:p-4 scroll-mt-4 ${open ? "space-y-3" : ""}`}>
            <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <button type="button" onClick={onToggle} disabled={!onToggle} aria-expanded={open}
                    className="flex items-center gap-3 min-w-0 text-right disabled:cursor-default">
                    <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${tone}`}>{icon}</span>
                    <span className="min-w-0">
                        <span className="block font-bold leading-tight">{title}</span>
                        {sub && <span className="block text-xs text-muted-foreground mt-0.5">{sub}</span>}
                    </span>
                </button>
                <div className="mr-auto flex flex-wrap items-center gap-2">
                    {open && actions}
                    {onToggle && <button type="button" onClick={onToggle} aria-expanded={open} title={open ? "تصغير" : "عرض"}
                        className="p-2 rounded-xl border border-border hover:bg-muted"><ChevronDown size={16} className={`transition-transform ${open ? "rotate-180" : ""}`} /></button>}
                </div>
            </header>
            {open && children}
        </section>
    );
}

// ── Branch picker ───────────────────────────────────────────────────────────────────────────────

export function BranchPicker({ branches, value, onChange, fixedName }: {
    branches: { id: string; name: string }[];
    value: string;
    onChange: (id: string) => void;
    /** An account tied to its own branch: the name only, nothing to pick. */
    fixedName?: string | null;
}) {
    if (fixedName !== undefined) {
        return (
            <div className="shrink-0 px-3 py-2 rounded-xl border border-border bg-muted/40 text-sm font-bold flex items-center gap-2">
                <Building2 size={16} className="text-rose-400" /> {fixedName || "بدون فرع"}
            </div>
        );
    }
    const pill = (id: string, label: string) => (
        <button key={id || "all"} type="button" onClick={() => onChange(id)} aria-pressed={value === id}
            className={`shrink-0 px-3 py-2 rounded-xl border text-sm font-bold transition-colors ${
                value === id ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-muted-foreground hover:text-foreground hover:bg-muted"}`}>
            {label}
        </button>
    );
    return (
        <div className="flex gap-1.5 overflow-x-auto max-w-full pb-0.5" role="group" aria-label="الفرع">
            {pill("", "كل الفروع")}
            {branches.map(b => pill(b.id, b.name))}
        </div>
    );
}

// ── Period ──────────────────────────────────────────────────────────────────────────────────────

export const PERIODS = [7, 14, 30, 60, 90] as const;

/** now: when the sales were read (kept by the page, so rendering stays pure). */
export function PeriodPicker({ value, onChange, ledgerStart, now }: { value: number; onChange: (d: number) => void; ledgerStart: number | null; now: number }) {
    const ledgerDays = ledgerStart && now ? Math.max(1, Math.ceil((now - ledgerStart) / 86_400_000)) : null;
    return (
        <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="flex items-center gap-1.5 font-bold text-muted-foreground"><CalendarDays size={16} /> الفترة:</span>
            <div className="flex gap-1">
                {PERIODS.map(d => (
                    <button key={d} type="button" onClick={() => onChange(d)} aria-pressed={value === d}
                        className={`px-2.5 py-1 rounded-lg border text-xs font-bold tabular-nums ${value === d ? "bg-sky-600 text-white border-sky-500" : "bg-card border-border text-muted-foreground hover:bg-muted"}`}>
                        {d} يوم
                    </button>
                ))}
            </div>
            {ledgerDays !== null && ledgerDays < value && (
                <span className="text-xs text-amber-300/90">سجل المبيعات يبدأ من {new Date(ledgerStart!).toLocaleDateString("en-GB")} ({ledgerDays} يوم)، فالحساب من هذاك اليوم.</span>
            )}
        </div>
    );
}

// ── Insight panels ──────────────────────────────────────────────────────────────────────────────

/** weight: 0–1, the row's size next to the first one (drawn as a thin bar). */
export type InsightRow = { key: string; name: string; sub?: string; value: string; tone?: string; find: string; weight?: number };

function Panel({ title, icon, tone, rows, empty, foot, onFind }: {
    title: string; icon: ReactNode; tone: string; rows: InsightRow[]; empty: string; foot?: ReactNode; onFind: (text: string) => void;
}) {
    return (
        <div className="glass-card rounded-2xl border border-border p-3 flex flex-col min-w-0 w-[85%] shrink-0 snap-start sm:w-auto">
            <h3 className="font-bold text-sm flex items-center gap-2 mb-2">
                <span className={`w-7 h-7 rounded-lg flex items-center justify-center ${tone}`}>{icon}</span>{title}
            </h3>
            {rows.length === 0 ? <p className="text-xs text-muted-foreground py-4 text-center">{empty}</p> : (
                <ol className="space-y-0.5 flex-1">
                    {rows.map((r, i) => (
                        <li key={r.key}>
                            <button type="button" onClick={() => onFind(r.find)} title="عرضها بالقائمة"
                                className="w-full flex items-center gap-2 text-right px-1.5 py-1.5 rounded-lg hover:bg-muted/60">
                                <span className="text-[11px] text-muted-foreground tabular-nums w-4 shrink-0">{i + 1}</span>
                                <span className="flex-1 min-w-0">
                                    <span className="block text-sm truncate">{r.name}</span>
                                    {r.sub && <span className="block text-[11px] text-muted-foreground truncate">{r.sub}</span>}
                                    {r.weight !== undefined && <span className="block h-1 mt-1 rounded-full bg-muted overflow-hidden"><span className={`block h-full rounded-full bg-current opacity-60 ${r.tone || ""}`} style={{ width: `${Math.max(4, Math.min(1, r.weight) * 100)}%` }} /></span>}
                                </span>
                                <span className={`text-xs font-bold tabular-nums shrink-0 ${r.tone || ""}`}>{r.value}</span>
                            </button>
                        </li>
                    ))}
                </ol>
            )}
            {foot && <div className="text-[11px] text-muted-foreground mt-2 border-t border-border/60 pt-2">{foot}</div>}
        </div>
    );
}

export function InsightPanels({ sold, profit, cover, stagnant, stagnantFoot, profitFoot, period, onFind }: {
    sold: InsightRow[];
    /** null: the account may not see purchase prices, so no profit panel. */
    profit: InsightRow[] | null;
    cover: InsightRow[];
    stagnant: InsightRow[];
    stagnantFoot?: ReactNode;
    profitFoot?: ReactNode;
    period: number;
    onFind: (text: string) => void;
}) {
    return (
        // Phone: the panels side by side, swiped; wider screens: a grid.
        <div className={`flex gap-3 overflow-x-auto snap-x snap-mandatory pb-1 sm:grid sm:overflow-visible sm:grid-cols-2 ${profit ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>
            <Panel title={`الأكثر مبيعاً (${period} يوم)`} icon={<TrendingUp size={15} />} tone="text-emerald-400 bg-emerald-500/10"
                rows={sold} empty="ماكو مبيعات بهاي الفترة." onFind={onFind} />
            {profit && <Panel title={`الأكثر ربحاً (${period} يوم)`} icon={<Trophy size={15} />} tone="text-amber-400 bg-amber-500/10"
                rows={profit} empty="ماكو ربح محسوب بهاي الفترة." foot={profitFoot} onFind={onFind} />}
            <Panel title="شكد تكفي — قريبة تخلص" icon={<Hourglass size={15} />} tone="text-rose-400 bg-rose-500/10"
                rows={cover} empty="ماكو مادة قريبة تخلص." foot={`حسب سرعة البيع آخر ${period} يوم.`} onFind={onFind} />
            <Panel title={`الراكد (ما انباع ${period} يوم)`} icon={<Snowflake size={15} />} tone="text-sky-400 bg-sky-500/10"
                rows={stagnant} empty="ماكو راكد بهاي الفترة." foot={stagnantFoot} onFind={onFind} />
        </div>
    );
}

export { en as formatCount };
