"use client";

// Pieces shared by «أهدافي», «مهامي ← الشهرية», «حسابي ← ملخص الشهر» and the dashboard cards.
// Numbers use 0-9 (enNum), as on «دوامي». A bonus the owner did not show is «؟»: its number never
// reaches the browser (my_goals / my_account_summary leave it out).
import { AlertTriangle, BadgePercent, CheckCircle2 } from "lucide-react";
import { enNum } from "@/lib/attendance";
import { dmy, pctText, serviceName, type MyGoal } from "@/lib/goals";

export const bonusText = (bonus: number | null | undefined, hidden: boolean) => (hidden || bonus == null ? "؟" : `${enNum(bonus)} د.ع`);

/** «خصمك هذا الشهر 2.1% من 5.0%», green or red; «يُحسب من …» when the start falls in the month shown. */
export function DiscountBar({ pct, limit, cancelled, from, compact }: { pct: number; limit: number; cancelled: boolean; from?: string | null; compact?: boolean }) {
    const over = cancelled || pct > limit;
    return (
        <div className={`${compact ? "p-3 rounded-xl" : "p-4 rounded-2xl"} border space-y-2 ${over ? "bg-rose-500/10 border-rose-500/40" : "bg-emerald-500/10 border-emerald-500/30"}`}>
            <p className={`flex items-center gap-2 ${compact ? "text-xs" : "text-sm"} font-bold ${over ? "text-rose-500" : "text-emerald-500"}`}>
                <BadgePercent size={compact ? 15 : 18} /> خصمك هذا الشهر <bdi dir="ltr">{pctText(pct)}</bdi> من <bdi dir="ltr">{pctText(limit)}</bdi>
            </p>
            <div className="h-2 rounded-full bg-background/60 overflow-hidden" dir="ltr">
                <div className={`h-full rounded-full ${over ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, (pct / (limit || 5)) * 100)}%` }} />
            </div>
            {over && <p className={`flex items-center gap-2 ${compact ? "text-xs" : "text-sm"} font-bold text-rose-500`}><AlertTriangle size={compact ? 14 : 16} /> المكافآت ملغاة لهذا الشهر</p>}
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
export function GoalCard({ x, cancelled }: { x: MyGoal; cancelled: boolean }) {
    const pct = Math.min(100, Number(x.pct) || 0);
    return (
        <div className={`glass-card p-4 rounded-2xl space-y-3 border ${x.reached ? "border-emerald-500/40" : "border-border"}`}>
            <div className="flex items-start justify-between gap-2">
                <p className="font-bold text-foreground">{serviceName(x.service_key, x.title)}</p>
                {x.reached && <CheckCircle2 size={18} className="text-emerald-500 shrink-0" />}
            </div>
            <p className="text-2xl font-bold text-foreground tabular-nums"><bdi dir="ltr">{enNum(x.achieved)} / {enNum(x.target)}</bdi></p>
            <div className="h-2.5 rounded-full bg-muted overflow-hidden" dir="ltr">
                <div className={`h-full rounded-full ${x.reached ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${pct}%` }} />
            </div>
            <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground tabular-nums"><bdi dir="ltr">{pctText(Number(x.pct))}</bdi></span>
                <span className={`font-bold ${cancelled ? "text-muted-foreground line-through" : "text-amber-500"}`}>المكافأة: {bonusText(x.bonus, x.hidden)}</span>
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
                <span className="font-bold text-foreground truncate">{serviceName(x.service_key, x.title)}</span>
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
