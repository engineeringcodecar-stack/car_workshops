"use server";

import type { SupabaseClient, User } from "@supabase/supabase-js";
import { normalizeIraqiPhone, phoneProblem } from "@/lib/validate";
import { Database, UserRole } from "@/lib/types";
import { requireAdmin, requireUserManager } from "@/lib/supabase-server";
import { isAppsScriptUrl, postToSheet, sheetProblemText } from "@/lib/sheetsPost";
import { sanitizePageKeys } from "@/lib/pages";
import { priceColumnsFor, ROLE_TEMPLATES, sanitizePermissions } from "@/lib/permissions";

/** Tabs only an Owner/Admin hands out: they open other people's records (HR) and the audit log. */
const OWNER_ONLY_TABS = ["hr", "oversight"];
/** The tabs to store. Another manager's choice keeps the owner-only tabs as the account had them. */
function pagesFrom(requested: string[] | undefined, isAdmin: boolean, had: unknown): string[] | null {
    if (!requested) return null;
    const pages = sanitizePageKeys(requested);
    if (isAdmin) return pages;
    const kept = Array.isArray(had) ? had.filter((p): p is string => typeof p === "string" && OWNER_ONLY_TABS.includes(p)) : [];
    return [...pages.filter(p => !OWNER_ONLY_TABS.includes(p)), ...kept];
}

/** A refusal that says what was tried and which permission the owner gives for it. */
const NO_PERMISSION = (what: string, label: string) => `${what} يحتاج صلاحية «${label}» من المالك (الإعدادات ← الصلاحيات ← الإعدادات).`;

/** The stored permission columns: the action keys, and the two older columns kept in step with them
 *  (the report functions read permission_inventory_prices; inventory_price_fields is the old list). */
function permissionColumns(value: unknown) {
    const permissions = sanitizePermissions(value);
    return {
        permissions,
        permission_inventory_prices: permissions.includes("reports.amounts"),
        inventory_price_fields: priceColumnsFor(permissions),
    };
}

// Roles a non-admin user-manager (branch manager, or a holder of the «الموظفون» permission)
// may neither grant nor touch — except their own account, which keeps its role.
const PRIVILEGED_ROLES: UserRole[] = ["Owner", "Admin", "BranchManager"];
const OUTSIDE_BRANCH = "هذا الموظف ليس من فرعك. تقدر تدير حسابات فرعك فقط.";

// listUsers() returns one page (50 by default) — walk every page.
async function listAllAuthUsers(supabaseAdmin: SupabaseClient<Database>) {
    const perPage = 1000;
    const users: User[] = [];
    for (let page = 1; ; page++) {
        const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
        if (error) return { users, error };
        users.push(...data.users);
        if (data.users.length < perPage) return { users, error: null };
    }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "No branch" reaches here as an empty string from the "كل الفروع" option, and has
 * been seen as the literal strings "null"/"undefined". Those are all truthy enough to
 * slip past `|| null` and reach Postgres, which rejects them with
 * `invalid input syntax for type uuid`. Only a real uuid is passed through.
 */
const cleanBranchId = (value?: string | null): string | null =>
    value && UUID_RE.test(value.trim()) ? value.trim() : null;

/**
 * Employee phone (optional): when given it must be an Iraqi mobile, stored as 07XXXXXXXXX,
 * and not already on another active account.
 */
async function checkEmployeePhone(supabaseAdmin: SupabaseClient<Database>, raw: string | undefined, exceptAuthId?: string):
    Promise<{ ok: true; value: string | null } | { ok: false; error: string }> {
    if (!String(raw ?? "").trim()) return { ok: true, value: null };
    const issue = phoneProblem(String(raw));
    if (issue) return { ok: false, error: issue };
    const phone = normalizeIraqiPhone(String(raw));
    let q = supabaseAdmin.from('employees').select('name, auth_id').eq('phone', phone).is('archived_at', null).limit(1);
    if (exceptAuthId) q = q.neq('auth_id', exceptAuthId);
    const { data } = await q;
    if (data && data.length > 0) return { ok: false, error: `رقم الهاتف مسجّل على حساب آخر (${data[0].name || 'موظف'}).` };
    return { ok: true, value: phone };
}

/** Discount ceiling in percent: empty = none; otherwise a number from 0 to 100. */
function parseDiscountCap(value: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
    const raw = String(value ?? "").trim();
    if (raw === "") return { ok: true, value: null };
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100) return { ok: false, error: "نسبة الخصم المسموحة يجب أن تكون بين 0 و 100." };
    return { ok: true, value: n };
}

