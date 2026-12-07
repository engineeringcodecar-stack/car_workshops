"use client";

// Stage buttons that need a choice before they move the order: «تسليم للمشرف» (pick the branch's
// supervisor) and «استلام وتجهيز المواد» (pick the technician and the bay). Both go through
// wo_transition, which checks the permission and the branch again.
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send, PackageCheck } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Modal } from "@/components/shared/Modal";
import { showError, showSuccess } from "@/lib/alerts";
import { transitionOrder } from "@/lib/workflow";
import { useAuth } from "@/lib/AuthProvider";
import MaterialsToPrepare, { prepList, prepIsEmpty } from "@/components/services/MaterialsToPrepare";

type Person = { id: string; name: string };

/** Active accounts of a branch with one of these roles, by name. */
function useBranchStaff(open: boolean, branchId: string | null | undefined, roles: string[]) {
    const [people, setPeople] = useState<Person[]>([]);
    const [loading, setLoading] = useState(false);
    const rolesKey = roles.join(",");
    useEffect(() => {
        if (!open) return;
        let alive = true;
        setLoading(true);
        let q = supabase.from("employees").select("id, name, role").is("archived_at", null).in("role", rolesKey.split(",") as any);
        if (branchId) q = q.eq("branch_id", branchId);
        q.then(({ data }) => {
            if (!alive) return;
            const rows = ((data || []) as { id: string; name: string | null }[])
                .filter(r => r.name?.trim())
                .map(r => ({ id: r.id, name: r.name!.trim() }))
                .sort((a, b) => a.name.localeCompare(b.name, "ar"));
            setPeople(rows);
            setLoading(false);
        });
        return () => { alive = false; };
    }, [open, branchId, rolesKey]);
    return { people, loading };
}

const selectCls = "w-full bg-card border border-border rounded-xl p-2.5 text-sm text-foreground focus:border-emerald-500 focus:outline-none";
const primaryCls = "w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition-colors flex items-center justify-center gap-2 disabled:opacity-50";

/**
 * «تسليم للمشرف» window: opened → awaiting_supervisor, with the supervisor who will receive it.
 * When the branch has no active supervisor account, it says so and offers «تسليم بدون مشرف»
 * (the database accepts that only while the branch has none).
 */
export function HandoverDialog({ open, reportId, branchId, onClose, onDone }: {
    open: boolean;
    reportId: string;
    branchId: string | null | undefined;
    onClose: () => void;
    onDone?: () => void;
}) {
    const [supervisorId, setSupervisorId] = useState("");
    const [note, setNote] = useState("");
    const [saving, setSaving] = useState(false);
    const { people, loading } = useBranchStaff(open, branchId, ["Supervisor"]);

    useEffect(() => { if (open) { setSupervisorId(""); setNote(""); } }, [open, reportId]);

    const submit = async (withoutSupervisor = false) => {
        if (!withoutSupervisor && !supervisorId) { showError("اختر المشرف", "اختر المشرف اللي يستلم الأمر."); return; }
        setSaving(true);
        const { error } = await transitionOrder(reportId, "awaiting_supervisor", withoutSupervisor ? {} : { supervisor_id: supervisorId }, note);
        setSaving(false);
        if (error) { showError("تعذّر التسليم", error); return; }
        onClose();
        showSuccess("تم التسليم", withoutSupervisor ? "الأمر صار بانتظار المشرف." : "الأمر وصل للمشرف وراحله إشعار.");
        onDone?.();
    };

    return (
        <Modal isOpen={open} onClose={() => !saving && onClose()} title="تسليم للمشرف" size="sm"
            footer={loading ? undefined : people.length === 0 ? (
                <button type="button" onClick={() => submit(true)} disabled={saving} className={primaryCls}>
                    {saving ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />} تسليم بدون مشرف
                </button>
            ) : (
                <button type="button" onClick={() => submit(false)} disabled={saving || !supervisorId} className={primaryCls}>
                    {saving ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />} تسليم
                </button>
            )}>
            <div className="space-y-4" dir="rtl">
                {loading ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={14} className="animate-spin" /> جاري التحميل…</div>
                ) : people.length === 0 ? (
                    <>
                        <p className="text-sm text-amber-400 font-bold">ماكو مشرف بهذا الفرع.</p>
                        <p className="text-xs text-muted-foreground">تكدر تسلّمه بدون مشرف، ويبقى «بانتظار المشرف» لحد ما أحد يستلمه.</p>
                    </>
                ) : (
                    <>
                        <label className="block text-sm font-bold text-muted-foreground">المشرف
                            <select value={supervisorId} onChange={e => setSupervisorId(e.target.value)} className={`${selectCls} mt-2`}>
                                <option value="">— اختر —</option>
                                {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </label>
                        <label className="block text-sm font-bold text-muted-foreground">ملاحظة (اختياري)
                            <input value={note} onChange={e => setNote(e.target.value)} className={`${selectCls} mt-2`} placeholder="مثلاً: الزبون مستعجل" />
                        </label>
                    </>
                )}
            </div>
        </Modal>
    );
}

