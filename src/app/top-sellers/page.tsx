"use client";

// «الأكثر مبيعاً» (Owner and Admin; inventory summary, phase 3). top_sellers() (migration 20261248): one
// row per item (the stock item when linked, else its name) over the period and filters, ordered by
// quantity, sales value or profit, with its share of the period's sales.
// Look (owner, 2026-12-19): the filter bar of «كشف مبيعات», kept in the address; the first three as cards;
// a click on an item opens its screen (?item=…) with «رجوع»: its sales by month (the last 12, from
// sales_statement), its last 20 sales, and its stock now in every branch (the stock rows of that name).
// Money: a dollar cost stays in dollars; profit is dinars only, and an item with lines whose cost is in
// dollars or unknown shows how many of its lines are «غير محسوب».
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ArrowRight, ChevronLeft, Loader2, Medal, PackageSearch, RefreshCw, Trophy, Warehouse } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showError } from "@/lib/alerts";
import { addDays, baghdadDay, dbMessage, enNum, fmtBaghdad, monthStart, rpc } from "@/lib/attendance";
import { supabase } from "@/lib/supabase";
import { foldText } from "@/lib/textMatch";
import {
    dec, EmptyState, filterArgs, iqdNum, ManagersOnly, NUM, Profit, type SalesFilters, SalesFilterBar, ShareBar, Skel,
    SkeletonCards, SkeletonRows, STICKY_HEAD, unpricedWhy, useLookups, useRpcCall, useSalesFilters,
} from "@/lib/salesLedger";
import { SmoothLineChart } from "@/components/SmoothLineChart";
import { goToUrlQuery, setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";

type Item = {
    inventory_id: string | null; item_name: string; main_category_id: string | null; brand_id: string | null; is_service: boolean;
    qty: number; sales: number; cost_iqd: number | null; cost_usd: number | null; profit_iqd: number | null;
    unpriced_profit_lines: number; lines: number; last_sold_at: string; share_pct: number | null;
};
type Result = { total_sales: number; items: Item[] };
type Order = "value" | "qty" | "profit";
type Names = ReturnType<typeof useLookups>["names"];

const ORDERS: { k: Order; label: string }[] = [{ k: "value", label: "القيمة" }, { k: "qty", label: "الكمية" }, { k: "profit", label: "الربح" }];
const LIMITS = [20, 50, 100];
/** The address of an item's screen: its stock id, or «n:» and its name when it is not linked to stock. */
const itemKey = (it: Pick<Item, "inventory_id" | "item_name">) => it.inventory_id ?? `n:${it.item_name}`;

export default function TopSellersPage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const lookups = useLookups(isManager);
    const { filters, clear, active } = useSalesFilters();
    const q = useUrlQuery();
    const order: Order = ORDERS.some(o => o.k === q.get("o")) ? q.get("o") as Order : "value";
    const limit = LIMITS.includes(Number(q.get("n"))) ? Number(q.get("n")) : 20;
    const openKey = q.get("item");
    const [tick, setTick] = useState(0);
    const res = useRpcCall<Result>("top_sellers", isManager ? { ...filterArgs(filters), p_order: order, p_limit: limit } : null, tick);

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <ManagersOnly />;
    const data = res.shown;
    const items = data?.items || [];
    const open = (it: Item) => setUrlQuery({ item: itemKey(it) });
    const listRow = openKey ? items.find(i => itemKey(i) === openKey) ?? null : null;

    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-7xl mx-auto space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-500 grid place-items-center"><Trophy size={24} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">الأكثر مبيعاً</h1>
                    <p className="text-muted-foreground text-sm">{res.missing ? "الأكثر مبيعاً مو مفعّل على القاعدة بعد (migration 20261248)." : "المواد والخدمات حسب القيمة أو الكمية أو الربح، ونسبة كل وحدة من مبيعات الفترة"}</p></div>
            </div>
            {!res.missing && <button type="button" onClick={() => setTick(x => x + 1)} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث" aria-label="تحديث">
                <RefreshCw size={16} className={res.loading ? "animate-spin" : ""} /></button>}
        </header>

        {!res.missing && <>
            <SalesFilterBar lookups={lookups} />
            {openKey
                ? <ItemScreen key={openKey} k={openKey} row={listRow} filters={filters} names={lookups.names} branches={lookups.branches} tick={tick} />
                : <>
                    <div className="flex flex-wrap items-center gap-2">
                        <OrderSwitch order={order} />
                        <select value={limit} onChange={e => setUrlQuery({ n: Number(e.target.value) === 20 ? null : e.target.value }, { replace: true })}
                            className="h-9 px-2.5 rounded-xl bg-background border border-border text-sm" aria-label="العدد">
                            {LIMITS.map(n => <option key={n} value={n}>أول {n}</option>)}
                        </select>
                        {data && <span className="ms-auto text-xs text-muted-foreground">مبيعات الفترة <b className="text-foreground tabular-nums" dir="ltr">{iqdNum(data.total_sales)}</b> د.ع
                            {items.length > 0 && Number(data.total_sales) > 0 && <> · أول {enNum(items.length)} = <b className="text-foreground tabular-nums" dir="ltr">{(100 * items.reduce((s, i) => s + Number(i.sales || 0), 0) / Number(data.total_sales)).toFixed(1)}%</b></>}</span>}
                    </div>
                    {!data ? <><SkeletonCards n={3} className="grid grid-cols-1 md:grid-cols-3 gap-3" /><div className="glass-card rounded-2xl"><SkeletonRows rows={10} cols={7} /></div></>
                        : items.length === 0 ? <div className="glass-card rounded-2xl"><EmptyState title="ماكو مبيعات بهالفلاتر" hint="جرّب فترة أطول، أو فرع أو قسم ثاني." onClear={active ? clear : undefined} /></div>
                            : <div className={`space-y-4 transition-opacity ${res.loading ? "opacity-60" : ""}`}>
                                <Podium items={items.slice(0, 3)} order={order} names={lookups.names} onOpen={open} />
                                <RankTable items={items} order={order} names={lookups.names} onOpen={open} />
                            </div>}
                </>}
        </>}
    </div></main>;
}

