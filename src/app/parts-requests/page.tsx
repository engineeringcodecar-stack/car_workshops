"use client";

// طلبات قطع الغيار — parts customers need that the branch does not have, followed step by step:
// تحتاج طلب ← انطلبت من المورد ← وصلت ← تم التبليغ ← مكتمل (or مؤجل / ملغى). Each request is tied
// to the work order it came from; the summary adds up how many of each part are wanted.
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { fetchAllPaged } from "@/lib/paged";
import { useAuth } from "@/lib/AuthProvider";
import { showError, showSuccess } from "@/lib/alerts";
import PartsRequestModal from "@/components/PartsRequestModal";
import { StatusChip, PriorityBadge, StepBar } from "@/components/PartsRequestBits";
import {
    availabilityOf, isOpenStatus, isPartsBranchName, partKey, PRIORITIES, PRIORITY_RANK, NEXT_STEP, requestCode, STATUSES,
    type Availability, type PartsRequest, type Priority, type RequestStatus,
} from "@/lib/partsRequests";
import {
    Search, Plus, FileText, Zap, Boxes, Package, User, Phone, PhoneCall, Check, Loader2, X, Printer, ClipboardList,
    Archive, CircleAlert, PackageCheck, Link2, CirclePause, Ban, Pencil, ChevronLeft, Building2,
} from "lucide-react";

type Branch = { id: string; name: string };
type StatusFilter = "open" | RequestStatus | "all";

const fmtNum = (n: number) => Number(n || 0).toLocaleString("en-US");
const fmtTime = (iso: string) => new Date(iso).toLocaleString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parts_requests is newer than the generated types
const requestsTable = () => (supabase as any).from("parts_requests");

