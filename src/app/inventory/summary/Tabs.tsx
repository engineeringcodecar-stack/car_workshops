"use client";

// The sub-tabs of «الملخص المخزني» that work from inventory_insights: the stock status strip of «نظرة عامة»,
// «البيع والربح», «المشتريات», «الراكد والتصريف», «الجرد» and «تنبيهات المواد». Each opened thing is a new
// screen kept in the address (sub, view, status, supplier, group, kind, cover, growth, item), so the
// browser's back button and a reload come back to it.
import { type ReactNode, useMemo } from "react";
import {
    AlertTriangle, ArrowLeftRight, BadgeDollarSign, ChevronLeft, CalendarClock, ClipboardCheck, Eye, Hourglass, Package, PackageCheck, PackageMinus,
    PackageX, ShoppingCart, Snowflake, TrendingUp, Truck,
} from "lucide-react";
import { enNum } from "@/lib/attendance";
import { iqdNum, MEDALS, ShareBar, usd } from "@/lib/salesLedger";
import { setUrlQuery } from "@/lib/useUrlQuery";
import type { Ctx } from "./ctx";
import {
    type Action, ACTION_ORDER, ACTIONS, AGE_ORDER, ageOf, AGES, type AlertKind, ALERT_ORDER, ALERTS, alertsOf, codeOf, COVER, countPlan,
    CYCLE, type CountRow, daysSince, decide, GROWTH, inStatus, type Item, marginText, normName, paceDays, planOf, type PlanRow,
    qtyText, type Status, STATUS, STATUS_ORDER, stillDays, stockText, unitOf, valueOf,
} from "./model";
import { type Col, type Crumb, Empty, exportXlsx, ExportButton, GridTable, Pills, ScreenHead, TabIntro, Tile } from "./shared";

export const openItem = (id: string) => setUrlQuery({ item: id });
const sumOf = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);
const dash = <span className="text-muted-foreground">—</span>;
const dateText = (d: string | null) => d ? <span className="whitespace-nowrap"><span dir="ltr">{d}</span>
    <span className="text-[11px] text-muted-foreground"> · قبل {enNum(daysSince(d) ?? 0)} يوم</span></span> : <span className="text-amber-500 text-xs font-bold">ما انباعت</span>;
const Money = ({ iqd, usdV }: { iqd: number; usdV: number }) => <span className="inline-flex flex-col items-end leading-tight">
    <span dir="ltr">{iqdNum(Math.round(iqd))} <span className="text-[10px] text-muted-foreground">د.ع</span></span>
    {usdV > 0 && <span dir="ltr" className="text-sky-500 text-xs">{usd(usdV)}</span>}</span>;

/** Dinars and dollars side by side, never added. */
function IqdUsd({ iqd, usdV }: { iqd: number; usdV: number }) {
    return <span className="inline-flex flex-wrap gap-x-2"><span><bdi>{iqdNum(Math.round(iqd))}</bdi> د.ع</span>
        {usdV > 0 && <span className="text-sky-500 font-bold"><bdi>{usd(usdV)}</bdi></span>}</span>;
}

// ── Shared columns ──────────────────────────────────────────────────────────────────────────────────
function nameCol<T>(ctx: Ctx, it: (r: T) => Item, extra?: (r: T) => ReactNode): Col<T> {
    return {
        key: "name", label: "المادة", get: r => it(r).name,
        show: r => { const i = it(r); return <span className="block min-w-0">
            <span className="font-bold" dir="auto">{i.name}</span>
            <span className="block text-[11px] text-muted-foreground">{[codeOf(i) && `ت ${codeOf(i)}`, !ctx.branch && ctx.branchName(i.branch)].filter(Boolean).join(" · ")}</span>
            {extra?.(r)}
        </span>; },
    };
}
const stockCol = <T,>(it: (r: T) => Item): Col<T> => ({ key: "stock", label: "الرصيد", num: true, get: r => it(r).qty,
    show: r => { const i = it(r); return <span className={i.qty < 0 ? "text-red-500 font-bold" : i.qty === 0 ? "text-orange-500 font-bold" : ""}>{i.qty === 0 ? "نافد" : stockText(i)}</span>; } });
const lastCol = <T,>(it: (r: T) => Item): Col<T> => ({ key: "last", label: "آخر بيع", get: r => it(r).last, show: r => dateText(it(r).last) });
function valueCols<T>(ctx: Ctx, it: (r: T) => Item): Col<T>[] {
    if (!ctx.ins.money) return [];
    return [
        { key: "viqd", label: "القيمة (د.ع)", num: true, get: r => valueOf(it(r)).iqd, show: r => valueOf(it(r)).iqd ? iqdNum(Math.round(valueOf(it(r)).iqd)) : dash, total: rows => iqdNum(Math.round(sumOf(rows, r => valueOf(it(r)).iqd))) },
        { key: "vusd", label: "القيمة ($)", num: true, get: r => valueOf(it(r)).usd, show: r => valueOf(it(r)).usd ? <span className="text-sky-500">{usd(valueOf(it(r)).usd)}</span> : dash, total: rows => <span className="text-sky-500">{usd(sumOf(rows, r => valueOf(it(r)).usd))}</span> },
    ];
}
const searchOf = (ctx: Ctx) => (i: Item) => `${i.name} ${codeOf(i)} ${i.supplier ?? ""} ${ctx.catName(i.cat)}`;

