"use client";

// The left side of «المستشار الذكي»: today's goals (my_daily_tasks, as «مهامي») in order of importance.
// - «الباقي»: the goals not reached yet, the most urgent first: what is left today, then how far
//   behind the month is. Under each, the cars in the yard now whose order does not have that service
//   yet, so the supervisor knows where to offer it.
// - «كمّلت»: the goals reached today, ticked, at the bottom.
// Reloads every minute, on focus and on any change to the work orders.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Car, CheckCircle2, Loader2, Target } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { useBranchFilter } from "@/lib/useBranchFilter";
import { attendanceMissing, baghdadDay, dbMessage, enNum, rpc } from "@/lib/attendance";
import { CORE_SERVICES, dailyNeed, type DailyTask, type MyDaily } from "@/lib/goals";

type YardCar = { id: string; report_number: number; bay: string | null; car: string; has: Set<string> };

const coreRank = (k: string) => { const i = CORE_SERVICES.indexOf(k); return i < 0 ? 99 : i; };
const leftToday = (t: DailyTask) => Math.max(0, dailyNeed(t) - (Number(t.done_today) || 0));
const monthGap = (t: DailyTask) => Math.max(0, (Number(t.target_month) || 0) - (Number(t.done_month) || 0));

/** Most urgent first: most left today, then furthest behind on the month, then the main services. */
function byImportance(a: DailyTask, b: DailyTask) {
    return leftToday(b) - leftToday(a) || monthGap(b) - monthGap(a) || coreRank(a.service_key) - coreRank(b.service_key);
}

