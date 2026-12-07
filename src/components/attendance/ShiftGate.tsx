"use client";

// The attendance gate and the shift strip.
//  - After signing in, an employee without an open shift sees only this gate: it asks for the
//    location and starts the shift (shift_start checks it against the branch, on the server).
//    Refused (no permission, outside the branch, weak GPS, not linked to HR): the reason, how far
//    away, «حاول مرة ثانية» and «تسجيل خروج». No page is reachable until a shift is open.
//  - Owner, Admin and accounts marked attendance_exempt pass without the gate.
//  - With an open shift, ShiftStrip (top of every page) shows «دوامي ٣:٤٢ · ١١٬١٠٠ د.ع», ticking
//    locally each second, and «إنهاء الدوام» (asks first; then the gate comes back).
//  - Until the migration is on the database (my_shift_status missing), nobody is gated.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Building2, Clock, Loader2, LogOut, MapPin, MapPinOff, Play, RefreshCw, Square } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { arClock, arNum, attendanceMissing, dbMessage, rpc, type ShiftStatus } from "@/lib/attendance";

type State =
    | { kind: "loading" }
    | { kind: "pass" }                      // exempt, or attendance not installed yet
    | { kind: "open"; status: ShiftStatus }
    | { kind: "closed"; status: ShiftStatus | null; error?: string };

type Ctx = { state: State; refresh: () => Promise<void>; endShift: () => Promise<void> };
const ShiftContext = createContext<Ctx>({ state: { kind: "loading" }, refresh: async () => {}, endShift: async () => {} });
export const useShift = () => useContext(ShiftContext);

const GEO_ERRORS: Record<number, string> = {
    1: "ما سمحت للسستم يشوف موقعك. اسمح بالموقع من إعدادات المتصفح (رمز القفل جنب العنوان) وبعدين اضغط «حاول مرة ثانية».",
    2: "ما كدرنا نحدد موقعك. شغّل الـ GPS (الموقع) بالموبايل وحاول مرة ثانية.",
    3: "تحديد الموقع طوّل. اطلع لمكان مفتوح وحاول مرة ثانية.",
};

function getPosition(): Promise<GeolocationPosition> {
    return new Promise((resolve, reject) => {
        if (typeof navigator === "undefined" || !navigator.geolocation) {
            reject({ code: 0, message: "هذا المتصفح ما يدعم تحديد الموقع. افتح السستم من متصفح الموبايل (Chrome أو Safari)." });
            return;
        }
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
}

export default function ShiftGate({ children, disabled = false }: { children: React.ReactNode; disabled?: boolean }) {
    const { employeeId, employeeRole, employeeName, signOut } = useAuth();
    const [state, setState] = useState<State>({ kind: "loading" });
    const [busy, setBusy] = useState<"" | "locating" | "starting">("");
    const autoTried = useRef(false);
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

    const start = useCallback(async () => {
        setBusy("locating");
        let pos: GeolocationPosition | null = null, geoError = "";
        try { pos = await getPosition(); }
        catch (e: any) { geoError = GEO_ERRORS[e?.code] || e?.message || "تعذّر تحديد الموقع."; }
        setBusy("starting");
        // Without a position the server still lets a branch with no saved location in; otherwise it refuses.
        const { error } = await rpc("shift_start", {
            p_lat: pos?.coords.latitude ?? null, p_lng: pos?.coords.longitude ?? null, p_accuracy: pos?.coords.accuracy ?? null,
        });
        setBusy("");
        if (error) {
            setState(prev => ({ kind: "closed", status: prev.kind === "closed" || prev.kind === "open" ? prev.status : null, error: geoError || dbMessage(error) }));
            return;
        }
        await refresh();
    }, [refresh]);

    // Right after signing in, the gate asks for the location by itself once.
    useEffect(() => {
        if (state.kind === "closed" && !state.error && !autoTried.current) { autoTried.current = true; start(); } // eslint-disable-line react-hooks/set-state-in-effect -- one automatic try after sign-in
    }, [state, start]);

    const endShift = useCallback(async () => {
        const ok = await showConfirm("إنهاء الدوام", "متأكد تريد تنهي دوامك هسه؟ بعدها ما تكدر تستخدم السستم لحد ما تبدأ دوام جديد.", "إنهاء الدوام", true);
        if (!ok) return;
        const { error } = await rpc("shift_end");
        if (error) { showError("تعذّر إنهاء الدوام", dbMessage(error)); return; }
        autoTried.current = true;   // back to the gate, without starting again by itself
        showSuccess("انتهى الدوام", "يعطيك العافية.");
        await refresh();
    }, [refresh]);

    if (disabled || !employeeId || state.kind === "pass" || state.kind === "open") {
        return <ShiftContext.Provider value={{ state, refresh, endShift }}>{children}</ShiftContext.Provider>;
    }

    const err = state.kind === "closed" ? state.error : undefined;
    const working = busy !== "" || state.kind === "loading";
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
                        {busy === "locating" ? "جاري تحديد موقعك… إذا طلع طلب إذن الموقع اضغط «سماح»." : busy === "starting" ? "جاري بدء الدوام…" : "جاري التحقق من دوامك…"}
                    </div>
                ) : err ? (
                    <div className="flex items-start gap-3 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-sm font-bold text-rose-500">
                        <MapPinOff className="shrink-0 mt-0.5" size={20} />
                        <p>{err}</p>
                    </div>
                ) : (
                    <div className="flex items-start gap-3 p-4 rounded-2xl bg-muted/50 border border-border text-sm text-foreground">
                        <MapPin className="shrink-0 mt-0.5 text-rose-500" size={20} />
                        <p>دوامك مو مفتوح. لازم تكون داخل الفرع حتى تبدأ، والسستم يشوف موقعك هسه بس، وما يتتبعك بعدها.</p>
                    </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button type="button" onClick={start} disabled={working}
                        className="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                        {err ? <><RefreshCw size={18} /> حاول مرة ثانية</> : <><Play size={18} /> بدء الدوام</>}
                    </button>
                    <button type="button" onClick={() => signOut()}
                        className="py-3 rounded-xl bg-muted hover:bg-muted/80 border border-border text-foreground font-bold flex items-center justify-center gap-2">
                        <LogOut size={18} /> تسجيل خروج
                    </button>
                </div>
            </div>
        </div>
    );
}

/** «دوامي ٣:٤٢ · ١١٬١٠٠ د.ع» and «إنهاء الدوام», at the top of every page while a shift is open. */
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
    const pay = !(rate > 0) ? "الأجر غير محدد" : type === "daily" ? "يومية ✓" : `${arNum((ms / 3600000) * rate)} د.ع`;
    return (
        <div className="print:hidden sticky top-16 lg:top-0 z-30 flex items-center justify-between gap-2 px-4 py-2 bg-emerald-500/10 border-b border-emerald-500/30 backdrop-blur-md" dir="rtl">
            <Link href="/my/shift" className="flex items-center gap-2 text-sm font-bold text-emerald-500 min-w-0">
                <Clock size={16} className="shrink-0" />
                <span className="truncate">دوامي <bdi dir="ltr">{arClock(ms)}</bdi> <span className="opacity-50">|</span> <bdi>{pay}</bdi></span>
            </Link>
            <button type="button" onClick={endShift}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5">
                <Square size={12} /> إنهاء الدوام
            </button>
        </div>
    );
}
