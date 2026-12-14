"use client";

// The home page's card section, under the title and above the stat tiles. Top row (two equal columns,
// one under the other on a phone): «ساحة الورشة» (today / waiting / in-progress / delayed and the
// latest open orders) + «مهامي» (a bar per daily service task from my_daily_tasks, today's tasks done of how many, the open ones, and for staff
// the 3 monthly tasks nearest to done). Full-width row beneath: «الأهداف الشهرية» — reception and
// supervisors see their own progress (ring, discount, bonus «؟»); owner and admin see the overview
// (how many past 50%). Other roles see «مهامي» alone.
// Numbers use 0-9.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, BadgePercent, Clock, ListTodo, Target, TrendingUp, Wallet, Wrench, Receipt } from "lucide-react";
import { orderTimer, timerTone } from "@/lib/orderTimer";
import { auditHref, awaitingAccounting, canOpenAudit } from "@/lib/awaitingAccounting";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { baghdadDay, enNum, rpc } from "@/lib/attendance";
import { pctText, thisMonth, type AccountSummary, type MyDaily, type MyGoals, type OverviewRow } from "@/lib/goals";
import { bonusText, DailyBar, GoalLine, nearestGoals, ProgressRing } from "@/components/goals/parts";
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
    return <div className="space-y-3 md:space-y-5" dir="rtl">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-5 items-stretch">
            <div className="md:col-span-2"><WorkOrdersCard /></div>
            <div className="md:col-span-1"><TasksCard employeeId={employeeId} staff={staff} /></div>
        </div>
        {staff ? <GoalsCard /> : <TrackCard />}
    </div>;
}