// ── «نظرة عامة»: the stock status strip, and the screen of one status ─────────────────────────────────
const STATUS_ICON: Record<Status, ReactNode> = {
    all: <Package size={16} />, available: <PackageCheck size={16} />, low: <PackageMinus size={16} />,
    out: <PackageX size={16} />, stagnant: <Snowflake size={16} />, negative: <AlertTriangle size={16} />,
};
export function StatusStrip({ ctx }: { ctx: Ctx }) {
    return <section className="space-y-2">
        <h3 className="text-sm font-bold text-muted-foreground">حالة المخزن</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {STATUS_ORDER.map(s => <Tile key={s} icon={STATUS_ICON[s]} title={STATUS[s].label} tone={STATUS[s].tone}
                value={enNum(ctx.items.filter(i => inStatus(i, s)).length)}
                sub={s === "stagnant" ? `بيها رصيد وما انباعت ${ctx.days} يوم` : STATUS[s].hint}
                onOpen={() => setUrlQuery({ status: s }, { drop: ["card", "cat", "brand"] })} />)}
        </div>
    </section>;
}
export function StatusScreen({ ctx, status, root }: { ctx: Ctx; status: Status; root: Crumb[] }) {
    const rows = useMemo(() => ctx.items.filter(i => inStatus(i, status)), [ctx.items, status]);
    const cols: Col<Item>[] = [
        nameCol<Item>(ctx, i => i), { key: "cat", label: "القسم", get: i => ctx.catName(i.cat), show: i => ctx.catName(i.cat) },
        stockCol<Item>(i => i), { key: "min", label: "الحد الأدنى", num: true, get: i => i.min, show: i => i.min ? qtyText(i, i.min) : dash },
        ...valueCols<Item>(ctx, i => i), lastCol<Item>(i => i),
    ];
    const back = () => setUrlQuery({ status: null });
    return <section className="space-y-3">
        <ScreenHead crumbs={[...root, { label: STATUS[status].label }]} onBack={back}
            end={<ExportButton onClick={() => exportXlsx([{ name: STATUS[status].label, rows: rows.map(itemSheetRow(ctx)) }], `المخزن_${STATUS[status].label}`)} />} />
        <p className="text-xs text-muted-foreground px-1">{STATUS[status].hint}{status === "stagnant" ? ` (${ctx.days} يوم، وعمرها أكثر من ${ctx.days} يوم)` : ""}.</p>
        <GridTable rows={rows} cols={cols} rowKey={i => i.id} search={searchOf(ctx)} onOpen={i => openItem(i.id)}
            defaultSort={status === "stagnant" && ctx.ins.money ? { key: "viqd", dir: -1 } : undefined} />
    </section>;
}
function itemSheetRow(ctx: Ctx) {
    return (i: Item) => ({
        "الفرع": ctx.branchName(i.branch), "ت": codeOf(i), "إسم المادة": i.name, "القسم": ctx.catName(i.cat), "الرصيد": stockText(i),
        "الحد الأدنى": i.min || "", ...(ctx.ins.money ? { "القيمة (د.ع)": Math.round(valueOf(i).iqd) || "", "القيمة ($)": Math.round(valueOf(i).usd * 100) / 100 || "" } : {}),
        "آخر بيع": i.last ?? "ما انباعت", "المورد": i.supplier ?? "",
    });
}

// ── «البيع والربح» ────────────────────────────────────────────────────────────────────────────────────
type SalesView = "top" | "profit" | "runout";
export function SalesTab({ ctx, view }: { ctx: Ctx; view: string | null }) {
    const money = ctx.ins.money;
    const v: SalesView = view === "profit" && money ? "profit" : view === "runout" ? "runout" : "top";
    const pace = paceDays(ctx.ins);
    const selling = useMemo(() => ctx.items.filter(i => i.ps > 0 || i.pq > 0), [ctx.items]);
    const totalSales = sumOf(selling, i => i.ps);
    const runout = useMemo(() => selling.filter(i => i.pq > 0).map(i => {
        const rate = i.pq / pace;
        return { i, rate, left: i.qty > 0 ? i.qty / rate : 0 };
    }).filter(r => r.left <= 30), [selling, pace]);
    const set = (x: SalesView) => setUrlQuery({ view: x === "top" ? null : x }, { replace: true });

    const name = nameCol<Item>(ctx, i => i);
    const qty: Col<Item> = { key: "qty", label: `الكمية (${ctx.days} يوم)`, num: true, get: i => i.pq,
        show: i => <>{qtyText(i, i.pq)}{i.badUnitLines > 0 && <span className="block text-[10px] text-amber-500">{enNum(i.badUnitLines)} سطر بوحدة غير معروفة</span>}</> };
    const sales: Col<Item> = { key: "sales", label: "المبيعات (د.ع)", num: true, get: i => i.ps, show: i => iqdNum(Math.round(i.ps)), total: rows => iqdNum(Math.round(sumOf(rows, i => i.ps))) };
    const pctOf = (i: Item) => (totalSales ? (100 * i.ps) / totalSales : null);
    const maxPct = Math.max(...selling.map(i => pctOf(i) ?? 0), 1);
    const share: Col<Item> = { key: "share", label: "النسبة من المبيعات", num: true, get: i => i.ps,
        show: i => <span className="block w-40 xl:w-48 ms-auto xl:ms-0"><ShareBar pct={pctOf(i)} max={maxPct} wide /></span> };
    const profit: Col<Item> = { key: "profit", label: "الربح (د.ع)", num: true, get: i => i.pp,
        show: i => <>{i.pp == null ? dash : <span className={i.pp < 0 ? "text-red-500" : ""}>{iqdNum(Math.round(i.pp))}</span>}
            {i.pu > 0 && <span className="block text-[10px] text-amber-500">{enNum(i.pu)} سطر ربحه غير محسوب</span>}</>,
        total: rows => iqdNum(Math.round(sumOf(rows, i => i.pp ?? 0))) };
    const margin: Col<Item> = { key: "margin", label: "هامش الربح", num: true, get: i => (i.ps > 0 && i.pp != null ? i.pp / i.ps : null),
        show: i => i.ps > 0 && i.pp != null ? `${Math.round(100 * i.pp / i.ps)}%` : dash };

    type RR = (typeof runout)[number];
    const rCols: Col<RR>[] = [
        nameCol<RR>(ctx, r => r.i), stockCol<RR>(r => r.i),
        { key: "month", label: "البيع بالشهر", num: true, get: r => r.rate * 30, show: r => qtyText(r.i, r.rate * 30) },
        { key: "left", label: "تكفي", num: true, get: r => r.left,
            show: r => <span className={`font-bold ${r.left < 7 ? "text-red-500" : "text-amber-500"}`}>{r.left <= 0 ? "خلصت" : `${enNum(Math.round(r.left))} يوم`}</span> },
        lastCol<RR>(r => r.i),
    ];

    return <div className="space-y-4">
        <TabIntro line="شنو ينباع، شنو يربح، وشنو قريب يخلص." title="البيع والربح">
            <p>كل الأرقام من سجل المبيعات (مبيعات المربع والنظام والخدمات) لآخر {ctx.days} يوم، بدون البيع بين الفروع. تغيّر الفترة من أزرار الفترة فوگ.</p>
            <ul>
                <li><b>الأكثر مبيعاً:</b> حسب مبلغ المبيعات بالدينار. الكمية بوحدة المادة نفسها (سطر المربع المباع بوحدة ثانية ينحوّل لوحدتها).</li>
                {money && <li><b>الأكثر ربحاً:</b> حسب مبلغ الربح، ويه هامش الربح (الربح ÷ المبيعات). الربح يطلع بس للي عنده صلاحية سعر الشراء.</li>}
                <li><b>شكد تكفي:</b> الرصيد ÷ سرعة البيع اليومية بالفترة. تطلع المواد اللي تكفي 30 يوم أو أقل.</li>
            </ul>
        </TabIntro>
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            <Tile icon={<TrendingUp size={16} />} title="المبيعات" tone="text-rose-500 bg-rose-500/10" value={`${iqdNum(Math.round(totalSales))} د.ع`}
                sub={`${enNum(selling.length)} مادة انباعت`} onOpen={() => set("top")} active={v === "top"} />
            {money && <Tile icon={<BadgeDollarSign size={16} />} title="الربح" tone="text-emerald-500 bg-emerald-500/10" value={`${iqdNum(Math.round(sumOf(selling, i => i.pp ?? 0)))} د.ع`}
                sub="بالدينار، من الأسطر اللي ربحها محسوب" onOpen={() => set("profit")} active={v === "profit"} />}
            <Tile icon={<Hourglass size={16} />} title="قريب يخلص" tone="text-amber-500 bg-amber-500/10" value={enNum(runout.length)}
                sub="تكفي 30 يوم أو أقل بنفس سرعة البيع" onOpen={() => set("runout")} active={v === "runout"} />
        </div>
        <Pills value={v} onChange={set} label="عرض" options={[
            { v: "top", label: "الأكثر مبيعاً" }, ...(money ? [{ v: "profit" as const, label: "الأكثر ربحاً" }] : []), { v: "runout", label: "شكد تكفي", count: runout.length },
        ]} />
        {v !== "runout" && <TopThree ctx={ctx} items={[...(v === "profit" ? selling.filter(i => i.pp != null) : selling)]
            .sort((a, b) => v === "profit" ? (b.pp ?? 0) - (a.pp ?? 0) : b.ps - a.ps).slice(0, 3)}
            main={i => v === "profit" ? `${iqdNum(Math.round(i.pp ?? 0))} د.ع` : `${iqdNum(Math.round(i.ps))} د.ع`}
            sub={i => v === "profit" ? `ربح من مبيعات ${iqdNum(Math.round(i.ps))} د.ع${i.ps > 0 && i.pp != null ? ` · هامش ${Math.round(100 * i.pp / i.ps)}%` : ""}` : `الكمية ${qtyText(i, i.pq)}`}
            pct={pctOf} />}
        {v === "top" && <GridTable key="top" rows={selling} rowKey={i => i.id} search={searchOf(ctx)} onOpen={i => openItem(i.id)}
            cols={[name, qty, sales, share, lastCol<Item>(i => i), stockCol<Item>(i => i)]} defaultSort={{ key: "sales", dir: -1 }} empty="ماكو مبيعات بالفترة." />}
        {v === "profit" && <GridTable key="profit" rows={selling.filter(i => i.pp != null)} rowKey={i => i.id} search={searchOf(ctx)} onOpen={i => openItem(i.id)}
            cols={[name, profit, margin, sales, qty]} defaultSort={{ key: "profit", dir: -1 }} empty="ماكو ربح محسوب بالفترة." />}
        {v === "runout" && <GridTable key="runout" rows={runout} rowKey={r => r.i.id} search={r => searchOf(ctx)(r.i)} onOpen={r => openItem(r.i.id)}
            cols={rCols} defaultSort={{ key: "left", dir: 1 }} empty="ماكو مادة قريبة تخلص: كل اللي ينباع يكفي أكثر من 30 يوم." />}
    </div>;
}

