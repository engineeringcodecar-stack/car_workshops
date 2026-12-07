"use client";

// «أهدافي»: the signed-in employee's goals for the month (published only) and «ملخص حسابي».
// The bonus is «؟» unless the owner chose to show it: the number does not reach this page otherwise
// (my_goals / my_account_summary leave it out). Numbers here use 0-9, as on «دوامي».
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, BadgePercent, CheckCircle2, Loader2, Target, Wallet } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { attendanceMissing, dbMessage, enHours, enNum, rpc } from "@/lib/attendance";
import { dmy, fromInMonth, monthLabel, pctText, recentMonths, serviceName, thisMonth, type AccountSummary, type MyGoals } from "@/lib/goals";

export default function MyGoalsPage() {
    const { employeeId, loading: authLoading } = useAuth();
    const [tab, setTab] = useState<"goals" | "summary">("goals");
    const [goals, setGoals] = useState<MyGoals | null>(null);
    const [summary, setSummary] = useState<AccountSummary | null>(null);
    const [month, setMonth] = useState(thisMonth());
    const [missing, setMissing] = useState(false);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        if (!employeeId) return;
        setLoading(true); setError("");
        const [g, s] = await Promise.all([rpc("my_goals", { p_month: thisMonth() }), rpc("my_account_summary", { p_month: month })]);
        if (g.error && attendanceMissing(g.error, g.status)) { setMissing(true); setLoading(false); return; }
        if (g.error) setError(dbMessage(g.error)); else setGoals(g.data as MyGoals);
        if (s.error) setError(dbMessage(s.error)); else setSummary(s.data as AccountSummary);
        setLoading(false);
    }, [employeeId, month]);
    useEffect(() => { if (!authLoading) load(); }, [authLoading, load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data once auth is ready

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!employeeId) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">لا يوجد ملف موظف مرتبط بهذا الحساب. راجع الإدارة.</div></div>;

    return <main className="min-h-screen p-5 md:p-8 font-ibm" dir="rtl"><div className="max-w-3xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Target size={28} /></div>
            <div><h1 className="text-2xl md:text-3xl font-bold font-display">أهدافي</h1>
                <p className="text-muted-foreground text-sm">{missing ? "الأهداف مو مفعّلة بعد." : monthLabel(thisMonth())}</p></div>
        </header>

        {!missing && <>
            <div className="flex gap-2">
                {([["goals", "أهدافي"], ["summary", "ملخص حسابي"]] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setTab(k)}
                        className={`px-4 py-2 rounded-xl text-sm font-bold border ${tab === k ? "bg-rose-600 text-white border-rose-600" : "bg-card text-foreground border-border"}`}>{l}</button>
                ))}
            </div>
            {error && <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>}
            {loading ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div>
                : tab === "goals" ? <GoalsTab g={goals} /> : <SummaryTab s={summary} month={month} setMonth={setMonth} />}
        </>}
    </div></main>;
}

function DiscountBar({ pct, limit, cancelled, from }: { pct: number; limit: number; cancelled: boolean; from?: string | null }) {
    const over = cancelled || pct > limit;
    return (
        <div className={`p-4 rounded-2xl border space-y-2 ${over ? "bg-rose-500/10 border-rose-500/40" : "bg-emerald-500/10 border-emerald-500/30"}`}>
            <p className={`flex items-center gap-2 text-sm font-bold ${over ? "text-rose-500" : "text-emerald-500"}`}>
                <BadgePercent size={18} /> خصمك هذا الشهر <bdi dir="ltr">{pctText(pct)}</bdi> من <bdi dir="ltr">{pctText(limit)}</bdi>
            </p>
            <div className="h-2 rounded-full bg-background/60 overflow-hidden" dir="ltr">
                <div className={`h-full rounded-full ${over ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, (pct / (limit || 5)) * 100)}%` }} />
            </div>
            {over && <p className="flex items-center gap-2 text-sm font-bold text-rose-500"><AlertTriangle size={16} /> المكافآت ملغاة لهذا الشهر</p>}
            {from && <p className="text-xs text-muted-foreground">يُحسب من <bdi dir="ltr">{dmy(from)}</bdi></p>}
        </div>
    );
}

const bonusText = (bonus: number | null, hidden: boolean) => (hidden || bonus == null ? "؟" : `${enNum(bonus)} د.ع`);

function GoalsTab({ g }: { g: MyGoals | null }) {
    if (!g) return null;
    return <div className="space-y-4">
        <DiscountBar pct={Number(g.discount_pct)} limit={Number(g.discount_limit || 5)} cancelled={g.bonus_cancelled} from={fromInMonth(g.discount_from, g.month || thisMonth())} />
        {g.goals.length === 0 && <div className="glass-card p-6 rounded-2xl text-sm text-muted-foreground">ماكو أهداف منشورة إلك هذا الشهر.</div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {g.goals.map(x => {
                const pct = Math.min(100, Number(x.pct) || 0);
                return (
                    <div key={x.id} className={`glass-card p-4 rounded-2xl space-y-3 border ${x.reached ? "border-emerald-500/40" : "border-border"}`}>
                        <div className="flex items-start justify-between gap-2">
                            <p className="font-bold text-foreground">{serviceName(x.service_key, x.title)}</p>
                            {x.reached && <CheckCircle2 size={18} className="text-emerald-500 shrink-0" />}
                        </div>
                        <p className="text-2xl font-bold text-foreground tabular-nums"><bdi dir="ltr">{enNum(x.achieved)} / {enNum(x.target)}</bdi></p>
                        <div className="h-2.5 rounded-full bg-muted overflow-hidden" dir="ltr">
                            <div className={`h-full rounded-full ${x.reached ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${pct}%` }} />
                        </div>
                        <div className="flex items-center justify-between text-xs">
                            <span className="text-muted-foreground tabular-nums"><bdi dir="ltr">{pctText(Number(x.pct))}</bdi></span>
                            <span className={`font-bold ${g.bonus_cancelled ? "text-muted-foreground line-through" : "text-amber-500"}`}>المكافأة: {bonusText(x.bonus, x.hidden)}</span>
                        </div>
                    </div>
                );
            })}
        </div>
    </div>;
}

function SummaryTab({ s, month, setMonth }: { s: AccountSummary | null; month: string; setMonth: (m: string) => void }) {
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
        {s && <>
            <div className="grid grid-cols-2 gap-3">
                {tile("عدد أوامري", enNum(s.orders))}
                {tile("عدد خدماتي", enNum(s.services))}
                {tile("مجموع مبيعاتي", `${enNum(s.sales)} د.ع`)}
                {tile("ساعات الدوام", enHours(Number(s.attendance_hours)), `${enNum(s.attendance_amount)} د.ع · ${enNum(s.attendance_days)} يوم`)}
                {tile("الأهداف المحققة", <bdi dir="ltr">{enNum(s.goals_reached)} / {enNum(s.goals_total)}</bdi>)}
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
