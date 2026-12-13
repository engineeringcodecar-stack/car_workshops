"use client";

// «الدوام» (Owner and Admin): who is in now, and every shift with edit / add / void.
// Every change goes through shift_admin_* (reason required; the database refuses an end before the
// start and overlapping shifts, and logs each change in attendance_edits). Times are Baghdad time.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Ban, Clock, Loader2, Pencil, Plus, RefreshCw, Users } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { Modal } from "@/components/shared/Modal";
import { showError, showSuccess } from "@/lib/alerts";
import {
    END_REASON, isAutoEnd, addDays, arHours, arNum, attendanceMissing, baghdadDay, dayStartIso, dbMessage, durationHours,
    fmtBaghdad, fromInput, monthStart, rpc, toInput, type Session, type SessionEdit,
} from "@/lib/attendance";

type Emp = { id: string; name: string; role: string | null; branch_id: string | null };
type Branch = { id: string; name: string };
type Row = Session & { employee?: { name: string | null } | null; branch?: { name: string | null } | null };
type Totals = { employee_id: string; hours: number; amount: number; days: number };
type Dialog = { kind: "edit"; row: Row } | { kind: "add" } | { kind: "void"; row: Row } | null;

const ago = (iso: string | null) => {
    if (!iso) return "ماكو نشاط بعد";
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    return mins < 1 ? "هسه" : mins < 60 ? `قبل ${arNum(mins)} د` : `قبل ${arHours(mins / 60)}`;
};
const inputCls = "w-full px-3 py-2.5 rounded-xl bg-background border border-border text-foreground text-base focus:outline-none focus:border-rose-500";

