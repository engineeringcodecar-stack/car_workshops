"use client";

import { branchLabel } from "@/lib/branchLabel";
import { showError } from "@/lib/alerts";
import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/lib/supabase";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/AuthProvider";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import {
    LayoutDashboard,
    Wrench,
    FileText,
    Settings,
    ChevronLeft,
    ChevronRight,
    Menu,
    X,
    Building2,
    LogOut,
    Users,
    ClipboardList,
    FileSpreadsheet,
    Package,
    ClipboardCheck,
    UserCircle,
    Landmark,
    TrendingUp,
    ListTodo,
    Target,
    UserRound,
    ShieldAlert,
    PackageSearch,
    Search,
    HandCoins,
    Megaphone,
    ReceiptText,
    Trophy,
    Banknote,
    PackagePlus,
} from "lucide-react";
import GlobalSearch from "./GlobalSearch";
import ThemeToggle from "./ThemeToggle";
import NotificationBell from "./NotificationBell";
import { PAGE_KEY_BY_HREF } from "@/lib/pages";
import { isPartsBranchName } from "@/lib/partsRequests";

const LOGO_BG = "bg-gradient-to-br from-rose-500 via-red-500 to-rose-700";
const ACCENT_BTN = "bg-rose-600 hover:bg-rose-500 text-white";

/** The pages of the spare-parts branch menu; the rest belong to the workshop branches. */
const PARTS_BRANCH_PAGES = ["/dashboard", "/reception", "/parts-requests", "/workshop-parts", "/inventory", "/reports", "/settings"];