/** A button that opens the «تسليم للمشرف» window. */
export function HandoverButton({ reportId, branchId, onDone, className, compact = false }: {
    reportId: string;
    branchId: string | null | undefined;
    onDone?: () => void;
    className?: string;
    compact?: boolean;
}) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                className={className ?? "px-5 py-2.5 rounded-xl bg-amber-600 text-white font-bold hover:bg-amber-500 transition-colors flex items-center gap-2"}
                title="تسليم الأمر لمشرف الفرع"
            >
                <Send size={compact ? 16 : 18} />{compact ? <span className="md:hidden">تسليم</span> : " تسليم للمشرف"}
            </button>
            <HandoverDialog open={open} reportId={reportId} branchId={branchId} onClose={() => setOpen(false)} onDone={onDone} />
        </>
    );
}

/** The names the admin keeps for a branch (suggestion_lists: technicianNames, bayNumbers). */
function useBranchLists(open: boolean, branchId: string | null | undefined) {
    const [lists, setLists] = useState<{ technicians: string[]; supervisors: string[]; bays: string[] }>({ technicians: [], supervisors: [], bays: [] });
    useEffect(() => {
        if (!open) return;
        let alive = true;
        let q = (supabase as any).from("suggestion_lists").select("key, items").in("key", ["technicianNames", "supervisorNames", "bayNumbers"]);
        if (branchId) q = q.eq("branch_id", branchId);
        q.then(({ data }: { data: { key: string; items: unknown }[] | null }) => {
            if (!alive) return;
            const name = (n: unknown) => String(typeof n === "object" && n !== null ? (n as any).name ?? "" : n ?? "").trim();
            const m: Record<string, string[]> = {};
            (data || []).forEach(r => { m[r.key] = (Array.isArray(r.items) ? r.items : []).map(name).filter(Boolean); });
            setLists({ technicians: m.technicianNames || [], supervisors: m.supervisorNames || [], bays: m.bayNumbers || [] });
        });
        return () => { alive = false; };
    }, [open, branchId]);
    return lists;
}

/** After «استلام»: the picked technician joins the order's technician list, and the supervisor picked in
 *  the window becomes its shift supervisor (empty when the branch has none). Never the signed-in
 *  account's name by default (selected_services[0], read fresh). */
async function recordReceiveCrew(reportId: string, technicianName: string | null, supervisorName: string) {
    const { data } = await supabase.from("inspection_reports").select("selected_services").eq("id", reportId).single();
    const arr = [...(((data as any)?.selected_services as any[]) || [])];
    const first = arr[0] || {};
    const current: { name: string; rating: string; notes: string }[] = Array.isArray(first.technicians) && first.technicians.length
        ? first.technicians.map((t: any) => ({ name: String(t?.name || "").trim(), rating: t?.rating || "", notes: t?.notes || "" }))
        : String(first.technicianName || "").split(/[+،,\n/]/).map(n => n.trim()).filter(Boolean).map(n => ({ name: n, rating: "", notes: "" }));
    const techs = current.filter(t => t.name);
    if (technicianName && !techs.some(t => t.name === technicianName)) techs.push({ name: technicianName, rating: "", notes: "" });
    const merged = { technicianName: techs.map(t => t.name).join(" + "), shiftSupervisor: supervisorName.trim(), technicians: techs };
    if (arr.length > 0) arr[0] = { ...arr[0], ...merged };
    else arr.push({ is_paper_v2_format: true, ...merged, services: {} });
    await supabase.from("inspection_reports").update({ selected_services: arr }).eq("id", reportId);
}

/** «استلام وتجهيز المواد»: awaiting_supervisor (or opened, for a supervisor) → preparing, with technician
 *  and bay. The technician list is the branch's technician accounts plus the names kept in the branch's
 *  suggestion list (many technicians have no account): an account also fills technician_id. The picked
 *  technician and the receiving supervisor are written onto the order. */
