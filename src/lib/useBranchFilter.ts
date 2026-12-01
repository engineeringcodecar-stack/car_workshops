"use client";

import { useCallback } from "react";
import { useAuth } from "@/lib/AuthProvider";

/**
 * The branch a page shows is the branch picked in the sidebar: one choice for the whole app.
 * A page's own «الفرع» dropdown reads it and, for Owner/Admin, changes it (so the sidebar and every
 * other page follow). Other roles stay on their own branch; for them the setter does nothing.
 * "" means كل الفروع.
 */
export function useBranchFilter(): [string, (id: string) => void] {
    const { employeeRole, employeeBranchId, setEmployeeBranchId } = useAuth();
    const isAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const set = useCallback((id: string) => { if (isAdmin) setEmployeeBranchId(id || null); }, [isAdmin, setEmployeeBranchId]);
    return [employeeBranchId || "", set];
}
