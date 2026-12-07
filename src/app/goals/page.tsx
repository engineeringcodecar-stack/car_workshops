"use client";

// «الأهداف» (Owner and Admin): pick a month → «توليد الأهداف» (drafts from the last 3 full months
// × 1.3) → edit the goal, bonus and «إظهار المكافأة» → «نشر». «المتابعة»: every employee's month,
// from goals_overview (achieved, discount, bonus due). Everything goes through the goals_* functions.
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, Loader2, RefreshCw, Save, Send, Sparkles, Target } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { arNum, attendanceMissing, dbMessage, rpc } from "@/lib/attendance";
import { supabase } from "@/lib/supabase";
import { dmy, monthLabel, pctText, recentMonths, serviceName, thisMonth, type OverviewRow } from "@/lib/goals";

type Edit = { target: string; bonus: string; visible: boolean };
// «موظف جديد» (goal from colleagues' average) and «جزء من الشهر» (joined inside the month).
function StaffMarks({ g }: { g: OverviewRow["goals"][number] }) {
    const share = g.month_share == null ? 1 : Number(g.month_share);
    if (!g.new_staff && share >= 1) return null;
    return <span className="inline-flex flex-wrap gap-1 ms-2 align-middle">
        {g.new_staff && <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/10 text-sky-500 border border-sky-500/30" title="الهدف من معدل زملائه، بدون زيادة">موظف جديد</span>}
        {share < 1 && <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/10 text-violet-500 border border-violet-500/30" title={`الهدف مصغّر لـ ${arNum(Math.round(share * 100))}٪ من الشهر`}>جزء من الشهر</span>}
    </span>;
}
const ROLE_AR: Record<string, string> = { Receptionist: "استقبال", Supervisor: "مشرف" };
const inputCls = "w-24 px-2 py-1.5 rounded-lg bg-background border border-border text-foreground text-sm text-center tabular-nums focus:outline-none focus:border-rose-500";
const nextMonth = () => { const m = recentMonths(1)[0]; const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`; };

export default function GoalsAdminPage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const [tab, setTab] = useState<"plan" | "track">("plan");
    const [month, setMonth] = useState(thisMonth());
    const [rows, setRows] = useState<OverviewRow[]>([]);
    const [edits, setEdits] = useState<Record<string, Edit>>({});
    const [busy, setBusy] = useState<"" | "load" | "generate" | "save" | "publish">("load");
    const [missing, setMissing] = useState(false);

    const load = useCallback(async () => {
        setBusy("load");
        const { data, error, status } = await rpc("goals_overview", { p_month: month });
        setBusy("");
        if (error) {
            if (attendanceMissing(error, status)) { setMissing(true); return; }
            showError("تعذّر تحميل الأهداف", dbMessage(error)); return;
        }
        setRows((data || []) as OverviewRow[]);
        setEdits({});
    }, [month]);
    useEffect(() => { if (isManager) load(); }, [isManager, load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data

    const goals = useMemo(() => rows.flatMap(r => r.goals.map(g => ({ row: r, g }))), [rows]);
    const drafts = goals.filter(x => x.g.status === "draft").length;
    const dirty = Object.keys(edits).length;
    const published = goals.some(x => x.g.status === "published");
    const editOf = (id: string, g: OverviewRow["goals"][number]): Edit =>
        edits[id] || { target: String(g.target), bonus: g.bonus_amount == null ? "" : String(g.bonus_amount), visible: !!g.bonus_visible };
    const setEdit = (id: string, g: OverviewRow["goals"][number], patch: Partial<Edit>) => setEdits(prev => ({ ...prev, [id]: { ...editOf(id, g), ...patch } }));

    const saveAll = async (): Promise<boolean> => {
        if (!dirty) return true;
        setBusy("save");
        for (const [id, e] of Object.entries(edits)) {
            const t = Number(e.target), b = e.bonus.trim() === "" ? null : Number(e.bonus.replace(/,/g, ""));
            if (!(t >= 1) || (b != null && !(b >= 0))) { setBusy(""); showError("تحقق من القيم", "الهدف 1 أو أكثر، والمكافأة رقم موجب أو فارغ."); return false; }
            const { error } = await rpc("goals_update", { p_target_id: id, p_target_value: t, p_bonus_amount: b, p_bonus_visible: e.visible });
            if (error) { setBusy(""); showError("ما انحفظ", dbMessage(error)); return false; }
        }
        setBusy("");
        return true;
    };
    const generate = async () => {
        const ok = await showConfirm("توليد الأهداف", `يحسب أهداف ${monthLabel(month)} من معدل آخر 3 أشهر كاملة × 1.3. المسودات تتحدث، والمنشورة ما تتغير.`, "توليد");
        if (!ok) return;
        if (!(await saveAll())) return;
        setBusy("generate");
        const { data, error } = await rpc("goals_generate", { p_month: month });
        setBusy("");
        if (error) { showError("ما تولدت الأهداف", dbMessage(error)); return; }
        showSuccess("تولدت الأهداف", `جديدة ${arNum(data?.created || 0)}، محدّثة ${arNum(data?.updated || 0)}، منشورة بقت ${arNum(data?.published_kept || 0)}، محذوفة ${arNum(data?.removed_drafts || 0)}${data?.new_staff ? `، موظفين جدد ${arNum(data.new_staff)}` : ""}`);
        load();
    };
    const save = async () => { if (await saveAll()) { showSuccess("انحفظ", "انحفظت التعديلات."); load(); } };
    const publish = async () => {
        const ok = await showConfirm("نشر الأهداف", `ينشر ${arNum(drafts)} هدف لـ ${monthLabel(month)}، ويشوفها الموظفين بصفحة «أهدافي».`, "نشر");
        if (!ok) return;
        if (!(await saveAll())) return;
        setBusy("publish");
        const { data, error } = await rpc("goals_publish", { p_month: month });
        setBusy("");
        if (error) { showError("ما انتشرت", dbMessage(error)); return; }
        showSuccess("انتشرت", `${arNum(Number(data) || 0)} هدف.`);
        load();
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;

    const months = Array.from(new Set([nextMonth(), ...recentMonths(12)]));
    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-6xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Target size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">الأهداف</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "الأهداف مو مفعّلة على القاعدة بعد." : `${arNum(goals.length)} هدف · ${arNum(drafts)} مسودة`}</p></div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <select value={month} onChange={e => setMonth(e.target.value)} className="px-3 py-2 rounded-xl bg-card border border-border text-base">
                    {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
                </select>
                <button type="button" onClick={load} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث"><RefreshCw size={16} /></button>
            </div>
        </header>

        {!missing && <>
            <DiscountFrom onSaved={load} />
            <div className="flex gap-2">
                {([["plan", "الأهداف والمكافآت"], ["track", "المتابعة"]] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setTab(k)}
                        className={`px-4 py-2 rounded-xl text-sm font-bold border ${tab === k ? "bg-rose-600 text-white border-rose-600" : "bg-card text-foreground border-border"}`}>{l}</button>
                ))}
            </div>

            {busy === "load" ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div> : tab === "plan" ? <>
                <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={generate} disabled={busy !== ""} className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        {busy === "generate" ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />} توليد الأهداف</button>
                    <button type="button" onClick={save} disabled={busy !== "" || !dirty} className="px-4 py-2.5 rounded-xl bg-muted border border-border text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        {busy === "save" ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} حفظ التعديلات {dirty ? `(${arNum(dirty)})` : ""}</button>
                    <button type="button" onClick={publish} disabled={busy !== "" || !drafts} className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        {busy === "publish" ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} نشر {drafts ? `(${arNum(drafts)})` : ""}</button>
                </div>
                {published && drafts > 0 && (
                    <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/40 flex flex-wrap items-center justify-between gap-3">
                        <p className="flex items-center gap-2 text-sm font-bold text-amber-500"><AlertTriangle size={18} /> اكو أهداف جديدة ما منشورة ({arNum(drafts)})</p>
                        <button type="button" onClick={publish} disabled={busy !== ""} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                            {busy === "publish" ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} نشر</button>
                    </div>
                )}
                <section className="glass-card rounded-2xl overflow-x-auto">
                    {goals.length === 0 ? <p className="p-6 text-sm text-muted-foreground">ماكو أهداف لهذا الشهر. اضغط «توليد الأهداف».</p> : (
                        <table className="w-full text-sm">
                            <thead><tr className="text-muted-foreground text-xs border-b border-border">
                                <th className="p-3 text-right">الموظف</th><th className="p-3 text-right">الخدمة</th><th className="p-3 text-right">المعدل</th>
                                <th className="p-3 text-right">الهدف</th><th className="p-3 text-right">المكافأة (د.ع)</th><th className="p-3 text-right">إظهار المكافأة</th><th className="p-3 text-right">الحالة</th>
                            </tr></thead>
                            <tbody>{goals.map(({ row, g }) => {
                                const e = editOf(g.id, g);
                                return (
                                    <tr key={g.id} className={`border-b border-border/50 ${edits[g.id] ? "bg-blue-500/5" : ""}`}>
                                        <td className="p-3"><p className="font-bold">{row.name}</p><p className="text-[11px] text-muted-foreground">{ROLE_AR[row.role] || row.role}{row.branch ? ` · ${row.branch}` : ""}</p></td>
                                        <td className="p-3">{serviceName(g.service_key, g.title)}<StaffMarks g={g} /></td>
                                        <td className="p-3 tabular-nums">{g.base_avg == null ? "—" : Number(g.base_avg).toFixed(2)}</td>
                                        <td className="p-3"><input inputMode="numeric" value={e.target} onChange={ev => setEdit(g.id, g, { target: ev.target.value.replace(/[^\d]/g, "") })} className={inputCls} /></td>
                                        <td className="p-3"><input inputMode="numeric" value={e.bonus} placeholder="—" onChange={ev => setEdit(g.id, g, { bonus: ev.target.value.replace(/[^\d]/g, "") })} className={`${inputCls} w-28`} /></td>
                                        <td className="p-3"><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={e.visible} onChange={ev => setEdit(g.id, g, { visible: ev.target.checked })} className="w-4 h-4 accent-emerald-500" />{e.visible ? "يشوفها" : "«؟»"}</label></td>
                                        <td className="p-3">{g.status === "published"
                                            ? <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/30">منشور</span>
                                            : <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/10 text-amber-500 border border-amber-500/30">مسودة</span>}</td>
                                    </tr>
                                );
                            })}</tbody>
                        </table>
                    )}
                </section>
                <p className="text-xs text-muted-foreground">الهدف = معدل آخر 3 أشهر كاملة × 1.3 مقرّب للأعلى (أقل شي 1). الخدمة اللي معدلها صفر ما إلها هدف. الموظف اللي عمره أقل من 3 أشهر ينقسم معدله على أشهره الكاملة. «موظف جديد»: ما عنده مبيعات بأشهر كاملة، فهدفه معدل زملائه (نفس الفرع والدور) بدون زيادة. «جزء من الشهر»: انضم بنص الشهر، فهدفه مصغّر على الأيام الباقية. المكافأة ما توصل للموظف إلا إذا علّمت «إظهار المكافأة».</p>
            </> : (
                <section className="space-y-3">
                    {rows.length === 0 && <p className="glass-card p-6 rounded-2xl text-sm text-muted-foreground">ماكو موظفين بهذا الشهر.</p>}
                    {rows.map(r => {
                        const over = r.bonus_cancelled;
                        return (
                            <div key={r.employee_id} className="glass-card p-4 rounded-2xl space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <div><p className="font-bold">{r.name}</p><p className="text-xs text-muted-foreground">{ROLE_AR[r.role] || r.role}{r.branch ? ` · ${r.branch}` : ""} · {arNum(r.orders)} أمر</p></div>
                                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                                        <span className={`px-2 py-1 rounded-lg border ${over ? "bg-rose-500/10 text-rose-500 border-rose-500/30" : "bg-emerald-500/10 text-emerald-500 border-emerald-500/30"}`}>
                                            الخصم <bdi dir="ltr">{pctText(r.discount_pct)}</bdi></span>
                                        {over && <span className="px-2 py-1 rounded-lg bg-rose-500/10 text-rose-500 border border-rose-500/30 flex items-center gap-1"><AlertTriangle size={12} /> المكافآت ملغاة</span>}
                                        <span className="px-2 py-1 rounded-lg bg-amber-500/10 text-amber-500 border border-amber-500/30">المستحق {arNum(r.bonus_due)} د.ع</span>
                                    </div>
                                </div>
                                {r.goals.length === 0 ? <p className="text-xs text-muted-foreground">ماكو أهداف.</p> : (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                        {r.goals.map(g => (
                                            <div key={g.id} className={`p-3 rounded-xl border ${g.reached ? "border-emerald-500/40 bg-emerald-500/5" : "border-border bg-background/40"}`}>
                                                <div className="flex items-center justify-between gap-2 text-sm">
                                                    <span className="font-bold">{serviceName(g.service_key, g.title)}<StaffMarks g={g} /></span>
                                                    {g.status === "draft" ? <span className="text-[10px] text-amber-500">مسودة</span> : g.reached ? <CheckCircle2 size={14} className="text-emerald-500" /> : null}
                                                </div>
                                                <p className="text-sm mt-1">{arNum(g.achieved)} / {arNum(g.target)} <span className="text-xs text-muted-foreground">({arNum(Math.round(g.pct))}٪)</span></p>
                                                <div className="h-1.5 mt-1.5 rounded-full bg-muted overflow-hidden" dir="ltr"><div className={`h-full ${g.reached ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${Math.min(100, g.pct)}%` }} /></div>
                                                <p className="text-[11px] text-muted-foreground mt-1">المكافأة: {g.bonus_amount == null ? "غير محددة" : `${arNum(g.bonus_amount)} د.ع`}{g.bonus_visible ? " (ظاهرة)" : " (مخفية)"}</p>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </section>
            )}
        </>}
    </div></main>;
}

// «حساب الخصم من تاريخ»: orders before this Baghdad day count in nobody's discount share (goal_settings).
function DiscountFrom({ onSaved }: { onSaved: () => void }) {
    const [saved, setSaved] = useState<string | null>(null);
    const [value, setValue] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        (supabase as any).from("goal_settings").select("discount_from").maybeSingle().then(({ data }: { data: { discount_from: string } | null }) => {
            if (data?.discount_from) { setSaved(data.discount_from); setValue(data.discount_from); }
        });
    }, []);
    const save = async () => {
        if (!value) { showError("حدد التاريخ", "اختار تاريخ بداية حساب الخصم."); return; }
        const ok = await showConfirm("حساب الخصم", `الخصومات من ${dmy(value)} وطالع بس تنحسب بنسبة الخصم وإلغاء المكافآت. اللي قبلها ما تنحسب على أحد.`, "حفظ");
        if (!ok) return;
        setBusy(true);
        const { data, error } = await rpc("goal_settings_set", { p_discount_from: value });
        setBusy(false);
        if (error) { showError("ما انحفظ", dbMessage(error)); return; }
        setSaved(data?.discount_from || value);
        showSuccess("انحفظ", `الخصم يُحسب من ${dmy(data?.discount_from || value)}.`);
        onSaved();
    };
    return (
        <section className="glass-card p-4 rounded-2xl flex flex-wrap items-center gap-3">
            <CalendarClock size={18} className="text-rose-500" />
            <label htmlFor="discount-from" className="text-sm font-bold">حساب الخصم من تاريخ</label>
            <input id="discount-from" type="date" value={value} onChange={e => setValue(e.target.value)} dir="ltr"
                className="px-3 py-2 rounded-xl bg-background border border-border text-sm tabular-nums" />
            {value && <span className="text-sm font-bold tabular-nums text-muted-foreground">يوم <bdi dir="ltr">{dmy(value)}</bdi></span>}
            <button type="button" onClick={save} disabled={busy || !value || value === saved}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                {busy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} حفظ</button>
            <p className="text-xs text-muted-foreground basis-full">الخصومات قبل هذا اليوم (بتوقيت بغداد) ما تنحسب بنسبة الخصم ولا تلغي المكافآت. عدد الأوامر والمبيعات تبقى على الشهر كامل.</p>
        </section>
    );
}