export default function AttendancePage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner"; // reached by link only now; the owner only
    const [tab, setTab] = useState<"now" | "shifts">("now");
    const [emps, setEmps] = useState<Emp[]>([]);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [present, setPresent] = useState<Row[]>([]);
    const [rows, setRows] = useState<Row[]>([]);
    const [edits, setEdits] = useState<SessionEdit[]>([]);
    const [totals, setTotals] = useState<Totals[]>([]);
    const [missing, setMissing] = useState(false);
    const [loading, setLoading] = useState(true);
    const today = baghdadDay();
    const [fEmp, setFEmp] = useState("");
    const [fBranch, setFBranch] = useState("");
    const [fFrom, setFFrom] = useState(monthStart(today));
    const [fTo, setFTo] = useState(today);
    const [dialog, setDialog] = useState<Dialog>(null);

    const SELECT = "*,employee:employees!attendance_sessions_employee_id_fkey(name),branch:branches!attendance_sessions_branch_id_fkey(name)";

    const loadLists = useCallback(async () => {
        const [e, b] = await Promise.all([
            (supabase as any).from("employees").select("id,name,role,branch_id").is("archived_at", null).order("name"),
            (supabase as any).from("branches").select("id,name").order("name"),
        ]);
        setEmps((e.data || []) as Emp[]);
        setBranches((b.data || []) as Branch[]);
    }, []);

    const load = useCallback(async () => {
        setLoading(true);
        // Close the shifts past their planned end first (20261236), so the lists read right. Missing → ignored.
        await rpc("att_close_due");
        const now = await (supabase as any).from("attendance_sessions").select(SELECT)
            .is("ended_at", null).is("voided_at", null).order("started_at");
        if (now.error) {
            if (attendanceMissing(now.error, now.status)) { setMissing(true); setLoading(false); return; }
            showError("تعذّر تحميل الدوام", dbMessage(now.error));
        }
        setPresent((now.data || []) as Row[]);

        let q = (supabase as any).from("attendance_sessions").select(SELECT)
            .gte("started_at", dayStartIso(fFrom)).lt("started_at", dayStartIso(addDays(fTo, 1)))
            .order("started_at", { ascending: false }).limit(1000);
        if (fEmp) q = q.eq("employee_id", fEmp);
        if (fBranch) q = q.eq("branch_id", fBranch);
        const [list, tot] = await Promise.all([q, rpc("shift_admin_totals", { p_from: fFrom, p_to: fTo })]);
        if (list.error) showError("تعذّر تحميل الدوامات", dbMessage(list.error));
        const r = (list.data || []) as Row[];
        setRows(r);
        setTotals((tot.data || []) as Totals[]);
        if (r.length) {
            const { data } = await (supabase as any).from("attendance_edits")
                .select("id,session_id,edited_at,action,reason,old_values,new_values,editor:employees!attendance_edits_edited_by_fkey(name)")
                .in("session_id", r.map(x => x.id)).order("edited_at", { ascending: false });
            setEdits((data || []) as SessionEdit[]);
        } else setEdits([]);
        setLoading(false);
    }, [fEmp, fBranch, fFrom, fTo]);

    useEffect(() => { if (isManager) loadLists(); }, [isManager, loadLists]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data
    useEffect(() => { if (isManager) load(); }, [isManager, load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data

    const editsBy = useMemo(() => {
        const m = new Map<string, SessionEdit[]>();
        edits.forEach(e => m.set(e.session_id, [...(m.get(e.session_id) || []), e]));
        return m;
    }, [edits]);
    const empName = (id: string) => emps.find(e => e.id === id)?.name || "—";
    const shownTotals = totals.filter(t => !fEmp || t.employee_id === fEmp).sort((a, b) => empName(a.employee_id).localeCompare(empName(b.employee_id), "ar"));

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك بس.</div></div>;

    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-6xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center"><Clock size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">الدوام</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "تسجيل الدوام مو مفعّل على القاعدة بعد." : `${arNum(present.length)} بالدوام هسه`}</p></div>
            </div>
            <button type="button" onClick={load} className="px-3 py-2 rounded-xl bg-muted border border-border text-sm font-bold flex items-center gap-2"><RefreshCw size={16} /> تحديث</button>
        </header>

        {!missing && <>
            <div className="flex gap-2">
                {([["now", "الحاضرين هسه"], ["shifts", "الدوامات"]] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setTab(k)}
                        className={`px-4 py-2 rounded-xl text-sm font-bold border ${tab === k ? "bg-rose-600 text-white border-rose-600" : "bg-card text-foreground border-border"}`}>{l}</button>
                ))}
            </div>

            {loading ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div> : tab === "now" ? (
                <section className="glass-card rounded-2xl overflow-x-auto">
                    {present.length === 0 ? <p className="p-6 text-sm text-muted-foreground flex items-center gap-2"><Users size={16} /> ماكو أحد بالدوام هسه.</p> : (
                        <table className="w-full text-sm">
                            <thead><tr className="text-muted-foreground text-xs border-b border-border">
                                <th className="p-3 text-right">الموظف</th><th className="p-3 text-right">الفرع</th><th className="p-3 text-right">من</th><th className="p-3 text-right">المدة</th><th className="p-3 text-right">النهاية المقررة</th><th className="p-3 text-right">آخر نشاط</th>
                            </tr></thead>
                            <tbody>{present.map(p => (
                                <tr key={p.id} className="border-b border-border/50">
                                    <td className="p-3 font-bold">{p.employee?.name || empName(p.employee_id)}</td>
                                    <td className="p-3">{p.branch?.name || "—"}</td>
                                    <td className="p-3 whitespace-nowrap">{fmtBaghdad(p.started_at)}</td>
                                    <td className="p-3 whitespace-nowrap">{arHours(durationHours(p))}</td>
                                    <td className="p-3 whitespace-nowrap">{p.planned_end_at ? fmtBaghdad(p.planned_end_at) : <span className="text-muted-foreground">بدون</span>}</td>
                                    <td className="p-3 whitespace-nowrap text-muted-foreground">{ago(p.last_activity_at)}</td>
                                </tr>
                            ))}</tbody>
                        </table>
                    )}
                </section>
            ) : (
                <>
                    <section className="glass-card p-4 rounded-2xl grid grid-cols-2 md:grid-cols-5 gap-3 items-end">
                        <label className="text-xs text-muted-foreground space-y-1 col-span-2 md:col-span-1">الموظف
                            <select value={fEmp} onChange={e => setFEmp(e.target.value)} className={inputCls}><option value="">الكل</option>{emps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
                        <label className="text-xs text-muted-foreground space-y-1 col-span-2 md:col-span-1">الفرع
                            <select value={fBranch} onChange={e => setFBranch(e.target.value)} className={inputCls}><option value="">الكل</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
                        <label className="text-xs text-muted-foreground space-y-1">من<input type="date" value={fFrom} onChange={e => setFFrom(e.target.value || monthStart(today))} className={inputCls} /></label>
                        <label className="text-xs text-muted-foreground space-y-1">إلى<input type="date" value={fTo} onChange={e => setFTo(e.target.value || today)} className={inputCls} /></label>
                        <button type="button" onClick={() => setDialog({ kind: "add" })} className="col-span-2 md:col-span-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm flex items-center justify-center gap-2"><Plus size={16} /> إضافة دوام</button>
                    </section>

                    {shownTotals.length > 0 && (
                        <section className="glass-card rounded-2xl overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead><tr className="text-muted-foreground text-xs border-b border-border"><th className="p-3 text-right">الموظف</th><th className="p-3 text-right">الساعات</th><th className="p-3 text-right">الأيام</th><th className="p-3 text-right">المبلغ</th></tr></thead>
                                <tbody>{shownTotals.map(t => (
                                    <tr key={t.employee_id} className="border-b border-border/50">
                                        <td className="p-3 font-bold">{empName(t.employee_id)}</td><td className="p-3">{arHours(Number(t.hours))}</td>
                                        <td className="p-3">{arNum(Number(t.days))}</td><td className="p-3 font-bold text-emerald-500">{arNum(Number(t.amount))} د.ع</td>
                                    </tr>
                                ))}</tbody>
                            </table>
                            <p className="px-3 py-2 text-[11px] text-muted-foreground">المجاميع لكل الفروع ضمن التاريخ؛ الدوامات الملغاة ما تنحسب.</p>
                        </section>
                    )}

                    <section className="glass-card rounded-2xl overflow-x-auto">
                        {rows.length === 0 ? <p className="p-6 text-sm text-muted-foreground">ماكو دوامات بهذا البحث.</p> : (
                            <table className="w-full text-sm">
                                <thead><tr className="text-muted-foreground text-xs border-b border-border">
                                    <th className="p-3 text-right">الموظف</th><th className="p-3 text-right">الفرع</th><th className="p-3 text-right">البداية</th><th className="p-3 text-right">النهاية</th>
                                    <th className="p-3 text-right">المدة</th><th className="p-3 text-right">الحالة</th><th className="p-3"></th>
                                </tr></thead>
                                <tbody>{rows.map(r => {
                                    const voided = !!r.voided_at, auto = isAutoEnd(r.end_reason), es = editsBy.get(r.id) || [];
                                    return (
                                        <tr key={r.id} className={`border-b border-border/50 align-top ${voided ? "opacity-60" : auto ? "bg-amber-500/10" : ""}`}>
                                            <td className="p-3 font-bold">{r.employee?.name || empName(r.employee_id)}</td>
                                            <td className="p-3">{r.branch?.name || "—"}</td>
                                            <td className={`p-3 whitespace-nowrap ${voided ? "line-through" : ""}`}>{fmtBaghdad(r.started_at)}</td>
                                            <td className={`p-3 whitespace-nowrap ${voided ? "line-through" : ""}`}>{r.ended_at ? fmtBaghdad(r.ended_at) : <span className="text-emerald-500 font-bold">مفتوح</span>}
                                                {!r.ended_at && r.planned_end_at && <span className="block text-[11px] text-muted-foreground">مقرر: {fmtBaghdad(r.planned_end_at)}</span>}</td>
                                            <td className="p-3 whitespace-nowrap">{arHours(durationHours(r))}</td>
                                            <td className="p-3 text-xs space-y-1 min-w-48">
                                                {voided ? <p className="font-bold text-rose-500">ملغى: {r.void_reason}</p>
                                                    : r.ended_at ? <p className={`font-bold ${auto ? "text-amber-500" : "text-muted-foreground"}`}>{END_REASON[r.end_reason || ""] || "—"}</p> : null}
                                                {es.map(e => <p key={e.id} className="text-blue-500">معدّل ({e.editor?.name || "—"}): {e.reason}</p>)}
                                            </td>
                                            <td className="p-3 whitespace-nowrap">
                                                {!voided && <div className="flex gap-1">
                                                    <button type="button" title="تعديل" onClick={() => setDialog({ kind: "edit", row: r })} className="p-2 rounded-lg bg-blue-500/10 text-blue-500 hover:bg-blue-500/20"><Pencil size={14} /></button>
                                                    <button type="button" title="إلغاء" onClick={() => setDialog({ kind: "void", row: r })} className="p-2 rounded-lg bg-rose-500/10 text-rose-500 hover:bg-rose-500/20"><Ban size={14} /></button>
                                                </div>}
                                            </td>
                                        </tr>
                                    );
                                })}</tbody>
                            </table>
                        )}
                    </section>
                </>
            )}
        </>}

        {dialog && <ShiftDialog dialog={dialog} emps={emps} branches={branches} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />}
    </div></main>;
}

