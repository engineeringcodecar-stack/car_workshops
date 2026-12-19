"use client";

// Shared by «كشف مبيعات» and «الأكثر مبيعاً» (inventory summary, phase 3; migration 20261248).
// Both read sales_ledger through sales_statement() / top_sellers() (Owner and Admin). Money rule (owner,
// fixed): no exchange rate. A dinar cost and a dollar cost are shown side by side and never added; a line
// whose cost is in dollars or unknown has no dinar profit and counts as «ربح غير محسوب».
import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { baghdadDay, enNum, monthStart } from "@/lib/attendance";

export type Branch = { id: string; name: string };
export type Category = { id: string; name: string; sort: number; is_service: boolean };
export type Brand = { id: string; name: string };
export type Lookups = { branches: Branch[]; categories: Category[]; brands: Brand[] };

/** The filters both pages send. Dates are Baghdad days, both ends included; "" = no bound / all. */
export type SalesFilters = {
    from: string; to: string; branch: string; category: string; brand: string; search: string; includeInter: boolean;
};
export const defaultFilters = (): SalesFilters => {
    const today = baghdadDay();
    return { from: monthStart(today), to: today, branch: "", category: "", brand: "", search: "", includeInter: false };
};
export const filterArgs = (f: SalesFilters) => ({
    p_branch: f.branch || null, p_from: f.from || null, p_to: f.to || null,
    p_category: f.category || null, p_brand: f.brand || null, p_include_inter: f.includeInter,
});

// The new tables are not in the generated types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/** Branches, main categories and brands, for the filters and the names in the tables. */
export function useLookups(enabled: boolean): Lookups & { names: { branch: Map<string, string>; category: Map<string, string>; brand: Map<string, string> } } {
    const [l, setL] = useState<Lookups>({ branches: [], categories: [], brands: [] });
    useEffect(() => {
        if (!enabled) return;
        Promise.all([
            db.from("branches").select("id,name").order("name"),
            db.from("product_categories").select("id,name,sort,is_service").order("sort"),
            db.from("brands").select("id,name").order("name"),
        ]).then(([b, c, r]: { data: unknown[] | null }[]) =>
            setL({ branches: (b.data || []) as Branch[], categories: (c.data || []) as Category[], brands: (r.data || []) as Brand[] }));
    }, [enabled]);
    return {
        ...l,
        names: {
            branch: new Map(l.branches.map(x => [x.id, x.name])),
            category: new Map(l.categories.map(x => [x.id, x.name])),
            brand: new Map(l.brands.map(x => [x.id, x.name])),
        },
    };
}

const EN2 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
/** Dinars: whole numbers. */
export const iqdNum = (n: number | string | null | undefined) => (n == null ? "—" : enNum(Number(n)));
/** Dollars and quantities: up to two decimals. */
export const dec = (n: number | string | null | undefined) => (n == null ? "—" : EN2.format(Number(n)));
export const usd = (n: number | string | null | undefined) => (n == null ? "—" : `$${EN2.format(Number(n))}`);

const selCls = "px-3 py-2 rounded-xl bg-background border border-border text-sm";

/** The filter bar. `withSearch`: «كشف مبيعات» only (top_sellers takes no search). */
export function SalesFilterBar({ value, onChange, lookups, withSearch }: {
    value: SalesFilters; onChange: (f: SalesFilters) => void; lookups: Lookups; withSearch?: boolean;
}) {
    const set = (p: Partial<SalesFilters>) => onChange({ ...value, ...p });
    return <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">من
            <input type="date" value={value.from} max={value.to || undefined} onChange={e => set({ from: e.target.value })} className={selCls} dir="ltr" /></label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">إلى
            <input type="date" value={value.to} min={value.from || undefined} onChange={e => set({ to: e.target.value })} className={selCls} dir="ltr" /></label>
        <select value={value.branch} onChange={e => set({ branch: e.target.value })} className={selCls} aria-label="الفرع">
            <option value="">كل الفروع</option>
            {lookups.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select value={value.category} onChange={e => set({ category: e.target.value })} className={selCls} aria-label="القسم">
            <option value="">كل الأقسام</option>
            {lookups.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={value.brand} onChange={e => set({ brand: e.target.value })} className={selCls} aria-label="البراند">
            <option value="">كل البراندات</option>
            {lookups.brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        {withSearch && <div className="relative flex-1 min-w-[180px]">
            <Search size={16} className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground" />
            <input value={value.search} onChange={e => set({ search: e.target.value })} placeholder="بحث بالمادة أو الزبون أو رقم الفاتورة"
                className="w-full ps-9 pe-3 py-2 rounded-xl bg-background border border-border text-sm" />
        </div>}
        <label className="flex items-center gap-2 text-sm cursor-pointer select-none px-2" title="البيع لفرع ثاني (زبون اسمه «فرع …»). ينشال افتراضياً.">
            <input type="checkbox" checked={value.includeInter} onChange={e => set({ includeInter: e.target.checked })} className="accent-rose-600 w-4 h-4" />
            مع البيع بين الفروع
        </label>
    </div>;
}

/** A small total card. */
export function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "warn" }) {
    return <div className="p-3 rounded-xl bg-background/40 border border-border min-w-0">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <div className={`text-lg font-bold tabular-nums truncate ${tone === "good" ? "text-emerald-500" : tone === "warn" ? "text-amber-500" : ""}`} dir="ltr">{value}</div>
        {sub && <div className="text-[11px] text-muted-foreground truncate">{sub}</div>}
    </div>;
}

/** The page shell for someone who is not Owner or Admin. */
export function ManagersOnly() {
    return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;
}