/** employees.branch_ids (20261281): the branches an account may switch between, its own branch first.
 *  Only from an Owner/Admin; one branch (or none) is stored as [] = its branch only. */
function branchIdsFor(home: string | null, extra: unknown): string[] {
    if (!home) return [];
    const re = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ids = [...new Set([home, ...(Array.isArray(extra) ? extra.filter((x): x is string => typeof x === "string" && re.test(x)) : [])])];
    return ids.length > 1 ? ids : [];
}

// Admin Server Action to securely instantiate employees with usernames and permissions
export async function createEmployeeAccount(formData: {
    name: string;
    username: string;
    phone: string;
    role: UserRole;
    password?: string;
    branch_id?: string | null;
    permission_dashboard?: boolean;
    permission_reception?: boolean;
    permission_work_orders?: boolean;
    permission_customers?: boolean;
    permission_reports?: boolean;
    permission_employees?: boolean;
    permission_inventory_prices?: boolean;
    inventory_price_fields?: string[];
    permissions?: string[];
    max_discount_percent?: string | number | null;
    allowed_pages?: string[];
    branch_ids?: string[];
}) {
    // SECURITY: server actions are public POST endpoints — verify the caller may
    // manage users before touching the service-role client (which bypasses RLS).
    const guard = await requireUserManager();
    if (!guard.ok) return { success: false, error: guard.error };
    const { supabaseAdmin, isAdmin, role: callerRole, scopeBranch } = guard;
    if (!isAdmin && !guard.permissions.includes("settings.users_add")) return { success: false, error: NO_PERMISSION("إنشاء حساب", "ينشئ حساب") };

    // A user-manager who isn't Owner/Admin cannot mint an Owner/Admin/branch-manager account,
    // which would otherwise turn the permission flag into a self-promotion path.
    if (!isAdmin && PRIVILEGED_ROLES.includes(formData.role)) {
        return { success: false, error: "لا يمكنك إنشاء حساب بصلاحية مالك أو مدير نظام أو مدير فرع." };
    }
    // Only the Owner may create another Owner.
    if (formData.role === "Owner" && callerRole !== "Owner") {
        return { success: false, error: "إنشاء حساب بصلاحية المالك مسموح للمالك فقط." };
    }

    const cap = parseDiscountCap(formData.max_discount_percent);
    if (!cap.ok) return { success: false, error: cap.error };
    const phoneCheck = await checkEmployeePhone(supabaseAdmin, formData.phone);
    if (!phoneCheck.ok) return { success: false, error: phoneCheck.error };

    try {
        const cleanUsername = formData.username.trim().toLowerCase();
        const dummyEmail = `${cleanUsername}@workshop.local`;
        console.log("Starting Auth Creation for username:", cleanUsername, "email:", dummyEmail);

        // 1. Create Auth User
        const passwordToUse = formData.password || "workshop123";
        const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
            email: dummyEmail,
            password: passwordToUse,
            email_confirm: true,
            user_metadata: { name: formData.name }
        });

        if (authError) {
            console.error("Auth Error:", authError);
            return { success: false, error: authError.message };
        }

        const authUser = authData.user;
        console.log("Auth User created successfully:", authUser.id);

        // 2. Create Employee Record
        const { error: dbError } = await supabaseAdmin
            .from('employees')
            .insert({
                auth_id: authUser.id,
                name: formData.name,
                username: cleanUsername,
                role: formData.role,
                phone: phoneCheck.value,
                // A branch-scoped manager always creates accounts in their own branch.
                branch_id: scopeBranch ?? cleanBranchId(formData.branch_id),
                permission_dashboard: formData.permission_dashboard ?? true,
                permission_reception: formData.permission_reception ?? true,
                permission_work_orders: formData.permission_work_orders ?? true,
                permission_customers: formData.permission_customers ?? true,
                permission_reports: formData.permission_reports ?? true,
                permission_employees: formData.permission_employees ?? false,
                // The action permissions (الصلاحيات): only an Owner/Admin grants them.
                // From a branch manager: the job's default template.
                ...permissionColumns(isAdmin ? formData.permissions : ROLE_TEMPLATES[formData.role]?.permissions ?? []),
                ...(isAdmin && cap.value !== null ? { max_discount_percent: cap.value } : {}),
                ...(isAdmin ? { branch_ids: branchIdsFor(cleanBranchId(formData.branch_id), formData.branch_ids) } : {}),
                allowed_pages: pagesFrom(formData.allowed_pages, isAdmin, [])
            });

        if (dbError) {
            console.error("Database Insert Error:", dbError);
            // Rollback auth user creation if DB insert fails
            await supabaseAdmin.auth.admin.deleteUser(authUser.id);
            return { success: false, error: dbError.message };
        }

        console.log("Employee Record Created Successfully.");
        return { success: true };
    } catch (e: unknown) {
        console.error("Critical Exception:", e);
        return { success: false, error: e instanceof Error ? e.message : "An unexpected error occurred." };
    }
}

