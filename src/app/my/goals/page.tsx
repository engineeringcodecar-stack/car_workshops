"use client";

// «أهدافي»: the monthly target, the running total of the daily tasks in «مهامي». «حققت X من Y مهمة
// شهرية» with a ring and the bonus due («؟» or the number, as my_account_summary gives it); then
// «أنت متقدّم/متأخر عن المطلوب بـ X» with the month on a two-layer bar (where you should be by today,
// light; where you are, strong; 25/50/75/100 marks with their days), the discount bar, and the same
// bar for every service, with «تحتاج X باليوم حتى تلحك» (smart_target from my_daily_tasks) when behind
// the daily figure. «ملخص حسابي» is in «حسابي الشخصي ← ملخص الشهر». Numbers use 0-9.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2, Target, Wallet } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { attendanceMissing, baghdadDay, dbMessage, enNum, rpc } from "@/lib/attendance";
import { dailyNeed, dec1, fromInMonth, isBranchGoal, monthLabel, serviceName, thisMonth, type AccountSummary, type DailyTask, type MyDaily, type MyGoal, type MyGoals } from "@/lib/goals";
import { aheadText, bonusText, BranchBadge, DiscountBar, ProgressRing, TwoLineProgress } from "@/components/goals/parts";

export default function MyGoalsPage() {
    const { employeeId, loading: authLoading } = useAuth();
    const [goals, setGoals] = useState<MyGoals | null>(null);
    const [summary, setSummary] = useState<AccountSummary | null>(null);
    // smart_target by task id: what a day needs from today to catch up with the month.
    const [catchUp, setCatchUp] = useState<Record<string, DailyTask>>({});
    const [missing, setMissing] = useState(false);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        if (!employeeId) return;
        setLoading(true); setError("");
        const month = thisMonth();
        const [g, s, d] = await Promise.all([rpc("my_goals", { p_month: month }), rpc("my_account_summary", { p_month: month }),
                                             rpc("my_daily_tasks", { p_day: baghdadDay() })]);
        setCatchUp(d.error ? {} : Object.fromEntries(((d.data as MyDaily)?.tasks || []).map(t => [t.id, t])));
        if (g.error && attendanceMissing(g.error, g.status)) { setMissing(true); setLoading(false); return; }
        if (g.error) setError(dbMessage(g.error)); else setGoals(g.data as MyGoals);
        if (s.error) setError(dbMessage(s.error)); else setSummary(s.data as AccountSummary);
        setLoading(false);
    }, [employeeId]);
    useEffect(() => { if (!authLoading) load(); }, [authLoading, load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data once auth is ready

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!employeeId) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">لا يوجد ملف موظف مرتبط بهذا الحساب. راجع الإدارة.</div></div>;

    const list = goals?.goals || [];
    const total = list.length, reached = list.filter(x => x.reached).length;

    return <main className="min-h-screen p-5 md:p-8 font-ibm" dir="rtl"><div className="max-w-3xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Target size={28} /></div>
            <div><h1 className="text-2xl md:text-3xl font-bold font-display">أهدافي</h1>
                <p className="text-muted-foreground text-sm">{missing ? "الأهداف مو مفعّلة بعد." : monthLabel(thisMonth())}</p></div>
        </header>

        {error && <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>}
        {!missing && (loading ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div> : goals && <>
            {total > 0 && goals.total && <TotalCard g={goals} />}

            <section className="glass-card p-6 rounded-2xl flex flex-col sm:flex-row items-center gap-6">
                <ProgressRing value={total ? (reached / total) * 100 : 0} size={148} stroke={12} tone={total && reached === total ? "text-emerald-500" : "text-rose-500"}>
                    <span className="text-3xl font-bold text-foreground tabular-nums"><bdi dir="ltr">{enNum(reached)}/{enNum(total)}</bdi></span>
                    <span className="text-[11px] text-muted-foreground">مهمة</span>
                </ProgressRing>
                <div className="flex-1 w-full space-y-3 text-center sm:text-right">
                    {total === 0
                        ? <p className="text-lg font-bold text-foreground">ما انحددت مهام هذا الشهر بعد</p>
                        : <p className="text-xl md:text-2xl font-bold text-foreground">حققت <bdi dir="ltr" className="tabular-nums">{enNum(reached)}</bdi> من <bdi dir="ltr" className="tabular-nums">{enNum(total)}</bdi> مهمة شهرية</p>}
                    <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30">
                        <Wallet size={16} className="text-amber-500" />
                        <span className="text-sm text-muted-foreground">المكافأة المستحقة</span>
                        <span className="text-lg font-bold tabular-nums text-amber-500">{bonusText(summary?.bonus, summary ? summary.bonus_hidden : true)}</span>
                    </div>
                </div>
            </section>

            <DiscountBar pct={Number(goals.discount_pct)} from={fromInMonth(goals.discount_from, goals.month || thisMonth())} />

            {total > 0 && <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                    <h2 className="font-bold text-foreground">لكل خدمة</h2>
                    <Link href="/my/tasks" className="text-sm font-bold text-rose-500 flex items-center gap-1">مهام اليوم <ArrowLeft size={16} /></Link>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {list.map(x => <ServiceGoal key={x.id} x={x} day={catchUp[x.id]} />)}
                </div>
            </section>}
        </>)}
    </div></main>;
}

