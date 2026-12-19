"use client";

// «الملخص المخزني»: the third tab of /inventory (Owner and Admin; inventory summary, phase 4, migration 20261249).
// The cards come from inventory_summary(); a click on a card opens, right under its row, the card's categories,
// then a category's brands, then a brand's items: a list inside a list, each level asked from the server
// (inventory_breakdown) when it opens, and kept while it is closed. Money: dinars and dollars side by side,
// never added (owner rule). Stagnant: stock, no sale in 30 days, created more than 30 days ago.
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronLeft, Loader2, RefreshCw } from "lucide-react";
import { showError } from "@/lib/alerts";
import { attendanceMissing, dbMessage, enNum, fmtBaghdad, rpc } from "@/lib/attendance";
import { dec, iqdNum, usd } from "@/lib/salesLedger";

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

const DAYS = [30, 90, 365];
const NEXT: Record<Level, Level | null> = { category: "brand", brand: "item", item: null };
const COUNT_METRICS: Metric[] = ["stock_items", "stagnant_items"];
const MONEY2_METRICS: Metric[] = ["stock_value", "stagnant_value"];   // dinars and dollars
const ITEM_SHOW = 50;

/** The cards, in the spec's order; each opens the drill-down of its metric. */
type CardKey = "stock_value" | "stock_items" | "stagnant_value" | "stagnant_items" | "stagnant_pct" | "top_sellers" | "top_profit" | "best_item" | "sales_share";
const CARD_METRIC: Record<CardKey, Metric> = {
    stock_value: "stock_value", stock_items: "stock_items", stagnant_value: "stagnant_value", stagnant_items: "stagnant_items",
    stagnant_pct: "stagnant_items", top_sellers: "sales", top_profit: "profit", best_item: "profit", sales_share: "sales",
};
const METRIC_LABEL: Record<Metric, string> = {
    stock_value: "قيمة المخزن", stock_items: "عدد المواد", stagnant_value: "قيمة الراكد", stagnant_items: "عدد الراكد",
    sales: "المبيعات", profit: "الربح", qty: "الكمية",
};