// Admin Server Action to update an employee
export async function updateEmployeeAccount(
    authId: string,
    formData: {
        name: string;
        username: string;
        phone: string;
        role: UserRole;
        password?: string;
        branch_id?: string | null;
        permission_dashboard?: boolean;
        permission_reception?: boolean;
        permission_work_orders?: boolean;
        permission_customers?: boolean;
        permission_reports?: boolean;
        permission_employees?: boolean;
        permission_inventory_prices?: boolean;
        inventory_price_fields?: string[];
    permissions?: string[];
        max_discount_percent?: string | number | null;
        allowed_pages?: string[];
        branch_ids?: string[];
    }
) {
    const guard = await requireUserManager();
    if (!guard.ok) return { success: false, error: guard.error };
    const { supabaseAdmin, userId, isAdmin, role: callerRole, scopeBranch } = guard;

    const { data: target, error: targetError } = await supabaseAdmin
        .from("employees")
        .select("role, branch_id, phone, allowed_pages")
        .eq("auth_id", authId)
        .maybeSingle();
    if (targetError) return { success: false, error: targetError.message };

    // A non-admin editing their own account keeps their role, branch and tabs.
    const keepAccess = !isAdmin && authId === userId;
    if (!isAdmin && !keepAccess && !guard.permissions.includes("settings.users_edit")) return { success: false, error: NO_PERMISSION("تعديل الحساب", "يعدّل الحسابات") };
    if (scopeBranch && !keepAccess && target?.branch_id !== scopeBranch) {
        return { success: false, error: OUTSIDE_BRANCH };
    }

    // Only the Owner may edit an Owner account (password reset included) or grant the role.
    if (callerRole !== "Owner") {
        if (target?.role === "Owner") {
            return { success: false, error: "لا يمكنك تعديل حساب المالك." };
        }
        if (formData.role === "Owner") {
            return { success: false, error: "منح صلاحية المالك مسموح للمالك فقط." };
        }
    }

    if (!isAdmin && !keepAccess) {
        // Non-admin managers may not edit an Owner/Admin/branch-manager account (that would let
        // them reset the owner's password) nor promote anyone into those roles.
        if (target && PRIVILEGED_ROLES.includes(target.role)) {
            return { success: false, error: "لا يمكنك تعديل حساب المالك أو مدير النظام أو مدير فرع." };
        }
        if (PRIVILEGED_ROLES.includes(formData.role)) {
            return { success: false, error: "لا يمكنك منح صلاحية مالك أو مدير نظام أو مدير فرع." };
        }
    }

    const cap = parseDiscountCap(formData.max_discount_percent);
    if (!cap.ok) return { success: false, error: cap.error };
    // A number saved before this check existed is kept as it is until someone changes it.
    const phoneUnchanged = String(formData.phone ?? "").trim() === String(target?.phone ?? "").trim();
    const phoneCheck: { ok: true; value: string | null } | { ok: false; error: string } = phoneUnchanged
        ? { ok: true, value: target?.phone ?? null }
        : await checkEmployeePhone(supabaseAdmin, formData.phone, authId);
    if (!phoneCheck.ok) return { success: false, error: phoneCheck.error };

    try {
        const cleanUsername = formData.username.trim().toLowerCase();
        const dummyEmail = `${cleanUsername}@workshop.local`;

        // 1. Update Auth User if password is provided
        const updatePayload: {
            email: string;
            user_metadata: { name: string };
            password?: string;
        } = {
            email: dummyEmail,
            user_metadata: { name: formData.name }
        };
        if (formData.password && formData.password.trim().length > 0) {
            updatePayload.password = formData.password;
        }

        const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(authId, updatePayload);
        if (authError) return { success: false, error: authError.message };

        // 2. Update Employee Record
        const { error: dbError } = await supabaseAdmin
            .from('employees')
            .update(keepAccess ? {
                name: formData.name,
                username: cleanUsername,
                phone: phoneCheck.value,
            } : {
                name: formData.name,
                username: cleanUsername,
                role: formData.role,
                phone: phoneCheck.value,
                branch_id: scopeBranch ?? cleanBranchId(formData.branch_id),
                permission_dashboard: formData.permission_dashboard ?? true,
                permission_reception: formData.permission_reception ?? true,
                permission_work_orders: formData.permission_work_orders ?? true,
                permission_customers: formData.permission_customers ?? true,
                permission_reports: formData.permission_reports ?? true,
                permission_employees: formData.permission_employees ?? false,
                ...(isAdmin ? { ...permissionColumns(formData.permissions), max_discount_percent: cap.value,
                    branch_ids: branchIdsFor(cleanBranchId(formData.branch_id), formData.branch_ids) } : {}),
                allowed_pages: pagesFrom(formData.allowed_pages, isAdmin, target?.allowed_pages)
            })
            .eq('auth_id', authId);

        if (dbError) return { success: false, error: dbError.message };

        return { success: true };
    } catch (e: unknown) {
        return { success: false, error: e instanceof Error ? e.message : "An unexpected error occurred." };
    }
}

