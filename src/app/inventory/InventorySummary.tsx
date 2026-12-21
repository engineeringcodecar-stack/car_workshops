"use client";

// «الملخص المخزني»: the third tab of /inventory (Owner and Admin; inventory summary, phase 4, migration 20261249).
// Screens, one at a time (owner's decision, 2026-12-19): the cards (inventory_summary) → a card's categories →
// a category's brands → a brand's items, each a table asked from the server (inventory_breakdown) when it opens.
// The screen is kept in the address (?tab=summary&card=…&cat=…&brand=…, plus sbranch and days), so the browser's
// back button and a reload come back to it. Money: dinars and dollars in their own columns, never added (owner
// rule). Stagnant: stock, no sale in the period's days, created before them (20261251).
// Two sub-tabs (owner, 2026-12-21: the manager's features are taken out): «نظرة عامة» (the above) and «الرقابة»
// (inventory_oversight, 20261257), kept in the address as ?sub=oversight.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
    AlertTriangle, Archive, ArrowDown, ArrowRight, ArrowUp, BadgeDollarSign, ChevronLeft, Loader2, Package, PackageX,
    Percent, PieChart, RefreshCw, Search, Star, TrendingUp, Wallet,
} from "lucide-react";
import { showError } from "@/lib/alerts";
import { attendanceMissing, dbMessage, enNum, fmtBaghdad, rpc } from "@/lib/attendance";
import { dec, iqdNum, STICKY_BAR, STICKY_HEAD, usd, useStickyBar } from "@/lib/salesLedger";
import { matchesWords, searchWords } from "@/lib/textMatch";
import { goToUrlQuery, setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";
import { OversightTab } from "./summary/Oversight";
import { Pills, rpcCache } from "./summary/shared";

type Branch = { id: string; name: string };
type Seller = { inventory_id: string | null; item_name: string; sales: number; profit_iqd: number | null; qty: number; share_pct: number | null; unpriced_profit_lines: number };
type Month = { month: string; items_in_stock: number; stagnant_items: number; stagnant_pct: number | null; stagnant_value_iqd: number; stagnant_value_usd: number; approx: boolean };
type Summary = {
    stock_value_iqd: number; stock_value_usd: number; stock_items: number; stock_items_iqd: number; stock_items_usd: number;
    unpriced_items: number; negative_items: number;
    stagnant_value_iqd: number; stagnant_value_usd: number; stagnant_items: number;
    stagnant_pct_items: number | null; stagnant_pct_value_iqd: number | null; stagnant_pct_value_usd: number | null;
    period_from: string; period_to: string; sales_total: number;
    top_sellers: Seller[]; top_profit: Seller[]; best_item: Seller | null;
    sales_share: { id: string | null; name: string; sales: number; pct: number | null }[];
    stagnant_monthly: Month[];
};
type Metric = "stock_value" | "stock_items" | "stagnant_value" | "stagnant_items" | "sales" | "profit" | "qty";
type Level = "category" | "brand" | "item";
type Row = {
    id: string; name: string; value_iqd: number; value_usd: number; count: number; unpriced: number;
    pct_iqd: number | null; pct_usd: number | null; pct_count: number | null;
    inventory_id: string | null; stock: number | null; unit: string | null; sold_qty: number | null; last_sold_at: string | null;
};
type Breakdown = { total_iqd: number; total_usd: number; total_count: number; rows: Row[] };
type RpcError = { code?: string; message?: string } | null;

const DAYS = [30, 90, 365];
const COUNT_METRICS: Metric[] = ["stock_items", "stagnant_items"];
const SALES_METRICS: Metric[] = ["sales", "profit", "qty"];
const PAGE = 200;

type CardKey = "stock_value" | "stock_items" | "stagnant_value" | "stagnant_items" | "stagnant_pct" | "top_sellers" | "top_profit" | "best_item" | "sales_share";
const CARDS: Record<CardKey, { title: string; metric: Metric; icon: typeof Wallet; tone: string }> = {
    stock_value: { title: "قيمة المخزن", metric: "stock_value", icon: Wallet, tone: "text-emerald-500 bg-emerald-500/10" },
    stock_items: { title: "عدد المواد", metric: "stock_items", icon: Package, tone: "text-sky-500 bg-sky-500/10" },
    stagnant_value: { title: "قيمة الراكد", metric: "stagnant_value", icon: Archive, tone: "text-amber-500 bg-amber-500/10" },
    stagnant_items: { title: "عدد الراكد", metric: "stagnant_items", icon: PackageX, tone: "text-amber-500 bg-amber-500/10" },
    stagnant_pct: { title: "نسبة الراكد", metric: "stagnant_items", icon: Percent, tone: "text-amber-500 bg-amber-500/10" },
    top_sellers: { title: "الأكثر مبيعاً", metric: "sales", icon: TrendingUp, tone: "text-rose-500 bg-rose-500/10" },
    top_profit: { title: "الأكثر ربحاً", metric: "profit", icon: BadgeDollarSign, tone: "text-rose-500 bg-rose-500/10" },
    best_item: { title: "المادة الأكثر ربحاً", metric: "profit", icon: Star, tone: "text-rose-500 bg-rose-500/10" },
    sales_share: { title: "نسبة المبيعات", metric: "sales", icon: PieChart, tone: "text-rose-500 bg-rose-500/10" },
};
const isCard = (k: string | null): k is CardKey => !!k && k in CARDS;

// ── Server calls, cached for the life of the page (a refresh empties the cache) ─────────────────────────
const cache = new Map<string, Promise<{ data: unknown; error: RpcError; status: number }>>();
function cachedRpc(fn: string, args: Record<string, unknown>) {
    const k = `${fn}|${JSON.stringify(args)}`;
    const hit = cache.get(k);
    if (hit) return hit;
    const p = (rpc(fn, args) as Promise<{ data: unknown; error: RpcError; status: number }>).then(r => { if (r.error) cache.delete(k); return r; });
    cache.set(k, p);
    return p;
}
/** One call's result; null args: nothing to ask. `loading` holds while the answer for these args is not in. */
function useRpc<T>(fn: string, args: Record<string, unknown> | null, onMissing?: () => void) {
    const key = args ? `${fn}|${JSON.stringify(args)}` : "";
    const [res, setRes] = useState<{ key: string; data: T | null; failed: boolean } | null>(null);
    useEffect(() => {
        if (!args) return;
        let live = true;
        cachedRpc(fn, args).then(({ data, error, status }) => {
            if (!live) return;
            if (error) {
                if (attendanceMissing(error, status)) onMissing?.();
                else showError("تعذّر التحميل", dbMessage(error));
                setRes({ key, data: null, failed: true }); return;
            }
            setRes({ key, data: data as T, failed: false });
        });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    const fresh = res?.key === key;
    return { data: fresh ? res!.data : null, stale: res?.data ?? null, loading: !!args && !fresh, failed: fresh && !!res?.failed };
}

/** The filter bar, kept on top while scrolling (the table headers stay under it). */
function StickyBar({ children }: { children: ReactNode }) {
    const ref = useStickyBar<HTMLDivElement>();
    return <div ref={ref} className={`${STICKY_BAR} -mx-1 px-1 pt-1 -mt-1`}>
        <div className="glass-card rounded-2xl p-3 md:p-4 flex flex-wrap items-center gap-2 shadow-lg">{children}</div>
    </div>;
}

export function InventorySummary({ branches }: { branches: Branch[] }) {
    const q = useUrlQuery();
    const branch = q.get("sbranch") ?? "";
    const daysQ = Number(q.get("days"));
    const days = DAYS.includes(daysQ) ? daysQ : 30;
    const cardQ = q.get("card");
    const card = isCard(cardQ) ? cardQ : null;
    const cat = card ? q.get("cat") : null;
    const brand = card && cat ? q.get("brand") : null;
    const sub: "overview" | "oversight" = q.get("sub") === "oversight" ? "oversight" : "overview";
    const [tick, setTick] = useState(0);
    const [missing, setMissing] = useState(false);
    const navRef = useRef<HTMLElement>(null);
    useEffect(() => { navRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" }); }, [sub]);

    // Past months of the stagnant chart: taken once per opening when missing (the monthly job takes the rest).
    const fill = useRpc<{ months_taken: number }>("inventory_snapshot_fill", {}, () => setMissing(true));
    const filled = !fill.loading;

    if (missing) return <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground">الملخص المخزني مو مفعّل على القاعدة بعد (migration 20261249).</div>;

    const refresh = () => { cache.clear(); rpcCache.clear(); setTick(t => t + 1); };
    const branchName = (id: string) => branches.find(b => b.id === id)?.name ?? "—";
    const openSub = (k: "overview" | "oversight") => setUrlQuery({ sub: k === "overview" ? null : k }, { drop: ["card", "cat", "brand", "view", "who"] });
    return <div className="space-y-5">
        <StickyBar>
            <div className="w-full space-y-2 sm:space-y-3">
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-4 gap-y-2">
                    <Pills size="sm" scroll label="الفرع" value={branch} onChange={v => setUrlQuery({ sbranch: v || null }, { replace: true })}
                        options={[{ v: "", label: "كل الفروع" }, ...branches.map(b => ({ v: b.id, label: b.name }))]} />
                    <div className="flex items-center gap-2 sm:contents">
                        <div className="flex-1 min-w-0"><Pills size="sm" scroll label="الفترة" value={days} onChange={d => setUrlQuery({ days: d === 30 ? null : d }, { replace: true })}
                            options={DAYS.map(d => ({ v: d, label: `${d} يوم` }))} /></div>
                        <button type="button" onClick={refresh} className="sm:ms-auto p-2 sm:p-2.5 rounded-xl bg-muted border border-border shrink-0" title="تحديث" aria-label="تحديث">
                            <RefreshCw size={16} /></button>
                    </div>
                </div>
                <nav ref={navRef} aria-label="أقسام الملخص" className="flex items-center gap-1 overflow-x-auto -mx-1 px-1 border-t border-border pt-2 sm:pt-3 [scrollbar-width:none]">
                    {([["overview", "نظرة عامة"], ["oversight", "الرقابة"]] as const).map(([k, label]) =>
                        <button key={k} type="button" onClick={() => openSub(k)} aria-current={sub === k ? "page" : undefined}
                            className={`shrink-0 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl text-sm font-bold transition ${sub === k ? "bg-rose-600/10 text-rose-600 dark:text-rose-400 ring-1 ring-rose-500/40" : "text-muted-foreground hover:bg-muted"}`}>
                            {label}</button>)}
                </nav>
            </div>
        </StickyBar>
        {sub === "oversight"
            ? <OversightTab key={tick} ctx={{ branch, days, branchName }} q={q} />
            : card
            ? <DrillScreen key={tick} card={card} cat={cat} brand={brand} branch={branch} days={days} />
            : <Overview key={tick} branch={branch} days={days} ready={filled} onMissing={() => setMissing(true)} />}
    </div>;
}

// ── The cards ────────────────────────────────────────────────────────────────────────────────────────
function Overview({ branch, days, ready, onMissing }: { branch: string; days: number; ready: boolean; onMissing: () => void }) {
    const { data, stale, loading } = useRpc<Summary>("inventory_summary", ready ? { p_branch: branch || null, p_days: days } : null, onMissing);
    const s = data ?? stale;
    if (!s) return <div className="py-16 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    const open = (k: CardKey) => setUrlQuery({ card: k }, { drop: ["cat", "brand"] });
    const c = (k: CardKey, body: ReactNode, title?: string) => <SummaryCard k={k} title={title ?? CARDS[k].title} onOpen={() => open(k)}>{body}</SummaryCard>;
    return <div className={`space-y-4 ${loading ? "opacity-60" : ""}`}>
        {(s.negative_items > 0 || s.unpriced_items > 0) && <div className="flex flex-wrap gap-2 text-xs">
            {s.unpriced_items > 0 && <span className="px-3 py-1.5 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/30 font-bold">{enNum(s.unpriced_items)} مادة بيها رصيد بدون سعر شراء: قيمتها محسوبة صفر</span>}
            {s.negative_items > 0 && <span className="px-3 py-1.5 rounded-full bg-red-500/10 text-red-500 border border-red-500/30 font-bold flex items-center gap-1"><AlertTriangle size={12} /> {enNum(s.negative_items)} مادة رصيدها بالسالب: ما داخلة بالحساب</span>}
        </div>}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-1">
            {c("stock_value", <Money iqd={s.stock_value_iqd} usdV={s.stock_value_usd} />)}
            {c("stock_items", <Big v={enNum(s.stock_items)} sub={`${enNum(s.stock_items_iqd)} بالدينار · ${enNum(s.stock_items_usd)} بالدولار`} />)}
            {c("stagnant_value", <Money iqd={s.stagnant_value_iqd} usdV={s.stagnant_value_usd} />)}
            {c("stagnant_items", <Big v={enNum(s.stagnant_items)} sub="بيها رصيد وما انباعت 30 يوم" />)}
            {c("stagnant_pct", <Big v={s.stagnant_pct_items == null ? "—" : `${s.stagnant_pct_items}%`}
                sub={`من المواد · بالقيمة ${s.stagnant_pct_value_iqd ?? "—"}% دينار، ${s.stagnant_pct_value_usd ?? "—"}% دولار`} />)}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {c("top_sellers", <Top list={s.top_sellers} value={x => iqdNum(x.sales)} />, `الأكثر مبيعاً · ${days} يوم`)}
            {c("top_profit", <Top list={s.top_profit} value={x => iqdNum(x.profit_iqd)} />, `الأكثر ربحاً · ${days} يوم`)}
            {c("best_item", s.best_item ? <Big v={s.best_item.item_name} small sub={`ربح ${iqdNum(s.best_item.profit_iqd)} د.ع من مبيعات ${iqdNum(s.best_item.sales)}`} />
                : <Big v="—" sub="ماكو ربح محسوب بالفترة" />)}
            {c("sales_share", <Share rows={s.sales_share} />, `نسبة المبيعات · ${iqdNum(s.sales_total)} د.ع`)}
        </div>
        <StagnantChart months={s.stagnant_monthly} nowPct={s.stagnant_pct_items} nowItems={s.stock_items} nowStagnant={s.stagnant_items} />
    </div>;
}

function SummaryCard({ k, title, onOpen, children }: { k: CardKey; title: string; onOpen: () => void; children: ReactNode }) {
    const Icon = CARDS[k].icon;
    return <button type="button" onClick={onOpen}
        className="group text-start glass-card rounded-2xl p-4 border border-border hover:border-rose-500/50 hover:shadow-md transition flex flex-col gap-3 min-h-[8.5rem] min-w-0">
        <div className="flex items-center gap-2 w-full">
            <span className={`w-8 h-8 rounded-xl grid place-items-center shrink-0 ${CARDS[k].tone}`}><Icon size={16} /></span>
            <span className="flex-1 text-sm font-bold text-muted-foreground leading-tight">{title}</span>
            <ChevronLeft size={16} className="text-muted-foreground group-hover:text-rose-500 group-hover:-translate-x-0.5 transition shrink-0" aria-hidden />
        </div>
        <div className="flex-1 min-w-0 w-full">{children}</div>
    </button>;
}
function Big({ v, sub, small }: { v: string; sub?: string; small?: boolean }) {
    return <><div className={`${small ? "text-base leading-snug line-clamp-2" : "text-xl sm:text-2xl truncate"} font-bold`} dir="auto">{v}</div>
        {sub && <div className="text-[11px] text-muted-foreground mt-1">{sub}</div>}</>;
}
/** Dinars and dollars, one under the other, never added. */
function Money({ iqd, usdV }: { iqd: number; usdV: number }) {
    return <div className="space-y-0.5">
        <div className="text-lg sm:text-2xl font-bold tabular-nums" dir="ltr">{iqdNum(iqd)} <span className="text-xs text-muted-foreground">د.ع</span></div>
        <div className="text-sm sm:text-base font-bold tabular-nums text-sky-500" dir="ltr">{usd(usdV)}</div>
    </div>;
}
function Top({ list, value }: { list: Seller[]; value: (s: Seller) => string }) {
    if (!list?.length) return <div className="text-sm text-muted-foreground">ماكو مبيعات بالفترة.</div>;
    return <ol className="space-y-1 text-sm">{list.map((x, i) => <li key={`${x.inventory_id || x.item_name}-${i}`} className="flex items-center justify-between gap-2">
        <span className="truncate"><span className="text-muted-foreground tabular-nums">{i + 1}.</span> {x.item_name}</span>
        <span className="tabular-nums font-bold shrink-0" dir="ltr">{value(x)}</span>
    </li>)}</ol>;
}
function Share({ rows }: { rows: Summary["sales_share"] }) {
    if (!rows?.length) return <div className="text-sm text-muted-foreground">ماكو مبيعات بالفترة.</div>;
    return <div className="space-y-1.5">{rows.slice(0, 5).map(r => <div key={r.id || r.name} className="flex items-center gap-2 text-xs">
        <span className="w-20 truncate">{r.name}</span>
        <PctBar pct={r.pct} />
    </div>)}{rows.length > 5 && <div className="text-[11px] text-muted-foreground">+ {rows.length - 5} أقسام ثانية</div>}</div>;
}
function PctBar({ pct, className = "" }: { pct: number | null; className?: string }) {
    const p = Math.max(0, Math.min(100, Number(pct || 0)));
    return <span className={`flex items-center gap-2 flex-1 min-w-0 ${className}`}>
        <span className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden min-w-8"><span className="block h-full rounded-full bg-rose-500" style={{ width: `${p}%` }} /></span>
        <span className="w-12 text-end tabular-nums" dir="ltr">{pct == null ? "—" : `${pct}%`}</span>
    </span>;
}

// ── The stagnant chart: one smooth line, a point per month ───────────────────────────────────────────
const AR_MONTHS = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
type Pt = { label: string; long: string; pct: number; items: number; stagnant: number; approx: boolean };
/** A Catmull-Rom curve through the points, drawn as Bézier segments (each segment its own path). */
function segments(xy: [number, number][]) {
    return xy.slice(0, -1).map((p1, i) => {
        const p0 = xy[i - 1] ?? p1, p2 = xy[i + 1], p3 = xy[i + 2] ?? p2;
        const c1: [number, number] = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
        const c2: [number, number] = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
        const f = (n: number) => n.toFixed(2);
        return `M${f(p1[0])},${f(p1[1])} C${f(c1[0])},${f(c1[1])} ${f(c2[0])},${f(c2[1])} ${f(p2[0])},${f(p2[1])}`;
    });
}
function StagnantChart({ months, nowPct, nowItems, nowStagnant }: { months: Month[]; nowPct: number | null; nowItems: number; nowStagnant: number }) {
    const [hover, setHover] = useState<number | null>(null);
    const pts: Pt[] = [
        ...months.map(m => {
            const [y, mo] = m.month.slice(0, 7).split("-").map(Number);
            return { label: `${mo}/${String(y).slice(2)}`, long: `${AR_MONTHS[mo - 1]} ${y}`, pct: Number(m.stagnant_pct || 0), items: m.items_in_stock, stagnant: m.stagnant_items, approx: m.approx };
        }),
        { label: "هسه", long: "هسه", pct: Number(nowPct || 0), items: nowItems, stagnant: nowStagnant, approx: false },
    ];
    const n = pts.length;
    const X = (i: number) => (n === 1 ? 50 : 3 + (94 * i) / (n - 1));   // % of the plot's width
    const Y = (p: number) => 100 - p;                                        // % of its height
    const segs = segments(pts.map((p, i) => [X(i) * 10, Y(p.pct) * 3]));    // viewBox 1000 × 300
    const anyApprox = pts.some(p => p.approx);
    const h = hover == null ? null : pts[hover];
    return <section className="glass-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h3 className="font-bold text-sm">نسبة الراكد شهرياً <span className="text-muted-foreground font-normal text-xs">(من المواد اللي بيها رصيد)</span></h3>
            {anyApprox && <span className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                <svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" className="text-rose-400/60" /></svg>
                تقريبي: قبل كانون الأول 2026، محسوب من المخزن الحالي</span>}
        </div>
        <div className="flex gap-2" dir="ltr">
            <div className="relative w-9 shrink-0 h-48 text-[10px] text-muted-foreground tabular-nums">
                {[100, 75, 50, 25, 0].map(v => <span key={v} className="absolute end-0 -translate-y-1/2" style={{ top: `${Y(v)}%` }}>{v}%</span>)}
            </div>
            <div className="relative flex-1 h-48" onMouseLeave={() => setHover(null)}>
                {[100, 75, 50, 25, 0].map(v => <div key={v} className={`absolute inset-x-0 border-t ${v === 0 ? "border-border" : "border-border/40"}`} style={{ top: `${Y(v)}%` }} />)}
                {hover != null && <div className="absolute top-0 bottom-0 border-s border-rose-500/40" style={{ left: `${X(hover)}%` }} />}
                <svg viewBox="0 0 1000 300" preserveAspectRatio="none" className="absolute inset-0 w-full h-full overflow-visible" aria-hidden>
                    {segs.map((d, i) => {
                        const approx = pts[i].approx || pts[i + 1].approx;
                        return <path key={i} d={d} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinecap="round"
                            className={approx ? "stroke-rose-400/60" : "stroke-rose-500"} strokeDasharray={approx ? "6 5" : undefined} />;
                    })}
                </svg>
                {pts.map((p, i) => <button key={i} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                    onClick={() => setHover(i)}
                    aria-label={`${p.long}: ${p.pct}%${p.approx ? " (تقريبي)" : ""}`}
                    className="absolute w-7 h-7 -translate-x-1/2 -translate-y-1/2 grid place-items-center rounded-full focus:outline-none"
                    style={{ left: `${X(i)}%`, top: `${Y(p.pct)}%` }}>
                    <span className={`block rounded-full border-2 transition ${hover === i ? "w-3.5 h-3.5" : "w-2.5 h-2.5"} ${p.approx ? "border-rose-400/70 bg-card" : "border-card bg-rose-500"}`} />
                </button>)}
                {h && hover != null && <div className="absolute z-10 pointer-events-none -translate-x-1/2 px-3 py-2 rounded-xl bg-popover border border-border shadow-lg text-xs whitespace-nowrap text-right"
                    dir="rtl" style={{ left: `${Math.min(88, Math.max(12, X(hover)))}%`, top: `${Math.max(0, Y(h.pct) - 30)}%` }}>
                    <div className="font-bold">{h.long}{h.approx && <span className="text-muted-foreground font-normal"> · تقريبي</span>}</div>
                    <div className="tabular-nums"><b className="text-rose-500">{h.pct}%</b> راكد · {enNum(h.stagnant)} من {enNum(h.items)} مادة</div>
                </div>}
                <div className="absolute inset-x-0 top-full mt-1.5 h-4 text-[10px] text-muted-foreground">
                    {pts.map((p, i) => <span key={i} className={`absolute -translate-x-1/2 tabular-nums ${i === n - 1 ? "font-bold text-foreground" : ""} ${n > 8 && i !== n - 1 && ((n - 1 - i) % 2 === 1) ? "hidden sm:inline" : ""}`}
                        style={{ left: `${X(i)}%` }}>{p.label}</span>)}
                </div>
            </div>
        </div>
        <div className="h-6" />
        <ul className="sr-only">{pts.map((p, i) => <li key={i}>{p.long}: {p.pct}%{p.approx ? " تقريبي" : ""}</li>)}</ul>
    </section>;
}

// ── A screen of the drill-down: categories, brands or items ──────────────────────────────────────────
function DrillScreen({ card, cat, brand, branch, days }: { card: CardKey; cat: string | null; brand: string | null; branch: string; days: number }) {
    const metric = CARDS[card].metric;
    const level: Level = brand ? "item" : cat ? "brand" : "category";
    const base = { p_metric: metric, p_branch: branch || null, p_days: days };
    const here = useRpc<Breakdown>("inventory_breakdown", { ...base, p_level: level, p_category: cat, p_brand: brand });
    // Names for the path: from the level above (cached, so usually no second call).
    const cats = useRpc<Breakdown>("inventory_breakdown", cat ? { ...base, p_level: "category", p_category: null, p_brand: null } : null);
    const brands = useRpc<Breakdown>("inventory_breakdown", brand ? { ...base, p_level: "brand", p_category: cat, p_brand: null } : null);
    const catName = cat ? cats.data?.rows.find(r => r.id === cat)?.name ?? "…" : null;
    const brandName = brand ? brands.data?.rows.find(r => r.id === brand)?.name ?? "…" : null;

    const go = (to: "summary" | "card" | "cat") => {
        const p = new URLSearchParams(window.location.search);
        if (to === "summary") p.delete("card");
        if (to !== "cat") p.delete("cat");
        p.delete("brand");
        goToUrlQuery(p);
    };
    const back = () => go(brand ? "cat" : cat ? "card" : "summary");
    const crumbs: { label: string; to?: "summary" | "card" | "cat" }[] = [
        { label: "الملخص", to: "summary" },
        { label: CARDS[card].title, to: cat ? "card" : undefined },
        ...(catName ? [{ label: catName, to: brand ? "cat" as const : undefined }] : []),
        ...(brandName ? [{ label: brandName }] : []),
    ];
    const what = level === "category" ? "الأقسام" : level === "brand" ? "البراندات" : "المواد";
    const open = (r: Row) => {
        if (level === "category") setUrlQuery({ cat: r.id }, { drop: ["brand"] });
        else if (level === "brand") setUrlQuery({ brand: r.id });
    };

    return <section className="space-y-3">
        <div className="glass-card rounded-2xl p-3 md:p-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={back} className="px-3.5 py-2 rounded-xl bg-rose-600 text-white font-bold text-sm flex items-center gap-1.5 shadow-sm">
                <ArrowRight size={16} /> رجوع</button>
            <nav aria-label="المسار" className="flex flex-wrap items-center gap-1 text-sm min-w-0">
                {crumbs.map((c, i) => <span key={i} className="flex items-center gap-1 min-w-0">
                    {i > 0 && <span className="text-muted-foreground" aria-hidden>›</span>}
                    {c.to ? <button type="button" onClick={() => go(c.to!)} className="text-rose-500 hover:underline font-bold truncate max-w-[12rem]">{c.label}</button>
                        : <span className="font-bold truncate max-w-[14rem]" aria-current="page">{c.label}</span>}
                </span>)}
            </nav>
            <span className="ms-auto text-xs text-muted-foreground">{what}{SALES_METRICS.includes(metric) ? ` · آخر ${days} يوم` : ""}</span>
        </div>
        {here.failed ? <div className="glass-card rounded-2xl p-8 text-center text-sm text-red-500">ما انجلب. جرّب «تحديث».</div>
            : !here.data ? <div className="py-16 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>
                : <DataTable key={`${level}|${cat}|${brand}`} data={here.data} metric={metric} level={level} days={days} onOpen={level === "item" ? undefined : open} />}
    </section>;
}

// ── The table ────────────────────────────────────────────────────────────────────────────────────────
type Col = {
    key: string; label: string; num?: boolean;
    get: (r: Row) => number | string | null;            // for sorting
    show: (r: Row) => ReactNode;
    total?: (rows: Row[]) => ReactNode;
};
const daysAgo = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
const sum = (rows: Row[], f: (r: Row) => number) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);

function columns(metric: Metric, level: Level, days: number, data: Breakdown): Col[] {
    const isCount = COUNT_METRICS.includes(metric), isSales = SALES_METRICS.includes(metric);
    const usdOnly = Number(data.total_iqd) === 0 && Number(data.total_usd) > 0;
    const pctOf = (r: Row) => (isCount ? r.pct_count : usdOnly ? r.pct_usd : r.pct_iqd);
    const pctTotal = (rows: Row[]) => {
        const t = Number(isCount ? data.total_count : usdOnly ? data.total_usd : data.total_iqd);
        const v = sum(rows, r => (isCount ? r.count : usdOnly ? r.value_usd : r.value_iqd));
        return t ? `${Math.round((1000 * v) / t) / 10}%` : "—";
    };
    const name: Col = { key: "name", label: level === "category" ? "القسم" : level === "brand" ? "البراند" : "المادة", get: r => r.name,
        show: r => <span className="font-bold">{r.name}{r.unpriced > 0 && <span className="ms-1.5 text-[10px] text-amber-500 font-bold whitespace-nowrap">
            {isSales ? `${enNum(r.unpriced)} سطر ربحه غير محسوب` : `${enNum(r.unpriced)} بدون سعر`}</span>}</span> };
    const iqd: Col = { key: "iqd", num: true, label: metric === "sales" ? "المبيعات (د.ع)" : metric === "profit" ? "الربح (د.ع)" : metric === "qty" ? "الكمية" : "القيمة (د.ع)",
        get: r => Number(r.value_iqd), show: r => metric === "qty" ? dec(r.value_iqd) : iqdNum(r.value_iqd),
        total: rows => metric === "qty" ? dec(sum(rows, r => r.value_iqd)) : iqdNum(sum(rows, r => r.value_iqd)) };
    const usdC: Col = { key: "usd", num: true, label: "القيمة ($)", get: r => Number(r.value_usd),
        show: r => Number(r.value_usd) ? <span className="text-sky-500">{usd(r.value_usd)}</span> : <span className="text-muted-foreground">—</span>,
        total: rows => <span className="text-sky-500">{usd(sum(rows, r => r.value_usd))}</span> };
    const cnt: Col = { key: "count", num: true, label: isSales ? "الأسطر" : "عدد المواد", get: r => Number(r.count), show: r => enNum(r.count), total: rows => enNum(sum(rows, r => r.count)) };
    const pct: Col = { key: "pct", num: true, label: usdOnly && !isCount ? "النسبة (من الدولار)" : "النسبة", get: r => Number(pctOf(r) ?? -1),
        show: r => <PctBar pct={pctOf(r)} className="min-w-[7rem]" />, total: rows => pctTotal(rows) };
    if (level !== "item") return isSales ? [name, iqd, cnt, pct] : [name, iqd, usdC, cnt, pct];
    const qty: Col = { key: "qty", num: true, label: `الكمية المباعة (${days} يوم)`, get: r => Number(r.sold_qty ?? -1),
        show: r => r.sold_qty == null ? <span className="text-muted-foreground">—</span> : <>{dec(r.sold_qty)}{r.unit ? <span className="text-[10px] text-muted-foreground"> {r.unit}</span> : null}</> };
    const last: Col = { key: "last", label: "آخر بيع", get: r => r.last_sold_at ?? "",
        show: r => r.last_sold_at ? <span className="whitespace-nowrap"><span dir="ltr">{fmtBaghdad(r.last_sold_at).slice(0, 10)}</span>
            <span className="text-[11px] text-muted-foreground"> · قبل {enNum(daysAgo(r.last_sold_at))} يوم</span></span> : <span className="text-amber-500 text-xs font-bold">ما انباعت</span> };
    const stock: Col = { key: "stock", num: true, label: "الرصيد", get: r => Number(r.stock ?? -1),
        show: r => r.stock == null ? "—" : <>{dec(r.stock)}{r.unit ? <span className="text-[10px] text-muted-foreground"> {r.unit}</span> : null}</> };
    return isSales ? [name, qty, iqd, pct, last, stock] : [name, qty, iqd, usdC, pct, last, stock];
}

function DataTable({ data, metric, level, days, onOpen }: { data: Breakdown; metric: Metric; level: Level; days: number; onOpen?: (r: Row) => void }) {
    const cols = useMemo(() => columns(metric, level, days, data), [metric, level, days, data]);
    const defaultKey = COUNT_METRICS.includes(metric) && level !== "item" ? "count" : "iqd";
    const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
    const [qText, setQText] = useState("");
    const [shown, setShown] = useState(PAGE);
    const rows = useMemo(() => {
        const words = searchWords(qText);
        let r = words.length ? data.rows.filter(x => matchesWords(words, x.name)) : data.rows;
        if (sort) {
            const c = cols.find(x => x.key === sort.key)!;
            r = [...r].sort((a, b) => {
                const va = c.get(a), vb = c.get(b);
                const d = typeof va === "number" && typeof vb === "number" ? va - vb : String(va ?? "").localeCompare(String(vb ?? ""), "ar");
                return d * sort.dir;
            });
        }
        return r;
    }, [data.rows, qText, sort, cols]);
    const activeKey = sort?.key ?? defaultKey, activeDir = sort?.dir ?? -1;
    const clickSort = (k: string) => setSort(s => {
        const cur = s ?? { key: defaultKey, dir: -1 as const };
        return cur.key === k ? { key: k, dir: (cur.dir === 1 ? -1 : 1) as 1 | -1 } : { key: k, dir: k === "name" ? 1 : -1 };
    });
    const visible = rows.slice(0, shown);
    const what = level === "category" ? "قسم" : level === "brand" ? "براند" : "مادة";
    const searchLabel = level === "category" ? "بحث بالأقسام…" : level === "brand" ? "بحث بالبراندات…" : "بحث بالمواد…";

    return <div className="glass-card rounded-2xl">
        <div className="p-3 border-b border-border flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[12rem] max-w-md">
                <Search size={15} className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground" />
                <input value={qText} onChange={e => { setQText(e.target.value); setShown(PAGE); }} placeholder={searchLabel} aria-label={searchLabel}
                    className="w-full ps-9 pe-3 py-2 rounded-xl bg-background border border-border text-sm" />
            </div>
            <span className="text-xs text-muted-foreground ms-auto">{enNum(rows.length)} {what}{rows.length !== data.rows.length ? ` من ${enNum(data.rows.length)}` : ""}</span>
            {/* Sort, on phones (on wider screens the table's headers sort). */}
            <select value={`${activeKey}|${activeDir}`} onChange={e => { const [k, d] = e.target.value.split("|"); setSort({ key: k, dir: Number(d) as 1 | -1 }); }}
                className="xl:hidden px-2 py-2 rounded-xl bg-background border border-border text-xs" aria-label="الترتيب">
                {cols.flatMap(c => [<option key={`${c.key}-d`} value={`${c.key}|-1`}>{c.label} ↓</option>, <option key={`${c.key}-a`} value={`${c.key}|1`}>{c.label} ↑</option>])}
            </select>
        </div>
        {!rows.length ? <div className="p-8 text-center text-sm text-muted-foreground">{data.rows.length ? "ماكو نتائج للبحث." : "ماكو شي هنا."}</div> : <>
            {/* Wide screens: the table, its header fixed while scrolling. */}
            <div className="hidden xl:block">
                <table className="w-full text-sm">
                    <thead className={STICKY_HEAD}>
                        <tr className="border-b border-border">{cols.map(c => <th key={c.key} scope="col" aria-sort={activeKey === c.key ? (activeDir === 1 ? "ascending" : "descending") : "none"}
                            className={`px-3 py-2.5 font-bold text-xs text-muted-foreground whitespace-nowrap ${c.num ? "text-end" : "text-start"}`}>
                            <button type="button" onClick={() => clickSort(c.key)} className={`inline-flex items-center gap-1 hover:text-foreground ${activeKey === c.key ? "text-foreground" : ""}`}>
                                {c.label}{activeKey === c.key ? (activeDir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : null}
                            </button></th>)}
                            {onOpen && <th className="w-6" aria-hidden />}</tr>
                    </thead>
                    <tbody>{visible.map(r => <tr key={r.id} onClick={onOpen ? () => onOpen(r) : undefined}
                        onKeyDown={onOpen ? e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(r); } } : undefined}
                        tabIndex={onOpen ? 0 : undefined} role={onOpen ? "link" : undefined}
                        className={`border-t border-border/40 even:bg-muted/25 ${onOpen ? "cursor-pointer hover:bg-rose-500/5 focus:bg-rose-500/5 focus:outline-none" : ""}`}>
                        {cols.map(c => <td key={c.key} className={`px-3 py-2 ${c.num ? "text-end tabular-nums whitespace-nowrap" : ""}`}>{c.show(r)}</td>)}
                        {onOpen && <td className="px-2 text-muted-foreground"><ChevronLeft size={14} /></td>}
                    </tr>)}</tbody>
                    <tfoot className="sticky bottom-0 z-10 bg-card shadow-[0_-1px_0_var(--color-border)]">
                        <tr className="border-t-2 border-border font-bold">
                            {cols.map((c, i) => <td key={c.key} className={`px-3 py-2.5 ${c.num ? "text-end tabular-nums whitespace-nowrap" : ""}`}>
                                {i === 0 ? `المجموع (${enNum(rows.length)})` : c.total ? c.total(rows) : ""}</td>)}
                            {onOpen && <td />}
                        </tr>
                    </tfoot>
                </table>
            </div>
            {/* Phones: a small card per row. */}
            <div className="xl:hidden divide-y divide-border/50">
                {visible.map((r, i) => {
                    const [first, ...rest] = cols;
                    const pctCol = rest.find(c => c.key === "pct");
                    const others = rest.filter(c => c.key !== "pct");
                    const body = <>
                        <div className="flex items-start gap-2"><div className="flex-1 min-w-0 text-sm">{first.show(r)}</div>
                            {onOpen && <ChevronLeft size={16} className="text-muted-foreground shrink-0 mt-0.5" />}</div>
                        {pctCol && <div className="mt-2 text-xs flex">{pctCol.show(r)}</div>}
                        <dl className="mt-2 grid grid-cols-1 min-[440px]:grid-cols-2 gap-x-4 gap-y-1 text-xs">
                            {others.map(c => <div key={c.key} className="flex justify-between gap-2 min-w-0">
                                <dt className="text-muted-foreground truncate">{c.label}</dt>
                                <dd className="font-bold tabular-nums text-end">{c.show(r)}</dd>
                            </div>)}
                        </dl>
                    </>;
                    const cls = `w-full text-start p-3 block ${i % 2 ? "bg-muted/25" : ""}`;
                    return onOpen ? <button key={r.id} type="button" onClick={() => onOpen(r)} className={cls}>{body}</button> : <div key={r.id} className={cls}>{body}</div>;
                })}
                <div className="p-3 bg-muted/40 text-xs font-bold space-y-1">
                    <div>المجموع ({enNum(rows.length)})</div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1">{cols.filter(c => c.total).map(c => <div key={c.key} className="flex justify-between gap-2">
                        <span className="text-muted-foreground font-normal">{c.label}</span><span className="tabular-nums">{c.total!(rows)}</span></div>)}</div>
                </div>
            </div>
            {rows.length > shown && <div className="p-3 border-t border-border text-center">
                <button type="button" onClick={() => setShown(n => n + PAGE)} className="text-sm font-bold text-rose-500">عرض المزيد ({enNum(rows.length - shown)})</button>
            </div>}
        </>}
    </div>;
}
