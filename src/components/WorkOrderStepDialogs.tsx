"use client";

// The work order's next step from anywhere (the floor card and the top of the order page): one
// button that follows the order's stage, and the windows behind it. «تسليم للمشرف» and «استلام
// وتجهيز» are in WorkOrderStageButtons; «بدء العمل» (technicians, bay, estimated time) and «إنهاء
// الخدمة» (supervisor, technicians and their ratings, with the same checks as before) are here.
// Every move goes through wo_transition; the names go into selected_services[0] as before
// (technicianName, technicians[], shiftSupervisor), read fresh so another device's edit is kept.
import { useEffect, useState } from "react";
import { Loader2, Play, Plus, StopCircle, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { useCan } from "@/lib/useCan";
import { Modal } from "@/components/shared/Modal";
import { showError, showSuccess } from "@/lib/alerts";
import { effectiveStage, transitionOrder } from "@/lib/workflow";
import { HandoverButton, ReceiveButton } from "@/components/WorkOrderStageButtons";

export type TechEntry = { name: string; rating: string; notes: string };
export const RATING_OPTIONS = ["رديء", "متوسط", "جيد", "جيد جداً", "ممتاز"];

/** Split an old joined technician-name string ("أحمد + علي"، "أحمد، علي") into names. */
export const splitTechNames = (raw: string): string[] => (raw || "").split(/[+،,\n/]/).map(s => s.trim()).filter(Boolean);

/** The technicians recorded on an order: the structured list, else the old joined name (+ its rating). */
export function techniciansOf(first: any, rating?: string | null, ratingNotes?: string | null): TechEntry[] {
    if (Array.isArray(first?.technicians) && first.technicians.length > 0) {
        return first.technicians.map((t: any) => ({ name: t?.name || "", rating: t?.rating || "", notes: t?.notes || "" }));
    }
    return splitTechNames(first?.technicianName || "").map((nm, i) => ({ name: nm, rating: i === 0 ? rating || "" : "", notes: i === 0 ? ratingNotes || "" : "" }));
}

/** selected_services with the technicians / supervisor merged into entry 0 (same keys as the floor form). */
export function mergeCrew(base: any[], techs: TechEntry[], supervisor: string, extra: Record<string, unknown> = {}): any[] {
    const arr = [...(base || [])];
    const techArr = techs.filter(t => t.name.trim()).map(t => ({ name: t.name.trim(), rating: t.rating || "", notes: t.notes || "" }));
    const merged = { technicianName: techArr.map(t => t.name).join(" + "), shiftSupervisor: supervisor, technicians: techArr, ...extra };
    if (arr.length > 0) arr[0] = { ...arr[0], ...merged };
    else arr.push({ is_paper_v2_format: true, ...merged, services: {} });
    return arr;
}

const listName = (n: unknown) => String(typeof n === "object" && n !== null ? (n as any).name ?? "" : n ?? "").trim();
const uniqSorted = (xs: string[]) => Array.from(new Set(xs.filter(Boolean))).sort((a, b) => a.localeCompare(b, "ar"));

/** The branch's technician and supervisor names (accounts + the admin's lists) and bay numbers. */
export function useCrewOptions(open: boolean, branchId: string | null | undefined) {
    const [opts, setOpts] = useState<{ technicians: string[]; supervisors: string[]; bays: string[] }>({ technicians: [], supervisors: [], bays: [] });
    useEffect(() => {
        if (!open) return;
        let alive = true;
        (async () => {
            let staff = supabase.from("employees").select("name, role").is("archived_at", null).in("role", ["Technician", "Supervisor", "BranchManager"]);
            if (branchId) staff = staff.eq("branch_id", branchId);
            let lists = (supabase as any).from("suggestion_lists").select("key, items").in("key", ["technicianNames", "supervisorNames", "bayNumbers"]);
            if (branchId) lists = lists.eq("branch_id", branchId);
            const [{ data: s }, { data: l }] = await Promise.all([staff, lists]);
            if (!alive) return;
            const rows = (s || []) as { name: string | null; role: string }[];
            const m: Record<string, unknown[]> = {};
            ((l || []) as { key: string; items: unknown }[]).forEach(r => { m[r.key] = Array.isArray(r.items) ? r.items : []; });
            const names = (roles: string[]) => rows.filter(r => roles.includes(r.role)).map(r => (r.name || "").trim());
            setOpts({
                technicians: uniqSorted([...names(["Technician"]), ...(m.technicianNames || []).map(listName)]),
                // The same list as «استلام وتجهيز المواد»: the branch's Supervisor accounts and the admin's supervisor names.
                supervisors: uniqSorted([...names(["Supervisor"]), ...(m.supervisorNames || []).map(listName)]),
                bays: uniqSorted((m.bayNumbers || []).map(listName)),
            });
        })();
        return () => { alive = false; };
    }, [open, branchId]);
    return opts;
}

type CrewOrder = { selected_services: any; bay_number: string | null; estimated_duration: number | null; technician_rating?: string | null; technician_rating_notes?: string | null; order_type?: string | null };

async function loadCrewOrder(reportId: string): Promise<CrewOrder | null> {
    const { data } = await supabase.from("inspection_reports")
        .select("selected_services, bay_number, estimated_duration, technician_rating, technician_rating_notes, order_type")
        .eq("id", reportId).single();
    return (data as any) || null;
}

const field = "w-full bg-card border border-border rounded-xl p-2.5 text-sm text-foreground focus:border-blue-500 focus:outline-none";

/** Technician pickers (a name from the list; an old saved name stays, marked). With `rate`, each has a rating and notes. */
function TechnicianList({ techs, setTechs, options, rate }: { techs: TechEntry[]; setTechs: (t: TechEntry[]) => void; options: string[]; rate: boolean }) {
    const upd = (i: number, k: keyof TechEntry, v: string) => setTechs(techs.map((t, j) => j === i ? { ...t, [k]: v } : t));
    return (
        <div className="space-y-2.5">
            <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-muted-foreground">{rate ? "الفنيون وتقييماتهم" : "الفنيون"}</span>
                <button type="button" onClick={() => setTechs([...techs, { name: "", rating: "", notes: "" }])} className="text-xs font-bold text-blue-500 hover:text-blue-400 flex items-center gap-1">
                    <Plus size={13} /> إضافة فني
                </button>
            </div>
            {techs.map((t, i) => (
                <div key={i} className="bg-muted/40 border border-border rounded-xl p-2.5 space-y-2">
                    <div className="flex gap-2 items-center">
                        <select value={t.name} onChange={e => upd(i, "name", e.target.value)} className={`${field} flex-1 min-w-0`}>
                            <option value="">{`اختر الفني ${i + 1}...`}</option>
                            {t.name.trim() && !options.includes(t.name.trim()) && <option value={t.name}>{t.name} (اسم قديم)</option>}
                            {options.filter(n => n === t.name.trim() || !techs.some((o, j) => j !== i && o.name.trim() === n)).map(n => <option key={n} value={n}>{n}</option>)}
                        </select>
                        {techs.length > 1 && (
                            <button type="button" onClick={() => setTechs(techs.filter((_, j) => j !== i))} className="shrink-0 p-2 rounded-lg bg-rose-500/10 text-rose-500 hover:bg-rose-500/20" title="إزالة الفني"><X size={15} /></button>
                        )}
                    </div>
                    {rate && <>
                        <div className="flex flex-wrap gap-1.5">
                            {RATING_OPTIONS.map(opt => (
                                <button key={opt} type="button" onClick={() => upd(i, "rating", t.rating === opt ? "" : opt)}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-all ${t.rating === opt ? "bg-amber-500 border-amber-400 text-white" : "bg-card border-border text-muted-foreground hover:border-amber-500/50"}`}>{opt}</button>
                            ))}
                        </div>
                        <input type="text" value={t.notes} onChange={e => upd(i, "notes", e.target.value)} placeholder="ملاحظات أداء هذا الفني (اختياري)..." className={`${field} text-xs p-2`} />
                    </>}
                </div>
            ))}
            {options.length === 0 && <p className="text-xs text-amber-500">لا يوجد فنيون مسجلون لهذا الفرع. أضفهم من الإعدادات.</p>}
        </div>
    );
}

/** Extra columns / selected_services[0] keys the order page saves with a step (its unsaved form). */
export type StepExtra = () => { columns?: Record<string, unknown>; first?: Record<string, unknown> };

/** «بدء العمل»: technicians, bay and the estimated time (required), then preparing → in_progress. */
export function StartWorkDialog({ open, reportId, branchId, onClose, onDone, initial, extra }: {
    open: boolean; reportId: string; branchId: string | null | undefined; onClose: () => void; onDone?: () => void;
    initial?: { technicians?: TechEntry[]; bay?: string };
    extra?: StepExtra;
}) {
    const opts = useCrewOptions(open, branchId);
    const [techs, setTechs] = useState<TechEntry[]>([{ name: "", rating: "", notes: "" }]);
    const [bay, setBay] = useState("");
    const [hours, setHours] = useState("0");
    const [minutes, setMinutes] = useState("30");
    const [err, setErr] = useState("");
    const [saving, setSaving] = useState(false);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        if (!open) { setReady(false); return; }
        let alive = true;
        loadCrewOrder(reportId).then(o => {
            if (!alive) return;
            const fromOrder = techniciansOf(o?.selected_services?.[0], o?.technician_rating, o?.technician_rating_notes);
            const t = initial?.technicians?.filter(x => x.name.trim()).length ? initial.technicians : fromOrder;
            setTechs(t && t.length ? t : [{ name: "", rating: "", notes: "" }]);
            setBay(initial?.bay ?? o?.bay_number ?? "");
            const est = Number(o?.estimated_duration) || 0;
            setHours(String(Math.floor(est / 60))); setMinutes(String(est % 60));
            setErr(""); setReady(true);
        });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per opening
    }, [open, reportId]);

    const submit = async () => {
        const valid = techs.filter(t => t.name.trim());
        if (valid.length === 0) { setErr("يرجى إضافة اسم فني واحد على الأقل للبدء بالعمل!"); return; }
        const total = (parseInt(hours || "0") || 0) * 60 + (parseInt(minutes || "0") || 0);
        if (total <= 0) { setErr("يجب تحديد وقت الخدمة المتوقع (ساعة و/أو دقائق)."); return; }
        setSaving(true);
        // wo_transition starts it under a row lock, so a second device with a stale button is refused.
        const { error } = await transitionOrder(reportId, "in_progress", { estimated_duration: total, bay_number: bay.trim() || null });
        if (error) { setSaving(false); onClose(); showError("تعذّر بدء العمل", error); onDone?.(); return; }
        const fresh = await loadCrewOrder(reportId);
        const first = fresh?.selected_services?.[0];
        const x = extra?.() || {};
        const { error: dErr } = await supabase.from("inspection_reports").update({
            ...(x.columns || {}),
            selected_services: mergeCrew(fresh?.selected_services || [], valid, first?.shiftSupervisor || "", x.first),
        } as any).eq("id", reportId);
        setSaving(false);
        onClose();
        if (dErr) showError("بدأ العمل", "بدأ العداد، لكن تعذّر حفظ أسماء الفنيين. احفظها من صفحة الأمر.");
        else showSuccess("تم البدء", "تم بدء الخدمة والعداد يعمل الآن!");
        onDone?.();
    };

    return (
        <Modal isOpen={open} onClose={() => !saving && onClose()} title="بدء العمل" size="md"
            footer={ready && <>
                {err && <p className="text-rose-500 text-sm text-center font-bold mb-2" dir="rtl">{err}</p>}
                <button type="button" onClick={submit} disabled={saving} className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                    {saving ? <Loader2 size={18} className="animate-spin" /> : <Play size={18} />} بدء العمل
                </button>
            </>}>
            {!ready ? <div className="flex items-center gap-2 text-sm text-muted-foreground" dir="rtl"><Loader2 size={14} className="animate-spin" /> جاري التحميل…</div> : (
                <div className="space-y-4" dir="rtl">
                    <TechnicianList techs={techs} setTechs={t => { setTechs(t); setErr(""); }} options={opts.technicians} rate={false} />
                    <label className="block text-sm font-bold text-muted-foreground">الخانة
                        <input value={bay} onChange={e => setBay(e.target.value)} list={`start-bays-${reportId}`} className={`${field} mt-2`} placeholder="رقم الخانة" />
                        <datalist id={`start-bays-${reportId}`}>{opts.bays.map(b => <option key={b} value={b} />)}</datalist>
                    </label>
                    <div>
                        <p className="text-sm font-bold text-muted-foreground mb-2">الوقت المقدّر (إجباري)</p>
                        <div className="flex items-center justify-center gap-3">
                            <div className="text-center">
                                <input type="text" inputMode="numeric" value={hours} onChange={e => { setHours(e.target.value.replace(/[^\d]/g, "")); setErr(""); }} className="w-20 bg-background border border-border rounded-2xl p-2.5 text-center text-2xl font-black text-foreground focus:border-blue-500 focus:outline-none" />
                                <p className="text-xs text-muted-foreground mt-1">ساعات</p>
                            </div>
                            <span className="text-2xl font-black text-muted-foreground pb-6">:</span>
                            <div className="text-center">
                                <input type="text" inputMode="numeric" value={minutes} onChange={e => { setMinutes(e.target.value.replace(/[^\d]/g, "")); setErr(""); }} className="w-20 bg-background border border-border rounded-2xl p-2.5 text-center text-2xl font-black text-foreground focus:border-blue-500 focus:outline-none" />
                                <p className="text-xs text-muted-foreground mt-1">دقائق</p>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </Modal>
    );
}

/** «إنهاء الخدمة»: supervisor, technicians and a rating for each (same checks as before), then in_progress → awaiting_accounting. */
export function FinishWorkDialog({ open, reportId, branchId, onClose, onDone, initial, extra }: {
    open: boolean; reportId: string; branchId: string | null | undefined; onClose: () => void; onDone?: () => void;
    initial?: { technicians?: TechEntry[]; supervisor?: string };
    extra?: StepExtra;
}) {
    const opts = useCrewOptions(open, branchId);
    const [techs, setTechs] = useState<TechEntry[]>([{ name: "", rating: "", notes: "" }]);
    const [supervisor, setSupervisor] = useState("");
    const [isSale, setIsSale] = useState(false);
    const [err, setErr] = useState("");
    const [saving, setSaving] = useState(false);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        if (!open) { setReady(false); return; }
        let alive = true;
        loadCrewOrder(reportId).then(o => {
            if (!alive) return;
            const first = o?.selected_services?.[0];
            const fromOrder = techniciansOf(first, o?.technician_rating, o?.technician_rating_notes);
            const t = initial?.technicians?.filter(x => x.name.trim()).length ? initial.technicians : fromOrder;
            setTechs(t && t.length ? t : [{ name: "", rating: "", notes: "" }]);
            // The supervisor saved on the order (as received), then the page's copy; never the signed-in account.
            setSupervisor(String(first?.shiftSupervisor || "").trim() || (initial?.supervisor ?? "").trim());
            setIsSale(o?.order_type === "sale");
            setErr(""); setReady(true);
        });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per opening
    }, [open, reportId]);

    const submit = async () => {
        const valid = techs.filter(t => t.name.trim());
        // Sale orders («بيع منتج») have no technician, so they are exempt; every maintenance
        // technician needs a rating (notes stay optional).
        if (!isSale) {
            if (valid.length === 0 || !supervisor.trim()) { setErr("يجب إضافة فني واحد على الأقل واسم المشرف قبل إنهاء الصيانة."); return; }
            if (!valid.every(t => t.rating)) { setErr("يجب اختيار تقييم أداء لكل فني قبل إنهاء الصيانة. (الملاحظات اختيارية)"); return; }
        }
        setSaving(true);
        const fresh = await loadCrewOrder(reportId);
        const x = extra?.() || {};
        // The supervisor is the one chosen here: the page's copy (x.first.shiftSupervisor) does not override it.
        const { shiftSupervisor: _pageSupervisor, ...firstExtra } = (x.first || {}) as Record<string, unknown>;
        const services = isSale ? [...(fresh?.selected_services || [])] : mergeCrew(fresh?.selected_services || [], valid, supervisor.trim(), firstExtra);
        const { error: dErr } = await supabase.from("inspection_reports").update({
            ...(x.columns || {}),
            ...(isSale ? {} : { technician_rating: valid[0]?.rating || null, technician_rating_notes: valid[0]?.notes || null }),
            selected_services: services,
        } as any).eq("id", reportId);
        if (dErr) { setSaving(false); setErr(dErr.message || "حدث خطأ أثناء حفظ التفاصيل."); return; }
        // Stamps the time, lateness and completed_at; the stock is taken by the same trigger; reception is notified.
        const { error } = await transitionOrder(reportId, "awaiting_accounting");
        setSaving(false);
        if (error) { onClose(); showError("تعذّر إنهاء الخدمة", error); onDone?.(); return; }
        onClose();
        showSuccess("تم إنهاء الخدمة", "المركبة جاهزة للتدقيق والمحاسبة.");
        onDone?.();
    };

    return (
        <Modal isOpen={open} onClose={() => !saving && onClose()} title="إنهاء الخدمة" size="md"
            footer={ready && <>
                {err && <p className="text-rose-500 text-sm text-center font-bold mb-2" dir="rtl">{err}</p>}
                <button type="button" onClick={submit} disabled={saving} className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                    {saving ? <Loader2 size={18} className="animate-spin" /> : <StopCircle size={18} />} إنهاء الخدمة
                </button>
            </>}>
            {!ready ? <div className="flex items-center gap-2 text-sm text-muted-foreground" dir="rtl"><Loader2 size={14} className="animate-spin" /> جاري التحميل…</div> : (
                <div className="space-y-4" dir="rtl">
                    {!isSale && <>
                        <label className="block text-sm font-bold text-muted-foreground">المشرف
                            <select value={supervisor} onChange={e => { setSupervisor(e.target.value); setErr(""); }} className={`${field} mt-2`}>
                                <option value="">اختر المشرف...</option>
                                {supervisor.trim() && !opts.supervisors.includes(supervisor.trim()) && <option value={supervisor}>{supervisor}</option>}
                                {opts.supervisors.map(n => <option key={n} value={n}>{n}</option>)}
                            </select>
                        </label>
                        <TechnicianList techs={techs} setTechs={t => { setTechs(t); setErr(""); }} options={opts.technicians} rate />
                    </>}
                    {isSale && <p className="text-sm text-muted-foreground">أمر بيع: ينتهي بدون فني أو تقييم.</p>}
                </div>
            )}
        </Modal>
    );
}

type StepOrder = { id: string; branch_id: string | null; bay_number?: string | null; workflow_stage?: string | null; status?: string | null; order_type?: string | null; selected_services?: unknown };

/**
 * The order's next step as one button: «تسليم للمشرف» (opened), «استلام وتجهيز» (awaiting the
 * supervisor; a supervisor also receives an order still «مفتوح» directly), «بدء العمل» (preparing),
 * «إنهاء الخدمة» (in progress). Nothing shows without the permission for that step.
 */
export function NextStepButton({ order, onDone, className = "", initial, extra, onAddService }: {
    order: StepOrder;
    onDone?: () => void;
    /** Given on the order's page: «تفاصيل الصيانة» in the receive window opens «إضافة خدمة» there. */
    onAddService?: () => void;
    className?: string;
    initial?: { technicians?: TechEntry[]; supervisor?: string; bay?: string };
    extra?: StepExtra;
}) {
    const can = useCan();
    const { employeeRole } = useAuth();
    const [dialog, setDialog] = useState<"start" | "finish" | null>(null);
    const stage = effectiveStage(order);
    const receivesDirectly = ["Supervisor", "BranchManager", "Owner", "Admin"].includes(employeeRole || "");
    const base = `px-5 py-2.5 rounded-xl text-white font-bold transition-colors flex items-center justify-center gap-2 whitespace-nowrap text-sm ${className}`;

    if (stage === "opened" && can("orders.handover")) {
        return <HandoverButton reportId={order.id} branchId={order.branch_id} onDone={onDone} className={`${base} bg-amber-600 hover:bg-amber-500`} />;
    }
    if ((stage === "awaiting_supervisor" || (stage === "opened" && receivesDirectly)) && can("orders.receive")) {
        return <ReceiveButton reportId={order.id} branchId={order.branch_id} initialBay={order.bay_number} onDone={() => onDone?.()} className={`${base} bg-cyan-600 hover:bg-cyan-500`} label="استلام وتجهيز" onAddService={onAddService} />;
    }
    if (stage === "preparing" && can("orders.start")) {
        return <>
            <button type="button" onClick={() => setDialog("start")} className={`${base} bg-blue-600 hover:bg-blue-500`}><Play size={18} /> بدء العمل</button>
            <StartWorkDialog open={dialog === "start"} reportId={order.id} branchId={order.branch_id} onClose={() => setDialog(null)} onDone={onDone}
                initial={initial && { technicians: initial.technicians, bay: initial.bay }} extra={extra} />
        </>;
    }
    if (stage === "in_progress" && can("orders.finish")) {
        return <>
            <button type="button" onClick={() => setDialog("finish")} className={`${base} bg-emerald-600 hover:bg-emerald-500`}><StopCircle size={18} /> إنهاء الخدمة</button>
            <FinishWorkDialog open={dialog === "finish"} reportId={order.id} branchId={order.branch_id} onClose={() => setDialog(null)} onDone={onDone}
                initial={initial && { technicians: initial.technicians, supervisor: initial.supervisor }} extra={extra} />
        </>;
    }
    return null;
}
