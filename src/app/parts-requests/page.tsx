"use client";

// طلبات قطع الغيار — the spare-parts branch's list of parts customers asked for that were not in
// stock: follow-up (supplier search, calling the customer back) and a summary per part.
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { showError, showSuccess } from "@/lib/alerts";
import PartsRequestModal from "@/components/PartsRequestModal";
import {
    availabilityOf, isOpenStatus, isPartsBranchName, partKey, PRIORITIES, requestCode, STATUSES,
    type Availability, type PartsRequest, type Priority, type RequestStatus,
} from "@/lib/partsRequests";
import {
    Search, Plus, Info, FileText, Zap, Boxes, BarChart3, Clock, Package, User, Phone, PhoneCall, Check,
    Layers, Loader2, X, Printer, ClipboardList, Archive, AlertCircle,
} from "lucide-react";

type Branch = { id: string; name: string };
type Filter = "all" | Priority | "available" | "closed";

const PRIORITY_BADGE: Record<Priority, { cls: string; icon: React.ReactNode }> = {
    "عاجل": { cls: "bg-rose-500/15 text-rose-400 border-rose-500/40", icon: <Zap size={14} /> },
    "متوسط": { cls: "bg-amber-500/15 text-amber-400 border-amber-500/40", icon: <BarChart3 size={14} /> },
    "مؤجل": { cls: "bg-zinc-500/15 text-zinc-300 border-zinc-500/40", icon: <Clock size={14} /> },
};

