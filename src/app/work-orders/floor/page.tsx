"use client";

// «شاشة الورشة» — a full-screen, read-only display of the workshop floor, meant for a TV
// on the workshop wall. It reads the same open orders as «ساحة الورشة» (same query, same
// access rule, same branch), refreshes itself on every change, and writes nothing.
// It sits over the app chrome (sidebar, assistant) instead of changing the layout, so the
// rest of the system is untouched.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { useBranchFilter } from "@/lib/useBranchFilter";
import { ArrowRight, Car, Clock, Loader2, Maximize, Minimize, ShieldAlert, Wrench, Hourglass, CheckCircle2 } from "lucide-react";

type FloorOrder = {
    id: string;
    report_number: number;
    status: string;
    bay_number: string | null;
    start_time: string | null;
    elapsed_time: number | null;
    estimated_duration: number | null;
    is_delayed: boolean | null;
    created_at: string;
    vehicles: { make: string; model: string; plate_number: string } | null;
    selected_services: { technicianName?: string; name?: string; label?: string; service?: string }[] | null;
};

type Column = "waiting" | "working" | "late";

const pad = (n: number) => n.toString().padStart(2, "0");
function fmtHMS(total: number) {
    const s = Math.max(0, Math.floor(total));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/** Seconds worked so far: the saved minutes plus the running stretch, as «ساحة الورشة» counts them. */
function workedSeconds(o: FloorOrder, now: number) {
    let s = (o.elapsed_time || 0) * 60;
    if (o.status === "قيد العمل" && o.start_time) s += Math.floor((now - new Date(o.start_time).getTime()) / 1000);
    return s;
}

function columnOf(o: FloorOrder, now: number): Column {
    const est = Number(o.estimated_duration) || 0;
    const overTime = o.status === "قيد العمل" && est > 0 && workedSeconds(o, now) >= est * 60;
    if (o.status === "متأخر" || (o.status === "قيد العمل" && (o.is_delayed || overTime))) return "late";
    if (o.status === "قيد العمل") return "working";
    return "waiting";
}

const COLUMNS: { key: Column; title: string; tone: string; ring: string; icon: React.ReactNode }[] = [
    { key: "waiting", title: "بانتظار البدء", tone: "text-amber-400", ring: "border-amber-500/30", icon: <Hourglass size={28} /> },
    { key: "working", title: "قيد العمل", tone: "text-blue-400", ring: "border-blue-500/30", icon: <Wrench size={28} /> },
    { key: "late", title: "متأخرة", tone: "text-rose-400", ring: "border-rose-500/40", icon: <ShieldAlert size={28} /> },
];

export default function WorkshopFloorScreen() {
    const { employeeRole, permissionWorkOrders, loading: authLoading } = useAuth();
    const [branchId] = useBranchFilter();
    const [orders, setOrders] = useState<FloorOrder[]>([]);
    const [branch, setBranch] = useState<{ id: string; name: string } | null>(null);
    const [loading, setLoading] = useState(true);
    const [now, setNow] = useState(() => Date.now());
    const [lastSync, setLastSync] = useState<number | null>(null);
    const [isFull, setIsFull] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const isAuthorized = employeeRole === "Owner" || permissionWorkOrders;

    const fetchOrders = useCallback(async () => {
        let query = supabase
            .from("inspection_reports")
            .select("id, report_number, status, bay_number, start_time, elapsed_time, estimated_duration, is_delayed, created_at, vehicles (make, model, plate_number), selected_services")
            .neq("status", "تم الانتهاء")
            .neq("status", "ملغى")
            .or("order_type.is.null,order_type.neq.sale")
            .order("created_at", { ascending: true });
        if (branchId) query = query.eq("branch_id", branchId);
        const { data, error } = await query;
        if (!error && data) {
            setOrders(data as unknown as FloorOrder[]);
            setLastSync(Date.now());
        }
        setLoading(false);
    }, [branchId]);

    // Tick every second for the timers and the clock.
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, []);

    // The branch's name for the header ("" = كل الفروع).
    useEffect(() => {
        if (!branchId) return;
        supabase.from("branches").select("name").eq("id", branchId).maybeSingle()
            .then(({ data }) => setBranch({ id: branchId, name: data?.name || "" }));
    }, [branchId]);
    const branchName = branchId && branch?.id === branchId ? branch.name : "";

    // Live: refetch (debounced) on any change, plus a safety refresh every minute in case a
    // realtime event is missed on a screen that stays open all day.
    useEffect(() => {
        if (authLoading || !isAuthorized) return;
        void Promise.resolve().then(fetchOrders);
        const channel = supabase.channel("workshop_floor_screen")
            .on("postgres_changes", { event: "*", schema: "public", table: "inspection_reports" }, () => {
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(fetchOrders, 500);
            })
            .subscribe();
        const poll = setInterval(fetchOrders, 60_000);
        return () => {
            if (timer.current) clearTimeout(timer.current);
            clearInterval(poll);
            supabase.removeChannel(channel);
        };
    }, [authLoading, isAuthorized, fetchOrders]);

    useEffect(() => {
        const onChange = () => setIsFull(!!document.fullscreenElement);
        document.addEventListener("fullscreenchange", onChange);
        return () => document.removeEventListener("fullscreenchange", onChange);
    }, []);

    const toggleFull = () => {
        if (document.fullscreenElement) document.exitFullscreen?.();
        else document.documentElement.requestFullscreen?.().catch(() => {});
    };

    const shell = "fixed inset-0 z-[70] bg-[#07080b] text-white font-ibm overflow-hidden";

    if (authLoading) {
        return <div className={`${shell} flex items-center justify-center`} dir="rtl"><Loader2 className="animate-spin text-emerald-500 w-14 h-14" /></div>;
    }
    if (!isAuthorized) {
        return (
            <div className={`${shell} flex items-center justify-center p-6 text-center`} dir="rtl">
                <div className="p-8 rounded-3xl border border-rose-500/20 max-w-md">
                    <h2 className="text-2xl font-bold text-rose-500 mb-2">غير مصرح بالوصول</h2>
                    <p className="text-white/60 mb-6">شاشة الورشة متاحة لمن يملك صلاحية «ساحة الورشة».</p>
                    <Link href="/dashboard" className="text-blue-400 underline">العودة</Link>
                </div>
            </div>
        );
    }

    const grouped: Record<Column, FloorOrder[]> = { waiting: [], working: [], late: [] };
    for (const o of orders) grouped[columnOf(o, now)].push(o);
    const clock = new Date(now);
    const stale = lastSync !== null && now - lastSync > 3 * 60_000;

    return (
        <div className={`${shell} flex flex-col`} dir="rtl">
            {/* Header */}
            <header className="flex items-center justify-between gap-4 px-6 py-4 border-b border-white/10 shrink-0">
                <div className="flex items-center gap-4 min-w-0">
                    {!isFull && (
                        <Link href="/work-orders" className="p-2 rounded-xl bg-white/5 hover:bg-white/10" title="العودة إلى ساحة الورشة">
                            <ArrowRight size={22} />
                        </Link>
                    )}
                    <div className="min-w-0">
                        <h1 className="text-2xl lg:text-4xl font-black truncate">شاشة الورشة</h1>
                        <p className="text-white/50 text-sm lg:text-lg truncate">{branchName || "كل الفروع"}</p>
                    </div>
                </div>

                <div className="flex items-center gap-3 lg:gap-6">
                    <Stat label="في الورشة" value={orders.length} tone="text-white" />
                    <Stat label="بانتظار" value={grouped.waiting.length} tone="text-amber-400" />
                    <Stat label="قيد العمل" value={grouped.working.length} tone="text-blue-400" />
                    <Stat label="متأخرة" value={grouped.late.length} tone="text-rose-400" />
                </div>

                <div className="flex items-center gap-4">
                    <div className="text-left">
                        <div className="text-3xl lg:text-5xl font-black font-mono tabular-nums" dir="ltr">
                            {pad(clock.getHours())}:{pad(clock.getMinutes())}
                        </div>
                        <div className={`text-xs ${stale ? "text-rose-400" : "text-white/40"}`}>
                            {stale ? "انقطع التحديث" : "تحديث مباشر"}
                        </div>
                    </div>
                    <button onClick={toggleFull} className="p-3 rounded-xl bg-white/5 hover:bg-white/10" title={isFull ? "الخروج من ملء الشاشة" : "ملء الشاشة"}>
                        {isFull ? <Minimize size={22} /> : <Maximize size={22} />}
                    </button>
                </div>
            </header>

            {/* Board */}
            {loading ? (
                <div className="flex-1 flex items-center justify-center"><Loader2 className="animate-spin text-blue-500 w-14 h-14" /></div>
            ) : orders.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-4 text-white/50">
                    <CheckCircle2 size={72} className="text-emerald-500/70" />
                    <p className="text-3xl font-bold">لا توجد سيارات في الورشة حالياً</p>
                </div>
            ) : (
                <main className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-4 p-4 min-h-0">
                    {COLUMNS.map(col => (
                        <section key={col.key} className={`flex flex-col min-h-0 rounded-3xl border ${col.ring} bg-white/[0.03]`}>
                            <div className={`flex items-center justify-between px-5 py-4 border-b border-white/10 ${col.tone}`}>
                                <div className="flex items-center gap-3 text-2xl lg:text-3xl font-black">{col.icon}{col.title}</div>
                                <span className="text-3xl lg:text-4xl font-black tabular-nums">{grouped[col.key].length}</span>
                            </div>
                            <div className="flex-1 overflow-y-auto p-3 space-y-3">
                                {grouped[col.key].map(o => <FloorCard key={o.id} order={o} col={col.key} now={now} />)}
                            </div>
                        </section>
                    ))}
                </main>
            )}
        </div>
    );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
    return (
        <div className="text-center hidden sm:block">
            <div className={`text-2xl lg:text-4xl font-black tabular-nums ${tone}`}>{value}</div>
            <div className="text-xs lg:text-sm text-white/50">{label}</div>
        </div>
    );
}

