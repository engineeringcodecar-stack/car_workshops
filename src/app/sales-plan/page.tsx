"use client";

import MonthPicker, { monthName } from "@/components/MonthPicker";
import { SERVICE_GROUPS, SERVICE_LABEL } from "@/lib/serviceCatalog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Target, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { fetchAllPaged } from "@/lib/paged";
import { useAuth } from "@/lib/AuthProvider";
import { useCan } from "@/lib/useCan";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import GeneralTasks from "./GeneralTasks";
import { matchesWords, searchWords } from "@/lib/textMatch";

type Plan = { id: string; branch_id: string; month: string; target_amount: number | null; notes: string | null };
type Item = { id: string; kind: "service" | "product"; service_key: string | null; inventory_id: string | null; label: string; unit: string; target_qty: number };
type Progress = { item_id: string | null; employee_id: string | null; sold: number };
type MonthRow = { month: string; orders: number; sales: number; amount: number | null; oil_changes: number };
type StaffRow = { id: string; name: string; role: string; permission_reception: boolean | null; allowed_pages: string[] | null };
// Same rule as sells_at_reception() in the database: Receptionists, and Supervisors with the reception page.
const worksReception = (e: StaffRow) => e.role === "Receptionist" || (e.role === "Supervisor" && (Array.isArray(e.allowed_pages) ? e.allowed_pages.includes("reception") : !!e.permission_reception));

// Work-order services that can carry a monthly target (cars that got the service).
// One list of services with reception (src/lib/serviceCatalog.ts), so a target counts what the order records.
const errorText = (e: any) => String(e?.message || e || "حدث خطأ غير معروف");
const fmt = (n: number) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

