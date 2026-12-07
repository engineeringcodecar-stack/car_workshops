"use client";

// «ملخص الشهر» (in «حسابي الشخصي»): the employee's month in figures, from my_account_summary.
import { useCallback, useEffect, useState } from "react";
import { Loader2, Wallet } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { attendanceMissing, dbMessage, enHours, enNum, rpc } from "@/lib/attendance";
import { fromInMonth, monthLabel, recentMonths, thisMonth, type AccountSummary } from "@/lib/goals";
import { bonusText, DiscountBar } from "@/components/goals/parts";

export default function AccountSummaryView() {
    const { employeeId } = useAuth();
    const [month, setMonth] = useState(thisMonth());
    const [s, setS] = useState<AccountSummary | null>(null);
    const [error, setError] = useState("");
    const [missing, setMissing] = useState(false);
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        if (!employeeId) return;
        setLoading(true); setError("");
        const r = await rpc("my_account_summary", { p_month: month });
        if (r.error) { if (attendanceMissing(r.error, r.status)) setMissing(true); else setError(dbMessage(r.error)); }
        else setS(r.data as AccountSummary);
        setLoading(false);
    }, [employeeId, month]);
    useEffect(() => { load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads the chosen month

    if (missing) return <div className="glass-card p-6 rounded-2xl text-sm text-muted-foreground">ملخص الشهر مو مفعّل بعد.</div>;
    const tile = (label: string, value: React.ReactNode, sub?: string) => (
        <div className="glass-card p-4 rounded-2xl space-y-1">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-xl font-bold text-foreground tabular-nums">{value}</p>
            {sub && <p className="text-xs text-muted-foreground tabular-nums">{sub}</p>}
        </div>
    );
    return <div className="space-y-4">
        <label className="flex items-center gap-3 text-sm font-bold">الشهر
            <select value={month} onChange={e => setMonth(e.target.value)} className="px-3 py-2 rounded-xl bg-card border border-border text-base">
                {recentMonths(12).map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
        </label>
        {error && <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>}
        {loading ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div> : s && <>
            <div className="grid grid-cols-2 gap-3">
                {tile("عدد أوامري", enNum(s.orders))}
                {tile("عدد خدماتي", enNum(s.services))}
                {tile("مجموع مبيعاتي", `${enNum(s.sales)} د.ع`)}
                {tile("ساعات الدوام", enHours(Number(s.attendance_hours)), `${enNum(s.attendance_amount)} د.ع · ${enNum(s.attendance_days)} يوم`)}
                {tile("المهام الشهرية المحققة", <bdi dir="ltr">{enNum(s.goals_reached)} / {enNum(s.goals_total)}</bdi>)}
                <div className="glass-card p-4 rounded-2xl space-y-1">
                    <p className="text-xs text-muted-foreground flex items-center gap-1"><Wallet size={12} /> المكافآت</p>
                    <p className={`text-xl font-bold tabular-nums ${s.bonus_cancelled ? "text-muted-foreground line-through" : "text-amber-500"}`}>{bonusText(s.bonus, s.bonus_hidden)}</p>
                    {s.bonus_cancelled && <p className="text-xs font-bold text-rose-500">ملغاة لهذا الشهر</p>}
                </div>
            </div>
            <DiscountBar pct={Number(s.discount_pct)} limit={Number(s.discount_limit || 5)} cancelled={s.bonus_cancelled} from={fromInMonth(s.discount_from, s.month || month)} />
        </>}
    </div>;
}