const fmtNum = (n: number) => Number(n || 0).toLocaleString("en-US");
const fmtTime = (iso: string) => new Date(iso).toLocaleString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Card header badge: the call when made, partial stock, else the priority. */
function headerBadge(r: PartsRequest, a: Availability) {
    if (r.status === "تم التواصل") return { cls: "bg-emerald-500/15 text-emerald-400 border-emerald-500/40", icon: <Check size={14} />, label: "تم التواصل" };
    if (r.status === "تم التسليم") return { cls: "bg-sky-500/15 text-sky-400 border-sky-500/40", icon: <Check size={14} />, label: "تم التسليم" };
    if (r.status === "ملغى") return { cls: "bg-zinc-500/15 text-zinc-400 border-zinc-500/40", icon: <X size={14} />, label: "ملغى" };
    if (a.kind === "partial") return { cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30", icon: <Layers size={14} />, label: "متوفر جزئياً" };
    return { ...PRIORITY_BADGE[r.priority], label: r.priority };
}

/** The centred status chip of a card. */
function statusChip(r: PartsRequest, a: Availability) {
    if (r.status === "تم التواصل") return { cls: "bg-emerald-500/10 text-emerald-400 border-emerald-500/40", icon: <Check size={16} />, label: "تم التواصل" };
    if (r.status === "تم التسليم" || r.status === "ملغى") return { cls: "bg-zinc-500/10 text-zinc-300 border-zinc-500/40", icon: <Check size={16} />, label: r.status };
    if (a.kind === "full") return { cls: "bg-emerald-500/10 text-emerald-400 border-emerald-500/40", icon: <Package size={16} />, label: "متوفرة بالمخزن" };
    if (a.kind === "partial") return { cls: "bg-amber-500/10 text-amber-400 border-amber-500/40", icon: <Package size={16} />, label: `متوفر جزئياً (${fmtNum(a.inStock)} من ${fmtNum(r.quantity)})` };
    if (r.priority === "مؤجل") return { cls: "bg-zinc-500/10 text-zinc-300 border-zinc-500/40", icon: <Clock size={16} />, label: "مؤجل" };
    if (r.status === "نبحث عن مورد") return { cls: "bg-amber-500/10 text-amber-400 border-amber-500/40", icon: <Search size={16} />, label: "نبحث عن مورد" };
    return { cls: "bg-amber-500/10 text-amber-400 border-amber-500/40", icon: <Clock size={16} />, label: "بانتظار التوفر" };
}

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
    const addBranch = scope[0] || "";

    const [rows, setRows] = useState<PartsRequest[]>([]);
    const [stock, setStock] = useState<Record<string, number>>({});
    const [tick, setTick] = useState(0);
    const [fetchedKey, setFetchedKey] = useState("");
    const fetchKey = `${scopeKey}|${tick}`;
    const loading = branches === null || (scope.length > 0 && fetchedKey !== fetchKey);
    const [loadError, setLoadError] = useState("");

    useEffect(() => {
        if (!scopeKey) return;
        let cancelled = false;
        (async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parts_requests is newer than the generated types
            const { data, error } = await (supabase as any).from("parts_requests").select("*")
                .in("branch_id", scopeKey.split(",")).is("deleted_at", null)
                .order("created_at", { ascending: false }).limit(1000);
            if (cancelled) return;
            if (error) { setLoadError(error.message); setFetchedKey(fetchKey); return; }
            const list = (data || []) as PartsRequest[];
            const ids = [...new Set(list.map(r => r.inventory_id).filter((x): x is string => !!x))];
            const map: Record<string, number> = {};
            if (ids.length) {
                const { data: inv } = await supabase.from("inventory").select("id, quantity").in("id", ids);
                (inv || []).forEach((i: { id: string; quantity: number | null }) => { map[i.id] = Number(i.quantity) || 0; });
            }
            if (cancelled) return;
            setLoadError(""); setRows(list); setStock(map); setFetchedKey(fetchKey);
        })();
        return () => { cancelled = true; };
    }, [scopeKey, fetchKey]);
    const reload = () => setTick(t => t + 1);

    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState<Filter>("all");
    const [adding, setAdding] = useState(false);
    const [contactFor, setContactFor] = useState<PartsRequest | null>(null);
    const [editing, setEditing] = useState<PartsRequest | null>(null);
    const [summaryOpen, setSummaryOpen] = useState(false);

    const avail = (r: PartsRequest) => availabilityOf(r, stock);
    const open = rows.filter(r => isOpenStatus(r.status));
    const stats = {
        open: open.length,
        urgent: open.filter(r => r.priority === "عاجل").length,
        available: open.filter(r => avail(r).kind === "full").length,
    };
    const q = search.trim().replace(/\s+/g, " ");
    const shown = rows.filter(r => {
        if (filter === "closed") { if (isOpenStatus(r.status)) return false; }
        else if (!isOpenStatus(r.status)) return false;
        if (filter === "available" && avail(r).kind !== "full") return false;
        if ((PRIORITIES as readonly string[]).includes(filter) && r.priority !== filter) return false;
        if (!q) return true;
        return [r.part_name, r.part_number, r.customer_name, r.customer_phone, r.car, requestCode(r.request_number)]
            .some(v => (v || "").toLowerCase().includes(q.toLowerCase()));
    });

    if (authLoading || branches === null) {
        return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-rose-500 w-10 h-10" /></div>;
    }
    if (scope.length === 0) {
        return (
            <div className="p-8 flex items-center justify-center min-h-[50vh] font-ibm" dir="rtl">
                <div className="glass-card p-8 rounded-2xl border border-border text-center max-w-md">
                    <AlertCircle className="mx-auto text-amber-500 mb-4" size={44} />
                    <h2 className="text-xl font-bold mb-2">هذه الشاشة لفرع قطع الغيار</h2>
                    <p className="text-muted-foreground text-sm">{partsBranches.length === 0 ? "لا يوجد فرع باسم «قطع الغيار» بعد. أضفه من الإعدادات ثم ارجع هنا." : "اختر فرع قطع الغيار من القائمة الجانبية لعرض طلباته."}</p>
                </div>
            </div>
        );
    }

    const FILTERS: { key: Filter; label: string; icon?: React.ReactNode }[] = [
        { key: "all", label: "الكل" },
        { key: "عاجل", label: "عاجل", icon: <Zap size={16} /> },
        { key: "متوسط", label: "متوسط", icon: <BarChart3 size={16} /> },
        { key: "مؤجل", label: "مؤجل", icon: <Clock size={16} /> },
        { key: "available", label: "متوفرة", icon: <Package size={16} className="text-emerald-400" /> },
        { key: "closed", label: "المنتهية", icon: <Archive size={16} /> },
    ];

    return (
        <>
        <div className="p-5 md:p-8 space-y-6 font-ibm animate-fade-in print:hidden" dir="rtl">
            {/* Header */}
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div>
                    <h1 className="text-3xl md:text-4xl font-display font-bold text-foreground">طلبات قطع الغيار</h1>
                    <p className="text-muted-foreground mt-1 text-lg">احتياجات الزبائن والمتابعة</p>
                    <p className="text-sm text-muted-foreground mt-3 flex items-center gap-1.5"><Info size={16} /> يتحدث التوفر تلقائياً للقطع المرتبطة بالمخزن.</p>
                </div>
                <div className="flex flex-col sm:flex-row gap-3 lg:w-[34rem]">
                    <div className="relative flex-1">
                        <Search size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ابحث عن قطعة أو زبون" className="input-field w-full h-12" style={{ paddingRight: "2.75rem" }} />
                    </div>
                    <button onClick={() => setAdding(true)} className="h-12 px-6 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-2 shadow-lg shadow-rose-600/20 shrink-0">
                        <Plus size={20} /> طلب جديد
                    </button>
                </div>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[
                    { label: "طلبات مفتوحة", value: stats.open, icon: <FileText size={24} />, tone: "bg-blue-500/15 text-blue-400" },
                    { label: "عاجلة", value: stats.urgent, icon: <Zap size={24} />, tone: "bg-rose-500/15 text-rose-500" },
                    { label: "متوفرة بالمخزن", value: stats.available, icon: <Boxes size={24} />, tone: "bg-emerald-500/15 text-emerald-400" },
                ].map(s => (
                    <div key={s.label} className="glass-card rounded-2xl border border-border p-5 flex items-center justify-between">
                        <div><p className="font-bold text-foreground">{s.label}</p><p className="text-3xl font-black mt-1">{fmtNum(s.value)}</p></div>
                        <div className={`w-14 h-14 rounded-xl flex items-center justify-center ${s.tone}`}>{s.icon}</div>
                    </div>
                ))}
            </div>

            {/* Filters + summary */}
            <div className="flex flex-wrap items-center gap-2.5">
                {FILTERS.map(f => (
                    <button key={f.key} onClick={() => setFilter(f.key)}
                        className={`px-5 py-2 rounded-xl border text-sm font-bold flex items-center gap-2 transition-colors ${filter === f.key ? "bg-rose-600 border-rose-600 text-white" : "bg-card border-border text-foreground hover:border-rose-500/40"}`}>
                        {f.icon}{f.label}
                    </button>
                ))}
                <button onClick={() => setSummaryOpen(true)} className="ms-auto px-5 py-2 rounded-xl border border-border bg-card text-sm font-bold flex items-center gap-2 hover:border-rose-500/40">
                    <ClipboardList size={16} className="text-rose-400" /> تقرير ملخص القطع
                </button>
            </div>

            {loadError && <p className="text-sm text-rose-400">تعذّر تحميل الطلبات: {loadError}</p>}

            {/* Cards */}
            {loading ? (
                <div className="flex justify-center py-16"><Loader2 className="animate-spin text-rose-500 w-8 h-8" /></div>
            ) : shown.length === 0 ? (
                <div className="glass-card rounded-2xl border border-border p-10 text-center text-muted-foreground">لا توجد طلبات تطابق الفلتر.</div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {shown.map(r => {
                        const a = avail(r);
                        const hb = headerBadge(r, a);
                        const chip = statusChip(r, a);
                        return (
                            <div key={r.id} className="glass-card rounded-2xl border border-border p-5 flex flex-col gap-3">
                                <div className="flex items-center justify-between gap-2">
                                    <button onClick={() => setEditing(r)} className="text-sm text-muted-foreground flex items-center gap-1.5 hover:text-foreground" title="تفاصيل الطلب">
                                        <FileText size={16} /> <span dir="ltr">{requestCode(r.request_number)}</span>
                                    </button>
                                    <span className={`px-2.5 py-1 rounded-lg border text-xs font-bold flex items-center gap-1 ${hb.cls}`}>{hb.icon}{hb.label}</span>
                                </div>
                                <button onClick={() => setEditing(r)} className="text-right text-lg font-bold text-foreground leading-snug hover:text-rose-300">
                                    {r.part_name}{r.car ? ` - ${r.car}` : ""}
                                </button>
                                <div className="space-y-1.5 text-sm">
                                    <p className="flex items-center gap-2"><Package size={16} className="text-muted-foreground" /><span className="text-muted-foreground">الكمية:</span><span className="font-bold">{fmtNum(r.quantity)}</span></p>
                                    <p className="flex items-center gap-2"><User size={16} className="text-muted-foreground" /><span className="text-muted-foreground">الزبون:</span><span className="font-bold">{r.customer_name || "—"}</span></p>
                                    <p className="flex items-center gap-2"><Phone size={16} className="text-muted-foreground" /><span className="text-muted-foreground">هاتف:</span>
                                        {r.customer_phone ? <a href={`tel:${r.customer_phone}`} dir="ltr" className="font-bold hover:text-rose-300">{r.customer_phone}</a> : <span>—</span>}</p>
                                </div>
                                <div className="flex justify-center pt-1">
                                    <span className={`px-4 py-1.5 rounded-xl border text-sm font-bold flex items-center gap-2 ${chip.cls}`}>{chip.icon}{chip.label}</span>
                                </div>
                                <div className="border-t border-border/70 pt-3 mt-auto">
                                    <button onClick={() => setContactFor(r)} disabled={!isOpenStatus(r.status)}
                                        className="w-full py-2.5 rounded-xl border-2 border-rose-600 text-rose-400 font-bold flex items-center justify-center gap-2 hover:bg-rose-600 hover:text-white transition-colors disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-rose-400">
                                        <PhoneCall size={18} /> تسجيل التواصل
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

        </div>
            {adding && addBranch && <PartsRequestModal branchId={addBranch} onClose={() => setAdding(false)} onSaved={reload} />}
            {contactFor && <ContactModal r={contactFor} onClose={() => setContactFor(null)} onSaved={reload} />}
            {editing && <EditModal r={editing} a={avail(editing)} canArchive={isManager} onClose={() => setEditing(null)} onSaved={reload} />}
            {summaryOpen && <SummaryModal rows={open} stock={stock} branchNames={(branches || []).filter(b => scope.includes(b.id)).map(b => b.name)} onClose={() => setSummaryOpen(false)} />}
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parts_requests is newer than the generated types
const requestsTable = () => (supabase as any).from("parts_requests");

function ContactModal({ r, onClose, onSaved }: { r: PartsRequest; onClose: () => void; onSaved: () => void }) {
    const [note, setNote] = useState("");
    const [outcome, setOutcome] = useState<RequestStatus>("تم التواصل");
    const [saving, setSaving] = useState(false);
    const save = async () => {
        setSaving(true);
        const { error } = await requestsTable().update({
            status: outcome,
            contact_note: [note.trim() || "تم الاتصال بالزبون", r.contact_note].filter(Boolean).join("\n").slice(0, 2000),
        }).eq("id", r.id);
        setSaving(false);
        if (error) { showError("تعذّر الحفظ", error.message); return; }
        showSuccess("تم تسجيل التواصل", `${requestCode(r.request_number)} — ${r.customer_name || r.part_name}`);
        onSaved(); onClose();
    };
    return (
        <Shell title={`تسجيل التواصل — ${requestCode(r.request_number)}`} icon={<PhoneCall size={20} className="text-rose-500" />} onClose={onClose}>
            <div className="rounded-2xl bg-muted/30 border border-border p-3 text-sm space-y-1">
                <p className="font-bold">{r.part_name}{r.car ? ` - ${r.car}` : ""} × {fmtNum(r.quantity)}</p>
                <p className="text-muted-foreground">{r.customer_name || "—"}{r.customer_phone ? <> • <a href={`tel:${r.customer_phone}`} dir="ltr" className="text-foreground font-bold">{r.customer_phone}</a></> : null}</p>
                {r.contacted_at && <p className="text-xs text-muted-foreground">آخر تواصل: {fmtTime(r.contacted_at)}</p>}
            </div>
            <div className="space-y-1.5">
                <label className="text-sm font-medium text-muted-foreground">ماذا تم؟</label>
                <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} placeholder="مثال: أبلغته بوصول القطعة، يجي باچر" className="input-field resize-none" />
            </div>
            <div className="space-y-1.5">
                <label className="text-sm font-medium text-muted-foreground">حالة الطلب بعد التواصل</label>
                <select value={outcome} onChange={e => setOutcome(e.target.value as RequestStatus)} className="input-field">
                    {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
            </div>
            <button onClick={save} disabled={saving} className="w-full py-3 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                {saving ? <Loader2 className="animate-spin" size={18} /> : <Check size={18} />} حفظ
            </button>
        </Shell>
    );
}

function EditModal({ r, a, canArchive, onClose, onSaved }: { r: PartsRequest; a: Availability; canArchive: boolean; onClose: () => void; onSaved: () => void }) {
    const [priority, setPriority] = useState<Priority>(r.priority);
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
    return (
        <Shell title={`${requestCode(r.request_number)} — ${r.part_name}`} icon={<FileText size={20} className="text-rose-500" />} onClose={onClose}>
            <div className="grid grid-cols-2 gap-2 text-sm">
                <p><span className="text-muted-foreground">الزبون: </span><b>{r.customer_name || "—"}</b></p>
                <p><span className="text-muted-foreground">هاتف: </span><b dir="ltr">{r.customer_phone || "—"}</b></p>
                <p><span className="text-muted-foreground">السيارة: </span><b>{r.car || "—"}</b></p>
                <p><span className="text-muted-foreground">رقم القطعة: </span><b dir="ltr">{r.part_number || "—"}</b></p>
                <p className="col-span-2"><span className="text-muted-foreground">المخزن: </span>
                    <b>{a.kind === "unlinked" ? "غير مرتبطة بمادة في المخزن" : `المتاح ${fmtNum(a.inStock)}`}</b></p>
                <p className="col-span-2 text-xs text-muted-foreground">سُجّل {fmtTime(r.created_at)}</p>
            </div>
            {r.contact_note && (
                <div className="rounded-2xl bg-muted/30 border border-border p-3 text-sm whitespace-pre-line">
                    <p className="text-xs text-muted-foreground mb-1">سجل التواصل{r.contacted_at ? ` — آخره ${fmtTime(r.contacted_at)}` : ""}</p>{r.contact_note}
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
            <div className="flex gap-2">
                <button onClick={save} disabled={saving} className="flex-1 py-3 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                    {saving ? <Loader2 className="animate-spin" size={18} /> : <Check size={18} />} حفظ
                </button>
                {canArchive && (
                    <button onClick={() => write({ deleted_at: new Date().toISOString() }, "تمت أرشفة الطلب")} disabled={saving}
                        className="px-4 rounded-2xl border border-border bg-muted text-muted-foreground hover:text-rose-400 font-bold flex items-center gap-2" title="يخفي الطلب من القائمة ويبقى في سجل الرقابة">
                        <Archive size={18} /> أرشفة
                    </button>
                )}
            </div>
        </Shell>
    );
}

type SummaryRow = { key: string; name: string; number: string; qty: number; requests: number; urgent: number; inStock: number | null };

function SummaryModal({ rows, stock, branchNames, onClose }: { rows: PartsRequest[]; stock: Record<string, number>; branchNames: string[]; onClose: () => void }) {
    const [includeContacted, setIncludeContacted] = useState(true);
    const list = useMemo(() => {
        const m = new Map<string, SummaryRow>();
        rows.filter(r => includeContacted || r.status !== "تم التواصل").forEach(r => {
            const k = partKey(r);
            const cur = m.get(k) || { key: k, name: r.part_name.trim(), number: r.part_number || "", qty: 0, requests: 0, urgent: 0, inStock: r.inventory_id && r.inventory_id in stock ? stock[r.inventory_id] : null };
            cur.qty += Number(r.quantity) || 0;
            cur.requests += 1;
            if (r.priority === "عاجل") cur.urgent += 1;
            if (!cur.number && r.part_number) cur.number = r.part_number;
            m.set(k, cur);
        });
        return [...m.values()].sort((x, y) => y.qty - x.qty || x.name.localeCompare(y.name, "ar"));
    }, [rows, stock, includeContacted]);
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
                    <p className="text-sm text-muted-foreground">الطلبات المفتوحة مجمّعة حسب القطعة — {fmtNum(list.length)} قطعة، {fmtNum(totalQty)} وحدة مطلوبة.</p>
                    <div className="flex items-center gap-3">
                        <label className="text-sm flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={includeContacted} onChange={e => setIncludeContacted(e.target.checked)} className="accent-rose-500 w-4 h-4" /> تشمل «تم التواصل»</label>
                        <button onClick={() => { document.title = "ملخص_طلبات_قطع_الغيار"; window.print(); }} disabled={list.length === 0}
                            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-2 disabled:opacity-50"><Printer size={16} /> طباعة</button>
                    </div>
                </div>
                {list.length === 0 ? <p className="text-center text-muted-foreground py-8">لا توجد طلبات مفتوحة.</p> : <div className="overflow-x-auto">{table(false)}</div>}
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