/** All services together: ahead/behind, and the two-layer bar with the quarter marks. */
function TotalCard({ g }: { g: MyGoals }) {
    const t = g.total!, a = aheadText(t.actual, t.expected);
    return <section className="glass-card p-5 rounded-2xl space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
            <p className={`text-lg md:text-xl font-bold ${a.tone}`}>{a.text}</p>
            <p className="text-xs text-muted-foreground">يوم العمل <bdi dir="ltr" className="tabular-nums">{enNum(g.workdays_elapsed || 0)}/{enNum(g.workdays || 0)}</bdi></p>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center">
            <Figure label="المنجز" value={enNum(t.actual)} strong />
            <Figure label="المفروض لحد اليوم" value={dec1(t.expected)} />
            <Figure label="هدف الشهر" value={enNum(t.target)} />
        </div>
        <TwoLineProgress target={t.target} expected={t.expected} actual={t.actual} marks={t.quarter_marks} big />
        <Legend />
    </section>;
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
    return <div className="rounded-xl bg-muted/40 p-2">
        <p className={`text-xl font-bold tabular-nums ${strong ? "text-foreground" : "text-muted-foreground"}`}><bdi dir="ltr">{value}</bdi></p>
        <p className="text-[11px] text-muted-foreground">{label}</p>
    </div>;
}

function Legend() {
    return <div className="flex flex-wrap gap-4 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-full bg-emerald-600" />الحقيقي</span>
        <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-full bg-emerald-500/25 border border-emerald-500/40" />المفروض لحد اليوم</span>
    </div>;
}

/** One service: done / month target, the daily figure, ahead/behind, the bar and the bonus. */
function ServiceGoal({ x, day }: { x: MyGoal; day?: DailyTask }) {
    const need = day ? Number(day.smart_target) : 0;
    const actual = Number(x.actual ?? x.achieved), expected = Number(x.expected ?? 0), a = aheadText(actual, expected);
    return <div className={`glass-card p-4 rounded-2xl space-y-3 border ${x.reached ? "border-emerald-500/40" : "border-border"}`}>
        <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
                <p className="font-bold text-foreground">{serviceName(x.service_key, x.title)}</p>
                <BranchBadge scope={x.scope} />
            </div>
            <span className="text-xl font-bold tabular-nums text-foreground shrink-0"><bdi dir="ltr">{enNum(actual)} / {enNum(x.target)}</bdi></span>
        </div>
        <TwoLineProgress target={x.target} expected={expected} actual={actual} marks={x.quarter_marks} />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className={`font-bold ${a.tone}`}>{isBranchGoal(x) ? a.text.replace("أنت ", "الفرع ") : a.text.replace("أنت ", "")}</span>
            {x.daily_target != null && <span className="text-muted-foreground">اليومي <bdi dir="ltr" className="tabular-nums">{dec1(x.daily_target)}</bdi></span>}
            <span className="font-bold text-amber-500">المكافأة: {bonusText(x.bonus, x.hidden)}</span>
        </div>
        {day && !x.reached && need > dailyNeed(day) && <p className="text-xs text-amber-500">تحتاج <bdi dir="ltr" className="tabular-nums font-bold">{enNum(need)}</bdi> باليوم {actual >= expected ? "حتى تكمّل الهدف" : "حتى تلحك"}</p>}
    </div>;
}