// Admin Server Action to delete an employee
export async function deleteEmployeeAccount(authId: string) {
    const guard = await requireUserManager();
    if (!guard.ok) return { success: false, error: guard.error };
    const { supabaseAdmin, userId, isAdmin, role: callerRole, scopeBranch } = guard;
    if (!isAdmin && !guard.permissions.includes("settings.users_delete")) return { success: false, error: NO_PERMISSION("حذف الحساب", "يحذف حساب") };

    // Guard against an admin deleting their own account and locking themselves out.
    if (authId === userId) {
        return { success: false, error: "لا يمكنك حذف حسابك الشخصي." };
    }

    const { data: target, error: targetError } = await supabaseAdmin
        .from("employees")
        .select("id, role, branch_id")
        .eq("auth_id", authId)
        .maybeSingle();
    if (targetError) return { success: false, error: targetError.message };

    if (scopeBranch && target?.branch_id !== scopeBranch) {
        return { success: false, error: OUTSIDE_BRANCH };
    }
    // Owner accounts are never deleted from the app (the button is hidden too); that is done in the database.
    if (target?.role === "Owner") {
        return { success: false, error: "لا يمكن حذف حساب المالك من النظام." };
    }
    if (!isAdmin && target && PRIVILEGED_ROLES.includes(target.role)) {
        return { success: false, error: "لا يمكنك حذف حساب المالك أو مدير النظام أو مدير فرع." };
    }

    try {
        // 1. Block the login first, so a removed employee can't keep signing in
        //    even if a later step fails.
        const { error: banError } = await supabaseAdmin.auth.admin.updateUserById(authId, { ban_duration: "876000h" });
        if (banError) return { success: false, error: banError.message };

        // 2. Archive the employee record instead of deleting it: work orders, tasks and targets
        //    point at it (a hard delete failed on any employee with work orders, and would wipe
        //    their tasks). The row keeps the name for old orders; it loses its login and username
        //    and drops out of every list. Undo the ban if this step fails.
        const { error: dbError } = await supabaseAdmin
            .from('employees')
            .update({ auth_id: null, username: null, archived_at: new Date().toISOString() })
            .eq('auth_id', authId);

        if (dbError) {
            await supabaseAdmin.auth.admin.updateUserById(authId, { ban_duration: "none" });
            return { success: false, error: "تعذّر أرشفة الموظف. تأكد من تشغيل تحديث قاعدة البيانات الأخير." };
        }

        // An HR record linked to this login is unlinked too (20261205); a missing column is ignored.
        if (target?.id) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- hr_employees is newer than the generated types
            await (supabaseAdmin as any).from("hr_employees").update({ account_id: null }).eq("account_id", target.id);
        }

        // 3. Delete the login itself (no longer linked to the employee row, so nothing cascades).
        const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(authId);

        if (authError) {
            return {
                success: false,
                error: "تم أرشفة الموظف وإيقاف دخوله، لكن تعذّر حذف حساب الدخول نهائياً.",
            };
        }

        return { success: true };
    } catch (e: unknown) {
        return { success: false, error: e instanceof Error ? e.message : "An unexpected error occurred." };
    }
}

