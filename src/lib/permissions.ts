// The permission tree (الإعدادات → الصلاحيات). One place lists every tab, in the sidebar's order,
// with the actions inside it. A tab is a page key in employees.allowed_pages (see pages.ts); an
// action is a key in employees.permissions, checked by the page AND by the database
// (public.has_permission). Owner/Admin hold every permission. A new action is added here once,
// and it appears in the settings tree and in the role templates.
import { APP_PAGES } from "@/lib/pages";

export type PermissionAction = { key: string; label: string; hint?: string };
export type PermissionPage = { page: string; label: string; actions: PermissionAction[] };
export type PermissionSection = { title: string; pages: PermissionPage[] };

const label = (page: string) => APP_PAGES.find(p => p.key === page)?.label ?? page;
const tab = (page: string, actions: PermissionAction[] = []): PermissionPage => ({ page, label: label(page), actions });

export const PERMISSION_TREE: PermissionSection[] = [
    { title: "الرئيسية", pages: [tab("dashboard")] },
    {
        title: "العمل اليومي", pages: [
            tab("reception", [
                { key: "orders.create", label: "يفتح أمر عمل جديد" },
                { key: "orders.handover", label: "يسلّم الأمر للمشرف", hint: "يختار مشرف الفرع ويوصله إشعار" },
                { key: "orders.reopen", label: "يرجّع الأمر المنتهي للعمل", hint: "وإذا فاتورته مغلقة تنفتح من جديد (تنسجل بالرقابة)" },
                { key: "orders.delete", label: "يحذف أمر عمل أو فاتورة", hint: "من الاستقبال وسجل العملاء" },
                { key: "orders.move_branch", label: "ينقل الأمر لفرع ثاني" },
            ]),
            tab("parts-requests", [
                { key: "parts.cancel", label: "يلغي طلب القطعة أو يرجّعه" },
                { key: "parts.archive", label: "يأرشف الطلب", hint: "يختفي من القائمة" },
            ]),
            tab("work-orders", [
                { key: "orders.receive", label: "يستلم الأمر ويجهز المواد", hint: "يختار الفني والخانة" },
                { key: "orders.start", label: "يبدأ العمل" },
                { key: "orders.finish", label: "ينهي الخدمة", hint: "الأمر يروح للتدقيق والمحاسبة" },
            ]),
            tab("audit", [
                { key: "audit.close", label: "يغلق ويحاسب الفاتورة", hint: "الخصم ضمن حد الخصم مالته" },
                { key: "audit.exclude", label: "يحذف فاتورة من المحاسبة ويرجّعها", hint: "أمر العمل يبقى" },
            ]),
        ],
    },
    {
        title: "العملاء", pages: [
            tab("customers", [
                { key: "customers.delete", label: "يحذف عميل", hint: "ويه سياراته؛ زياراته تحتاج «يحذف أمر عمل» هم" },
                { key: "customers.move_contract", label: "ينقل سيارة بين العملاء والعقود", hint: "هي وكل أوراق عملها" },
            ]),
            tab("contracts", [
                { key: "contracts.payment_add", label: "يسجّل دفعة من الجهة" },
                { key: "contracts.payment_delete", label: "يحذف أو يعدّل دفعة" },
                { key: "contracts.received", label: "يحوّل الواصل إلى آجل", hint: "مراجعة الواصل على فواتير العقد المغلقة" },
                { key: "contracts.share", label: "رابط مشاهدة للجهة", hint: "ينشئه أو يغيّره أو يوقفه" },
            ]),
        ],
    },
    {
        title: "المخزن", pages: [
            tab("inventory", [
                { key: "inventory.price_sell", label: "يشوف سعر البيع", hint: "العام والتعبئات والخاص والجملة" },
                { key: "inventory.price_purchase", label: "يشوف سعر الشراء", hint: "سعر الشراء وآخر شراء" },
                { key: "inventory.add", label: "يضيف مادة جديدة" },
                { key: "inventory.edit", label: "يعدّل المادة", hint: "الاسم والتعبئة والرصيد والأسعار اللي يشوفها" },
                { key: "inventory.delete", label: "يحذف مادة" },
                { key: "inventory.import", label: "استيراد وتحديث المخزن من المربع", hint: "يحدّث الأعداد لفرعه؛ الأسعار والمواد الجديدة تحتاج سعر البيع والشراء هم" },
                { key: "inventory.all_branches", label: "كل الفروع", hint: "بدونها فرعه بس" },
                { key: "inventory.summary", label: "الملخص المخزني", hint: "قيمة المخزن والمبيعات والراكد لكل الفروع" },
                { key: "inventory.orders", label: "طلب البضاعة", hint: "طلبيات الشركات والأفرع وتصديرها، ونقل المادة لشركة ثانية" },
            ]),
            tab("suggestions"),
        ],
    },
    {
        title: "التقارير", pages: [
            tab("reports"), tab("financial-reports"),
            tab("sales-reports", [{ key: "reports.amounts", label: "يشوف المبالغ والإيرادات", hint: "تقارير المبيعات وسجل الفني والرقابة" }]),
            tab("technician-report"),
            tab("sales-plan", [{ key: "sales_plan.edit", label: "يحدد هدف الشهر وبنوده", hint: "لفرعه بس" }]),
        ],
    },
    {
        title: "الإدارة", pages: [
            tab("hr", [
                { key: "hr.edit", label: "يضيف ويعدّل سجلات الموظفين", hint: "ويستوردها من حسابات الدخول" },
                { key: "hr.attendance", label: "يسجّل الدوام ويعدّله" },
                { key: "hr.delete", label: "يحذف سجل موظف" },
            ]),
            tab("oversight"),
            tab("settings", [
                { key: "settings.users_add", label: "ينشئ حساب", hint: "لفرعه، وبدون حسابات المدراء" },
                { key: "settings.users_edit", label: "يعدّل الحسابات", hint: "الاسم والرمز والتبويبات" },
                { key: "settings.users_delete", label: "يحذف حساب" },
            ]),
        ],
    },
];

