"use client";

// The dashboard's card row, under the title and above the stat tiles: two equal columns (one under
// the other on a phone). Reception and supervisors: «أهدافي» (X/Y monthly tasks, ring, discount, bonus
// «؟») + «مهامي». Owner and admin: «متابعة الأهداف» (how many are past 50%, how many lost their
// bonuses to the discount) + «مهامي». «مهامي»: today's daily tasks done of how many, the open ones,
// and for staff the 3 monthly tasks nearest to done. Other roles keep the «مهامي» panel as it was.
// Numbers use 0-9.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, BadgePercent, ListTodo, Target, TrendingUp, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { enNum, rpc } from "@/lib/attendance";
import { pctText, thisMonth, type AccountSummary, type MyGoals, type OverviewRow } from "@/lib/goals";
import { bonusText, GoalLine, nearestGoals, ProgressRing } from "@/components/goals/parts";
import MyTasksPanel from "@/components/MyTasksPanel";

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const cardCls = "glass-card rounded-2xl border border-border p-4 md:p-5 min-w-0 h-full flex flex-col hover:border-rose-500/40 transition-colors";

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
    if (!staff && !manager) return <MyTasksPanel />;
    return <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-5 items-stretch" dir="rtl">
        {staff ? <GoalsCard /> : <TrackCard />}
        <TasksCard employeeId={employeeId} staff={staff} />
    </div>;
}

function Head({ icon, title }: { icon: React.ReactNode; title: string }) {
    return <div className="flex items-center justify-between mb-4">
        <h2 className="font-bold text-lg flex items-center gap-2">{icon}{title}</h2>
        <ArrowLeft size={18} className="text-muted-foreground" />
    </div>;
}
const Empty = ({ children }: { children: React.ReactNode }) => <div className="flex-1 flex items-center justify-center py-6 text-sm text-muted-foreground text-center">{children}</div>;

