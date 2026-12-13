// «بانتظار المحاسبة»: one definition for every place that counts or lists it, the same one
// /audit uses for its pending list, so the numbers never drift apart again:
//
//   status = 'تم الانتهاء'
//   AND order_type <> 'sale'                       (as SQL: a NULL order_type is left out too)
//   AND pricing.accounted is NULL or not 'true'
//   AND pricing.auditExcluded is absent            (removed from /audit by the accountant)
//
// Used by: the home «ساحة الورشة» card, «يحتاج انتباهك», /work-orders?status=awaiting_accounting
// and /audit. workflow_stage is NOT used: an order removed from /audit stays at awaiting_accounting.

/** JSON paths on inspection_reports.selected_services. */
export const ACCOUNTED_PATH = "selected_services->0->pricing->>accounted";
export const AUDIT_EXCLUDED_PATH = "selected_services->0->pricing->>auditExcluded";

/* eslint-disable @typescript-eslint/no-explicit-any -- works on any inspection_reports query builder */
/** Finished, not a sale, not yet accounted. /audit lists the excluded ones from this too. */
export const pendingAccountingBase = <Q extends { eq: any; neq: any; or: any }>(q: Q): Q =>
    q.eq("status", "تم الانتهاء")
        .neq("order_type", "sale")
        // accounted missing (a freshly finished order) OR not 'true'. A plain .not(eq.true) drops NULL.
        .or(`${ACCOUNTED_PATH}.is.null,${ACCOUNTED_PATH}.neq.true`);

/** «بانتظار المحاسبة» exactly as /audit counts it. */
export const awaitingAccounting = <Q extends { eq: any; neq: any; or: any; is: any }>(q: Q): Q =>
    // auditExcluded is only ever set to true or removed, so "absent" = not excluded.
    pendingAccountingBase(q).is(AUDIT_EXCLUDED_PATH, null);
/* eslint-enable @typescript-eslint/no-explicit-any */


// ── Where «بانتظار المحاسبة» leads: /audit (التدقيق والمحاسبة) ─────────────────────────
// /audit reads ?branch= (Owner / Admin: switches to that branch, as the sidebar picker does)
// and ?order= (opens that invoice's details and scrolls to it).

/** /audit, on a branch and/or an order. */
export const auditHref = ({ branchId, orderId }: { branchId?: string | null; orderId?: string | null } = {}) => {
    const q = new URLSearchParams();
    if (branchId) q.set("branch", branchId);
    if (orderId) q.set("order", orderId);
    const s = q.toString();
    return s ? `/audit?${s}` : "/audit";
};

/** May this account open /audit? The same rule as the sidebar's «التدقيق والمحاسبة» tab. */
export const canOpenAudit = (a: { employeeRole: string | null; allowedPages: string[] | null; permissionWorkOrders: boolean | null; permissionReception: boolean | null }) => {
    const role = a.employeeRole;
    if (!role || role === "Technician") return false;
    if (role === "Owner" || role === "Admin") return true;
    if (Array.isArray(a.allowedPages)) return a.allowedPages.includes("audit");
    return role === "Supervisor" || role === "BranchManager" || !!a.permissionWorkOrders || !!a.permissionReception;
};
