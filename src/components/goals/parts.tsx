"use client";

// Pieces shared by «أهدافي», «مهامي ← الشهرية», «حسابي ← ملخص الشهر» and the dashboard cards.
// Numbers use 0-9 (enNum). A bonus the owner did not show is «؟»: its number never
// reaches the browser (my_goals / my_account_summary leave it out).
import { BadgePercent, CheckCircle2, Store } from "lucide-react";
import { baghdadDay, enNum } from "@/lib/attendance";
import { dailyNeed, dailyPct, dailyTone, dec1, dm, dmy, isBranchGoal, pctText, serviceName, type DailyTask, type GoalScope, type MyGoal, type QuarterMark } from "@/lib/goals";

/** «هدف الفرع»: the task counts the whole branch's sales (scope = 'branch', 20261243). */
export function BranchBadge({ scope, className = "" }: { scope?: GoalScope | string | null; className?: string }) {
    if (!isBranchGoal({ scope })) return null;
    return <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-500 text-[11px] font-bold whitespace-nowrap ${className}`}><Store size={12} />هدف الفرع</span>;
}

export const bonusText = (bonus: number | null | undefined, hidden: boolean) => (hidden || bonus == null ? "؟" : `${enNum(bonus)} د.ع`);

/** «خصمك هذا الشهر 2.1%», for information only: the discount no longer cancels bonuses (20261240).
 *  Neutral colours, no limit shown. The bar is scaled to 10% (full at 10% or more).
 *  «يُحسب من …» when the start falls in the month shown. */
export function DiscountBar({ pct, from, compact }: { pct: number; from?: string | null; compact?: boolean }) {
    return (
        <div className={`${compact ? "p-3 rounded-xl" : "p-4 rounded-2xl"} border space-y-2 bg-muted/30 border-border`}>
            <p className={`flex items-center gap-2 ${compact ? "text-xs" : "text-sm"} font-bold text-foreground`}>
                <BadgePercent size={compact ? 15 : 18} className="text-muted-foreground" /> خصمك هذا الشهر <bdi dir="ltr">{pctText(pct)}</bdi>
            </p>
            <div className="h-2 rounded-full bg-background/60 overflow-hidden" dir="ltr">
                <div className="h-full rounded-full bg-slate-400" style={{ width: `${Math.min(100, Math.max(0, pct) * 10)}%` }} />
            </div>
            {from && <p className="text-xs text-muted-foreground">يُحسب من <bdi dir="ltr">{dmy(from)}</bdi></p>}
        </div>
    );
}

/** A circular progress ring with the value in the middle. */
export function ProgressRing({ value, size = 120, stroke = 10, children, tone = "text-rose-500" }: { value: number; size?: number; stroke?: number; children?: React.ReactNode; tone?: string }) {
    const r = (size - stroke) / 2, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, value || 0));
    return (
        <div className="relative shrink-0" style={{ width: size, height: size }}>
            <svg width={size} height={size} className="-rotate-90" aria-hidden>
                <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-muted" />
                <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round"
                    strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} className={tone} style={{ transition: "stroke-dashoffset .6s ease" }} />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
        </div>
    );
}

/** One monthly task: done / required, a bar, and the bonus («؟» or the number). */
export function GoalCard({ x }: { x: MyGoal }) {
    const pct = Math.min(100, Number(x.pct) || 0);
    return (
        <div className={`glass-card p-4 rounded-2xl space-y-3 border ${x.reached ? "border-emerald-500/40" : "border-border"}`}>
            <div className="flex items-start justify-between gap-2">
                <p className="font-bold text-foreground">{serviceName(x.service_key, x.title)} <BranchBadge scope={x.scope} /></p>
                {x.reached && <CheckCircle2 size={18} className="text-emerald-500 shrink-0" />}
            </div>
            <p className="text-2xl font-bold text-foreground tabular-nums"><bdi dir="ltr">{enNum(x.achieved)} / {enNum(x.target)}</bdi></p>
            <div className="h-2.5 rounded-full bg-muted overflow-hidden" dir="ltr">
                <div className={`h-full rounded-full ${x.reached ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${pct}%` }} />
            </div>
            <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground tabular-nums"><bdi dir="ltr">{pctText(Number(x.pct))}</bdi></span>
                <span className="font-bold text-amber-500">المكافأة: {bonusText(x.bonus, x.hidden)}</span>
            </div>
        </div>
    );
}

/** A small line for a monthly task: name, done/required and a thin bar (dashboard, «أهدافي»). */
export function GoalLine({ x }: { x: MyGoal }) {
    const pct = Math.min(100, Number(x.pct) || 0);
    return (
        <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-bold text-foreground truncate">{serviceName(x.service_key, x.title)}{isBranchGoal(x) && <span className="text-sky-500 text-xs"> • هدف الفرع</span>}</span>
                <span className="text-muted-foreground tabular-nums shrink-0"><bdi dir="ltr">{enNum(x.achieved)} / {enNum(x.target)}</bdi></span>
            </div>
            <div className="h-1.5 rounded-full bg-muted overflow-hidden" dir="ltr">
                <div className={`h-full rounded-full ${x.reached ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}

/** The 3 nearest to done: highest progress among those not reached yet. */
export const nearestGoals = (goals: MyGoal[], n = 3) =>
    goals.filter(g => !g.reached).sort((a, b) => Number(b.pct) - Number(a.pct)).slice(0, n);

const TONE_TEXT = { red: "text-rose-500", amber: "text-amber-500", green: "text-emerald-500" } as const;

/** «مهامي»: one service's day. A ring of done today / the daily figure (rounded up; the share is
 *  done ÷ daily_target), green when done, red under a third, amber between; under it «تراكمي الشهر X / Y». */
export function DailyRing({ t }: { t: DailyTask }) {
    const pct = dailyPct(t), tone = dailyTone(t);
    const monthPct = t.target_month ? Math.min(100, (Number(t.done_month) / Number(t.target_month)) * 100) : 0;
    return (
        <div className={`glass-card p-4 rounded-2xl border flex flex-col items-center gap-3 ${tone === "green" ? "border-emerald-500/40" : "border-border"}`}>
            <div className="flex flex-col items-center gap-1">
                <p className="font-bold text-foreground text-center text-sm leading-tight min-h-[2.25rem] flex items-center">{serviceName(t.service_key, t.title)}</p>
                <BranchBadge scope={t.scope} />
            </div>
            <ProgressRing value={pct} size={112} stroke={10} tone={TONE_TEXT[tone]}>
                <span className="text-2xl font-bold text-foreground tabular-nums"><bdi dir="ltr">{enNum(t.done_today)}/{enNum(dailyNeed(t))}</bdi></span>
                <span className="text-[11px] text-muted-foreground">اليوم</span>
            </ProgressRing>
            <div className="w-full space-y-1">
                <div className="flex justify-between text-[11px] text-muted-foreground"><span>تراكمي الشهر</span><bdi dir="ltr" className="tabular-nums">{enNum(t.done_month)} / {enNum(t.target_month)}</bdi></div>
                <div className="h-1.5 rounded-full bg-muted overflow-hidden" dir="ltr"><div className={`h-full rounded-full ${monthPct >= 100 ? "bg-emerald-500" : "bg-cyan-500"}`} style={{ width: `${monthPct}%` }} /></div>
            </div>
        </div>
    );
}

/** «مهام اليوم» on the home page: one daily task as a small card. The service, done today / the daily
 *  figure rounded up in large type, a thin bar to done ÷ daily_target (green done, red under a third,
 *  amber between), and «هدف الفرع» when it counts the whole branch. */
const TILE_TONE = {
    green: { bar: "bg-emerald-500", text: "text-emerald-500", border: "border-emerald-500/40" },
    amber: { bar: "bg-amber-500", text: "text-amber-500", border: "border-border" },
    red: { bar: "bg-rose-500", text: "text-rose-500", border: "border-border" },
} as const;
export function DailyTile({ t }: { t: DailyTask }) {
    const tone = TILE_TONE[dailyTone(t)], pct = Math.min(100, Math.max(0, dailyPct(t)));
    return (
        <div className={`rounded-xl bg-card/50 border ${tone.border} p-3 flex flex-col gap-2 min-w-0`}>
            <div className="flex items-start justify-between gap-1.5 min-h-[2.25rem]">
                <p className="text-xs font-bold text-foreground leading-tight line-clamp-2">{serviceName(t.service_key, t.title)}</p>
                {isBranchGoal(t) && <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-500 text-[9px] font-bold whitespace-nowrap"><Store size={10} />هدف الفرع</span>}
            </div>
            <p className="text-2xl font-black tabular-nums leading-none"><bdi dir="ltr"><span className={tone.text}>{enNum(t.done_today)}</span><span className="text-muted-foreground text-lg font-bold"> / {enNum(dailyNeed(t))}</span></bdi></p>
            <div className="h-1.5 rounded-full bg-muted overflow-hidden" dir="ltr" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
                <div className={`h-full rounded-full ${tone.bar}`} style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}

/** «أهدافي»: the month on one bar. The light layer is where you should be by today (expected),
 *  the strong one where you are (actual), with the 25/50/75/100 marks and the day each is due. */
export function TwoLineProgress({ target, expected, actual, marks, big }: { target: number; expected: number; actual: number; marks?: QuarterMark[]; big?: boolean }) {
    const t = Math.max(1, Number(target) || 0);
    const e = Math.min(100, (Number(expected) / t) * 100), a = Math.min(100, (Number(actual) / t) * 100);
    const ahead = Number(actual) >= Number(expected);
    const today = baghdadDay();
    return (
        <div className="space-y-1" dir="ltr">
            <div className={`relative ${big ? "h-5" : "h-3.5"} rounded-full bg-muted overflow-hidden`}>
                <div className={`absolute inset-y-0 left-0 rounded-full ${ahead ? "bg-emerald-500/25" : "bg-rose-500/25"}`} style={{ width: `${e}%` }} title="المفروض لحد اليوم" />
                <div className={`absolute left-0 rounded-full ${big ? "inset-y-1" : "inset-y-[3px]"} ${a >= 100 ? "bg-emerald-500" : ahead ? "bg-emerald-600" : "bg-rose-500"}`} style={{ width: `${a}%` }} title="الحقيقي" />
                {(marks || []).filter(m => m.pct < 100).map(m => <div key={m.pct} className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: `${m.pct}%` }} />)}
            </div>
            {marks && marks.length > 0 && <div className="relative h-8 text-[10px] text-muted-foreground tabular-nums">
                {marks.map(m => {
                    const passed = m.date < today, hit = Number(actual) >= Number(m.value);
                    return <div key={m.pct} className={`absolute top-0 flex flex-col ${m.pct === 100 ? "items-end" : "items-center -translate-x-1/2"}`} style={m.pct === 100 ? { right: 0 } : { left: `${m.pct}%` }}>
                        <span className={`font-bold ${hit ? "text-emerald-500" : passed ? "text-rose-500" : ""}`}>{m.pct}%</span>
                        <span>{dm(m.date)}</span>
                    </div>;
                })}
            </div>}
        </div>
    );
}

/** «متقدّم بـ X» / «متأخر بـ X» / «على المطلوب بالضبط». */
export function aheadText(actual: number, expected: number) {
    const d = Math.round((Number(actual) - Number(expected)) * 10) / 10;
    if (d === 0) return { text: "أنت على المطلوب بالضبط", tone: "text-emerald-500" };
    return d > 0 ? { text: `أنت متقدّم عن المطلوب بـ ${dec1(d)}`, tone: "text-emerald-500" } : { text: `أنت متأخر عن المطلوب بـ ${dec1(-d)}`, tone: "text-rose-500" };
}
