"use client";

import { useCallback } from "react";
import { useAuth } from "@/lib/AuthProvider";

/** can("inventory.add"): the account holds this action permission (Owner/Admin hold all).
 *  The database checks the same key (public.has_permission); this only shapes the screen. */
export function useCan() {
    const { employeeRole, permissions } = useAuth();
    const admin = employeeRole === "Owner" || employeeRole === "Admin";
    return useCallback((key: string) => admin || permissions.includes(key), [admin, permissions]);
}
