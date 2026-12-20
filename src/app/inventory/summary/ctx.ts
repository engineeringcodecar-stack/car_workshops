"use client";

// One answer of inventory_insights for the period, shared by every sub-tab and the item screen (cached:
// switching tabs asks nothing again), with what they all need: the branch's items, names, the same item
// in other branches, the duplicates.
import { useMemo } from "react";
import { byName, duplicatesOf, type Insights, type Item, parseInsights } from "./model";
import { useRpc } from "./shared";

export type Ctx = {
    ins: Insights;
    /** The chosen branch's items (all branches when none is chosen). */
    items: Item[];
    branch: string; days: number;
    branchName: (id: string) => string;
    catName: (id: string | null) => string;
    brandName: (id: string | null) => string;
    sameName: Map<string, Item[]>;
    dup: Set<string>;
    otherCat: string | null;
    byId: Map<string, Item>;
};

export function useInsights(days: number, branch: string, branches: { id: string; name: string }[], onMissing: () => void) {
    const r = useRpc<Parameters<typeof parseInsights>[0]>("inventory_insights", { p_days: days }, onMissing);
    const raw = r.data ?? r.stale;
    const ctx = useMemo<Ctx | null>(() => {
        if (!raw) return null;
        const ins = parseInsights(raw);
        const bn = new Map(branches.map(b => [b.id, b.name]));
        const cn = new Map(ins.categories.map(c => [c.id, c.name]));
        const brn = new Map(ins.brands.map(b => [b.id, b.name]));
        return {
            ins, branch, days: ins.days,
            items: branch ? ins.items.filter(i => i.branch === branch) : ins.items,
            branchName: id => bn.get(id) ?? "—",
            catName: id => (id ? cn.get(id) ?? "—" : "غير مصنف"),
            brandName: id => (id ? brn.get(id) ?? "—" : "بدون براند"),
            sameName: byName(ins.items),
            dup: duplicatesOf(ins.items),
            otherCat: ins.categories.find(c => c.name.trim() === "أخرى")?.id ?? null,
            byId: new Map(ins.items.map(i => [i.id, i])),
        };
    }, [raw, branch, branches]);
    return { ctx, loading: r.loading, failed: r.failed };
}