function ShiftDialog({ dialog, emps, branches, onClose, onDone }: { dialog: NonNullable<Dialog>; emps: Emp[]; branches: Branch[]; onClose: () => void; onDone: () => void }) {
    const row = dialog.kind === "add" ? null : dialog.row;
    const [emp, setEmp] = useState("");
    const [branch, setBranch] = useState("");
    const [start, setStart] = useState(toInput(row?.started_at));
    const [end, setEnd] = useState(toInput(row?.ended_at));
    const [reason, setReason] = useState("");
    const [saving, setSaving] = useState(false);

    const pickEmp = (id: string) => { setEmp(id); const e = emps.find(x => x.id === id); if (e?.branch_id && !branch) setBranch(e.branch_id); };
    const title = dialog.kind === "add" ? "إضافة دوام" : dialog.kind === "edit" ? "تعديل دوام" : "إلغاء دوام";
    const ready = reason.trim() && (dialog.kind === "void" || (start && (dialog.kind === "edit" ? (end || !row?.ended_at) : end && emp)));

    const save = async () => {
        setSaving(true);
        const res = dialog.kind === "add"
            ? await rpc("shift_admin_add", { p_employee_id: emp, p_branch_id: branch || null, p_started_at: fromInput(start), p_ended_at: fromInput(end), p_reason: reason.trim() })
            : dialog.kind === "edit"
                ? await rpc("shift_admin_edit", { p_session_id: row!.id, p_started_at: fromInput(start), p_ended_at: fromInput(end), p_reason: reason.trim() })
                : await rpc("shift_admin_void", { p_session_id: row!.id, p_reason: reason.trim() });
        setSaving(false);
        if (res.error) { showError("ما انحفظ", dbMessage(res.error)); return; }
        showSuccess("انحفظ", "انسجل التعديل مع السبب.");
        onDone();
    };

    return (
        <Modal isOpen onClose={onClose} title={title} size="sm" footer={
            <div className="flex gap-2 pb-3">
                <button type="button" onClick={save} disabled={!ready || saving}
                    className={`flex-1 py-3 rounded-xl text-white font-bold disabled:opacity-50 flex items-center justify-center gap-2 ${dialog.kind === "void" ? "bg-rose-600 hover:bg-rose-500" : "bg-emerald-600 hover:bg-emerald-500"}`}>
                    {saving && <Loader2 size={16} className="animate-spin" />}{dialog.kind === "void" ? "إلغاء الدوام" : "حفظ"}
                </button>
                <button type="button" onClick={onClose} className="px-5 py-3 rounded-xl bg-muted border border-border font-bold">رجوع</button>
            </div>
        }>
            <div className="space-y-4" dir="rtl">
                {row && <p className="text-sm text-muted-foreground">{row.employee?.name || "—"} · {fmtBaghdad(row.started_at)}{row.ended_at ? ` ← ${fmtBaghdad(row.ended_at)}` : " (مفتوح)"}</p>}
                {dialog.kind === "add" && <>
                    <label className="block text-sm font-bold space-y-1">الموظف
                        <select value={emp} onChange={e => pickEmp(e.target.value)} className={inputCls}><option value="">اختر</option>{emps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
                    <label className="block text-sm font-bold space-y-1">الفرع
                        <select value={branch} onChange={e => setBranch(e.target.value)} className={inputCls}><option value="">—</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
                </>}
                {dialog.kind !== "void" && <>
                    <label className="block text-sm font-bold space-y-1">البداية (بتوقيت بغداد)<input type="datetime-local" value={start} onChange={e => setStart(e.target.value)} className={inputCls} /></label>
                    <label className="block text-sm font-bold space-y-1">النهاية (بتوقيت بغداد)<input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} className={inputCls} />
                        {dialog.kind === "edit" && !row?.ended_at && <span className="block text-[11px] font-normal text-muted-foreground">اتركها فارغة حتى يبقى الدوام مفتوح.</span>}</label>
                </>}
                <label className="block text-sm font-bold space-y-1">السبب (مطلوب)
                    <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} className={inputCls} placeholder="ليش التعديل؟" /></label>
            </div>
        </Modal>
    );
}
