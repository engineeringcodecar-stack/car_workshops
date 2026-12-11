"use client";

// «أهدافي»: the month at a glance. «حققت X من Y مهمة شهرية» with a ring, the discount bar (with
// «يُحسب من …»), the bonus due («؟» or the number, as my_account_summary gives it) and the 3 monthly
// tasks nearest to done, with a link to all of them in «مهامي ← الشهرية». The monthly task cards
// moved to «مهامي», «ملخص حسابي» to «حسابي الشخصي ← ملخص الشهر». Numbers use 0-9.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2, Target, Wallet } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { attendanceMissing, dbMessage, enNum, rpc } from "@/lib/attendance";
import { fromInMonth, monthLabel, thisMonth, type AccountSummary, type MyGoals } from "@/lib/goals";
import { bonusText, DiscountBar, GoalLine, nearestGoals, ProgressRing } from "@/components/goals/parts";

export default function MyGoalsPage() {
    const { employeeId, loading: authLoading } = useAuth();
    const [goals, setGoals] = useState<MyGoals | null>(null);
    const [summary, setSummary] = useState<AccountSummary | null>(null);
    const [missing, setMissing] = useState(false);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        if (!employeeId) return;
        setLoading(true); setError("");
        const month = thisMonth();
        const [g, s] = await Promise.all([rpc("my_goals", { p_month: month }), rpc("my_account_summary", { p_month: month })]);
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
    const cancelled = !!goals?.bonus_cancelled;
    const near = nearestGoals(list);

    return <main className="min-h-screen p-5 md:p-8 font-ibm" dir="rtl"><div className="max-w-3xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Target size={28} /></div>
            <div><h1 className="text-2xl md:text-3xl font-bold font-display">أهدافي</h1>
                <p className="text-muted-foreground text-sm">{missing ? "الأهداف مو مفعّلة بعد." : monthLabel(thisMonth())}</p></div>
        </header>

        {error && <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>}
        {!missing && (loading ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div> : goals && <>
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
                        <span className={`text-lg font-bold tabular-nums ${cancelled ? "text-muted-foreground line-through" : "text-amber-500"}`}>{bonusText(summary?.bonus, summary ? summary.bonus_hidden : true)}</span>
                    </div>
                </div>
            </section>

            <DiscountBar pct={Number(goals.discount_pct)} limit={Number(goals.discount_limit || 5)} cancelled={cancelled} from={fromInMonth(goals.discount_from, goals.month || thisMonth())} />

            {total > 0 && <section className="glass-card p-5 rounded-2xl space-y-4">
                <div className="flex items-center justify-between gap-3">
                    <h2 className="font-bold text-foreground">أقرب المهام للتحقيق</h2>
                    <Link href="/my/tasks?tab=monthly" className="text-sm font-bold text-rose-500 flex items-center gap-1">كل المهام <ArrowLeft size={16} /></Link>
                </div>
                {near.length === 0
                    ? <p className="text-sm text-emerald-500 font-bold">حققت كل مهامك الشهرية</p>
                    : near.map(x => <GoalLine key={x.id} x={x} />)}
            </section>}
        </>)}
    </div></main>;
}
