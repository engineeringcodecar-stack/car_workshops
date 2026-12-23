"use client";

// «مهام اليوم للأفرع» (owner, 2026-12-23): today's daily tasks of every employee, by branch, from
// daily_tasks_overview (20261282): Owner/Admin every branch (the sidebar's branch when one is picked), a
// branch manager their own. Same figures as each employee's «مهام اليوم». Refreshes every minute and on focus.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Loader2, UsersRound } from "lucide-react";
import { useBranchFilter } from "@/lib/useBranchFilter";
import { attendanceMissing, baghdadDay, dbMessage, enNum, rpc } from "@/lib/attendance";
import { sortDaily, type DailyTask } from "@/lib/goals";
import { DailyTile } from "@/components/goals/parts";
import { branchLabel } from "@/lib/branchLabel";

type Emp = { employee_id: string; name: string; branch_id: string | null; branch_name: string | null; tasks: DailyTask[]; n: number; done: number };
type Overview = { day: string; workdays_left: number; employees: Emp[] };

export default function TeamDailyTasks() {
    const [branch] = useBranchFilter();
    const [d, setD] = useState<Overview | null>(null);
    const [error, setError] = useState("");
    const [missing, setMissing] = useState(false);
    const [loading, setLoading] = useState(true);
    const [open, setOpen] = useState<Record<string, boolean>>({});

    const load = useCallback(async () => {
        const r = await rpc("daily_tasks_overview", { p_day: baghdadDay(), p_branch: branch || null });
        if (r.error) { if (attendanceMissing(r.error, r.status)) setMissing(true); else setError(dbMessage(r.error)); }
        else { setD(r.data as Overview); setError(""); }
        setLoading(false);
    }, [branch]);
    useEffect(() => {
        load(); // eslint-disable-line react-hooks/set-state-in-effect -- loads once, then every minute
        const t = setInterval(load, 60_000);
        const onFocus = () => load();
        window.addEventListener("focus", onFocus);
        return () => { clearInterval(t); window.removeEventListener("focus", onFocus); };
    }, [load]);

    const branches = useMemo(() => {
        const m = new Map<string, Emp[]>();
        (d?.employees || []).forEach(e => { const k = e.branch_name || "بلا فرع"; m.set(k, [...(m.get(k) || []), e]); });
        return [...m.entries()];
    }, [d]);
    if (missing) return null;
    const all = d?.employees || [];
    const n = all.reduce((a, e) => a + Number(e.n), 0), done = all.reduce((a, e) => a + Number(e.done), 0);

    return <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
            <h2 className="font-bold text-foreground flex items-center gap-2"><UsersRound size={18} className="text-rose-500" />مهام اليوم للأفرع</h2>
            {n > 0 && <span className="text-xs text-muted-foreground">منجز <bdi dir="ltr" className="tabular-nums">{enNum(done)}/{enNum(n)}</bdi> مهمة • {enNum(all.length)} موظف</span>}
        </div>
        {loading ? <div className="flex justify-center py-6"><Loader2 className="animate-spin text-muted-foreground" /></div>
        : error ? <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>
        : all.length === 0 ? <div className="glass-card p-5 rounded-2xl text-sm text-muted-foreground">ما اكو مهام يومية منشورة هذا الشهر{branch ? " بهذا الفرع" : ""}.</div>
        : branches.map(([bn, emps]) => {
            const bnN = emps.reduce((a, e) => a + Number(e.n), 0), bnDone = emps.reduce((a, e) => a + Number(e.done), 0);
            return <div key={bn} className="glass-card rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3">
                    <b>{branchLabel(bn)}</b>
                    <span className="text-xs text-muted-foreground">منجز <bdi dir="ltr" className="tabular-nums">{enNum(bnDone)}/{enNum(bnN)}</bdi></span>
                </div>
                <div className="divide-y divide-border/60">
                    {emps.map(e => {
                        const isOpen = !!open[e.employee_id];
                        const pct = Number(e.n) ? Math.round(Number(e.done) / Number(e.n) * 100) : 100;
                        const tasks = sortDaily(e.tasks).filter(t => Number(t.daily_target) > 0);
                        return <div key={e.employee_id}>
                            <button type="button" onClick={() => setOpen(o => ({ ...o, [e.employee_id]: !isOpen }))} aria-expanded={isOpen}
                                className="w-full px-4 py-3 flex items-center gap-3 text-right hover:bg-muted/30">
                                <span className="font-bold flex-1 truncate">{e.name}</span>
                                <span className="w-28 h-1.5 rounded-full bg-muted overflow-hidden" dir="ltr">
                                    <span className={`block h-full rounded-full ${pct >= 100 ? "bg-emerald-500" : pct >= 50 ? "bg-amber-500" : "bg-rose-500"}`} style={{ width: `${pct}%` }} /></span>
                                <span className="text-xs tabular-nums w-12 text-left" dir="ltr">{enNum(e.done)}/{enNum(e.n)}</span>
                                <ChevronDown size={16} className={`text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
                            </button>
                            {isOpen && <div className="px-4 pb-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                                {tasks.length ? tasks.map(t => <DailyTile key={t.id} t={t} />) : <span className="text-xs text-muted-foreground">ماكو مهمة يومية إله اليوم.</span>}
                            </div>}
                        </div>;
                    })}
                </div>
            </div>;
        })}
    </section>;
}