/** The first three of «الأكثر مبيعاً» / «الأكثر ربحاً» as cards (gold, silver, bronze); the table follows. */
function TopThree({ ctx, items, main, sub, pct }: { ctx: Ctx; items: Item[]; main: (i: Item) => string; sub: (i: Item) => string; pct: (i: Item) => number | null }) {
    if (!items.length) return null;
    return <div className="grid grid-cols-1 md:grid-cols-3 gap-3">{items.map((it, n) => <button key={it.id} type="button" onClick={() => openItem(it.id)}
        className={`group text-start glass-card rounded-2xl p-4 border-2 ${MEDALS[n].ring} hover:shadow-lg transition flex flex-col gap-2 min-w-0`}>
        <div className="flex items-center gap-2">
            <span className={`w-9 h-9 rounded-full grid place-items-center font-bold text-lg shrink-0 ${MEDALS[n].badge}`}>{n + 1}</span>
            <span className="flex-1 min-w-0"><span className="block font-bold truncate" title={it.name}>{it.name}</span>
                <span className="block text-[11px] text-muted-foreground truncate">{[ctx.branch ? null : ctx.branchName(it.branch), ctx.catName(it.cat), it.brand ? ctx.brandName(it.brand) : null].filter(Boolean).join(" · ")}</span></span>
            <ChevronLeft size={16} className="text-muted-foreground group-hover:text-rose-500 shrink-0" aria-hidden />
        </div>
        <div className="text-2xl font-bold tabular-nums" dir="ltr">{main(it)}</div>
        <ShareBar pct={pct(it)} wide />
        <div className="text-[11px] text-muted-foreground">{sub(it)}</div>
    </button>)}</div>;
}

