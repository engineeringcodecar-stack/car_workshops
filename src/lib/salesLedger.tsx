"use client";

// Shared by «كشف مبيعات» and «الأكثر مبيعاً» (inventory summary, phase 3; migration 20261248), and the
// look they share with «الملخص المخزني» (owner, 2026-12-19): one filter bar that stays on top, kept in
// the address, skeletons while loading, table headers that stay on top while scrolling.
// Both pages read sales_ledger through sales_statement() / top_sellers() (Owner and Admin). Money rule (owner,
// fixed): no exchange rate. A dinar cost and a dollar cost are shown side by side and never added; a line
// whose cost is in dollars or unknown has no dinar profit and counts as «ربح غير محسوب».
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Eraser, SlidersHorizontal, Search, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { showError } from "@/lib/alerts";
import { addDays, attendanceMissing, baghdadDay, dbMessage, enNum, monthStart, rpc } from "@/lib/attendance";
import { setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";

export type Branch = { id: string; name: string };
export type Category = { id: string; name: string; sort: number; is_service: boolean };
export type Brand = { id: string; name: string };
export type Lookups = { branches: Branch[]; categories: Category[]; brands: Brand[] };

// ── The period ───────────────────────────────────────────────────────────────────────────────────────
export type Period = "today" | "7d" | "month" | "lastmonth" | "90d" | "year" | "custom";
export const PERIODS: { k: Period; label: string; hint?: string }[] = [
    { k: "today", label: "اليوم" },
    { k: "7d", label: "7 أيام", hint: "اليوم و6 أيام قبله" },
    { k: "month", label: "هالشهر", hint: "من أول الشهر لليوم" },
    { k: "lastmonth", label: "الشهر الماضي" },
    { k: "90d", label: "90 يوم", hint: "اليوم و89 يوم قبله" },
    { k: "year", label: "السنة", hint: "من 1 كانون الثاني لليوم" },
    { k: "custom", label: "مخصص" },
];
const DEFAULT_PERIOD: Period = "month";
/** From and to (Baghdad days, both included) of a quick period. */
export function periodRange(p: Period, today = baghdadDay()): { from: string; to: string } {
    switch (p) {
        case "today": return { from: today, to: today };
        case "7d": return { from: addDays(today, -6), to: today };
        case "90d": return { from: addDays(today, -89), to: today };
        case "year": return { from: `${today.slice(0, 4)}-01-01`, to: today };
        case "lastmonth": { const end = addDays(monthStart(today), -1); return { from: monthStart(end), to: end }; }
        default: return { from: monthStart(today), to: today };
    }
}

// ── The filters, kept in the address ─────────────────────────────────────────────────────────────────
/** The filters both pages send. Dates are Baghdad days, both ends included; "" = all. */
export type SalesFilters = {
    period: Period; from: string; to: string; branch: string; category: string; brand: string; search: string; includeInter: boolean;
};
/** Address keys of the filters (cleared by «مسح الفلاتر»); `pg`, the page, goes back to 1 with any change. */
export const FILTER_KEYS = ["p", "from", "to", "br", "cat", "brand", "q", "inter"];
const isPeriod = (v: string | null): v is Period => !!v && PERIODS.some(p => p.k === v);
const isDay = (v: string | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

export function filtersFrom(q: URLSearchParams): SalesFilters {
    const pq = q.get("p");
    const period: Period = isPeriod(pq) ? pq : DEFAULT_PERIOD;
    let { from, to } = periodRange(period === "custom" ? DEFAULT_PERIOD : period);
    if (period === "custom") {
        if (isDay(q.get("from"))) from = q.get("from")!;
        if (isDay(q.get("to"))) to = q.get("to")!;
    }
    return {
        period, from, to, branch: q.get("br") ?? "", category: q.get("cat") ?? "", brand: q.get("brand") ?? "",
        search: q.get("q") ?? "", includeInter: q.get("inter") === "1",
    };
}
/** The filters of the address, and a setter that keeps them there (the page goes back to 1). */
export function useSalesFilters() {
    const q = useUrlQuery();
    const filters = filtersFrom(q);
    const set = (p: Partial<SalesFilters>) => {
        const c: Record<string, string | null> = {};
        if (p.period !== undefined) {
            c.p = p.period === DEFAULT_PERIOD ? null : p.period;
            if (p.period === "custom") { c.from = p.from ?? filters.from; c.to = p.to ?? filters.to; }
            else { c.from = null; c.to = null; }
        } else {
            if (p.from !== undefined) { c.p = "custom"; c.from = p.from; c.to = p.to ?? filters.to; }
            if (p.to !== undefined) { c.p = "custom"; c.to = p.to; c.from = p.from ?? filters.from; }
        }
        if (p.branch !== undefined) c.br = p.branch;
        if (p.category !== undefined) c.cat = p.category;
        if (p.brand !== undefined) c.brand = p.brand;
        if (p.search !== undefined) c.q = p.search.trim();
        if (p.includeInter !== undefined) c.inter = p.includeInter ? "1" : null;
        setUrlQuery(c, { replace: true, drop: ["pg"] });
    };
    const clear = () => setUrlQuery({}, { replace: true, drop: [...FILTER_KEYS, "pg"] });
    /** How many filters differ from the defaults (the badge on «فلترة»). */
    const active = [filters.period !== DEFAULT_PERIOD, !!filters.branch, !!filters.category, !!filters.brand, !!filters.search, filters.includeInter].filter(Boolean).length;
    return { filters, set, clear, active };
}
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

// ── Numbers ──────────────────────────────────────────────────────────────────────────────────────────
const EN2 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
/** Dinars: whole numbers. */
export const iqdNum = (n: number | string | null | undefined) => (n == null ? "—" : enNum(Number(n)));
/** Dollars and quantities: up to two decimals. */
export const dec = (n: number | string | null | undefined) => (n == null ? "—" : EN2.format(Number(n)));
export const usd = (n: number | string | null | undefined) => (n == null ? "—" : `$${EN2.format(Number(n))}`);
/** A number cell: one side, figures of one width. */
export const NUM = "text-end tabular-nums whitespace-nowrap";

// ── Sticky: the filter bar stays on top, a table's header right under it ─────────────────────────────
/** Under the phone's fixed top bar (4rem) and, on wide screens, the top of the window. */
export const STICKY_BAR = "sticky top-16 lg:top-0 z-30";
/** A table header that stays under the sticky bar, whether the page or the table is scrolled. */
export const STICKY_HEAD = "sticky z-20 top-[calc(4rem_+_var(--sticky-bar-h,0px))] lg:top-[var(--sticky-bar-h,0px)] bg-card shadow-[0_1px_0_var(--color-border)]";
/** Keeps --sticky-bar-h at the sticky bar's height, for the table headers under it. */
export function useStickyBar<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const root = document.documentElement;
        const put = () => root.style.setProperty("--sticky-bar-h", `${Math.round(el.getBoundingClientRect().height)}px`);
        put();
        const ro = new ResizeObserver(put);
        ro.observe(el);
        return () => { ro.disconnect(); root.style.removeProperty("--sticky-bar-h"); };
    }, []);
    return ref;
}