export const ACTION_KEYS = PERMISSION_TREE.flatMap(s => s.pages.flatMap(p => p.actions.map(a => a.key)));

/** Keep only known action keys (used server-side before storing). */
export function sanitizePermissions(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return ACTION_KEYS.filter(k => value.includes(k));
}

/** Inventory price columns an account sees, from its two price permissions. */
export const SELL_PRICE_COLUMNS = ["sell_price", "price_unit1", "price_unit2", "price_unit3", "special_price", "price_wholesale"];
export const PURCHASE_PRICE_COLUMNS = ["purchase_price", "last_purchase_price"];
export function priceColumnsFor(permissions: string[]): string[] {
    return [
        ...(permissions.includes("inventory.price_sell") ? SELL_PRICE_COLUMNS : []),
        ...(permissions.includes("inventory.price_purchase") ? PURCHASE_PRICE_COLUMNS : []),
    ];
}

/** A starting point per job (Abbas's roles); the owner then ticks or unticks anything. */
export const ROLE_TEMPLATES: Record<string, { pages: string[]; permissions: string[] }> = {
    Receptionist: {
        pages: ["dashboard", "reception", "parts-requests", "suggestions", "work-orders", "audit", "customers", "reports", "inventory"],
        // receive/start/finish for now: receptionists run the floor until the supervisors have accounts.
        permissions: ["inventory.price_sell", "orders.create", "orders.handover", "orders.receive", "orders.start", "orders.finish", "orders.reopen", "orders.delete", "audit.close", "audit.exclude", "parts.cancel"],
    },
    Supervisor: {
        pages: ["dashboard", "reception", "parts-requests", "suggestions", "work-orders", "audit", "customers", "reports", "inventory", "sales-reports", "sales-plan"],
        permissions: ["inventory.price_sell", "orders.create", "orders.receive", "orders.start", "orders.finish", "orders.reopen", "orders.delete", "audit.close", "audit.exclude", "parts.cancel", "parts.archive"],
    },
    BranchManager: {
        pages: ["dashboard", "reception", "parts-requests", "suggestions", "work-orders", "audit", "customers", "contracts", "reports", "inventory", "sales-reports", "sales-plan", "settings"],
        permissions: ["inventory.price_sell", "inventory.price_purchase", "inventory.add", "inventory.edit", "inventory.delete", "reports.amounts", "orders.create", "orders.handover", "orders.receive", "orders.start", "orders.finish", "orders.reopen", "orders.delete", "orders.move_branch", "contracts.payment_add", "audit.close", "audit.exclude", "parts.cancel", "parts.archive", "sales_plan.edit", "settings.users_add", "settings.users_edit", "settings.users_delete"],
    },
    Technician: { pages: [], permissions: [] },
};