function FloorCard({ order: o, col, now }: { order: FloorOrder; col: Column; now: number }) {
    const est = Number(o.estimated_duration) || 0;
    const worked = workedSeconds(o, now);
    const remaining = est * 60 - worked;
    const tech = o.selected_services?.[0]?.technicianName;
    // [0] holds the order's floor details (technician, supervisor); services added on the floor follow it.
    const services = (o.selected_services || []).slice(1).map(s => s?.name || s?.label || s?.service).filter(Boolean) as string[];
    const waitedMin = Math.max(0, Math.floor((now - new Date(o.created_at).getTime()) / 60_000));
    const progress = est > 0 ? Math.min(100, Math.round((worked / (est * 60)) * 100)) : 0;

    let timer: string;
    let timerTone = "text-white";
    if (col === "waiting") {
        timer = waitedMin >= 60 ? `${Math.floor(waitedMin / 60)} س ${waitedMin % 60} د` : `${waitedMin} د`;
        timerTone = waitedMin >= 30 ? "text-amber-400" : "text-white/80";
    } else if (est > 0) {
        timer = remaining >= 0 ? fmtHMS(remaining) : `-${fmtHMS(-remaining)}`;
        timerTone = remaining >= 0 ? "text-emerald-400" : "text-rose-400";
    } else {
        timer = fmtHMS(worked);
    }

    return (
        <div className={`rounded-2xl p-4 bg-white/[0.04] border ${col === "late" ? "border-rose-500/50 animate-pulse" : "border-white/10"}`}>
            <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded-xl bg-white/5 flex items-center justify-center shrink-0"><Car size={26} /></div>
                    <div className="min-w-0">
                        <div className="text-xl lg:text-2xl font-black truncate">{o.vehicles?.make} {o.vehicles?.model}</div>
                        <div className="text-white/60 text-base lg:text-lg font-mono truncate">{o.vehicles?.plate_number}</div>
                    </div>
                </div>
                <div className="text-left shrink-0">
                    <div className="text-white/40 font-mono text-sm">#{o.report_number}</div>
                    {o.bay_number && <div className="mt-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-300 text-sm font-bold">خانة {o.bay_number}</div>}
                </div>
            </div>

            {services.length > 0 && (
                <p className="mt-3 text-sm text-white/60 line-clamp-1">{services.slice(0, 3).join(" • ")}{services.length > 3 ? ` +${services.length - 3}` : ""}</p>
            )}

            <div className="mt-3 flex items-end justify-between gap-3">
                <div className="flex items-center gap-2 text-white/70 min-w-0">
                    <Wrench size={16} className="shrink-0" />
                    <span className="truncate">{tech || "لم يُحدد فني"}</span>
                </div>
                <div className="text-left">
                    <div className="flex items-center gap-1 text-xs text-white/40 justify-end">
                        <Clock size={12} />{col === "waiting" ? "ينتظر منذ" : est > 0 ? "المتبقي" : "مدة العمل"}
                    </div>
                    <div className={`text-3xl lg:text-4xl font-black font-mono tabular-nums ${timerTone}`} dir="ltr">{timer}</div>
                </div>
            </div>

            {col !== "waiting" && est > 0 && (
                <div className="mt-3 h-2 rounded-full bg-white/10 overflow-hidden">
                    <div className={`h-full ${remaining >= 0 ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${progress}%` }} />
                </div>
            )}
        </div>
    );
}