// ── «المشتريات» ─────────────────────────────────────────────────────────────────────────────────────
type BuyRow = { i: Item; kind: string; order: number; cover: number | null; rate: number; spare: { o: Item; n: number }[]; costIqd: number; costUsd: number };
type BuyView = "buy" | "transfer" | "watch" | "sales";
function buyRows(ctx: Ctx, cover: number, growth: number) {
    const pace = paceDays(ctx.ins), plan = { cover, growth };
    const dec = (i: Item) => decide(i, i.pq / pace, plan);
    const out: BuyRow[] = [];
    for (const i of ctx.items) {
        const d = dec(i);
        if (d.kind === "idle") continue;
        const spare = d.kind !== "buy" ? [] : (ctx.sameName.get(normName(i.name)) ?? []).filter(o => o.branch !== i.branch && o.qty > 0)
            .map(o => ({ o, n: Math.floor(o.qty - dec(o).want) })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
        const c = d.order * (i.cost ?? 0);
        out.push({ i, kind: d.kind, order: d.order, cover: d.cover, rate: i.pq / pace, spare, costIqd: i.currency === "IQD" ? c : 0, costUsd: i.currency === "USD" ? c : 0 });
    }
    return out;
}
const supplierKey = (s: string | null) => s ?? "-";
const supplierLabel = (k: string) => (k === "-" ? "بدون مورد" : k);

function buyCols(ctx: Ctx, withSupplier: boolean): Col<BuyRow>[] {
    const money = ctx.ins.money;
    return [
        nameCol<BuyRow>(ctx, r => r.i, r => r.spare.length ? <span className="block text-[11px] text-sky-600 dark:text-sky-400 font-bold">
            تنقلها بدل الشراء: {r.spare.map(x => `${ctx.branchName(x.o.branch)} ${qtyText(x.o, x.n)}`).join(" · ")}</span> : null),
        ...(withSupplier ? [{ key: "sup", label: "المورد", get: (r: BuyRow) => r.i.supplier, show: (r: BuyRow) => r.i.supplier ?? <span className="text-amber-500 text-xs font-bold">بدون مورد</span> }] : []),
        stockCol<BuyRow>(r => r.i),
        { key: "month", label: "البيع بالشهر", num: true, get: r => r.rate * 30, show: r => qtyText(r.i, r.rate * 30) },
        { key: "cover", label: "تكفي", num: true, get: r => r.cover, show: r => r.cover == null ? dash : <span className={r.cover < 7 ? "text-red-500 font-bold" : ""}>{r.cover <= 0 ? "خلصت" : `${enNum(Math.round(r.cover))} يوم`}</span> },
        { key: "order", label: "الكمية المقترحة", num: true, get: r => r.order, show: r => r.order ? <b className="text-amber-600 dark:text-amber-400">{qtyText(r.i, r.order)}</b> : dash },
        ...(money ? [
            { key: "ciqd", label: "الكلفة (د.ع)", num: true, get: (r: BuyRow) => r.costIqd, show: (r: BuyRow) => r.costIqd ? iqdNum(Math.round(r.costIqd)) : dash, total: (rows: BuyRow[]) => iqdNum(Math.round(sumOf(rows, r => r.costIqd))) },
            { key: "cusd", label: "الكلفة ($)", num: true, get: (r: BuyRow) => r.costUsd, show: (r: BuyRow) => r.costUsd ? <span className="text-sky-500">{usd(r.costUsd)}</span> : dash, total: (rows: BuyRow[]) => <span className="text-sky-500">{usd(sumOf(rows, r => r.costUsd))}</span> },
        ] : []),
    ];
}
function buySheet(ctx: Ctx, rows: BuyRow[]) {
    return rows.map((r, n) => ({
        "#": n + 1, "الفرع": ctx.branchName(r.i.branch), "ت": codeOf(r.i), "إسم المادة": r.i.name, "الرصيد": r.i.qty === 0 ? "نافد" : stockText(r.i),
        "البيع بالشهر": Math.round(r.rate * 30 * 100) / 100, "تكفي (يوم)": r.cover == null ? "" : Math.round(r.cover), "الكمية المقترحة": r.order, "الوحدة": unitOf(r.i),
        ...(ctx.ins.money ? { "الكلفة (د.ع)": Math.round(r.costIqd) || "", "الكلفة ($)": Math.round(r.costUsd * 100) / 100 || "" } : {}),
        "تنقلها بدل الشراء": r.spare.map(x => `${ctx.branchName(x.o.branch)} ${qtyText(x.o, x.n)}`).join(" • "),
    }));
}
function exportSuppliers(ctx: Ctx, rows: BuyRow[]) {
    const m = new Map<string, BuyRow[]>();
    for (const r of rows) { const k = supplierKey(r.i.supplier); m.set(k, [...(m.get(k) ?? []), r]); }
    return exportXlsx([...m.entries()].sort((a, b) => (a[0] === "-" ? 1 : 0) - (b[0] === "-" ? 1 : 0) || a[0].localeCompare(b[0], "ar"))
        .map(([k, list]) => ({ name: supplierLabel(k), rows: buySheet(ctx, list) })), "طلبيات_المشتريات");
}

export function BuyTab({ ctx, q, root }: { ctx: Ctx; q: URLSearchParams; root: Crumb[] }) {
    const cover = COVER.includes(Number(q.get("cover"))) ? Number(q.get("cover")) : 30;
    const growth = GROWTH.includes(Number(q.get("growth"))) ? Number(q.get("growth")) : 0;
    const vq = q.get("view");
    const v: BuyView = vq === "transfer" || vq === "watch" || vq === "sales" ? vq : "buy";
    const supplier = q.get("supplier");
    const all = useMemo(() => buyRows(ctx, cover, growth), [ctx, cover, growth]);
    const buy = useMemo(() => all.filter(r => r.kind === "buy"), [all]);
    const transfer = useMemo(() => buy.filter(r => r.spare.length), [buy]);
    const watch = useMemo(() => all.filter(r => r.kind === "watch"), [all]);
    const sales = useMemo(() => all.filter(r => r.kind === "sales"), [all]);
    const money = ctx.ins.money;
    const set = (x: BuyView) => setUrlQuery({ view: x === "buy" ? null : x }, { replace: true, drop: ["supplier"] });

    if (supplier != null) {
        const rows = buy.filter(r => supplierKey(r.i.supplier) === supplier);
        return <section className="space-y-3">
            <ScreenHead crumbs={[...root, { label: supplierLabel(supplier) }]}
                onBack={() => setUrlQuery({ supplier: null })}
                end={<ExportButton onClick={() => exportXlsx([{ name: supplierLabel(supplier), rows: buySheet(ctx, rows) }], `طلبية_${supplierLabel(supplier)}`)} />} />
            <p className="text-xs text-muted-foreground px-1">يكفي لـ {cover} يوم{growth ? ` + ${growth}% نمو` : ""}. الكمية بوحدة المادة.{money ? " الكلفة تقديرية بسعر الشراء الحالي، الدينار والدولار كلٌّ وحده." : ""}</p>
            <GridTable rows={rows} cols={buyCols(ctx, false)} rowKey={r => r.i.id} search={r => searchOf(ctx)(r.i)} onOpen={r => openItem(r.i.id)}
                defaultSort={{ key: "cover", dir: 1 }} empty="ماكو شي يحتاج شراء من هذا المورد بهاي الإعدادات." />
        </section>;
    }

    const groups = (() => {
        const m = new Map<string, BuyRow[]>();
        for (const r of buy) { const k = supplierKey(r.i.supplier); m.set(k, [...(m.get(k) ?? []), r]); }
        return [...m.entries()].map(([k, list]) => ({ k, list, iqd: sumOf(list, r => r.costIqd), usdV: sumOf(list, r => r.costUsd) }))
            .sort((a, b) => (a.k === "-" ? 1 : 0) - (b.k === "-" ? 1 : 0) || b.iqd - a.iqd || b.list.length - a.list.length);
    })();
    const tIqd = sumOf(buy, r => r.costIqd), tUsd = sumOf(buy, r => r.costUsd);

    return <div className="space-y-4">
        <TabIntro line="شنو لازم ينشرى، ومن ياهو مورد، وشنو ينقل من فرع ثاني بدل الشراء." title="المشتريات">
            <p>لكل مادة تنباع: سرعة البيع اليومية = الكمية المباعة بآخر {ctx.days} يوم ÷ أيام الفترة.</p>
            <ul>
                <li><b>يحتاج شراء:</b> تنباع ورصيدها ما يكفي «يكفي لـ» يوم. الكمية المقترحة = سرعة البيع × الأيام × (1 + النمو المتوقع)، أو الحد الأدنى إذا أكبر، ناقص الموجود.</li>
                <li><b>تنقلها بدل الشراء:</b> نفس المادة (نفس الاسم) موجودة بفرع ثاني وزايدة عن حاجته بنفس الإعدادات.</li>
                <li><b>تحت المراقبة:</b> تنباع ورصيدها كافي، أو مادة جديدة ما انباعت بعد.</li>
                <li><b>للمبيعات:</b> راكدة (بيها رصيد وما انباعت {ctx.days} يوم): تروح لخطة التصريف.</li>
            </ul>
            <p>الطلبيات مقسمة حسب المورد المسجل بالمادة. التصدير: ملف Excel بيه ورقة لكل مورد. ما ينحفظ ولا ينرسل شي.</p>
        </TabIntro>
        <div className="glass-card rounded-2xl p-3 flex flex-wrap items-center gap-x-6 gap-y-2">
            <Pills size="sm" label="يكفي لـ" value={cover} onChange={x => setUrlQuery({ cover: x === 30 ? null : x }, { replace: true })} options={COVER.map(c => ({ v: c, label: `${c} يوم` }))} />
            <Pills size="sm" label="نمو متوقع" value={growth} onChange={x => setUrlQuery({ growth: x || null }, { replace: true })} options={GROWTH.map(g => ({ v: g, label: `${g}%` }))} />
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile icon={<ShoppingCart size={16} />} title="يحتاج شراء" tone="text-amber-500 bg-amber-500/10" value={enNum(buy.length)} active={v === "buy"} onOpen={() => set("buy")}
                sub={money ? <IqdUsd iqd={tIqd} usdV={tUsd} /> : `${enNum(groups.length)} مورد`} />
            <Tile icon={<ArrowLeftRight size={16} />} title="تنقلها بدل الشراء" tone="text-sky-500 bg-sky-500/10" value={enNum(transfer.length)} sub="موجودة وزايدة بفرع ثاني" active={v === "transfer"} onOpen={() => set("transfer")} />
            <Tile icon={<Eye size={16} />} title="تحت المراقبة" tone="text-emerald-500 bg-emerald-500/10" value={enNum(watch.length)} sub="تنباع ورصيدها كافي" active={v === "watch"} onOpen={() => set("watch")} />
            <Tile icon={<Snowflake size={16} />} title="للمبيعات" tone="text-amber-600 bg-amber-600/10" value={enNum(sales.length)} sub="راكدة: للتصريف" active={v === "sales"} onOpen={() => set("sales")} />
        </div>
        {v === "buy" && <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-sm flex-1">حسب المورد <span className="text-xs text-muted-foreground font-normal">({enNum(groups.length)})</span></h3>
                {buy.length > 0 && <ExportButton onClick={() => exportSuppliers(ctx, buy)} label="تصدير الطلبيات (ورقة لكل مورد)" />}
            </div>
            {!groups.length ? <Empty text={`ماكو شي يحتاج شراء بهاي الإعدادات: كل اللي ينباع رصيده يكفي ${cover} يوم.`} />
                : <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">{groups.map(g => <Tile key={g.k} icon={<Truck size={16} />}
                    tone={g.k === "-" ? "text-muted-foreground bg-muted" : "text-amber-500 bg-amber-500/10"} title={supplierLabel(g.k)} value={`${enNum(g.list.length)} مادة`}
                    sub={money && (g.iqd || g.usdV) ? <IqdUsd iqd={g.iqd} usdV={g.usdV} />
                        : g.k === "-" ? "سجّل المورد بالمادة حتى تنضاف لطلبيته" : undefined}
                    onOpen={() => setUrlQuery({ supplier: g.k })} />)}</div>}
        </section>}
        {v === "transfer" && <GridTable key="t" rows={transfer} cols={buyCols(ctx, true)} rowKey={r => r.i.id} search={r => searchOf(ctx)(r.i)} onOpen={r => openItem(r.i.id)}
            defaultSort={{ key: "cover", dir: 1 }} empty="ماكو مادة تحتاج شراء وموجودة زايدة بفرع ثاني." />}
        {v === "watch" && <GridTable key="w" rows={watch} cols={buyCols(ctx, true).filter(c => !["order", "ciqd", "cusd"].includes(c.key))} rowKey={r => r.i.id}
            search={r => searchOf(ctx)(r.i)} onOpen={r => openItem(r.i.id)} defaultSort={{ key: "cover", dir: 1 }} />}
        {v === "sales" && <GridTable key="s" rows={sales} rowKey={r => r.i.id} search={r => searchOf(ctx)(r.i)} onOpen={r => openItem(r.i.id)}
            cols={[nameCol<BuyRow>(ctx, r => r.i), stockCol<BuyRow>(r => r.i), ...valueCols<BuyRow>(ctx, r => r.i), lastCol<BuyRow>(r => r.i)]}
            tools={<button type="button" onClick={() => setUrlQuery({ sub: "stagnant" }, { drop: ["view", "supplier", "cover", "growth"] })}
                className="px-3 py-2 rounded-xl bg-muted border border-border text-xs font-bold">خطة التصريف ←</button>} />}
    </div>;
}

