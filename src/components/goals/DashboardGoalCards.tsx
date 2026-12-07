"use client";

// Top of the dashboard. Reception and supervisors: «أهدافي» (X/Y monthly tasks with a ring, the
// discount, the bonus «؟») and «مهامي» (today's daily tasks done of how many, and the 3 monthly tasks
// nearest to done). Owner and admin: «متابعة الأهداف» (how many are past 50%, how many lost their
// bonuses to the discount). Numbers use 0-9. Nothing shows when the goals functions are not there yet.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, BadgePercent, ListTodo, Target, TrendingUp, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { enNum, rpc } from "@/lib/attendance";
import { pctText, thisMonth, type AccountSummary, type MyGoals, type OverviewRow } from "@/lib/goals";
import { bonusText, GoalLine, nearestGoals, ProgressRing } from "@/components/goals/parts";

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const cardCls = "glass-card p-5 rounded-2xl border border-border hover:border-rose-500/40 transition-colors block";

/** An employee's progress in the month: what they did of what was asked, capped per task. */
export const overallPct = (goals: { achieved: number; target: number }[]) => {
    const want = goals.reduce((a, g) => a + Number(g.target || 0), 0);
    const got = goals.reduce((a, g) => a + Math.min(Number(g.achieved || 0), Number(g.target || 0)), 0);
    return want > 0 ? (got / want) * 100 : 0;
};

export default function DashboardGoalCards() {
    const { employeeId, employeeRole } = useAuth();
    const staff = employeeRole === "Receptionist" || employeeRole === "Supervisor";
    const manager = employeeRole === "Owner" || employeeRole === "Admin";
    if (!employeeId) return null;
    if (staff) return <StaffCards employeeId={employeeId} />;
    if (manager) return <TrackCard />;
    return null;
}

function StaffCards({ employeeId }: { employeeId: string }) {
    const [g, setG] = useState<MyGoals | null>(null);
    const [s, setS] = useState<AccountSummary | null>(null);
    const [daily, setDaily] = useState<{ done: number; total: number } | null>(null);
    const [off, setOff] = useState(false);

    const load = useCallback(async () => {
        const month = thisMonth(), today = dayOf(new Date());
        const [a, b, t] = await Promise.all([
            rpc("my_goals", { p_month: month }),
            rpc("my_account_summary", { p_month: month }),
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- employee_tasks is newer than the generated types
            (supabase as any).from("employee_tasks").select("status").eq("employee_id", employeeId).is("deleted_at", null).eq("due_date", today),
        ]);
        if (a.error) { setOff(true); return; }
        setG(a.data as MyGoals);
        if (!b.error) setS(b.data as AccountSummary);
        const rows = (t.data || []) as { status: string }[];
        setDaily({ done: rows.filter(r => r.status === "مكتملة").length, total: rows.length });
    }, [employeeId]);
    useEffect(() => {
        load(); // eslint-disable-line react-hooks/set-state-in-effect -- loads once the account is known
        const again = () => { load(); };
        window.addEventListener("tasks-changed", again);
        return () => window.removeEventListener("tasks-changed", again);
    }, [load]);

    if (off || !g) return null;
    const total = g.goals.length, reached = g.goals.filter(x => x.reached).length;
    const over = g.bonus_cancelled || Number(g.discount_pct) > Number(g.discount_limit || 5);
    const near = nearestGoals(g.goals);

    return <div className="grid grid-cols-1 md:grid-cols-2 gap-4" dir="rtl">
        <Link href="/my/goals" className={cardCls}>
            <div className="flex items-center justify-between mb-4">
                <h2 className="font-bold text-lg flex items-center gap-2"><Target size={20} className="text-rose-500" />أهدافي</h2>
                <ArrowLeft size={18} className="text-muted-foreground" />
            </div>
            {total === 0 ? <p className="text-sm text-muted-foreground py-6 text-center">ما انحددت مهام هذا الشهر بعد</p> :
                <div className="flex items-center gap-5">
                    <ProgressRing value={(reached / total) * 100} size={96} stroke={9} tone={reached === total ? "text-emerald-500" : "text-rose-500"}>
                        <span className="text-xl font-bold tabular-nums"><bdi dir="ltr">{enNum(reached)}/{enNum(total)}</bdi></span>
                    </ProgressRing>
                    <div className="flex-1 min-w-0 space-y-2">
                        <p className="font-bold text-foreground">حققت <bdi dir="ltr" className="tabular-nums">{enNum(reached)}</bdi> من <bdi dir="ltr" className="tabular-nums">{enNum(total)}</bdi> مهمة شهرية</p>
                        <p className={`text-sm font-bold flex items-center gap-1.5 ${over ? "text-rose-500" : "text-emerald-500"}`}>
                            {over ? <AlertTriangle size={15} /> : <BadgePercent size={15} />} الخصم <bdi dir="ltr">{pctText(Number(g.discount_pct))}</bdi> من <bdi dir="ltr">{pctText(Number(g.discount_limit || 5))}</bdi>
                        </p>
                        <p className="text-sm flex items-center gap-1.5"><Wallet size={15} className="text-amber-500" /><span className="text-muted-foreground">المكافأة</span>
                            <span className={`font-bold tabular-nums ${over ? "text-muted-foreground line-through" : "text-amber-500"}`}>{bonusText(s?.bonus, s ? s.bonus_hidden : true)}</span></p>
                    </div>
                </div>}
        </Link>

        <Link href="/my/tasks" className={cardCls}>
            <div className="flex items-center justify-between mb-4">
                <h2 className="font-bold text-lg flex items-center gap-2"><ListTodo size={20} className="text-cyan-400" />مهامي</h2>
                <ArrowLeft size={18} className="text-muted-foreground" />
            </div>
            <div className="space-y-4">
                <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/20">
                    <span className="text-sm font-bold text-foreground">اليوم</span>
                    <span className="text-sm text-muted-foreground">{daily && daily.total > 0
                        ? <>منجزة <b className="text-cyan-400 tabular-nums"><bdi dir="ltr">{enNum(daily.done)} / {enNum(daily.total)}</bdi></b></>
                        : "ماكو مهام يومية اليوم"}</span>
                </div>
                {total === 0 ? <p className="text-sm text-muted-foreground">ما انحددت مهام هذا الشهر بعد</p>
                    : near.length === 0 ? <p className="text-sm font-bold text-emerald-500">حققت كل مهامك الشهرية</p>
                    : <div className="space-y-3">{near.map(x => <GoalLine key={x.id} x={x} />)}</div>}
            </div>
        </Link>
    </div>;
}