export default function GoalsPanel({ tall = false }: { tall?: boolean }) {
    const { employeeId, employeeRole, employeeBranchId } = useAuth();
    const [selectedBranchId] = useBranchFilter();
    const isBranchAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const branchId = isBranchAdmin ? (selectedBranchId || null) : employeeBranchId;

    const [daily, setDaily] = useState<MyDaily | null>(null);
    const [yard, setYard] = useState<YardCar[]>([]);
    const [error, setError] = useState("");
    const [missing, setMissing] = useState(false);
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        if (!employeeId) return;
        let q = supabase.from("inspection_reports")
            .select("id, report_number, bay_number, selected_services, vehicles (make, model)")
            .not("status", "in", "(\"تم الانتهاء\",\"ملغى\")")
            .or("order_type.is.null,order_type.neq.sale")
            .order("created_at", { ascending: true })
            .limit(60);
        if (branchId) q = q.eq("branch_id", branchId);
        const [r, y] = await Promise.all([rpc("my_daily_tasks", { p_day: baghdadDay() }), q]);
        if (r.error) { if (attendanceMissing(r.error, r.status)) setMissing(true); else setError(dbMessage(r.error)); }
        else { setDaily(r.data as MyDaily); setError(""); }
        type Row = { id: string; report_number: number; bay_number: string | null; selected_services: unknown; vehicles: { make?: string; model?: string } | null };
        setYard(((y.data || []) as unknown as Row[]).map(o => {
            const svc = (Array.isArray(o.selected_services) ? (o.selected_services[0] as { services?: Record<string, { status?: string }> })?.services : null) || {};
            const has = new Set(Object.entries(svc).filter(([, v]) => v && typeof v === "object" && v.status === "يحتاج تغيير").map(([k]) => k));
            return { id: o.id, report_number: o.report_number, bay: o.bay_number, car: [o.vehicles?.make, o.vehicles?.model].filter(Boolean).join(" "), has };
        }));
        setLoading(false);
    }, [employeeId, branchId]);

    useEffect(() => {
        void Promise.resolve().then(load);
        const t = setInterval(load, 60_000);
        const onFocus = () => load();
        window.addEventListener("focus", onFocus);
        let debounce: ReturnType<typeof setTimeout> | null = null;
        const channel = supabase.channel("advisor_goals_realtime")
            .on("postgres_changes", { event: "*", schema: "public", table: "inspection_reports" }, () => {
                if (debounce) clearTimeout(debounce);
                debounce = setTimeout(load, 800);
            })
            .subscribe();
        return () => {
            clearInterval(t);
            window.removeEventListener("focus", onFocus);
            if (debounce) clearTimeout(debounce);
            supabase.removeChannel(channel);
        };
    }, [load]);

    const tasks = (daily?.tasks || []).filter(t => dailyNeed(t) > 0);
    const remaining = tasks.filter(t => leftToday(t) > 0).sort(byImportance);
    const finished = tasks.filter(t => leftToday(t) === 0).sort((a, b) => coreRank(a.service_key) - coreRank(b.service_key));

    return (
        <section className="flex flex-col rounded-xl border border-border bg-background/40 min-h-0">
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
                <h3 className="font-bold text-sm flex items-center gap-2"><Target size={16} className="text-emerald-400" /> أهداف اليوم حسب الأهمية</h3>
                {tasks.length > 0 && (
                    <span className="text-xs text-muted-foreground">كمّلت <bdi dir="ltr" className="tabular-nums">{enNum(finished.length)}/{enNum(tasks.length)}</bdi></span>
                )}
            </div>
            <div className={`flex-1 overflow-y-auto p-3 space-y-3 ${tall ? "max-h-[65vh]" : "max-h-96"}`}>
                {loading ? <div className="flex justify-center py-6"><Loader2 className="animate-spin text-muted-foreground" /></div>
                    : error ? <p className="text-sm text-rose-400">{error}</p>
                    : missing || tasks.length === 0 ? (
                        <div className="text-sm text-muted-foreground space-y-2">
                            <p>ما انحددت إلك أهداف يومية اليوم.</p>
                            {isBranchAdmin && <Link href="/sales-plan" className="text-emerald-400 font-bold inline-flex items-center gap-1">تحديد الأهداف من خطة المبيعات <ArrowLeft size={14} /></Link>}
                        </div>
                    ) : (
                        <>
                            {remaining.length > 0 ? (
                                <div className="space-y-2">
                                    <p className="text-xs font-bold text-muted-foreground">الباقي — الأهم أولاً</p>
                                    {remaining.map((t, i) => {
                                        const need = dailyNeed(t);
                                        const done = Number(t.done_today) || 0;
                                        const cars = yard.filter(c => !c.has.has(t.service_key));
                                        return (
                                            <div key={t.id} className={`rounded-xl border p-3 space-y-2 ${i === 0 ? "border-rose-500/40 bg-rose-500/5" : "border-border"}`}>
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="font-bold text-sm flex items-center gap-2">
                                                        <span className={`w-6 h-6 rounded-full text-xs flex items-center justify-center shrink-0 ${i === 0 ? "bg-rose-500 text-white" : "bg-muted text-foreground"}`}>{enNum(i + 1)}</span>
                                                        {t.title}
                                                    </span>
                                                    <span className="text-xs text-muted-foreground shrink-0">باقي <b className="text-foreground text-sm tabular-nums">{enNum(need - done)}</b></span>
                                                </div>
                                                <div className="h-2 rounded-full bg-muted overflow-hidden">
                                                    <div className="h-full bg-amber-500" style={{ width: `${Math.min(100, (done / need) * 100)}%` }} />
                                                </div>
                                                <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
                                                    <span>اليوم <bdi dir="ltr">{enNum(done)}/{enNum(need)}</bdi></span>
                                                    <span>الشهر <bdi dir="ltr">{enNum(Number(t.done_month) || 0)}/{enNum(Number(t.target_month) || 0)}</bdi></span>
                                                </div>
                                                {cars.length > 0 && (
                                                    <div className="flex flex-wrap gap-1.5 pt-1">
                                                        <span className="text-[11px] text-muted-foreground flex items-center gap-1"><Car size={12} /> تگدر تعرضها على:</span>
                                                        {cars.slice(0, 6).map(c => (
                                                            <Link key={c.id} href={`/work-orders/${c.id}`}
                                                                className="text-[11px] px-2 py-0.5 rounded-lg bg-muted hover:bg-blue-500/15 hover:text-blue-300 transition-colors">
                                                                {c.car || `#${c.report_number}`}{c.bay ? ` · ${c.bay}` : ""}
                                                            </Link>
                                                        ))}
                                                        {cars.length > 6 && <span className="text-[11px] text-muted-foreground">+{enNum(cars.length - 6)}</span>}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <p className="text-sm font-bold text-emerald-400 flex items-center gap-2"><CheckCircle2 size={16} /> كمّلت كل أهداف اليوم 👏</p>
                            )}
                            {finished.length > 0 && (
                                <div className="space-y-1.5">
                                    <p className="text-xs font-bold text-muted-foreground">كمّلت</p>
                                    {finished.map(t => (
                                        <div key={t.id} className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2">
                                            <span className="text-sm font-bold flex items-center gap-2 text-emerald-300"><CheckCircle2 size={16} /> {t.title}</span>
                                            <span className="text-xs tabular-nums text-muted-foreground"><bdi dir="ltr">{enNum(Number(t.done_today) || 0)}/{enNum(dailyNeed(t))}</bdi></span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
            </div>
        </section>
    );
}
