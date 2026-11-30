"use client";

// Discount limits (the database enforces the same rules: 20261201_review_fixes.sql).
// A discount can never be negative or larger than the invoice; an account may carry its own
// ceiling as a percentage (employees.max_discount_percent, empty = none). Owner/Admin: none.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";

const fmt = (n: number) => Math.floor(n).toLocaleString("en-US");

/** The signed-in account's own discount ceiling in percent, or null when it has none. */
export function useDiscountCap(): number | null {
    const { employeeId, employeeRole } = useAuth();
    const [cap, setCap] = useState<number | null>(null);
    const unlimited = !employeeId || employeeRole === "Owner" || employeeRole === "Admin";
    useEffect(() => {
        if (unlimited) return;
        let cancelled = false;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the column is newer than the generated types
        (supabase as any).from("employees").select("max_discount_percent").eq("id", employeeId).maybeSingle()
            .then(({ data }: { data: { max_discount_percent: number | null } | null }) => {
                if (cancelled) return;
                const v = data?.max_discount_percent;
                setCap(v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));
            }, () => null);
        return () => { cancelled = true; };
    }, [employeeId, unlimited]);
    return unlimited ? null : cap;
}

/** What is wrong with this discount on an invoice of `base`, or null when it is fine. */
export function discountProblem(discount: number, base: number, cap: number | null): string | null {
    if (!discount) return null;
    if (discount < 0) return "الخصم لا يمكن أن يكون سالباً.";
    if (discount > base) return `الخصم (${fmt(discount)}) أكبر من مجموع الفاتورة (${fmt(base)}).`;
    if (cap !== null && base > 0 && discount > (base * cap) / 100) {
        return `أعلى خصم مسموح لحسابك ${cap}% = ${fmt((base * cap) / 100)} د.ع. اطلب من المدير.`;
    }
    return null;
}