export function ReceiveButton({ reportId, branchId, initialBay, onDone, className, label = "استلام وتجهيز المواد", onAddService }: {
    reportId: string;
    branchId: string | null | undefined;
    initialBay?: string | null;
    onDone?: (picked: { technicianName: string | null; bay: string | null }) => void;
    className?: string;
    label?: string;
    /** On the order's own page: «تفاصيل الصيانة» closes this window and opens «إضافة خدمة» there.
     *  Elsewhere (the floor card) it goes to /work-orders/[id]. */
    onAddService?: () => void;
}) {
    const { employeeRole, employeeId, employeeName } = useAuth();
    const router = useRouter();
    const [open, setOpen] = useState(false);
    // The order as the database has it now (not the page's copy): its services and branch.
    const [order, setOrder] = useState<{ selected_services: unknown; branch_id: string | null; supervisor_id: string | null } | null>(null);
    // «المشرف»: "id:<uuid>" (an account; also saved as supervisor_id) or "name:<text>" (the admin's list).
    const [supervisor, setSupervisor] = useState("");
    // An account that is the default but not in the branch's Supervisor list (e.g. a branch manager the order was handed to).
    const [extraSupervisor, setExtraSupervisor] = useState<Person | null>(null);
    const [orderErr, setOrderErr] = useState("");
    useEffect(() => {
        if (!open) { setOrder(null); setOrderErr(""); setSupervisor(""); setExtraSupervisor(null); return; }
        let alive = true;
        supabase.from("inspection_reports").select("selected_services, branch_id, supervisor_id").eq("id", reportId).maybeSingle()
            .then(async ({ data, error, status }) => {
                if (!alive) return;
                if (error || !data) {
                    const why = error ? `${error.message}${error.code ? ` [${error.code}]` : ""} — HTTP ${status}` : `الأمر غير موجود أو مو ظاهر لحسابك (HTTP ${status})`;
                    console.error("ReceiveButton: reading the order failed", { reportId, status, error });
                    setOrderErr(why);
                    return;
                }
                setOrder(data as any);
                // Default supervisor: the one the order was handed to; else the receiving account if it is
                // a Supervisor; else none. Never an owner's, admin's or receptionist's name.
                const sid = (data as any).supervisor_id as string | null;
                if (sid) {
                    const { data: e } = await supabase.from("employees").select("id, name, role").eq("id", sid).maybeSingle();
                    if (!alive) return;
                    if (e && (e.role === "Supervisor" || e.role === "BranchManager") && e.name?.trim()) {
                        setExtraSupervisor({ id: e.id, name: e.name.trim() });
                        setSupervisor(`id:${e.id}`);
                        return;
                    }
                }
                if (employeeRole === "Supervisor" && employeeId) {
                    setExtraSupervisor({ id: employeeId, name: (employeeName || "").trim() || "أنا" });
                    setSupervisor(`id:${employeeId}`);
                }
            });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per opening
    }, [open, reportId]);
    const prep = useMemo(() => prepList(order?.selected_services), [order]);
    const nothingWritten = !!order && prepIsEmpty(prep);
    const goToDetails = () => {
        setOpen(false);
        if (onAddService) onAddService();
        else router.push(`/work-orders/${reportId}`);
    };
    const [technician, setTechnician] = useState("");   // "id:<uuid>" (account) or "name:<text>" (list)
    const [bay, setBay] = useState("");
    const [saving, setSaving] = useState(false);
    const { people, loading } = useBranchStaff(open, branchId, ["Technician"]);
    const { people: supervisors, loading: supLoading } = useBranchStaff(open, branchId, ["Supervisor"]);
    const lists = useBranchLists(open, branchId);
    const accountNames = new Set(people.map(p => p.name));
    const supervisorAccountNames = new Set(supervisors.map(p => p.name));
    // Technicians: Technician accounts and the admin's technician names, never a supervisor's account.
    const listOnly = Array.from(new Set(lists.technicians.filter(n => n && !accountNames.has(n) && !supervisorAccountNames.has(n))))
        .sort((a, b) => a.localeCompare(b, "ar"));
    const supAccounts = extraSupervisor && !supervisors.some(p => p.id === extraSupervisor.id) ? [...supervisors, extraSupervisor] : supervisors;
    const supListOnly = Array.from(new Set(lists.supervisors.map(n => String(n).trim()).filter(n => n && !supAccounts.some(p => p.name === n))))
        .sort((a, b) => a.localeCompare(b, "ar"));
    // Required, unless the branch has no supervisor at all (no account, no name in the list).
    const supervisorRequired = supAccounts.length > 0 || supListOnly.length > 0;
    const supervisorName = supervisor.startsWith("id:") ? (supAccounts.find(p => p.id === supervisor.slice(3))?.name ?? "")
        : supervisor.startsWith("name:") ? supervisor.slice(5) : "";
    const bayOptions = Array.from(new Set(lists.bays));

    const submit = async () => {
        if (supervisorRequired && !supervisor) { showError("اختر المشرف", "اختر مشرف الوجبة اللي يستلم السيارة."); return; }
        if (!technician) { showError("اختر الفني", "اختر الفني اللي يشتغل على السيارة."); return; }
        if (!bay.trim()) { showError("اختر الخانة", "اكتب أو اختر رقم الخانة."); return; }
        const isAccount = technician.startsWith("id:");
        const value = technician.slice(technician.indexOf(":") + 1);
        setSaving(true);
        const { error } = await transitionOrder(reportId, "preparing", {
            ...(isAccount ? { technician_id: value } : {}),
            // Read by wo_transition from 20261234_work_order_workflow_fix3 on; ignored before it.
            ...(supervisor.startsWith("id:") ? { supervisor_id: supervisor.slice(3) } : {}),
            bay_number: bay.trim(),
        });
        if (error) { setSaving(false); showError("تعذّر الاستلام", error); return; }
        const technicianName = isAccount ? (people.find(p => p.id === value)?.name ?? null) : value;
        await recordReceiveCrew(reportId, technicianName, supervisorName);
        setSaving(false);
        setOpen(false);
        showSuccess("تم الاستلام", "جهّز المواد، وبعدها اضغط «بدء العمل».");
        onDone?.({ technicianName, bay: bay.trim() });
    };

    return (
        <>
            <button
                type="button"
                onClick={() => { setTechnician(""); setBay(initialBay || ""); setOpen(true); }}
                className={className ?? "px-6 py-2.5 rounded-xl bg-cyan-600 text-white font-bold hover:bg-cyan-500 transition-colors flex items-center gap-2 shadow-lg shadow-cyan-500/20"}
            >
                <PackageCheck size={18} /> {label}
            </button>
            <Modal isOpen={open} onClose={() => !saving && setOpen(false)} title="استلام وتجهيز المواد" size="md"
                footer={
                    <button type="button" onClick={submit} disabled={saving || !order || nothingWritten || (supervisorRequired && !supervisor) || !technician || !bay.trim()} className={primaryCls}>
                        {saving ? <Loader2 size={18} className="animate-spin" /> : <PackageCheck size={18} />} استلام
                    </button>
                }>
                <div className="space-y-4" dir="rtl">
                    {orderErr ? (
                        <p className="text-sm font-bold text-rose-500">تعذّر قراءة الأمر: {orderErr}</p>
                    ) : !order ? (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={14} className="animate-spin" /> جاري تحميل المواد…</div>
                    ) : (
                        <MaterialsToPrepare prep={prep} branchId={order.branch_id ?? branchId} onDetails={goToDetails} />
                    )}
                    <div className="border-t border-border" />
                    <label className="block text-sm font-bold text-muted-foreground">المشرف
                        {supLoading ? (
                            <div className="mt-2 flex items-center gap-2 text-xs"><Loader2 size={14} className="animate-spin" /> جاري التحميل…</div>
                        ) : !supervisorRequired ? (
                            <p className="mt-2 text-xs text-amber-400">ماكو مشرف بهذا الفرع، فيبقى الحقل فارغ.</p>
                        ) : (
                            <select value={supervisor} onChange={e => setSupervisor(e.target.value)} className={`${selectCls} mt-2`}>
                                <option value="">— اختر —</option>
                                {supAccounts.map(p => <option key={p.id} value={`id:${p.id}`}>{p.name}</option>)}
                                {supListOnly.map(n => <option key={n} value={`name:${n}`}>{n}</option>)}
                            </select>
                        )}
                    </label>
                    <label className="block text-sm font-bold text-muted-foreground">الفني
                        {loading ? (
                            <div className="mt-2 flex items-center gap-2 text-xs"><Loader2 size={14} className="animate-spin" /> جاري التحميل…</div>
                        ) : people.length === 0 && listOnly.length === 0 ? (
                            <p className="mt-2 text-xs text-amber-400">ماكو فني بهذا الفرع. أضفه من الإعدادات أو من قوائم الموظفين.</p>
                        ) : (
                            <select value={technician} onChange={e => setTechnician(e.target.value)} className={`${selectCls} mt-2`}>
                                <option value="">— اختر —</option>
                                {people.map(p => <option key={p.id} value={`id:${p.id}`}>{p.name}</option>)}
                                {listOnly.map(n => <option key={n} value={`name:${n}`}>{n}</option>)}
                            </select>
                        )}
                    </label>
                    <label className="block text-sm font-bold text-muted-foreground">الخانة
                        <input value={bay} onChange={e => setBay(e.target.value)} list={`bays-${reportId}`} className={`${selectCls} mt-2`} placeholder="رقم الخانة" />
                        <datalist id={`bays-${reportId}`}>{bayOptions.map(b => <option key={b} value={b} />)}</datalist>
                    </label>
                </div>
            </Modal>
        </>
    );
}
