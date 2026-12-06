"use client";

import { useState, useRef, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { showError, showSuccess } from "@/lib/alerts";
import { HrEmployee, fileToAvatarDataUrl } from "@/lib/hr";
import { X, Camera, Loader2, User, KeyRound } from "lucide-react";

type Props = {
    employee: HrEmployee | null;               // null = add new
    branches: { id: string; name: string }[];
    onClose: () => void;
    onSaved: () => void;
};

const inputCls = "w-full bg-muted border border-border rounded-xl p-3 text-foreground focus:border-rose-500 focus:outline-none transition-colors";
const labelCls = "block text-sm font-bold text-muted-foreground mb-2";

export default function EmployeeFormModal({ employee, branches, onClose, onSaved }: Props) {
    const [saving, setSaving] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);

    const [form, setForm] = useState({
        full_name: employee?.full_name || "",
        employee_code: employee?.employee_code || "",
        photo: employee?.photo || "",
        job_title: employee?.job_title || "",
        branch_id: employee?.branch_id || (branches.length === 1 ? branches[0].id : ""),
        phone: employee?.phone || "",
        hire_date: employee?.hire_date || "",
        status: employee?.status || "active",
        wage_type: employee?.wage_type || "hourly",
        wage_rate: employee ? String(employee.wage_rate || "") : "",
        required_monthly_hours: employee ? String(employee.required_monthly_hours || "") : "",
        account_id: employee?.account_id || "",
    });
    // Login accounts to link this record to (active ones; the same phone or name is listed first).
    const [accounts, setAccounts] = useState<{ id: string; name: string; phone: string | null; branch_id: string | null }[]>([]);
    const [taken, setTaken] = useState<Set<string>>(new Set());
    useEffect(() => {
        let alive = true;
        (async () => {
            const [{ data: acc }, { data: hr }] = await Promise.all([
                supabase.from("employees").select("id, name, phone, branch_id").is("archived_at", null).order("name"),
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (supabase as any).rpc("hr_used_keys"), // every branch's links, nothing else
            ]);
            if (!alive) return;
            setAccounts((acc || []) as { id: string; name: string; phone: string | null; branch_id: string | null }[]);
            setTaken(new Set(((hr || []) as { id: string; account_id?: string | null }[]).filter(h => h.account_id && h.id !== employee?.id).map(h => h.account_id as string)));
        })();
        return () => { alive = false; };
    }, [employee?.id]);
    const digits = (v: string | null | undefined) => String(v || "").replace(/\D/g, "").slice(-10);
    const looksSame = (a: { name: string; phone: string | null }) =>
        (digits(a.phone).length === 10 && digits(a.phone) === digits(form.phone)) || (!!form.full_name.trim() && a.name.trim() === form.full_name.trim());
    const accountOptions = accounts.filter(a => !taken.has(a.id)).sort((a, b) => Number(looksSame(b)) - Number(looksSame(a)));
    // The saved link points at an account that is no longer active: show it, so saving does not keep a hidden link.
    const staleLink = !!form.account_id && accounts.length > 0 && !accounts.some(a => a.id === form.account_id);

    const set = (key: keyof typeof form, value: string) => setForm(f => ({ ...f, [key]: value }));

    const pickPhoto = async (file: File | undefined) => {
        if (!file) return;
        try {
            const dataUrl = await fileToAvatarDataUrl(file);
            set("photo", dataUrl);
        } catch {
            showError("خطأ", "تعذّر قراءة الصورة — جرّب صورة أخرى.");
        }
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!form.full_name.trim()) return showError("تنبيه", "اسم الموظف مطلوب.");
        if (!form.employee_code.trim()) return showError("تنبيه", "الرقم الوظيفي مطلوب.");
        // Required for a new record; an imported or old record with 0 can still be saved and filled later.
        if (!employee && !(parseFloat(form.required_monthly_hours) > 0)) return showError("تنبيه", "اكتب الساعات الشهرية المطلوبة من الموظف؛ عليها يُحسب الحضور والنقص.");
        const wage = form.wage_rate.trim() === "" ? 0 : parseFloat(form.wage_rate);
        if (!(wage >= 0)) return showError("تنبيه", "قيمة الأجر غير صحيحة.");

        setSaving(true);
        const payload = {
            full_name: form.full_name.trim(),
            employee_code: form.employee_code.trim(),
            photo: form.photo || null,
            job_title: form.job_title.trim() || null,
            branch_id: form.branch_id || null,
            phone: form.phone.trim() || null,
            hire_date: form.hire_date || null,
            status: form.status,
            wage_type: form.wage_type,
            wage_rate: wage,
            required_monthly_hours: parseFloat(form.required_monthly_hours) || 0,
            // Sent only once the link exists (the column comes with 20261205).
            ...(form.account_id || employee?.account_id !== undefined ? { account_id: form.account_id || null } : {}),
        };

        const { error } = employee
            ? await (supabase as any).from("hr_employees").update(payload).eq("id", employee.id)
            : await (supabase as any).from("hr_employees").insert([payload]);
        setSaving(false);

        if (error) {
            showError("خطأ", error.code === "23505"
                ? (String(error.message || "").includes("account") ? "حساب الدخول هذا مربوط بموظف آخر." : "الرقم الوظيفي مستخدم لموظف آخر — اختر رقماً مختلفاً.")
                : String(error.message || "").includes("account_id") ? "ربط حساب الدخول يحتاج تشغيل تحديث قاعدة البيانات 20261205 أولاً." : error.message || "حدث خطأ أثناء الحفظ.");
            return;
        }
        showSuccess("تم الحفظ", employee ? "تم تحديث بيانات الموظف." : "تمت إضافة الموظف بنجاح.");
        onSaved();
        onClose();
    };

    return (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" dir="rtl">
            <div className="bg-card border border-border rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl relative animate-in fade-in zoom-in duration-200">
                <div className="p-6 border-b border-border flex justify-between items-center bg-card rounded-t-2xl sticky top-0 z-10 shadow-sm">
                    <h2 className="text-xl font-bold text-foreground">{employee ? "تعديل بيانات الموظف" : "إضافة موظف جديد"}</h2>
                    <button type="button" onClick={onClose} aria-label="إغلاق" className="text-muted-foreground hover:text-foreground"><X size={20} /></button>
                </div>

                <form onSubmit={handleSave} noValidate className="p-6 space-y-5 font-ibm">
                    {/* Photo picker */}
                    <div className="flex items-center gap-4">
                        <button type="button" onClick={() => fileRef.current?.click()}
                            className="relative w-20 h-20 rounded-full overflow-hidden border-2 border-border bg-muted flex items-center justify-center group shrink-0">
                            {form.photo ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={form.photo} alt="" className="w-full h-full object-cover" />
                            ) : (
                                <User size={30} className="text-muted-foreground" />
                            )}
                            <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                <Camera size={20} className="text-white" />
                            </span>
                        </button>
                        <div>
                            <p className="text-sm font-bold text-foreground">صورة الموظف</p>
                            <p className="text-xs text-muted-foreground">اضغط على الدائرة لاختيار صورة (اختياري)</p>
                            {form.photo && (
                                <button type="button" onClick={() => set("photo", "")} className="text-xs text-rose-500 hover:text-rose-400 mt-1">إزالة الصورة</button>
                            )}
                        </div>
                        <input ref={fileRef} type="file" accept="image/*" className="hidden"
                            onChange={e => pickPhoto(e.target.files?.[0])} />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className={labelCls}>الاسم الكامل <span className="text-rose-500">*</span></label>
                            <input required value={form.full_name} onChange={e => set("full_name", e.target.value)} className={inputCls} placeholder="الاسم الثلاثي" />
                        </div>
                        <div>
                            <label className={labelCls}>الرقم الوظيفي <span className="text-rose-500">*</span></label>
                            <input required value={form.employee_code} onChange={e => set("employee_code", e.target.value)} className={`${inputCls} font-mono placeholder:font-sans`} placeholder="من سجل الموظفين" dir="ltr" />
                        </div>
                        <div>
                            <label className={labelCls}>الاختصاص / المسمى الوظيفي</label>
                            <input value={form.job_title} onChange={e => set("job_title", e.target.value)} className={inputCls} placeholder="مثلاً: فني، استقبال، مشرف" />
                        </div>
                        <div>
                            <label className={labelCls}>الفرع</label>
                            <select value={form.branch_id} onChange={e => set("branch_id", e.target.value)} className={`${inputCls} appearance-none cursor-pointer`}>
                                <option value="">بدون فرع</option>
                                {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>رقم الهاتف</label>
                            <input value={form.phone} onChange={e => set("phone", e.target.value)} type="tel" className={`${inputCls} font-mono placeholder:font-sans`} placeholder="رقم الهاتف" dir="ltr" />
                        </div>
                        <div>
                            <label className={labelCls}>تاريخ المباشرة</label>
                            <input value={form.hire_date} onChange={e => set("hire_date", e.target.value)} type="date" className={inputCls} />
                        </div>
                        <div>
                            <label className={labelCls}>حالة الموظف</label>
                            <select value={form.status} onChange={e => set("status", e.target.value)} className={`${inputCls} appearance-none cursor-pointer`}>
                                <option value="active">فعال</option>
                                <option value="leave">إجازة</option>
                                <option value="inactive">متوقف</option>
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>نوع الأجر</label>
                            <select value={form.wage_type} onChange={e => set("wage_type", e.target.value)} className={`${inputCls} appearance-none cursor-pointer`}>
                                <option value="hourly">بالساعة</option>
                                <option value="daily">باليومية</option>
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>قيمة الأجر (د.ع) — {form.wage_type === "hourly" ? "لكل ساعة" : "لكل يوم"}</label>
                            <input value={form.wage_rate} onChange={e => set("wage_rate", e.target.value)} type="number" min="0" step="any" className={`${inputCls} font-mono placeholder:font-sans`} placeholder="المبلغ" dir="ltr" />
                        </div>
                        <div>
                            <label className={labelCls}>الساعات الشهرية المطلوبة <span className="text-rose-500">*</span></label>
                            <input value={form.required_monthly_hours} onChange={e => set("required_monthly_hours", e.target.value)} type="number" min="0" step="any" className={`${inputCls} font-mono placeholder:font-sans`} placeholder="عدد الساعات بالشهر" dir="ltr" />
                        </div>
                    </div>

                    <div className="rounded-xl border border-border bg-muted/30 p-4">
                        <label className={`${labelCls} flex items-center gap-2`}><KeyRound size={15} className="text-cyan-400" /> حساب الدخول المرتبط</label>
                        <select value={form.account_id} onChange={e => set("account_id", e.target.value)} className={inputCls}>
                            <option value="">بدون حساب دخول</option>
                            {staleLink && <option value={form.account_id}>حساب مؤرشف (اختر حساباً آخر أو «بدون حساب دخول»)</option>}
                            {accountOptions.map(a => <option key={a.id} value={a.id}>{a.name}{a.phone ? ` — ${a.phone}` : ""}{looksSame(a) ? " (مطابق)" : ""}</option>)}
                        </select>
                        <p className="text-xs text-muted-foreground mt-2">للموظف اللي يدخل النظام. الحسابات تُنشأ من الإعدادات؛ الحساب المربوط بموظف آخر ما يظهر هنا.</p>
                    </div>

                    <div className="pt-2 flex gap-3">
                        <button type="submit" disabled={saving}
                            className="flex-1 bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white py-3 rounded-xl font-bold transition-colors shadow-lg shadow-rose-500/20 flex items-center justify-center gap-2">
                            {saving ? (<><Loader2 className="animate-spin" size={18} /> جاري الحفظ...</>) : employee ? "حفظ التعديلات" : "إضافة الموظف"}
                        </button>
                        <button type="button" onClick={onClose}
                            className="flex-1 bg-muted hover:bg-slate-300 dark:hover:bg-slate-700 border border-border text-foreground py-3 rounded-xl font-bold transition-colors">
                            إلغاء
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
