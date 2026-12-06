"use client";

// «المهام العامة اليومية» (Abbas, 2026-12-06): a service and a daily count, e.g. 5 oil changes.
// Every seller of the branch (or of every branch) gets it in «مهامي» each day, and it counts
// itself from the work orders they record (refresh_my_sales_tasks, general_tasks).
import { useCallback, useEffect, useState } from "react";
import { ListTodo, Plus, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { SERVICE_GROUPS, SERVICE_LABEL } from "@/lib/serviceCatalog";
import { showConfirm, showError } from "@/lib/alerts";

type GeneralTask = { id: string; branch_id: string | null; service_key: string; label: string; daily_qty: number };
const errorText = (e: unknown) => String((e as { message?: string })?.message || e || "حدث خطأ غير معروف");

export default function GeneralTasks({ branchId, branchName, canEdit, isAdmin, employeeId }: {
    branchId: string; branchName: string; canEdit: boolean; isAdmin: boolean; employeeId: string | null;
}) {
    const [tasks, setTasks] = useState<GeneralTask[]>([]);
    const [form, setForm] = useState({ service_key: "engineOil", daily_qty: "", allBranches: false });
    const [saving, setSaving] = useState(false);

    const load = useCallback(async () => {
        if (!branchId) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- general_tasks is newer than the generated types
        const { data, error } = await (supabase as any).from("general_tasks").select("id,branch_id,service_key,label,daily_qty")
            .or(`branch_id.is.null,branch_id.eq.${branchId}`).order("created_at");
        if (error) return showError("تعذر تحميل المهام العامة", errorText(error));
        setTasks((data || []) as GeneralTask[]);
    }, [branchId]);
    useEffect(() => { load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads the list when the branch changes

    const add = async (event: React.FormEvent) => {
        event.preventDefault();
        const qty = Number(form.daily_qty);
        if (!qty || qty <= 0) return showError("تحقق من العدد", "اكتب عدداً أكبر من صفر.");
        setSaving(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).from("general_tasks").insert({
            branch_id: isAdmin && form.allBranches ? null : branchId, service_key: form.service_key,
            label: SERVICE_LABEL[form.service_key] || form.service_key, // no «تبديل»: أوكتان and سيراميك are added, not changed daily_qty: qty, created_by: employeeId,
        });
        setSaving(false);
        if (error) return showError("لم تتم الإضافة", errorText(error));
        setForm(f => ({ ...f, daily_qty: "" }));
        window.dispatchEvent(new Event("tasks-changed"));
        await load();
    };
    const remove = async (task: GeneralTask) => {
        if (!(await showConfirm("حذف المهمة العامة", `«${task.label}» تنشال من مهام الموظفين من اليوم.`, "حذف", true))) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).from("general_tasks").delete().eq("id", task.id);
        if (error) return showError("تعذر الحذف", errorText(error));
        window.dispatchEvent(new Event("tasks-changed"));
        await load();
    };

    const field = "input-field h-11";
    const labelCls = "block text-xs font-bold text-muted-foreground mb-1.5";
    // A branch account cannot remove a task set for every branch (the database refuses it too).
    const mayRemove = (t: GeneralTask) => canEdit && (isAdmin || t.branch_id !== null);

    return <section className="glass-card p-5 rounded-2xl space-y-4">
        <div className="flex items-start gap-3">
            <div className="w-10 h-10 shrink-0 rounded-xl bg-cyan-500/10 text-cyan-400 flex items-center justify-center"><ListTodo size={20} /></div>
            <div><h2 className="font-bold text-lg">المهام العامة اليومية</h2>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">كل موظف استقبال يلگاها بـ«مهامي» كل يوم (مثلاً 5 سيارات تبديل زيت)، وتنحسب لوحدها من أوامر العمل اللي يسجلها.</p></div>
        </div>
        {tasks.length === 0 ? <p className="text-sm text-muted-foreground">ماكو مهام عامة لـ{branchName || "هذا الفرع"}.</p>
            : <ul className="divide-y divide-border rounded-xl border border-border">{tasks.map(t => <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span><b>{Number(t.daily_qty).toLocaleString("en-US")} سيارة</b> — {t.label} <span className="text-xs text-muted-foreground mr-2">{t.branch_id ? branchName : "كل الفروع"} • يومياً لكل موظف</span></span>
                {mayRemove(t) && <button onClick={() => remove(t)} aria-label={`حذف ${t.label}`} className="text-muted-foreground hover:text-rose-400"><Trash2 size={15} /></button>}
            </li>)}</ul>}
        {canEdit && <form onSubmit={add} className="grid gap-3 items-end sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_9rem_auto_auto]">
            <label><span className={labelCls}>الخدمة</span><select className={field} value={form.service_key} onChange={e => setForm(f => ({ ...f, service_key: e.target.value }))}>
                {SERVICE_GROUPS.map(g => <optgroup key={g.title} label={g.title}>{g.items.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}</optgroup>)}</select></label>
            <label><span className={labelCls}>العدد باليوم</span><input type="number" min="1" step="1" className={field} placeholder="مثلاً 5" value={form.daily_qty} onChange={e => setForm(f => ({ ...f, daily_qty: e.target.value }))} /></label>
            {isAdmin ? <label className="h-11 flex items-center gap-2 text-sm whitespace-nowrap"><input type="checkbox" className="w-4 h-4 accent-rose-600" checked={form.allBranches} onChange={e => setForm(f => ({ ...f, allBranches: e.target.checked }))} />لكل الفروع</label> : <span />}
            <button disabled={saving} className="h-11 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60"><Plus size={16} />إضافة</button>
        </form>}
    </section>;
}