// ── The filter bar ───────────────────────────────────────────────────────────────────────────────────
const selCls = "h-9 px-2.5 rounded-xl bg-background border border-border text-sm min-w-0";
const fitCls = "lg:w-[6.25rem] lg:text-xs lg:px-2";
const pill = (on: boolean) => `h-8 px-2 lg:px-1.5 xl:px-2 rounded-lg text-xs font-bold whitespace-nowrap transition ${on ? "bg-rose-600 text-white shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted"}`;

/** The search box: asks the server when typing stops. */
function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
    const [text, setText] = useState(value);
    const [seen, setSeen] = useState(value);
    if (value !== seen) { setSeen(value); setText(value); }   // changed from outside («مسح الفلاتر», back)
    useEffect(() => {
        if (text.trim() === value.trim()) return;
        const t = setTimeout(() => onChange(text), 400);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [text]);
    return <div className="relative grow basis-28 min-w-[7rem]">
        <Search size={15} className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground" />
        <input value={text} onChange={e => setText(e.target.value)} placeholder={placeholder} aria-label={placeholder}
            className={`${selCls} w-full ps-9 lg:text-xs ${text ? "pe-8" : ""}`} />
        {text && <button type="button" onClick={() => { setText(""); onChange(""); }} aria-label="مسح البحث"
            className="absolute top-1/2 -translate-y-1/2 end-2 p-1 rounded text-muted-foreground hover:text-foreground"><X size={14} /></button>}
    </div>;
}