// ── «الراكد والتصريف» ──────────────────────────────────────────────────────────────────────────────
function Bars({ title, rows, money, onOpen }: { title: string; rows: { k: string; label: string; n: number; v: number }[]; money: boolean; onOpen: (k: string) => void }) {
    const max = Math.max(1, ...rows.map(r => (money ? r.v : r.n)));
    return <div className="glass-card rounded-2xl p-3 min-w-0">
        <h4 className="text-xs font-bold text-muted-foreground mb-2">{title}</h4>
        <ul className="space-y-0.5">{rows.map(r => <li key={r.k}><button type="button" onClick={() => onOpen(r.k)} className="w-full text-start text-xs rounded-lg px-1.5 py-1 hover:bg-rose-500/5 group">
            <div className="flex items-center justify-between gap-2">
                <span className="truncate font-bold group-hover:text-rose-500">{r.label}</span>
                <span className="tabular-nums text-muted-foreground shrink-0" dir="ltr">{money && r.v ? `${iqdNum(Math.round(r.v))} د.ع · ` : ""}{enNum(r.n)}</span>
            </div>
            <div className="h-1.5 mt-1 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.max(3, ((money ? r.v : r.n) / max) * 100)}%` }} /></div>
        </button></li>)}</ul>
    </div>;
}
function planCols(ctx: Ctx): Col<PlanRow>[] {
    return [
        nameCol<PlanRow>(ctx, r => r.item),
        { key: "cat", label: "القسم", get: r => ctx.catName(r.item.cat), show: r => ctx.catName(r.item.cat) },
        stockCol<PlanRow>(r => r.item), ...valueCols<PlanRow>(ctx, r => r.item),
        { key: "still", label: "واكفة من", num: true, get: r => stillDays(r.item), show: r => { const d = stillDays(r.item); return d == null ? dash : `${enNum(d)} يوم`; } },
        { key: "act", label: "الإجراء", get: r => ACTION_ORDER.indexOf(r.action), show: r => <span className="block">
            <span className={`inline-block px-2 py-0.5 rounded-md border text-[11px] font-bold ${ACTIONS[r.action].tone}`}>{ACTIONS[r.action].label}</span>
            <span className="block text-[11px] text-muted-foreground mt-0.5">{r.why}</span></span> },
        ...(ctx.ins.sell ? [{ key: "price", label: "سعر مقترح", num: true, get: (r: PlanRow) => r.price,
            show: (r: PlanRow) => r.price ? <span className="block"><b dir="ltr">{iqdNum(r.price)}</b><span className="block text-[10px] text-muted-foreground line-through" dir="ltr">{iqdNum(r.item.sell)}</span></span>
                : r.priceNote ? <span className="text-[11px] text-muted-foreground">{r.priceNote}</span> : dash }] : []),
    ];
}
function planSheet(ctx: Ctx, rows: PlanRow[]) {
    return rows.map((r, n) => ({
        "#": n + 1, "الفرع": ctx.branchName(r.item.branch), "ت": codeOf(r.item), "إسم المادة": r.item.name, "القسم": ctx.catName(r.item.cat), "الرصيد": stockText(r.item),
        ...(ctx.ins.money ? { "القيمة (د.ع)": Math.round(valueOf(r.item).iqd) || "", "القيمة ($)": Math.round(valueOf(r.item).usd * 100) / 100 || "" } : {}),
        "آخر بيع": r.item.last ?? "ما انباعت", "واكفة من (يوم)": stillDays(r.item) ?? "", "الإجراء": ACTIONS[r.action].label, "التفصيل": r.why,
        ...(ctx.ins.sell ? { "سعر البيع الحالي": r.item.sell ?? "", "سعر مقترح": r.price ?? "" } : {}),
    }));
}
export function StagnantTab({ ctx, q, root }: { ctx: Ctx; q: URLSearchParams; root: Crumb[] }) {
    const money = ctx.ins.money;
    const plan = useMemo(() => ctx.items.filter(i => i.stagnant).map(i => planOf(i, ctx.sameName.get(normName(i.name)) ?? [], ctx.catName(i.cat), ctx.branchName, money)), [ctx, money]);
    const actQ = q.get("act");
    const act = (ACTION_ORDER as string[]).includes(actQ ?? "") ? (actQ as Action) : null;
    const group = q.get("group");
    const withStock = ctx.items.filter(i => i.qty > 0).length;
    const vIqd = sumOf(plan, r => valueOf(r.item).iqd), vUsd = sumOf(plan, r => valueOf(r.item).usd);
    const sIqd = sumOf(ctx.items, i => valueOf(i).iqd), sUsd = sumOf(ctx.items, i => valueOf(i).usd);

    const bars = (key: (r: PlanRow) => string, label: (k: string) => string, order?: string[]) => {
        const m = new Map<string, { k: string; label: string; n: number; v: number }>();
        for (const r of plan) { const k = key(r); const c = m.get(k) ?? { k, label: label(k), n: 0, v: 0 }; c.n++; c.v += valueOf(r.item).iqd; m.set(k, c); }
        const list = [...m.values()];
        return order ? order.map(k => m.get(k)).filter((x): x is NonNullable<typeof x> => !!x) : list.sort((a, b) => (money ? b.v - a.v : 0) || b.n - a.n);
    };
    const groupOf = (r: PlanRow, g: string) => {
        const [kind, val] = [g.slice(0, g.indexOf(":")), g.slice(g.indexOf(":") + 1)];
        return kind === "cat" ? (r.item.cat ?? "-") === val : kind === "br" ? r.item.branch === val : kind === "age" ? ageOf(r.item) === val : false;
    };
    const groupLabel = (g: string) => {
        const val = g.slice(g.indexOf(":") + 1);
        return g.startsWith("cat:") ? ctx.catName(val === "-" ? null : val) : g.startsWith("br:") ? ctx.branchName(val) : AGES[val as keyof typeof AGES] ?? val;
    };
    const filtered = (rows: PlanRow[]) => (act ? rows.filter(r => r.action === act) : rows);
    const actPills = (rows: PlanRow[]) => <Pills size="sm" label="الإجراء" value={act ?? "all"} onChange={x => setUrlQuery({ act: x === "all" ? null : x }, { replace: true })}
        options={[{ v: "all", label: "الكل", count: rows.length }, ...ACTION_ORDER.map(a => ({ v: a, label: ACTIONS[a].label, count: rows.filter(r => r.action === a).length }))]} />;

    if (group) {
        const rows = plan.filter(r => groupOf(r, group));
        const shown = filtered(rows);
        return <section className="space-y-3">
            <ScreenHead crumbs={[...root, { label: groupLabel(group) }]} onBack={() => setUrlQuery({ group: null })}
                end={<ExportButton onClick={() => exportXlsx([{ name: "خطة التصريف", rows: planSheet(ctx, shown) }], `تصريف_${groupLabel(group)}`)} />} />
            {actPills(rows)}
            <GridTable rows={shown} cols={planCols(ctx)} rowKey={r => r.item.id} search={r => searchOf(ctx)(r.item)} onOpen={r => openItem(r.item.id)}
                defaultSort={money ? { key: "viqd", dir: -1 } : { key: "still", dir: -1 }} />
        </section>;
    }
    const shown = filtered(plan);
    return <div className="space-y-4">
        <TabIntro line="المواد الواكفة وشلون نصرّفها." title="الراكد والتصريف">
            <p><b>الراكد:</b> بيها رصيد، وما انباعت بآخر {ctx.days} يوم، وانضافت قبل أكثر من {ctx.days} يوم. نفس التعريف بكل التبويبات، ويتغير ويه زر الفترة (الافتراضي 30 يوم).</p>
            <p>خطة التصريف لكل مادة، بهذا الترتيب:</p>
            <ul>
                <li><b>{ACTIONS.transfer.label}:</b> {ACTIONS.transfer.hint}.</li>
                <li><b>{ACTIONS.offer.label}:</b> {ACTIONS.offer.hint}.</li>
                <li><b>{ACTIONS.discount.label}:</b> {ACTIONS.discount.hint}.</li>
                <li><b>{ACTIONS.watch.label}:</b> {ACTIONS.watch.hint}.</li>
            </ul>
            <p><b>السعر المقترح:</b> أقل بـ15% من سعر البيع، بس مو أقل من سعر الشراء + 5%، ويتقرّب لأقرب 250 دينار.</p>
            <p>«واكفة من»: من آخر بيع، أو من تاريخ إضافتها إذا ما انباعت أبداً.</p>
        </TabIntro>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile icon={<Snowflake size={16} />} title="عدد الراكد" tone="text-amber-500 bg-amber-500/10" value={enNum(plan.length)} sub={`ما انباعت ${ctx.days} يوم`} />
            <Tile icon={<PackageX size={16} />} title="نسبة الراكد" tone="text-amber-500 bg-amber-500/10" value={withStock ? `${Math.round((1000 * plan.length) / withStock) / 10}%` : "—"} sub={`من ${enNum(withStock)} مادة بيها رصيد`} />
            {money && <Tile icon={<BadgeDollarSign size={16} />} title="قيمة الراكد" tone="text-amber-500 bg-amber-500/10" value={<span dir="ltr">{iqdNum(Math.round(vIqd))} <span className="text-xs text-muted-foreground">د.ع</span></span>}
                sub={<span dir="ltr" className="text-sky-500 font-bold">{usd(vUsd)}</span>} />}
            {money && <Tile icon={<BadgeDollarSign size={16} />} title="نسبتها من القيمة" tone="text-amber-500 bg-amber-500/10" value={sIqd ? `${Math.round((1000 * vIqd) / sIqd) / 10}%` : "—"}
                sub={`بالدينار · بالدولار ${sUsd ? `${Math.round((1000 * vUsd) / sUsd) / 10}%` : "—"}`} />}
        </div>
        <div className={`grid grid-cols-1 ${ctx.branch ? "md:grid-cols-2" : "md:grid-cols-3"} gap-3`}>
            <Bars title="حسب القسم" money={money} rows={bars(r => r.item.cat ?? "-", k => ctx.catName(k === "-" ? null : k)).slice(0, 8)} onOpen={k => setUrlQuery({ group: `cat:${k}` })} />
            {!ctx.branch && <Bars title="حسب الفرع" money={money} rows={bars(r => r.item.branch, ctx.branchName)} onOpen={k => setUrlQuery({ group: `br:${k}` })} />}
            <Bars title="حسب العمر (من آخر بيع)" money={money} rows={bars(r => ageOf(r.item), k => AGES[k as keyof typeof AGES], AGE_ORDER)} onOpen={k => setUrlQuery({ group: `age:${k}` })} />
        </div>
        <section className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-sm flex-1">خطة التصريف</h3>
                <ExportButton onClick={() => exportXlsx([{ name: "خطة التصريف", rows: planSheet(ctx, shown) }], "خطة_تصريف_الراكد")} label="تصدير لقسم المبيعات" />
            </div>
            {actPills(plan)}
            <GridTable rows={shown} cols={planCols(ctx)} rowKey={r => r.item.id} search={r => searchOf(ctx)(r.item)} onOpen={r => openItem(r.item.id)}
                defaultSort={money ? { key: "viqd", dir: -1 } : { key: "still", dir: -1 }} empty="ماكو راكد بهاي الفترة." />
        </section>
    </div>;
}

