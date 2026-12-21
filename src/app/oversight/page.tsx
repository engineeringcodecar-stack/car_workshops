"use client";

// الرقابة الإدارية: every delete, and the edits that matter for money, stock and accounts, with
// the account that did it. Written by database triggers only (20261131_audit_log.sql) and read
// through audit_log_list / audit_log_actors, which decide who sees what (Owner/Admin: all,
// branch manager: their branch) and blank purchase prices for those not allowed to see them.
import { useBranchFilter } from "@/lib/useBranchFilter";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { ShieldAlert, Trash2, Loader2, RefreshCw, ChevronDown, UserRound, Pencil, Percent, Ban, RotateCcw, LockOpen, EyeOff, Undo2, Plus, Activity, CalendarDays, SlidersHorizontal, Users, Building2, Clock, X } from "lucide-react";
import { StatTile } from "@/components/shared/StatTile";
import { setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";
import { InventoryOversight } from "./InventoryOversight";

type Entry = {
    id: number; at: string; actor_id: string | null; actor_name: string | null; actor_role: string | null;
    branch_id: string | null; branch_name: string | null; table_name: string; row_id: string | null;
    action: string; summary: string | null; changes: Record<string, unknown> | null; via: string | null;
};
type Actor = { actor_id: string | null; actor_name: string | null; actor_role: string | null; deletes: number; others: number; last_at: string };

const PAGE = 100;
const SYSTEM = "00000000-0000-0000-0000-000000000000"; // the system's own entries (no account)

const ACTIONS: Record<string, { label: string; cls: string }> = {
    delete: { label: "حذف", cls: "bg-rose-500/15 text-rose-400 border-rose-500/30" },
    cancel: { label: "إلغاء أمر", cls: "bg-rose-500/10 text-rose-300 border-rose-500/25" },
    discount: { label: "خصم", cls: "bg-amber-500/15 text-amber-400 border-amber-500/30" },
    zero_price: { label: "بيع بسعر صفر", cls: "bg-amber-500/15 text-amber-400 border-amber-500/30" },
    unclose: { label: "فتح فاتورة مغلقة", cls: "bg-amber-500/15 text-amber-400 border-amber-500/30" },
    exclude: { label: "استبعاد من الإغلاق", cls: "bg-amber-500/15 text-amber-400 border-amber-500/30" },
    reopen: { label: "إعادة فتح أمر", cls: "bg-sky-500/15 text-sky-400 border-sky-500/30" },
    restore: { label: "استرجاع أمر ملغى", cls: "bg-sky-500/15 text-sky-400 border-sky-500/30" },
    edit: { label: "تعديل", cls: "bg-violet-500/15 text-violet-400 border-violet-500/30" },
    create: { label: "إضافة", cls: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" },
};

// «النظام» is a change made straight in the database (no signed-in account), such as the merge of
// duplicate accounts done by the developer; every change made from the app carries its account's name.
const actorLabel = (name: string | null) => !name || name === "النظام" ? "تعديل مباشر بقاعدة البيانات (المطوّر)" : name;

const ACTION_ICONS: Record<string, React.ReactNode> = {
    delete: <Trash2 size={15} />, cancel: <Ban size={15} />, discount: <Percent size={15} />, unclose: <LockOpen size={15} />,
    exclude: <EyeOff size={15} />, reopen: <RotateCcw size={15} />, restore: <Undo2 size={15} />, edit: <Pencil size={15} />, create: <Plus size={15} />,
};

const TABLES: Record<string, string> = {
    inspection_reports: "أوامر العمل والفواتير", clients: "العملاء", vehicles: "المركبات", inventory: "المخزن",
    employees: "حسابات الموظفين", branches: "الفروع", contracts: "العقود", contract_payments: "دفعات العقود",
    hr_employees: "الموارد البشرية", hr_attendance: "الحضور", sales_plans: "خطة المبيعات", sales_plan_items: "بنود الخطة",
    employee_targets: "أهداف الموظفين", employee_tasks: "المهام", service_complaints: "الشكاوى",
    documents_archive: "المستندات", suggestion_lists: "قوائم الاقتراحات", parts_requests: "طلبات قطع الغيار",
};

const ROLES: Record<string, string> = {
    Owner: "المالك", Admin: "مدير النظام", BranchManager: "مدير فرع", Supervisor: "مشرف شفت", Receptionist: "استقبال", Technician: "فني",
};

const FIELDS: Record<string, string> = {
    total_price: "المجموع", discount: "الخصم", received: "الواصل", status: "الحالة", accounted: "الفاتورة مغلقة",
    auditExcluded: "مستبعدة من الإغلاق", quantity: "الكمية", purchase_price: "سعر الشراء", last_purchase_price: "آخر سعر شراء",
    sell_price: "سعر البيع", special_price: "السعر الخاص", price_wholesale: "سعر الجملة", price_unit1: "سعر التعبئة 1",
    price_unit2: "سعر التعبئة 2", price_unit3: "سعر التعبئة 3", name: "الاسم", phone: "الهاتف", username: "اسم المستخدم",
    role: "الدور", branch_id: "الفرع", allowed_pages: "التبويبات", amount: "المبلغ", paid_at: "تاريخ الدفع", is_active: "فعّال",
    target_amount: "هدف المبيعات", target_qty: "الهدف", permission_dashboard: "صلاحية الرئيسية",
    permission_reception: "صلاحية الاستقبال", permission_work_orders: "صلاحية ساحة الورشة", permission_customers: "صلاحية العملاء",
    permission_reports: "صلاحية التقارير", permission_employees: "صلاحية إدارة الموظفين", permission_inventory_prices: "صلاحية أسعار الشراء",
    report_number: "رقم الأمر", order_type: "النوع", created_at: "تاريخ الإنشاء", completed_at: "تاريخ الانتهاء", notes: "ملاحظات",
    item_code: "الكود", murabba_id: "كود المربع", category: "الصنف", title: "العنوان", label: "البند", make: "الشركة", model: "الموديل",
    plate_number: "رقم اللوحة", grandTotal: "مجموع الفاتورة", products: "المنتجات", max_discount_percent: "سقف الخصم %",
    full_name: "الاسم الكامل", job_title: "العنوان الوظيفي", employee_code: "رقم الموظف", hire_date: "تاريخ التعيين",
    wage_type: "نوع الأجر", wage_rate: "الأجر", required_monthly_hours: "الساعات الشهرية المطلوبة", employee_id: "الموظف",
    date: "اليوم", check_in: "الدخول", check_out: "الخروج", calculated_hours: "الساعات", attendance_status: "حالة الدوام",
    note: "ملاحظة", contract_id: "العقد", base_unit: "الوحدة الأساسية",
};
// Fields that only identify a record; not worth a line in the short preview.
const PREVIEW_SKIP = new Set(["employee_id", "contract_id", "id"]);
// Fields of a deleted record worth showing at a glance (the full record stays under «كل البيانات»).
const DELETED_SHOWN = ["report_number", "order_type", "status", "total_price", "created_at", "completed_at", "name", "phone", "username", "role",
    "make", "model", "plate_number", "item_code", "murabba_id", "category", "quantity", "sell_price", "purchase_price", "amount", "paid_at", "title", "label", "notes"];

const fmtTime = (iso: string) => new Date(iso).toLocaleString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", hour: "2-digit", minute: "2-digit" });
const baghdadDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
const dayStart = (day: string) => `${day}T00:00:00+03:00`;
const nextDay = (day: string) => { const d = new Date(`${day}T12:00:00+03:00`); d.setUTCDate(d.getUTCDate() + 1); return baghdadDay(d); };

/** «اليوم» / «أمس» / the weekday and date, for the day headers of the log. */
function dayLabel(day: string, today: string): string {
    if (day === today) return "اليوم";
    const y = new Date(`${today}T12:00:00+03:00`); y.setUTCDate(y.getUTCDate() - 1);
    if (day === baghdadDay(y)) return "أمس";
    return new Date(`${day}T12:00:00+03:00`).toLocaleDateString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" });
}

function FilterChip({ label, onClear }: { label: string; onClear: () => void }) {
    return <span className="inline-flex items-center gap-1 text-xs bg-rose-500/10 text-rose-300 border border-rose-500/25 rounded-full ps-2.5 pe-1 py-0.5">
        {label}
        <button onClick={onClear} aria-label={`إزالة ${label}`} className="p-0.5 rounded-full hover:bg-rose-500/20"><X size={12} /></button>
    </span>;
}

function show(v: unknown, field?: string): string {
    if (v === null || v === undefined || v === "") return "—";
    if (typeof v === "boolean") return v ? "نعم" : "لا";
    if (Array.isArray(v)) return v.join("، ") || "—";
    if (typeof v === "object") return JSON.stringify(v);
    const s = String(v);
    if (field === "role") return ROLES[s] || s;
    if (field === "order_type") return s === "sale" ? "بيع مباشر" : "صيانة";
    if (/_at$/.test(field || "") && !isNaN(Date.parse(s))) return fmtTime(s);
    if (/^-?\d+(\.\d+)?$/.test(s) && !/(phone|code|murabba|username|report_number)/.test(field || "")) return Number(s).toLocaleString("en-US");
    return s;
}

function Preview({ e, branches }: { e: Entry; branches: Record<string, string> }) {
    const c = e.changes || {};
    if (e.action === "delete") return null;
    const val = (k: string, v: unknown) => (k === "branch_id" && typeof v === "string" ? branches[v] || v : show(v, k));
    const keys = Object.keys(c).filter(k => !PREVIEW_SKIP.has(k));
    if (keys.length === 0) return null;
    return <span className="flex flex-wrap gap-1.5 mt-2">
        {keys.slice(0, 3).map(k => {
            const d = (c[k] || {}) as { old?: unknown; new?: unknown };
            return <span key={k} className="inline-flex items-center gap-1.5 max-w-full text-xs rounded-lg bg-muted/40 border border-border/60 px-2 py-1">
                <span className="text-muted-foreground shrink-0">{FIELDS[k] || k}</span>
                {e.action === "create"
                    ? <span className="font-bold truncate">{val(k, c[k])}</span>
                    : <><span className="line-through text-rose-300/80 truncate max-w-[8rem]">{val(k, d.old)}</span><span className="text-muted-foreground">←</span><span className="font-bold text-emerald-300 truncate max-w-[8rem]">{val(k, d.new)}</span></>}
            </span>;
        })}
        {keys.length > 3 && <span className="text-xs text-muted-foreground self-center">+{keys.length - 3}</span>}
    </span>;
}

function Details({ e, branches }: { e: Entry; branches: Record<string, string> }) {
    const c = e.changes || {};
    const fieldValue = (k: string, v: unknown) => (k === "branch_id" && typeof v === "string" ? branches[v] || v : show(v, k));
    if (e.action === "delete" || e.action === "create") {
        const keys = e.action === "create" ? Object.keys(c) : DELETED_SHOWN.filter(k => c[k] !== undefined && c[k] !== null && c[k] !== "");
        return <div className="space-y-2">
            {keys.length > 0 && <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
                {keys.map(k => <div key={k} className="flex gap-2"><span className="text-muted-foreground shrink-0">{FIELDS[k] || k}:</span><span className="font-bold break-all">{fieldValue(k, c[k])}</span></div>)}
            </div>}
            {e.action === "delete" && <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">كل البيانات المحذوفة</summary>
                <pre dir="ltr" className="mt-2 p-3 rounded-xl bg-muted/40 overflow-auto max-h-72 text-xs leading-relaxed">{JSON.stringify(c, null, 2)}</pre></details>}
        </div>;
    }
    return <table className="text-xs w-full"><tbody>
        {Object.entries(c).map(([k, v]) => {
            const d = (v || {}) as { old?: unknown; new?: unknown };
            return <tr key={k} className="border-t border-border/50 first:border-0">
                <td className="py-2 pe-4 text-muted-foreground whitespace-nowrap align-top">{FIELDS[k] || k}</td>
                <td className="py-2 pe-3 line-through text-rose-300/80 break-all align-top">{fieldValue(k, d.old)}</td>
                <td className="py-2 pe-3 text-muted-foreground align-top">←</td>
                <td className="py-2 font-bold text-emerald-300 break-all align-top">{fieldValue(k, d.new)}</td>
            </tr>;
        })}
    </tbody></table>;
}

export default function OversightPage() {
    const { employeeRole, allowedPages, loading: authLoading } = useAuth();
    const isAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const canView = isAdmin || employeeRole === "BranchManager" || (Array.isArray(allowedPages) && allowedPages.includes("oversight"));
    // Two sub-tabs for Owner/Admin: the log (default) and «رقابة المخزن» (?sub=inventory).
    const urlQ = useUrlQuery();
    const sub: "log" | "inventory" = isAdmin && urlQ.get("sub") === "inventory" ? "inventory" : "log";

    const today = baghdadDay();
    const [from, setFrom] = useState(() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 6); return baghdadDay(d); });
    const [to, setTo] = useState(today);
    const [actor, setActor] = useState("");
    const [action, setAction] = useState("");
    const [table, setTable] = useState("");
    const [branchPick, setBranch] = useBranchFilter(); // the sidebar's branch
    const branch = isAdmin ? branchPick : "";
    const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
    const [actors, setActors] = useState<Actor[]>([]);
    const [entries, setEntries] = useState<Entry[]>([]);
    const [more, setMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState("");
    const [open, setOpen] = useState<Record<number, boolean>>({});

    useEffect(() => {
        if (!isAdmin) return;
        supabase.from("branches").select("id, name").order("name").then(({ data }) => setBranches(data || []));
    }, [isAdmin]);
    const branchNames = useMemo(() => Object.fromEntries(branches.map(b => [b.id, b.name])), [branches]);

    const range = useMemo(() => ({ p_from: from ? dayStart(from) : null, p_to: to ? dayStart(nextDay(to)) : null }), [from, to]);
    const listArgs = useCallback((offset: number) => ({
        ...range,
        p_actor: actor || null, p_branch: branch || null, p_action: action || null, p_table: table || null,
        p_limit: PAGE, p_offset: offset,
    }), [range, actor, branch, action, table]);

    // What is on screen belongs to fetchedKey; while it differs from the filters, show the spinner.
    const [tick, setTick] = useState(0);
    const [fetchedKey, setFetchedKey] = useState("");
    const fetchKey = JSON.stringify([listArgs(0), tick]);
    const loading = fetchedKey !== fetchKey;

    useEffect(() => {
        if (!canView || sub === "inventory") return;
        let cancelled = false;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the audit functions are not in the generated types yet
        const rpc = (supabase as any).rpc.bind(supabase);
        Promise.all([
            rpc("audit_log_actors", { ...range, p_branch: branch || null }),
            rpc("audit_log_list", listArgs(0)),
        ]).then(([a, l]) => {
            if (cancelled) return;
            if (a.error || l.error) {
                const msg = (a.error || l.error).message || "";
                setError(/audit_log|function|schema cache/i.test(msg) ? "سجل الرقابة غير مفعّل بعد على قاعدة البيانات." : msg.includes("غير مصرح") ? "غير مصرح." : "تعذّر تحميل السجل.");
                setActors([]); setEntries([]); setMore(false);
            } else {
                const rows: Entry[] = l.data || [];
                setError(""); setActors(a.data || []); setEntries(rows); setMore(rows.length === PAGE);
            }
            setOpen({});
            setFetchedKey(fetchKey);
        });
        return () => { cancelled = true; };
    }, [canView, sub, fetchKey, range, branch, listArgs]);

    const loadMore = async () => {
        setLoadingMore(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
        const { data, error: err } = await (supabase as any).rpc("audit_log_list", listArgs(entries.length));
        if (!err) { const rows: Entry[] = data || []; setEntries(e => [...e, ...rows]); setMore(rows.length === PAGE); }
        setLoadingMore(false);
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin" /></div>;
    if (!canView) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl">غير مصرح.</div></div>;

    const totalDeletes = actors.reduce((s, a) => s + Number(a.deletes || 0), 0);
    const totalOthers = actors.reduce((s, a) => s + Number(a.others || 0), 0);
    const maxActivity = Math.max(1, ...actors.map(a => Number(a.deletes || 0) + Number(a.others || 0)));
    const quick = (days: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - (days - 1)); setFrom(baghdadDay(d)); setTo(today); };
    const quickActive = (days: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - (days - 1)); return from === baghdadDay(d) && to === today; };
    const activeFilters = [branch, action, table, actor].filter(Boolean).length;
    const clearFilters = () => { setBranch(""); setAction(""); setTable(""); setActor(""); };
    const actorName = (id: string) => { const a = actors.find(x => (x.actor_id || SYSTEM) === id); return a ? (actorLabel(a.actor_name)) : "حساب"; };

    // The log grouped by day (Baghdad time), newest first, as the server returns it.
    const groups: { day: string; items: Entry[] }[] = [];
    for (const e of entries) {
        const day = baghdadDay(new Date(e.at));
        const g = groups[groups.length - 1];
        if (g && g.day === day) g.items.push(e); else groups.push({ day, items: [e] });
    }

    const selectCls = "input-field w-full mt-1.5 text-sm";
    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-7xl mx-auto space-y-5">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-rose-500/25 to-rose-500/5 border border-rose-500/20 text-rose-400 flex items-center justify-center shrink-0"><ShieldAlert size={24} /></div>
                <div className="min-w-0">
                    <h1 className="text-2xl md:text-3xl font-bold font-display">الرقابة الإدارية</h1>
                    <p className="text-muted-foreground text-sm mt-1">كل حذف وتعديل على الفواتير والخصومات والمخزن والحسابات، مع الحساب اللي سواه. السجل يكتبه النظام وحده ولا أحد يقدر يعدّله أو يمسحه.</p>
                </div>
            </div>
            {sub === "log" && <button onClick={() => setTick(t => t + 1)} disabled={loading} className="px-4 py-2.5 rounded-xl bg-card border border-border flex items-center gap-2 text-sm hover:border-rose-500/40 transition-colors disabled:opacity-60">
                <RefreshCw size={15} className={loading ? "animate-spin" : ""} />تحديث
            </button>}
        </header>

        {isAdmin && <nav aria-label="أقسام الرقابة" className="flex items-center gap-1 overflow-x-auto -mx-1 px-1 [scrollbar-width:none]">
            {([["log", "سجل العمليات"], ["inventory", "رقابة المخزن"]] as const).map(([k, label]) =>
                <button key={k} type="button" aria-current={sub === k ? "page" : undefined}
                    onClick={() => setUrlQuery({ sub: k === "log" ? null : k }, { drop: ["view", "who", "days"] })}
                    className={`shrink-0 px-3.5 py-2 rounded-xl text-sm font-bold transition ${sub === k ? "bg-rose-600/10 text-rose-600 dark:text-rose-400 ring-1 ring-rose-500/40" : "text-muted-foreground hover:bg-muted"}`}>
                    {label}</button>)}
        </nav>}

        {sub === "inventory" ? <InventoryOversight branches={branches} branch={branch} setBranch={setBranch} /> : <>

        {/* Totals for the period */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
                { label: "كل العمليات", value: totalDeletes + totalOthers, icon: <Activity size={18} />, cls: "text-sky-400 bg-sky-500/10 border-sky-500/20" },
                { label: "عمليات الحذف", value: totalDeletes, icon: <Trash2 size={18} />, cls: "text-rose-400 bg-rose-500/10 border-rose-500/20" },
                { label: "تعديلات وإضافات", value: totalOthers, icon: <Pencil size={18} />, cls: "text-violet-400 bg-violet-500/10 border-violet-500/20" },
                { label: "حسابات نشطة", value: actors.length, icon: <Users size={18} />, cls: "text-emerald-400 bg-emerald-500/10 border-emerald-500/20" },
            ].map(s => (
                <StatTile key={s.label} icon={s.icon} tone={s.cls} title={s.label} value={loading && !error ? "—" : s.value.toLocaleString("en-US")} />
            ))}
        </section>

        {/* Filters */}
        <section className="glass-card rounded-2xl p-4 md:p-5 space-y-4">
            <div className="flex flex-wrap items-end gap-3">
                <div className="flex items-center gap-1 p-1 rounded-xl bg-muted/40 border border-border">
                    {([["اليوم", 1], ["7 أيام", 7], ["30 يوم", 30]] as const).map(([l, d]) => (
                        <button key={l} onClick={() => quick(d)} className={`px-3.5 py-2 rounded-lg text-sm font-bold transition-colors ${quickActive(d) ? "bg-rose-600 text-white shadow" : "text-muted-foreground hover:text-foreground"}`}>{l}</button>
                    ))}
                </div>
                <label className="text-xs text-muted-foreground flex-1 min-w-[9.5rem] max-w-[13rem]">من
                    <input type="date" className={selectCls} value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} /></label>
                <label className="text-xs text-muted-foreground flex-1 min-w-[9.5rem] max-w-[13rem]">إلى
                    <input type="date" className={selectCls} value={to} min={from || undefined} onChange={e => setTo(e.target.value)} /></label>
            </div>
            <div className={`grid grid-cols-2 ${isAdmin ? "lg:grid-cols-4" : "lg:grid-cols-3"} gap-3`}>
                {isAdmin && <label className="text-xs text-muted-foreground">الفرع
                    <select className={selectCls} value={branch} onChange={e => setBranch(e.target.value)}><option value="">كل الفروع</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
                <label className="text-xs text-muted-foreground">العملية
                    <select className={selectCls} value={action} onChange={e => setAction(e.target.value)}><option value="">كل العمليات</option>{Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
                <label className="text-xs text-muted-foreground">القسم
                    <select className={selectCls} value={table} onChange={e => setTable(e.target.value)}><option value="">كل الأقسام</option>{Object.entries(TABLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
                <label className="text-xs text-muted-foreground">الحساب
                    <select className={selectCls} value={actor} onChange={e => setActor(e.target.value)}><option value="">كل الحسابات</option>{actors.map(a => <option key={a.actor_id || SYSTEM} value={a.actor_id || SYSTEM}>{actorLabel(a.actor_name)}</option>)}</select></label>
            </div>
            {activeFilters > 0 && <div className="flex flex-wrap items-center gap-2 pt-1">
                <SlidersHorizontal size={14} className="text-muted-foreground" />
                {branch && <FilterChip label={branchNames[branch] || "فرع"} onClear={() => setBranch("")} />}
                {action && <FilterChip label={ACTIONS[action]?.label || action} onClear={() => setAction("")} />}
                {table && <FilterChip label={TABLES[table] || table} onClear={() => setTable("")} />}
                {actor && <FilterChip label={actorName(actor)} onClear={() => setActor("")} />}
                <button onClick={clearFilters} className="text-xs text-rose-400 hover:underline">مسح الفلاتر</button>
            </div>}
        </section>

        {error ? <div className="glass-card p-8 rounded-2xl text-center text-sm text-rose-300">{error}</div>
        : loading ? <div className="flex justify-center py-20"><Loader2 className="animate-spin text-muted-foreground" /></div>
        : <div className="grid lg:grid-cols-[19rem_1fr] gap-5 items-start">
            {/* Accounts */}
            <aside className="glass-card rounded-2xl overflow-hidden lg:sticky lg:top-6">
                <div className="px-4 py-3.5 border-b border-border flex items-center justify-between gap-2">
                    <h2 className="font-bold flex items-center gap-2"><Users size={16} className="text-muted-foreground" />الحسابات</h2>
                    <span className="text-xs text-muted-foreground">اضغط للفلترة</span>
                </div>
                {actors.length === 0 ? <div className="text-center text-sm text-muted-foreground py-10 px-4">ماكو أي حذف أو تعديل مسجّل بهالفترة.</div>
                : <ul className="p-2 space-y-1 max-h-[32rem] overflow-y-auto custom-scrollbar">{actors.map(a => {
                    const key = a.actor_id || SYSTEM, sel = actor === key;
                    const del = Number(a.deletes || 0), oth = Number(a.others || 0);
                    const name = actorLabel(a.actor_name);
                    return <li key={key}><button onClick={() => setActor(sel ? "" : key)}
                        className={`w-full text-right p-3 rounded-xl border transition-colors ${sel ? "border-rose-500/50 bg-rose-500/10" : "border-transparent hover:bg-muted/40"}`}>
                        <div className="flex items-center gap-3">
                            <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${a.actor_id ? "bg-muted text-foreground" : "bg-sky-500/15 text-sky-400"}`}>{a.actor_id ? name.trim().charAt(0) : <UserRound size={16} />}</div>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-sm truncate">{name}</span>
                                    {del > 0 && <span className="text-xs font-bold text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-md px-1.5 py-0.5 shrink-0 flex items-center gap-1"><Trash2 size={11} />{del}</span>}
                                </div>
                                <div className="text-xs text-muted-foreground mt-0.5 truncate">{a.actor_role ? `${ROLES[a.actor_role] || a.actor_role} • ` : ""}{oth} تعديل • آخر عملية {fmtClock(a.last_at)}</div>
                                <div className="h-1 rounded-full bg-muted/60 mt-2 overflow-hidden flex">
                                    <div className="h-full bg-rose-500/80" style={{ width: `${(del / maxActivity) * 100}%` }} />
                                    <div className="h-full bg-violet-500/60" style={{ width: `${(oth / maxActivity) * 100}%` }} />
                                </div>
                            </div>
                        </div>
                    </button></li>;
                })}</ul>}
            </aside>

            {/* Log */}
            <section className="glass-card rounded-2xl overflow-hidden min-w-0">
                <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-2">
                    <h2 className="font-bold">السجل</h2>
                    <span className="text-xs text-muted-foreground">{entries.length.toLocaleString("en-US")}{more ? "+" : ""} عملية</span>
                </div>
                {entries.length === 0 ? <div className="text-center text-sm text-muted-foreground py-14">لا توجد عمليات تطابق الفلتر.</div>
                : groups.map(g => <div key={g.day}>
                    <div className="px-5 py-2 bg-muted/30 border-b border-border text-xs font-bold text-muted-foreground flex items-center gap-2">
                        <CalendarDays size={13} />{dayLabel(g.day, today)}<span className="font-normal">• {g.items.length} عملية</span>
                    </div>
                    <ul className="divide-y divide-border/60">{g.items.map(e => {
                        const act = ACTIONS[e.action] || { label: e.action, cls: "bg-muted text-foreground border-border" };
                        const isOpen = !!open[e.id];
                        return <li key={e.id} className={isOpen ? "bg-muted/15" : ""}>
                            <button className="w-full text-right px-4 md:px-5 py-3.5 flex items-start gap-3 hover:bg-muted/20 transition-colors" aria-expanded={isOpen} onClick={() => setOpen(o => ({ ...o, [e.id]: !o[e.id] }))}>
                                <span className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${act.cls}`}>{ACTION_ICONS[e.action] || <Pencil size={15} />}</span>
                                <span className="flex-1 min-w-0">
                                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                        <span className={`px-2 py-0.5 rounded-md border text-xs font-bold ${act.cls}`}>{act.label}</span>
                                        <span className="text-xs text-muted-foreground bg-muted/40 rounded-md px-2 py-0.5">{TABLES[e.table_name] || e.table_name}</span>
                                    </span>
                                    <span className="block text-sm font-bold mt-1.5 break-words leading-relaxed">{e.summary || "—"}{e.via === "cascade" && <span className="font-normal text-xs text-muted-foreground"> (انحذف ويه حذف السجل الأصلي)</span>}</span>
                                    {!isOpen && <Preview e={e} branches={branchNames} />}
                                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-muted-foreground">
                                        <span className="flex items-center gap-1"><UserRound size={12} /><b className="text-foreground/90 font-bold">{actorLabel(e.actor_name)}</b>{e.actor_role ? ` · ${ROLES[e.actor_role] || e.actor_role}` : ""}</span>
                                        <span className="flex items-center gap-1"><Clock size={12} />{fmtClock(e.at)}</span>
                                        {e.branch_name && <span className="flex items-center gap-1"><Building2 size={12} />{e.branch_name}</span>}
                                    </span>
                                </span>
                                <ChevronDown size={16} className={`text-muted-foreground shrink-0 mt-2 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                            </button>
                            {isOpen && <div className="px-4 md:px-5 pb-4 md:pe-14 md:ps-[4.25rem]"><div className="p-3.5 rounded-xl bg-background/60 border border-border/70"><Details e={e} branches={branchNames} /></div></div>}
                        </li>;
                    })}</ul>
                </div>)}
                {more && <div className="p-4 border-t border-border flex justify-center">
                    <button onClick={loadMore} disabled={loadingMore} className="px-5 py-2 rounded-xl bg-card border border-border text-sm flex items-center gap-2 hover:border-rose-500/40 disabled:opacity-50">{loadingMore && <Loader2 size={14} className="animate-spin" />}عرض المزيد</button></div>}
            </section>
        </div>}
        </>}
    </div></main>;
}