/**
 * The filter bar of both pages: period, branch, category, brand, search, «مع البيع بين الفروع», «مسح الفلاتر».
 * It stays on top while scrolling; on phones the filters fold behind «فلترة».
 */
export function SalesFilterBar({ lookups, searchPlaceholder, end }: {
    lookups: Lookups; searchPlaceholder?: string; end?: ReactNode;
}) {
    const { filters: f, set, clear, active } = useSalesFilters();
    const [open, setOpen] = useState(false);
    const ref = useStickyBar<HTMLDivElement>();
    const periodLabel = PERIODS.find(p => p.k === f.period)!.label;

    const controls = <>
        <div role="group" aria-label="الفترة" className="flex flex-wrap items-center gap-0.5 p-0.5 rounded-xl bg-background border border-border">
            {PERIODS.map(p => <button key={p.k} type="button" title={p.hint} aria-pressed={f.period === p.k}
                onClick={() => set({ period: p.k })} className={pill(f.period === p.k)}>{p.label}</button>)}
        </div>
        {f.period === "custom" && <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <label className="flex items-center gap-1">من<input type="date" value={f.from} max={f.to || undefined} onChange={e => e.target.value && set({ from: e.target.value })} className={selCls} dir="ltr" /></label>
            <label className="flex items-center gap-1">إلى<input type="date" value={f.to} min={f.from || undefined} onChange={e => e.target.value && set({ to: e.target.value })} className={selCls} dir="ltr" /></label>
        </div>}
        <select value={f.branch} onChange={e => set({ branch: e.target.value })} className={`${selCls} ${fitCls} ${f.branch ? "border-rose-500/60" : ""}`} aria-label="الفرع">
            <option value="">كل الفروع</option>
            {lookups.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select value={f.category} onChange={e => set({ category: e.target.value })} className={`${selCls} ${fitCls} ${f.category ? "border-rose-500/60" : ""}`} aria-label="القسم">
            <option value="">كل الأقسام</option>
            {lookups.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={f.brand} onChange={e => set({ brand: e.target.value })} className={`${selCls} ${fitCls} ${f.brand ? "border-rose-500/60" : ""}`} aria-label="البراند">
            <option value="">كل البراندات</option>
            {lookups.brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        {searchPlaceholder && <SearchBox value={f.search} onChange={v => set({ search: v })} placeholder={searchPlaceholder} />}
        <label className={`h-9 flex items-center gap-2 text-sm lg:text-xs cursor-pointer select-none px-2.5 rounded-xl border whitespace-nowrap ${f.includeInter ? "border-sky-500/50 bg-sky-500/10 text-sky-500" : "border-border"}`}
            title="البيع لفرع ثاني (زبون اسمه «فرع …»). ينشال افتراضياً.">
            <input type="checkbox" checked={f.includeInter} onChange={e => set({ includeInter: e.target.checked })} className="accent-rose-600 w-4 h-4" />
            مع البيع بين الفروع
        </label>
        <button type="button" onClick={clear} disabled={!active}
            className="h-9 px-2 rounded-xl text-sm lg:text-xs font-bold flex items-center gap-1.5 whitespace-nowrap text-rose-500 hover:bg-rose-500/10 disabled:opacity-40 disabled:hover:bg-transparent">
            <Eraser size={15} /> مسح الفلاتر</button>
    </>;

    return <div ref={ref} className={`${STICKY_BAR} -mx-2 px-2 pt-2 -mt-2 bg-background`}>
        <div className="glass-card rounded-2xl p-2.5 shadow-lg">
            {/* Phones: one line, the filters behind «فلترة». */}
            <div className="flex lg:hidden items-center gap-2">
                <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
                    className={`h-9 px-3 rounded-xl border font-bold text-sm flex items-center gap-2 ${open ? "bg-rose-600 text-white border-rose-600" : "bg-background border-border"}`}>
                    <SlidersHorizontal size={15} /> فلترة
                    {active > 0 && <span className={`min-w-5 h-5 px-1 rounded-full text-[11px] grid place-items-center ${open ? "bg-white text-rose-600" : "bg-rose-600 text-white"}`}>{active}</span>}
                </button>
                <span className="text-xs min-w-0 truncate"><b>{periodLabel}</b> <span className="text-muted-foreground"><DayRange from={f.from} to={f.to} /></span></span>
                <span className="ms-auto flex items-center gap-1">{end}</span>
            </div>
            {open && <div className="lg:hidden mt-2.5 pt-2.5 border-t border-border flex flex-col gap-2 [&>select]:w-full [&>label]:w-full">{controls}</div>}
            {/* Wide screens: everything on one line (two on narrower ones), in this order. */}
            <div className="hidden lg:flex flex-wrap items-center gap-1">
                {controls}
                {end && <span className="ms-auto flex items-center gap-1">{end}</span>}
            </div>
        </div>
    </div>;
}

/** «من 2026-12-01 إلى 2026-12-19», each day left to right. */
export function DayRange({ from, to }: { from: string; to: string }) {
    if (from === to) return <span className="tabular-nums" dir="ltr">{from}</span>;
    return <>من <span className="tabular-nums" dir="ltr">{from}</span> إلى <span className="tabular-nums" dir="ltr">{to}</span></>;
}

// ── Loading, nothing found ───────────────────────────────────────────────────────────────────────────
export function Skel({ className = "" }: { className?: string }) {
    return <span className={`block rounded-lg bg-muted/70 animate-pulse ${className}`} aria-hidden />;
}
export function SkeletonCards({ n, className = "" }: { n: number; className?: string }) {
    return <div className={className} aria-busy="true" aria-label="جاري التحميل">{Array.from({ length: n }, (_, i) =>
        <div key={i} className="glass-card rounded-2xl p-4 space-y-3 min-h-[7rem]"><div className="flex items-center gap-2"><Skel className="w-8 h-8 rounded-xl" /><Skel className="h-3 w-24" /></div>
            <Skel className="h-6 w-32" /><Skel className="h-3 w-20" /></div>)}</div>;
}
export function SkeletonRows({ rows = 8, cols = 6 }: { rows?: number; cols?: number }) {
    return <div className="p-3 space-y-2.5" aria-busy="true" aria-label="جاري التحميل">{Array.from({ length: rows }, (_, i) =>
        <div key={i} className="flex items-center gap-3">{Array.from({ length: cols }, (_, j) =>
            <Skel key={j} className={`h-4 ${j === 1 ? "flex-[3]" : "flex-1"}`} />)}</div>)}</div>;
}
export function EmptyState({ title, hint, onClear }: { title: string; hint?: string; onClear?: () => void }) {
    return <div className="py-14 px-4 flex flex-col items-center text-center gap-2">
        <span className="w-12 h-12 rounded-2xl bg-muted grid place-items-center text-muted-foreground"><Search size={22} /></span>
        <div className="font-bold">{title}</div>
        {hint && <div className="text-sm text-muted-foreground max-w-md">{hint}</div>}
        {onClear && <button type="button" onClick={onClear} className="mt-2 px-4 py-2 rounded-xl border border-rose-500/40 text-rose-500 text-sm font-bold flex items-center gap-1.5 hover:bg-rose-500/10">
            <Eraser size={15} /> مسح الفلاتر</button>}
    </div>;
}

// ── Profit, and a small explanation on hover or tap ──────────────────────────────────────────────────
export function Hint({ text, children, className = "" }: { text: string; children: ReactNode; className?: string }) {
    return <span tabIndex={0} className={`relative group/hint inline-flex items-center gap-1 cursor-help focus:outline-none ${className}`}>
        {children}
        <span role="tooltip" dir="rtl" className="pointer-events-none absolute z-40 bottom-full mb-1.5 end-0 w-60 rounded-lg bg-popover border border-border shadow-lg p-2 text-[11px] leading-snug text-popover-foreground font-normal whitespace-normal text-start opacity-0 invisible transition group-hover/hint:opacity-100 group-hover/hint:visible group-focus/hint:opacity-100 group-focus/hint:visible">{text}</span>
    </span>;
}
/** Why a line has no dinar profit. */
export const unpricedWhy = (currency: "IQD" | "USD" | null | undefined) => currency === "USD"
    ? "كلفة المادة بالدولار. ما نحوّل عملة، فما ينحسب إلها ربح بالدينار."
    : "ما اكو سعر شراء معروف للمادة، فما ينحسب ربحها.";
/** Dinar profit: positive green, negative red, none grey with the reason. */
export function Profit({ v, why, extra }: { v: number | string | null | undefined; why?: string; extra?: number }) {
    if (v == null) return <Hint text={why ?? unpricedWhy(null)}><span className="text-[11px] text-muted-foreground font-bold border-b border-dotted border-muted-foreground/60">غير محسوب</span></Hint>;
    const n = Number(v);
    return <span className="inline-flex flex-col items-end">
        <span className={`tabular-nums font-bold ${n < 0 ? "text-red-500" : n > 0 ? "text-emerald-500" : ""}`} dir="ltr">{iqdNum(n)}</span>
        {!!extra && <Hint text={`${enNum(extra)} سطر ما انحسب ربحه: كلفته بالدولار أو غير معروفة.`}>
            <span className="text-[10px] text-muted-foreground border-b border-dotted border-muted-foreground/60">+ {enNum(extra)} غير محسوب</span></Hint>}
    </span>;
}

/** The first three of a ranking: gold, silver, bronze (cards on «الأكثر مبيعاً» and «البيع والربح»). */
export const MEDALS = [
    { ring: "border-amber-400/60 bg-gradient-to-br from-amber-400/15 to-transparent", badge: "bg-amber-400 text-amber-950" },
    { ring: "border-slate-300/50 bg-gradient-to-br from-slate-300/10 to-transparent", badge: "bg-slate-300 text-slate-900" },
    { ring: "border-orange-500/50 bg-gradient-to-br from-orange-500/10 to-transparent", badge: "bg-orange-500 text-orange-950" },
];

/** A share bar with its number. */
export function ShareBar({ pct, max = 100, wide }: { pct: number | null | undefined; max?: number; wide?: boolean }) {
    const p = Math.max(0, Math.min(100, (100 * Number(pct || 0)) / (max || 100)));
    return <span className={`flex items-center gap-2 min-w-0 ${wide ? "w-full" : ""}`}>
        <span className={`flex-1 rounded-full bg-muted overflow-hidden ${wide ? "h-2.5 min-w-24" : "h-1.5 min-w-10"}`}>
            <span className="block h-full rounded-full bg-gradient-to-l from-rose-500 to-rose-400" style={{ width: `${p}%` }} /></span>
        <span className="w-14 text-end tabular-nums text-xs font-bold" dir="ltr">{pct == null ? "—" : `${Number(pct).toFixed(1)}%`}</span>
    </span>;
}

/** A card of figures, with an icon (the look of «الملخص المخزني»). */
export function StatCard({ icon: Icon, tone, title, children, sub }: {
    icon: typeof Search; tone: string; title: string; children: ReactNode; sub?: ReactNode;
}) {
    return <div className="glass-card rounded-2xl p-3.5 flex flex-col gap-2 min-w-0">
        <div className="flex items-center gap-2"><span className={`w-8 h-8 rounded-xl grid place-items-center shrink-0 ${tone}`}><Icon size={16} /></span>
            <span className="text-xs font-bold text-muted-foreground leading-tight">{title}</span></div>
        <div className="min-w-0">{children}</div>
        {sub && <div className="text-[11px] text-muted-foreground leading-snug">{sub}</div>}
    </div>;
}

/** The page shell for someone who is not Owner or Admin. */
export function ManagersOnly() {
    return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;
}

// ── One server call per argument set ─────────────────────────────────────────────────────────────────
/**
 * Calls `fn` once per argument set (null: nothing to ask) and per `tick` («تحديث»). While a new answer is on
 * its way, `shown` keeps the last good one, so the page does not go blank.
 */
export function useRpcCall<T>(fn: string, args: Record<string, unknown> | null, tick = 0) {
    const json = args ? JSON.stringify(args) : "";
    const key = args ? `${tick}|${json}` : "";
    const [res, setRes] = useState<{ key: string; data: T | null; failed: boolean; missing: boolean } | null>(null);
    const [last, setLast] = useState<T | null>(null);
    useEffect(() => {
        if (!key) return;
        let live = true;
        rpc(fn, JSON.parse(json)).then(({ data, error, status }: { data: unknown; error: { code?: string; message?: string } | null; status: number }) => {
            if (!live) return;
            if (error) {
                const missing = attendanceMissing(error, status);
                if (!missing) showError("تعذّر التحميل", dbMessage(error));
                setRes({ key, data: null, failed: true, missing }); return;
            }
            setRes({ key, data: data as T, failed: false, missing: false });
            setLast(data as T);
        });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    const fresh = res?.key === key;
    return {
        data: fresh ? res!.data : null, shown: fresh && res!.data ? res!.data : last,
        loading: !!key && !fresh, failed: fresh && !!res?.failed, missing: !!res?.missing,
    };
}
