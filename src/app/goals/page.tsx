"use client";

// «المهام الشهرية» (Owner and Admin; the per-service goals): pick a month → «توليد المهام» (drafts: last
// month's daily average × (1 + «نسبة الزيادة») = the daily task, × this month's working days = the
// month's target) → edit the goal, bonus and «إظهار المكافأة» → «نشر». «المتابعة»: every employee's
// month from goals_overview: actual against where they should be by today, discount, bonus due.
// Everything goes through the goals_* functions. Working days: every day (20261244).
// 20261245: «توليد المهام» makes branch tasks (scope 'branch'): one row per employee of the branch, all the same.
// Here they show once per branch: one line in the draft (its edits go to every row of the branch), and a
// «أهداف الفروع» card per branch in «المتابعة», out of each employee's card.
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, Loader2, Trash2, Undo2, RefreshCw, Save, Send, Sparkles, Store, Target } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { enNum, attendanceMissing, dbMessage, rpc } from "@/lib/attendance";
import { supabase } from "@/lib/supabase";
import { dec1, dmy, isBranchGoal, monthLabel, pctText, recentMonths, serviceName, thisMonth, type MonthTotal, type OverviewRow } from "@/lib/goals";
import { aheadText, BranchBadge, TwoLineProgress } from "@/components/goals/parts";