function GoalsCard() {
    const [g, setG] = useState<MyGoals | null>(null);
    const [s, setS] = useState<AccountSummary | null>(null);
    const [off, setOff] = useState(false);
    useEffect(() => {
        const month = thisMonth();
        Promise.all([rpc("my_goals", { p_month: month }), rpc("my_account_summary", { p_month: month })]).then(([a, b]) => {
            if (a.error) { setOff(true); return; }
            setG(a.data as MyGoals);
            if (!b.error) setS(b.data as AccountSummary);
        });
    }, []);
    const total = g?.goals.length || 0, reached = g?.goals.filter(x => x.reached).length || 0;
    const over = !!g && (g.bonus_cancelled || Number(g.discount_pct) > Number(g.discount_limit || 5));
    return <Link href="/my/goals" className={cardCls}>
        <Head icon={<Target size={20} className="text-rose-500" />} title="أهدافي" />
        {off ? <Empty>المهام الشهرية مو مفعّلة بعد</Empty> : !g ? <Empty>…</Empty> : total === 0 ? <Empty>ما انحددت مهام هذا الشهر بعد</Empty> :
            <div className="flex-1 flex items-center gap-5">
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
    </Link>;
}

type DayTask = { id: string; title: string; status: string; source: string | null; auto_target: number | null; auto_done: number | null; auto_unit: string | null };
function TasksCard({ employeeId, staff }: { employeeId: string; staff: boolean }) {
    const [tasks, setTasks] = useState<DayTask[] | null>(null);
    const [g, setG] = useState<MyGoals | null>(null);
    const load = useCallback(async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the rpc / employee_tasks are newer than the generated types
        await Promise.resolve((supabase as any).rpc("refresh_my_sales_tasks")).catch(() => null);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const t = await (supabase as any).from("employee_tasks").select("id,title,status,source,auto_target,auto_done,auto_unit")
            .eq("employee_id", employeeId).is("deleted_at", null).eq("due_date", dayOf(new Date())).order("created_at", { ascending: false });
        setTasks((t.data || []) as DayTask[]);
        if (staff) { const a = await rpc("my_goals", { p_month: thisMonth() }); if (!a.error) setG(a.data as MyGoals); }
    }, [employeeId, staff]);
    useEffect(() => {
        load(); // eslint-disable-line react-hooks/set-state-in-effect -- loads once the account is known
        const again = () => { load(); };
        window.addEventListener("tasks-changed", again);
        return () => window.removeEventListener("tasks-changed", again);
    }, [load]);

    const done = (tasks || []).filter(t => t.status === "مكتملة").length, total = (tasks || []).length;
    const open = (tasks || []).filter(t => t.status !== "مكتملة").slice(0, 3);
    const near = g ? nearestGoals(g.goals) : [];
    return <Link href="/my/tasks" className={cardCls}>
        <Head icon={<ListTodo size={20} className="text-cyan-400" />} title="مهامي" />
        <div className="flex-1 space-y-4">
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/20">
                <span className="text-sm font-bold text-foreground">اليوم</span>
                <span className="text-sm text-muted-foreground">{tasks === null ? "…" : total > 0
                    ? <>منجزة <b className="text-cyan-400 tabular-nums"><bdi dir="ltr">{enNum(done)} / {enNum(total)}</bdi></b></>
                    : "ماكو مهام يومية اليوم"}</span>
            </div>
            {open.length > 0 && <ul className="space-y-1.5">{open.map(t => {
                const target = Number(t.auto_target || 0), got = Number(t.auto_done || 0);
                return <li key={t.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="truncate">{t.title}</span>
                    {t.source === "auto" && target > 0 && <span className="text-xs text-muted-foreground tabular-nums shrink-0"><bdi dir="ltr">{enNum(got)} / {enNum(target)}</bdi></span>}
                </li>;
            })}</ul>}
            {staff && (g && g.goals.length > 0
                ? near.length === 0 ? <p className="text-sm font-bold text-emerald-500">حققت كل مهامك الشهرية</p>
                    : <div className="space-y-3 pt-1 border-t border-border/60"><p className="text-xs font-bold text-muted-foreground pt-3">الشهرية: الأقرب للتحقيق</p>{near.map(x => <GoalLine key={x.id} x={x} />)}</div>
                : g && <p className="text-sm text-muted-foreground">ما انحددت مهام هذا الشهر بعد</p>)}
        </div>
    </Link>;
}

function TrackCard() {
    const [rows, setRows] = useState<OverviewRow[] | null>(null);
    const [off, setOff] = useState(false);
    useEffect(() => {
        rpc("goals_overview", { p_month: thisMonth() }).then(({ data, error }: { data: OverviewRow[] | null; error: unknown }) => {
            if (error) setOff(true); else setRows(data || []);
        });
    }, []);
    const withGoals = (rows || []).map(r => ({ ...r, goals: r.goals.filter(g => g.status === "published") })).filter(r => r.goals.length > 0);
    const past50 = withGoals.filter(r => overallPct(r.goals) > 50).length;
    const cancelled = (rows || []).filter(r => r.bonus_cancelled).length;
    return <Link href="/goals?tab=track" className={cardCls}>
        <Head icon={<Target size={20} className="text-rose-500" />} title="متابعة الأهداف" />
        {off ? <Empty>المهام الشهرية مو مفعّلة بعد</Empty> : !rows ? <Empty>…</Empty> : withGoals.length === 0 ? <Empty>ما انحددت مهام هذا الشهر بعد</Empty> :
            <div className="flex-1 grid grid-cols-2 gap-3 content-start">
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                    <p className="text-xs text-muted-foreground flex items-center gap-1"><TrendingUp size={13} /> حققوا أكثر من <bdi dir="ltr">50%</bdi></p>
                    <p className="text-2xl font-bold text-emerald-500 tabular-nums mt-1"><bdi dir="ltr">{enNum(past50)} / {enNum(withGoals.length)}</bdi></p>
                </div>
                <div className={`p-3 rounded-xl border ${cancelled ? "bg-rose-500/10 border-rose-500/20" : "bg-muted/40 border-border"}`}>
                    <p className="text-xs text-muted-foreground flex items-center gap-1"><AlertTriangle size={13} /> مكافآتهم ملغاة بسبب الخصم</p>
                    <p className={`text-2xl font-bold tabular-nums mt-1 ${cancelled ? "text-rose-500" : "text-foreground"}`}>{enNum(cancelled)}</p>
                </div>
            </div>}
    </Link>;
}
