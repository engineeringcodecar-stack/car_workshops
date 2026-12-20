"use client";

// The attendance gate and the shift strip.
//  - After signing in, an employee without an open shift sees only this gate: «بدء الدوام» calls
//    shift_start(null, null, null) (no location: the owner dropped the location check, branches have
//    none). If the database refuses (e.g. not linked to HR), its message is shown, with
//    «تسجيل خروج». No page is reachable until a shift is open.
//  - Owner, Admin and accounts marked attendance_exempt pass without the gate.
//  - With an open shift, ShiftStrip (top of every page) shows «دوامي ٣:٤٢ · ١١٬١٠٠ د.ع», ticking
//    locally each second, and «إنهاء الدوام» (asks first; then the gate comes back).
//  - Until the migration is on the database (my_shift_status missing), nobody is gated.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Building2, Clock, Loader2, LogOut, Play, Square } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { AUTO_END_FLAG, AUTO_END_MESSAGE, attendanceMissing, dbMessage, enClock, enNum, rpc, type ShiftStatus } from "@/lib/attendance";

type State =
    | { kind: "loading" }
    | { kind: "pass" }                      // exempt, or attendance not installed yet
    | { kind: "open"; status: ShiftStatus }
    | { kind: "closed"; status: ShiftStatus | null; error?: string };

type Ctx = { state: State; refresh: () => Promise<void>; endShift: () => Promise<void> };
const ShiftContext = createContext<Ctx>({ state: { kind: "loading" }, refresh: async () => {}, endShift: async () => {} });
export const useShift = () => useContext(ShiftContext);

export default function ShiftGate({ children, disabled = false }: { children: React.ReactNode; disabled?: boolean }) {
    const { employeeId, employeeRole, employeeName, signOut } = useAuth();
    const [state, setState] = useState<State>({ kind: "loading" });
    const [busy, setBusy] = useState(false);
    const wasOpen = useRef(false);
    // signOut is a new function on every render: keep it out of refresh's dependencies.
    const signOutRef = useRef(signOut);
    useEffect(() => { signOutRef.current = signOut; });
    const exemptByRole = employeeRole === "Owner" || employeeRole === "Admin";

    const refresh = useCallback(async () => {
        if (!employeeId || disabled) return;
        if (exemptByRole) { setState({ kind: "pass" }); return; }
        const { data, error, status } = await rpc("my_shift_status");
        if (error) {
            if (attendanceMissing(error, status)) { setState({ kind: "pass" }); return; }
            setState(prev => prev.kind === "open" ? prev : { kind: "closed", status: null, error: `تعذّر التحقق من الدوام: ${dbMessage(error)}` });
            return;
        }
        const s = data as ShiftStatus;
        // The shift was open here and the database has just closed it at its planned end: sign out;
        // the sign-in page then says why (and the gate says it again after signing in).
        if (wasOpen.current && !s.open && s.last_auto_closed) {
            wasOpen.current = false;
            try { sessionStorage.setItem(AUTO_END_FLAG, "1"); } catch {}
            await signOutRef.current();
            return;
        }
        wasOpen.current = !!s.open && !s.exempt;
        if (s.exempt) setState({ kind: "pass" });
        else if (s.open) setState({ kind: "open", status: s });
        else setState({ kind: "closed", status: s });
    }, [employeeId, exemptByRole, disabled]);

    useEffect(() => { refresh(); }, [refresh]); // eslint-disable-line react-hooks/set-state-in-effect -- reads the shift once auth is known
    // A shift can be closed elsewhere (the nightly close, the owner): check again when the app comes back.
    useEffect(() => {
        const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
        document.addEventListener("visibilitychange", onVisible);
        const timer = setInterval(refresh, 5 * 60000);
        return () => { document.removeEventListener("visibilitychange", onVisible); clearInterval(timer); };
    }, [refresh]);
    // At the planned end, ask the database (my_shift_status closes the shift there), which signs out.
    const plannedEnd = state.kind === "open" ? state.status.open?.planned_end_at : null;
    useEffect(() => {
        if (!plannedEnd) return;
        const ms = new Date(plannedEnd).getTime() - Date.now();
        if (ms > 2147483000) return;   // beyond setTimeout's range; the 5-minute check covers it
        const t = setTimeout(refresh, Math.max(0, ms) + 1500);
        return () => clearTimeout(t);
    }, [plannedEnd, refresh]);

    const start = useCallback(async () => {
        setBusy(true);
        const { error } = await rpc("shift_start", { p_lat: null, p_lng: null, p_accuracy: null });
        setBusy(false);
        if (error) {
            setState(prev => ({ kind: "closed", status: prev.kind === "closed" || prev.kind === "open" ? prev.status : null, error: dbMessage(error) }));
            return;
        }
        await refresh();
    }, [refresh]);

    const endShift = useCallback(async () => {
        const ok = await showConfirm("إنهاء الدوام", "متأكد تريد تنهي دوامك هسه؟ بعدها ما تكدر تستخدم السستم لحد ما تبدأ دوام جديد.", "إنهاء الدوام", true);
        if (!ok) return;
        const { error } = await rpc("shift_end");
        if (error) { showError("تعذّر إنهاء الدوام", dbMessage(error)); await refresh(); return; }
        showSuccess("انتهى الدوام", "يعطيك العافية.");
        await refresh();
    }, [refresh]);

    if (disabled || !employeeId || state.kind === "pass" || state.kind === "open") {
        return <ShiftContext.Provider value={{ state, refresh, endShift }}>{children}</ShiftContext.Provider>;
    }

    const err = state.kind === "closed" ? state.error : undefined;
    const working = busy || state.kind === "loading";
    return (
        <div className="min-h-screen bg-background flex items-center justify-center p-4 font-ibm" dir="rtl">
            <div className="w-full max-w-md bg-card border border-border rounded-3xl p-6 space-y-5 shadow-2xl">
                <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-rose-500 via-red-500 to-rose-700 flex items-center justify-center"><Building2 className="text-white" size={20} /></div>
                    <div>
                        <p className="font-bold text-foreground">بداية الدوام</p>
                        <p className="text-xs text-muted-foreground">{employeeName || ""}</p>
                    </div>
                </div>
                {working ? (
                    <div className="flex items-center gap-3 p-4 rounded-2xl bg-muted/50 border border-border text-sm text-foreground">
                        <Loader2 className="animate-spin text-rose-500 shrink-0" size={20} />
                        {busy ? "جاري بدء الدوام…" : "جاري التحقق من دوامك…"}
                    </div>
                ) : err ? (
                    <div className="flex items-start gap-3 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-sm font-bold text-rose-500">
                        <AlertTriangle className="shrink-0 mt-0.5" size={20} />
                        <p>{err}</p>
                    </div>
                ) : state.kind === "closed" && state.status?.last_auto_closed ? (
                    <div className="flex items-start gap-3 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-sm font-bold text-amber-500">
                        <AlertTriangle className="shrink-0 mt-0.5" size={20} />
                        <p>{AUTO_END_MESSAGE}</p>
                    </div>
                ) : null}
                <div className="space-y-2">
                    <button type="button" onClick={start} disabled={working}
                        className="w-full py-5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-xl font-bold flex items-center justify-center gap-3 disabled:opacity-50">
                        <Play size={24} /> بدء الدوام
                    </button>
                    <button type="button" onClick={() => signOut()}
                        className="w-full py-3 rounded-xl bg-muted hover:bg-muted/80 border border-border text-foreground font-bold flex items-center justify-center gap-2">
                        <LogOut size={18} /> تسجيل خروج
                    </button>
                </div>
            </div>
        </div>
    );
}

