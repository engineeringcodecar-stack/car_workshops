"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Award, ChevronLeft, CalendarRange, ClipboardList, History, Loader2, Lock, TrendingDown, TrendingUp, MessageSquareWarning, Pencil, RotateCcw, Target, ThumbsUp, Trash2, UserRound, Wrench } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { SERVICE_LABELS } from "@/app/technician-report/report";
import { SERVICE_LABEL } from "@/lib/serviceCatalog";
import { badgesOf, dutyOf, levelOf, pointsOf, rulesFor, type Badge, type LevelInput } from "@/lib/staffLevel";
import { StatTile } from "@/components/shared/StatTile";
import { setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";

type TargetRow = { id: string; metric_key: string; title: string; target_value: number; unit: string; period_start: string; period_end: string; inventory_id?: string | null; service_filter?: string | null };
type Task = { id: string; title: string; details: string | null; due_date: string | null; status: string; created_at: string; completed_at?: string | null; source?: string | null };
type Complaint = { id: string; report_id: string | null; client_id?: string | null; summary: string; details: string | null; status: string; received_at: string };
type Feedback = { id: string; report_id: string; report_number: number | null; kind: "praise" | "problem" | "price"; message: string | null; received_at: string; resolved_at: string | null };
type PointEvent = { at: string; pts: number; kind: string };
type StaffTable = "employee_targets" | "employee_tasks" | "service_complaints";
type Preset = "today" | "week" | "month" | "all" | "custom";

// Dates are compared as the browser's local calendar day (the workshops are all in Iraq).
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => dayOf(new Date());
const localDay = (iso?: string | null) => (iso ? dayOf(new Date(iso)) : "");
const errorText = (e: any) => String(e?.message || e || "حدث خطأ غير معروف");
const PRESETS: { key: Preset; label: string }[] = [
    { key: "today", label: "اليوم" }, { key: "week", label: "هذا الأسبوع" }, { key: "month", label: "هذا الشهر" }, { key: "all", label: "كل الفترات" }, { key: "custom", label: "فترة محددة" },
];
function presetRange(preset: Preset): { from: string; to: string } {
    const now = new Date();
    if (preset === "today") return { from: today(), to: today() };
    if (preset === "week") {
        // The working week in Iraq starts on Saturday.
        const start = new Date(now); start.setDate(now.getDate() - ((now.getDay() + 1) % 7));
        return { from: dayOf(start), to: today() };
    }
    if (preset === "month") return { from: dayOf(new Date(now.getFullYear(), now.getMonth(), 1)), to: today() };
    return { from: "", to: "" };
}
const inRange = (day: string, from: string, to: string) => !!day && (!from || day >= from) && (!to || day <= to);

// One order as employee_work_orders() returns it (prices and customer only when the viewer may see them).
type WorkRow = {
    id: string; report_number: number; status: string; order_type: string | null; branch_name: string | null;
    created_at: string; completed_at: string | null; as_receptionist: boolean; as_technician: boolean;
    as_supervisor?: boolean; is_delayed?: boolean;
    service_keys: string[] | null; custom_services: string[] | null; products: { inventory_id: string | null; qty: unknown }[] | null;
    rating: number | null; total_price: number | null; client_id: string | null; client_name: string | null;
    make: string | null; model: string | null; plate_number: string | null;
};
// Only what was actually done on the car: services marked «يحتاج تغيير», free services and custom lines.
const serviceNames = (row: WorkRow) => [...(row.service_keys || []).map(key => SERVICE_LABELS[key] || SERVICE_LABEL[key] || key), ...(row.custom_services || [])];
// Cancelled orders stay in the table (with their status) but never count in numbers or targets.
const isLive = (row: WorkRow) => !["ملغى", "ملغي", "cancelled"].includes(row.status);
const servicesOf = (row: WorkRow, names: Record<string, string> = {}) => row.order_type === "sale"
    ? (row.products || []).map(p => `${(p.inventory_id && names[p.inventory_id]) || "مادة"} × ${Number(p.qty || 0)}`).join("، ") || "—"
    : serviceNames(row).join("، ") || "—";
// A sales goal (service_count) as employee_goals_of returns it: «achieved» counts like «أهدافي».
type GoalCount = { id: string; scope: string | null; achieved: number };
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

// The page's parts, shown as cards; a card opens its part alone (?sec=).
type SecKey = "goals" | "tasks" | "feedback" | "complaints" | "work" | "monthly";
const SECTIONS: { key: SecKey; title: string; icon: typeof Target; tone: string }[] = [
    { key: "goals", title: "الأهداف والتقدم", icon: Target, tone: "bg-violet-500/15 text-violet-400" },
    { key: "tasks", title: "المهام", icon: ClipboardList, tone: "bg-cyan-500/15 text-cyan-400" },
    { key: "feedback", title: "آراء الزبائن", icon: ThumbsUp, tone: "bg-emerald-500/15 text-emerald-400" },
    { key: "complaints", title: "الشكاوى", icon: MessageSquareWarning, tone: "bg-rose-500/15 text-rose-400" },
    { key: "work", title: "السيارات والأعمال", icon: Wrench, tone: "bg-blue-500/15 text-blue-400" },
    { key: "monthly", title: "السجل الشهري", icon: CalendarRange, tone: "bg-amber-500/15 text-amber-400" },
];

const emptyTarget = () => ({ title: "", metric_key: "cars_received", target_value: "10", unit: "سيارة", period_start: today(), period_end: today(), inventory_id: "", service_filter: "" });
const emptyTask = () => ({ title: "", details: "", due_date: today() });
const emptyComplaint = () => ({ report_id: "", summary: "", details: "" });

/** An employee's page (/employees/[id]); also «بياناتي» in «حسابي الشخصي» (embedded: no page frame). */
export default function EmployeeProfileView({ id, embedded = false }: { id: string; embedded?: boolean }) {
    const { employeeId, employeeRole, employeeBranchId, permissionInventoryPrices, loading: authLoading } = useAuth();
    const urlQuery = useUrlQuery();
    const isAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const canSeePrices = isAdmin || !!permissionInventoryPrices;
    const [employee, setEmployee] = useState<any>(null);
    const [targets, setTargets] = useState<TargetRow[]>([]);
    const [tasks, setTasks] = useState<Task[]>([]);
    const [complaints, setComplaints] = useState<Complaint[]>([]);
    // staff_points (20261284): daily tasks, full days, monthly goals and customers' opinions, as dated points.
    const [pointEvents, setPointEvents] = useState<PointEvent[]>([]);
    const [feedback, setFeedback] = useState<Feedback[]>([]);
    const [goalCounts, setGoalCounts] = useState<Record<string, GoalCount>>({});
    const [itemNames, setItemNames] = useState<Record<string, string>>({});
    const [received, setReceived] = useState<WorkRow[]>([]);
    const [assigned, setAssigned] = useState<WorkRow[]>([]);
    const [supervised, setSupervised] = useState<WorkRow[]>([]);
    const [reports, setReports] = useState<any[]>([]);
    const [stockItems, setStockItems] = useState<{ id: string; name: string }[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);

    // Period filter for everything dated on the page.
    const [preset, setPreset] = useState<Preset>("month");
    const [range, setRange] = useState(() => presetRange("month"));
    const choosePreset = (p: Preset) => { setPreset(p); if (p !== "custom") setRange(presetRange(p)); };

    // Add/edit forms: editingId null = adding a new record.
    const [targetModal, setTargetModal] = useState<{ editingId: string | null } | null>(null);
    const [taskModal, setTaskModal] = useState<{ editingId: string | null } | null>(null);
    const [complaintModal, setComplaintModal] = useState<{ editingId: string | null } | null>(null);
    const [targetForm, setTargetForm] = useState(emptyTarget());
    const [taskForm, setTaskForm] = useState(emptyTask());
    const [complaintForm, setComplaintForm] = useState(emptyComplaint());
    const [saving, setSaving] = useState(false);
    type DeletedRow = { table: StaffTable; id: string; kind: string; name: string; deleted_at: string };
    const [deletedLog, setDeletedLog] = useState<DeletedRow[] | null>(null);

    const fetchProfile = useCallback(async (quiet = false) => {
        if (!id) return;
        if (quiet) setRefreshing(true); else setLoading(true);
        try {
            const emp = await (supabase as any).from("employees").select("id,name,role,phone,branch_id,created_at,permission_reception,allowed_pages,branches(name)").eq("id", id).maybeSingle();
            if (emp.error) throw emp.error;
            const targetRows = await (supabase as any).from("employee_targets").select("id,metric_key,title,target_value,unit,period_start,period_end,inventory_id,service_filter").eq("employee_id", id).is("deleted_at", null).order("period_start", { ascending: false });
            if (targetRows.error) throw targetRows.error;
            const allTargets = (targetRows.data || []) as TargetRow[];

            // The employee's whole history (since the system started) in one call: as receptionist, and
            // as technician by account or by the name on the work card in their branch.
            const empBranch = emp.data?.branch_id || null;
            const managesHere = isAdmin || employeeRole === "Supervisor" || employeeRole === "BranchManager";
            let reportPicker = supabase.from("inspection_reports").select("id,report_number,created_at,vehicle_id,vehicles(client_id,make,model,plate_number,clients(name))").order("created_at", { ascending: false }).limit(300);
            if (empBranch) reportPicker = reportPicker.eq("branch_id", empBranch);
            const [taskRows, complaintRows, workRowsRes, reportRows, stockRows, pointsRes] = await Promise.all([
                (supabase as any).from("employee_tasks").select("id,title,details,due_date,status,created_at,completed_at,source").eq("employee_id", id).is("deleted_at", null).order("created_at", { ascending: false }),
                (supabase as any).from("service_complaints").select("id,report_id,client_id,summary,details,status,received_at").eq("employee_id", id).is("deleted_at", null).order("received_at", { ascending: false }),
                (supabase as any).rpc("employee_work_orders", { p_employee: id }),
                managesHere ? reportPicker : Promise.resolve({ data: [] }),
                isAdmin || employeeRole === "BranchManager" ? supabase.from("inventory").select("id,name,branch_id").order("name").limit(1000) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
                // An older database without staff_points: the level counts the work alone.
                Promise.resolve((supabase as any).rpc("staff_points", { p_employee: id })).catch(() => ({ data: null })),
            ]);
            for (const r of [taskRows, complaintRows, workRowsRes]) if (r.error) throw r.error;
            const work = (workRowsRes.data || []) as WorkRow[];
            setEmployee(emp.data);
            setTargets(allTargets);
            setTasks((taskRows.data || []) as Task[]);
            setComplaints((complaintRows.data || []) as Complaint[]);
            const pts = (pointsRes as { data: { events?: PointEvent[]; feedback?: Feedback[] } | null }).data;
            setPointEvents(Array.isArray(pts?.events) ? pts!.events! : []);
            setFeedback(Array.isArray(pts?.feedback) ? pts!.feedback! : []);
            // Sales goals: the same counts as «أهدافي» (20261288), one call per month that has one.
            const goalMonths = [...new Set(allTargets.filter(t => t.metric_key === "service_count").map(t => t.period_start))];
            const goalLists = await Promise.all(goalMonths.map(m => Promise.resolve((supabase as any).rpc("employee_goals_of", { p_employee: id, p_month: m })).catch(() => ({ data: null }))));
            const counts: Record<string, GoalCount> = {};
            for (const r of goalLists) for (const g of (Array.isArray(r?.data) ? r.data : []) as GoalCount[]) counts[g.id] = { id: g.id, scope: g.scope, achieved: Number(g.achieved || 0) };
            setGoalCounts(counts);
            // Names of the items in direct sales, so a sale shows what was sold.
            const itemIds = [...new Set(work.filter(r => r.order_type === "sale").flatMap(r => (r.products || []).map(p => p?.inventory_id).filter(Boolean) as string[]))];
            if (itemIds.length) {
                const names: Record<string, string> = {};
                for (let i = 0; i < itemIds.length; i += 200) {
                    const { data } = await (supabase as any).from("inventory").select("id,name").in("id", itemIds.slice(i, i + 200));
                    for (const it of (data || []) as { id: string; name: string }[]) names[it.id] = it.name;
                }
                setItemNames(names);
            }
            setReceived(work.filter(r => r.as_receptionist));
            setAssigned(work.filter(r => r.as_technician));
            setSupervised(work.filter(r => r.as_supervisor));
            setReports(reportRows.data || []);
            setStockItems((stockRows.data || []) as { id: string; name: string }[]);
        } catch (e) { showError("تعذر تحميل ملف الموظف", errorText(e)); }
        finally { setLoading(false); setRefreshing(false); }
    }, [id, isAdmin, employeeRole]);

    useEffect(() => { if (!authLoading) fetchProfile(employee !== null); }, [authLoading, fetchProfile]); // eslint-disable-line react-hooks/exhaustive-deps

    const isOwn = !!employeeId && employeeId === id;
    const sameBranch = !employeeBranchId || !employee?.branch_id || employee.branch_id === employeeBranchId;
    const isBranchSupervisor = employeeRole === "Supervisor" && sameBranch;
    // A branch manager runs their own branch: targets, tasks and complaints of its staff (not their own).
    const isBranchManagerHere = employeeRole === "BranchManager" && !!employeeBranchId && employee?.branch_id === employeeBranchId;
    const canView = isAdmin || isOwn || isBranchSupervisor || isBranchManagerHere;
    const canManage = isAdmin || (isBranchManagerHere && !isOwn);
    // A Supervisor handles complaints of their branch, but not the ones filed against themselves.
    const canManageComplaints = isAdmin || ((isBranchSupervisor || isBranchManagerHere) && !isOwn);

    // ── Everything below follows the period filter ──
    const { from, to } = range;
    const workRows = useMemo(() => {
        const merged = new Map<string, WorkRow & { staffRole: string }>();
        for (const r of received) merged.set(r.id, { ...r, staffRole: "استقبال" });
        for (const r of assigned) merged.set(r.id, { ...r, staffRole: merged.has(r.id) ? "استقبال وفني" : "فني" });
        for (const r of supervised) merged.set(r.id, { ...r, staffRole: merged.has(r.id) ? `${merged.get(r.id)!.staffRole} ومشرف` : "مشرف شفت" });
        return [...merged.values()].filter(r => inRange(localDay(r.created_at), from, to)).sort((a, b) => b.created_at.localeCompare(a.created_at));
    }, [received, assigned, supervised, from, to]);
    const receivedInPeriod = received.filter(r => isLive(r) && r.order_type !== "sale" && inRange(localDay(r.created_at), from, to));
    const completedInPeriod = assigned.filter(r => r.status === "تم الانتهاء" && inRange(localDay(r.completed_at || r.created_at), from, to));
    const tasksInPeriod = tasks.filter(t => !from || !to || inRange(t.due_date || localDay(t.created_at), from, to) || (t.status !== "مكتملة" && (t.due_date || "") < from));
    const complaintsInPeriod = complaints.filter(c => inRange(localDay(c.received_at), from, to));
    const feedbackInPeriod = feedback.filter(f => inRange(localDay(f.received_at), from, to));
    const problemsInPeriod = feedbackInPeriod.filter(f => f.kind === "problem");
    const targetsInPeriod = targets.filter(t => !from || !to || (t.period_end >= from && t.period_start <= to));
    const ratingValues = assigned.filter(r => isLive(r) && inRange(localDay(r.created_at), from, to)).map(row => Number(row.rating || 0)).filter(value => value > 0);
    const averageRating = ratingValues.length ? (ratingValues.reduce((sum, value) => sum + value, 0) / ratingValues.length).toFixed(1) : "—";

    const activeReceived = received.filter(row => isLive(row) && row.order_type !== "sale");

    // ── Level («كأنك داخل لعبة»): points from all the employee's work since the start ──
    // Points follow the job: the receptionist sells, the technician works the orders, the shift
    // supervisor runs the floor (a supervisor/branch manager at the counter also sells).
    const duty = useMemo(() => {
        const pages = employee?.allowed_pages;
        const atReception = Array.isArray(pages) ? pages.includes("reception") : !!employee?.permission_reception;
        return dutyOf(employee?.role, atReception);
    }, [employee]);
    const levelInput = useMemo<LevelInput>(() => ({
        received: duty.sells ? received.filter(isLive).map(r => ({ created_at: r.created_at, order_type: r.order_type, services: r.order_type === "sale" ? 0 : serviceNames(r).length })) : [],
        completed: duty.works ? assigned.filter(r => isLive(r) && r.status === "تم الانتهاء").map(r => ({ at: r.completed_at || r.created_at, rating: r.rating == null ? null : Number(r.rating) })) : [],
        supervised: duty.supervises ? supervised.filter(r => isLive(r) && r.status === "تم الانتهاء").map(r => ({ at: r.completed_at || r.created_at, late: !!r.is_delayed })) : [],
        tasksDone: tasks.filter(t => t.status === "مكتملة").map(t => ({ at: t.completed_at || t.created_at })),
        complaints: complaints.map(c => ({ at: c.received_at, resolved: c.status === "تم الحل" })),
        extra: pointEvents,
        // Customers' problems from WhatsApp: their points are in `extra`; here only for «شهر بلا شكاوى».
        problems: feedback.filter(f => f.kind === "problem").map(f => ({ at: f.received_at })),
    }), [duty, received, assigned, supervised, tasks, complaints, pointEvents, feedback]);
    const levelView = useMemo(() => {
        const now = new Date();
        const monthStart = dayOf(new Date(now.getFullYear(), now.getMonth(), 1));
        const lastStart = dayOf(new Date(now.getFullYear(), now.getMonth() - 1, 1));
        const lastEnd = dayOf(new Date(now.getFullYear(), now.getMonth(), 0));
        return {
            level: levelOf(Math.max(0, pointsOf(levelInput, localDay))),
            thisMonth: pointsOf(levelInput, localDay, monthStart, today()),
            lastMonth: pointsOf(levelInput, localDay, lastStart, lastEnd),
            badges: badgesOf(levelInput, localDay, monthStart, duty),
            rules: rulesFor(duty),
        };
    }, [levelInput, duty]);
    const monthly = useMemo(() => {
        const months = new Map<string, { received: number; sales: number; completed: number; amount: number }>();
        const bucket = (iso?: string | null) => { const key = localDay(iso).slice(0, 7); if (!key) return null; if (!months.has(key)) months.set(key, { received: 0, sales: 0, completed: 0, amount: 0 }); return months.get(key)!; };
        for (const r of received) { if (!isLive(r)) continue; const m = bucket(r.created_at); if (!m) continue; if (r.order_type === "sale") m.sales++; else m.received++; m.amount += Number(r.total_price || 0); }
        for (const r of assigned) if (r.status === "تم الانتهاء") { const m = bucket(r.completed_at || r.created_at); if (m) m.completed++; }
        return [...months.entries()].sort((a, b) => b[0].localeCompare(a[0]));
    }, [received, assigned]);
    const progressOf = (target: TargetRow) => {
        const within = (iso?: string | null) => { const d = localDay(iso); return d >= target.period_start && d <= target.period_end; };
        const rows = activeReceived.filter(row => within(row.created_at));
        const goal = target.metric_key === "service_count" ? goalCounts[target.id] : undefined;
        const count = goal ? goal.achieved
            : target.metric_key === "service_count"
            ? rows.filter(row => (row.service_keys || []).includes(String(target.service_filter || ""))).length
            : target.metric_key === "completed_orders"
            ? assigned.filter(row => row.status === "تم الانتهاء" && within(row.completed_at)).length
            : target.metric_key === "product_units"
                ? received.filter(row => isLive(row) && row.order_type === "sale" && within(row.created_at)).reduce((sum, row) =>
                    sum + (row.products || []).reduce((n, p) => n + ((!target.inventory_id || p?.inventory_id === target.inventory_id) ? Number(p?.qty || 0) : 0), 0), 0)
                : target.metric_key === "service_cars"
                    ? rows.filter(row => {
                        const filter = String(target.service_filter || "").trim().toLocaleLowerCase();
                        const names = serviceNames(row);
                        return filter ? names.join(" ").toLocaleLowerCase().includes(filter) : names.length > 0;
                    }).length
                    : rows.length;
        return { count, percent: target.target_value ? Math.min(100, Math.round(count / Number(target.target_value) * 100)) : 0 };
    };

    // ── Add / edit ──
    const openTarget = (t?: TargetRow) => {
        setTargetForm(t ? { title: t.title, metric_key: t.metric_key, target_value: String(t.target_value), unit: t.unit, period_start: t.period_start, period_end: t.period_end, inventory_id: t.inventory_id || "", service_filter: t.service_filter || "" } : emptyTarget());
        setTargetModal({ editingId: t?.id || null });
    };
    const openTask = (t?: Task) => { setTaskForm(t ? { title: t.title, details: t.details || "", due_date: t.due_date || "" } : emptyTask()); setTaskModal({ editingId: t?.id || null }); };
    const openComplaint = (c?: Complaint) => { setComplaintForm(c ? { report_id: c.report_id || "", summary: c.summary, details: c.details || "" } : emptyComplaint()); setComplaintModal({ editingId: c?.id || null }); };

    const finish = async (ok: string, close: () => void) => { showSuccess("تم الحفظ", ok); close(); await fetchProfile(true); };
    const saveTarget = async (event: React.FormEvent) => {
        event.preventDefault();
        const targetValue = Number(targetForm.target_value);
        if (!targetForm.title.trim() || !targetValue || targetValue < 0 || targetForm.period_end < targetForm.period_start) return showError("تحقق من الهدف", "أدخل عنواناً وهدفاً صحيحاً وفترة سليمة.");
        const fields = { ...targetForm, title: targetForm.title.trim(), inventory_id: targetForm.inventory_id || null, service_filter: targetForm.service_filter.trim() || null, target_value: targetValue };
        setSaving(true);
        const editingId = targetModal?.editingId;
        const { error } = editingId
            ? await (supabase as any).from("employee_targets").update(fields).eq("id", editingId)
            : await (supabase as any).from("employee_targets").insert({ ...fields, employee_id: id, created_by: employeeId, branch_id: employee?.branch_id || employeeBranchId });
        setSaving(false);
        if (error) return showError("لم يتم حفظ الهدف", errorText(error));
        await finish(editingId ? "تم تعديل الهدف." : "تمت إضافة هدف الموظف.", () => setTargetModal(null));
    };
    const saveTask = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!taskForm.title.trim()) return showError("تحقق من المهمة", "اكتب عنوان المهمة.");
        const fields = { title: taskForm.title.trim(), details: taskForm.details.trim() || null, due_date: taskForm.due_date || null };
        setSaving(true);
        const editingId = taskModal?.editingId;
        const { error } = editingId
            ? await (supabase as any).from("employee_tasks").update(fields).eq("id", editingId)
            : await (supabase as any).from("employee_tasks").insert({ ...fields, employee_id: id, created_by: employeeId, branch_id: employee?.branch_id || employeeBranchId });
        setSaving(false);
        if (error) return showError("لم يتم حفظ المهمة", errorText(error));
        await finish(editingId ? "تم تعديل المهمة." : "تمت إضافة المهمة للموظف.", () => setTaskModal(null));
    };
    const saveComplaint = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!complaintForm.summary.trim()) return showError("تحقق من الشكوى", "اكتب ملخص الشكوى.");
        const report = reports.find(row => row.id === complaintForm.report_id);
        const fields = { report_id: report?.id || null, vehicle_id: report?.vehicle_id || null, client_id: one<any>(report?.vehicles)?.client_id || null, summary: complaintForm.summary.trim(), details: complaintForm.details.trim() || null };
        setSaving(true);
        const editingId = complaintModal?.editingId;
        const { error } = editingId
            ? await (supabase as any).from("service_complaints").update(fields).eq("id", editingId)
            : await (supabase as any).from("service_complaints").insert({ ...fields, employee_id: id, created_by: employeeId, branch_id: employee?.branch_id || employeeBranchId });
        setSaving(false);
        if (error) return showError("لم يتم حفظ الشكوى", errorText(error));
        await finish(editingId ? "تم تعديل الشكوى." : "تم ربط الشكوى بملف الموظف وأمر العمل.", () => setComplaintModal(null));
    };

    // ── Delete: kept in the table with deleted_at/deleted_by, hidden everywhere ──
    const softDelete = async (table: StaffTable, rowId: string, kind: string, name: string) => {
        const ok = await showConfirm(`حذف ${kind}`, `سيتم حذف ${kind} «${name}» من ملف ${employee?.name || "الموظف"}. يبقى محفوظاً في سجل الحذف ويمكن للإدارة استرجاعه.`, "حذف", true);
        if (!ok) return;
        const { error } = await (supabase as any).from(table).update({ deleted_at: new Date().toISOString(), deleted_by: employeeId }).eq("id", rowId);
        if (error) return showError("تعذر الحذف", errorText(error));
        showSuccess("تم الحذف", `تم حذف ${kind}.`);
        await fetchProfile(true);
    };

    const openDeletedLog = async () => {
        const pick = (table: StaffTable, kind: string, nameField: string) => (supabase as any).from(table).select(`id,${nameField},deleted_at`).eq("employee_id", id).not("deleted_at", "is", null).order("deleted_at", { ascending: false }).limit(100)
            .then(({ data }: { data: any[] | null }) => (data || []).map(r => ({ table, id: r.id, kind, name: r[nameField], deleted_at: r.deleted_at })));
        const lists = await Promise.all([pick("employee_targets", "هدف", "title"), pick("employee_tasks", "مهمة", "title"), pick("service_complaints", "شكوى", "summary")]);
        setDeletedLog(lists.flat().sort((a, b) => b.deleted_at.localeCompare(a.deleted_at)));
    };
    const restore = async (row: DeletedRow) => {
        const { error } = await (supabase as any).from(row.table).update({ deleted_at: null, deleted_by: null }).eq("id", row.id);
        if (error) return showError("تعذر الاسترجاع", errorText(error));
        showSuccess("تم الاسترجاع", `رجعت ${row.kind} «${row.name}» إلى الملف.`);
        setDeletedLog(log => (log || []).filter(r => r.id !== row.id));
        await fetchProfile(true);
    };

    const changeTaskStatus = async (task: Task, status: string) => {
        const { error } = await (supabase as any).from("employee_tasks").update({ status, completed_at: status === "مكتملة" ? new Date().toISOString() : null }).eq("id", task.id);
        if (!error) window.dispatchEvent(new Event("tasks-changed")); // the badge on «مهامي»
        if (error) return showError("تعذر تحديث المهمة", errorText(error));
        if (status === "مكتملة") showSuccess("أحسنت", "تم تسجيل إنجاز المهمة.");
        await fetchProfile(true);
    };
    const setFeedbackResolved = async (f: Feedback, resolved: boolean) => {
        const { error } = await (supabase as any).rpc("service_feedback_set_resolved", { p_id: f.id, p_resolved: resolved });
        if (error) return showError("ما انحفظ", errorText(error));
        setFeedback(prev => prev.map(x => x.id === f.id ? { ...x, resolved_at: resolved ? new Date().toISOString() : null } : x));
        setPointEvents([]); fetchProfile(true);
    };
    const changeComplaintStatus = async (complaint: Complaint, status: string) => {
        const { error } = await (supabase as any).from("service_complaints").update({ status, resolved_at: status === "تم الحل" ? new Date().toISOString() : null }).eq("id", complaint.id);
        if (error) return showError("تعذر تحديث الشكوى", errorText(error));
        await fetchProfile(true);
    };

    if (authLoading || loading) return <div className={`${embedded ? "py-16" : "min-h-screen"} flex items-center justify-center`} dir="rtl"><Loader2 className="animate-spin" /></div>;
    if (!canView || !employee) return <div className={`${embedded ? "py-16" : "min-h-screen"} flex items-center justify-center`} dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">غير مصرح أو أن الحساب غير موجود.</div></div>;

    const roleLabel = employee.role === "Receptionist" ? "موظف استقبال" : employee.role === "Technician" ? "فني" : employee.role === "Supervisor" ? "مشرف شفت" : employee.role === "BranchManager" ? "مدير فرع" : employee.role === "Admin" ? "مدير" : employee.role === "Owner" ? "المالك" : employee.role;
    const branchName = one<any>(employee.branches)?.name || "الفرع غير محدد";
    const periodLabel = preset === "all" ? "كل الفترات" : from && to ? (from === to ? from : `${from} إلى ${to}`) : "—";

    // The page's parts as cards (like «الملخص المخزني»): a card opens its part alone; ?sec= keeps it
    // in the address, so a reload or the back button returns to the same place.
    const secQ = urlQuery.get("sec");
    const sec: SecKey | null = secQ && SECTIONS.some(x => x.key === secQ) ? secQ as SecKey : null;
    const openSec = (k: SecKey | null) => { setUrlQuery({ sec: k }); setTimeout(() => document.getElementById("profile-sections")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0); };
    const openComplaints = complaintsInPeriod.filter(c => c.status !== "تم الحل").length + problemsInPeriod.filter(f => !f.resolved_at).length;
    const reachedTargets = targetsInPeriod.filter(t => progressOf(t).percent >= 100).length;
    const praiseN = feedbackInPeriod.filter(f => f.kind === "praise").length, priceN = feedbackInPeriod.filter(f => f.kind === "price").length;
    const salesN = workRows.filter(r => r.order_type === "sale").length;
    const secInfo: Record<SecKey, { value: number | string; sub: string; alert?: boolean }> = {
        goals: { value: targetsInPeriod.length, sub: targetsInPeriod.length ? `تحقق ${reachedTargets} منها` : "ماكو أهداف بالفترة" },
        tasks: { value: tasksInPeriod.filter(t => t.status !== "مكتملة").length, sub: `مفتوحة • المكتملة ${tasksInPeriod.filter(t => t.status === "مكتملة").length}` },
        feedback: { value: praiseN, sub: `إيجابي • مشاكل ${problemsInPeriod.length} • أسعار ${priceN}` },
        complaints: { value: complaintsInPeriod.length + problemsInPeriod.length, sub: openComplaints ? `${openComplaints} بعدها مفتوحة` : "كلها محلولة", alert: openComplaints > 0 },
        work: { value: workRows.length, sub: `سيارات ${workRows.length - salesN} • بيع مباشر ${salesN}` },
        monthly: { value: monthly.length, sub: "شهر من بداية النظام" },
    };
    const secTitle = (k: SecKey) => k === "tasks" && isOwn ? "مهامي" : SECTIONS.find(x => x.key === k)!.title;

    const Frame = embedded ? "div" : "main";
    return <Frame className={embedded ? "font-ibm" : "min-h-screen p-5 md:p-8 font-ibm"} dir="rtl"><div className={embedded ? "space-y-6" : "max-w-6xl mx-auto space-y-6"}>
        {(isAdmin || employeeRole === "Supervisor" || employeeRole === "BranchManager") && !isOwn && <Link href="/sales-reports" className="text-sm text-cyan-400 flex items-center gap-2"><ArrowRight size={16} />تقارير المبيعات والأداء</Link>}

        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-cyan-500/10 text-cyan-400 flex items-center justify-center"><UserRound size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">{isOwn ? "حسابي الشخصي" : employee.name}</h1><p className="text-muted-foreground">{isOwn && `${employee.name} • `}{roleLabel} • {branchName}</p></div>
            </div>
            {(canManage || canManageComplaints) && <div className="flex flex-wrap gap-2">
                {canManage && <button onClick={() => openTarget()} className="px-4 py-2 rounded-xl bg-card hover:bg-muted border border-border text-foreground font-bold">إضافة هدف</button>}
                {canManage && <button onClick={() => openTask()} className="px-4 py-2 rounded-xl bg-card hover:bg-muted border border-border text-foreground font-bold">إضافة مهمة</button>}
                {canManageComplaints && <button onClick={() => openComplaint()} className="px-4 py-2 rounded-xl bg-card hover:bg-muted border border-border text-foreground font-bold">تسجيل شكوى</button>}
                {canManage && <button onClick={openDeletedLog} className="px-4 py-2 rounded-xl border border-border text-muted-foreground hover:text-foreground font-bold flex items-center gap-2"><History size={16} />المحذوفات</button>}
            </div>}
        </header>

        <LevelCard view={levelView} own={isOwn} />

        {/* Period filter */}
        <section className="glass-card p-4 rounded-2xl flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-2 text-sm font-bold"><CalendarRange size={18} className="text-cyan-400" />الفترة</span>
            <div className="flex flex-wrap gap-1.5">{PRESETS.map(p => <button key={p.key} onClick={() => choosePreset(p.key)} className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${preset === p.key ? "bg-cyan-600 border-cyan-500 text-white" : "bg-card border-border text-muted-foreground hover:border-cyan-500/60"}`}>{p.label}</button>)}</div>
            {preset !== "all" && <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-1.5">من<input type="date" className="input-field py-1.5 text-xs" value={from} max={to || undefined} onChange={e => { setPreset("custom"); setRange(r => ({ ...r, from: e.target.value })); }} /></label>
                <label className="flex items-center gap-1.5">إلى<input type="date" className="input-field py-1.5 text-xs" value={to} min={from || undefined} onChange={e => { setPreset("custom"); setRange(r => ({ ...r, to: e.target.value })); }} /></label>
            </div>}
            {preset !== "all" && <button onClick={() => choosePreset("all")} className="text-xs text-muted-foreground hover:text-rose-400">مسح الفلتر</button>}
            {refreshing && <Loader2 size={16} className="animate-spin text-muted-foreground" />}
        </section>

        <section className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Stat title="سيارات استلمها" value={receivedInPeriod.length} />
            <Stat title="أوامر فنية مكتملة" value={completedInPeriod.length} />
            <Stat title="تقييم الفني" value={averageRating} />
            <Stat title="مهام مفتوحة" value={tasks.filter(t => t.status !== "مكتملة").length} />
            <Stat title="شكاوى الخدمة" value={complaintsInPeriod.length + problemsInPeriod.length} />
        </section>
        <p className="text-xs text-muted-foreground -mt-3">الأرقام للفترة: {periodLabel}</p>

        <div id="profile-sections" className="scroll-mt-24" />
        {!sec ? <section className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {SECTIONS.map(x => { const Icon = x.icon, info = secInfo[x.key]; return <button key={x.key} type="button" onClick={() => openSec(x.key)}
                className="group text-start glass-card rounded-2xl p-4 border border-border hover:border-rose-500/50 hover:shadow-md transition flex flex-col gap-3 min-h-[8.5rem] min-w-0">
                <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-bold text-sm min-w-0"><span className={`w-8 h-8 rounded-xl grid place-items-center shrink-0 ${x.tone}`}><Icon size={16} /></span><span className="truncate">{secTitle(x.key)}</span></span>
                    <ChevronLeft size={16} className="text-muted-foreground group-hover:text-rose-400 shrink-0" />
                </div>
                <div className={`text-2xl font-bold tabular-nums ${info.alert ? "text-rose-400" : "text-foreground"}`}>{info.value}</div>
                <div className={`text-xs ${info.alert ? "text-rose-300" : "text-muted-foreground"}`}>{info.sub}</div>
            </button>; })}
        </section>
        : <div className="glass-card rounded-2xl p-3 md:p-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => openSec(null)} className="px-3 py-1.5 rounded-lg border border-border text-sm font-bold flex items-center gap-1.5 hover:bg-muted"><ArrowRight size={15} />كل الأقسام</button>
            <div className="flex flex-wrap gap-1.5">{SECTIONS.map(x => <button key={x.key} type="button" onClick={() => openSec(x.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${sec === x.key ? "bg-rose-600 border-rose-500 text-white" : "bg-card border-border text-muted-foreground hover:border-rose-500/60"}`}>{secTitle(x.key)} <span className="tabular-nums opacity-80">{secInfo[x.key].value}</span></button>)}</div>
        </div>}

        {sec === "goals" && <section className="glass-card p-5 rounded-2xl">
                <h2 className="font-bold text-lg flex items-center gap-2 mb-4"><Target className="text-violet-400" />الأهداف والتقدم</h2>
                <div className="grid md:grid-cols-2 gap-x-3">
                {targetsInPeriod.map(target => { const progress = progressOf(target); return <div key={target.id} className="border border-border rounded-xl p-4 mb-3">
                    <div className="flex justify-between gap-3"><b>{target.title}{goalCounts[target.id]?.scope === "branch" && <span className="text-xs mr-2 px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300">هدف الفرع</span>}</b><span className="text-sm whitespace-nowrap">{progress.count} / {Number(target.target_value)} {target.unit}</span></div>
                    <div className="h-2 bg-muted rounded-full mt-3 overflow-hidden"><div className="h-full bg-violet-500" style={{ width: `${progress.percent}%` }} /></div>
                    <div className="flex justify-between items-center mt-2"><span className="text-xs text-muted-foreground">{target.period_start} إلى {target.period_end} • التقدم {progress.percent}%</span>
                        {canManage && target.metric_key !== "service_count" && <RowActions onEdit={() => openTarget(target)} onDelete={() => softDelete("employee_targets", target.id, "الهدف", target.title)} />}</div>
                </div>; })}
                </div>
                {targetsInPeriod.length === 0 && <Empty>لا توجد أهداف في هذه الفترة.</Empty>}
        </section>}

        {sec === "tasks" && <section id="tasks" className="glass-card p-5 rounded-2xl scroll-mt-24">
                <h2 className="font-bold text-lg flex items-center gap-2 mb-4"><ClipboardList className="text-cyan-400" />{isOwn ? "مهامي" : "المهام"}</h2>
                {tasksInPeriod.map(task => { const late = task.status !== "مكتملة" && !!task.due_date && task.due_date < today(); return <div key={task.id} className="border border-border rounded-xl p-4 mb-3">
                    <div className="flex justify-between gap-3"><b>{task.source === "auto" && <span className="text-xs ml-2 px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300">تلقائية</span>}{task.title}</b><span className={`text-xs whitespace-nowrap ${late ? "text-rose-400 font-bold" : "text-muted-foreground"}`}>{task.due_date ? `${late ? "متأخرة • " : ""}${task.due_date}` : "بدون موعد"}</span></div>
                    {task.details && <p className="text-sm text-muted-foreground mt-2">{task.details}</p>}
                    <div className="flex flex-wrap justify-between items-center gap-2 mt-3">
                        <span className={task.status === "مكتملة" ? "text-emerald-400 text-xs" : "text-amber-300 text-xs"}>{task.status}</span>
                        <div className="flex items-center gap-3">
                            {!canManage && isOwn && task.status !== "مكتملة" && <button onClick={() => changeTaskStatus(task, "مكتملة")} className="text-xs font-bold text-cyan-400">إنجاز المهمة</button>}
                            {canManage && <select value={task.status} onChange={e => changeTaskStatus(task, e.target.value)} className="bg-background border border-border rounded-lg p-1 text-xs"><option>معلقة</option><option>قيد التنفيذ</option><option>مكتملة</option></select>}
                            {canManage && (task.source === "auto" ? <button onClick={() => softDelete("employee_tasks", task.id, "المهمة", task.title)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-rose-400"><Trash2 size={13} />حذف</button> : <RowActions onEdit={() => openTask(task)} onDelete={() => softDelete("employee_tasks", task.id, "المهمة", task.title)} />)}
                        </div>
                    </div>
                </div>; })}
                {tasksInPeriod.length === 0 && <Empty>{tasks.length ? "لا توجد مهام في هذه الفترة." : "لا توجد مهام مسجلة."}</Empty>}
        </section>}

        {sec === "feedback" && <section className="glass-card rounded-2xl overflow-hidden">
            <div className="p-5 border-b border-border flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-lg flex items-center gap-2"><ThumbsUp className="text-emerald-400" />آراء الزبائن</h2>
                <span className="text-xs text-muted-foreground">من ردود الواتساب على السيارات اللي اشتغل عليها • إيجابي +15 • مشكلة −20 (−10 إذا انحلت) • الأسعار ما تنحسب</span>
            </div>
            <div className="divide-y divide-border">
                {feedbackInPeriod.map(f => <div key={f.id} className="p-4 flex flex-wrap justify-between gap-3">
                    <div className="min-w-0">
                        <span className={`text-xs rounded-full px-2.5 py-0.5 font-bold ${f.kind === "praise" ? "bg-emerald-500/10 text-emerald-400" : f.kind === "price" ? "bg-muted text-muted-foreground" : f.resolved_at ? "bg-amber-500/10 text-amber-400" : "bg-rose-500/10 text-rose-300"}`}>
                            {f.kind === "praise" ? "رأي إيجابي" : f.kind === "price" ? "ملاحظة على الأسعار • ما تنحسب" : f.resolved_at ? "مشكلة انحلت" : "مشكلة"}</span>
                        {f.message && <p className="text-sm mt-2 whitespace-pre-line">{f.message}</p>}
                        <p className="text-xs text-muted-foreground mt-2">{localDay(f.received_at)}
                            <Link href={`/work-orders/${f.report_id}`} className="text-cyan-400 mr-2">أمر العمل {f.report_number ? `#${f.report_number}` : ""}</Link></p>
                    </div>
                    {f.kind === "problem" && canManageComplaints && <button type="button" onClick={() => setFeedbackResolved(f, !f.resolved_at)}
                        className="h-fit px-3 py-1.5 rounded-lg border border-border text-xs font-bold hover:bg-muted">{f.resolved_at ? "رجّعها مفتوحة" : "انحلت"}</button>}
                </div>)}
                {feedbackInPeriod.length === 0 && <Empty>ماكو آراء زبائن بهالفترة.</Empty>}
            </div>
        </section>}

        {sec === "complaints" && <section className="glass-card rounded-2xl overflow-hidden">
            <div className="p-5 border-b border-border"><h2 className="font-bold text-lg flex items-center gap-2"><MessageSquareWarning className="text-rose-400" />شكاوى ما بعد الخدمة</h2>
                <p className="text-xs text-muted-foreground mt-1">الشكاوى المسجلة يدوياً، ومشاكل الزبائن من ردود الواتساب.</p></div>
            <div className="divide-y divide-border">
                {problemsInPeriod.map(f => <div key={f.id} className="p-4 flex flex-wrap justify-between gap-3">
                    <div className="min-w-0">
                        <span className="text-xs rounded-full px-2.5 py-0.5 font-bold bg-emerald-500/10 text-emerald-400 ml-2">من الواتساب</span>
                        <span className={`text-xs rounded-full px-2.5 py-0.5 font-bold ${f.resolved_at ? "bg-amber-500/10 text-amber-400" : "bg-rose-500/10 text-rose-300"}`}>{f.resolved_at ? "انحلت" : "مفتوحة"}</span>
                        {f.message && <p className="text-sm mt-2 whitespace-pre-line">{f.message}</p>}
                        <p className="text-xs text-muted-foreground mt-2">{localDay(f.received_at)}
                            <Link href={`/work-orders/${f.report_id}`} className="text-cyan-400 mr-2">أمر العمل {f.report_number ? `#${f.report_number}` : ""}</Link></p>
                    </div>
                    {canManageComplaints && <button type="button" onClick={() => setFeedbackResolved(f, !f.resolved_at)}
                        className="h-fit px-3 py-1.5 rounded-lg border border-border text-xs font-bold hover:bg-muted">{f.resolved_at ? "رجّعها مفتوحة" : "انحلت"}</button>}
                </div>)}
                {complaintsInPeriod.map(complaint => <div key={complaint.id} className="p-4 flex flex-wrap justify-between gap-3">
                    <div><b>{complaint.summary}</b>{complaint.details && <p className="text-sm text-muted-foreground mt-1">{complaint.details}</p>}
                        <p className="text-xs text-muted-foreground mt-2">{localDay(complaint.received_at)}
                            {complaint.client_id && <Link href={`/customers/${complaint.client_id}`} className="text-cyan-400 mr-2">ملف العميل في CRM</Link>}
                            {complaint.report_id && <Link href={`/work-orders/${complaint.report_id}`} className="text-cyan-400 mr-2">تفاصيل أمر العمل</Link>}</p></div>
                    <div className="flex items-center gap-3 h-fit">
                        {canManageComplaints ? <select value={complaint.status} onChange={e => changeComplaintStatus(complaint, e.target.value)} className="bg-background border border-border rounded-lg p-1.5 text-xs"><option>مفتوحة</option><option>قيد المتابعة</option><option>تم الحل</option></select>
                            : <span className={`text-xs rounded-full px-3 py-1 ${complaint.status === "تم الحل" ? "bg-emerald-500/10 text-emerald-400" : "bg-rose-500/10 text-rose-300"}`}>{complaint.status}</span>}
                        {canManageComplaints && <RowActions onEdit={() => openComplaint(complaint)} onDelete={() => softDelete("service_complaints", complaint.id, "الشكوى", complaint.summary)} />}
                    </div>
                </div>)}
                {complaintsInPeriod.length + problemsInPeriod.length === 0 && <Empty>لا توجد شكاوى في هذه الفترة.</Empty>}
            </div>
        </section>}

        {sec === "work" && <section className="glass-card rounded-2xl overflow-hidden">
            <div className="p-5 border-b border-border"><h2 className="font-bold text-lg flex items-center gap-2"><Wrench className="text-blue-400" />السيارات المستلمة والأعمال المنجزة</h2><p className="text-xs text-muted-foreground mt-1">يظهر الإسناد برقم الحساب أو باسم الفني المسجل في بطاقة العمل. اضغط رقم الأمر لفتحه أو اسم العميل لفتح ملفه.</p></div>
            <div className="overflow-auto"><table className="w-full min-w-[900px] text-sm text-right">
                <thead className="bg-muted/40"><tr><th className="p-3">رقم الأمر</th><th className="p-3">الدور</th><th className="p-3">العميل والسيارة</th><th className="p-3">الخدمات</th><th className="p-3">الفرع</th><th className="p-3">الحالة</th><th className="p-3">التاريخ</th>{canSeePrices && <th className="p-3">القيمة</th>}</tr></thead>
                <tbody>{workRows.map(row => <tr key={row.id} className="border-t border-border">
                    <td className="p-3">{isOwn && employeeRole === "Technician" ? <b>#{row.report_number}</b> : <Link href={`/work-orders/${row.id}`} className="text-cyan-400 font-bold">#{row.report_number}</Link>}</td>
                    <td className="p-3">{row.order_type === "sale" ? "بيع" : row.staffRole}</td>
                    <td className="p-3">{row.client_id ? <Link href={`/customers/${row.client_id}`} className="text-cyan-400">{row.client_name || "ملف العميل"}</Link> : (row.client_name || "—")}<div className="text-xs text-muted-foreground">{[row.make, row.model, row.plate_number].filter(Boolean).join(" • ")}</div></td>
                    <td className="p-3 max-w-72">{servicesOf(row, itemNames)}</td>
                    <td className="p-3">{row.branch_name || "—"}</td>
                    <td className="p-3">{row.status}</td>
                    <td className="p-3 whitespace-nowrap">{localDay(row.created_at)}</td>
                    {canSeePrices && <td className="p-3 whitespace-nowrap">{Number(row.total_price || 0).toLocaleString("en-US")} د.ع</td>}
                </tr>)}</tbody>
            </table>{workRows.length === 0 && <Empty>لا توجد أوامر عمل في هذه الفترة.</Empty>}</div>
        </section>}

        {sec === "monthly" && <section className="glass-card rounded-2xl overflow-hidden">
            <div className="p-5 border-b border-border"><h2 className="font-bold text-lg flex items-center gap-2"><CalendarRange className="text-violet-400" />السجل الشهري منذ بداية النظام</h2></div>
            <div className="overflow-auto"><table className="w-full min-w-[560px] text-sm text-right">
                <thead className="bg-muted/40"><tr><th className="p-3">الشهر</th><th className="p-3">سيارات استلمها</th><th className="p-3">مبيعات مباشرة</th><th className="p-3">أوامر فنية مكتملة</th>{canSeePrices && <th className="p-3">قيمة ما استلمه</th>}</tr></thead>
                <tbody>{monthly.map(([month, m]) => <tr key={month} className="border-t border-border">
                    <td className="p-3 font-bold whitespace-nowrap">{month}</td><td className="p-3">{m.received}</td><td className="p-3">{m.sales}</td><td className="p-3">{m.completed}</td>
                    {canSeePrices && <td className="p-3 whitespace-nowrap">{m.amount.toLocaleString("en-US")} د.ع</td>}
                </tr>)}</tbody>
            </table>{monthly.length === 0 && <Empty>لا يوجد عمل مسجل لهذا الموظف بعد.</Empty>}</div>
        </section>}
    </div>

    {targetModal && canManage && <Modal title={targetModal.editingId ? "تعديل الهدف" : "إضافة هدف"} close={() => setTargetModal(null)}><form onSubmit={saveTarget} className="space-y-3">
        <label className="block text-sm">عنوان الهدف<input className="input-field w-full mt-1" required value={targetForm.title} onChange={e => setTargetForm({ ...targetForm, title: e.target.value })} placeholder="مثال: استقبال سيارات تبديل الزيت" /></label>
        <label className="block text-sm">نوع المؤشر<select className="input-field w-full mt-1" value={targetForm.metric_key} onChange={e => setTargetForm({ ...targetForm, metric_key: e.target.value })}><option value="cars_received">سيارات مستلمة</option><option value="service_cars">سيارات لخدمة محددة</option><option value="completed_orders">أوامر مكتملة للفني</option><option value="product_units">وحدات مادة مباعة</option></select></label>
        {targetForm.metric_key === "service_cars" && <label className="block text-sm">اسم الخدمة أو جزء منه<input className="input-field w-full mt-1" value={targetForm.service_filter} onChange={e => setTargetForm({ ...targetForm, service_filter: e.target.value })} placeholder="تبديل زيت" /></label>}
        {targetForm.metric_key === "product_units" && <label className="block text-sm">المادة<select className="input-field w-full mt-1" value={targetForm.inventory_id} onChange={e => setTargetForm({ ...targetForm, inventory_id: e.target.value })}><option value="">كل المواد</option>{stockItems.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        <div className="grid grid-cols-2 gap-2"><label className="text-sm">العدد المستهدف<input type="number" min="1" className="input-field w-full mt-1" value={targetForm.target_value} onChange={e => setTargetForm({ ...targetForm, target_value: e.target.value })} /></label><label className="text-sm">الوحدة<input className="input-field w-full mt-1" value={targetForm.unit} onChange={e => setTargetForm({ ...targetForm, unit: e.target.value })} /></label></div>
        <div className="grid grid-cols-2 gap-2"><label className="text-sm">بداية الفترة<input type="date" className="input-field w-full mt-1" value={targetForm.period_start} onChange={e => setTargetForm({ ...targetForm, period_start: e.target.value })} /></label><label className="text-sm">نهاية الفترة<input type="date" className="input-field w-full mt-1" value={targetForm.period_end} onChange={e => setTargetForm({ ...targetForm, period_end: e.target.value })} /></label></div>
        <SaveButton saving={saving} className="bg-violet-600">{targetModal.editingId ? "حفظ التعديل" : "حفظ الهدف"}</SaveButton>
    </form></Modal>}
    {taskModal && canManage && <Modal title={taskModal.editingId ? "تعديل المهمة" : "إضافة مهمة"} close={() => setTaskModal(null)}><form onSubmit={saveTask} className="space-y-3">
        <label className="block text-sm">المهمة<input required className="input-field w-full mt-1" value={taskForm.title} onChange={e => setTaskForm({ ...taskForm, title: e.target.value })} /></label>
        <label className="block text-sm">التفاصيل<textarea className="input-field w-full mt-1" value={taskForm.details} onChange={e => setTaskForm({ ...taskForm, details: e.target.value })} /></label>
        <label className="block text-sm">موعد الإنجاز<input type="date" className="input-field w-full mt-1" value={taskForm.due_date} onChange={e => setTaskForm({ ...taskForm, due_date: e.target.value })} /></label>
        <SaveButton saving={saving} className="bg-cyan-600">{taskModal.editingId ? "حفظ التعديل" : "إضافة المهمة"}</SaveButton>
    </form></Modal>}
    {complaintModal && canManageComplaints && <Modal title={complaintModal.editingId ? "تعديل الشكوى" : "تسجيل شكوى خدمة"} close={() => setComplaintModal(null)}><form onSubmit={saveComplaint} className="space-y-3">
        <label className="block text-sm">أمر العمل / العميل<select className="input-field w-full mt-1" value={complaintForm.report_id} onChange={e => setComplaintForm({ ...complaintForm, report_id: e.target.value })}><option value="">شكوى عامة على الموظف</option>{reports.map(report => { const v = one<any>(report.vehicles); return <option key={report.id} value={report.id}>#{report.report_number} — {one<any>(v?.clients)?.name || v?.plate_number || "أمر عمل"}</option>; })}</select></label>
        <label className="block text-sm">ملخص الشكوى<input required className="input-field w-full mt-1" value={complaintForm.summary} onChange={e => setComplaintForm({ ...complaintForm, summary: e.target.value })} /></label>
        <label className="block text-sm">التفاصيل<textarea className="input-field w-full mt-1" value={complaintForm.details} onChange={e => setComplaintForm({ ...complaintForm, details: e.target.value })} /></label>
        <SaveButton saving={saving} className="bg-rose-600">{complaintModal.editingId ? "حفظ التعديل" : "حفظ وربط الشكوى"}</SaveButton>
    </form></Modal>}
    {deletedLog && canManage && <Modal title="المحذوفات من الملف" close={() => setDeletedLog(null)}>
        <div className="max-h-[60vh] overflow-auto divide-y divide-border">
            {deletedLog.map(row => <div key={row.id} className="py-3 flex items-center justify-between gap-3">
                <div><div className="text-xs text-muted-foreground">{row.kind} • حُذف {localDay(row.deleted_at)}</div><b className="text-sm">{row.name}</b></div>
                <button onClick={() => restore(row)} className="flex items-center gap-1 text-xs font-bold text-cyan-400 whitespace-nowrap"><RotateCcw size={13} />استرجاع</button>
            </div>)}
            {deletedLog.length === 0 && <Empty>لا يوجد شيء محذوف.</Empty>}
        </div>
    </Modal>}
    </Frame>;
}

function Stat({ title, value }: { title: string; value: number | string }) { return <StatTile title={title} value={typeof value === "number" ? value.toLocaleString("en-US") : value} />; }
function Empty({ children }: { children: React.ReactNode }) { return <div className="text-sm text-muted-foreground text-center py-6">{children}</div>; }
function RowActions({ onEdit, onDelete }: { onEdit: () => void; onDelete: () => void }) {
    return <span className="flex items-center gap-2">
        <button onClick={onEdit} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-cyan-400"><Pencil size={13} />تعديل</button>
        <button onClick={onDelete} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-rose-400"><Trash2 size={13} />حذف</button>
    </span>;
}
function SaveButton({ saving, className, children }: { saving: boolean; className: string; children: React.ReactNode }) {
    return <button disabled={saving} className={`w-full ${className} text-white rounded-xl py-2 font-bold flex items-center justify-center gap-2 disabled:opacity-60`}>{saving && <Loader2 size={16} className="animate-spin" />}{children}</button>;
}
function Modal({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) { return <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" dir="rtl"><div className="glass-card w-full max-w-md rounded-2xl p-5"><div className="flex justify-between items-center mb-5"><h3 className="font-bold text-lg">{title}</h3><button onClick={close} className="text-muted-foreground">إغلاق</button></div>{children}</div></div>; }

function LevelCard({ view, own }: { view: { level: ReturnType<typeof levelOf>; thisMonth: number; lastMonth: number; badges: Badge[]; rules: [string, number][] }; own: boolean }) {
    const { level, thisMonth, lastMonth, badges, rules } = view;
    const pct = Math.round(level.into / level.span * 100);
    const up = thisMonth >= lastMonth;
    return <section className="glass-card rounded-2xl p-5 md:p-6 border border-violet-500/20 bg-gradient-to-l from-violet-500/10 via-transparent to-transparent">
        <div className="flex flex-wrap items-center gap-5">
            <div className="relative w-24 h-24 shrink-0 rounded-full flex items-center justify-center" style={{ background: `conic-gradient(rgb(139 92 246) ${pct * 3.6}deg, rgb(139 92 246 / 0.15) 0deg)` }}>
                <div className="w-[84px] h-[84px] rounded-full bg-card flex flex-col items-center justify-center">
                    <span className="text-xs text-muted-foreground">المستوى</span>
                    <span className="text-3xl font-black text-violet-300 leading-none">{level.level}</span>
                </div>
            </div>
            <div className="flex-1 min-w-[200px]">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><h2 className="text-xl font-black">{level.title}</h2><span className="text-sm text-muted-foreground">{level.xp.toLocaleString("en-US")} نقطة</span></div>
                <div className="h-3 bg-muted rounded-full mt-3 overflow-hidden"><div className="h-full bg-gradient-to-l from-violet-400 to-fuchsia-500 rounded-full transition-all" style={{ width: `${pct}%` }} /></div>
                <p className="text-sm mt-2"><b className="text-violet-300">باقي {level.toNext.toLocaleString("en-US")} نقطة</b> للمستوى {level.level + 1}{own ? " — يلا صعّد مستواك!" : ""}</p>
            </div>
            <div className="flex gap-3">
                <div className="rounded-xl border border-border px-4 py-2 text-center"><div className="text-xs text-muted-foreground">نقاط هذا الشهر</div><div className={`text-xl font-bold flex items-center justify-center gap-1 ${up ? "text-emerald-400" : "text-rose-400"}`}>{up ? <TrendingUp size={16} /> : <TrendingDown size={16} />}{thisMonth.toLocaleString("en-US")}</div></div>
                <div className="rounded-xl border border-border px-4 py-2 text-center"><div className="text-xs text-muted-foreground">الشهر الماضي</div><div className="text-xl font-bold">{lastMonth.toLocaleString("en-US")}</div></div>
            </div>
        </div>
        <div className="flex flex-wrap gap-2 mt-5">{badges.map(b => <span key={b.key} title={b.hint} className={`flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-full border ${b.earned ? "border-amber-400/40 bg-amber-400/10 text-amber-300" : "border-border text-muted-foreground/60"}`}>{b.earned ? <Award size={14} /> : <Lock size={12} />}{b.label}</span>)}</div>
        <details className="mt-4 text-xs text-muted-foreground"><summary className="cursor-pointer select-none">شلون تجمع النقاط؟</summary>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mt-3">{rules.map(([label, pts]) => <div key={label} className="rounded-lg border border-border px-3 py-2 flex justify-between gap-2"><span>{label}</span><b className={pts < 0 ? "text-rose-400" : "text-emerald-400"}>{pts > 0 ? `+${pts}` : pts}</b></div>)}</div>
        </details>
    </section>;
}