// ── «الجرد» ─────────────────────────────────────────────────────────────────────────────────────────
type CountView = "week" | "A" | "B" | "C" | "all";
const CLS_TONE = { A: "text-rose-500 bg-rose-500/10", B: "text-amber-500 bg-amber-500/10", C: "text-sky-500 bg-sky-500/10" };
export function CountTab({ ctx, q, branches }: { ctx: Ctx; q: URLSearchParams; branches: { id: string; name: string }[] }) {
    const rows = useMemo(() => (ctx.branch ? countPlan(ctx.items) : []), [ctx.branch, ctx.items]);
    const vq = q.get("view");
    const v: CountView = vq === "A" || vq === "B" || vq === "C" || vq === "all" ? vq : "week";
    const intro = <TabIntro line="شنو نجرد وإيمتى حسب أهمية المادة." title="الجرد">
        <p>الجرد يكون لفرع واحد. المواد تترتب حسب مبيعاتها بآخر 365 يوم (ABC):</p>
        <ul>
            <li><b>A:</b> المواد اللي تجيب أول 80% من المبيعات: تنجرد كل {CYCLE.A} أسابيع.</li>
            <li><b>B:</b> الـ15% اللي بعدها: كل {CYCLE.B} أسبوع.</li>
            <li><b>C:</b> الباقي، واللي ما انباعت وبيها رصيد: كل {CYCLE.C} أسبوع.</li>
            <li><b>الرصيد السالب:</b> مستعجل، ينجرد هسه.</li>
        </ul>
        <p>«آخر جرد» هو آخر «استيراد رصيد» للمادة. اللي ما انجردت أبداً تتوزع على أسابيع دورتها، حتى كل أسبوع ينجرد شوية.</p>
        <p><b>ورقة الجرد:</b> ورقة عمياء (عمود «العدد» فارغ) بنفس شكل «استيراد وتحديث ← تحديث الكميات». العدد بوحدة المادة المكتوبة بعمود «الوحدة». السطر اللي يبقى «العدد» فارغ ينرفض بالاستيراد، وما يصير صفر.</p>
    </TabIntro>;
    if (!ctx.branch) return <div className="space-y-4">{intro}
        <div className="glass-card rounded-2xl p-6 space-y-3 text-center">
            <p className="text-sm text-muted-foreground">اختار الفرع اللي تريد تجرده:</p>
            <div className="flex justify-center"><Pills value="" onChange={id => setUrlQuery({ sbranch: id }, { replace: true })} options={branches.map(b => ({ v: b.id, label: b.name }))} /></div>
        </div></div>;
    const week = rows.filter(r => r.due || r.urgent);
    const list = v === "week" ? week : v === "all" ? rows : rows.filter(r => r.cls === v);
    const sorted = [...list].sort((a, b) => (a.urgent ? 0 : 1) - (b.urgent ? 0 : 1) || (a.item.store ?? "").localeCompare(b.item.store ?? "", "ar")
        || (a.item.location ?? "").localeCompare(b.item.location ?? "", "ar") || a.item.name.localeCompare(b.item.name, "ar"));
    const branchName = ctx.branchName(ctx.branch);
    const cols: Col<CountRow>[] = [
        nameCol<CountRow>(ctx, r => r.item),
        { key: "cls", label: "الصنف", get: r => r.cls, show: r => <span className={`px-2 py-0.5 rounded-md text-xs font-bold ${CLS_TONE[r.cls]}`}>{r.cls}</span> },
        stockCol<CountRow>(r => r.item),
        { key: "place", label: "المخزن / الموقع", get: r => `${r.item.store ?? ""} ${r.item.location ?? ""}`, show: r => [r.item.store, r.item.location].filter(Boolean).join(" · ") || dash },
        { key: "counted", label: "آخر جرد", get: r => r.item.counted, show: r => r.item.counted ? <span dir="ltr">{r.item.counted}</span> : <span className="text-muted-foreground text-xs">ما انجردت</span> },
        { key: "state", label: "الحالة", get: r => (r.urgent ? 0 : r.due ? 1 : 2), show: r => r.urgent ? <span className="text-red-500 text-xs font-bold">مستعجل: رصيد سالب</span>
            : r.due ? <span className="text-amber-600 dark:text-amber-400 text-xs font-bold">موعده هذا الأسبوع</span> : <span className="text-muted-foreground text-xs">مو موعده</span> },
    ];
    const sheet = () => exportXlsx([
        { name: "تحديث الكميات", rows: sorted.map(r => ({
            "الفرع": branchName, "ت": codeOf(r.item), "إسم المادة": r.item.name, "العدد": "", "الوحدة": unitOf(r.item),
            "المخزن": r.item.store ?? "", "الموقع": r.item.location ?? "", "الصنف": r.cls,
            "ملاحظة": [r.urgent && "رصيد سالب: مستعجل", !codeOf(r.item) && "ما إلها رقم (ت): تنعد بس ما تنستورد"].filter(Boolean).join(" · "),
        })) },
        { name: "تعليمات", rows: [
            "اكتب بعمود «العدد» اللي تشوفه بعينك، بالوحدة المكتوبة بعمود «الوحدة» (كسر الكارتون يكتب 2.5).",
            "واحد يعد وواحد يكتب. مواد الصنف A يعيد عدها شخص ثاني.",
            "امشِ بالترتيب: الورقة مرتبة حسب المخزن والموقع.",
            "كل سطر لازم ينكتب عدده. السطر اللي يبقى «العدد» فارغ ينرفض بالاستيراد وما يصير صفر.",
            "ارفع الورقة من «استيراد وتحديث» ← «تحديث الكميات»، وراجع الفروقات الكبيرة قبل الاعتماد.",
        ].map((t, n) => ({ "#": n + 1, "طريقة الجرد": t })) },
    ], `جرد_${branchName}`);

    return <div className="space-y-4">{intro}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Tile icon={<CalendarClock size={16} />} title="جرد هذا الأسبوع" tone="text-rose-500 bg-rose-500/10" value={enNum(week.length)} sub={branchName} active={v === "week"} onOpen={() => setUrlQuery({ view: null }, { replace: true })} />
            {(["A", "B", "C"] as const).map(c => <Tile key={c} icon={<ClipboardCheck size={16} />} title={`صنف ${c}`} tone={CLS_TONE[c]} value={enNum(rows.filter(r => r.cls === c).length)}
                sub={`كل ${CYCLE[c]} أسبوع · ${enNum(rows.filter(r => r.cls === c && r.due).length)} موعدها`} active={v === c} onOpen={() => setUrlQuery({ view: c }, { replace: true })} />)}
            <Tile icon={<AlertTriangle size={16} />} title="مستعجل" tone="text-red-500 bg-red-500/10" value={enNum(rows.filter(r => r.urgent).length)} sub="رصيد سالب" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
            <Pills size="sm" label="عرض" value={v} onChange={x => setUrlQuery({ view: x === "week" ? null : x }, { replace: true })}
                options={[{ v: "week", label: "هذا الأسبوع", count: week.length }, { v: "A", label: "A" }, { v: "B", label: "B" }, { v: "C", label: "C" }, { v: "all", label: "الكل", count: rows.length }]} />
            <span className="ms-auto" />
            {sorted.length > 0 && <ExportButton onClick={sheet} label="ورقة جرد عمياء" />}
        </div>
        <GridTable rows={sorted} cols={cols} rowKey={r => r.item.id} search={r => searchOf(ctx)(r.item)} onOpen={r => openItem(r.item.id)} empty="ماكو شي ينجرد هنا." />
    </div>;
}

