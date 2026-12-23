"use client";

import { createContext, useContext, useEffect, useState, useRef, useCallback } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { useRouter, usePathname } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import { UserRole } from "@/lib/types";

interface AuthContextType {
    user: User | null;
    session: Session | null;
    employeeRole: UserRole | null;
    employeeName: string | null;
    employeeBranchId: string | null;
    employeeId: string | null;
    permissionDashboard: boolean | null;
    permissionReception: boolean | null;
    permissionWorkOrders: boolean | null;
    permissionCustomers: boolean | null;
    permissionReports: boolean | null;
    permissionEmployees: boolean | null;
    permissionInventoryPrices: boolean | null;
    /** Inventory price columns this account may see (Owner/Admin see all regardless). */
    inventoryPriceFields: string[];
    /** Action permissions (src/lib/permissions.ts); Owner/Admin hold every one regardless. */
    permissions: string[];
    /** The background read of the permissions has finished (until then they are empty). */
    permissionsReady: boolean;
    /** Per-tab permissions (sidebar keys). null = not configured → legacy flags apply. */
    allowedPages: string[] | null;
    loading: boolean;
    signOut: () => Promise<void>;
    setEmployeeBranchId: (id: string | null) => void;
    /** The branches a non-admin account may switch between (employees.branch_ids, 20261281); [] = its one branch. */
    employeeBranchIds: string[];
    /** Moves a multi-branch account to one of its branches (switch_my_branch); the page then reloads. */
    switchMyBranch: (id: string) => Promise<string | null>;
}

/** A branch id is only usable if it is a real uuid — see the localStorage read below. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The chosen branch is remembered per user, so a shared PC doesn't hand it to the next person. */
const branchStorageKey = (userId: string) => `activeBranchId:${userId}`;

/**
 * Drop only the Supabase session keys. A full localStorage.clear() also wiped
 * app data such as the pending Google Sheets sync queue (gs_sync_retry_queue).
 */
function clearSupabaseAuthStorage() {
    try {
        const keys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && ((k.startsWith("sb-") && k.includes("auth-token")) || k.startsWith("supabase.auth.token"))) {
                keys.push(k);
            }
        }
        keys.forEach(k => localStorage.removeItem(k));
    } catch {}
}