export function InventorySummary({ branches }: { branches: Branch[] }) {
    const [branch, setBranch] = useState("");
    const [days, setDays] = useState(30);
    const [tick, setTick] = useState(0);
    const [res, setRes] = useState<{ key: string; data: Summary | null } | null>(null);
    const [missing, setMissing] = useState(false);
    const [open, setOpen] = useState<CardKey | null>(null);
    const [filled, setFilled] = useState(false);

    // Past months of the stagnant chart: taken once per opening when missing (the monthly job takes the rest).
    useEffect(() => {
        let live = true;
        rpc("inventory_snapshot_fill").then(({ error, status }: { error: { code?: string; message?: string } | null; status: number }) => {
            if (!live) return;
            if (error && attendanceMissing(error, status)) setMissing(true);
            setFilled(true);
        });
        return () => { live = false; };
    }, []);

    const key = `${tick}|${branch}|${days}`;
    const data = res?.data ?? null, loading = res?.key !== key && !missing;
    useEffect(() => {
        if (!filled) return;
        let live = true;
        rpc("inventory_summary", { p_branch: branch || null, p_days: days })
            .then(({ data: d, error, status }: { data: unknown; error: { code?: string; message?: string } | null; status: number }) => {
                if (!live) return;
                if (error) {
                    if (attendanceMissing(error, status)) { setMissing(true); return; }
                    showError("تعذّر تحميل الملخص", dbMessage(error));
                    setRes(r => ({ key, data: r?.data ?? null })); return;
                }
                setRes({ key, data: d as Summary });
            });
        return () => { live = false; };
    }, [filled, key, branch, days]);

    if (missing) return <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground">الملخص المخزني مو مفعّل على القاعدة بعد (migration 20261249).</div>;

    const s = data;
    const toggle = (k: CardKey) => setOpen(o => (o === k ? null : k));
    // The drill-down of the open card, as a full-width row right after that card in the grid.
    const panel = (k: CardKey) => open === k && <div className="col-span-full">
        <DrillDown key={`${branch}|${days}|${CARD_METRIC[k]}`} metric={CARD_METRIC[k]} branch={branch} days={days} onClose={() => setOpen(null)} />
    </div>;
    const card = (k: CardKey, title: string, body: ReactNode, wide?: boolean) => <Fragment key={k}>
        <button type="button" onClick={() => toggle(k)} aria-expanded={open === k}
            className={`text-start glass-card rounded-2xl p-4 border transition ${wide ? "sm:col-span-2" : ""} ${open === k ? "border-rose-500 ring-1 ring-rose-500/40" : "border-border hover:border-rose-500/40"}`}>
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground font-bold">
                <span>{title}</span>{open === k ? <ChevronDown size={14} /> : <ChevronLeft size={14} />}
            </div>
            <div className="mt-2">{body}</div>
        </button>
        {panel(k)}
    </Fragment>;

    return <div className="space-y-5">
        <div className="glass-card rounded-2xl p-4 flex flex-wrap items-center gap-2">
            <select value={branch} onChange={e => { setBranch(e.target.value); setOpen(null); }} className="px-3 py-2 rounded-xl bg-background border border-border text-sm" aria-label="الفرع">
                <option value="">كل الفروع</option>
                {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <span className="text-xs text-muted-foreground ms-2">فترة المبيعات</span>
            {DAYS.map(d => <button key={d} type="button" onClick={() => setDays(d)}
                className={`px-3 py-1.5 rounded-full text-sm font-bold border ${days === d ? "bg-rose-600 text-white border-rose-600" : "bg-card border-border"}`}>{d} يوم</button>)}
            <button type="button" onClick={() => setTick(t => t + 1)} className="ms-auto p-2.5 rounded-xl bg-muted border border-border" title="تحديث">
                {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}</button>
        </div>

        {!s ? <div className="py-16 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div> : <>
            {(s.negative_items > 0 || s.unpriced_items > 0) && <div className="flex flex-wrap gap-2 text-xs">
                {s.unpriced_items > 0 && <span className="px-3 py-1.5 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/30 font-bold">{enNum(s.unpriced_items)} مادة بيها رصيد بدون سعر شراء: قيمتها محسوبة صفر</span>}
                {s.negative_items > 0 && <span className="px-3 py-1.5 rounded-full bg-red-500/10 text-red-500 border border-red-500/30 font-bold flex items-center gap-1"><AlertTriangle size={12} /> {enNum(s.negative_items)} مادة رصيدها بالسالب: ما داخلة بالحساب</span>}
            </div>}

            <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 ${loading ? "opacity-60" : ""}`}>
                {card("stock_value", "قيمة المخزن", <Money iqd={s.stock_value_iqd} usdV={s.stock_value_usd} />)}
                {card("stock_items", "عدد المواد", <Big v={enNum(s.stock_items)} sub={`${enNum(s.stock_items_iqd)} بالدينار · ${enNum(s.stock_items_usd)} بالدولار`} />)}
                {card("stagnant_value", "قيمة الراكد", <Money iqd={s.stagnant_value_iqd} usdV={s.stagnant_value_usd} />)}
                {card("stagnant_items", "عدد الراكد", <Big v={enNum(s.stagnant_items)} sub="بيها رصيد وما انباعت 30 يوم" />)}
                {card("stagnant_pct", "نسبة الراكد", <Big v={s.stagnant_pct_items == null ? "—" : `${s.stagnant_pct_items}%`}
                    sub={`من المواد · بالقيمة ${s.stagnant_pct_value_iqd ?? "—"}% دينار، ${s.stagnant_pct_value_usd ?? "—"}% دولار`} />)}
                {card("best_item", "المادة الأكثر ربحاً", s.best_item ? <Big v={s.best_item.item_name} small
                    sub={`ربح ${iqdNum(s.best_item.profit_iqd)} د.ع من ${iqdNum(s.best_item.sales)}`} /> : <Big v="—" sub="ماكو ربح محسوب بالفترة" />)}
                {card("top_sellers", `الأكثر مبيعاً · ${days} يوم`, <Top list={s.top_sellers} value={x => iqdNum(x.sales)} />, true)}
                {card("top_profit", `الأكثر ربحاً · ${days} يوم`, <Top list={s.top_profit} value={x => iqdNum(x.profit_iqd)} />, true)}
                {card("sales_share", `نسبة المبيعات · ${iqdNum(s.sales_total)} د.ع`, <Share rows={s.sales_share} />, true)}
            </div>

            <StagnantChart months={s.stagnant_monthly} nowPct={s.stagnant_pct_items} />
        </>}
    </div>;
}

function Big({ v, sub, small }: { v: string; sub?: string; small?: boolean }) {
    return <><div className={`${small ? "text-base" : "text-2xl"} font-bold truncate`} dir="auto">{v}</div>
        {sub && <div className="text-[11px] text-muted-foreground mt-1">{sub}</div>}</>;
}
/** Dinars and dollars, one under the other, never added. */
function Money({ iqd, usdV }: { iqd: number; usdV: number }) {
    return <div className="space-y-0.5">
        <div className="text-2xl font-bold tabular-nums" dir="ltr">{iqdNum(iqd)} <span className="text-xs text-muted-foreground">د.ع</span></div>
        <div className="text-lg font-bold tabular-nums text-sky-500" dir="ltr">{usd(usdV)}</div>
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
    const max = Math.max(...rows.map(r => Number(r.pct || 0)), 1);
    return <div className="space-y-1.5">{rows.slice(0, 8).map(r => <div key={r.id || r.name} className="flex items-center gap-2 text-xs">
        <span className="w-24 truncate">{r.name}</span>
        <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full bg-rose-500" style={{ width: `${(100 * Number(r.pct || 0)) / max}%` }} /></div>
        <span className="w-12 text-end tabular-nums" dir="ltr">{r.pct ?? 0}%</span>
    </div>)}{rows.length > 8 && <div className="text-[11px] text-muted-foreground">+ {rows.length - 8} أقسام ثانية</div>}</div>;
}

/** Stagnant % of the items in stock, month by month (approximate months lighter), and this month so far. */
function StagnantChart({ months, nowPct }: { months: Month[]; nowPct: number | null }) {
    const bars = [...months.map(m => ({ label: m.month.slice(0, 7), pct: Number(m.stagnant_pct || 0), approx: m.approx, now: false })),
        { label: "هسه", pct: Number(nowPct || 0), approx: false, now: true }];
    const anyApprox = months.some(m => m.approx);
    return <section className="glass-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="font-bold text-sm">نسبة الراكد شهرياً</h3>
            {anyApprox && <span className="text-[11px] text-muted-foreground flex items-center gap-1.5"><span className="inline-block w-3 h-3 rounded-sm bg-rose-500/35" /> تقريبي — قبل بداية النظام</span>}
        </div>
        <div className="flex items-end gap-1.5 h-40" dir="ltr">
            {bars.map(b => <div key={b.label} className="flex-1 min-w-0 flex flex-col items-center justify-end h-full gap-1" title={`${b.label}: ${b.pct}%${b.approx ? " (تقريبي)" : ""}`}>
                <span className="text-[10px] tabular-nums text-muted-foreground">{b.pct}%</span>
                <div className={`w-full rounded-t ${b.now ? "bg-rose-600" : b.approx ? "bg-rose-500/35" : "bg-rose-500"}`} style={{ height: `${Math.max(b.pct, 1)}%` }} />
                <span className="text-[9px] text-muted-foreground truncate w-full text-center">{b.now ? b.label : b.label.slice(5)}</span>
            </div>)}
        </div>
    </section>;
}

/** The drill-down of one card: its categories, each opening its brands, each opening its items. */
function DrillDown({ metric, branch, days, onClose }: { metric: Metric; branch: string; days: number; onClose: () => void }) {
    return <div className="glass-card rounded-2xl p-3 md:p-4 border border-rose-500/30">
        <div className="flex items-center justify-between gap-2 mb-2">
            <h3 className="font-bold text-sm">{METRIC_LABEL[metric]} حسب القسم{["sales", "profit", "qty"].includes(metric) ? ` · آخر ${days} يوم` : ""}</h3>
            <button type="button" onClick={onClose} className="text-xs text-muted-foreground underline">إغلاق</button>
        </div>
        <LevelList metric={metric} branch={branch} days={days} level="category" depth={0} />
    </div>;
}

/** One level of the tree, asked from the server when it opens. */
function LevelList({ metric, branch, days, level, category, brand, depth }: {
    metric: Metric; branch: string; days: number; level: Level; category?: string; brand?: string; depth: number;
}) {
    const [data, setData] = useState<Breakdown | null>(null);
    const [failed, setFailed] = useState(false);
    const [shown, setShown] = useState(ITEM_SHOW);
    useEffect(() => {
        let live = true;
        rpc("inventory_breakdown", { p_metric: metric, p_branch: branch || null, p_level: level, p_category: category ?? null, p_brand: brand ?? null, p_days: days })
            .then(({ data: d, error }: { data: unknown; error: { message?: string } | null }) => {
                if (!live) return;
                if (error) { setFailed(true); showError("تعذّر التحميل", dbMessage(error)); return; }
                setData(d as Breakdown);
            });
        return () => { live = false; };
    }, [metric, branch, days, level, category, brand]);

    const pad = { paddingInlineStart: `${depth * 16}px` };
    if (failed) return <div style={pad} className="py-2 text-xs text-red-500">ما انجلب.</div>;
    if (!data) return <div style={pad} className="py-2"><Loader2 size={14} className="animate-spin text-muted-foreground" /></div>;
    if (!data.rows.length) return <div style={pad} className="py-2 text-xs text-muted-foreground">ماكو شي هنا.</div>;
    const rows = level === "item" ? data.rows.slice(0, shown) : data.rows;
    return <div className={depth ? "border-s border-border/60 ms-2" : ""}>
        {rows.map(r => <TreeRow key={r.id} row={r} metric={metric} branch={branch} days={days} level={level} category={category} depth={depth} />)}
        {level === "item" && data.rows.length > shown && <div style={pad} className="py-1.5">
            <button type="button" onClick={() => setShown(n => n + ITEM_SHOW)} className="text-xs font-bold text-rose-500">عرض المزيد ({enNum(data.rows.length - shown)})</button>
        </div>}
    </div>;
}

function TreeRow({ row, metric, branch, days, level, category, depth }: {
    row: Row; metric: Metric; branch: string; days: number; level: Level; category?: string; depth: number;
}) {
    const [open, setOpen] = useState(false);
    const [seen, setSeen] = useState(false);   // opened once: the children stay mounted (and loaded) when closed
    const next = NEXT[level];
    const isCount = COUNT_METRICS.includes(metric), twoMoney = MONEY2_METRICS.includes(metric);
    const value = isCount ? enNum(row.count) : metric === "qty" ? dec(row.value_iqd) : iqdNum(row.value_iqd);
    const pct = isCount ? row.pct_count : row.pct_iqd;
    const click = () => { if (!next) return; setOpen(o => !o); setSeen(true); };
    return <div>
        <div role={next ? "button" : undefined} tabIndex={next ? 0 : undefined} onClick={click}
            onKeyDown={e => { if (next && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); click(); } }}
            style={{ paddingInlineStart: `${depth * 16 + 4}px` }}
            className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pe-2 rounded-lg text-sm ${next ? "cursor-pointer hover:bg-muted/50" : ""} ${open ? "bg-muted/40" : ""}`}>
            <span className="w-4 text-muted-foreground shrink-0">{next ? (open ? "▾" : "▸") : "·"}</span>
            <span className={`flex-1 min-w-[140px] ${level === "item" ? "" : "font-bold"}`}>{row.name}
                {row.unpriced > 0 && <span className="ms-1.5 text-[10px] text-amber-500 font-bold">
                    {["sales", "profit", "qty"].includes(metric) ? `${enNum(row.unpriced)} سطر ربحه غير محسوب` : `${enNum(row.unpriced)} بدون سعر`}</span>}</span>
            {!(twoMoney && Number(row.value_iqd) === 0 && Number(row.value_usd) > 0) &&
                <span className="tabular-nums font-bold" dir="ltr">{value}{!isCount && metric !== "qty" && <span className="text-[10px] text-muted-foreground"> د.ع</span>}</span>}
            {twoMoney && Number(row.value_usd) > 0 && <span className="tabular-nums font-bold text-sky-500" dir="ltr">{usd(row.value_usd)}</span>}
            <span className="tabular-nums text-xs text-muted-foreground min-w-[3.5rem] text-end" dir="rtl">
                {pct == null ? "" : `${pct}%`}{twoMoney && row.pct_usd != null && Number(row.value_usd) > 0 ? ` · ${row.pct_usd}% من الدولار` : ""}</span>
            {level === "item" && <span className="basis-full sm:basis-auto text-[11px] text-muted-foreground flex flex-wrap gap-x-3" style={{ paddingInlineStart: "20px" }}>
                {["sales", "profit", "qty"].includes(metric) && <span>{enNum(row.count)} سطر</span>}
                <span>الكمية المباعة <b dir="ltr">{row.sold_qty == null ? "—" : dec(row.sold_qty)}</b></span>
                <span>آخر بيع <b dir="ltr">{row.last_sold_at ? fmtBaghdad(row.last_sold_at).slice(0, 10) : "ماكو"}</b></span>
                <span>الرصيد <b dir="ltr">{row.stock == null ? "—" : dec(row.stock)}</b>{row.unit ? ` ${row.unit}` : ""}</span>
            </span>}
        </div>
        {next && seen && <div className={open ? "" : "hidden"}>
            <LevelList metric={metric} branch={branch} days={days} level={next}
                category={level === "category" ? row.id : category} brand={level === "brand" ? row.id : undefined} depth={depth + 1} />
        </div>}
    </div>;
}
