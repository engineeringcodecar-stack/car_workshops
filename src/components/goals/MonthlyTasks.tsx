"use client";

// «مهامي ← الشهرية»: this month's published monthly tasks (one per service), from my_goals.
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { attendanceMissing, dbMessage, rpc } from "@/lib/attendance";
import { fromInMonth, monthLabel, thisMonth, type MyGoals } from "@/lib/goals";
import { DiscountBar, GoalCard } from "@/components/goals/parts";

export default function MonthlyTasks() {
    const { employeeId } = useAuth();
    const [g, setG] = useState<MyGoals | null>(null);
    const [error, setError] = useState("");
    const [missing, setMissing] = useState(false);
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        if (!employeeId) return;
        const r = await rpc("my_goals", { p_month: thisMonth() });
        if (r.error) { if (attendanceMissing(r.error, r.status)) setMissing(true); else setError(dbMessage(r.error)); }
        else setG(r.data as MyGoals);
        setLoading(false);
    }, [employeeId]);
    useEffect(() => { load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads once the account is known

    if (loading) return <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (missing) return <div className="glass-card p-6 rounded-2xl text-sm text-muted-foreground">المهام الشهرية مو مفعّلة بعد.</div>;
    if (error) return <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>;
    if (!g) return null;
    return <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{monthLabel(g.month || thisMonth())}</p>
        <DiscountBar pct={Number(g.discount_pct)} limit={Number(g.discount_limit || 5)} cancelled={g.bonus_cancelled} from={fromInMonth(g.discount_from, g.month || thisMonth())} />
        {g.goals.length === 0 && <div className="glass-card p-6 rounded-2xl text-sm text-muted-foreground">ما انحددت مهام هذا الشهر بعد.</div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {g.goals.map(x => <GoalCard key={x.id} x={x} cancelled={g.bonus_cancelled} />)}
        </div>
    </div>;
}
