"use client";

// «دوامي»: the signed-in employee's own shifts. Today and this month (hours and amount, as the
// database counts them), and every shift of the month with how it ended; a shift the owner/admin
// changed carries «معدّل من الإدارة» and the reason they wrote.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Clock, Loader2, ShieldAlert } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { useShift } from "@/components/attendance/ShiftGate";
import {
    END_REASON, isAutoEnd, addDays, enClock, enHours, enNum, attendanceMissing, baghdadDay, dayStartIso, dbMessage, durationHours,
    fmtBaghdad, fmtTime, monthStart, rpc, type Session, type SessionEdit, type ShiftStatus,
} from "@/lib/attendance";

const ACTION: Record<string, string> = { edit: "تعديل", add: "إضافة", void: "إلغاء" };

export default function MyShiftPage() {
    const { employeeId, loading: authLoading } = useAuth();
    const { state } = useShift();
    const [status, setStatus] = useState<ShiftStatus | null>(null);
    const [sessions, setSessions] = useState<Session[]>([]);
    const [edits, setEdits] = useState<SessionEdit[]>([]);
    const [missing, setMissing] = useState(false);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    // The open shift ticks every second here too; totals from the database are as of fetchedAt.
    const [fetchedAt, setFetchedAt] = useState(() => Date.now());
    const [now, setNow] = useState(() => Date.now());

    const load = useCallback(async () => {
        if (!employeeId) return;
        const today = baghdadDay();
        const from = dayStartIso(monthStart(today)), to = dayStartIso(addDays(today, 1));
        const st = await rpc("my_shift_status");
        if (st.error) {
            if (attendanceMissing(st.error, st.status)) { setMissing(true); setLoading(false); return; }
            setError(dbMessage(st.error));
        } else { setStatus(st.data as ShiftStatus); setFetchedAt(Date.now()); setNow(Date.now()); }
        const { data, error: e2 } = await (supabase as any).from("attendance_sessions").select("*")
            .eq("employee_id", employeeId).gte("started_at", from).lt("started_at", to).order("started_at", { ascending: false });
        if (e2) setError(dbMessage(e2));
        const rows = (data || []) as Session[];
        setSessions(rows);
        if (rows.length) {
            const { data: ed } = await (supabase as any).from("attendance_edits")
                .select("id,session_id,edited_at,action,reason,old_values,new_values,editor:employees!attendance_edits_edited_by_fkey(name)")
                .in("session_id", rows.map(r => r.id)).order("edited_at", { ascending: false });
            setEdits((ed || []) as SessionEdit[]);
        } else setEdits([]);
        setLoading(false);
    }, [employeeId]);
    // The strip's own refresh (start, end) changes the gate state: read again then.
    useEffect(() => { if (!authLoading) load(); }, [authLoading, load, state.kind]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data once auth is ready

    const editsBySession = useMemo(() => {
        const m = new Map<string, SessionEdit[]>();
        edits.forEach(e => m.set(e.session_id, [...(m.get(e.session_id) || []), e]));
        return m;
    }, [edits]);

    const isOpen = !!status?.open;
    useEffect(() => {
        if (!isOpen) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [isOpen]);

    if (authLoading || (loading && employeeId)) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!employeeId) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">لا يوجد ملف موظف مرتبط بهذا الحساب. راجع الإدارة.</div></div>;

    // While a shift is open, today's and the month's figures keep counting from what the database gave.
    const liveMs = isOpen ? Math.max(0, now - fetchedAt) : 0;
    const liveAmount = isOpen && (status?.open?.wage_type || status?.wage_type) !== "daily" ? (liveMs / 3600000) * Number(status?.open?.wage_rate ?? status?.wage_rate ?? 0) : 0;
    const card = (title: string, t: { hours: number; amount: number; days: number } | undefined, sub?: string) => (
        <div className="glass-card p-5 rounded-2xl space-y-1">
            <p className="text-sm text-muted-foreground">{title}</p>
            <p className="text-2xl font-bold text-foreground tabular-nums" dir={isOpen ? "ltr" : "rtl"} style={{ textAlign: "right" }}>
                {isOpen ? enClock(Number(t?.hours || 0) * 3600000 + liveMs) : enHours(Number(t?.hours || 0))}</p>
            <p className="text-lg font-bold text-emerald-500 tabular-nums">{Number(status?.wage_rate || 0) > 0 ? `${enNum(Number(t?.amount || 0) + liveAmount)} د.ع` : "الأجر غير محدد"}</p>
            {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
        </div>
    );

    return <main className="min-h-screen p-5 md:p-8 font-ibm" dir="rtl"><div className="max-w-3xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center"><Clock size={28} /></div>
            <div>
                <h1 className="text-2xl md:text-3xl font-bold font-display">دوامي</h1>
                <p className="text-muted-foreground text-sm">
                    {missing ? "تسجيل الدوام مو مفعّل بعد." : status?.exempt ? "حسابك معفي من تسجيل الدوام." :
                        status?.wage_type === "daily" ? `أجر يومي: ${enNum(Number(status.wage_rate || 0))} د.ع` :
                        status?.wage_type === "hourly" ? `أجر بالساعة: ${enNum(Number(status.wage_rate || 0))} د.ع` : status && !status.linked ? "حسابك مو مربوط بملف الموارد البشرية." : ""}
                </p>
            </div>
        </header>

        {error && <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">{error}</div>}

        {!missing && <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {card("اليوم", status?.today, status?.open ? `الدوام مفتوح من ${fmtTime(status.open.started_at)}` : undefined)}
                {card("هذا الشهر", status?.month, status?.wage_type === "daily" ? `${enNum(Number(status?.month?.days || 0))} يوم` : undefined)}
            </div>

            <section className="glass-card p-5 rounded-2xl space-y-3">
                <h2 className="font-bold text-foreground">دوامات الشهر</h2>
                {sessions.length === 0 && <p className="text-sm text-muted-foreground">ماكو دوامات هذا الشهر.</p>}
                {sessions.map(s => {
                    const es = editsBySession.get(s.id) || [];
                    const voided = !!s.voided_at;
                    return (
                        <div key={s.id} className={`p-3 rounded-xl border space-y-1.5 ${voided ? "border-border bg-muted/30 opacity-70" : isAutoEnd(s.end_reason) ? "border-amber-500/40 bg-amber-500/5" : "border-border bg-background/40"}`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className={`text-sm font-bold text-foreground ${voided ? "line-through" : ""}`}>
                                    {fmtBaghdad(s.started_at)} ← {s.ended_at ? fmtTime(s.ended_at) : "مفتوح"}
                                </p>
                                <span className="text-sm font-bold text-foreground tabular-nums" dir={!s.ended_at && !voided ? "ltr" : "rtl"}>{!s.ended_at && !voided ? enClock(now - new Date(s.started_at).getTime()) : enHours(durationHours(s))}</span>
                            </div>
                            <div className="flex flex-wrap gap-2 text-[11px] font-bold">
                                {voided ? <span className="px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-500 border border-rose-500/30">ملغى: {s.void_reason}</span>
                                    : s.ended_at ? <span className={`px-2 py-0.5 rounded-full border ${isAutoEnd(s.end_reason) ? "bg-amber-500/10 text-amber-500 border-amber-500/30" : "bg-muted text-muted-foreground border-border"}`}>{END_REASON[s.end_reason || ""] || "—"}</span>
                                    : <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500 border border-emerald-500/30">مفتوح</span>}
                                {es.length > 0 && <span className="px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-500 border border-blue-500/30 flex items-center gap-1"><ShieldAlert size={11} /> معدّل من الإدارة</span>}
                            </div>
                            {es.map(e => (
                                <p key={e.id} className="text-xs text-muted-foreground">
                                    {ACTION[e.action]} {e.editor?.name ? `(${e.editor.name})` : ""} {fmtBaghdad(e.edited_at)}: <span className="text-foreground">{e.reason}</span>
                                </p>
                            ))}
                        </div>
                    );
                })}
            </section>
        </>}
    </div></main>;
}