type Goal = OverviewRow["goals"][number];
/** daily: only branch lines; when changed, the month target becomes ceil(daily × days of the month). */
type Edit = { target: string; bonus: string; visible: boolean; daily?: string };
/** One line of the draft: an employee's own task, or a branch task with every employee's row under it. */
type Line = { key: string; g: Goal; row: OverviewRow; branch: boolean; members: { row: OverviewRow; g: Goal }[] };
const linesOf = (items: { row: OverviewRow; g: Goal }[]): Line[] => {
    const out: Line[] = [], byBranch = new Map<string, Line>();
    items.forEach(({ row, g }) => {
        if (!isBranchGoal(g)) { out.push({ key: g.id, g, row, branch: false, members: [{ row, g }] }); return; }
        const k = `${g.service_key}|${row.branch_id || ""}`;
        const l = byBranch.get(k);
        if (l) { l.members.push({ row, g }); return; }
        const nl: Line = { key: k, g, row, branch: true, members: [{ row, g }] };
        byBranch.set(k, nl); out.push(nl);
    });
    return out;
};
/** The status of a line: «منشور», «مسودة», or both when some rows of the branch are published. */
const statusOf = (l: Line) => {
    const d = l.members.filter(m => m.g.status === "draft").length;
    return d === 0 ? "published" : d === l.members.length ? "draft" : "mixed";
};
/** The quarter marks of a total recomputed on the client (same rule as goal_quarter_marks). */
const totalOf = (goals: Goal[], marks: MonthTotal["quarter_marks"] | undefined): MonthTotal => {
    const target = goals.reduce((n, g) => n + Number(g.target), 0);
    return {
        target, expected: Math.round(goals.reduce((n, g) => n + Number(g.expected ?? 0), 0) * 10) / 10,
        actual: goals.reduce((n, g) => n + Number(g.actual ?? g.achieved), 0),
        quarter_marks: (marks || []).map(m => ({ ...m, value: Math.ceil(target * m.pct / 100) })),
    };
};
// «موظف جديد» (goal from colleagues' average) and «جزء من الشهر» (joined inside the month).
function StaffMarks({ g }: { g: OverviewRow["goals"][number] }) {
    const share = g.month_share == null ? 1 : Number(g.month_share);
    if (!g.new_staff && share >= 1) return null;
    return <span className="inline-flex flex-wrap gap-1 ms-2 align-middle">
        {g.new_staff && <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/10 text-sky-500 border border-sky-500/30" title="المطلوب من معدل زملائه، بدون زيادة">موظف جديد</span>}
        {share < 1 && <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/10 text-violet-500 border border-violet-500/30" title={`المطلوب مصغّر لـ ${enNum(Math.round(share * 100))}% من الشهر`}>جزء من الشهر</span>}
    </span>;
}
const ROLE_AR: Record<string, string> = { Receptionist: "استقبال", Supervisor: "مشرف", BranchManager: "مدير فرع" };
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
    const [filter, setFilter] = useState("");
    const [excluded, setExcluded] = useState(0);
    useEffect(() => { if (new URLSearchParams(window.location.search).get("tab") === "track") setTab("track"); }, []); // eslint-disable-line react-hooks/set-state-in-effect -- ?tab=track from the dashboard card

    const load = useCallback(async () => {
        setBusy("load");
        const { data, error, status } = await rpc("goals_overview", { p_month: month });
        setBusy("");
        if (error) {
            if (attendanceMissing(error, status)) { setMissing(true); return; }
            showError("تعذّر تحميل المهام", dbMessage(error)); return;
        }
        setRows((data || []) as OverviewRow[]);
        setEdits({});
        const ex = await rpc("goals_excluded_count", { p_month: month });
        setExcluded(ex.error ? 0 : Number(ex.data) || 0);
    }, [month]);
    useEffect(() => { if (isManager) load(); }, [isManager, load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data

    const goals = useMemo(() => rows.flatMap(r => r.goals.map(g => ({ row: r, g }))), [rows]);
    const dirty = Object.keys(edits).length;
    const published = goals.some(x => x.g.status === "published");
    // Grouped by service: a heading per service (how many employees, «حذف المهمة كلها»), then its lines
    // (a branch task once per branch).
    const groups = useMemo(() => {
        const m = new Map<string, { key: string; title: string; items: typeof goals }>();
        goals.forEach(x => {
            const k = x.g.service_key;
            if (!m.has(k)) m.set(k, { key: k, title: x.g.title, items: [] });
            m.get(k)!.items.push(x);
        });
        return Array.from(m.values()).map(gr => ({ ...gr, lines: linesOf(gr.items) }))
            .sort((a, b) => serviceName(a.key, a.title).localeCompare(serviceName(b.key, b.title), "ar"));
    }, [goals]);
    const allLines = useMemo(() => groups.flatMap(gr => gr.lines), [groups]);
    const drafts = allLines.filter(l => statusOf(l) !== "published").length;
    // «المتابعة»: the branch tasks once per branch, from any of its employees' rows.
    const branchCards = useMemo(() => {
        const m = new Map<string, { id: string; name: string; staff: Set<string>; goals: Map<string, Goal>; marks?: MonthTotal["quarter_marks"] }>();
        rows.forEach(r => r.goals.filter(isBranchGoal).forEach(g => {
            const id = r.branch_id || "";
            if (!m.has(id)) m.set(id, { id, name: r.branch || "بدون فرع", staff: new Set(), goals: new Map(), marks: r.total?.quarter_marks });
            const c = m.get(id)!;
            c.staff.add(r.employee_id);
            if (!c.goals.has(g.service_key) || (c.goals.get(g.service_key)!.status === "draft" && g.status === "published")) c.goals.set(g.service_key, g);
        }));
        return Array.from(m.values()).map(c => ({ ...c, list: Array.from(c.goals.values()).sort((a, b) => serviceName(a.service_key, a.title).localeCompare(serviceName(b.service_key, b.title), "ar")) }))
            .sort((a, b) => a.name.localeCompare(b.name, "ar"));
    }, [rows]);
    const shown = filter ? groups.filter(gr => gr.key === filter) : groups;
    const editOf = (id: string, g: Goal): Edit =>
        edits[id] || { target: String(g.target), bonus: g.bonus_amount == null ? "" : String(g.bonus_amount), visible: !!g.bonus_visible,
                       daily: g.daily_target == null ? "" : String(Number(g.daily_target)) };
    const setEdit = (id: string, g: Goal, patch: Partial<Edit>) => setEdits(prev => ({ ...prev, [id]: { ...editOf(id, g), ...patch } }));
    const goalById = useMemo(() => new Map(goals.map(x => [x.g.id, x.g])), [goals]);

    // A branch line's daily figure counts only when it changed (the server then sets the month target from it).
    const dailyChangeOf = (id: string, e: Edit) => {
        const g = goalById.get(id), d = Number(e.daily);
        return !!g && isBranchGoal(g) && e.daily !== undefined && e.daily !== "" && d !== Number(g.daily_target) ? d : null;
    };
    // 0 in the target (month or daily): goals_update archives the task (20261246), the whole branch for a branch task.
    const isZero = (id: string, e: Edit) => (e.target.trim() !== "" && Number(e.target) === 0) || dailyChangeOf(id, e) === 0;
    const saveAll = async (): Promise<boolean> => {
        if (!dirty) return true;
        if (Object.values(edits).some(e => e.target.trim() === "")) { showError("تحقق من القيم", "اكتب «المطلوب» (0 يحذف المهمة)."); return false; }
        const zeros = Object.entries(edits).filter(([id, e]) => isZero(id, e));
        if (zeros.length) {
            const ok = await showConfirm("هدف صفر", `${enNum(zeros.length)} مهمة هدفها 0، وتنحذف. مهمة الفرع تنحذف من كل موظفين الفرع.`, "حفظ");
            if (!ok) return false;
        }
        setBusy("save");
        for (const [id, e] of Object.entries(edits)) {
            const zero = isZero(id, e);
            const t = zero ? 0 : Number(e.target), b = e.bonus.trim() === "" ? null : Number(e.bonus.replace(/,/g, ""));
            if (!(t >= 0) || (b != null && !(b >= 0))) { setBusy(""); showError("تحقق من القيم", "المطلوب 0 أو أكثر (0 يحذف المهمة)، والمكافأة رقم موجب أو فارغ."); return false; }
            const d = zero ? null : dailyChangeOf(id, e);
            if (d != null && !(d >= 0)) { setBusy(""); showError("تحقق من القيم", "اليومي لازم يكون 0 أو أكثر."); return false; }
            const { error } = await rpc("goals_update", { p_target_id: id, p_target_value: t, p_bonus_amount: b, p_bonus_visible: e.visible,
                                                          ...(d != null ? { p_daily_target: d } : {}) });
            if (error) { setBusy(""); showError("ما انحفظ", dbMessage(error)); return false; }
        }
        setBusy("");
        return true;
    };
    const generate = async () => {
        const ok = await showConfirm("توليد المهام", `يحسب أهداف الفروع لـ ${monthLabel(month)}: مبيعات الفرع بالشهر الماضي ÷ أيام الأساس × (1 + نسبة زيادة الفرع) = الهدف اليومي، × أيام الشهر = الهدف الشهري، ونفس الهدف لكل موظفين الفرع. المسودات تتحدث، والخدمات المحذوفة ما ترجع، والمنشورة ما تتغير.`, "توليد");
        if (!ok) return;
        if (!(await saveAll())) return;
        setBusy("generate");
        const { data, error } = await rpc("goals_generate", { p_month: month });
        setBusy("");
        if (error) { showError("ما تولدت المهام", dbMessage(error)); return; }
        showSuccess("تولدت المهام", `${data?.workdays ? `أيام الشهر ${enNum(data.workdays)}. ` : ""}${data?.branches != null ? `فروع ${enNum(data.branches)}، موظفين ${enNum(data.staff || 0)}. ` : ""}صفوف جديدة ${enNum(data?.created || 0)}، محدّثة ${enNum(data?.updated || 0)}، منشورة بقت ${enNum(data?.published_kept || 0)}، محذوفة ${enNum(data?.removed_drafts || 0)}${data?.new_staff ? `، موظفين جدد ${enNum(data.new_staff)}` : ""}`);
        load();
    };
    // Delete from the draft: the line (or the service for everyone) goes, and «توليد المهام» leaves it out.
    const dropLocal = (ids: Set<string>) => {
        setRows(prev => prev.map(r => ({ ...r, goals: r.goals.filter(g => !ids.has(g.id)) })));
        setEdits(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !ids.has(id))));
    };
    const deleteLine = async (l: Line) => {
        const draft = l.members.filter(m => m.g.status === "draft");
        const rep = draft[0]?.g;
        if (!rep) return;
        const who = l.branch ? `مسودة فرع ${l.row.branch || ""} (${enNum(draft.length)} موظف)` : `مسودة ${l.row.name}`;
        const ok = await showConfirm("حذف من المسودة", `حذف «${serviceName(rep.service_key, rep.title)}» من ${who}؟`, "حذف");
        if (!ok) return;
        const { error } = await rpc("goals_delete_draft", { p_target_id: rep.id });
        if (error) { showError("ما انحذفت", dbMessage(error)); return; }
        dropLocal(new Set(draft.map(m => m.g.id))); setExcluded(n => n + draft.length);
    };
    // Any line, published too: goals_archive (20261246) archives it, for every employee of the branch on a branch task.
    // A line that is all draft keeps «حذف من المسودة» above (it also keeps «توليد المهام» from bringing it back).
    const archiveLine = async (l: Line) => {
        const name = serviceName(l.g.service_key, l.g.title);
        const ok = await showConfirm(`حذف «${name}»`, l.branch ? "تنحذف هالمهمة من كل موظفين الفرع." : `تنحذف هالمهمة من ${l.row.name}.`, "حذف");
        if (!ok) return;
        setBusy("save");
        const { data, error } = await rpc("goals_archive", { p_target_id: l.g.id });
        setBusy("");
        if (error) { showError("ما انحذفت", dbMessage(error)); return; }
        showSuccess("انحذفت", `${enNum(Number(data) || 0)} صف.`);
        load();
    };
    const deleteService = async (key: string, title: string, ids: string[]) => {
        const ok = await showConfirm("حذف المهمة كلها", `حذف «${serviceName(key, title)}» من كل المسودة (${enNum(ids.length)} صف)؟`, "حذف");
        if (!ok) return;
        const { error } = await rpc("goals_delete_service_drafts", { p_month: month, p_service_key: key });
        if (error) { showError("ما انحذفت", dbMessage(error)); return; }
        dropLocal(new Set(ids)); setExcluded(n => n + 1);
        if (filter === key) setFilter("");
    };
    const restore = async () => {
        const ok = await showConfirm("إرجاع المحذوفات", `يرجّع الخدمات المحذوفة من مسودة ${monthLabel(month)}. ترجع لمن تضغط «توليد المهام».`, "إرجاع");
        if (!ok) return;
        const { data, error } = await rpc("goals_restore_excluded", { p_month: month });
        if (error) { showError("ما رجعت", dbMessage(error)); return; }
        setExcluded(0);
        showSuccess("رجعت", `${enNum(Number(data) || 0)} محذوف. اضغط «توليد المهام» حتى تنضاف للمسودة.`);
    };
    const save = async () => { if (await saveAll()) { showSuccess("انحفظ", "انحفظت التعديلات."); load(); } };
    const publish = async () => {
        const ok = await showConfirm("نشر المهام", `ينشر ${enNum(drafts)} مهمة لـ ${monthLabel(month)}، ويشوفها الموظفين بـ«مهامي» و«أهدافي».`, "نشر");
        if (!ok) return;
        if (!(await saveAll())) return;
        setBusy("publish");
        const { data, error } = await rpc("goals_publish", { p_month: month });
        setBusy("");
        if (error) { showError("ما انتشرت", dbMessage(error)); return; }
        showSuccess("انتشرت", `${enNum(Number(data) || 0)} مهمة.`);
        load();
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;

    const months = Array.from(new Set([nextMonth(), ...recentMonths(12)]));
    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-6xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Target size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">المهام الشهرية</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "المهام الشهرية مو مفعّلة على القاعدة بعد." : `${enNum(allLines.length)} مهمة · ${enNum(drafts)} مسودة`}</p></div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <select value={month} onChange={e => setMonth(e.target.value)} className="px-3 py-2 rounded-xl bg-card border border-border text-base">
                    {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
                </select>
                <button type="button" onClick={load} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث"><RefreshCw size={16} /></button>
            </div>
        </header>

        {!missing && <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <DiscountFrom onSaved={load} />
                <GrowthPct />
                <BranchGrowth />
            </div>
            <div className="flex gap-2">
                {([["plan", "المسودة والمكافآت"], ["track", "المتابعة"]] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setTab(k)}
                        className={`px-4 py-2 rounded-xl text-sm font-bold border ${tab === k ? "bg-rose-600 text-white border-rose-600" : "bg-card text-foreground border-border"}`}>{l}</button>
                ))}
            </div>

            {busy === "load" ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div> : tab === "plan" ? <>
                <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={generate} disabled={busy !== ""} className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        {busy === "generate" ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />} توليد المهام</button>
                    <button type="button" onClick={save} disabled={busy !== "" || !dirty} className="px-4 py-2.5 rounded-xl bg-muted border border-border text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        {busy === "save" ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} حفظ التعديلات {dirty ? `(${enNum(dirty)})` : ""}</button>
                    <button type="button" onClick={publish} disabled={busy !== "" || !drafts} className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        {busy === "publish" ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} نشر {drafts ? `(${enNum(drafts)})` : ""}</button>
                    <button type="button" onClick={restore} disabled={busy !== "" || !excluded} className="px-4 py-2.5 rounded-xl bg-muted border border-border text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        <Undo2 size={16} /> إرجاع المحذوفات {excluded ? `(${enNum(excluded)})` : ""}</button>
                    {groups.length > 1 && <select value={filter} onChange={e => setFilter(e.target.value)} className="px-3 py-2 rounded-xl bg-card border border-border text-sm ms-auto" aria-label="الخدمة">
                        <option value="">كل الخدمات ({enNum(groups.length)})</option>
                        {groups.map(gr => <option key={gr.key} value={gr.key}>{serviceName(gr.key, gr.title)} ({enNum(gr.lines.length)})</option>)}
                    </select>}
                </div>
                {published && drafts > 0 && (
                    <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/40 flex flex-wrap items-center justify-between gap-3">
                        <p className="flex items-center gap-2 text-sm font-bold text-amber-500"><AlertTriangle size={18} /> اكو مهام جديدة ما منشورة ({enNum(drafts)})</p>
                        <button type="button" onClick={publish} disabled={busy !== ""} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                            {busy === "publish" ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} نشر</button>
                    </div>
                )}
                <section className="glass-card rounded-2xl overflow-x-auto">
                    {goals.length === 0 ? <p className="p-6 text-sm text-muted-foreground">ماكو مهام لهذا الشهر. اضغط «توليد المهام».</p> : (
                        <table className="w-full text-sm">
                            <thead><tr className="text-muted-foreground text-xs border-b border-border">
                                <th className="p-3 text-right">الموظف / الفرع</th><th className="p-3 text-right" title="المعدل اليومي بالشهر الماضي">المعدل</th><th className="p-3 text-right" title="الهدف اليومي">اليومي</th>
                                <th className="p-3 text-right">المطلوب</th><th className="p-3 text-right">المكافأة (د.ع)</th><th className="p-3 text-right">إظهار المكافأة</th><th className="p-3 text-right">الحالة</th><th className="p-3" />
                            </tr></thead>
                            {shown.map(gr => {
                                const draftIds = gr.items.filter(x => x.g.status === "draft").map(x => x.g.id);
                                const branches = gr.lines.filter(l => l.branch).length, own = gr.lines.length - branches;
                                return <tbody key={gr.key}>
                                    <tr className="bg-muted/40 border-b border-border">
                                        <td colSpan={8} className="p-3">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <p className="font-bold text-foreground">{serviceName(gr.key, gr.title)} <span className="text-xs font-normal text-muted-foreground">{branches ? ` · ${enNum(branches)} فرع` : ""}{own ? ` · ${enNum(own)} موظف` : ""}</span></p>
                                                {draftIds.length > 0 && <button type="button" onClick={() => deleteService(gr.key, gr.title, draftIds)} disabled={busy !== ""}
                                                    className="px-3 py-1.5 rounded-lg text-xs font-bold text-rose-500 border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 flex items-center gap-1 disabled:opacity-50"><Trash2 size={13} /> حذف المهمة كلها</button>}
                                            </div>
                                        </td>
                                    </tr>
                                    {gr.lines.map(l => {
                                        const { g, row } = l, e = editOf(g.id, g), st = statusOf(l);
                                        const dailyEdited = l.branch && edits[g.id] && e.daily !== undefined && e.daily !== "" && Number(e.daily) !== Number(g.daily_target);
                                        return (
                                            <tr key={l.key} className={`border-b border-border/50 ${edits[g.id] ? "bg-blue-500/5" : ""}`}>
                                                <td className="p-3">{l.branch
                                                    ? <><p className="font-bold flex flex-wrap items-center gap-2">{row.branch || "بدون فرع"}<BranchBadge scope="branch" /></p>
                                                        <p className="text-[11px] text-muted-foreground" title={l.members.map(m => m.row.name).join("، ")}>{enNum(l.members.length)} موظف بنفس الهدف</p></>
                                                    : <><p className="font-bold">{row.name}<StaffMarks g={g} /></p><p className="text-[11px] text-muted-foreground">{ROLE_AR[row.role] || row.role}{row.branch ? ` · ${row.branch}` : ""}</p></>}</td>
                                                <td className="p-3 tabular-nums">{g.base_avg == null ? "—" : Number(g.base_avg).toFixed(2)}</td>
                                                <td className="p-3 tabular-nums font-bold">{l.branch
                                                    ? <input inputMode="decimal" value={e.daily ?? ""} aria-label="الهدف اليومي للفرع" onChange={ev => setEdit(g.id, g, { daily: ev.target.value.replace(/[^\d.]/g, "") })} className={`${inputCls} w-20`} />
                                                    : g.daily_target == null ? "—" : dec1(g.daily_target)}</td>
                                                <td className="p-3"><input inputMode="numeric" value={e.target} disabled={!!dailyEdited} title={dailyEdited ? "ينحسب من اليومي × أيام الشهر" : undefined}
                                                    onChange={ev => setEdit(g.id, g, { target: ev.target.value.replace(/[^\d]/g, ""), daily: l.branch ? String(Number(g.daily_target ?? 0)) : undefined })} className={`${inputCls} disabled:opacity-50`} /></td>
                                                <td className="p-3"><input inputMode="numeric" value={e.bonus} placeholder="—" onChange={ev => setEdit(g.id, g, { bonus: ev.target.value.replace(/[^\d]/g, "") })} className={`${inputCls} w-28`} /></td>
                                                <td className="p-3"><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={e.visible} onChange={ev => setEdit(g.id, g, { visible: ev.target.checked })} className="w-4 h-4 accent-emerald-500" />{e.visible ? "يشوفها" : "«؟»"}</label></td>
                                                <td className="p-3">{st === "published"
                                                    ? <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/30">منشور</span>
                                                    : <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/10 text-amber-500 border border-amber-500/30">{st === "mixed" ? "مسودة لبعضهم" : "مسودة"}</span>}</td>
                                                <td className="p-3 text-left">{st === "draft" ? <button type="button" onClick={() => deleteLine(l)} disabled={busy !== ""} title="حذف من المسودة" aria-label={`حذف ${serviceName(g.service_key, g.title)} من مسودة ${l.branch ? `فرع ${row.branch || ""}` : row.name}`}
                                                    className="p-1.5 rounded-lg text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10 disabled:opacity-50"><Trash2 size={15} /></button>
                                                    : <button type="button" onClick={() => archiveLine(l)} disabled={busy !== ""} title="حذف المهمة" aria-label={`حذف ${serviceName(g.service_key, g.title)} ${l.branch ? `من كل موظفين فرع ${row.branch || ""}` : `من ${row.name}`}`}
                                                    className="p-1.5 rounded-lg text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10 disabled:opacity-50"><Trash2 size={15} /></button>}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>;
                            })}
                        </table>
                    )}
                </section>
                <p className="text-xs text-muted-foreground">«هدف الفرع»: ينحسب على كل مبيعات الفرع، وكل موظفين الفرع (استقبال، مشرف، مدير فرع) يشوفون نفس الهدف ونفس الرقم. «المعدل» = مبيعات الفرع بالشهر الماضي ÷ أيام الأساس. أيام الأساس تبدي من أول يوم بيه مبيعات للفرع (الفرع القديم: الشهر كامل). «اليومي» = المعدل × (1 + نسبة زيادة الفرع)، مقرّب لمرتبة عشرية. «المطلوب» = اليومي × أيام الشهر مقرّب للأعلى (أقل شي 1). كل أيام الشهر أيام شغل، الجمعة وياها. الخدمة اللي ما انباع منها بالفرع الشهر الماضي ما إلها هدف. «المطلوب» أو «اليومي» = 0 يحذف المهمة (مهمة الفرع من كل موظفينه)، وزر الحذف يشتغل حتى على المنشورة. تعديل «اليومي» يعيد حساب «المطلوب»، وتعديل «المطلوب» يعيد حساب «اليومي»، والتعديل يمشي على كل صفوف الفرع. «حذف» يشيل الخدمة من مسودة الفرع وما ترجع بإعادة التوليد إلا بـ«إرجاع المحذوفات». المكافأة ما توصل للموظف إلا إذا علّمت «إظهار المكافأة».</p>
            </> : (
                <section className="space-y-3">
                    {branchCards.length > 0 && <>
                        <h2 className="font-bold text-foreground flex items-center gap-2 pt-1"><Store size={18} className="text-sky-500" />أهداف الفروع</h2>
                        {branchCards.map(c => {
                            const t = totalOf(c.list, c.marks);
                            return <div key={c.id} className="glass-card p-4 rounded-2xl space-y-3 border border-sky-500/30">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <div><p className="font-bold flex items-center gap-2">{c.name}<BranchBadge scope="branch" /></p><p className="text-xs text-muted-foreground">{enNum(c.staff.size)} موظف يشوفون نفس الرقم</p></div>
                                </div>
                                {t.target > 0 && <EmployeeTotal t={t} />}
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">{c.list.map(g => <GoalTile key={g.id} g={g} />)}</div>
                            </div>;
                        })}
                        <h2 className="font-bold text-foreground pt-2">الموظفين</h2>
                    </>}
                    {rows.length === 0 && <p className="glass-card p-6 rounded-2xl text-sm text-muted-foreground">ماكو موظفين بهذا الشهر.</p>}
                    {rows.map(r => {
                        const own = r.goals.filter(g => !isBranchGoal(g)), inBranch = r.goals.length - own.length;
                        const total = inBranch ? totalOf(own, r.total?.quarter_marks) : r.total;
                        return (
                            <div key={r.employee_id} className="glass-card p-4 rounded-2xl space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <div><p className="font-bold">{r.name}</p><p className="text-xs text-muted-foreground">{ROLE_AR[r.role] || r.role}{r.branch ? ` · ${r.branch}` : ""} · {enNum(r.orders)} أمر</p></div>
                                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                                        <span className="px-2 py-1 rounded-lg border bg-muted/40 text-foreground border-border">
                                            الخصم <bdi dir="ltr">{pctText(r.discount_pct)}</bdi></span>
                                        <span className="px-2 py-1 rounded-lg bg-amber-500/10 text-amber-500 border border-amber-500/30">المستحق {enNum(r.bonus_due)} د.ع</span>
                                    </div>
                                </div>
                                {total && total.target > 0 && <EmployeeTotal t={total} />}
                                {inBranch > 0 && <p className="text-xs text-sky-500 flex items-center gap-1"><Store size={13} />عنده {enNum(inBranch)} هدف فرع (فوق بـ«أهداف الفروع»)</p>}
                                {own.length === 0 ? (inBranch ? null : <p className="text-xs text-muted-foreground">ماكو مهام.</p>) : (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                        {own.map(g => <GoalTile key={g.id} g={g} />)}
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
        const ok = await showConfirm("حساب الخصم", `الخصومات من ${dmy(value)} وطالع بس تنحسب بنسبة الخصم. اللي قبلها ما تنحسب على أحد.`, "حفظ");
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
            <p className="text-xs text-muted-foreground basis-full">الخصومات قبل هذا اليوم (بتوقيت بغداد) ما تنحسب بنسبة الخصم. عدد الأوامر والمبيعات تبقى على الشهر كامل.</p>
        </section>
    );
}

// One task in «المتابعة»: done / target, the two-layer bar, the daily figure and the bonus.
function GoalTile({ g }: { g: Goal }) {
    return <div className={`p-3 rounded-xl border ${g.reached ? "border-emerald-500/40 bg-emerald-500/5" : "border-border bg-background/40"}`}>
        <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-bold">{serviceName(g.service_key, g.title)}<StaffMarks g={g} /></span>
            {g.status === "draft" ? <span className="text-[10px] text-amber-500">مسودة</span> : g.reached ? <CheckCircle2 size={14} className="text-emerald-500" /> : null}
        </div>
        <p className="text-sm mt-1">{enNum(g.achieved)} / {enNum(g.target)} <span className="text-xs text-muted-foreground">({enNum(Math.round(g.pct))}%)</span></p>
        {g.expected != null
            ? <div className="mt-1.5"><TwoLineProgress target={g.target} expected={Number(g.expected)} actual={Number(g.actual ?? g.achieved)} /><p className="text-[11px] text-muted-foreground">المفروض لحد اليوم <bdi dir="ltr" className="tabular-nums">{dec1(g.expected)}</bdi>{g.daily_target != null && <> · اليومي <bdi dir="ltr" className="tabular-nums">{dec1(g.daily_target)}</bdi></>}</p></div>
            : <div className="h-1.5 mt-1.5 rounded-full bg-muted overflow-hidden" dir="ltr"><div className={`h-full ${g.reached ? "bg-emerald-500" : "bg-rose-500"}`} style={{ width: `${Math.min(100, g.pct)}%` }} /></div>}
        <p className="text-[11px] text-muted-foreground mt-1">المكافأة: {g.bonus_amount == null ? "غير محددة" : `${enNum(g.bonus_amount)} د.ع`}{g.bonus_visible ? " (ظاهرة)" : " (مخفية)"}</p>
    </div>;
}

// All of an employee's services together in «المتابعة»: actual against where they should be by today.
function EmployeeTotal({ t }: { t: NonNullable<OverviewRow["total"]> }) {
    const a = aheadText(t.actual, t.expected);
    return <div className="p-3 rounded-xl bg-muted/30 border border-border space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold">المجموع <bdi dir="ltr" className="tabular-nums">{enNum(t.actual)} / {enNum(t.target)}</bdi> · المفروض لحد اليوم <bdi dir="ltr" className="tabular-nums">{dec1(t.expected)}</bdi></span>
            <span className={`font-bold ${a.tone}`}>{a.text.replace("أنت ", "")}</span>
        </div>
        <TwoLineProgress target={t.target} expected={t.expected} actual={t.actual} marks={t.quarter_marks} />
    </div>;
}

// «نسبة الزيادة %» (goal_settings.growth_pct): the daily task = last month's daily average × (1 + this).
// It counts at the next «توليد المهام»; published tasks stay as they are.
function GrowthPct() {
    const [saved, setSaved] = useState<number | null>(null);
    const [value, setValue] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        (supabase as any).from("goal_settings").select("growth_pct").maybeSingle().then(({ data }: { data: { growth_pct: number } | null }) => {
            if (data?.growth_pct != null) { setSaved(Number(data.growth_pct)); setValue(String(Number(data.growth_pct))); }
        });
    }, []);
    const n = Number(value);
    const valid = value !== "" && n >= 0 && n <= 500;
    const save = async () => {
        if (!valid) { showError("تحقق من النسبة", "النسبة من 0 إلى 500."); return; }
        const ok = await showConfirm("نسبة الزيادة", `المهمة اليومية = المعدل اليومي بالشهر الماضي × ${dec1(1 + n / 100)}. تنحسب من «توليد المهام» الجاي، والمنشور ما يتغير.`, "حفظ");
        if (!ok) return;
        setBusy(true);
        const { data, error } = await rpc("goal_settings_set", { p_growth_pct: n });
        setBusy(false);
        if (error) { showError("ما انحفظ", dbMessage(error)); return; }
        const v = Number(data?.growth_pct ?? n);
        setSaved(v); setValue(String(v));
        showSuccess("انحفظ", `نسبة الزيادة ${dec1(v)}%.`);
    };
    return (
        <section className="glass-card p-4 rounded-2xl flex flex-wrap items-center gap-3">
            <Sparkles size={18} className="text-rose-500" />
            <label htmlFor="growth-pct" className="text-sm font-bold">نسبة الزيادة %</label>
            <input id="growth-pct" inputMode="decimal" value={value} onChange={e => setValue(e.target.value.replace(/[^\d.]/g, ""))} dir="ltr"
                className={`${inputCls} w-20`} />
            <button type="button" onClick={save} disabled={busy || !valid || n === saved}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                {busy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} حفظ</button>
            <p className="text-xs text-muted-foreground basis-full">النسبة العامة: لكل فرع ما إله نسبة خاصة. الهدف اليومي = المعدل اليومي بالشهر الماضي × (1 + النسبة). مثلاً 20 باليوم بنسبة 25% تصير 25. تنحسب بـ«توليد المهام» الجاي.</p>
        </section>
    );
}

type BranchGrowthRow = { branch_id: string; branch: string; growth_pct: number; own: boolean };
// «نسبة الزيادة لكل فرع» (goal_branch_growth, 20261245): empty = the general one. Hidden until the database has it.
function BranchGrowth() {
    const [list, setList] = useState<BranchGrowthRow[] | null>(null);
    const [values, setValues] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState("");
    const load = useCallback(async () => {
        const { data, error } = await rpc("goal_branch_growth_list", {});
        if (error) { setList(null); return; }
        const l = (data || []) as BranchGrowthRow[];
        setList(l);
        setValues(Object.fromEntries(l.map(b => [b.branch_id, b.own ? String(Number(b.growth_pct)) : ""])));
    }, []);
    useEffect(() => { load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data
    if (!list || list.length === 0) return null;
    const save = async (b: BranchGrowthRow) => {
        const v = (values[b.branch_id] ?? "").trim(), n = Number(v);
        if (v !== "" && !(n >= 0 && n <= 500)) { showError("تحقق من النسبة", "النسبة من 0 إلى 500، أو فارغة للنسبة العامة."); return; }
        setBusy(b.branch_id);
        const { error } = await rpc("goal_branch_growth_set", { p_branch_id: b.branch_id, p_growth_pct: v === "" ? null : n });
        setBusy("");
        if (error) { showError("ما انحفظ", dbMessage(error)); return; }
        showSuccess("انحفظ", v === "" ? `فرع ${b.branch} رجع للنسبة العامة.` : `نسبة زيادة فرع ${b.branch} ${dec1(n)}%.`);
        load();
    };
    return (
        <section className="glass-card p-4 rounded-2xl space-y-3 lg:col-span-2">
            <p className="flex items-center gap-2 text-sm font-bold"><Store size={18} className="text-sky-500" />نسبة الزيادة لكل فرع %</p>
            <div className="flex flex-wrap gap-3">
                {list.map(b => {
                    const v = values[b.branch_id] ?? "", changed = v !== (b.own ? String(Number(b.growth_pct)) : "");
                    return <div key={b.branch_id} className="flex items-center gap-2 p-2 rounded-xl bg-muted/30 border border-border">
                        <label htmlFor={`bg-${b.branch_id}`} className="text-sm font-bold">{b.branch}</label>
                        <input id={`bg-${b.branch_id}`} inputMode="decimal" value={v} placeholder={dec1(b.growth_pct)} dir="ltr"
                            onChange={e => setValues(p => ({ ...p, [b.branch_id]: e.target.value.replace(/[^\d.]/g, "") }))} className={`${inputCls} w-20`} />
                        <button type="button" onClick={() => save(b)} disabled={busy !== "" || !changed} aria-label={`حفظ نسبة ${b.branch}`}
                            className="p-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-40">
                            {busy === b.branch_id ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}</button>
                    </div>;
                })}
            </div>
            <p className="text-xs text-muted-foreground">الفارغ ياخذ النسبة العامة. تنحسب بـ«توليد المهام» الجاي، والمنشور ما يتغير.</p>
        </section>
    );
}