export default function SalesPlanPage() {
    const { employeeRole, employeeBranchId, employeeId, loading: authLoading } = useAuth();
    const isAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const can = useCan();
    const canView = isAdmin || employeeRole === "Supervisor" || employeeRole === "BranchManager";
    const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
    const [branchId, setBranchId] = useState("");
    const [month, setMonth] = useState(thisMonth());
    const [plan, setPlan] = useState<Plan | null>(null);
    const [items, setItems] = useState<Item[]>([]);
    const [progress, setProgress] = useState<Progress[]>([]);
    const [staff, setStaff] = useState<{ id: string; name: string }[]>([]);
    const [history, setHistory] = useState<MonthRow[]>([]);
    const [stock, setStock] = useState<{ id: string; name: string; base_unit: string | null }[]>([]);
    const [loading, setLoading] = useState(true);
    const [amountDraft, setAmountDraft] = useState("");
    const [form, setForm] = useState({ kind: "service" as "service" | "product", service_key: "engineOil", inventory_id: "", target_qty: "", unit: "سيارة" });
    const [stockSearch, setStockSearch] = useState("");
    // Owner/Admin edit every branch's plan; a branch manager edits their own branch's plan.
    // Own branch only, by permission (الصلاحيات ← خطة المبيعات); the database checks the same.
    const canEdit = isAdmin || (can("sales_plan.edit") && !!employeeBranchId && branchId === employeeBranchId);

    useEffect(() => {
        if (authLoading || !canView) return;
        supabase.from("branches").select("id,name").order("name").then(({ data }) => {
            const list = (data || []) as { id: string; name: string }[];
            setBranches(list);
            setBranchId(b => b || (employeeBranchId && list.some(x => x.id === employeeBranchId) ? employeeBranchId : list[0]?.id || ""));
        });
    }, [authLoading, canView, employeeBranchId]);

    const load = useCallback(async () => {
        if (!branchId) return;
        setLoading(true);
        try {
            const monthDate = `${month}-01`;
            const [planRow, staffRows, stockRows] = await Promise.all([
                (supabase as any).from("sales_plans").select("id,branch_id,month,target_amount,notes").eq("branch_id", branchId).eq("month", monthDate).maybeSingle(),
                (supabase as any).from("employees").select("id,name,role,permission_reception,allowed_pages").eq("branch_id", branchId).is("archived_at", null).in("role", ["Receptionist", "Supervisor"]).order("name"),
                canEdit ? fetchAllPaged((from, to) => (supabase as any).from("inventory").select("id,name,base_unit").eq("branch_id", branchId).order("name").order("id").range(from, to)).then(data => ({ data })) : Promise.resolve({ data: [] }),
            ]);
            if (planRow.error) throw planRow.error;
            const p = planRow.data as Plan | null;
            setPlan(p); setAmountDraft(p?.target_amount != null ? String(p.target_amount) : "");
            setStaff(((staffRows.data || []) as StaffRow[]).filter(worksReception).map(e => ({ id: e.id, name: e.name })));
            const hist = await (supabase as any).rpc("branch_monthly_sales", { p_branch: branchId });
            setHistory(hist.error ? [] : (hist.data || []) as MonthRow[]);
            setStock((stockRows.data || []) as { id: string; name: string; base_unit: string | null }[]);
            if (p) {
                const [itemRows, prog] = await Promise.all([
                    (supabase as any).from("sales_plan_items").select("id,kind,service_key,inventory_id,label,unit,target_qty").eq("plan_id", p.id).order("created_at"),
                    (supabase as any).rpc("sales_plan_progress", { p_plan: p.id }),
                ]);
                if (itemRows.error) throw itemRows.error;
                if (prog.error) throw prog.error;
                setItems((itemRows.data || []) as Item[]); setProgress((prog.data || []) as Progress[]);
            } else { setItems([]); setProgress([]); }
        } catch (e) { showError("تعذر تحميل الخطة", errorText(e)); }
        finally { setLoading(false); }
    }, [branchId, month, canEdit]);
    useEffect(() => { load(); }, [load]);

    const soldOf = (itemId: string | null, employeeId: string | null) => Number(progress.find(p => p.item_id === itemId && p.employee_id === employeeId)?.sold || 0);
    const monthInfo = useMemo(() => {
        const [y, m] = month.split("-").map(Number);
        const days = new Date(y, m, 0).getDate();
        const now = new Date();
        const isCurrent = now.getFullYear() === y && now.getMonth() + 1 === m;
        const passed = isCurrent ? now.getDate() : (new Date(y, m - 1, 1) < now ? days : 0);
        return { days, passed, expected: days ? passed / days : 0 };
    }, [month]);

    const savePlan = async () => {
        const amount = amountDraft.trim() === "" ? null : Number(amountDraft.replace(/,/g, ""));
        if (amount != null && (!Number.isFinite(amount) || amount < 0)) return showError("تحقق من المبلغ", "أدخل مبلغاً صحيحاً.");
        const { error } = plan
            ? await (supabase as any).from("sales_plans").update({ target_amount: amount }).eq("id", plan.id)
            : await (supabase as any).from("sales_plans").insert({ branch_id: branchId, month: `${month}-01`, target_amount: amount });
        if (error) return showError("لم يتم حفظ الخطة", errorText(error));
        showSuccess("تم الحفظ", plan ? "تم تحديث هدف المبيعات." : "تم إنشاء خطة الشهر.");
        await load();
    };
    const addItem = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!plan) return;
        const qty = Number(form.target_qty);
        if (!qty || qty <= 0) return showError("تحقق من الهدف", "أدخل عدداً أكبر من صفر.");
        const product = stock.find(s => s.id === form.inventory_id);
        if (form.kind === "product" && !product) return showError("اختر المادة", "اختر مادة من مخزن الفرع.");
        const row = form.kind === "service"
            ? { plan_id: plan.id, kind: "service", service_key: form.service_key, label: SERVICE_LABEL[form.service_key] || form.service_key, unit: form.unit.trim() || "سيارة", target_qty: qty }
            : { plan_id: plan.id, kind: "product", inventory_id: product!.id, label: product!.name, unit: form.unit.trim() || product!.base_unit || "قطعة", target_qty: qty };
        const { error } = await (supabase as any).from("sales_plan_items").insert(row);
        if (error) return showError("لم تتم الإضافة", errorText(error));
        setForm(f => ({ ...f, target_qty: "", inventory_id: "" })); setStockSearch("");
        await load();
    };
    const removeItem = async (item: Item) => {
        if (!(await showConfirm("حذف من الخطة", `سيتم حذف «${item.label}» من خطة هذا الشهر.`, "حذف", true))) return;
        const { error } = await (supabase as any).from("sales_plan_items").delete().eq("id", item.id);
        if (error) return showError("تعذر الحذف", errorText(error));
        await load();
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin" /></div>;
    if (!canView) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl">غير مصرح.</div></div>;

    const rows: { id: string | null; label: string; unit: string; target: number; removable?: Item }[] = [
        ...(plan?.target_amount ? [{ id: null, label: "المبيعات", unit: "د.ع", target: Number(plan.target_amount) }] : []),
        ...items.map(i => ({ id: i.id, label: i.label, unit: i.unit, target: Number(i.target_qty), removable: i })),
    ];
    const share = staff.length ? 1 / staff.length : 1;
    const stockMatches = stockSearch.trim() ? stock.filter(s => matchesWords(searchWords(stockSearch), s.name)).slice(0, 30) : stock.slice(0, 30);
    const branchName = branches.find(b => b.id === branchId)?.name || "";
    const showAmount = history.some(h => h.amount != null);
    // .input-field sets width:100% outside Tailwind's layers, so a field is sized by the box around it.
    const field = "input-field h-11";
    const labelCls = "block text-xs font-bold text-muted-foreground mb-1.5";

    return <main className="min-h-screen p-5 md:p-8 font-ibm" dir="rtl"><div className="max-w-6xl mx-auto space-y-5">
        <header className="glass-card p-5 md:p-6 rounded-2xl space-y-5">
            <div className="flex items-start gap-4">
                <div className="w-12 h-12 shrink-0 rounded-2xl bg-violet-500/10 text-violet-400 flex items-center justify-center"><Target size={24} /></div>
                <div className="min-w-0">
                    <h1 className="text-2xl md:text-3xl font-bold font-display leading-tight">خطة المبيعات الشهرية</h1>
                    <p className="text-muted-foreground text-sm mt-1.5 max-w-2xl leading-relaxed">الهدف يتقسم بالتساوي على موظفي الاستقبال بالفرع (ومن عنده استقبال من المشرفين)، والسستم يكتب لكل واحد مهامه اليومية تلقائياً.</p>
                </div>
            </div>
            <div className="flex flex-wrap items-end gap-3 pt-4 border-t border-border">
                <div className="w-full sm:w-56"><span className={labelCls}>الفرع</span>
                    <select className={field} value={branchId} onChange={e => setBranchId(e.target.value)} disabled={!isAdmin && !!employeeBranchId} aria-label="الفرع">{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
                <div className="w-full sm:w-80"><span className={labelCls}>الشهر</span><MonthPicker value={month} onChange={setMonth} className={field} /></div>
            </div>
        </header>

        {branchId && <GeneralTasks branchId={branchId} branchName={branchName} canEdit={canEdit} isAdmin={isAdmin} employeeId={employeeId} />}

        {loading ? <div className="flex justify-center py-16"><Loader2 className="animate-spin" /></div> : <>
            {canEdit && <section className="glass-card p-5 rounded-2xl">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                    <h2 className="font-bold text-lg">هدف المبيعات للشهر</h2>
                    <span className="text-xs text-muted-foreground">{plan ? (plan.target_amount ? `الهدف الحالي: ${fmt(Number(plan.target_amount))} د.ع` : "اختياري — بدون هدف مبلغ") : `لا توجد خطة لـ${branchName || "هذا الفرع"} في هذا الشهر.`}</span>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                    <label className="w-full sm:w-72"><span className={labelCls}>المبلغ (د.ع) — اختياري</span>
                        <input inputMode="numeric" className={field} value={amountDraft} onChange={e => setAmountDraft(e.target.value)} placeholder="مثال: 25000000" /></label>
                    <button onClick={savePlan} className="h-11 px-6 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold whitespace-nowrap">{plan ? "حفظ الهدف" : "إنشاء خطة الشهر"}</button>
                </div>
            </section>}

            {plan && canEdit && <form onSubmit={addItem} className="glass-card p-5 rounded-2xl">
                <h2 className="font-bold text-lg mb-3">إضافة بند للخطة</h2>
                <div className="grid gap-3 items-end sm:grid-cols-2 lg:grid-cols-[12rem_minmax(0,1fr)_8rem_8rem_auto]">
                    <label><span className={labelCls}>النوع</span><select className={field} value={form.kind} onChange={e => { const kind = e.target.value as "service" | "product"; setForm(f => ({ ...f, kind, unit: kind === "service" ? "سيارة" : "" })); }}><option value="service">خدمة (عدد سيارات)</option><option value="product">مادة من المخزن</option></select></label>
                    {form.kind === "service"
                        ? <label><span className={labelCls}>الخدمة</span><select className={field} value={form.service_key} onChange={e => setForm(f => ({ ...f, service_key: e.target.value }))}>{SERVICE_GROUPS.map(g => <optgroup key={g.title} label={g.title}>{g.items.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}</optgroup>)}</select></label>
                        : <div><span className={labelCls}>المادة</span><div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-2"><input className={field} placeholder="بحث" aria-label="بحث عن مادة" value={stockSearch} onChange={e => setStockSearch(e.target.value)} /><select className={field} aria-label="المادة" value={form.inventory_id} onChange={e => { const s = stock.find(x => x.id === e.target.value); setForm(f => ({ ...f, inventory_id: e.target.value, unit: s?.base_unit || "قطعة" })); }}><option value="">— اختر ({stock.length} مادة) —</option>{stockMatches.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div></div>}
                    <label><span className={labelCls}>الهدف الشهري</span><input type="number" min="0" step="any" className={field} placeholder="0" value={form.target_qty} onChange={e => setForm(f => ({ ...f, target_qty: e.target.value }))} /></label>
                    <label><span className={labelCls}>الوحدة</span><input className={field} value={form.unit} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))} /></label>
                    <button className="h-11 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"><Plus size={16} />إضافة</button>
                </div>
            </form>}

            {plan && <section className="glass-card rounded-2xl overflow-hidden">
                <div className="p-5 border-b border-border flex flex-wrap items-center justify-between gap-3"><h2 className="font-bold text-lg">التقدم</h2>
                    <div className="flex flex-wrap gap-2 text-xs">
                        <span className="px-3 py-1.5 rounded-lg bg-muted/40">مضى <b className="text-foreground">{monthInfo.passed}</b> من {monthInfo.days} يوم</span>
                        <span className="px-3 py-1.5 rounded-lg bg-muted/40">المتوقع حتى الآن <b className="text-foreground">{Math.round(monthInfo.expected * 100)}%</b></span>
                        <span className="px-3 py-1.5 rounded-lg bg-muted/40">موظفو الاستقبال: <b className="text-foreground">{staff.length || "لا يوجد"}</b></span>
                    </div></div>
                {rows.length === 0 ? <div className="text-center text-sm text-muted-foreground py-10">{canEdit ? "أضف هدف المبيعات أو بنود الخطة من فوق." : "لا توجد بنود في خطة هذا الشهر."}</div>
                    : <div className="overflow-auto"><table className="w-full min-w-[760px] text-sm text-right">
                        <thead className="bg-muted/40"><tr><th className="py-3 px-4 whitespace-nowrap">البند</th><th className="py-3 px-4 whitespace-nowrap">الهدف</th><th className="py-3 px-4 whitespace-nowrap">المنجز (الفرع)</th><th className="py-3 px-4 whitespace-nowrap w-48">النسبة</th>{staff.map(s => <th key={s.id} className="py-3 px-4 whitespace-nowrap">{s.name}<div className="text-xs text-muted-foreground font-normal">المنجز / الحصة</div></th>)}{canEdit && <th className="py-3 px-4 whitespace-nowrap w-10"><span className="sr-only">حذف</span></th>}</tr></thead>
                        <tbody>{rows.map(r => { const sold = soldOf(r.id, null); const pct = r.target ? Math.round(sold / r.target * 100) : 0; const behind = pct / 100 < monthInfo.expected - 0.05; return <tr key={r.id || "amount"} className="border-t border-border">
                            <td className="py-3 px-4 font-bold whitespace-nowrap">{r.label}</td>
                            <td className="py-3 px-4 whitespace-nowrap">{fmt(r.target)} {r.unit}</td>
                            <td className="py-3 px-4 whitespace-nowrap">{fmt(sold)}</td>
                            <td className="py-3 px-4"><div className="h-2 bg-muted rounded-full overflow-hidden"><div className={`h-full ${behind ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, pct)}%` }} /></div><div className={`text-xs mt-1 ${behind ? "text-rose-400" : "text-emerald-400"}`}>{pct}%{behind ? " • متأخر عن الخطة" : ""}</div></td>
                            {staff.map(s => <td key={s.id} className="py-3 px-4 whitespace-nowrap">{fmt(soldOf(r.id, s.id))} / {fmt(Math.ceil(r.target * share))}</td>)}
                            {canEdit && <td className="py-3 px-4">{r.removable ? <button onClick={() => removeItem(r.removable!)} aria-label={`حذف ${r.label}`} className="text-muted-foreground hover:text-rose-400"><Trash2 size={15} /></button> : null}</td>}
                        </tr>; })}</tbody>
                    </table></div>}
            </section>}

            {history.length > 0 && <section className="glass-card rounded-2xl overflow-hidden">
                <div className="p-5 border-b border-border"><h2 className="font-bold text-lg">السجل الشهري للفرع منذ بداية النظام</h2><p className="text-xs text-muted-foreground mt-1">اضغط على شهر لعرض خطته.</p></div>
                <div className="overflow-auto"><table className="w-full min-w-[560px] text-sm text-right">
                    <thead className="bg-muted/40"><tr><th className="py-3 px-4 whitespace-nowrap">الشهر</th><th className="py-3 px-4 whitespace-nowrap">سيارات (أوامر عمل)</th><th className="py-3 px-4 whitespace-nowrap">مبيعات مباشرة</th><th className="py-3 px-4 whitespace-nowrap">تبديل زيت</th>{showAmount && <th className="py-3 px-4 whitespace-nowrap">القيمة</th>}</tr></thead>
                    <tbody>{history.map(h => { const key = String(h.month).slice(0, 7); return <tr key={key} onClick={() => setMonth(key)} className={`border-t border-border cursor-pointer hover:bg-muted/30 ${key === month ? "bg-violet-500/10" : ""}`}>
                        <td className="py-3 px-4 font-bold whitespace-nowrap">{monthName(key)}</td><td className="py-3 px-4">{fmt(h.orders)}</td><td className="py-3 px-4">{fmt(h.sales)}</td><td className="py-3 px-4">{fmt(h.oil_changes)}</td>
                        {showAmount && <td className="py-3 px-4 whitespace-nowrap">{h.amount != null ? `${fmt(h.amount)} د.ع` : "—"}</td>}
                    </tr>; })}</tbody>
                </table></div>
            </section>}
        </>}
    </div></main>;
}