export default function PartsRequestsPage() {
    const { employeeRole, employeeBranchId, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin" || employeeRole === "BranchManager" || employeeRole === "Supervisor";

    const [branches, setBranches] = useState<Branch[] | null>(null);
    useEffect(() => {
        supabase.from("branches").select("id, name").order("name").then(({ data }) => setBranches((data || []) as Branch[]));
    }, []);
    const partsBranches = useMemo(() => (branches || []).filter(b => isPartsBranchName(b.name)), [branches]);
    const activeBranch = (branches || []).find(b => b.id === employeeBranchId) || null;
    // One branch selected: that branch (if it is a parts branch). All branches: every parts branch.
    const scope = activeBranch ? (isPartsBranchName(activeBranch.name) ? [activeBranch.id] : []) : partsBranches.map(b => b.id);
    const scopeKey = scope.join(",");
    const branchName = (id: string) => (branches || []).find(b => b.id === id)?.name || "";

    const [rows, setRows] = useState<PartsRequest[]>([]);
    const [stock, setStock] = useState<Record<string, number>>({});
    const [orders, setOrders] = useState<Record<string, number | null>>({});
    const [tick, setTick] = useState(0);
    const [fetchedKey, setFetchedKey] = useState("");
    const fetchKey = `${scopeKey}|${tick}`;
    const loading = branches === null || (scope.length > 0 && fetchedKey !== fetchKey);
    const [loadError, setLoadError] = useState("");

    useEffect(() => {
        if (!scopeKey) return;
        let cancelled = false;
        (async () => {
            let data: unknown[] | null = null, error: { message: string } | null = null;
            try {
                data = await fetchAllPaged<unknown>((from, to) => requestsTable().select("*")
                    .in("branch_id", scopeKey.split(",")).is("deleted_at", null)
                    .order("created_at", { ascending: false }).order("id").range(from, to));
            } catch (e) { error = { message: e instanceof Error ? e.message : String((e as { message?: string })?.message || e) }; }
            if (cancelled) return;
            if (error) { setLoadError(error.message); setFetchedKey(fetchKey); return; }
            const list = (data || []) as PartsRequest[];
            const invIds = [...new Set(list.map(r => r.inventory_id).filter((x): x is string => !!x))];
            const repIds = [...new Set(list.map(r => r.source_report_id).filter((x): x is string => !!x))];
            const [inv, rep] = await Promise.all([
                invIds.length ? supabase.from("inventory").select("id, quantity").in("id", invIds) : Promise.resolve({ data: [] }),
                repIds.length ? supabase.from("inspection_reports").select("id, report_number").in("id", repIds) : Promise.resolve({ data: [] }),
            ]);
            if (cancelled) return;
            setStock(Object.fromEntries(((inv.data || []) as { id: string; quantity: number | null }[]).map(i => [i.id, Number(i.quantity) || 0])));
            setOrders(Object.fromEntries(((rep.data || []) as { id: string; report_number: number | null }[]).map(r => [r.id, r.report_number])));
            setLoadError(""); setRows(list); setFetchedKey(fetchKey);
        })();
        return () => { cancelled = true; };
    }, [scopeKey, fetchKey]);
    const reload = () => setTick(t => t + 1);

    const [search, setSearch] = useState("");
    const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
    const [priorityFilter, setPriorityFilter] = useState<Priority | "">("");
    const [branchFilter, setBranchFilter] = useState("");
    const [inStockOnly, setInStockOnly] = useState(false);
    const [adding, setAdding] = useState(false);
    const [notifyFor, setNotifyFor] = useState<PartsRequest | null>(null);
    const [editing, setEditing] = useState<PartsRequest | null>(null);
    const [summaryOpen, setSummaryOpen] = useState(false);
    const [busy, setBusy] = useState("");

    const avail = (r: PartsRequest) => availabilityOf(r, stock);
    const open = rows.filter(r => isOpenStatus(r.status));
    const stats = {
        open: open.length,
        urgent: open.filter(r => r.priority === "عاجل").length,
        arrived: rows.filter(r => r.status === "وصلت").length,
        inStock: open.filter(r => (r.status === "تحتاج طلب" || r.status === "انطلبت من المورد") && avail(r).kind === "full").length,
    };
    const count = (f: StatusFilter) => rows.filter(r => (branchFilter ? r.branch_id === branchFilter : true) &&
        (f === "all" ? true : f === "open" ? isOpenStatus(r.status) : r.status === f)).length;

    const q = search.trim().replace(/\s+/g, " ").toLowerCase();
    const shown = rows.filter(r => {
        if (statusFilter === "open" ? !isOpenStatus(r.status) : statusFilter !== "all" && r.status !== statusFilter) return false;
        if (priorityFilter && r.priority !== priorityFilter) return false;
        if (branchFilter && r.branch_id !== branchFilter) return false;
        if (inStockOnly && avail(r).kind !== "full") return false;
        if (!q) return true;
        const order = r.source_report_id ? orders[r.source_report_id] : null;
        return [r.part_name, r.part_number, r.customer_name, r.customer_phone, r.car, requestCode(r.request_number), order ? `#${order}` : ""]
            .some(v => (v || "").toLowerCase().includes(q));
    }).sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || b.created_at.localeCompare(a.created_at));

    const advance = async (r: PartsRequest) => {
        const step = NEXT_STEP[r.status];
        if (!step) return;
        if (step.to === "تم التبليغ") { setNotifyFor(r); return; }
        setBusy(r.id);
        const { error } = await requestsTable().update({ status: step.to }).eq("id", r.id);
        setBusy("");
        if (error) { showError("تعذّر الحفظ", error.message); return; }
        showSuccess(step.to, `${requestCode(r.request_number)} — ${r.part_name}`);
        reload();
    };

    if (authLoading || branches === null) {
        return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-rose-500 w-10 h-10" /></div>;
    }
    if (scope.length === 0) {
        return (
            <div className="p-8 flex items-center justify-center min-h-[50vh] font-ibm" dir="rtl">
                <div className="glass-card p-8 rounded-2xl border border-border text-center max-w-md">
                    <CircleAlert className="mx-auto text-amber-500 mb-4" size={44} />
                    <h2 className="text-xl font-bold mb-2">هذه الشاشة لفرع قطع الغيار</h2>
                    <p className="text-muted-foreground text-sm">{partsBranches.length === 0 ? "لا يوجد فرع باسم «قطع الغيار» بعد. أضفه من الإعدادات ثم ارجع هنا." : "اختر فرع قطع الغيار من القائمة الجانبية لعرض طلباته."}</p>
                </div>
            </div>
        );
    }
    const addBranch = branchFilter || scope[0];

    const STATUS_TABS: { key: StatusFilter; label: string }[] = [
        { key: "open", label: "المفتوحة" },
        ...(["تحتاج طلب", "انطلبت من المورد", "وصلت", "تم التبليغ", "مؤجل", "مكتمل", "ملغى"] as RequestStatus[]).map(s => ({ key: s as StatusFilter, label: s })),
        { key: "all", label: "الكل" },
    ];

    return (
        <>
        <div className="p-4 md:p-8 space-y-5 font-ibm animate-fade-in print:hidden" dir="rtl">
            {/* Header */}
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
                <div>
                    <h1 className="text-3xl md:text-4xl font-display font-bold text-foreground">طلبات قطع الغيار</h1>
                    <p className="text-muted-foreground mt-1">القطع اللي يحتاجها الزبائن: نطلبها، نستلمها، نبلّغ الزبون، ونسلّمها.</p>
                </div>
                <div className="flex flex-col sm:flex-row gap-3 lg:w-[36rem]">
                    <div className="relative flex-1">
                        <Search size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ابحث: قطعة، زبون، هاتف، رقم الأمر" className="input-field w-full h-12" style={{ paddingRight: "2.75rem" }} />
                    </div>
                    <button onClick={() => setAdding(true)} className="h-12 px-6 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-2 shadow-lg shadow-rose-600/20 shrink-0">
                        <Plus size={20} /> طلب جديد
                    </button>
                </div>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                    { label: "طلبات مفتوحة", value: stats.open, icon: <FileText size={22} />, tone: "bg-blue-500/15 text-blue-400", go: () => setStatusFilter("open") },
                    { label: "عاجلة", value: stats.urgent, icon: <Zap size={22} />, tone: "bg-rose-500/15 text-rose-500", go: () => { setStatusFilter("open"); setPriorityFilter("عاجل"); } },
                    { label: "وصلت — بلّغ الزبون", value: stats.arrived, icon: <PackageCheck size={22} />, tone: "bg-emerald-500/15 text-emerald-400", go: () => setStatusFilter("وصلت") },
                    { label: "موجودة بالمخزن", value: stats.inStock, icon: <Boxes size={22} />, tone: "bg-teal-500/15 text-teal-400", go: () => { setStatusFilter("open"); setInStockOnly(true); } },
                ].map(s => (
                    <button key={s.label} onClick={s.go} className="glass-card rounded-2xl border border-border p-4 flex items-center justify-between text-right hover:border-rose-500/30 transition-colors">
                        <div><p className="text-sm font-bold text-foreground">{s.label}</p><p className="text-3xl font-black mt-1 tabular-nums">{fmtNum(s.value)}</p></div>
                        <div className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${s.tone}`}>{s.icon}</div>
                    </button>
                ))}
            </div>

            {/* Filters */}
            <div className="glass-card rounded-2xl border border-border p-3 md:p-4 space-y-3">
                <div className="flex flex-wrap gap-1.5">
                    {STATUS_TABS.map(t => {
                        const on = statusFilter === t.key;
                        return <button key={t.key} onClick={() => setStatusFilter(t.key)}
                            className={`px-3.5 py-2 rounded-xl text-sm font-bold whitespace-nowrap flex items-center gap-1.5 border transition-colors ${on ? "bg-rose-600 border-rose-600 text-white" : "bg-card border-border text-muted-foreground hover:text-foreground"}`}>
                            {t.label}<span className={`text-[11px] rounded-md px-1.5 ${on ? "bg-white/20" : "bg-muted"}`}>{fmtNum(count(t.key))}</span>
                        </button>;
                    })}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <select value={priorityFilter} onChange={e => setPriorityFilter(e.target.value as Priority | "")} className="input-field h-10 w-auto min-w-[10rem] text-sm">
                        <option value="">كل الأولويات</option>{PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
                    </select>
                    {scope.length > 1 && (
                        <select value={branchFilter} onChange={e => setBranchFilter(e.target.value)} className="input-field h-10 w-auto min-w-[10rem] text-sm">
                            <option value="">كل فروع القطع</option>{scope.map(id => <option key={id} value={id}>{branchName(id)}</option>)}
                        </select>
                    )}
                    <label className="flex items-center gap-2 text-sm px-3 h-10 rounded-xl border border-border bg-card cursor-pointer">
                        <input type="checkbox" checked={inStockOnly} onChange={e => setInStockOnly(e.target.checked)} className="accent-rose-500 w-4 h-4" /> موجودة بالمخزن فقط
                    </label>
                    {(priorityFilter || branchFilter || inStockOnly || search) && (
                        <button onClick={() => { setPriorityFilter(""); setBranchFilter(""); setInStockOnly(false); setSearch(""); }} className="text-xs text-rose-400 hover:underline px-2">مسح الفلاتر</button>
                    )}
                    <button onClick={() => setSummaryOpen(true)} className="ms-auto h-10 px-4 rounded-xl border border-border bg-card text-sm font-bold flex items-center gap-2 hover:border-rose-500/40">
                        <ClipboardList size={16} className="text-rose-400" /> تقرير ملخص القطع
                    </button>
                </div>
            </div>

            {loadError && <p className="text-sm text-rose-400">تعذّر تحميل الطلبات: {loadError}</p>}

            {/* Cards, urgent first */}
            {loading ? (
                <div className="flex justify-center py-16"><Loader2 className="animate-spin text-rose-500 w-8 h-8" /></div>
            ) : shown.length === 0 ? (
                <div className="glass-card rounded-2xl border border-border p-10 text-center text-muted-foreground">لا توجد طلبات تطابق الفلتر.</div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {shown.map(r => {
                        const a = avail(r);
                        const step = NEXT_STEP[r.status];
                        const order = r.source_report_id ? orders[r.source_report_id] : null;
                        const callNow = r.status === "وصلت";
                        return (
                            <div key={r.id} className={`glass-card rounded-2xl border p-4 flex flex-col gap-3 ${callNow ? "border-emerald-500/40" : "border-border"}`}>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs text-muted-foreground flex items-center gap-1.5"><FileText size={14} /><span dir="ltr">{requestCode(r.request_number)}</span>
                                        {order != null && <span className="flex items-center gap-1 text-sky-400"><Link2 size={12} />أمر #{order}</span>}</span>
                                    <PriorityBadge priority={r.priority} />
                                </div>
                                <button onClick={() => setEditing(r)} className="text-right text-lg font-bold text-foreground leading-snug hover:text-rose-300">
                                    {r.part_name}{r.car ? <span className="text-muted-foreground font-medium"> — {r.car}</span> : null}
                                </button>
                                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
                                    <p className="flex items-center gap-1.5 min-w-0"><Package size={15} className="text-muted-foreground shrink-0" /><span className="text-muted-foreground">الكمية:</span><b>{fmtNum(r.quantity)}</b></p>
                                    {scope.length > 1 && <p className="flex items-center gap-1.5 min-w-0 text-muted-foreground"><Building2 size={15} className="shrink-0" /><span className="truncate">{branchName(r.branch_id)}</span></p>}
                                    <p className="flex items-center gap-1.5 min-w-0 col-span-2"><User size={15} className="text-muted-foreground shrink-0" /><b className="truncate">{r.customer_name || "—"}</b></p>
                                    <p className="flex items-center gap-1.5 min-w-0 col-span-2"><Phone size={15} className="text-muted-foreground shrink-0" />
                                        {r.customer_phone ? <a href={`tel:${r.customer_phone}`} dir="ltr" className={`font-bold hover:text-rose-300 ${callNow ? "text-emerald-400 text-base" : ""}`}>{r.customer_phone}</a> : <span>—</span>}</p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <StatusChip status={r.status} />
                                    {isOpenStatus(r.status) && a.kind === "full" && (r.status === "تحتاج طلب" || r.status === "انطلبت من المورد") && <span className="text-xs font-bold text-teal-400 flex items-center gap-1"><Boxes size={14} />موجودة بالمخزن ({fmtNum(a.inStock)})</span>}
                                    {isOpenStatus(r.status) && a.kind === "partial" && <span className="text-xs font-bold text-amber-400">بالمخزن {fmtNum(a.inStock)} من {fmtNum(r.quantity)}</span>}
                                </div>
                                {r.status !== "مؤجل" && r.status !== "ملغى" && <StepBar status={r.status} />}
                                <div className="flex gap-2 mt-auto pt-1">
                                    {step ? (
                                        <button onClick={() => advance(r)} disabled={busy === r.id}
                                            className={`flex-1 py-2.5 rounded-xl font-bold flex items-center justify-center gap-2 transition-colors disabled:opacity-60 ${callNow ? "bg-emerald-600 hover:bg-emerald-500 text-white" : "border-2 border-rose-600 text-rose-400 hover:bg-rose-600 hover:text-white"}`}>
                                            {busy === r.id ? <Loader2 size={18} className="animate-spin" /> : step.to === "تم التبليغ" ? <PhoneCall size={18} /> : <ChevronLeft size={18} />} {step.label}
                                        </button>
                                    ) : <p className="flex-1 text-xs text-muted-foreground self-center">{r.status === "مكتمل" && r.completed_at ? `اكتمل ${fmtTime(r.completed_at)}` : r.status}</p>}
                                    <button onClick={() => setEditing(r)} className="px-3 rounded-xl border border-border bg-card hover:border-rose-500/40 text-muted-foreground" aria-label="تعديل الطلب" title="تعديل / تأجيل / إلغاء"><Pencil size={16} /></button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

        </div>
            {adding && addBranch && <PartsRequestModal branchId={addBranch} onClose={() => setAdding(false)} onSaved={reload} />}
            {notifyFor && <NotifyModal r={notifyFor} onClose={() => setNotifyFor(null)} onSaved={reload} />}
            {editing && <EditModal r={editing} a={avail(editing)} order={editing.source_report_id ? orders[editing.source_report_id] ?? null : null} canArchive={isManager} onClose={() => setEditing(null)} onSaved={reload} />}
            {summaryOpen && <SummaryModal rows={open.filter(r => !branchFilter || r.branch_id === branchFilter)} stock={stock} branchNames={(branchFilter ? [branchFilter] : scope).map(branchName)} onClose={() => setSummaryOpen(false)} />}
        </>
    );
}

function useEscape(onClose: () => void) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);
}

function Shell({ title, icon, onClose, children, wide }: { title: string; icon: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
    useEscape(onClose);
    return (
        <div className="fixed inset-0 z-[200] bg-black/70 backdrop-blur-sm flex items-center justify-center p-3 print:hidden" dir="rtl" onClick={onClose}>
            <div className={`bg-background border border-border rounded-3xl w-full ${wide ? "max-w-4xl" : "max-w-lg"} max-h-[92vh] overflow-y-auto p-5 space-y-4`} onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between gap-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">{icon}{title}</h2>
                    <button onClick={onClose} aria-label="إغلاق" className="p-2 rounded-xl bg-muted hover:bg-rose-500 hover:text-white border border-border"><X size={18} /></button>
                </div>
                {children}
            </div>
        </div>
    );
}

/** «تبليغ الزبون»: the part arrived; call the customer and record that they were told. */
function NotifyModal({ r, onClose, onSaved }: { r: PartsRequest; onClose: () => void; onSaved: () => void }) {
    const [note, setNote] = useState("");
    const [saving, setSaving] = useState(false);
    const save = async () => {
        setSaving(true);
        const line = `${fmtTime(new Date().toISOString())}: ${note.trim() || "تم تبليغ الزبون بوصول القطعة"}`;
        const { error } = await requestsTable().update({
            status: "تم التبليغ",
            contact_note: [line, r.contact_note].filter(Boolean).join("\n").slice(0, 2000),
        }).eq("id", r.id);
        setSaving(false);
        if (error) { showError("تعذّر الحفظ", error.message); return; }
        showSuccess("تم تسجيل التبليغ", `${requestCode(r.request_number)} — ${r.customer_name || r.part_name}`);
        onSaved(); onClose();
    };
    return (
        <Shell title={`تبليغ الزبون — ${requestCode(r.request_number)}`} icon={<PhoneCall size={20} className="text-emerald-400" />} onClose={onClose}>
            <div className="rounded-2xl bg-emerald-500/5 border border-emerald-500/30 p-4 space-y-2">
                <p className="text-sm text-muted-foreground">وصلت القطعة: <b className="text-foreground">{r.part_name}</b> × {fmtNum(r.quantity)}{r.car ? ` — ${r.car}` : ""}</p>
                <p className="text-lg font-bold flex items-center gap-2"><User size={18} className="text-muted-foreground" />{r.customer_name || "—"}</p>
                {r.customer_phone
                    ? <a href={`tel:${r.customer_phone}`} dir="ltr" className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-lg"><PhoneCall size={18} />{r.customer_phone}</a>
                    : <p className="text-sm text-amber-400">لا يوجد رقم هاتف لهذا الطلب.</p>}
            </div>
            <div className="space-y-1.5">
                <label className="text-sm font-medium text-muted-foreground">ملاحظة التبليغ</label>
                <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} placeholder="مثال: أبلغته، يجي باچر الصبح" className="input-field resize-none" />
            </div>
            {r.contact_note && <div className="rounded-2xl bg-muted/30 border border-border p-3 text-xs whitespace-pre-line text-muted-foreground max-h-32 overflow-y-auto">{r.contact_note}</div>}
            <button onClick={save} disabled={saving} className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                {saving ? <Loader2 className="animate-spin" size={18} /> : <Check size={18} />} تم تبليغ الزبون
            </button>
        </Shell>
    );
}

function EditModal({ r, a, order, canArchive, onClose, onSaved }: { r: PartsRequest; a: Availability; order: number | null; canArchive: boolean; onClose: () => void; onSaved: () => void }) {
    const [priority, setPriority] = useState<Priority>((PRIORITIES as readonly string[]).includes(r.priority) ? r.priority : "متوسط");
    const [status, setStatus] = useState<RequestStatus>(r.status);
    const [qty, setQty] = useState(String(r.quantity));
    const [note, setNote] = useState(r.note || "");
    const [saving, setSaving] = useState(false);
    const write = async (patch: Record<string, unknown>, done: string) => {
        setSaving(true);
        const { error } = await requestsTable().update(patch).eq("id", r.id);
        setSaving(false);
        if (error) { showError("تعذّر الحفظ", error.message); return; }
        showSuccess(done, requestCode(r.request_number));
        onSaved(); onClose();
    };
    const save = () => {
        const n = Number(qty);
        if (!Number.isFinite(n) || n <= 0) { showError("تنبيه", "الكمية يجب أن تكون أكبر من صفر."); return; }
        write({ priority, status, quantity: n, note: note.trim() || null }, "تم حفظ الطلب");
    };
    const steps: [string, string | null | undefined][] = [
        ["سُجّل", r.created_at], ["انطلب من المورد", r.ordered_at], ["وصل", r.arrived_at], ["تم التبليغ", r.contacted_at], ["اكتمل", r.completed_at],
    ];
    return (
        <Shell title={`${requestCode(r.request_number)} — ${r.part_name}`} icon={<FileText size={20} className="text-rose-500" />} onClose={onClose}>
            <div className="flex flex-wrap items-center gap-2"><StatusChip status={r.status} /><PriorityBadge priority={r.priority} />
                {order != null && <span className="text-xs text-sky-400 flex items-center gap-1"><Link2 size={13} />مرتبط بأمر العمل #{order}</span>}</div>
            <div className="grid grid-cols-2 gap-2 text-sm">
                <p><span className="text-muted-foreground">الزبون: </span><b>{r.customer_name || "—"}</b></p>
                <p><span className="text-muted-foreground">هاتف: </span>{r.customer_phone ? <a href={`tel:${r.customer_phone}`} dir="ltr" className="font-bold">{r.customer_phone}</a> : "—"}</p>
                <p><span className="text-muted-foreground">السيارة: </span><b>{r.car || "—"}</b></p>
                <p><span className="text-muted-foreground">رقم القطعة: </span><b dir="ltr">{r.part_number || "—"}</b></p>
                <p className="col-span-2"><span className="text-muted-foreground">المخزن: </span>
                    <b>{a.kind === "unlinked" ? "غير مرتبطة بمادة في المخزن" : `المتاح ${fmtNum(a.inStock)}`}</b></p>
            </div>
            <ol className="rounded-2xl bg-muted/20 border border-border p-3 space-y-1 text-xs">
                {steps.map(([l, at]) => <li key={l} className={`flex justify-between gap-3 ${at ? "" : "text-muted-foreground/60"}`}><span>{at ? "●" : "○"} {l}</span><span>{at ? fmtTime(at) : "—"}</span></li>)}
            </ol>
            {r.contact_note && (
                <div className="rounded-2xl bg-muted/30 border border-border p-3 text-sm whitespace-pre-line">
                    <p className="text-xs text-muted-foreground mb-1">سجل التبليغ</p>{r.contact_note}
                </div>
            )}
            <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">الحالة</label>
                    <select value={status} onChange={e => setStatus(e.target.value as RequestStatus)} className="input-field">{STATUSES.map(s => <option key={s}>{s}</option>)}</select>
                </div>
                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">الأولوية</label>
                    <select value={priority} onChange={e => setPriority(e.target.value as Priority)} className="input-field">{PRIORITIES.map(p => <option key={p}>{p}</option>)}</select>
                </div>
                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">الكمية</label>
                    <input value={qty} onChange={e => setQty(e.target.value.replace(/[^\d]/g, ""))} inputMode="numeric" dir="ltr" className="input-field text-center" />
                </div>
                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">ملاحظة</label>
                    <input value={note} onChange={e => setNote(e.target.value)} className="input-field" />
                </div>
            </div>
            <button onClick={save} disabled={saving} className="w-full py-3 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                {saving ? <Loader2 className="animate-spin" size={18} /> : <Check size={18} />} حفظ
            </button>
            <div className="flex flex-wrap gap-2">
                {isOpenStatus(r.status) && r.status !== "مؤجل" && (
                    <button onClick={() => write({ status: "مؤجل" }, "تم تأجيل الطلب")} disabled={saving} className="flex-1 py-2.5 rounded-xl border border-border bg-card hover:border-zinc-400/60 font-bold flex items-center justify-center gap-2 text-sm"><CirclePause size={16} /> تأجيل</button>
                )}
                {r.status !== "ملغى" && r.status !== "مكتمل" && (
                    <button onClick={() => write({ status: "ملغى" }, "تم إلغاء الطلب")} disabled={saving} className="flex-1 py-2.5 rounded-xl border border-border bg-card hover:border-rose-500/60 hover:text-rose-400 font-bold flex items-center justify-center gap-2 text-sm"><Ban size={16} /> إلغاء الطلب</button>
                )}
                {canArchive && (
                    <button onClick={() => write({ deleted_at: new Date().toISOString() }, "تمت أرشفة الطلب")} disabled={saving}
                        className="px-4 py-2.5 rounded-xl border border-border bg-muted text-muted-foreground hover:text-rose-400 font-bold flex items-center gap-2 text-sm" title="يخفي الطلب من القائمة ويبقى في سجل الرقابة">
                        <Archive size={16} /> أرشفة
                    </button>
                )}
            </div>
        </Shell>
    );
}

type SummaryRow = { key: string; name: string; number: string; qty: number; requests: number; urgent: number; inStock: number | null };

function SummaryModal({ rows, stock, branchNames, onClose }: { rows: PartsRequest[]; stock: Record<string, number>; branchNames: string[]; onClose: () => void }) {
    const [includeNotified, setIncludeNotified] = useState(false);
    const list = useMemo(() => {
        const m = new Map<string, SummaryRow>();
        rows.filter(r => r.status !== "مؤجل" && (includeNotified || (r.status !== "تم التبليغ" && r.status !== "وصلت"))).forEach(r => {
            const k = partKey(r);
            const cur = m.get(k) || { key: k, name: r.part_name.trim(), number: r.part_number || "", qty: 0, requests: 0, urgent: 0, inStock: r.inventory_id && r.inventory_id in stock ? stock[r.inventory_id] : null };
            cur.qty += Number(r.quantity) || 0;
            cur.requests += 1;
            if (r.priority === "عاجل") cur.urgent += 1;
            if (!cur.number && r.part_number) cur.number = r.part_number;
            m.set(k, cur);
        });
        return [...m.values()].sort((x, y) => y.qty - x.qty || x.name.localeCompare(y.name, "ar"));
    }, [rows, stock, includeNotified]);
    const totalQty = list.reduce((s, x) => s + x.qty, 0);
    const printedAt = fmtTime(new Date().toISOString());

    const table = (forPrint: boolean) => (
        <table className={`w-full text-sm ${forPrint ? "border-collapse" : ""}`}>
            <thead>
                <tr className={forPrint ? "bg-gray-900 text-white" : "text-muted-foreground border-b border-border"}>
                    {["#", "القطعة", "رقم القطعة", "العدد المطلوب", "عدد الطلبات", "عاجل", "المتاح بالمخزن", "الناقص"].map(h => (
                        <th key={h} className={`p-2 ${h === "القطعة" ? "text-right" : "text-center"} font-bold ${forPrint ? "border border-gray-400" : ""}`}>{h}</th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {list.map((x, i) => {
                    const missing = x.inStock === null ? x.qty : Math.max(0, x.qty - x.inStock);
                    const cell = `p-2 text-center ${forPrint ? "border border-gray-400" : "border-b border-border/50"}`;
                    return (
                        <tr key={x.key}>
                            <td className={cell}>{i + 1}</td>
                            <td className={`${cell} text-right font-bold`}>{x.name}</td>
                            <td className={cell} dir="ltr">{x.number || "—"}</td>
                            <td className={`${cell} font-black`}>{fmtNum(x.qty)}</td>
                            <td className={cell}>{fmtNum(x.requests)}</td>
                            <td className={cell}>{x.urgent ? fmtNum(x.urgent) : "—"}</td>
                            <td className={cell}>{x.inStock === null ? "غير مرتبطة" : fmtNum(x.inStock)}</td>
                            <td className={`${cell} font-bold ${!forPrint && missing > 0 ? "text-rose-400" : ""}`}>{fmtNum(missing)}</td>
                        </tr>
                    );
                })}
            </tbody>
            <tfoot>
                <tr className="font-black">
                    <td className={`p-2 ${forPrint ? "border border-gray-400" : ""}`} colSpan={3}>المجموع ({fmtNum(list.length)} قطعة)</td>
                    <td className={`p-2 text-center ${forPrint ? "border border-gray-400" : ""}`}>{fmtNum(totalQty)}</td>
                    <td className={`p-2 text-center ${forPrint ? "border border-gray-400" : ""}`}>{fmtNum(list.reduce((s, x) => s + x.requests, 0))}</td>
                    <td className={forPrint ? "border border-gray-400" : ""} colSpan={3} />
                </tr>
            </tfoot>
        </table>
    );

    return (
        <>
            <Shell title="تقرير ملخص القطع المطلوبة" icon={<ClipboardList size={20} className="text-rose-500" />} onClose={onClose} wide>
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm text-muted-foreground">القطع اللي لسه ما وصلت، مجمّعة حسب القطعة — {fmtNum(list.length)} قطعة، {fmtNum(totalQty)} وحدة مطلوبة.</p>
                    <div className="flex items-center gap-3">
                        <label className="text-sm flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={includeNotified} onChange={e => setIncludeNotified(e.target.checked)} className="accent-rose-500 w-4 h-4" /> تشمل اللي وصلت</label>
                        <button onClick={() => { document.title = "ملخص_طلبات_قطع_الغيار"; window.print(); }} disabled={list.length === 0}
                            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-2 disabled:opacity-50"><Printer size={16} /> طباعة</button>
                    </div>
                </div>
                {list.length === 0 ? <p className="text-center text-muted-foreground py-8">لا توجد قطع مطلوبة.</p> : <div className="overflow-x-auto">{table(false)}</div>}
            </Shell>
            {/* Printed sheet */}
            <div className="hidden print:block fixed inset-0 bg-white text-black z-[99999] p-8" dir="rtl" style={{ fontFamily: "'IBM Plex Sans Arabic', sans-serif" }}>
                <div className="flex justify-between items-end border-b-2 border-red-700 pb-3 mb-5">
                    <div>
                        <h1 className="text-2xl font-black">هندسة السيارات</h1>
                        <p className="text-sm">ملخص طلبات قطع الغيار — {branchNames.join("، ")}</p>
                    </div>
                    <p className="text-sm">طُبع: {printedAt}</p>
                </div>
                {table(true)}
            </div>
        </>
    );
}