export function Sidebar() {
    const pathname = usePathname();
    const {
        signOut,
        employeeRole,
        employeeBranchId,
        setEmployeeBranchId,
        permissionDashboard,
        permissionReception,
        permissionWorkOrders,
        permissionCustomers,
        permissionReports,
        permissionEmployees,
        allowedPages,
        permissions,
        employeeId,
        employeeBranchIds,
        switchMyBranch
    } = useAuth();
    const { t } = useLanguage();
    const [isCollapsed, setIsCollapsed] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);

    // The collapsed state is remembered, and the page beside the menu takes the freed width
    // (ClientBody pads <main> by --sidebar-w).
    const [collapseRead, setCollapseRead] = useState(false);
    useEffect(() => {
        let cancelled = false;
        Promise.resolve().then(() => {
            if (cancelled) return;
            try { if (localStorage.getItem("sidebarCollapsed") === "1") setIsCollapsed(true); } catch { /* private mode */ }
            setCollapseRead(true);
        });
        return () => { cancelled = true; };
    }, []);
    useEffect(() => {
        document.documentElement.style.setProperty("--sidebar-w", isCollapsed ? "72px" : "16rem");
        if (collapseRead) try { localStorage.setItem("sidebarCollapsed", isCollapsed ? "1" : "0"); } catch { /* private mode */ }
    }, [isCollapsed, collapseRead]);

    // Ctrl+K (or «/» outside a text field) opens the search from any page.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const el = e.target as HTMLElement | null;
            const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
            if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) { e.preventDefault(); setSearchOpen(true); }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    const [isMobileOpen, setIsMobileOpen] = useState(false);
    const [branches, setBranches] = useState<{id: string, name: string}[]>([]);

    // Every account needs the branch names: the parts-branch tab depends on the active branch.
    useEffect(() => {
        if (!employeeRole) return;
        supabase.from('branches').select('id, name').then(({data}) => {
            if (data) setBranches(data);
        });
    }, [employeeRole]);
    const isAdminRole = employeeRole === 'Owner' || employeeRole === 'Admin';
    // The branch picker: Owner/Admin every branch (and «كل الفروع»); an account given several branches
    // (الإعدادات → الحسابات → الفروع) only those, and switching moves the account there (switch_my_branch).
    const myBranches = new Set([...(employeeBranchIds || []), ...(employeeBranchId ? [employeeBranchId] : [])]);
    const pickable = isAdminRole ? branches : branches.filter(b => myBranches.has(b.id));
    const canPickBranch = isAdminRole ? branches.length > 0 : pickable.length > 1;
    const pickBranch = async (id: string) => {
        if (isAdminRole) { setEmployeeBranchId(id); return; }
        if (!id || id === employeeBranchId) return;
        const err = await switchMyBranch(id);
        if (err) { showError("ما تغيّر الفرع", err); return; }
        window.location.reload();
    };
    // طلبات قطع الغيار: only while the active branch is the spare-parts branch (with no branch
    // picked, an admin sees it when such a branch exists).
    // Inside the spare-parts branch the menu is the branch's own short list (Abbas's design):
    // الرئيسية، البيع والاستقبال، طلبات قطع الغيار، المخزن، الفواتير، الإعدادات (+ حسابي).
    const inPartsBranch = !!employeeBranchId && isPartsBranchName(branches.find(b => b.id === employeeBranchId)?.name);
    const partsTabVisible = employeeBranchId
        ? isPartsBranchName(branches.find(b => b.id === employeeBranchId)?.name)
        : isAdminRole && branches.some(b => isPartsBranchName(b.name));

    // Open tasks badge on «مهامي»: on every page change, when the window comes back into view,
    // when a page says the tasks changed («tasks-changed»), and every two minutes.
    const [openTasks, setOpenTasks] = useState(0);
    const [taskTick, setTaskTick] = useState(0);
    const bumpTasks = useCallback(() => setTaskTick(t => t + 1), []);
    useEffect(() => {
        const onVisible = () => { if (document.visibilityState === "visible") bumpTasks(); };
        window.addEventListener("tasks-changed", bumpTasks);
        document.addEventListener("visibilitychange", onVisible);
        const timer = setInterval(bumpTasks, 120000);
        return () => { window.removeEventListener("tasks-changed", bumpTasks); document.removeEventListener("visibilitychange", onVisible); clearInterval(timer); };
    }, [bumpTasks]);
    useEffect(() => {
        if (!employeeId) return;
        let cancelled = false;
        // Let the system write today's automatic sales tasks first (does nothing for non-receptionists).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- employee_tasks / the rpc are newer than the generated types
        Promise.resolve((supabase as any).rpc('refresh_my_sales_tasks')).catch(() => null).then(() => (supabase as any).from('employee_tasks').select('id', { count: 'exact', head: true })
            .eq('employee_id', employeeId).neq('status', 'مكتملة').is('deleted_at', null)
            ).then(({ count, error }: { count: number | null; error: unknown }) => { if (!cancelled) setOpenTasks(error ? 0 : count || 0); });
        return () => { cancelled = true; };
    }, [employeeId, pathname, taskTick]);

    // TODO: Update translations in dictionaries.ts, for now using hardcoded fallback or safe common keys
    // categorized navItems mimicking an ERP system like Odoo
    type NavCategory = {
        title: string;
        items: { href: string; label: string; icon: React.ReactNode; roles?: string[] }[];
    };
    
    const navCategories: NavCategory[] = [
        {
            title: "الرئيسية",
            items: [
                // الرئيسية is the home: its card section already surfaces what the employee
                // has to do today, goals and shop-floor summary, so it leads the list.
                { href: "/dashboard", label: "الرئيسية", icon: <LayoutDashboard size={20} /> },
                { href: "/my/goals", label: "أهدافي", icon: <Target size={20} /> },
                { href: "/my/tasks", label: "مهامي", icon: <ListTodo size={20} /> },
                // المساعد الذكي مخفي مؤقتاً من القائمة (الكود جاهز — يُعاد تفعيله بإزالة التعليق).
                // { href: "/assistant", label: "المساعد الذكي", icon: <Sparkles size={20} />, roles: ["Owner", "Admin"] },
            ]
        },
        {
            title: "العمل اليومي",
            items: [
                { href: "/reception", label: inPartsBranch ? "البيع والاستقبال" : "الاستقبال وأوامر العمل", icon: <ClipboardList size={20} /> },
                { href: "/parts-requests", label: "طلبات قطع الغيار", icon: <PackageSearch size={20} /> },
                { href: "/workshop-parts", label: "قطع لأوامر الورشة", icon: <PackagePlus size={20} /> },
                { href: "/work-orders", label: "ساحة الورشة", icon: <Wrench size={20} /> },
                { href: "/audit", label: "التدقيق والمحاسبة", icon: <ClipboardCheck size={20} />, roles: ["Owner", "Admin", "BranchManager", "Supervisor"] },
            ]
        },
        {
            title: "العملاء",
            items: [
                { href: "/customers", label: "سجل العملاء والمركبات", icon: <Users size={20} /> },
                { href: "/contracts", label: "العقود", icon: <Landmark size={20} /> },
                { href: "/credit", label: "الآجل", icon: <HandCoins size={20} /> },
            ]
        },
        {
            title: "المخزن",
            items: [
                { href: "/inventory", label: "المخزن الموحد", icon: <Package size={20} />, roles: ["Owner", "Admin"] },
                { href: "/sales-statement", label: "كشف مبيعات", icon: <ReceiptText size={20} />, roles: ["Owner", "Admin"] },
                { href: "/top-sellers", label: "الأكثر مبيعاً", icon: <Trophy size={20} />, roles: ["Owner", "Admin"] },
                { href: "/murabba-finance", label: "مالية المربع (لايف)", icon: <Banknote size={20} />, roles: ["Owner", "Admin"] },
                { href: "/suggestions", label: "قوائم الموظفين والخانات", icon: <FileSpreadsheet size={20} /> },
            ]
        },
        {
            title: "التقارير",
            items: [
                { href: "/reports", label: "الفواتير", icon: <FileText size={20} />, roles: ["Owner", "Admin", "BranchManager", "Supervisor"] },
                { href: "/financial-reports", label: "التقارير المالية", icon: <FileSpreadsheet size={20} />, roles: ["Owner", "Admin"] },
                { href: "/sales-reports", label: "تقارير المبيعات", icon: <TrendingUp size={20} />, roles: ["Owner", "Admin", "BranchManager", "Supervisor"] },
                { href: "/technician-report", label: "تقرير الفنيين", icon: <Wrench size={20} />, roles: ["Owner", "Admin", "BranchManager", "Supervisor"] },
                { href: "/sales-plan", label: "خطة المبيعات الشهرية", icon: <Target size={20} />, roles: ["Owner", "Admin", "BranchManager", "Supervisor"] },
            ]
        },
        {
            title: "الإدارة",
            items: [
                { href: "/hr/employees", label: "الموظفون", icon: <UserCircle size={20} />, roles: ["Owner", "Admin"] },
                // «الدوام» hidden from the menu (shifts come from the fingerprint device); /attendance stays for the owner by link.
                { href: "/goals", label: "المهام الشهرية", icon: <Target size={20} />, roles: ["Owner", "Admin"] },
                { href: "/announcements", label: "التبليغات", icon: <Megaphone size={20} />, roles: ["Owner", "Admin"] },
                { href: "/oversight", label: "الرقابة الإدارية", icon: <ShieldAlert size={20} />, roles: ["Owner", "Admin", "BranchManager"] },
                // { href: "/whatsapp", label: "ربط الواتساب والجدوى", icon: <MessageSquare size={20} /> },
                { href: "/settings", label: "الإعدادات", icon: <Settings size={20} /> },
            ]
        },
        {
            // Every employee's own page, opened from the session (see src/app/my).
            title: "حسابي",
            items: [
                { href: "/my/profile", label: "حسابي الشخصي", icon: <UserRound size={20} /> },
            ]
        },
        /* -- مخفية مؤقتاً لتبسيط النظام بناءً على طلب العميل --
        {
            title: "المالية والتحليلات (Finance & Analytics)",
            items: [
                { href: "/reports", label: "الفواتير (PDF)", icon: <FileText size={20} />, roles: ["Owner", "Admin", "Supervisor"] },
                { href: "/financial-reports", label: "السجلات والدفاتر (Excel)", icon: <FileText size={20} />, roles: ["Owner", "Admin", "Supervisor"] },
                { href: "/accounting", label: "النظام المحاسبي", icon: <Wallet size={20} />, roles: ["Owner", "Admin"] },
                { href: "/analytics", label: "تحليلات الأداء الحيّة", icon: <PieChart size={20} /> },
            ]
        },
        {
            title: "الموارد البشرية والإدارة (HR & Admin)",
            items: [
                { href: "/employees", label: "طاقم العمل", icon: <UserCircle size={20} />, roles: ["Owner", "Admin"] },
                { href: "/payroll", label: "مسير الرواتب", icon: <CalendarDays size={20} />, roles: ["Owner", "Admin"] },
                { href: "/alerts", label: "مركز التنبيهات والأحداث", icon: <Bell size={20} /> },
                { href: "/documents", label: "أرشيف المستندات والوثائق", icon: <FolderOpen size={20} /> },
            ]
        },
        {
            title: "النظام (System)",
            items: [
                { href: "/settings", label: t.common.settings || "الإعدادات", icon: <Settings size={20} />, roles: ["Owner", "Admin"] },
            ]
        }
        */
    ];

    // Every page this account may open; the menu then narrows it to the parts-branch list there.
    const permittedCategories = navCategories.map(category => ({
        ...category,
        items: category.items.filter(item => {
            // «مهامي» and «حسابي الشخصي» belong to everyone with an employee record.
            if (item.href.startsWith('/my/')) return !!employeeId;
            // A technician account sees only its own pages.
            if (employeeRole === 'Technician') return false;
            // «قطع لأوامر الورشة» (20261312): the parts counter hands items to the workshop's open orders.
            // Same people as the parts requests; the database checks the branch on every add.
            if (item.href === '/parts-requests' || item.href === '/workshop-parts') {
                if (!partsTabVisible) return false;
                if (isAdminRole) return true;
                // Whoever works the parts counter (reception) follows its requests too.
                return Array.isArray(allowedPages)
                    ? allowedPages.includes('parts-requests') || allowedPages.includes('reception')
                    : !!permissionReception;
            }

            // Owner and Admin always see every tab.
            if (employeeRole === 'Owner' || employeeRole === 'Admin') return true;
            // «الدوام» (everyone's shifts, edits): Owner and Admin only, whatever tabs are ticked.
            if (item.href === '/attendance') return false;
            // «الأهداف» (goals and bonuses for everyone): Owner and Admin only.
            if (item.href === '/goals') return false;
            // «كشف مبيعات» and «الأكثر مبيعاً» (sales, cost and profit of every branch): Owner and Admin only.
            if (item.href === '/sales-statement' || item.href === '/top-sellers' || item.href === '/murabba-finance') return false;
            // «التبليغات» (writing to everyone): Owner and Admin only.
            if (item.href === '/announcements') return false;
            // A branch manager always has the accounts, plan and sales pages of their branch.
            if (employeeRole === 'BranchManager' && ['/settings', '/sales-plan', '/sales-reports', '/oversight'].includes(item.href)) return true;
            // الرقابة الإدارية: branch managers always; anyone else only when the tab is ticked
            // (their own branch's log; the database decides the same in audit_log_scope).
            if (item.href === '/oversight') return Array.isArray(allowedPages) && allowedPages.includes('oversight');

            // «الآجل»: the same people the database lets read the client ledger (credit_can_read,
            // migration 20261241): whoever closes invoices, or holds the audit / customers /
            // financial-reports tab (legacy accounts: as their audit and customers tabs).
            if (item.href === '/credit') {
                if ((permissions || []).includes('audit.close')) return true;
                if (Array.isArray(allowedPages)) return ['audit', 'customers', 'financial-reports'].some(k => allowedPages.includes(k));
                return employeeRole === 'Supervisor' || employeeRole === 'BranchManager' || !!permissionReception || !!permissionWorkOrders || !!permissionCustomers;
            }

            // Per-tab permissions (الإعدادات → صلاحيات التبويبات): when configured,
            // the allowed_pages list is the single source of truth for this employee.
            const key = PAGE_KEY_BY_HREF[item.href];
            if (Array.isArray(allowedPages)) {
                return key ? allowedPages.includes(key) : false;
            }

            // Legacy fallback for accounts saved before per-tab permissions existed.
            if (item.href === '/dashboard') return !!permissionDashboard;
            if (item.href === '/assistant') return false;
            if (item.href === '/reception') return !!permissionReception;
            if (item.href === '/work-orders') return !!permissionWorkOrders;
            if (item.href === '/audit') return employeeRole === 'Supervisor' || employeeRole === 'BranchManager' || !!permissionWorkOrders || !!permissionReception;
            if (item.href === '/customers') return !!permissionCustomers;
            if (item.href === '/reports') return !!permissionReports;
            // تقرير الفنيين: مخفي عن الموظفين افتراضياً — يظهر فقط لمن يُمنح التبويب صراحةً.
            if (item.href === '/technician-report') return false;
            if (item.href === '/financial-reports') return false;
            if (item.href === '/sales-reports') return employeeRole === 'Supervisor' || employeeRole === 'BranchManager';
            if (item.href === '/sales-plan') return employeeRole === 'Supervisor' || employeeRole === 'BranchManager';
            // The stock was opened to every account on 2026-12-06; an account saved since follows its ticked tabs.
            if (item.href === '/inventory') return true;
            if (item.href === '/hr/employees') return false;
            // العقود: money on credit — only for staff explicitly granted the tab.
            if (item.href === '/contracts') return false;
            if (item.href === '/settings') return !!permissionEmployees;

            return true;
        })
    })).filter(category => category.items.length > 0);

    const authorizedCategories = inPartsBranch
        ? permittedCategories.map(c => ({ ...c, items: c.items.filter(i => i.href.startsWith('/my/') || PARTS_BRANCH_PAGES.includes(i.href)) }))
            .filter(c => c.items.length > 0) // no heading left with nothing under it
        : permittedCategories;
    // Ctrl+K still reaches every permitted page, so an owner on the parts branch can jump anywhere.
    const allowedItems = permittedCategories.flatMap(c => c.items);
    const searchProps = {
        open: searchOpen, onClose: () => setSearchOpen(false),
        pages: allowedItems.map(i => ({ href: i.href, label: i.label, icon: i.icon })),
        canOrders: allowedItems.some(i => i.href === "/reception" || i.href === "/work-orders"),
        canCustomers: allowedItems.some(i => i.href === "/customers"),
        branchName: branches.find(b => b.id === employeeBranchId)?.name,
        canAllBranches: isAdminRole,
    };

    const sidebarBg = "bg-card/95 backdrop-blur-xl border-l border-border";

    return (
        <>
            {/* ── Mobile Header ── */}
            <header className={`print:hidden lg:hidden fixed top-0 right-0 left-0 h-16 ${sidebarBg} border-b border-border z-50 flex items-center justify-between px-4`}>
                <div className="flex items-center gap-3">
                    <div className={`w-9 h-9 rounded-xl ${LOGO_BG} flex items-center justify-center shadow-lg shadow-rose-500/20`}>
                        <Building2 className="text-white" size={18} />
                    </div>
                    <div className="flex flex-col">
                        <span className="font-display font-bold text-xs text-foreground leading-none">هندسة السيارات</span>
                        {canPickBranch ? (
                            <select 
                                className="text-xs bg-transparent text-rose-400 font-bold outline-none cursor-pointer w-max mt-0.5"
                                value={employeeBranchId || ""}
                                onChange={(e) => pickBranch(e.target.value)}
                            >
                                {isAdminRole && <option value="" className="bg-popover text-foreground">كل الفروع</option>}
                                {pickable.map(b => (
                                    <option key={b.id} value={b.id} className="bg-popover text-foreground">{branchLabel(b.name)}</option>
                                ))}
                            </select>
                        ) : (
                            <span className="text-xs text-rose-400 mt-0.5">إدارة الورشة المتكامل</span>
                        )}
                    </div>
                </div>
                <div className="flex items-center gap-1">
                    <button onClick={() => setSearchOpen(true)} aria-label="بحث" className="p-2 hover:bg-muted rounded-lg transition-colors text-muted-foreground"><Search size={20} /></button>
                    <NotificationBell direction="down" align="left" />
                    <button
                        onClick={() => setIsMobileOpen(!isMobileOpen)}
                        className="p-2 hover:bg-slate-800/40 rounded-lg transition-colors text-muted-foreground"
                    >
                        {isMobileOpen ? <X size={22} /> : <Menu size={22} />}
                    </button>
                </div>
            </header>

            {/* ── Mobile Overlay ── */}
            {isMobileOpen && (
                <div
                    className="lg:hidden fixed inset-0 bg-card/80 backdrop-blur-sm z-40"
                    onClick={() => setIsMobileOpen(false)}
                />
            )}

            {/* ── Mobile Drawer ── */}
            <aside
                className={`print:hidden lg:hidden fixed top-16 right-0 h-[calc(100vh-4rem)] ${sidebarBg} z-40 transition-transform duration-300 ease-in-out w-72 flex flex-col ${
                    isMobileOpen ? "translate-x-0" : "translate-x-full"
                }`}
            >
                <nav className="flex-1 p-3 mt-2 overflow-y-auto overflow-x-hidden">
                    {canPickBranch && (
                        <div className="mb-4 px-3 py-2 bg-rose-500/5 rounded-xl border border-rose-500/10">
                            <label className="text-xs font-bold text-rose-400 block mb-1">الفرع النشط:</label>
                            <select
                                className="w-full bg-transparent text-sm font-bold text-foreground outline-none cursor-pointer"
                                value={employeeBranchId || ""}
                                onChange={(e) => pickBranch(e.target.value)}
                            >
                                {isAdminRole && <option value="" className="bg-popover text-foreground">كل الفروع</option>}
                                {pickable.map(b => (
                                    <option key={b.id} value={b.id} className="bg-popover text-foreground">{branchLabel(b.name)}</option>
                                ))}
                            </select>
                        </div>
                    )}
                    {authorizedCategories.map((category, idx) => (
                        <div key={idx} className="mb-6 last:mb-0">
                            <h3 className="px-3 mb-2 text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                {category.title}
                            </h3>
                            <div className="space-y-1">
                                {category.items.map((item) => {
                                    const isActive = pathname === item.href || (item.href === '/my/profile' && !!employeeId && pathname === `/employees/${employeeId}`);
                                    return (
                                        <Link
                                            key={item.href}
                                            href={item.href}
                                            onClick={() => setIsMobileOpen(false)}
                                            className={`sidebar-item ${isActive ? "active" : ""}`}
                                        >
                                            <span className={isActive ? "text-rose-400" : "text-muted-foreground"}>
                                                {item.icon}
                                            </span>
                                            <span className={`font-medium text-sm ${isActive ? "text-foreground" : "text-muted-foreground"}`}>
                                                {item.label}
                                            </span>
                                            {item.href === "/my/tasks" && openTasks > 0 && <span className="mr-auto min-w-5 h-5 px-1.5 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center">{openTasks > 9 ? "9+" : openTasks}</span>}
                                        </Link>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </nav>
                <div className="p-3 border-t border-border space-y-2">
                    <ThemeToggle />
                    <button
                        onClick={() => signOut()}
                        className="sidebar-item w-full text-rose-500 hover:bg-rose-500/10 justify-start"
                    >
                        <LogOut size={20} />
                        <span className="font-medium text-sm ml-2">{t.common.logout}</span>
                    </button>
                </div>
            </aside>

            {/* ── Desktop Sidebar ── */}
            <aside
                className={`print:hidden hidden lg:flex flex-col fixed top-0 right-0 h-screen ${sidebarBg} z-40 transition-all duration-300 ${
                    isCollapsed ? "w-[72px]" : "w-64"
                }`}
            >
                {/* Logo */}
                <div className="h-[70px] flex items-center border-b border-border px-3 shrink-0 justify-between">
                    <div className="flex items-center gap-3 overflow-hidden">
                        <div className={`w-10 h-10 rounded-xl ${LOGO_BG} flex items-center justify-center shrink-0 shadow-lg shadow-rose-500/20`}>
                            <Building2 className="text-white" size={20} />
                        </div>
                        {!isCollapsed && (
                            <div className="flex flex-col min-w-0">
                                <span className="font-display font-bold text-sm text-foreground leading-none truncate">هندسة السيارات</span>
                                {canPickBranch ? (
                                    <select 
                                        className="text-xs bg-transparent text-rose-400 font-bold outline-none cursor-pointer w-full mt-1 truncate"
                                        value={employeeBranchId || ""}
                                        onChange={(e) => pickBranch(e.target.value)}
                                    >
                                        {isAdminRole && <option value="" className="bg-popover text-foreground">كل الفروع</option>}
                                        {pickable.map(b => (
                                            <option key={b.id} value={b.id} className="bg-popover text-foreground">{branchLabel(b.name)}</option>
                                        ))}
                                    </select>
                                ) : (
                                    <span className="text-xs text-rose-400 mt-1 truncate">إدارة الورشة المتكامل</span>
                                )}
                            </div>
                        )}
                    </div>
                    {!isCollapsed && (
                        <div className="shrink-0 pl-1">
                            <NotificationBell direction="down" align="right" />
                        </div>
                    )}
                </div>

                {/* Collapse Toggle */}
                <button
                    onClick={() => setIsCollapsed(!isCollapsed)}
                    aria-label={isCollapsed ? "توسيع القائمة" : "طي القائمة"}
                    className={`absolute -left-3 top-[54px] w-6 h-6 ${ACCENT_BTN} rounded-full flex items-center justify-center shadow-md shadow-rose-500/30 transition-all`}
                >
                    {isCollapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
                </button>

                {/* Search */}
                <div className="px-3 pt-3">
                    <button onClick={() => setSearchOpen(true)} title="بحث (Ctrl+K)"
                        className={`w-full h-10 rounded-xl border border-border bg-background/40 hover:border-rose-500/40 text-muted-foreground text-sm flex items-center gap-2 transition-colors ${isCollapsed ? "justify-center" : "px-3"}`}>
                        <Search size={17} />
                        {!isCollapsed && <><span className="flex-1 text-right">بحث…</span><kbd dir="ltr" className="text-xs font-sans border border-border rounded px-1.5 py-0.5">Ctrl K</kbd></>}
                    </button>
                </div>

                {/* Nav */}
                <nav className="flex-1 p-3 mt-1 overflow-y-auto overflow-x-hidden custom-scrollbar">
                    {authorizedCategories.map((category, idx) => (
                        <div key={idx} className={`${isCollapsed ? "mb-2" : "mb-6"} last:mb-0`}>
                            {!isCollapsed ? (
                                <h3 className="px-3 mb-2 text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                    {category.title}
                                </h3>
                            ) : (
                                idx !== 0 && <div className="h-px bg-muted/50 my-2 mx-2" />
                            )}
                            <div className="space-y-1">
                                {category.items.map((item) => {
                                    const isActive = pathname === item.href || (item.href === '/my/profile' && !!employeeId && pathname === `/employees/${employeeId}`);
                                    return (
                                        <Link
                                            key={item.href}
                                            href={item.href}
                                            title={isCollapsed ? item.label : undefined}
                                            className={`sidebar-item relative ${isActive ? "active" : ""} ${isCollapsed ? "justify-center px-2" : ""}`}
                                        >
                                            <span className={isActive ? "text-rose-400" : "text-muted-foreground"}>
                                                {item.icon}
                                            </span>
                                            {!isCollapsed && (
                                                <span className={`font-medium text-sm ${isActive ? "text-foreground" : "text-muted-foreground"} whitespace-nowrap`}>
                                                    {item.label}
                                                </span>
                                            )}
                                            {isCollapsed && item.href === "/my/tasks" && openTasks > 0 && <span className="absolute top-1 left-1 w-2.5 h-2.5 rounded-full bg-rose-500" />}
                                            {!isCollapsed && item.href === "/my/tasks" && openTasks > 0 && <span className="mr-auto min-w-5 h-5 px-1.5 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center">{openTasks > 9 ? "9+" : openTasks}</span>}
                                        </Link>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </nav>

                {/* Footer */}
                <div className="p-3 shrink-0 border-t border-border space-y-2">
                    {isCollapsed && (
                        <div className="flex items-center justify-center px-1 mb-2">
                            <NotificationBell direction="up" align="right" />
                        </div>
                    )}
                    {!isCollapsed && <ThemeToggle />}
                    <button
                        onClick={() => signOut()}
                        title={isCollapsed ? t.common.logout : undefined}
                        className={`sidebar-item w-full text-rose-500 hover:bg-rose-500/10 ${isCollapsed ? "justify-center px-2" : "justify-start"}`}
                    >
                        <LogOut size={20} />
                        {!isCollapsed && <span className="font-medium text-sm ml-2">{t.common.logout}</span>}
                    </button>
                </div>
            </aside>
            <GlobalSearch {...searchProps} />
        </>
    );
}