function TrackCard() {
    const [rows, setRows] = useState<OverviewRow[] | null>(null);
    useEffect(() => {
        rpc("goals_overview", { p_month: thisMonth() }).then(({ data, error }: { data: OverviewRow[] | null; error: unknown }) => {
            setRows(error ? null : (data || []));
        });
    }, []);
    if (!rows) return null;
    const withGoals = rows.map(r => ({ ...r, goals: r.goals.filter(g => g.status === "published") })).filter(r => r.goals.length > 0);
    const past50 = withGoals.filter(r => overallPct(r.goals) > 50).length;
    const cancelled = rows.filter(r => r.bonus_cancelled).length;
    return <Link href="/goals?tab=track" className={`${cardCls} max-w-xl`} dir="rtl">
        <div className="flex items-center justify-between mb-4">
            <h2 className="font-bold text-lg flex items-center gap-2"><Target size={20} className="text-rose-500" />متابعة الأهداف</h2>
            <ArrowLeft size={18} className="text-muted-foreground" />
        </div>
        {withGoals.length === 0 ? <p className="text-sm text-muted-foreground">ما انحددت مهام هذا الشهر بعد</p> :
            <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                    <p className="text-xs text-muted-foreground flex items-center gap-1"><TrendingUp size={13} /> حققوا أكثر من <bdi dir="ltr">50%</bdi></p>
                    <p className="text-2xl font-bold text-emerald-500 tabular-nums"><bdi dir="ltr">{enNum(past50)} / {enNum(withGoals.length)}</bdi></p>
                </div>
                <div className={`p-3 rounded-xl border ${cancelled ? "bg-rose-500/10 border-rose-500/20" : "bg-muted/40 border-border"}`}>
                    <p className="text-xs text-muted-foreground flex items-center gap-1"><AlertTriangle size={13} /> مكافآتهم ملغاة بسبب الخصم</p>
                    <p className={`text-2xl font-bold tabular-nums ${cancelled ? "text-rose-500" : "text-foreground"}`}>{enNum(cancelled)}</p>
                </div>
            </div>}
    </Link>;
}
