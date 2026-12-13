"use client";

// «مهامي ← مهام اليوم»: one ring per service from my_daily_tasks (20261242). The required figure is
// the smart one: what is left of the month ÷ the working days left, today included, so a short day
// is made up over the days after it. Friday is a day off. Refreshes every minute and on focus.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CalendarDays, Loader2 } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { attendanceMissing, baghdadDay, dbMessage, enNum, rpc } from "@/lib/attendance";
import { type MyDaily } from "@/lib/goals";
import { DailyRing } from "@/components/goals/parts";

export default function DailyTasks() {
    const { employeeId } = useAuth();
    const [d, setD] = useState<MyDaily | null>(null);
    const [error, setError] = useState("");
    const [missing, setMissing] = useState(false);
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        if (!employeeId) return;
        const r = await rpc("my_daily_tasks", { p_day: baghdadDay() });
        if (r.error) { if (attendanceMissing(r.error, r.status)) setMissing(true); else setError(dbMessage(r.error)); }
        else { setD(r.data as MyDaily); setError(""); }
        setLoading(false);
    }, [employeeId]);
    useEffect(() => {
        load(); // eslint-disable-line react-hooks/set-state-in-effect -- loads once the account is known
        const t = setInterval(load, 60_000);
        const onFocus = () => load();
        window.addEventListener("focus", onFocus);
        return () => { clearInterval(t); window.removeEventListener("focus", onFocus); };
    }, [load]);

    if (missing) return null; // the database has no daily tasks yet: the general tasks below still show
    const tasks = d?.tasks || [];
    const done = tasks.filter(t => Number(t.pct) >= 100).length;

    return <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
            <h2 className="font-bold text-foreground flex items-center gap-2"><CalendarDays size={18} className="text-cyan-500" />مهام اليوم</h2>
            {tasks.length > 0 && <span className="text-xs text-muted-foreground">أنجزت <bdi dir="ltr" className="tabular-nums">{enNum(done)}/{enNum(tasks.length)}</bdi>{d ? <> • باقي <bdi dir="ltr" className="tabular-nums">{enNum(d.workdays_left)}</bdi> يوم عمل</> : null}</span>}
        </div>
        {loading ? <div className="flex justify-center py-6"><Loader2 className="animate-spin text-muted-foreground" /></div>
            : error ? <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>
            : d?.friday ? <div className="glass-card p-5 rounded-2xl text-sm text-muted-foreground">اليوم جمعة، عطلة. المهام ترجع باچر.</div>
            : tasks.length === 0 ? <div className="glass-card p-5 rounded-2xl text-sm text-muted-foreground">ما انحددت مهام يومية هذا الشهر بعد.</div>
            : <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">{tasks.map(t => <DailyRing key={t.id} t={t} />)}</div>}
        {tasks.length > 0 && <Link href="/my/goals" className="text-sm font-bold text-cyan-500 inline-flex items-center gap-1">هدفك الشهري <ArrowLeft size={16} /></Link>}
    </section>;
}
