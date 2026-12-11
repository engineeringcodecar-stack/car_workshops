"use client";

import StageBadge from "@/components/StageBadge";
import { NextStepButton } from "@/components/WorkOrderStepDialogs";
import { useBranchFilter } from "@/lib/useBranchFilter";
import { useEffect, useRef, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { Wrench, ShieldAlert, Shield, ArrowLeft, Car, Activity, Loader2, Gauge, Search, Clock, ListTodo, AlertTriangle, Receipt, X } from "lucide-react";
import Link from "next/link";
import { DateRangeFilter, dayBoundsBaghdad } from "@/components/shared/DateRangeFilter";

type StatusFilter = "all" | "today" | "waiting" | "in_progress" | "delayed" | "awaiting_accounting";

type WorkOrderList = {
    id: string;
    report_number: number;
    status: string;
    workflow_stage?: string | null;
    branch_id: string | null;
    order_type?: string | null;
    bay_number: string | null;
    start_time: string | null;
    elapsed_time: number | null;
    odometer_reading: number;
    odometer_unit?: string;
    vehicles: { make: string; model: string; plate_number: string; clients?: { name: string } | null };
    technician: { name: string } | null;
    created_at: string;
    estimated_duration: number;
    is_delayed: boolean;
    selected_services: any[] | null;
    contract_id?: string | null;
    contract?: { name: string } | null;
};

function WorkOrdersListPageInner() {
    const { employeeRole, employeeBranchId, permissionWorkOrders, loading: authLoading } = useAuth();
    const searchParams = useSearchParams();
    const [orders, setOrders] = useState<WorkOrderList[]>([]);
    const [loading, setLoading] = useState(true);
    const [now, setNow] = useState(() => Date.now());

    const [branches, setBranches] = useState<{id: string, name: string}[]>([]);
    // "" is a real choice here — it means كل الفروع. `branchReady` tells the two apart
    // from "we haven't resolved the branch list yet", which is why the fetch waits on
    // the flag instead of on the id being truthy.
    const [selectedBranchId, setSelectedBranchId] = useBranchFilter(); // the sidebar's branch
    const [branchReady, setBranchReady] = useState(false);
    const [searchTerm, setSearchTerm] = useState("");
    // From/to date range (YYYY-MM-DD, Baghdad local) — empty means "no bound".
    const [dateFrom, setDateFrom] = useState("");
    const [dateTo, setDateTo] = useState("");
    // Status chip: الكل / اليوم / الانتظار / قيد العمل / متأخرة / بانتظار المحاسبة.
    // Seeded from the ?status= URL param so the home card's chips pre-select one.
    const paramStatus = (searchParams.get("status") || "all") as StatusFilter;
    const allowed: StatusFilter[] = ["all", "today", "waiting", "in_progress", "delayed", "awaiting_accounting"];
    const initialStatus: StatusFilter = allowed.includes(paramStatus) ? paramStatus : "all";
    const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialStatus);
    useEffect(() => { setStatusFilter(initialStatus); }, [initialStatus]);
    // Debounce timer for the realtime refetch — bursts of events collapse into one silent refresh.
    const realtimeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Hooks must run unconditionally (Rules of Hooks). Access guards early-return
    // below, after every hook/handler is declared.
    const isAuthorized = employeeRole === 'Owner' || permissionWorkOrders;
    // Owner/Admin drive the branch from this page's own dropdown (which offers كل الفروع).
    // Everyone else is locked to the branch on their employee record.
    const isBranchAdmin = employeeRole === 'Owner' || employeeRole === 'Admin';
    const isBranchPinned = !!employeeBranchId && !isBranchAdmin;
    const activeBranchId = isBranchPinned ? employeeBranchId : (selectedBranchId || null);

    // Filter the live orders by report number, plate, customer name, make/model or bay.
    // Then narrow down by the active status chip (delayed/today are computed here so the
    // chip's toggle feels instant without a refetch).
    const q = searchTerm.trim().toLowerCase();
    const sinceToday = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
    const matchesText = (o: WorkOrderList) => {
        if (!q) return true;
        const clients = o.vehicles?.clients;
        const clientName = Array.isArray(clients) ? clients[0]?.name : (clients as { name?: string } | undefined)?.name;
        return [String(o.report_number), o.vehicles?.make, o.vehicles?.model, o.vehicles?.plate_number, clientName, o.bay_number]
            .filter(Boolean)
            .some(v => String(v).toLowerCase().includes(q));
    };
    const matchesStatus = (o: WorkOrderList) => {
        if (statusFilter === "delayed") return o.status === "متأخر" || !!o.is_delayed;
        if (statusFilter === "today") return new Date(o.created_at).getTime() >= sinceToday;
        return true; // waiting / in_progress / awaiting_accounting are already server-filtered
    };
    const filteredOrders = orders.filter(o => matchesText(o) && matchesStatus(o));

    useEffect(() => {
        const interval = setInterval(() => setNow(Date.now()), 1000); // Check every second
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        const fetchBranches = async () => {
            const { data } = await supabase.from('branches').select('id, name');
            if (data && data.length > 0) {
                setBranches(data);
                // Start on the branch the sidebar has active. With none active, Owner/Admin
                // open on كل الفروع instead of silently landing on the first branch in the
                // list; anyone else keeps opening on a single branch as before.
            }
            setBranchReady(true);
        };
        fetchBranches();
    }, [employeeBranchId, isBranchAdmin]);

    useEffect(() => {
        if (authLoading || !isAuthorized) return;
        if (!branchReady) return; // Wait until the branch list has resolved

        fetchOrders();

        const channel = supabase.channel('work_orders_realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'inspection_reports' }, () => {
                // Trailing debounce: refetch once, ~500ms after the last event (silent — no spinner).
                if (realtimeTimer.current) clearTimeout(realtimeTimer.current);
                realtimeTimer.current = setTimeout(() => fetchOrders(), 500);
            })
            .subscribe();

        return () => {
            if (realtimeTimer.current) clearTimeout(realtimeTimer.current);
            supabase.removeChannel(channel);
        };
    }, [employeeBranchId, employeeRole, selectedBranchId, branchReady, authLoading, isAuthorized, dateFrom, dateTo, statusFilter]);



    const fetchOrders = async () => {
        let query = supabase
            .from('inspection_reports')
            .select(`id, report_number, status, workflow_stage, branch_id, order_type, created_at, estimated_duration, is_delayed, odometer_reading, odometer_unit, bay_number, start_time, elapsed_time, contract_id, contract:contracts(name), vehicles (make, model, plate_number, clients (name)), selected_services`)
            // NULL-safe: `<>` is false for NULL, so a plain .neq dropped legacy rows with no order_type.
            .or('order_type.is.null,order_type.neq.sale')
            .order('created_at', { ascending: false });

        // Narrow by the active chip. "awaiting_accounting" shows finished orders still at
        // that stage; every other chip works off open orders, so the default view drops
        // «تم الانتهاء» and «ملغى».
        if (statusFilter === 'awaiting_accounting') {
            query = query.eq('workflow_stage', 'awaiting_accounting').neq('status', 'ملغى');
        } else {
            query = query.neq('status', 'تم الانتهاء').neq('status', 'ملغى');
            if (statusFilter === 'waiting') query = query.eq('status', 'تم الاستلام');
            else if (statusFilter === 'in_progress') query = query.eq('status', 'قيد العمل');
            // «متأخر» and «اليوم» are mixed with is_delayed / created_at — narrowed client-side.
        }

        // null = كل الفروع, so no branch predicate at all.
        if (activeBranchId) {
            query = query.eq('branch_id', activeBranchId);
        }

        // Date range (Baghdad-local day boundaries). `.lt` on the day-after keeps the "to" day inclusive.
        const { fromIso, toIso } = dayBoundsBaghdad(dateFrom, dateTo);
        if (fromIso) query = query.gte('created_at', fromIso);
        if (toIso) query = query.lt('created_at', toIso);

        const { data } = await query;
        if (data) setOrders(data as any);
        setLoading(false);
    };

    // Access guards (placed after all hooks so the Rules of Hooks are respected).
    if (authLoading) {
        return (
            <div className="min-h-screen bg-background flex items-center justify-center">
                <Loader2 className="animate-spin text-emerald-500 w-12 h-12" />
            </div>
        );
    }

    if (!isAuthorized) {
        return (
            <div className="min-h-screen bg-background flex items-center justify-center p-4 text-center font-ibm" dir="rtl">
                <div className="glass-card p-8 rounded-3xl border border-rose-500/20 max-w-md w-full">
                    <h2 className="text-2xl font-bold text-rose-500 mb-2">غير مصرح بالوصول</h2>
                    <p className="text-muted-foreground mb-6">ليس لديك صلاحية للوصول إلى ساحة الورشة والعمل الحي.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl">
            <div className="max-w-7xl mx-auto space-y-8 animate-fade-in">

                {/* Header */}
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-border">
                    <div>
                        <h1 className="text-2xl md:text-3xl font-display font-bold text-foreground mb-2 flex items-center gap-3">
                            <Wrench className="text-blue-500" size={32} />
                            ساحة الورشة (أوامر العمل)
                        </h1>
                        <p className="text-muted-foreground">
                            إدارة العمليات، مراقبة الوقت، وتوجيه السيارات للفنيين
                        </p>
                    </div>
                    <div className="flex items-center gap-4">
                        {/* Branch Dropdown Select */}
                        {branches.length > 0 && (employeeRole === 'Owner' || employeeRole === 'Admin') && (
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-muted-foreground">الفرع:</span>
                                <select
                                    value={selectedBranchId}
                                    onChange={(e) => setSelectedBranchId(e.target.value)}
                                    className="bg-card border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500/50 cursor-pointer hover:border-border/80 transition-colors"
                                >
                                    <option value="">كل الفروع</option>
                                    {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                                </select>
                            </div>
                        )}
                        <Link href="/reception?new=1" className="btn-primary flex items-center gap-2 whitespace-nowrap px-6 py-2">
                            <span>+</span> أمر عمل جديد
                        </Link>
                    </div>
                </div>

                {/* Search */}
                <div className="relative">
                    <Search className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" size={18} />
                    <input
                        type="text"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder="بحث برقم التقرير، اللوحة، العميل، نوع السيارة، أو الخانة..."
                        className="input-field w-full"
                        style={{ paddingRight: '3rem' }}
                    />
                </div>

                {/* Date range */}
                <DateRangeFilter from={dateFrom} to={dateTo}
                    onChange={(f, t) => { setDateFrom(f); setDateTo(t); }}
                    label="تاريخ فتح الأمر" />
                {(dateFrom || dateTo) && (
                    <p className="text-xs text-muted-foreground -mt-4">
                        عرض الأوامر المفتوحة ضمن المدة المحددة فقط.
                    </p>
                )}

                {/* Status chips — the home card deep-links here with ?status= so these also
                    read as what the user just clicked. Toggling one is instant (no refetch
                    when it only narrows client-side). */}
                <div className="glass-card rounded-xl border border-border p-3 flex flex-wrap items-center gap-2" dir="rtl">
                    <span className="text-xs font-bold text-muted-foreground shrink-0 ml-2">الحالة:</span>
                    <StatusChip active={statusFilter === "all"} onClick={() => setStatusFilter("all")}
                        icon={<ListTodo size={13} />} label="الكل" tone="muted" />
                    <StatusChip active={statusFilter === "today"} onClick={() => setStatusFilter("today")}
                        icon={<ListTodo size={13} />} label="اليوم" tone="blue" />
                    <StatusChip active={statusFilter === "waiting"} onClick={() => setStatusFilter("waiting")}
                        icon={<Clock size={13} />} label="الانتظار" tone="amber" />
                    <StatusChip active={statusFilter === "in_progress"} onClick={() => setStatusFilter("in_progress")}
                        icon={<Wrench size={13} />} label="قيد العمل" tone="emerald" />
                    <StatusChip active={statusFilter === "delayed"} onClick={() => setStatusFilter("delayed")}
                        icon={<AlertTriangle size={13} />} label="متأخرة" tone="rose" />
                    <StatusChip active={statusFilter === "awaiting_accounting"} onClick={() => setStatusFilter("awaiting_accounting")}
                        icon={<Receipt size={13} />} label="بانتظار المحاسبة" tone="indigo" />
                    {statusFilter !== "all" && (
                        <button
                            type="button"
                            onClick={() => setStatusFilter("all")}
                            className="mr-auto px-2 py-1 rounded-lg text-xs text-muted-foreground border border-border hover:text-rose-400 hover:border-rose-500/30 flex items-center gap-1"
                            title="مسح الفلتر"
                        >
                            <X size={12} /> مسح
                        </button>
                    )}
                </div>

                {loading ? (
                    <div className="flex justify-center p-20"><div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" /></div>
                ) : filteredOrders.length === 0 ? (
                    <div className="glass-card p-12 text-center text-muted-foreground rounded-2xl border-border">
                        {orders.length === 0 ? "لا يوجد مركبات في الورشة حالياً." : "لا توجد نتائج مطابقة للبحث."}
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-5">
                        {filteredOrders.map(order => {
                            let currentLiveSeconds = (order.elapsed_time || 0) * 60;
                            if (order.status === 'قيد العمل' && order.start_time) {
                                const startMs = new Date(order.start_time).getTime();
                                currentLiveSeconds += Math.floor((now - startMs) / 1000);
                            }
                            
                            // An order saved without an estimated time has no countdown (it showed NaN:NaN).
                            const hasEstimate = Number(order.estimated_duration) > 0;
                            const totalEstimatedSeconds = hasEstimate ? Number(order.estimated_duration) * 60 : 0;
                            const remainingSeconds = totalEstimatedSeconds - currentLiveSeconds;
                            const isTimerDanger = hasEstimate && remainingSeconds <= 0;
                            
                            const absRemaining = Math.abs(remainingSeconds);
                            const fmtHMS = (total: number) => {
                                const s = Math.max(0, Math.floor(total));
                                const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
                                const pad = (n: number) => n.toString().padStart(2, '0');
                                return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
                            };
                            const timeString = fmtHMS(absRemaining);
                            // Only what the order actually has; whatever is not set yet goes on one quiet line.
                            const odo = order.odometer_reading ? `${order.odometer_reading.toLocaleString()} ${order.odometer_unit === 'mi' ? 'ميل' : 'كم'}` : '';
                            const facts = [
                                { icon: <Shield className="text-rose-400" size={16} />, label: 'المشرف', value: order.selected_services?.[0]?.shiftSupervisor },
                                { icon: <Wrench className="text-blue-400" size={16} />, label: 'الفني', value: order.selected_services?.[0]?.technicianName },
                                { icon: <Activity className="text-emerald-400" size={16} />, label: 'الخانة', value: order.bay_number },
                                { icon: <Gauge className="text-cyan-400" size={16} />, label: 'العداد', value: odo },
                            ];
                            const unset = facts.filter(f => !f.value).map(f => f.label);
                            
                            return (
                            <div key={order.id} className="glass-card p-6 rounded-2xl border-border relative group overflow-hidden transition-all hover:border-blue-500/30 flex flex-col justify-between">
                                <div>
                                    <div className="flex justify-between items-start mb-4">
                                        <div className="flex flex-col gap-2">
                                            <StageBadge stage={order.workflow_stage} status={order.status} orderType={order.order_type} services={order.selected_services} className="w-max" />
                                            {order.contract_id && (
                                                <span className="text-xs font-bold px-2 py-1 rounded-lg w-max bg-amber-500/15 text-amber-400 border border-amber-500/30">
                                                    عقد {order.contract?.name || ""}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex flex-col items-end gap-0.5">
                                            <span className="font-mono text-muted-foreground font-bold text-lg">#{order.report_number}</span>
                                            {(() => {
                                                const d = new Date(order.created_at);
                                                const pad = (n: number) => String(n).padStart(2, '0');
                                                return (
                                                    <span className="font-mono text-xs text-muted-foreground/70 whitespace-nowrap">
                                                        {pad(d.getDate())}/{pad(d.getMonth() + 1)}/{d.getFullYear()} {pad(d.getHours())}:{pad(d.getMinutes())}
                                                    </span>
                                                );
                                            })()}
                                        </div>
                                    </div>
                                    
                                    <div className="flex items-center gap-4 mb-5">
                                        <div className="w-12 h-12 rounded-xl bg-blue-500/10 text-blue-400 flex items-center justify-center shrink-0">
                                            <Car size={24} />
                                        </div>
                                        <div className="min-w-0">
                                            <h3 className="font-bold text-lg text-foreground truncate">{order.vehicles?.make} {order.vehicles?.model}</h3>
                                            <p className="text-sm text-muted-foreground mt-1 truncate">
                                                {order.vehicles?.plate_number} 
                                                {order.vehicles?.clients && (Array.isArray(order.vehicles.clients) ? order.vehicles.clients[0]?.name : order.vehicles.clients.name) ? ` • ${Array.isArray(order.vehicles.clients) ? order.vehicles.clients[0]?.name : order.vehicles.clients.name}` : ''}
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex flex-col gap-1.5 mb-4 text-sm font-bold text-muted-foreground border-b border-border/50 pb-3">
                                        {facts.filter(f => f.value).map(f => (
                                            <div key={f.label} className="flex items-center gap-2">
                                                {f.icon} {f.label}: <span className="text-foreground">{f.value}</span>
                                            </div>
                                        ))}
                                        {unset.length > 0 && <p className="text-xs font-normal text-muted-foreground">لم يُحدد بعد: {unset.join('، ')}</p>}
                                    </div>

                                    <div className="space-y-3 mb-6">
                                        {hasEstimate ? <div className="flex flex-col items-center justify-center p-4 rounded-xl bg-background/50 border border-border">
                                            <span className="text-sm text-muted-foreground mb-1">الوقت المتبقي</span>
                                            <div className={`text-4xl font-black font-mono tracking-wider ${isTimerDanger ? 'text-rose-500' : 'text-emerald-500'}`}>
                                                {order.status === 'قيد العمل' ? (
                                                    !hasEstimate ? '—' : remainingSeconds > 0 ? timeString : `-${timeString}`
                                                ) : (
                                                    order.estimated_duration > 0 ? fmtHMS(order.estimated_duration * 60) : '—'
                                                )}
                                            </div>
                                        </div> : <p className="text-xs text-muted-foreground">بدون وقت مقدّر للعمل.</p>}
                                        {/* Delay Warning */}
                                        {(order.is_delayed || order.status === 'متأخر' || isTimerDanger) && order.status === 'قيد العمل' && (
                                            <div className="flex justify-center items-center gap-1 text-rose-500 text-sm font-bold bg-rose-500/10 px-3 py-2 rounded-lg">
                                                <ShieldAlert size={16} /> تجاوز الوقت المحدد!
                                            </div>
                                        )}
                                    </div>
                                </div>
                                {/* The next step from the card: same window as on the order page; the card refreshes in place. */}
                                <div className="flex flex-wrap gap-3">
                                    <NextStepButton order={order} onDone={fetchOrders} className="flex-1 min-w-[9rem] py-3 rounded-xl" />
                                    <Link href={`/work-orders/${order.id}`} className="flex-1 flex items-center justify-center gap-2 py-3 bg-muted hover:bg-blue-600 hover:text-white text-foreground transition-colors font-bold rounded-xl text-sm whitespace-nowrap border border-transparent hover:border-blue-500 shadow-sm">
                                        تفاصيل الصيانة <ArrowLeft size={18} />
                                    </Link>
                                    <Link href={`/reception?edit=${order.id}`} className="px-5 py-3 bg-muted hover:bg-rose-600/10 hover:text-rose-500 text-muted-foreground transition-colors font-bold rounded-xl text-sm whitespace-nowrap border border-transparent hover:border-rose-500/30">
                                        تعديل
                                    </Link>
                                </div>
                            </div>
                        )})}
                    </div>
                )}
            </div>
        </div>
    );
}

type Tone = "muted" | "blue" | "amber" | "emerald" | "rose" | "indigo";
function StatusChip({ active, onClick, icon, label, tone }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; tone: Tone }) {
    const toneCls: Record<Tone, string> = {
        muted: "bg-muted/40 text-foreground border-border",
        blue: "bg-blue-500/15 text-blue-400 border-blue-500/30",
        amber: "bg-amber-500/15 text-amber-400 border-amber-500/30",
        emerald: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
        rose: "bg-rose-500/15 text-rose-400 border-rose-500/30",
        indigo: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30",
    };
    const off = "bg-card text-muted-foreground border-border hover:border-blue-500/30 hover:text-blue-400";
    return (
        <button
            type="button"
            onClick={onClick}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border inline-flex items-center gap-1.5 ${active ? toneCls[tone] : off}`}
        >
            {icon}{label}
        </button>
    );
}

export default function WorkOrdersListPage() {
    return (
        <Suspense fallback={<div className="min-h-screen bg-background flex items-center justify-center"><Loader2 className="animate-spin text-emerald-500 w-12 h-12" /></div>}>
            <WorkOrdersListPageInner />
        </Suspense>
    );
}