/** Summary card for «ساحة الورشة»: open-order counts and the latest open orders. Clicks through. */
type ChipKey = "today" | "waiting" | "in_progress" | "delayed" | "awaiting_accounting";
const ROW_COLS = "id, report_number, status, order_type, is_delayed, workflow_stage, created_at, completed_at, start_time, elapsed_time, estimated_duration, vehicles(make, model, plate_number, clients(name))";
function WorkOrdersCard() {
    const auth = useAuth();
    const { employeeBranchId } = auth;
    // «بانتظار المحاسبة» leads to /audit (on this card's branch); without /audit, to the order itself.
    const canAudit = canOpenAudit(auth);
    type Row = { id: string; report_number: number; status: string; is_delayed: boolean | null; created_at: string;
        workflow_stage?: string | null; order_type?: string | null;
        start_time?: string | null; elapsed_time?: number | null; estimated_duration?: number | null;
        vehicles: { make: string; model: string; plate_number: string; clients?: { name: string } | { name: string }[] | null } | null;
        acc?: boolean };
    const [rows, setRows] = useState<Row[] | null>(null);
    const [accCount, setAccCount] = useState(0);
    const [chip, setChip] = useState<ChipKey | null>(null);
    // One clock for the whole card (one setInterval), as on /work-orders; every order's timer reads it.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, []);
    useEffect(() => {
        // Open orders, and — separately — «بانتظار المحاسبة» exactly as /audit lists it
        // (src/lib/awaitingAccounting.ts), with its full count.
        let open = supabase.from("inspection_reports").select(ROW_COLS)
            .in("status", ["تم الاستلام", "قيد العمل", "متأخر"])
            .or("order_type.is.null,order_type.neq.sale")
            .order("created_at", { ascending: false })
            .limit(300);
        let acc = awaitingAccounting(supabase.from("inspection_reports").select(ROW_COLS, { count: "exact" }))
            .order("completed_at", { ascending: false })
            .limit(30);
        if (employeeBranchId) { open = open.eq("branch_id", employeeBranchId); acc = acc.eq("branch_id", employeeBranchId); }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the join shape is wider than the few fields we read
        Promise.all([open as any, acc as any]).then(([o, a]: { data: any[] | null; error: unknown; count?: number | null }[]) => {
            if (o.error) { setRows([]); return; }
            setRows([...(o.data || []), ...(a.error ? [] : (a.data || []).map(r => ({ ...r, acc: true })))] as Row[]);
            setAccCount(a.error ? 0 : (a.count ?? (a.data || []).length));
        });
    }, [employeeBranchId]);
    const since = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
    const all = rows || [];
    const open = all.filter(r => !r.acc);
    const isDelayed = (r: Row) => r.status === "متأخر" || !!r.is_delayed;
    const counts = {
        today: open.filter(r => new Date(r.created_at).getTime() >= since).length,
        waiting: open.filter(r => r.status === "تم الاستلام").length,
        in_progress: open.filter(r => r.status === "قيد العمل").length,
        delayed: open.filter(isDelayed).length,
        awaiting_accounting: accCount,
    };
    const matchesChip = (r: Row) => {
        if (chip === "awaiting_accounting") return !!r.acc;
        if (r.acc) return false;
        if (!chip) return true;
        if (chip === "today") return new Date(r.created_at).getTime() >= since;
        if (chip === "waiting") return r.status === "تم الاستلام";
        if (chip === "in_progress") return r.status === "قيد العمل";
        if (chip === "delayed") return isDelayed(r);
        return true;
    };
    const recent = all.filter(matchesChip).slice(0, 6);
    // The status, as the 3px stripe on the card's right edge (same colours as the chips / the system).
    const stKind = (r: Row) => r.acc
        ? { label: "بانتظار المحاسبة", stripe: "bg-indigo-500" }
        : isDelayed(r) ? { label: "متأخرة", stripe: "bg-rose-500" }
            : r.status === "قيد العمل" ? { label: "قيد العمل", stripe: "bg-emerald-500" }
                : { label: "انتظار", stripe: "bg-amber-500" };
    const pad = (n: number) => String(n).padStart(2, "0");
    const hourOf = (iso: string) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    // Bottom line — today: the time only; another day: the date and the time.
    const openedAt = (iso: string) => {
        const d = new Date(iso);
        return d.getTime() >= since ? hourOf(iso) : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hourOf(iso)}`;
    };
    const clientName = (r: Row) => {
        const c = r.vehicles?.clients;
        if (!c) return "";
        return (Array.isArray(c) ? c[0]?.name : c.name) || "";
    };
    const chipTitle: Record<ChipKey, string> = {
        today: "أوامر اليوم",
        waiting: "أوامر الانتظار",
        in_progress: "أوامر قيد العمل",
        delayed: "الأوامر المتأخرة",
        awaiting_accounting: "أوامر بانتظار المحاسبة",
    };
    return <div className="glass-card rounded-2xl border border-border p-4 md:p-5 min-w-0 h-full flex flex-col">
        <div className="flex items-center justify-between mb-4">
            <h2 className="font-bold text-lg flex items-center gap-2"><Wrench size={22} className="text-amber-400" />ساحة الورشة</h2>
            <Link href={chip === "awaiting_accounting" && canAudit ? auditHref({ branchId: employeeBranchId }) : "/work-orders"} className="text-muted-foreground hover:text-rose-400 transition-colors flex items-center gap-1 text-xs">
                الكل <ArrowLeft size={14} />
            </Link>
        </div>
        {!rows ? <Empty>…</Empty> : <div className="flex-1 flex flex-col gap-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 md:gap-3">
                <WoChipBtn active={chip === "today"} onClick={() => setChip(chip === "today" ? null : "today")}
                    icon={<ListTodo size={16} />} label="اليوم" value={counts.today}
                    tone="text-blue-400 bg-blue-500/10 border-blue-500/20"
                    activeTone="text-blue-400 bg-blue-500/20 border-blue-500/60 ring-2 ring-blue-500/30" />
                <WoChipBtn active={chip === "waiting"} onClick={() => setChip(chip === "waiting" ? null : "waiting")}
                    icon={<Clock size={16} />} label="الانتظار" value={counts.waiting}
                    tone="text-amber-400 bg-amber-500/10 border-amber-500/20"
                    activeTone="text-amber-400 bg-amber-500/20 border-amber-500/60 ring-2 ring-amber-500/30" />
                <WoChipBtn active={chip === "in_progress"} onClick={() => setChip(chip === "in_progress" ? null : "in_progress")}
                    icon={<Wrench size={16} />} label="قيد العمل" value={counts.in_progress}
                    tone="text-emerald-400 bg-emerald-500/10 border-emerald-500/20"
                    activeTone="text-emerald-400 bg-emerald-500/20 border-emerald-500/60 ring-2 ring-emerald-500/30" />
                <WoChipBtn active={chip === "delayed"} onClick={() => setChip(chip === "delayed" ? null : "delayed")}
                    icon={<AlertTriangle size={16} />} label="متأخرة" value={counts.delayed}
                    tone="text-rose-400 bg-rose-500/10 border-rose-500/20"
                    activeTone="text-rose-400 bg-rose-500/20 border-rose-500/60 ring-2 ring-rose-500/30" />
                <WoChipBtn active={chip === "awaiting_accounting"} onClick={() => setChip(chip === "awaiting_accounting" ? null : "awaiting_accounting")}
                    icon={<Receipt size={16} />} label="المحاسبة" value={counts.awaiting_accounting}
                    tone="text-indigo-400 bg-indigo-500/10 border-indigo-500/20"
                    activeTone="text-indigo-400 bg-indigo-500/20 border-indigo-500/60 ring-2 ring-indigo-500/30" />
            </div>
            <div className="pt-1 border-t border-border/60 space-y-3">
                <div className="flex items-center justify-between pt-2">
                    <p className="text-xs font-bold text-muted-foreground">{chip ? chipTitle[chip] : "آخر الأوامر المفتوحة"}</p>
                    {chip && <button type="button" onClick={() => setChip(null)}
                        className="text-[11px] text-muted-foreground hover:text-rose-400 transition-colors">مسح</button>}
                </div>
                {recent.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-6">ماكو أوامر ضمن هذا الفلتر</p>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3">
                        {recent.map(o => {
                            const s = stKind(o);
                            const name = clientName(o);
                            const plate = o.vehicles?.plate_number?.trim();
                            // The live countdown, same as the /work-orders cards (src/lib/orderTimer.ts); it only
                            // runs while the order is in progress — otherwise the opening hour takes its place.
                            const t = orderTimer(o, now);
                            const live = !o.acc && o.status === "قيد العمل" && t.hasEstimate;
                            const late = !o.acc && (isDelayed(o) || (live && t.isTimerDanger));
                            const href = o.acc && canAudit ? auditHref({ branchId: employeeBranchId, orderId: o.id }) : `/work-orders/${o.id}`;
                            return <Link key={o.id} href={href} title={s.label}
                                className={`relative block rounded-xl bg-card/50 border ${late ? "border-rose-500/60 ring-1 ring-rose-500/20" : "border-border"} py-2.5 pr-4 pl-3 overflow-hidden transition-colors hover:bg-card`}>
                                <span aria-hidden className={`absolute right-0 inset-y-0 w-[3px] ${s.stripe}`} />
                                <div className="flex items-center justify-between gap-3">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <p className="text-sm font-bold text-foreground truncate min-w-0">{o.vehicles ? `${o.vehicles.make} ${o.vehicles.model}` : "—"}</p>
                                            {plate && <span className="shrink-0 max-w-[55%] truncate text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-muted/60 border border-border text-muted-foreground"><bdi dir="ltr">{plate}</bdi></span>}
                                        </div>
                                        {name && <p className="text-xs text-muted-foreground truncate mt-0.5">{name}</p>}
                                    </div>
                                    {live
                                        ? <bdi dir="ltr" className={`shrink-0 text-xl font-black font-mono tabular-nums ${timerTone(t.isTimerDanger)}`}>{t.display}</bdi>
                                        : <bdi dir="ltr" className="shrink-0 text-base font-bold font-mono tabular-nums text-muted-foreground" title="وقت الفتح">{hourOf(o.created_at)}</bdi>}
                                </div>
                                <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums font-mono mt-1.5">
                                    <bdi dir="ltr">#{enNum(o.report_number)}</bdi>
                                    <bdi dir="ltr" title="وقت الفتح"><Clock size={10} className="inline ml-0.5" />{openedAt(o.created_at)}</bdi>
                                </div>
                            </Link>;
                        })}
                    </div>
                )}
            </div>
        </div>}
    </div>;
}

function WoChipBtn({ active, onClick, icon, label, value, tone, activeTone }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; value: number; tone: string; activeTone: string }) {
    return <button type="button" onClick={onClick}
        className={`p-2 rounded-xl border text-center transition-all ${active ? activeTone : `${tone} hover:brightness-125`}`}>
        <div className="flex items-center justify-center gap-1 text-xs font-bold leading-none">{icon}{label}</div>
        <div className="text-xl font-bold tabular-nums mt-1 leading-none">{enNum(value)}</div>
    </button>;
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
    return <Link href="/my/goals" className={cardCls}>
        <Head icon={<Target size={20} className="text-rose-500" />} title="الأهداف الشهرية" />
        {off ? <Empty>المهام الشهرية مو مفعّلة بعد</Empty> : !g ? <Empty>…</Empty> : total === 0 ? <Empty>ما انحددت مهام هذا الشهر بعد</Empty> :
            <div className="flex-1 flex items-center gap-5">
                <ProgressRing value={(reached / total) * 100} size={96} stroke={9} tone={reached === total ? "text-emerald-500" : "text-rose-500"}>
                    <span className="text-xl font-bold tabular-nums"><bdi dir="ltr">{enNum(reached)}/{enNum(total)}</bdi></span>
                </ProgressRing>
                <div className="flex-1 min-w-0 space-y-2">
                    <p className="font-bold text-foreground">حققت <bdi dir="ltr" className="tabular-nums">{enNum(reached)}</bdi> من <bdi dir="ltr" className="tabular-nums">{enNum(total)}</bdi> مهمة شهرية</p>
                    <p className="text-sm font-bold flex items-center gap-1.5 text-muted-foreground">
                        <BadgePercent size={15} /> الخصم <bdi dir="ltr">{pctText(Number(g.discount_pct))}</bdi>
                    </p>
                    <p className="text-sm flex items-center gap-1.5"><Wallet size={15} className="text-amber-500" /><span className="text-muted-foreground">المكافأة</span>
                        <span className="font-bold tabular-nums text-amber-500">{bonusText(s?.bonus, s ? s.bonus_hidden : true)}</span></p>
                </div>
            </div>}
    </Link>;
}

type DayTask = { id: string; title: string; status: string; source: string | null; auto_target: number | null; auto_done: number | null; auto_unit: string | null };
function TasksCard({ employeeId, staff }: { employeeId: string; staff: boolean }) {
    const [tasks, setTasks] = useState<DayTask[] | null>(null);
    const [g, setG] = useState<MyGoals | null>(null);
    const [daily, setDaily] = useState<MyDaily | null>(null);
    const load = useCallback(async () => {
        // The daily service tasks (20261242); nothing when the database does not have them.
        rpc("my_daily_tasks", { p_day: baghdadDay() }).then((r: { data: unknown; error: unknown }) => setDaily(r.error ? null : r.data as MyDaily));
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
            {daily && daily.tasks.length > 0 && <div className="space-y-3">{daily.tasks.map(t => <DailyBar key={t.id} t={t} />)}</div>}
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
    return <Link href="/goals?tab=track" className={cardCls}>
        <Head icon={<Target size={20} className="text-rose-500" />} title="الأهداف الشهرية" />
        {off ? <Empty>المهام الشهرية مو مفعّلة بعد</Empty> : !rows ? <Empty>…</Empty> : withGoals.length === 0 ? <Empty>ما انحددت مهام هذا الشهر بعد</Empty> :
            <div className="flex-1 grid grid-cols-1 gap-3 content-start">
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                    <p className="text-xs text-muted-foreground flex items-center gap-1"><TrendingUp size={13} /> حققوا أكثر من <bdi dir="ltr">50%</bdi></p>
                    <p className="text-2xl font-bold text-emerald-500 tabular-nums mt-1"><bdi dir="ltr">{enNum(past50)} / {enNum(withGoals.length)}</bdi></p>
                </div>
            </div>}
    </Link>;
}