const AuthContext = createContext<AuthContextType>({
    user: null,
    session: null,
    employeeRole: null,
    employeeName: null,
    employeeBranchId: null,
    employeeId: null,
    permissionDashboard: null,
    permissionReception: null,
    permissionWorkOrders: null,
    permissionCustomers: null,
    permissionReports: null,
    permissionEmployees: null,
    permissionInventoryPrices: null,
    inventoryPriceFields: [],
    permissions: [],
    permissionsReady: false,
    allowedPages: null,
    loading: true,
    signOut: async () => {},
    setEmployeeBranchId: () => {},
    employeeBranchIds: [],
    switchMyBranch: async () => null,
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [session, setSession] = useState<Session | null>(null);
    const [employeeRole, setEmployeeRole] = useState<UserRole | null>(null);
    const [employeeName, setEmployeeName] = useState<string | null>(null);
    const [employeeBranchId, setEmployeeBranchId] = useState<string | null>(null);
    const [employeeId, setEmployeeId] = useState<string | null>(null);
    const [permissionDashboard, setPermissionDashboard] = useState<boolean | null>(null);
    const [permissionReception, setPermissionReception] = useState<boolean | null>(null);
    const [permissionWorkOrders, setPermissionWorkOrders] = useState<boolean | null>(null);
    const [permissionCustomers, setPermissionCustomers] = useState<boolean | null>(null);
    const [permissionReports, setPermissionReports] = useState<boolean | null>(null);
    const [permissionEmployees, setPermissionEmployees] = useState<boolean | null>(null);
    const [permissionInventoryPrices, setPermissionInventoryPrices] = useState<boolean | null>(null);
    const [inventoryPriceFields, setInventoryPriceFields] = useState<string[]>([]);
    const [permissions, setPermissions] = useState<string[]>([]);
    const [permissionsReady, setPermissionsReady] = useState(false);
    const [employeeBranchIds, setEmployeeBranchIds] = useState<string[]>([]);
    const [allowedPages, setAllowedPages] = useState<string[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [timedOut, setTimedOut] = useState(false);
    const [debugMsg, setDebugMsg] = useState("بدأ التحقق...");
    const [debugError, setDebugError] = useState<string | null>(null);
    const router = useRouter();
    const pathname = usePathname();
    const pathnameRef = useRef(pathname);
    const initialized = useRef(false);
    // Per-user storage key for the chosen branch; set once the user's role is loaded.
    const branchKeyRef = useRef<string | null>(null);
    pathnameRef.current = pathname;

    // A technician account only has «مهامي» and «حسابي الشخصي»; any other page sends it back to
    // its tasks. (The database closes everything else to it too; this keeps it off empty pages.)
    useEffect(() => {
        if (employeeRole !== "Technician" || !employeeId || !pathname) return;
        const allowed = pathname.startsWith("/my/") || pathname === `/employees/${employeeId}` || pathname === "/login";
        if (!allowed) router.replace("/my/tasks");
    }, [employeeRole, employeeId, pathname, router]);

    // Hidden pages: only the Owner and the Admin open them; anyone else goes back to the
    // dashboard. /employees is the old list page only (an employee file /employees/[id] stays open).
    useEffect(() => {
        if (!employeeRole || !pathname) return;   // role not loaded yet
        if (employeeRole === "Owner" || employeeRole === "Admin" || employeeRole === "Technician") return;
        const hidden = ["/warranty", "/payroll", "/accounting", "/analytics", "/alerts", "/documents", "/whatsapp"];
        const isHidden = pathname === "/employees" || pathname === "/employees/"
            || hidden.some(h => pathname === h || pathname.startsWith(h + "/"));
        if (isHidden) router.replace("/dashboard");
    }, [employeeRole, pathname, router]);

    // A slow connection (or a session renewal holding the auth lock) is temporary: retry
    // it a few times before telling the user anything. Giving up on the first try left
    // staff with no role at all, i.e. "غير مصرح بالوصول" on every page.
    const isTransient = (msg: string) => /lock|timed out|timeout|abort|network|fetch|freeze/i.test(msg);
    const fetchRole = async (userId: string): Promise<UserRole | null> => {
        for (let attempt = 1; attempt <= 3; attempt++) {
            const result = await fetchRoleOnce(userId, attempt);
            if (result !== "retry") return result;
            setDebugMsg(`الاتصال بطيء، إعادة المحاولة (${attempt})...`);
            await new Promise(r => setTimeout(r, 1500 * attempt));
        }
        return await fetchRoleOnce(userId, 4, true) as UserRole | null;
    };

    const fetchRoleOnce = async (userId: string, attempt: number, last = false): Promise<UserRole | null | "retry"> => {
        try {
            setDebugMsg("جلب صلاحيات المستخدم...");
            
            // Protect against Supabase indefinite hangs (token refresh deadlock)
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 15000);

            // (supabase as any): allowed_pages is newer than the generated DB types.
            const { data, error } = await (supabase as any)
                .from("employees")
                .select("id, role, name, branch_id, permission_dashboard, permission_reception, permission_work_orders, permission_customers, permission_reports, permission_employees, allowed_pages")
                .eq("auth_id", userId)
                .limit(1)
                .abortSignal(controller.signal);

            clearTimeout(timeoutId);

            if (error) {
                const errMsg = `fetchRole error: ${error.message} (${error.code})`;
                console.error(errMsg, `attempt ${attempt}`);
                if (!last && isTransient(String(error.message))) return "retry";
                setDebugError(errMsg);
                return null;
            }

            if (!data || data.length === 0) {
                setDebugError("fetchRole: no employee record for this account");
                return null;
            }

            setDebugMsg("تم تحديد الصلاحية");
            
            // Set name manually inside fetch since we have the data
            setEmployeeName(data[0].name);
            // Branch-pinned employees always use their own branch. Owner/Admin (branch_id null)
            // keep the branch they last chose (persisted) so re-auth/navigation never silently
            // flips it — this was the source of the "I switch branch then find another selected" glitch.
            let branchToUse: string | null = data[0].branch_id;
            branchKeyRef.current = branchStorageKey(userId);
            try { localStorage.removeItem("activeBranchId"); } catch {} // old shared key
            if (!branchToUse) {
                try {
                    // Anything that isn't a real uuid means "no branch". An older build
                    // could persist the literal string "null" here, and because that
                    // string is truthy every branch-filtered query then sent
                    // branch_id="null", which Postgres rejects with
                    // `invalid input syntax for type uuid: "null"`.
                    const stored = localStorage.getItem(branchKeyRef.current);
                    if (stored && UUID_RE.test(stored)) {
                        branchToUse = stored;
                    } else if (stored) {
                        localStorage.removeItem(branchKeyRef.current);
                    }
                } catch {}
            }
            setEmployeeBranchId(branchToUse);
            setEmployeeId(data[0].id);
            
            setPermissionDashboard(data[0].permission_dashboard);
            setPermissionReception(data[0].permission_reception);
            setPermissionWorkOrders(data[0].permission_work_orders);
            setPermissionCustomers(data[0].permission_customers);
            setPermissionReports(data[0].permission_reports);
            setPermissionEmployees(data[0].permission_employees);
            // Keep sign-in functional before the inventory permission migration is applied.
            // A missing column safely means that no price access has been granted.
            // Read in the background: the app does not wait for it to open.
            Promise.resolve((supabase as any).from("employees").select("permission_inventory_prices,inventory_price_fields,permissions").eq("id", data[0].id).maybeSingle())
                .then(({ data: pricePermission }: { data: { permission_inventory_prices?: boolean; inventory_price_fields?: string[] | null; permissions?: string[] | null } | null }) => {
                    setPermissionInventoryPrices(!!pricePermission?.permission_inventory_prices);
                    setInventoryPriceFields(Array.isArray(pricePermission?.inventory_price_fields) ? pricePermission!.inventory_price_fields! : []);
                    setPermissions(Array.isArray(pricePermission?.permissions) ? pricePermission!.permissions! : []);
                    setPermissionsReady(true);
                })
                .catch(() => { setPermissionInventoryPrices(false); setInventoryPriceFields([]); setPermissions([]); setPermissionsReady(true); });
            // The branches this account may switch between; read on its own so an older database never blocks the sign-in.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- branch_ids is newer than the generated types
            Promise.resolve((supabase as any).from("employees").select("branch_ids").eq("id", data[0].id).maybeSingle())
                .then(({ data: b }: { data: { branch_ids?: string[] | null } | null }) => setEmployeeBranchIds(Array.isArray(b?.branch_ids) ? b!.branch_ids!.filter(x => UUID_RE.test(x)) : []))
                .catch(() => setEmployeeBranchIds([]));
            const rawPages = (data[0] as any).allowed_pages;
            setAllowedPages(Array.isArray(rawPages) ? rawPages.filter((k: any) => typeof k === "string") : null);

            return data[0].role as UserRole;
        } catch (e: any) {
            if (!last && (e.name === 'AbortError' || isTransient(String(e?.message || e)))) return "retry";
            if (e.name === 'AbortError') {
                const errMsg = "fetchRole timeout: فشل الاتصال بقاعدة البيانات (انتهى وقت الطلب). جرب مسح ملفات تعريف الارتباط أو تحديث الصفحة.";
                console.error(errMsg);
                setDebugError(errMsg);
                return null;
            }
            const errMsg = `fetchRole exception: ${e.message || String(e)}`;
            console.error(errMsg);
            setDebugError(errMsg);
            return null;
        }
    };

    const redirect = useCallback((activeSession: Session | null) => {
        const current = pathnameRef.current;
        if (!activeSession && current !== "/login") {
            router.push("/login");
        } else if (activeSession && current === "/login") {
            router.push("/dashboard");
        }
    }, [router]);

    // 1. First effect: Initialize fetch & listen to purely synchronous Auth changes
    useEffect(() => {
        let isMounted = true;

        // Transient failures (Web-Locks contention or the customFetch 10s timeout on slow
        // networks) must not hard-crash the app with the fatal screen — retry, then degrade
        // to the login page instead.
        const isTransientAuthError = (e: any) => {
            const m = (e?.message || String(e) || "").toLowerCase();
            return m.includes("lock") || m.includes("stole") || m.includes("timeout") ||
                m.includes("freeze") || m.includes("acquire") || m.includes("network") || m.includes("fetch");
        };

        const init = async () => {
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    setDebugMsg(attempt === 0 ? "التحقق من تسجيل الدخول..." : `إعادة محاولة الاتصال (${attempt})...`);
                    const { data: { session }, error } = await supabase.auth.getSession();

                    if (error) {
                        if (error.message?.includes("Refresh Token") || error.message?.includes("not found") || error.status === 400) {
                            console.warn("Outdated session detected. Resetting local auth state and clearing cookies.");
                            try {
                                await supabase.auth.signOut({ scope: 'local' });
                            } catch {}
                            clearSupabaseAuthStorage();
                            sessionStorage.clear();
                            if (typeof document !== "undefined") {
                                document.cookie.split(";").forEach(c => {
                                    const name = c.trim().split("=")[0];
                                    if (name.includes("auth-token") || name.startsWith("sb-")) {
                                        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/;`;
                                    }
                                });
                            }
                            if (isMounted) {
                                setSession(null);
                                setUser(null);
                                setLoading(false);
                                router.push("/login");
                            }
                            return;
                        }
                        // Any other getSession error is non-fatal: log and continue with whatever we have.
                        console.warn("getSession error:", error.message);
                    }

                    if (isMounted) {
                        setSession(session);
                        setUser(session?.user ?? null);
                        if (!session?.user) setLoading(false);
                    }
                    return; // success
                } catch (err: any) {
                    console.error(`Auth init attempt ${attempt + 1} failed:`, err?.message || err);
                    if (isTransientAuthError(err) && attempt < 2) {
                        await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
                        continue; // retry
                    }
                    if (isMounted) {
                        if (isTransientAuthError(err)) {
                            // Degrade gracefully instead of the fatal screen: treat as signed
                            // out and send to login; a reload picks up the session cleanly.
                            setSession(null);
                            setUser(null);
                            setLoading(false);
                            redirect(null);
                        } else {
                            setDebugError(`Auth init exception: ${err?.message || String(err)}`);
                        }
                    }
                    return;
                }
            }
        };

        init();

        // ONLY DO SYNCHRONOUS STATE UPDATES HERE!
        // Calling Supabase DB inside onAuthStateChange causes an infinite deadlock!
        const { data: { subscription } } = supabase.auth.onAuthStateChange(
            (event, newSession) => {
                if (!isMounted) return;
                setSession(newSession);
                setUser(newSession?.user ?? null);
                if (!newSession?.user) {
                    setEmployeeRole(null);
                    setEmployeeName(null);
                    setEmployeeBranchId(null);
                    setEmployeeId(null);
                    setPermissionDashboard(null);
                    setPermissionReception(null);
                    setPermissionWorkOrders(null);
                    setPermissionCustomers(null);
                    setPermissionReports(null);
                    setPermissionEmployees(null);
                    setPermissionInventoryPrices(null);
                    setInventoryPriceFields([]);
                    setPermissions([]);
                    setPermissionsReady(false);
                    setEmployeeBranchIds([]);
                    setAllowedPages(null);
                    branchKeyRef.current = null;
                    setLoading(false);
                    redirect(null);
                }
            }
        );

        return () => {
            isMounted = false;
            subscription.unsubscribe();
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 2. Second effect: Reacts to User ID changes to safely fetch Role without deadlocking Auth
    useEffect(() => {
        let isMounted = true;
        
        const loadRole = async () => {
            if (!user) return;
            try {
                setDebugMsg("جلب صلاحيات المستخدم...");
                const role = await fetchRole(user.id);
                if (isMounted) {
                    setEmployeeRole(role);
                    setLoading(false);
                    redirect(session);
                }
            } catch (err) {
                console.error(err);
                if (isMounted) setLoading(false);
            }
        };

        loadRole();

        return () => {
            isMounted = false;
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id]); // Only re-run if the actual user ID changes

    // 3. Watchdog fallback
    useEffect(() => {
        const timeoutId = setTimeout(() => {
            if (loading && !debugError) {
                setTimedOut(true);
            }
        }, 25000);
        return () => clearTimeout(timeoutId);
    }, [loading, debugError]);

    const signOut = async () => {
        await supabase.auth.signOut();
    };

    // Exposed branch setter: persists the choice so the selected branch survives navigations,
    // re-auth, and reloads (single durable source of truth for the whole app).
    const changeBranch = useCallback((id: string | null) => {
        // Normalise anything that isn't a real branch id (empty string from the
        // "كل الفروع" option, or a stray "null"/"undefined") to a true null, so it can
        // never be persisted and later used as a uuid.
        const safeId = id && UUID_RE.test(id) ? id : null;
        setEmployeeBranchId(safeId);
        const key = branchKeyRef.current;
        if (!key) return;
        try {
            if (safeId) localStorage.setItem(key, safeId);
            else localStorage.removeItem(key);
        } catch {}
    }, []);

    const switchMyBranch = useCallback(async (id: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- switch_my_branch is newer than the generated types
        const { error } = await (supabase as any).rpc("switch_my_branch", { p_branch: id });
        if (error) return error.message as string;
        setEmployeeBranchId(id);
        return null;
    }, []);

    const handleEmergencyReset = async () => {
        try {
            // Force clear corrupted state that causes hangs after tab minimize
            await supabase.auth.signOut({ scope: 'local' });
            clearSupabaseAuthStorage();
            sessionStorage.clear();
            if (typeof document !== "undefined") {
                document.cookie.split(";").forEach(c => {
                    const name = c.trim().split("=")[0];
                    if (name.includes("auth-token") || name.startsWith("sb-")) {
                        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/;`;
                    }
                });
            }
        } catch (e) {
            console.error("Emergency clear failed", e);
        } finally {
            window.location.reload();
        }
    };

    if (loading || debugError) {
        return (
            <div className="min-h-screen bg-[#08080d] flex items-center justify-center p-4">
                <div className="flex flex-col items-center justify-center gap-5 max-w-lg w-full bg-card/50 p-8 rounded-3xl border border-border">
                    {debugError ? (
                        <>
                            <div className="w-16 h-16 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center">
                                <RefreshCw className="text-rose-400" size={28} />
                            </div>
                            <div className="text-center">
                                <p className="text-rose-500 font-bold mb-2">{debugError.includes("no employee record") ? "هذا الحساب غير مربوط بموظف" : "تعذّر الاتصال بالنظام"}</p>
                                <p className="text-muted-foreground text-sm mb-4">{debugError.includes("no employee record") ? "راجع الإدارة لربط حسابك بملف موظف." : "تحقق من الإنترنت ثم اضغط تحديث الصفحة."}</p>
                                <details className="mb-6 text-right">
                                    <summary className="text-xs text-muted-foreground cursor-pointer">تفاصيل للدعم الفني</summary>
                                    <div dir="ltr" className="mt-2 bg-muted/80 border border-border p-3 rounded-xl text-left text-xs text-muted-foreground font-mono overflow-auto max-h-40 break-words">{debugError}</div>
                                </details>
                                <button
                                    onClick={handleEmergencyReset}
                                    className="px-6 py-2.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-xl transition-colors flex items-center gap-2 mx-auto"
                                >
                                    <RefreshCw size={16} />
                                    تحديث الصفحة (ومسح الذاكرة)
                                </button>
                            </div>
                        </>
                    ) : timedOut ? (
                        <>
                            <div className="w-16 h-16 rounded-2xl bg-orange-500/10 border border-orange-500/30 flex items-center justify-center">
                                <RefreshCw className="text-orange-400" size={28} />
                            </div>
                            <div className="text-center">
                                <p className="text-foreground font-bold mb-1">استغرق التحميل وقتاً طويلاً</p>
                                <p className="text-muted-foreground text-sm mb-6">تحقق من الإنترنت ثم حدّث الصفحة. (آخر خطوة: {debugMsg})</p>
                                <button
                                    onClick={handleEmergencyReset}
                                    className="px-6 py-2.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-xl transition-colors flex items-center gap-2 mx-auto"
                                >
                                    <RefreshCw size={16} />
                                    تحديث الصفحة (ومسح الذاكرة)
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <Loader2 className="animate-spin text-rose-500 w-10 h-10" />
                            <div className="text-center space-y-1">
                                <p className="text-foreground font-bold">هندسة السيارات</p>
                                <p className="text-muted-foreground text-sm">{debugMsg || "جاري التحميل..."}</p>
                            </div>
                        </>
                    )}
                </div>
            </div>
        );
    }

    return (
        <AuthContext.Provider value={{
            user, session, employeeRole, employeeName, employeeBranchId, employeeId, permissionInventoryPrices, inventoryPriceFields, permissions, permissionsReady,
            permissionDashboard, permissionReception, permissionWorkOrders,
            permissionCustomers, permissionReports, permissionEmployees,
            allowedPages,
            loading, signOut, setEmployeeBranchId: changeBranch, employeeBranchIds, switchMyBranch
        }}>
            {children}
        </AuthContext.Provider>
    );
}

export const useAuth = () => useContext(AuthContext);