// Admin Server Action to fetch auth user emails
export async function getAuthEmails() {
    const guard = await requireAdmin();
    if (!guard.ok) return { success: false, data: [] };
    const { supabaseAdmin } = guard;

    try {
        const { users, error } = await listAllAuthUsers(supabaseAdmin);
        if (error) return { success: false, data: [] };

        return {
            success: true,
            data: users.map(u => ({ id: u.id, email: u.email }))
        };
    } catch {
        return { success: false, data: [] };
    }
}

// Admin Server Action to list app users (employees joined with their auth email).
// Replaces the previously-missing `/api/users` route handler.
export async function listAppUsers() {
    const guard = await requireUserManager();
    if (!guard.ok) return { success: false, error: guard.error, users: [] };
    const { supabaseAdmin, scopeBranch } = guard;

    try {
        let query = supabaseAdmin
            .from("employees")
            .select("id, auth_id, name, role")
            .is("archived_at", null)
            .order("name", { ascending: true });
        if (scopeBranch) query = query.eq("branch_id", scopeBranch);
        const { data: employees, error: empError } = await query;

        if (empError) return { success: false, error: empError.message, users: [] };

        const { users: authUsers, error: authError } = await listAllAuthUsers(supabaseAdmin);
        if (authError) return { success: false, error: authError.message, users: [] };

        const emailByAuthId = new Map(authUsers.map(u => [u.id, u.email ?? ""]));

        const users = (employees ?? [])
            .filter(e => e.auth_id)
            .map(e => ({
                id: e.auth_id as string,
                employee_id: e.id,
                name: e.name,
                role: e.role,
                email: emailByAuthId.get(e.auth_id as string) ?? "",
            }));

        return { success: true, users };
    } catch (e: unknown) {
        return {
            success: false,
            error: e instanceof Error ? e.message : "An unexpected error occurred.",
            users: [],
        };
    }
}

const NOT_APPS_SCRIPT = "الرابط ليس رابط Google Apps Script. انسخ رابط «Web app» من النشر (Deploy) وينتهي بـ /exec، مثل: https://script.google.com/macros/s/.../exec";

/** The usual mistake is pasting the sheet's own address; say so plainly. */
function notAppsScriptError(url: string) {
    if (/^https:\/\/docs\.google\.com\/spreadsheets\//.test(url)) {
        return "هذا رابط الشيت نفسه وليس رابط السكريبت. من داخل Apps Script اضغط Deploy ← New deployment ← Web app، ثم انسخ رابط «Web app» الذي يبدأ بـ https://script.google.com وينتهي بـ /exec.";
    }
    return NOT_APPS_SCRIPT;
}

/** «اختبار الاتصال»: sends a test message to the sheet's script and says what went wrong. */
export async function testGoogleSheetsConnection(webhookUrl: string) {
    const guard = await requireAdmin();
    if (!guard.ok) return { success: false, error: guard.error };
    const url = String(webhookUrl ?? "").trim();
    if (!isAppsScriptUrl(url)) return { success: false, error: notAppsScriptError(url) };
    const res = await postToSheet(url, { test: true });
    if (!res.ok) return { success: false, error: sheetProblemText(res) };
    const name = typeof res.data.spreadsheet === "string" ? res.data.spreadsheet : "";
    return { success: true, spreadsheet: name };
}

// Google Sheets sync settings. The server sends every order to this URL, so only the
// Owner/Admin may change it (the table is read-only to browsers).
export async function saveGoogleSheetsSettings(webhookUrl: string, syncEnabled: boolean) {
    const guard = await requireAdmin();
    if (!guard.ok) return { success: false, error: guard.error };
    const { supabaseAdmin } = guard;

    const url = String(webhookUrl ?? "").trim();
    if (url && !isAppsScriptUrl(url)) return { success: false, error: notAppsScriptError(url) };
    // Turning the sync on with an address that does not answer would lose every order quietly.
    if (url && syncEnabled === true) {
        const res = await postToSheet(url, { test: true });
        if (!res.ok) return { success: false, error: `لم يتم الحفظ: ${sheetProblemText(res)}` };
    }

    try {
        const { error } = await supabaseAdmin
            .from("workshop_settings")
            .upsert([
                { setting_key: "google_sheets_webhook_url", setting_value: url },
                { setting_key: "google_sheets_sync_enabled", setting_value: String(syncEnabled === true) },
            ], { onConflict: "setting_key" });
        if (error) return { success: false, error: error.message };
        return { success: true };
    } catch (e: unknown) {
        return { success: false, error: e instanceof Error ? e.message : "An unexpected error occurred." };
    }
}