// ── «تنبيهات المواد» ────────────────────────────────────────────────────────────────────────────────
export function AlertsTab({ ctx, q }: { ctx: Ctx; q: URLSearchParams }) {
    const rows = useMemo(() => {
        const opts = { sell: ctx.ins.sell, money: ctx.ins.money, otherCat: ctx.otherCat, dup: ctx.dup };
        return ctx.items.map(i => ({ i, a: alertsOf(i, opts) })).filter(r => r.a.length);
    }, [ctx]);
    const kq = q.get("kind");
    const kind = (ALERT_ORDER as string[]).includes(kq ?? "") ? (kq as AlertKind) : null;
    const list = kind ? rows.filter(r => r.a.includes(kind)) : rows;
    type R = (typeof rows)[number];
    const cols: Col<R>[] = [
        nameCol<R>(ctx, r => r.i),
        { key: "alerts", label: "التنبيهات", get: r => ALERT_ORDER.indexOf(r.a[0]), show: r => <span className="flex flex-wrap gap-1 justify-end xl:justify-start">
            {r.a.map(k => <span key={k} title={ALERTS[k].hint} className={`px-1.5 py-0.5 rounded-md border text-[11px] font-bold whitespace-nowrap ${ALERTS[k].tone}`}>{ALERTS[k].label}</span>)}</span> },
        { key: "cat", label: "القسم", get: r => ctx.catName(r.i.cat), show: r => ctx.catName(r.i.cat) },
        { key: "sup", label: "المورد", get: r => r.i.supplier, show: r => r.i.supplier ?? dash },
        ...(ctx.ins.sell ? [{ key: "sell", label: "سعر البيع", num: true, get: (r: R) => r.i.sell, show: (r: R) => r.i.sell ? iqdNum(r.i.sell) : dash }] : []),
        ...(ctx.ins.money ? [
            { key: "cost", label: "سعر الشراء", num: true, get: (r: R) => r.i.cost, show: (r: R) => r.i.cost ? (r.i.currency === "USD" ? <span className="text-sky-500">{usd(r.i.cost)}</span> : iqdNum(r.i.cost)) : dash },
            ...(ctx.ins.sell ? [{ key: "margin", label: "الهامش", num: true, get: (r: R) => marginText(r.i) ? Number(marginText(r.i)!.replace("%", "")) : null, show: (r: R) => marginText(r.i) ? <span dir="ltr">{marginText(r.i)}</span> : dash }] : []),
        ] : []),
        stockCol<R>(r => r.i),
    ];
    const exportIt = () => exportXlsx([{ name: "تنبيهات المواد", rows: list.map((r, n) => ({
        "#": n + 1, "الفرع": ctx.branchName(r.i.branch), "ت": codeOf(r.i), "إسم المادة": r.i.name, "التنبيهات": r.a.map(k => ALERTS[k].label).join(" • "),
        "القسم": ctx.catName(r.i.cat), "المورد": r.i.supplier ?? "", ...(ctx.ins.sell ? { "سعر البيع": r.i.sell ?? "" } : {}),
        ...(ctx.ins.money ? { "سعر الشراء": r.i.cost ?? "", "عملة الشراء": r.i.currency } : {}), "الرصيد": stockText(r.i),
    })) }], "تنبيهات_المواد");
    return <div className="space-y-4">
        <TabIntro line="بيانات ناقصة لازم تنصلح." title="تنبيهات المواد">
            <ul>{ALERT_ORDER.map(k => <li key={k}><b>{ALERTS[k].label}:</b> {ALERTS[k].hint}.</li>)}</ul>
            <p>الهامش = (سعر البيع − سعر الشراء) ÷ سعر البيع، بس للمواد المشتراة بالدينار (الدولار ما يتحول دينار). تنبيهات الأسعار تطلع بس للي عنده صلاحية الأسعار.</p>
            <p>الضغط على أي مادة يفتح صفحتها. التصليح يكون من تبويب «المواد».</p>
        </TabIntro>
        <div className="flex flex-wrap items-center gap-2">
            <Pills size="sm" value={kind ?? "all"} onChange={x => setUrlQuery({ kind: x === "all" ? null : x }, { replace: true })}
                options={[{ v: "all", label: "الكل", count: rows.length }, ...ALERT_ORDER.map(k => ({ v: k, label: ALERTS[k].label, count: rows.filter(r => r.a.includes(k)).length })).filter(o => o.count)]} />
            <span className="ms-auto" />
            {list.length > 0 && <ExportButton onClick={exportIt} />}
        </div>
        <GridTable rows={list} cols={cols} rowKey={r => r.i.id} search={r => searchOf(ctx)(r.i)} onOpen={r => openItem(r.i.id)}
            defaultSort={{ key: "alerts", dir: 1 }} empty="ماكو تنبيهات: سجلات المواد كاملة." />
    </div>;
}

export { Money as MoneyCell };
