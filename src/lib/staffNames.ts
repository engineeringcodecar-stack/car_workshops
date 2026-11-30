"use client";

// Technician names a branch can pick from: its technician accounts plus the names the admin
// keeps in the suggestion list «technicianNames». Picking (not typing) keeps one person from
// being spelled two ways, which split their work across the reports.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

const listName = (n: unknown) => String(typeof n === "object" && n !== null ? (n as { name?: unknown }).name ?? "" : n ?? "").trim();

export function useTechnicianNames(branchId: string | null | undefined): string[] {
    const [names, setNames] = useState<{ key: string; list: string[] }>({ key: "", list: [] });
    const key = branchId || "";
    useEffect(() => {
        let cancelled = false;
        let staff = supabase.from("employees").select("name").is("archived_at", null).eq("role", "Technician");
        if (key) staff = staff.eq("branch_id", key);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- suggestion_lists is not in the generated types
        let sugg = (supabase as any).from("suggestion_lists").select("items").eq("key", "technicianNames");
        if (key) sugg = sugg.eq("branch_id", key);
        Promise.all([staff, sugg]).then(([a, b]: [{ data: { name: string | null }[] | null }, { data: { items: unknown }[] | null }]) => {
            if (cancelled) return;
            const all = [
                ...(a.data || []).map((r) => listName(r.name)),
                ...(b.data || []).flatMap((r) => (Array.isArray(r.items) ? r.items : []).map(listName)),
            ];
            setNames({ key, list: Array.from(new Set(all.filter(Boolean))).sort((x, y) => x.localeCompare(y, "ar")) });
        }, () => null);
        return () => { cancelled = true; };
    }, [key]);
    return names.key === key ? names.list : [];
}