/** «رتّب حسب»: one switch of three. */
function OrderSwitch({ order }: { order: Order }) {
    return <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">رتّب حسب</span>
        <div role="radiogroup" aria-label="الترتيب" className="flex items-center gap-0.5 p-0.5 rounded-xl bg-background border border-border">
            {ORDERS.map(o => <button key={o.k} type="button" role="radio" aria-checked={order === o.k}
                onClick={() => setUrlQuery({ o: o.k === "value" ? null : o.k }, { replace: true })}
                className={`h-8 px-4 rounded-lg text-sm font-bold transition ${order === o.k ? "bg-rose-600 text-white shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>{o.label}</button>)}
        </div>
    </div>;
}

const mainValue = (it: Item, order: Order): ReactNode => order === "qty" ? <>{dec(it.qty)}</>
    : order === "profit" ? <Profit v={it.profit_iqd} extra={it.unpriced_profit_lines} /> : <>{iqdNum(it.sales)} <span className="text-xs text-muted-foreground font-normal">د.ع</span></>;
const meta = (it: Item, names: Names) => [it.main_category_id && names.category.get(it.main_category_id), it.brand_id && names.brand.get(it.brand_id)].filter(Boolean).join(" · ");
const MEDALS = [
    { ring: "border-amber-400/60 bg-gradient-to-br from-amber-400/15 to-transparent", badge: "bg-amber-400 text-amber-950" },
    { ring: "border-slate-300/50 bg-gradient-to-br from-slate-300/10 to-transparent", badge: "bg-slate-300 text-slate-900" },
    { ring: "border-orange-500/50 bg-gradient-to-br from-orange-500/10 to-transparent", badge: "bg-orange-500 text-orange-950" },
];

function Podium({ items, order, names, onOpen }: { items: Item[]; order: Order; names: Names; onOpen: (it: Item) => void }) {
    return <div className="grid grid-cols-1 md:grid-cols-3 gap-3">{items.map((it, i) => <button key={itemKey(it)} type="button" onClick={() => onOpen(it)}
        className={`group text-start glass-card rounded-2xl p-4 border-2 ${MEDALS[i].ring} hover:shadow-lg transition flex flex-col gap-2 min-w-0`}>
        <div className="flex items-center gap-2">
            <span className={`w-9 h-9 rounded-full grid place-items-center font-bold text-lg shrink-0 ${MEDALS[i].badge}`}>{i + 1}</span>
            <span className="flex-1 min-w-0"><span className="block font-bold truncate" title={it.item_name}>{it.item_name}</span>
                <span className="block text-[11px] text-muted-foreground truncate">{meta(it, names) || "—"}</span></span>
            <ChevronLeft size={16} className="text-muted-foreground group-hover:text-rose-500 shrink-0" aria-hidden />
        </div>
        <div className="text-2xl font-bold tabular-nums" dir="ltr">{mainValue(it, order)}</div>
        <ShareBar pct={it.share_pct} wide />
        <div className="text-[11px] text-muted-foreground">من مبيعات الفترة · {order === "qty" ? `${iqdNum(it.sales)} د.ع` : `الكمية ${dec(it.qty)}`}</div>
    </button>)}</div>;
}

function RankTable({ items, order, names, onOpen }: { items: Item[]; order: Order; names: Names; onOpen: (it: Item) => void }) {
    const maxShare = Math.max(...items.map(i => Number(i.share_pct || 0)), 1);
    const hi = (k: Order) => (order === k ? "text-foreground" : "");
    return <section className="glass-card rounded-2xl">
        <table className="hidden xl:table w-full text-sm">
            <thead className={STICKY_HEAD}><tr className="text-xs text-muted-foreground">
                <th className="px-3 py-2.5 text-start w-12">#</th>
                <th className="px-3 py-2.5 text-start w-[30%]">المادة</th>
                <th className="px-3 py-2.5 text-start">القسم</th>
                <th className="px-3 py-2.5 text-start">البراند</th>
                <th className={`px-3 py-2.5 text-end ${hi("qty")}`}>الكمية</th>
                <th className={`px-3 py-2.5 text-end ${hi("value")}`}>المبيعات (د.ع)</th>
                <th className={`px-3 py-2.5 text-end ${hi("profit")}`}>الربح (د.ع)</th>
                <th className="px-3 py-2.5 text-start w-[22%]">النسبة من المبيعات</th>
                <th className="w-6" aria-hidden />
            </tr></thead>
            <tbody>{items.map((it, i) => <tr key={`${itemKey(it)}-${i}`} role="link" tabIndex={0} onClick={() => onOpen(it)}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(it); } }}
                className="border-t border-border/40 even:bg-muted/25 cursor-pointer hover:bg-rose-500/5 focus:outline-none focus:bg-rose-500/5">
                <td className="px-3 py-2.5"><Rank i={i} /></td>
                <td className="px-3 py-2.5 max-w-0"><div className="font-bold truncate" title={it.item_name}>{it.item_name}</div>
                    {!it.inventory_id && !it.is_service && <div className="text-[10px] text-amber-500 font-bold">غير مربوطة بالمخزن</div>}</td>
                <td className="px-3 py-2.5 text-xs">{(it.main_category_id && names.category.get(it.main_category_id)) || <span className="text-muted-foreground">—</span>}</td>
                <td className="px-3 py-2.5 text-xs">{(it.brand_id && names.brand.get(it.brand_id)) || <span className="text-muted-foreground">—</span>}</td>
                <td className={`px-3 py-2.5 ${NUM}`} dir="ltr">{dec(it.qty)}</td>
                <td className={`px-3 py-2.5 ${NUM} font-bold`} dir="ltr">{iqdNum(it.sales)}</td>
                <td className={`px-3 py-2.5 ${NUM}`}><Profit v={it.profit_iqd} why={unpricedWhy(null)} extra={it.profit_iqd != null ? it.unpriced_profit_lines : undefined} /></td>
                <td className="px-3 py-2.5"><ShareBar pct={it.share_pct} max={maxShare} wide /></td>
                <td className="px-2 text-muted-foreground"><ChevronLeft size={14} /></td>
            </tr>)}</tbody>
        </table>
        <div className="xl:hidden divide-y divide-border/50">{items.map((it, i) => <button key={`${itemKey(it)}-${i}`} type="button" onClick={() => onOpen(it)}
            className={`w-full text-start p-3 space-y-2 ${i % 2 ? "bg-muted/25" : ""}`}>
            <div className="flex items-start gap-2"><Rank i={i} />
                <span className="flex-1 min-w-0"><span className="block font-bold text-sm truncate">{it.item_name}</span>
                    <span className="block text-[11px] text-muted-foreground truncate">{meta(it, names) || "—"}</span></span>
                <ChevronLeft size={16} className="text-muted-foreground shrink-0 mt-1" /></div>
            <ShareBar pct={it.share_pct} max={maxShare} wide />
            <dl className="grid grid-cols-3 gap-x-3 text-xs">
                <Kv k="الكمية" v={dec(it.qty)} /><Kv k="المبيعات" v={<b>{iqdNum(it.sales)}</b>} />
                <Kv k="الربح" v={<Profit v={it.profit_iqd} extra={it.profit_iqd != null ? it.unpriced_profit_lines : undefined} />} />
            </dl>
        </button>)}</div>
    </section>;
}
function Rank({ i }: { i: number }) {
    return i < 3 ? <span className={`w-7 h-7 rounded-full grid place-items-center text-xs font-bold ${MEDALS[i].badge}`}>{i + 1}</span>
        : <span className="w-7 h-7 grid place-items-center text-xs font-bold text-muted-foreground tabular-nums">{enNum(i + 1)}</span>;
}
function Kv({ k, v }: { k: string; v: ReactNode }) {
    return <div className="min-w-0"><dt className="text-[10px] text-muted-foreground">{k}</dt><dd className="font-bold tabular-nums"><span dir="ltr">{v}</span></dd></div>;
}

// ── An item's screen ─────────────────────────────────────────────────────────────────────────────────
type Line = {
    branch_id: string; sold_at: string; source: "murabba" | "system" | "service"; invoice_no: string; customer: string | null;
    inventory_id: string | null; item_name: string; qty: number; unit: string | null; total: number; profit_iqd: number | null;
    cost_currency: "IQD" | "USD" | null; is_service: boolean; is_inter_branch: boolean; sale_qty?: number | null; sale_unit?: string | null;
};
type StockRow = { id: string; branch_id: string; name: string; quantity: number; base_unit: string | null; main_category_id: string | null; brand_id: string | null };
type Detail = { stock: StockRow[]; lines: Line[]; capped: boolean };
const AR_MONTHS = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
const MONTHS = 12, CHUNK = 2000, MAX_LINES = 20000;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/** The stock rows of the item (every branch, by its name), and its sales of the last 12 months. */
function useItemDetail(k: string, row: Item | null, f: SalesFilters, tick: number) {
    const key = `${tick}|${k}|${f.branch}|${f.includeInter}`;
    const [res, setRes] = useState<{ key: string; data: Detail | null } | null>(null);
    useEffect(() => {
        let live = true;
        (async () => {
            let stock: StockRow[] = [];
            let name = k.startsWith("n:") ? k.slice(2) : row?.item_name ?? "";
            let cat = row?.main_category_id ?? null, brand = row?.brand_id ?? null;
            if (!k.startsWith("n:")) {
                const { data: one, error } = await db.from("inventory").select("id,branch_id,name,quantity,base_unit,main_category_id,brand_id").eq("id", k).maybeSingle();
                if (!live) return;
                if (error) { showError("تعذّر التحميل", dbMessage(error)); setRes({ key, data: null }); return; }
                if (one) {
                    name = one.name; cat = one.main_category_id; brand = one.brand_id;
                    const { data: same } = await db.from("inventory").select("id,branch_id,name,quantity,base_unit,main_category_id,brand_id").eq("name", one.name);
                    if (!live) return;
                    stock = (same as StockRow[] | null) ?? [one];
                }
            }
            const ids = new Set(stock.map(s => s.id));
            if (!k.startsWith("n:")) ids.add(k);
            const want = foldText(name);
            const mine = (l: Line) => (l.inventory_id ? ids.has(l.inventory_id) : foldText(l.item_name) === want);
            const today = baghdadDay();
            let from = monthStart(today);
            for (let i = 1; i < MONTHS; i++) from = monthStart(addDays(from, -1));
            const args = {
                p_branch: f.branch || null, p_from: from, p_to: today, p_include_inter: f.includeInter,
                // Narrowed by the item's category and brand when it has them, else by its name.
                p_category: cat, p_brand: brand, p_search: cat && brand ? null : name || null,
            };
            const lines: Line[] = [];
            let capped = false;
            for (let off = 0; ; off += CHUNK) {
                const { data, error } = await rpc("sales_statement", { ...args, p_limit: CHUNK, p_offset: off });
                if (!live) return;
                if (error) { showError("تعذّر التحميل", dbMessage(error)); setRes({ key, data: null }); return; }
                const got = (data as { lines: Line[] }).lines;
                lines.push(...got.filter(mine));
                if (got.length < CHUNK) break;
                if (off + CHUNK >= MAX_LINES) { capped = true; break; }
            }
            setRes({ key, data: { stock, lines, capped } });
        })();
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return { data: res?.key === key ? res.data : null, loading: res?.key !== key };
}

function ItemScreen({ k, row, filters, names, branches, tick }: { k: string; row: Item | null; filters: SalesFilters; names: Names; branches: { id: string; name: string }[]; tick: number }) {
    const { data, loading } = useItemDetail(k, row, filters, tick);
    const name = row?.item_name ?? data?.stock.find(s => s.id === k)?.name ?? (k.startsWith("n:") ? k.slice(2) : "…");
    const back = () => { const p = new URLSearchParams(window.location.search); p.delete("item"); goToUrlQuery(p); };
    const unit = data?.stock.find(s => s.id === k)?.base_unit ?? data?.stock[0]?.base_unit ?? null;

    const months = useMemo(() => {
        const today = baghdadDay();
        const list: string[] = [];
        let m = monthStart(today);
        for (let i = 0; i < MONTHS; i++) { list.unshift(m.slice(0, 7)); m = monthStart(addDays(m, -1)); }
        const sum = new Map(list.map(x => [x, { sales: 0, qty: 0, n: 0 }]));
        for (const l of data?.lines ?? []) {
            const b = sum.get(fmtBaghdad(l.sold_at).slice(0, 7));
            if (b) { b.sales += Number(l.total || 0); b.qty += Number(l.qty || 0); b.n++; }
        }
        return list.map(x => {
            const [y, mo] = x.split("-").map(Number), s = sum.get(x)!;
            return { label: `${mo}/${String(y).slice(2)}`, long: `${AR_MONTHS[mo - 1]} ${y}`, value: s.sales, sub: `${dec(s.qty)}${unit ? ` ${unit}` : ""} · ${enNum(s.n)} بيعة` };
        });
    }, [data, unit]);
    const year = months.reduce((s, m) => s + m.value, 0);
    const branchName = (id: string) => names.branch.get(id) ?? branches.find(b => b.id === id)?.name ?? "—";
    const stockTotal = (data?.stock ?? []).reduce((s, r) => s + Number(r.quantity || 0), 0);
    // A total only when every branch counts it in the same unit (never adds a carton to a piece).
    const oneUnit = new Set((data?.stock ?? []).map(s => s.base_unit || "")).size <= 1;

    return <section className="space-y-4">
        <div className="glass-card rounded-2xl p-3 md:p-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={back} className="px-3.5 py-2 rounded-xl bg-rose-600 text-white font-bold text-sm flex items-center gap-1.5 shadow-sm"><ArrowRight size={16} /> رجوع</button>
            <nav aria-label="المسار" className="flex items-center gap-1 text-sm min-w-0">
                <button type="button" onClick={back} className="text-rose-500 hover:underline font-bold">الأكثر مبيعاً</button>
                <span className="text-muted-foreground" aria-hidden>›</span>
                <span className="font-bold truncate max-w-[18rem]" aria-current="page" title={name}>{name}</span>
            </nav>
        </div>

        {/* The item in the period of the filters (from the list). */}
        <div className="glass-card rounded-2xl p-4 flex flex-col md:flex-row md:items-center gap-x-6 gap-y-3">
            <div className="flex items-center gap-3 min-w-0 md:flex-1">
                <span className="w-11 h-11 rounded-2xl bg-rose-500/10 text-rose-500 grid place-items-center shrink-0"><PackageSearch size={22} /></span>
                <div className="min-w-0"><h2 className="text-lg font-bold leading-tight">{name}</h2>
                    <div className="text-xs text-muted-foreground">{row ? meta(row, names) || "—" : "—"}{k.startsWith("n:") && <span className="ms-2 text-amber-500 font-bold">غير مربوطة بالمخزن</span>}</div></div>
            </div>
            {row && <dl className="grid grid-cols-2 sm:grid-cols-4 md:flex md:flex-wrap gap-x-6 gap-y-2 text-sm">
                <Kv k="الكمية بالفترة" v={dec(row.qty)} /><Kv k="المبيعات (د.ع)" v={iqdNum(row.sales)} />
                <Kv k="الربح (د.ع)" v={<Profit v={row.profit_iqd} extra={row.profit_iqd != null ? row.unpriced_profit_lines : undefined} />} />
                <Kv k="النسبة" v={row.share_pct == null ? "—" : `${Number(row.share_pct).toFixed(1)}%`} />
            </dl>}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="glass-card rounded-2xl p-4 lg:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <h3 className="font-bold text-sm">مبيعاتها بالأشهر <span className="text-muted-foreground font-normal text-xs">(آخر 12 شهر{filters.branch ? ` · ${branchName(filters.branch)}` : " · كل الفروع"})</span></h3>
                    {data && <span className="text-xs text-muted-foreground">المجموع <b className="text-foreground tabular-nums" dir="ltr">{iqdNum(year)}</b> د.ع</span>}
                </div>
                {loading || !data ? <Skel className="h-52 w-full" /> : <SmoothLineChart points={months} format={v => `${iqdNum(v)} د.ع`} />}
                {data?.capped && <p className="text-[11px] text-amber-500">الأسطر كثيرة: انحسب أول {enNum(MAX_LINES)} سطر من القسم والبراند بس.</p>}
            </div>

            <div className="glass-card rounded-2xl">
                <h3 className="font-bold text-sm p-4 pb-2 flex items-center gap-2"><Warehouse size={16} className="text-sky-500" /> رصيدها هسه بكل فرع</h3>
                {loading || !data ? <SkeletonRows rows={4} cols={2} />
                    : !data.stock.length ? <p className="px-4 pb-4 text-sm text-muted-foreground">{k.startsWith("n:") ? "مو مربوطة بمادة بالمخزن." : "ما لكيت المادة بالمخزن."}</p>
                        : <table className="w-full text-sm"><tbody>
                            {[...data.stock].sort((a, b) => Number(b.quantity) - Number(a.quantity)).map(s => <tr key={s.id} className="border-t border-border/40 even:bg-muted/25">
                                <td className="px-4 py-2">{branchName(s.branch_id)}</td>
                                <td className={`px-4 py-2 ${NUM} font-bold ${Number(s.quantity) < 0 ? "text-red-500" : Number(s.quantity) === 0 ? "text-muted-foreground" : ""}`} dir="ltr">
                                    {dec(s.quantity)}{s.base_unit && <span className="text-[10px] text-muted-foreground font-normal"> {s.base_unit}</span>}</td>
                            </tr>)}
                        </tbody>{data.stock.length > 1 && <tfoot><tr className="border-t-2 border-border font-bold"><td className="px-4 py-2.5">المجموع</td>
                            <td className={`px-4 py-2.5 ${NUM}`}>{oneUnit ? <span dir="ltr">{dec(stockTotal)}{unit && <span className="text-[10px] text-muted-foreground font-normal"> {unit}</span>}</span>
                                : <span className="text-[11px] text-muted-foreground font-normal">الوحدات مختلفة بين الفروع، ما تنجمع</span>}</td></tr></tfoot>}</table>}
            </div>
        </div>

        <div className="glass-card rounded-2xl">
            <h3 className="font-bold text-sm p-4 pb-2 flex items-center gap-2"><Medal size={16} className="text-rose-500" /> آخر 20 بيعة</h3>
            {loading || !data ? <SkeletonRows rows={6} cols={6} />
                : !data.lines.length ? <EmptyState title="ما انباعت بآخر 12 شهر" hint={filters.branch ? "بهالفرع. جرّب «كل الفروع»." : undefined} />
                    : <>
                        <table className="hidden xl:table w-full text-sm">
                            <thead className={STICKY_HEAD}><tr className="text-xs text-muted-foreground">
                                <th className="px-3 py-2.5 text-start">التاريخ</th><th className="px-3 py-2.5 text-start">الفرع</th><th className="px-3 py-2.5 text-start">الفاتورة</th>
                                <th className="px-3 py-2.5 text-start">الزبون</th><th className="px-3 py-2.5 text-end">الكمية</th><th className="px-3 py-2.5 text-end">المجموع (د.ع)</th><th className="px-3 py-2.5 text-end">الربح (د.ع)</th>
                            </tr></thead>
                            <tbody>{data.lines.slice(0, 20).map((l, i) => <tr key={i} className="border-t border-border/40 even:bg-muted/25">
                                <td className="px-3 py-2"><span className="inline-flex flex-col leading-tight tabular-nums" dir="ltr"><span className="text-xs">{fmtBaghdad(l.sold_at).slice(0, 10)}</span><span className="text-[11px] text-muted-foreground">{fmtBaghdad(l.sold_at).slice(11)}</span></span></td>
                                <td className="px-3 py-2 text-xs">{branchName(l.branch_id)}</td>
                                <td className="px-3 py-2 text-xs tabular-nums font-bold" dir="ltr">{l.invoice_no}</td>
                                <td className="px-3 py-2 text-xs max-w-[14rem]"><div className="truncate" title={l.customer || undefined}>{l.customer || "—"}</div></td>
                                <td className={`px-3 py-2 ${NUM}`}><span dir="ltr">{dec(l.sale_qty ?? l.qty)}</span> <span className="text-[10px] text-muted-foreground">{(l.sale_qty != null ? l.sale_unit : l.unit) || ""}</span></td>
                                <td className={`px-3 py-2 ${NUM} font-bold`} dir="ltr">{iqdNum(l.total)}</td>
                                <td className={`px-3 py-2 ${NUM}`}><Profit v={l.profit_iqd} why={unpricedWhy(l.cost_currency)} /></td>
                            </tr>)}</tbody>
                        </table>
                        <div className="xl:hidden divide-y divide-border/50">{data.lines.slice(0, 20).map((l, i) => <div key={i} className={`p-3 space-y-1 ${i % 2 ? "bg-muted/25" : ""}`}>
                            <div className="flex items-center gap-2 text-[11px] text-muted-foreground"><span>{branchName(l.branch_id)}</span><span className="tabular-nums" dir="ltr">#{l.invoice_no}</span>
                                <span className="ms-auto tabular-nums" dir="ltr">{fmtBaghdad(l.sold_at)}</span></div>
                            {l.customer && <div className="text-xs truncate">{l.customer}</div>}
                            <dl className="grid grid-cols-3 gap-x-3 text-xs">
                                <Kv k="الكمية" v={<>{dec(l.sale_qty ?? l.qty)} <span className="text-[10px] text-muted-foreground font-normal">{(l.sale_qty != null ? l.sale_unit : l.unit) || ""}</span></>} />
                                <Kv k="المجموع" v={iqdNum(l.total)} /><Kv k="الربح" v={<Profit v={l.profit_iqd} why={unpricedWhy(l.cost_currency)} />} />
                            </dl>
                        </div>)}</div>
                    </>}
        </div>
    </section>;
}