/** «دوامي 3:42:15 | 11,100 د.ع» and «إنهاء الدوام», at the top of every page while a shift is open. */
export function ShiftStrip() {
    const { state, endShift } = useShift();
    const [now, setNow] = useState(() => Date.now());
    const open = state.kind === "open" ? state.status.open : null;
    useEffect(() => {
        if (!open) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [open]);
    if (state.kind !== "open" || !open) return null;
    const ms = now - new Date(open.started_at).getTime();
    const type = open.wage_type || state.status.wage_type;
    const rate = Number(open.wage_rate ?? state.status.wage_rate ?? 0);
    const pay = !(rate > 0) ? "الأجر غير محدد" : type === "daily" ? "يومية ✓" : `${enNum((ms / 3600000) * rate)} د.ع`;
    return (
        <div className="print:hidden sticky top-16 lg:top-0 z-30 flex items-center justify-between gap-2 px-4 py-2 bg-emerald-500/10 border-b border-emerald-500/30 backdrop-blur-md" dir="rtl">
            <Link href="/my/profile?tab=shift" className="flex items-center gap-2 text-sm font-bold text-emerald-500 min-w-0">
                <Clock size={16} className="shrink-0" />
                {/* The planned end is not shown to the employee (owner's request); it is only used to sign out. */}
                <span className="truncate">دوامي <bdi dir="ltr" className="tabular-nums">{enClock(ms)}</bdi> <span className="opacity-50">|</span> <bdi>{pay}</bdi></span>
            </Link>
            <button type="button" onClick={endShift}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5">
                <Square size={12} /> إنهاء الدوام
            </button>
        </div>
    );
}
