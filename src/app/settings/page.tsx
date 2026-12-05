"use client";

import { useState, useEffect } from "react";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { Settings, Users, Building2, MapPin, Save, MessageCircle, Plus, Loader2, X, AlertCircle, FileSpreadsheet, PlugZap, Copy, CircleCheck, ChevronDown, Clock, DatabaseBackup, Trash2 } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { supabase } from "@/lib/supabase";
import { createEmployeeAccount, updateEmployeeAccount, deleteEmployeeAccount, saveGoogleSheetsSettings, testGoogleSheetsConnection } from "@/app/actions/admin";
import { SHEETS_APPS_SCRIPT } from "@/lib/sheetsAppsScript";
import { downloadFullBackup } from "@/lib/backup";
import { UserRole } from "@/lib/types";
import { showConfirm, showTypedConfirm, showError, showSuccess } from "@/lib/alerts";
import { APP_PAGES, legacyAllowedPages, DEFAULT_NEW_EMPLOYEE_PAGES } from "@/lib/pages";
import { ALL_PRICE_FIELDS, DEFAULT_PRICE_FIELDS, INVENTORY_PRICE_FIELDS } from "@/lib/inventoryPrices";

export default function SettingsPage() {
    const { t } = useLanguage();
    const { employeeRole, employeeId, employeeBranchId, loading: authLoading, permissionEmployees } = useAuth();
    // Owner/Admin. Staff who only carry the "الموظفون" permission flag can manage
    // accounts, but not admin-level ones — mirrors requireUserManager() on the server.
    const isAdmin = employeeRole === 'Owner' || employeeRole === 'Admin';
    const [backingUp, setBackingUp] = useState(false);
    // A branch manager (or any non-admin account manager with a branch) manages only the
    // accounts of their own branch — the server actions enforce the same.
    const canManageUsers = isAdmin || employeeRole === 'BranchManager' || !!permissionEmployees;
    const scopeBranch = !isAdmin && employeeBranchId ? employeeBranchId : null;
    
    // Auth & Employees State
    const [employees, setEmployees] = useState<any[]>([]);
    const [branches, setBranches] = useState<any[]>([]);
    const [loadingEnv, setLoadingEnv] = useState(true);

    // Modal State
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [webhookUrl, setWebhookUrl] = useState("");
    const [syncEnabled, setSyncEnabled] = useState(false);
    const [isSavingGoogle, setIsSavingGoogle] = useState(false);
    const [isTestingGoogle, setIsTestingGoogle] = useState(false);
    const [sheetTest, setSheetTest] = useState<{ ok: boolean; text: string } | null>(null);
    const [scriptCopied, setScriptCopied] = useState(false);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [editingEmployeeId, setEditingEmployeeId] = useState<string | null>(null);
    const [isBranchModalOpen, setIsBranchModalOpen] = useState(false);
    const [isEditBranchModalOpen, setIsEditBranchModalOpen] = useState(false);
    const [editingBranch, setEditingBranch] = useState<any | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);

    const [formData, setFormData] = useState({
        name: "",
        username: "",
        phone: "",
        password: "",
        role: "Receptionist" as UserRole,
        branch_id: "",
        permission_dashboard: true,
        permission_reception: true,
        permission_work_orders: true,
        permission_customers: true,
        permission_reports: true,
        permission_employees: false,
        permission_inventory_prices: false,
        inventory_price_fields: [...DEFAULT_PRICE_FIELDS] as string[],
        max_discount_percent: "",
        allowed_pages: [...DEFAULT_NEW_EMPLOYEE_PAGES]
    });

    const [branchData, setBranchData] = useState({
        name: "",
        address: ""
    });

    const fetchAllData = async () => {
        try {
            // The three queries are independent — run them in parallel.
            const [
                { data: empData, error: empErr },
                { data: bData, error: bErr },
                { data: settingsData }
            ] = await Promise.all([
                supabase.from('employees').select('*').is('archived_at', null).order('created_at', { ascending: false }),
                supabase.from('branches').select('*').order('created_at', { ascending: true }),
                supabase.from('workshop_settings').select('*')
            ]);

            if (!empErr && empData) {
                setEmployees(scopeBranch ? empData.filter((e: any) => e.branch_id === scopeBranch) : empData);
            }

            if (!bErr && bData) setBranches(bData);

            if (settingsData) {
                const urlVal = settingsData.find(s => s.setting_key === 'google_sheets_webhook_url')?.setting_value || "";
                const enabledVal = settingsData.find(s => s.setting_key === 'google_sheets_sync_enabled')?.setting_value === 'true';
                setWebhookUrl(urlVal);
                setSyncEnabled(enabledVal);
            }

        } catch (e) {
            console.error("Exception fetching settings data:", e);
        } finally {
            setLoadingEnv(false);
        }
    };

    useEffect(() => {
        // Wait for auth to settle, then either fetch or show the unauthorized
        // panel — an auth user with no employees row must not spin forever.
        if (authLoading) return;
        if (canManageUsers) {
            fetchAllData();
        } else {
            setLoadingEnv(false);
        }
    }, [authLoading, canManageUsers, scopeBranch]); // eslint-disable-line react-hooks/exhaustive-deps

    const handleSaveGoogleSettings = async () => {
        setIsSavingGoogle(true);
        try {
            // Saved on the server, which checks the caller is Owner/Admin.
            const res = await saveGoogleSheetsSettings(webhookUrl, syncEnabled);
            if (!res.success) {
                showError("خطأ", res.error || "فشل حفظ إعدادات Google Sheets");
                return;
            }
            showSuccess("تم الحفظ", "تم حفظ إعدادات مزامنة Google Sheets بنجاح!");
        } catch (err: any) {
            console.error(err);
            showError("خطأ", "فشل حفظ إعدادات Google Sheets");
        } finally {
            setIsSavingGoogle(false);
        }
    };

    const handleTestGoogle = async () => {
        setIsTestingGoogle(true);
        setSheetTest(null);
        try {
            const res = await testGoogleSheetsConnection(webhookUrl);
            setSheetTest(res.success
                ? { ok: true, text: `الاتصال يعمل${res.spreadsheet ? ` — الشيت: ${res.spreadsheet}` : ""}. احفظ الإعدادات لتبدأ المزامنة.` }
                : { ok: false, text: res.error || "فشل الاختبار" });
        } catch {
            setSheetTest({ ok: false, text: "تعذّر تنفيذ الاختبار. جرّب مرة ثانية." });
        } finally {
            setIsTestingGoogle(false);
        }
    };

    const copySheetScript = async () => {
        try {
            await navigator.clipboard.writeText(SHEETS_APPS_SCRIPT);
            setScriptCopied(true);
            setTimeout(() => setScriptCopied(false), 2500);
        } catch {
            showError("تعذّر النسخ", "انسخ السكريبت يدوياً من مربع النص.");
        }
    };

    const handleDeleteBranch = async (id: string, name: string) => {
        // Typed confirmation: the branch's name must be written, so a click meant for «تعديل» cannot delete it.
        const isConfirmed = await showTypedConfirm(
            `حذف فرع "${name}"`,
            `هل أنت متأكد من حذف هذا الفرع نهائياً؟ يُحذف فقط إذا لم يكن مرتبطاً بأي موظفين أو فواتير.`,
            name,
            'نعم، احذف الفرع'
        );
        if (!isConfirmed) return;

        setLoadingEnv(true);
        try {
            const { error } = await supabase.from('branches').delete().eq('id', id);
            
            if (error) {
                if (error.code === '23503') { // Foreign key violation
                    showError("لا يمكن حذف الفرع", "هذا الفرع مرتبط بموظفين أو فواتير حالية. يجب نقلهم لفرع آخر أولاً.");
                } else {
                    showError("خطأ", `حدث خطأ أثناء الحذف: ${error.message}`);
                }
            } else {
                showSuccess("تم الحذف", "تم حذف الفرع بنجاح.");
                fetchAllData();
            }
        } catch (err: any) {
            showError("خطأ", `حدث خطأ: ${err.message}`);
        } finally {
            setLoadingEnv(false);
        }
    };

    // The old boolean flags stay in sync with the tab list so anything still
    // reading them (legacy fallbacks, requireUserManager's permission_employees)
    // keeps working.
    const withSyncedFlags = (fd: typeof formData) => ({
        ...fd,
        permission_dashboard: fd.allowed_pages.includes('dashboard'),
        permission_reception: fd.allowed_pages.includes('reception'),
        permission_work_orders: fd.allowed_pages.includes('work-orders'),
        permission_customers: fd.allowed_pages.includes('customers'),
        permission_reports: fd.allowed_pages.includes('reports'),
        permission_employees: fd.allowed_pages.includes('settings'),
    });

    const handleCreateUser = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!formData.name || !formData.role || !formData.username) {
            showError("بيانات ناقصة", "يرجى تعبئة الحقول المطلوبة (الاسم، اسم المستخدم، الصلاحية)");
            return;
        }
        setIsSubmitting(true);
        setFormError(null);

        const res = await createEmployeeAccount(withSyncedFlags(formData));
        
        if (res.success) {
            setIsAddModalOpen(false);
            setFormData({
                name: "",
                username: "",
                phone: "",
                password: "",
                role: "Receptionist",
                branch_id: "",
                permission_dashboard: true,
                permission_reception: true,
                permission_work_orders: true,
                permission_customers: true,
                permission_reports: true,
                permission_employees: false,
                permission_inventory_prices: false,
        inventory_price_fields: [...DEFAULT_PRICE_FIELDS] as string[],
                max_discount_percent: "",
                allowed_pages: [...DEFAULT_NEW_EMPLOYEE_PAGES]
            });
            await fetchAllData();
        } else {
            setFormError(res.error || "فشل في إنشاء الحساب. لعل اسم المستخدم مستخدم مسبقاً.");
        }
        
        setIsSubmitting(false);
    };

    // Who this user may edit/delete — same rule the server enforces, so the screen
    // never offers an action that is going to come back rejected.
    const canManage = (emp: any) => {
        if (emp.role === 'Owner') return employeeRole === 'Owner';
        if (emp.role === 'Admin') return isAdmin;
        if (scopeBranch && emp.branch_id !== scopeBranch) return false;
        if (emp.role === 'BranchManager') return isAdmin || emp.id === employeeId;
        return true;
    };

    const handleEditUserClick = (emp: any) => {
        if (!canManage(emp)) {
            showError("غير مصرح", "لا يمكنك تعديل بيانات هذا الحساب.");
            return;
        }
        setEditingEmployeeId(emp.auth_id);
        setFormData({
            name: emp.name,
            username: emp.username || "",
            phone: emp.phone || "",
            password: "", // empty so it won't update unless typed
            role: emp.role as UserRole,
            branch_id: emp.branch_id || "",
            permission_dashboard: emp.permission_dashboard ?? true,
            permission_reception: emp.permission_reception ?? true,
            permission_work_orders: emp.permission_work_orders ?? true,
            permission_customers: emp.permission_customers ?? true,
            permission_reports: emp.permission_reports ?? true,
            permission_employees: emp.permission_employees ?? false,
            permission_inventory_prices: emp.permission_inventory_prices ?? false,
            inventory_price_fields: Array.isArray(emp.inventory_price_fields) ? emp.inventory_price_fields : [],
            max_discount_percent: emp.max_discount_percent == null ? "" : String(emp.max_discount_percent),
            // Accounts saved before per-tab permissions get their old effective set prefilled.
            allowed_pages: Array.isArray(emp.allowed_pages)
                ? emp.allowed_pages
                : legacyAllowedPages(emp.role, emp)
        });
        setIsEditModalOpen(true);
    };

    const handleUpdateUser = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingEmployeeId) return;
        setIsSubmitting(true);
        setFormError(null);

        const res = await updateEmployeeAccount(editingEmployeeId, withSyncedFlags(formData));
        
        if (res.success) {
            showSuccess("تم التحديث", "تم تحديث بيانات المستخدم بنجاح");
            setIsEditModalOpen(false);
            setFormData({
                name: "",
                username: "",
                phone: "",
                password: "",
                role: "Receptionist",
                branch_id: "",
                permission_dashboard: true,
                permission_reception: true,
                permission_work_orders: true,
                permission_customers: true,
                permission_reports: true,
                permission_employees: false,
                permission_inventory_prices: false,
        inventory_price_fields: [...DEFAULT_PRICE_FIELDS] as string[],
                max_discount_percent: "",
                allowed_pages: [...DEFAULT_NEW_EMPLOYEE_PAGES]
            });
            setEditingEmployeeId(null);
            await fetchAllData();
        } else {
            setFormError(res.error || "فشل في تحديث الحساب.");
        }
        
        setIsSubmitting(false);
    };

    const handleDeleteUser = async (authId: string, name: string, role: string) => {
        if (role === 'Owner') {
            showError("غير مصرح", "لا يمكن حذف المالك الأساسي للنظام.");
            return;
        }
        
        const isConfirmed = await showConfirm(
            `حذف المستخدم`,
            `سيتم إيقاف دخول ${name} وحذف حسابه من القائمة. أوامر العمل والسجل القديم تبقى باسمه. لا يمكن التراجع.`,
            'نعم، احذف',
            true
        );
        if (isConfirmed) {
            setLoadingEnv(true);
            const res = await deleteEmployeeAccount(authId);
            setLoadingEnv(false);
            if (res.success) {
                showSuccess("تم الحذف", "تم حذف المستخدم بنجاح.");
                fetchAllData();
            } else {
                showError("خطأ", res.error || "حدث خطأ أثناء الحذف.");
            }
        }
    };

    const handleCreateBranch = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!branchData.name) {
            showError("بيانات ناقصة", "الرجاء تعبئة الحقول المطلوبة (اسم الفرع).");
            return;
        }
        setIsSubmitting(true);
        
        const { error } = await supabase.from('branches').insert([{ name: branchData.name, address: branchData.address }]);
        
        if (!error) {
            setIsBranchModalOpen(false);
            setBranchData({ name: "", address: "" });
            await fetchAllData();
        } else {
            alert("خطأ أثناء إضافة الفرع، ربما قاعدة البيانات غير المحدثة؟");
        }
        setIsSubmitting(false);
    };

    const handleEditBranchClick = (branch: any) => {
        setEditingBranch(branch);
        setBranchData({ name: branch.name, address: branch.address || "" });
        setIsEditBranchModalOpen(true);
    };

    const handleUpdateBranch = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingBranch) return;
        setIsSubmitting(true);
        const { error } = await supabase.from('branches')
            .update({ name: branchData.name, address: branchData.address })
            .eq('id', editingBranch.id);
        if (!error) {
            setIsEditBranchModalOpen(false);
            setEditingBranch(null);
            setBranchData({ name: "", address: "" });
            await fetchAllData();
        } else {
            alert("خطأ أثناء تحديث بيانات الفرع.");
        }
        setIsSubmitting(false);
    };

    if (authLoading || loadingEnv) {
        return <div className="p-20 flex justify-center"><Loader2 className="animate-spin text-rose-500 w-10 h-10" /></div>;
    }

    if (!canManageUsers) {
        return (
            <div className="p-8 flex items-center justify-center min-h-[50vh] animate-fade-in" dir="rtl">
                <div className="glass-card p-8 rounded-2xl border-border text-center max-w-md w-full relative overflow-hidden">
                    <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-48 h-48 bg-rose-500/10 blur-[50px] rounded-full pointer-events-none" />
                    <AlertCircle className="mx-auto text-rose-500 mb-4 relative z-10" size={48} />
                    <h2 className="text-2xl font-bold text-foreground mb-2 relative z-10">غير مصرح لك</h2>
                    <p className="text-muted-foreground relative z-10">عذراً، صفحة الإعدادات وصلاحيات الموظفين مخصصة للإدارة العليا فقط.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="p-6 md:p-8 space-y-8 animate-fade-in pb-24" dir={t.common.dashboard === "لوحة التحكم" ? "rtl" : "ltr"}>
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl md:text-3xl font-display font-bold text-foreground mb-2 flex items-center gap-3">
                        <Settings className="text-rose-500" size={32} />
                        الإعدادات المركزية
                    </h1>
                    <p className="text-muted-foreground">
                        إدارة الفروع وصلاحيات المستخدمين المسموح لهم بالدخول للنظام.
                    </p>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                {/* Branches Settings */}
                <div className="glass-card p-6 rounded-2xl flex flex-col">
                    <div className="flex items-center justify-between gap-3 mb-5 border-b border-rose-500/20 pb-4">
                        <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                            <Building2 className="text-rose-400" size={24} />
                            الفروع
                        </h2>
                        <span className="text-xs text-muted-foreground bg-muted/40 border border-border rounded-full px-2.5 py-1">{branches.length} فرع</span>
                    </div>

                    <div className="space-y-3 max-h-[340px] overflow-y-auto custom-scrollbar flex-1">
                        {branches.map((branch) => (
                            <div key={branch.id} className="p-3.5 bg-card/50 border border-border hover:border-rose-500/30 transition-colors rounded-xl flex items-center justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0">
                                    <div className="p-2 bg-rose-500/10 rounded-lg text-rose-500 shrink-0">
                                        <MapPin size={18} />
                                    </div>
                                    <div className="min-w-0">
                                        <h4 className="text-foreground font-bold truncate">{branch.name}</h4>
                                        <p className="text-xs text-muted-foreground truncate">{branch.address || 'عنوان غير مسجل'}</p>
                                    </div>
                                </div>
                                {/* Delete sits apart from «تعديل», behind a divider, and asks for the branch's name. */}
                                <div className="flex items-center gap-1 shrink-0">
                                    <button onClick={() => handleEditBranchClick(branch)} className="p-2 hover:bg-blue-500/10 hover:text-blue-400 text-muted-foreground rounded-lg transition-colors" title="تعديل الفرع" aria-label={`تعديل ${branch.name}`}>
                                        <Settings size={16} />
                                    </button>
                                    <span className="w-px h-6 bg-border mx-3" aria-hidden="true" />
                                    <button onClick={() => handleDeleteBranch(branch.id, branch.name)} className="p-2 hover:bg-rose-500/10 hover:text-rose-500 text-muted-foreground rounded-lg transition-colors" title="حذف الفرع" aria-label={`حذف ${branch.name}`}>
                                        <Trash2 size={16} />
                                    </button>
                                </div>
                            </div>
                        ))}
                        {branches.length === 0 && (
                            <p className="text-center text-muted-foreground text-sm py-4">لا توجد فروع مضافة بعد.</p>
                        )}
                    </div>
                    <button onClick={() => setIsBranchModalOpen(true)} className="mt-4 w-full py-3 rounded-xl border border-dashed border-border text-muted-foreground hover:bg-muted hover:text-foreground transition-colors text-sm font-medium hover:border-rose-500/50 flex items-center justify-center gap-2">
                        <Plus size={16} /> إضافة فرع جديد
                    </button>
                </div>

                {/* Google Sheets Integration */}
                <div className="glass-card p-6 rounded-2xl flex flex-col">
                    <div className="flex items-center justify-between gap-3 mb-5 border-b border-emerald-500/20 pb-4">
                        <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                            <FileSpreadsheet className="text-emerald-400" size={24} />
                            مزامنة Google Sheets
                        </h2>
                        <span className={`text-xs font-bold rounded-full px-2.5 py-1 border flex items-center gap-1.5 ${syncEnabled && webhookUrl.trim() ? "text-emerald-400 border-emerald-500/30 bg-emerald-500/10" : "text-muted-foreground border-border bg-muted/40"}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${syncEnabled && webhookUrl.trim() ? "bg-emerald-400" : "bg-muted-foreground"}`} />
                            {syncEnabled && webhookUrl.trim() ? "مفعّلة" : "متوقفة"}
                        </span>
                    </div>

                    <div className="space-y-4 flex-1">
                        <div className="flex items-center justify-between gap-4 p-3.5 rounded-xl border border-border bg-card/50">
                            <div>
                                <p className="text-sm font-bold text-foreground" id="sheets-sync-label">المزامنة التلقائية</p>
                                <p className="text-xs text-muted-foreground mt-0.5">كل أمر عمل أو بيع يُنسخ إلى الشيت عند حفظه.</p>
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={syncEnabled}
                                aria-labelledby="sheets-sync-label"
                                onClick={() => setSyncEnabled(!syncEnabled)}
                                className={`relative inline-flex shrink-0 items-center w-11 h-6 rounded-full p-0.5 transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${syncEnabled ? 'bg-emerald-600' : 'bg-muted ring-1 ring-inset ring-border'}`}
                            >
                                <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform duration-200 ${syncEnabled ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0'}`} />
                            </button>
                        </div>

                        <div className="space-y-2">
                            <label htmlFor="sheets-url" className="text-sm font-medium text-muted-foreground">رابط سكريبت الشيت (Web app)</label>
                            <input
                                id="sheets-url"
                                type="text"
                                value={webhookUrl}
                                onChange={e => { setWebhookUrl(e.target.value); setSheetTest(null); }}
                                placeholder="https://script.google.com/macros/s/.../exec"
                                className="input-field text-left text-sm"
                                dir="ltr"
                                spellCheck={false}
                            />
                        </div>

                        {sheetTest && (
                            <p role="status" className={`text-sm rounded-xl px-3 py-2.5 border flex items-start gap-2 ${sheetTest.ok ? "text-emerald-400 border-emerald-500/30 bg-emerald-500/10" : "text-rose-400 border-rose-500/30 bg-rose-500/10"}`}>
                                {sheetTest.ok ? <CircleCheck size={16} className="mt-0.5 shrink-0" /> : <AlertCircle size={16} className="mt-0.5 shrink-0" />}
                                <span>{sheetTest.text}</span>
                            </p>
                        )}

                        <details className="group rounded-xl border border-border bg-muted/20 text-sm">
                            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-2 p-3.5 font-bold text-foreground">
                                طريقة الربط (مرة واحدة)
                                <ChevronDown size={16} className="text-muted-foreground transition-transform group-open:rotate-180" />
                            </summary>
                            <div className="px-3.5 pb-3.5">
                                <ol className="list-decimal ps-5 space-y-1.5 text-muted-foreground leading-relaxed">
                                    <li>افتح الشيت، ثم <span dir="ltr" className="inline-block text-foreground/90">Extensions → Apps Script</span>.</li>
                                    <li>لا تمسح <span dir="ltr" className="inline-block text-foreground/90">Code.gs</span> الموجود. اضغط + بجانب <span dir="ltr" className="inline-block text-foreground/90">Files</span> واختر <span dir="ltr" className="inline-block text-foreground/90">Script</span>، سمّه <span dir="ltr" className="inline-block text-foreground/90">sync</span>، والصق فيه سكريبت النظام ثم احفظ.</li>
                                    <li><span dir="ltr" className="inline-block text-foreground/90">Deploy → New deployment</span>، والنوع <span dir="ltr" className="inline-block text-foreground/90">Web app</span>.</li>
                                    <li><span dir="ltr" className="inline-block text-foreground/90">Execute as: Me</span> و <span dir="ltr" className="inline-block text-foreground/90">Who has access: Anyone</span>، ثم <span dir="ltr" className="inline-block text-foreground/90">Deploy</span> ووافق على الصلاحيات.</li>
                                    <li>انسخ رابط <span dir="ltr" className="inline-block text-foreground/90">Web app</span>، وآخره كلمة <span dir="ltr" className="inline-block text-foreground/90">exec</span>، والصقه في الخانة فوق.</li>
                                    <li>اضغط «اختبار الاتصال»، وإذا نجح فعّل المزامنة واحفظ.</li>
                                </ol>
                                <p className="mt-3 text-xs text-muted-foreground leading-relaxed">كل طلب يُكتب في ورقة فرعه («القطاع» أو «الصناعية»، وغيرهما ورقة باسم الفرع) تحت نفس الأعمدة، وتعديل الطلب يحدّث صفه نفسه. رفع ملف الأكسل من القائمة يمسح الورقة ويعيد كتابتها، فلا داعي له بعد تشغيل المزامنة.</p>
                                <button type="button" onClick={copySheetScript}
                                    className="mt-3 px-4 py-2 rounded-xl border border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10 font-bold text-sm flex items-center gap-2">
                                    {scriptCopied ? <CircleCheck size={16} /> : <Copy size={16} />}
                                    {scriptCopied ? "تم النسخ" : "نسخ سكريبت الشيت"}
                                </button>
                            </div>
                        </details>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-5">
                        <button
                            onClick={handleTestGoogle}
                            disabled={isTestingGoogle || !isAdmin || !webhookUrl.trim()}
                            title={isAdmin ? undefined : "متاح للمالك أو مدير النظام فقط"}
                            className="py-2.5 rounded-xl border border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10 transition flex items-center justify-center gap-2 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isTestingGoogle ? <Loader2 className="animate-spin" size={18} /> : <PlugZap size={18} />}
                            اختبار الاتصال
                        </button>
                        <button
                            onClick={handleSaveGoogleSettings}
                            disabled={isSavingGoogle || !isAdmin}
                            title={isAdmin ? undefined : "متاح للمالك أو مدير النظام فقط"}
                            className="py-2.5 rounded-xl bg-emerald-600 text-white hover:bg-emerald-500 transition flex items-center justify-center gap-2 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isSavingGoogle ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />}
                            حفظ الإعدادات
                        </button>
                    </div>
                </div>

                {/* Full backup (moved here from the customers page). */}
                {isAdmin && (
                    <div className="glass-card p-6 rounded-2xl lg:col-span-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                            <h2 className="text-xl font-bold text-foreground flex items-center gap-2"><DatabaseBackup className="text-purple-400" size={24} /> نسخة احتياطية كاملة</h2>
                            <p className="text-sm text-muted-foreground mt-1">ملف واحد فيه كل العملاء والسيارات وأوامر العمل والفروع والموظفين. احفظه في مكان آمن.</p>
                        </div>
                        <button onClick={async () => {
                                setBackingUp(true);
                                try { const r = await downloadFullBackup(); showSuccess("تم تحميل النسخة", `${r.clients.toLocaleString("en-US")} عميل، ${r.orders.toLocaleString("en-US")} أمر عمل.`); }
                                catch (err) { showError("فشل النسخ الاحتياطي", err instanceof Error ? err.message : String(err)); }
                                finally { setBackingUp(false); }
                            }} disabled={backingUp}
                            className="shrink-0 px-5 py-2.5 rounded-xl bg-card hover:bg-muted border border-border disabled:opacity-50 text-foreground font-bold flex items-center justify-center gap-2">
                            {backingUp ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />} تحميل النسخة
                        </button>
                    </div>
                )}

                {/* WhatsApp: not wired to anything yet. Hidden until it is (a «قريباً» card only took room). */}
                {false && <div className="glass-card p-6 rounded-2xl lg:col-span-2">
                    <div className="flex items-center justify-between gap-3 mb-4 border-b border-blue-500/20 pb-4">
                        <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                            <MessageCircle className="text-blue-400" size={24} />
                            ربط واتساب API
                        </h2>
                        <span className="text-xs font-bold rounded-full px-2.5 py-1 border text-amber-400 border-amber-500/30 bg-amber-500/10 flex items-center gap-1.5">
                            <Clock size={12} /> قريباً
                        </span>
                    </div>
                    <p className="text-sm text-muted-foreground mb-4">إرسال رسالة تلقائية للزبون عند استلام سيارته. هذا الربط لم يُفعّل بعد، والحقول أدناه للعرض فقط.</p>
                    <fieldset disabled className="grid grid-cols-1 md:grid-cols-2 gap-4 opacity-60">
                        <div className="space-y-2">
                            <label className="text-sm font-medium text-muted-foreground">مفتاح الربط (API Key)</label>
                            <input type="password" placeholder="************************" className="input-field text-left" dir="ltr" />
                        </div>
                        <div className="space-y-2">
                            <label className="text-sm font-medium text-muted-foreground">رسالة الترحيب الآلية</label>
                            <textarea placeholder="مرحباً [الاسم]، تم استلام سيارتك [النوع] وجاري العمل عليها..." className="input-field text-sm resize-none" rows={2} />
                        </div>
                    </fieldset>
                </div>}

                {/* Users Management */}
                <div className="glass-card p-6 rounded-2xl lg:col-span-2">
                    <h2 className="text-xl font-bold text-foreground mb-6 flex items-center gap-2 border-b border-border pb-4">
                        <Users className="text-cyan-500" size={24} />
                        إدارة المستخدمين النشطين
                    </h2>
                    
                    <div className="overflow-x-auto custom-scrollbar">
                        <table className="w-full text-right text-sm">
                            <thead>
                                <tr className="border-b border-border text-muted-foreground bg-card/30">
                                    <th className="py-3 px-4 font-medium">الاسم</th>
                                    <th className="py-3 px-4 font-medium text-center">الصلاحية (الولوج)</th>
                                    <th className="py-3 px-4 font-medium">رقم الهاتف</th>
                                    <th className="py-3 px-4 font-medium">تاريخ الإنضمام</th>
                                    <th className="py-3 px-4 font-medium text-left">إجراءات</th>
                                </tr>
                            </thead>
                            <tbody>
                                {employees.map(emp => (
                                    <tr key={emp.id} className="border-b border-border hover:bg-muted/20 transition-colors">
                                        <td className="py-4 px-4 font-bold text-foreground">
                                            <div className="flex items-center gap-2">
                                                <div className="w-8 h-8 rounded-full bg-cyan-950/30 text-cyan-500 flex items-center justify-center border border-cyan-900/50 font-mono text-xs shadow-sm">{emp.name.charAt(0)}</div>
                                                <div className="flex flex-col">
                                                    <span>{emp.name}</span>
                                                    <span className="text-xs text-muted-foreground font-mono font-normal mt-0.5" dir="ltr">@{emp.username || "—"}</span>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="py-4 px-4 text-center">
                                            <span className={`px-3 py-1.5 rounded-full text-xs font-bold border inline-block min-w-[80px] ${
                                                emp.role === 'Owner' ? 'bg-purple-500/10 text-purple-400 border-purple-500/20' :
                                                emp.role === 'Admin' ? 'bg-rose-500/10 text-rose-500 border-rose-500/20' :
                                                emp.role === 'BranchManager' ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' :
                                                emp.role === 'Supervisor' ? 'bg-blue-500/10 text-blue-500 border-blue-500/20' :
                                                'bg-emerald-500/10 text-emerald-500 border-emerald-500/20'
                                            }`}>
                                                {emp.role === 'Owner' ? 'مالك النظام' : emp.role === 'Admin' ? 'مدير عام' : emp.role === 'BranchManager' ? 'مدير فرع' : emp.role === 'Supervisor' ? 'مشرف شفت' : emp.role === 'Technician' ? 'فني' : 'استقبال'}
                                            </span>
                                        </td>
                                        <td className="py-4 px-4 text-muted-foreground font-mono" dir="ltr">{emp.phone || 'لا يوجد'}</td>
                                        <td className="py-4 px-4 text-muted-foreground font-mono text-xs">{new Date(emp.created_at).toLocaleDateString('en-GB')}</td>
                                        <td className="py-4 px-4 text-left">
                                            <div className="flex justify-end gap-2">
                                                {canManage(emp) && (
                                                    <button onClick={() => handleEditUserClick(emp)} className="text-blue-500 hover:bg-blue-500/10 p-1.5 rounded transition-colors text-xs font-bold border border-blue-500/20">تعديل</button>
                                                )}
                                                <a href={`/employees/${emp.id}`} className="text-cyan-400 hover:bg-cyan-500/10 p-1.5 rounded transition-colors text-xs font-bold border border-cyan-500/20">الملف</a>
                                                {canManage(emp) && emp.id !== employeeId && emp.role !== 'Owner' && (
                                                    <button onClick={() => handleDeleteUser(emp.auth_id, emp.name, emp.role)} className="ms-4 text-rose-500 hover:bg-rose-500/10 p-1.5 rounded transition-colors text-xs font-bold border border-rose-500/20" title="أرشفة الحساب وإيقاف دخوله">حذف</button>
                                                )}
                                                {!canManage(emp) && (
                                                    <span className="text-xs text-muted-foreground italic px-1">محمي</span>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                                {employees.length === 0 && (
                                    <tr>
                                        <td colSpan={5} className="text-center py-8 text-muted-foreground font-bold">لم يتم العثور على مستخدمين!</td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    
                    <div className="mt-4 flex justify-end">
                        <button 
                            onClick={() => setIsAddModalOpen(true)}
                            className="px-5 py-2.5 bg-cyan-600 hover:bg-cyan-500 text-white font-bold rounded-xl transition flex items-center gap-2 shadow-lg shadow-cyan-500/20"
                        >
                            <Plus size={18} /> إنشاء حساب دخول جديد
                        </button>
                    </div>
                </div>
            </div>

            {/* ADD BRANCH MODAL */}
            {isBranchModalOpen && (
                <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in" dir="rtl">
                    <form onSubmit={handleCreateBranch} className="bg-card border border-border w-full max-w-sm rounded-[24px] overflow-hidden shadow-2xl relative animate-in zoom-in duration-200 text-right">
                        <div className="p-5 border-b border-border bg-muted/30 flex justify-between items-center">
                            <h2 className="text-lg font-bold text-foreground">إضافة فرع جديد</h2>
                            <button type="button" onClick={() => setIsBranchModalOpen(false)} className="text-muted-foreground hover:bg-background p-1.5 rounded-lg transition-colors"><X size={18} /></button>
                        </div>
                        <div className="p-6 space-y-4">
                            <div>
                                <label className="text-sm font-bold text-muted-foreground block mb-2">اسم الفرع <span className="text-rose-500">*</span></label>
                                <input required type="text" value={branchData.name} onChange={e => setBranchData({...branchData, name: e.target.value})} className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-rose-500" placeholder="مثال: الفرع الشمالي" />
                            </div>
                            <div>
                                <label className="text-sm font-bold text-muted-foreground block mb-2">العنوان الجغرافي</label>
                                <input type="text" value={branchData.address} onChange={e => setBranchData({...branchData, address: e.target.value})} className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-rose-500" placeholder="مثال: الرياض - شارع التخصصي" />
                            </div>
                        </div>
                        <div className="p-4 border-t border-border bg-muted/30 flex gap-3">
                            <button type="submit" disabled={isSubmitting} className="flex-1 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white py-3 rounded-xl font-bold transition-colors shadow-lg shadow-rose-500/20">
                                {isSubmitting ? 'جاري الإضافة...' : 'حفظ الفرع'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* ADD EMPLOYEE MODAL */}
            {isAddModalOpen && (
                <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in" dir="rtl">
                    <form onSubmit={handleCreateUser} className="bg-card border border-cyan-900/40 rounded-[24px] w-full max-w-md max-h-[90vh] shadow-[0_0_50px_rgba(6,182,212,0.15)] overflow-hidden flex flex-col relative animate-in zoom-in duration-200 text-right">
                        <div className="p-6 border-b border-border bg-gradient-to-l from-slate-900 to-[#050505] flex items-center justify-between shrink-0">
                            <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                                <Users className="text-cyan-500" /> إضافة مستخدم جديد للنظام (Access)
                            </h2>
                            <button type="button" onClick={() => setIsAddModalOpen(false)} className="text-muted-foreground hover:text-foreground bg-muted p-1.5 rounded-lg border border-border">
                                <X size={20} />
                            </button>
                        </div>

                        <div className="p-6 space-y-4 overflow-y-auto w-full custom-scrollbar">
                            {formError && (
                                <div className="bg-rose-500/10 border border-rose-500/30 text-rose-500 p-3 rounded-xl text-sm flex gap-2">
                                    <AlertCircle size={18} className="shrink-0" />
                                    <span>{formError}</span>
                                </div>
                            )}
                            
                            <div className="space-y-2">
                                <label htmlFor="emp-name" className="text-sm font-medium text-muted-foreground">الاسم الكامل</label>
                                <input id="emp-name" name="name" required type="text" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500" placeholder="مثال: أحمد عبد الله" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} />
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="emp-username" className="text-sm font-medium text-muted-foreground">اسم المستخدم (لتسجيل الدخول)</label>
                                <input id="emp-username" name="username" required type="text" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500 text-left font-mono" dir="ltr" placeholder="مثال: ahmed123" value={formData.username} onChange={e => setFormData({...formData, username: e.target.value})} />
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="emp-password" className="text-sm font-medium text-muted-foreground">كلمة المرور المشفرة</label>
                                <input id="emp-password" name="password" required minLength={6} type="password" autoComplete="new-password" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500 font-mono text-left tracking-widest" dir="ltr" placeholder="••••••••" value={formData.password} onChange={e => setFormData({...formData, password: e.target.value})} />
                            </div>

                            {/* Stacks on phones — two selects side by side in a 360px-wide
                                modal truncated the role/branch names. */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-2">
                                <div className="space-y-2">
                                    <label htmlFor="emp-role" className="text-sm font-medium text-muted-foreground">المنصب الدقيق والصلاحية</label>
                                    <select id="emp-role" name="role" className="w-full bg-cyan-950/20 border border-cyan-900/50 font-bold rounded-xl p-3 text-cyan-400 focus:border-cyan-500" value={formData.role} onChange={e => setFormData({...formData, role: e.target.value as UserRole})}>
                                        <option value="Receptionist">موظف استقبال (يبيع)</option>
                                        <option value="Supervisor">مشرف شفت (ينظم ساحة الورشة)</option>
                                        <option value="Technician">فني (يشوف حسابه ومهامه فقط)</option>
                                        {/* Only a real admin may hand out admin-level roles — the server
                                            enforces the same rule, so hide what would just fail. */}
                                        {(isAdmin || formData.role === 'BranchManager') && <option value="BranchManager" disabled={!isAdmin}>مدير فرع (يدير فرعه فقط، ويضيف حساباته)</option>}
                                        {isAdmin && <option value="Admin">مدير عام (أقصى صلاحية)</option>}
                                        {employeeRole === 'Owner' && <option value="Owner">مالك النظام (صلاحية كاملة)</option>}
                                    </select>
                                </div>
                                <div className="space-y-2">
                                    <label htmlFor="emp-branch" className="text-sm font-medium text-muted-foreground">الفرع التابع له</label>
                                    <select id="emp-branch" name="branch_id" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500" value={scopeBranch || formData.branch_id} disabled={!!scopeBranch} onChange={e => setFormData({...formData, branch_id: e.target.value})}>
                                        {!scopeBranch && <option value="">-- كل الفروع (للمدراء) --</option>}
                                        {branches.filter(b => !scopeBranch || b.id === scopeBranch).map(b => (
                                            <option key={b.id} value={b.id}>{b.name}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="col-span-2 space-y-2">
                                    <label htmlFor="emp-phone" className="text-sm font-medium text-muted-foreground">رقم الجوال للتنبيهات</label>
                                    <input id="emp-phone" name="phone" type="tel" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500 font-mono text-left" dir="ltr" placeholder="07XXXXXXXXX" value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} />
                                </div>
                            </div>

                            <div className="space-y-3 border-t border-border pt-4 mt-4">
                                <h3 className="text-sm font-bold text-cyan-400">تحديد صلاحيات التبويبات والموديولات:</h3>
                                <p className="text-xs text-muted-foreground">حدد التبويبات التي تظهر لهذا الموظف. المالك والمدير العام يشاهدون كل التبويبات دائماً، و«المخزن الموحد» يظهر لكل الحسابات (الأسعار حسب الاختيار تحت).</p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                                    {APP_PAGES.filter(p => p.key !== 'inventory').map(p => (
                                        <label key={p.key} className="flex items-center gap-2 cursor-pointer bg-card/40 p-2.5 rounded-xl border border-border/50 hover:border-cyan-500/20 transition-colors">
                                            <input type="checkbox"
                                                checked={formData.allowed_pages.includes(p.key)}
                                                onChange={e => setFormData({
                                                    ...formData,
                                                    allowed_pages: e.target.checked
                                                        ? [...formData.allowed_pages, p.key]
                                                        : formData.allowed_pages.filter(k => k !== p.key)
                                                })}
                                                className="accent-cyan-500 w-4 h-4 rounded cursor-pointer" />
                                            <span className="text-foreground font-medium">{p.label}</span>
                                        </label>
                                    ))}
                                </div>
                                {isAdmin && <div className="bg-amber-500/5 p-3 rounded-xl border border-amber-500/20 text-xs space-y-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-foreground font-bold">أسعار المخزن الظاهرة لهذا الموظف</span>
                                        <span className="flex gap-3"><button type="button" onClick={() => setFormData({ ...formData, inventory_price_fields: [...ALL_PRICE_FIELDS] })} className="text-amber-400 hover:underline">الكل</button><button type="button" onClick={() => setFormData({ ...formData, inventory_price_fields: [] })} className="text-muted-foreground hover:underline">ولا سعر</button></span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {INVENTORY_PRICE_FIELDS.map(f => <label key={f.key} className="flex items-center gap-2 cursor-pointer bg-card/40 p-2 rounded-lg border border-border/50">
                                            <input type="checkbox" checked={formData.inventory_price_fields.includes(f.key)} onChange={e => setFormData({ ...formData, inventory_price_fields: e.target.checked ? [...formData.inventory_price_fields, f.key] : formData.inventory_price_fields.filter(k => k !== f.key) })} className="accent-amber-500 w-4 h-4 rounded cursor-pointer" />
                                            <span className="text-foreground font-medium whitespace-nowrap">{f.label}</span>
                                        </label>)}
                                    </div>
                                    <label className="flex items-center gap-2 cursor-pointer pt-2 border-t border-amber-500/20">
                                        <input type="checkbox" checked={formData.permission_inventory_prices} onChange={e => setFormData({ ...formData, permission_inventory_prices: e.target.checked })} className="accent-amber-500 w-4 h-4 rounded cursor-pointer" />
                                        <span className="text-foreground font-medium">إظهار المبالغ والإيرادات بالتقارير (تقارير المبيعات وسجل الفني والرقابة)</span>
                                    </label>
                                </div>}
                                {isAdmin && <label className="flex flex-wrap items-center gap-2 bg-rose-500/5 p-3 rounded-xl border border-rose-500/20 text-xs">
                                    <span className="text-foreground font-medium">أعلى نسبة خصم مسموحة لهذا الحساب (%)</span>
                                    <input type="text" inputMode="decimal" dir="ltr" value={formData.max_discount_percent} onChange={e => setFormData({ ...formData, max_discount_percent: e.target.value.replace(/[^\d.]/g, "") })} placeholder="بدون حد" className="input-field w-28 text-center text-sm" />
                                    <span className="text-muted-foreground basis-full">فارغ = بدون حد خاص (لا يتجاوز مجموع الفاتورة). المالك ومدير النظام بدون حد.</span>
                                </label>}
                            </div>
                        </div>

                        <div className="p-6 border-t border-border bg-card flex justify-end gap-3 shrink-0">
                            <button type="button" onClick={() => setIsAddModalOpen(false)} className="px-5 py-2.5 rounded-xl text-muted-foreground hover:bg-muted border border-transparent hover:border-border transition-colors font-medium">إلغاء الأمر</button>
                            <button type="submit" disabled={isSubmitting} className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold transition flex items-center gap-2 shadow-[0_0_15px_rgba(6,182,212,0.2)] disabled:opacity-50">
                                {isSubmitting ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />} صناعة وتخزين الحساب
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* EDIT EMPLOYEE MODAL */}
            {isEditModalOpen && (
                <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in" dir="rtl">
                    <form onSubmit={handleUpdateUser} className="bg-card border border-cyan-900/40 rounded-[24px] w-full max-w-md max-h-[90vh] shadow-[0_0_50px_rgba(6,182,212,0.15)] overflow-hidden flex flex-col relative animate-in zoom-in duration-200 text-right">
                        <div className="p-6 border-b border-border bg-gradient-to-l from-slate-900 to-[#050505] flex items-center justify-between shrink-0">
                            <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                                <Settings className="text-cyan-500" /> تعديل بيانات المستخدم
                            </h2>
                            <button type="button" onClick={() => {
                                setIsEditModalOpen(false);
                                setEditingEmployeeId(null);
                                setFormData({
                                    name: "",
                                    username: "",
                                    phone: "",
                                    password: "",
                                    role: "Receptionist",
                                    branch_id: "",
                                    permission_dashboard: true,
                                    permission_reception: true,
                                    permission_work_orders: true,
                                    permission_customers: true,
                                    permission_reports: true,
                                    permission_employees: false,
                                    permission_inventory_prices: false,
        inventory_price_fields: [...DEFAULT_PRICE_FIELDS] as string[],
                                    max_discount_percent: "",
                                    allowed_pages: [...DEFAULT_NEW_EMPLOYEE_PAGES]
                                });
                            }} className="text-muted-foreground hover:text-foreground bg-muted p-1.5 rounded-lg border border-border">
                                <X size={20} />
                            </button>
                        </div>

                        <div className="p-6 space-y-4 overflow-y-auto w-full custom-scrollbar">
                            {formError && (
                                <div className="bg-rose-500/10 border border-rose-500/30 text-rose-500 p-3 rounded-xl text-sm flex gap-2">
                                    <AlertCircle size={18} className="shrink-0" />
                                    <span>{formError}</span>
                                </div>
                            )}
                            
                            <div className="space-y-2">
                                <label htmlFor="edit-emp-name" className="text-sm font-medium text-muted-foreground">الاسم الكامل</label>
                                <input id="edit-emp-name" name="name" required type="text" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} />
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="edit-emp-username" className="text-sm font-medium text-muted-foreground">اسم المستخدم (لتسجيل الدخول)</label>
                                <input id="edit-emp-username" name="username" required type="text" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500 text-left font-mono" dir="ltr" value={formData.username} onChange={e => setFormData({...formData, username: e.target.value})} />
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="edit-emp-password" className="text-sm font-medium text-muted-foreground">كلمة المرور الجديدة (اختياري)</label>
                                <input id="edit-emp-password" name="password" minLength={6} type="password" autoComplete="new-password" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500 font-mono text-left tracking-widest" dir="ltr" placeholder="أدخل كلمة مرور جديدة للتغيير" value={formData.password} onChange={e => setFormData({...formData, password: e.target.value})} />
                            </div>

                            {/* Stacks on phones — two selects side by side in a 360px-wide
                                modal truncated the role/branch names. */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-2">
                                <div className="space-y-2">
                                    <label htmlFor="edit-emp-role" className="text-sm font-medium text-muted-foreground">الصلاحية</label>
                                    <select id="edit-emp-role" name="role" className="w-full bg-cyan-950/20 border border-cyan-900/50 font-bold rounded-xl p-3 text-cyan-400 focus:border-cyan-500" value={formData.role} onChange={e => setFormData({...formData, role: e.target.value as UserRole})}>
                                        <option value="Receptionist">موظف استقبال (يبيع)</option>
                                        <option value="Supervisor">مشرف شفت (ينظم ساحة الورشة)</option>
                                        <option value="Technician">فني (يشوف حسابه ومهامه فقط)</option>
                                        {/* Only a real admin may hand out admin-level roles — the server
                                            enforces the same rule, so hide what would just fail. */}
                                        {(isAdmin || formData.role === 'BranchManager') && <option value="BranchManager" disabled={!isAdmin}>مدير فرع (يدير فرعه فقط، ويضيف حساباته)</option>}
                                        {isAdmin && <option value="Admin">مدير عام (أقصى صلاحية)</option>}
                                        {employeeRole === 'Owner' && <option value="Owner">مالك النظام (صلاحية كاملة)</option>}
                                    </select>
                                </div>
                                <div className="space-y-2">
                                    <label htmlFor="edit-emp-branch" className="text-sm font-medium text-muted-foreground">الفرع التابع له</label>
                                    <select id="edit-emp-branch" name="branch_id" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500" value={scopeBranch || formData.branch_id} disabled={!!scopeBranch} onChange={e => setFormData({...formData, branch_id: e.target.value})}>
                                        {!scopeBranch && <option value="">-- كل الفروع (للمدراء) --</option>}
                                        {branches.filter(b => !scopeBranch || b.id === scopeBranch).map(b => (
                                            <option key={b.id} value={b.id}>{b.name}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="col-span-2 space-y-2">
                                    <label htmlFor="edit-emp-phone" className="text-sm font-medium text-muted-foreground">رقم الجوال</label>
                                    <input id="edit-emp-phone" name="phone" type="tel" className="w-full bg-background border border-border rounded-xl p-3 text-foreground focus:border-cyan-500 font-mono text-left" dir="ltr" placeholder="07XXXXXXXXX" value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} />
                                </div>
                            </div>

                            <div className="space-y-3 border-t border-border pt-4 mt-4">
                                <h3 className="text-sm font-bold text-cyan-400">تحديد صلاحيات التبويبات والموديولات:</h3>
                                <p className="text-xs text-muted-foreground">حدد التبويبات التي تظهر لهذا الموظف. المالك والمدير العام يشاهدون كل التبويبات دائماً، و«المخزن الموحد» يظهر لكل الحسابات (الأسعار حسب الاختيار تحت).</p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                                    {APP_PAGES.filter(p => p.key !== 'inventory').map(p => (
                                        <label key={p.key} className="flex items-center gap-2 cursor-pointer bg-card/40 p-2.5 rounded-xl border border-border/50 hover:border-cyan-500/20 transition-colors">
                                            <input type="checkbox"
                                                checked={formData.allowed_pages.includes(p.key)}
                                                onChange={e => setFormData({
                                                    ...formData,
                                                    allowed_pages: e.target.checked
                                                        ? [...formData.allowed_pages, p.key]
                                                        : formData.allowed_pages.filter(k => k !== p.key)
                                                })}
                                                className="accent-cyan-500 w-4 h-4 rounded cursor-pointer" />
                                            <span className="text-foreground font-medium">{p.label}</span>
                                        </label>
                                    ))}
                                </div>
                                {isAdmin && <div className="bg-amber-500/5 p-3 rounded-xl border border-amber-500/20 text-xs space-y-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-foreground font-bold">أسعار المخزن الظاهرة لهذا الموظف</span>
                                        <span className="flex gap-3"><button type="button" onClick={() => setFormData({ ...formData, inventory_price_fields: [...ALL_PRICE_FIELDS] })} className="text-amber-400 hover:underline">الكل</button><button type="button" onClick={() => setFormData({ ...formData, inventory_price_fields: [] })} className="text-muted-foreground hover:underline">ولا سعر</button></span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {INVENTORY_PRICE_FIELDS.map(f => <label key={f.key} className="flex items-center gap-2 cursor-pointer bg-card/40 p-2 rounded-lg border border-border/50">
                                            <input type="checkbox" checked={formData.inventory_price_fields.includes(f.key)} onChange={e => setFormData({ ...formData, inventory_price_fields: e.target.checked ? [...formData.inventory_price_fields, f.key] : formData.inventory_price_fields.filter(k => k !== f.key) })} className="accent-amber-500 w-4 h-4 rounded cursor-pointer" />
                                            <span className="text-foreground font-medium whitespace-nowrap">{f.label}</span>
                                        </label>)}
                                    </div>
                                    <label className="flex items-center gap-2 cursor-pointer pt-2 border-t border-amber-500/20">
                                        <input type="checkbox" checked={formData.permission_inventory_prices} onChange={e => setFormData({ ...formData, permission_inventory_prices: e.target.checked })} className="accent-amber-500 w-4 h-4 rounded cursor-pointer" />
                                        <span className="text-foreground font-medium">إظهار المبالغ والإيرادات بالتقارير (تقارير المبيعات وسجل الفني والرقابة)</span>
                                    </label>
                                </div>}
                                {isAdmin && <label className="flex flex-wrap items-center gap-2 bg-rose-500/5 p-3 rounded-xl border border-rose-500/20 text-xs">
                                    <span className="text-foreground font-medium">أعلى نسبة خصم مسموحة لهذا الحساب (%)</span>
                                    <input type="text" inputMode="decimal" dir="ltr" value={formData.max_discount_percent} onChange={e => setFormData({ ...formData, max_discount_percent: e.target.value.replace(/[^\d.]/g, "") })} placeholder="بدون حد" className="input-field w-28 text-center text-sm" />
                                    <span className="text-muted-foreground basis-full">فارغ = بدون حد خاص (لا يتجاوز مجموع الفاتورة). المالك ومدير النظام بدون حد.</span>
                                </label>}
                            </div>
                        </div>

                        <div className="p-6 border-t border-border bg-card flex justify-end gap-3 shrink-0">
                            <button type="button" onClick={() => {
                                setIsEditModalOpen(false);
                                setEditingEmployeeId(null);
                                setFormData({
                                    name: "",
                                    username: "",
                                    phone: "",
                                    password: "",
                                    role: "Receptionist",
                                    branch_id: "",
                                    permission_dashboard: true,
                                    permission_reception: true,
                                    permission_work_orders: true,
                                    permission_customers: true,
                                    permission_reports: true,
                                    permission_employees: false,
                                    permission_inventory_prices: false,
        inventory_price_fields: [...DEFAULT_PRICE_FIELDS] as string[],
                                    max_discount_percent: "",
                                    allowed_pages: [...DEFAULT_NEW_EMPLOYEE_PAGES]
                                });
                            }} className="px-5 py-2.5 rounded-xl text-muted-foreground hover:bg-muted border border-transparent hover:border-border transition-colors font-medium">إلغاء الأمر</button>
                            <button type="submit" disabled={isSubmitting} className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold transition flex items-center gap-2 shadow-[0_0_15px_rgba(37,99,235,0.2)] disabled:opacity-50">
                                {isSubmitting ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />} تحديث البيانات
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Edit Branch Modal */}
            {isEditBranchModalOpen && (
                <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-[24px] w-full max-w-md max-h-[90vh] overflow-y-auto animate-in fade-in zoom-in duration-200 text-right">
                        <div className="p-6 border-b border-border flex justify-between items-center">
                            <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                                <Settings className="text-blue-500" size={22} /> تعديل بيانات الفرع
                            </h2>
                            <button onClick={() => { setIsEditBranchModalOpen(false); setEditingBranch(null); setBranchData({ name: "", address: "" }); }} className="p-1.5 bg-muted rounded-lg border border-border hover:bg-rose-500/10 hover:text-rose-500 transition-colors">
                                <X size={18} />
                            </button>
                        </div>
                        <form onSubmit={handleUpdateBranch} className="p-6 space-y-4">
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">اسم الفرع *</label>
                                <input
                                    type="text" required
                                    value={branchData.name}
                                    onChange={e => setBranchData({...branchData, name: e.target.value})}
                                    className="w-full bg-muted border border-border rounded-xl px-4 py-2.5 text-foreground focus:outline-none focus:border-blue-500"
                                    placeholder="مثال: فرع القطاع"
                                />
                            </div>
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">عنوان الفرع</label>
                                <input
                                    type="text"
                                    value={branchData.address}
                                    onChange={e => setBranchData({...branchData, address: e.target.value})}
                                    className="w-full bg-muted border border-border rounded-xl px-4 py-2.5 text-foreground focus:outline-none focus:border-blue-500"
                                    placeholder="مثال: شارع الصناعة"
                                />
                            </div>
                            <div className="pt-2 flex gap-3">
                                <button type="submit" disabled={isSubmitting} className="flex-1 bg-blue-600 hover:bg-blue-500 text-white py-2.5 rounded-xl font-bold transition-colors flex items-center justify-center gap-2">
                                    {isSubmitting ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />} حفظ التعديل
                                </button>
                                <button type="button" onClick={() => { setIsEditBranchModalOpen(false); setEditingBranch(null); setBranchData({ name: "", address: "" }); }} className="flex-1 bg-muted text-foreground py-2.5 rounded-xl font-bold transition-colors">إلغاء</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
