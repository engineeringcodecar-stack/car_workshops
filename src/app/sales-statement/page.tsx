"use client";

// «كشف مبيعات» (Owner and Admin; inventory summary, phase 3). Every sold line of the period from
// sales_statement() (migration 20261248): the Murabba history before the cutover, the system after it.
// Look (owner, 2026-12-19): the filter bar of «الأكثر مبيعاً», kept in the address; cards in one row; a
// table whose header and total stay in view; «حسب الفاتورة» folds the lines of an invoice into one row.
// Pages: 100 lines from the server. Sorting by a column and «حسب الفاتورة» need every line of the filters:
// up to FULL_MAX they are all fetched and sorted here; past it, the sort is within the page, and it says so.
// Money: a cost in dollars stays in dollars, next to the dinar cost, never added to it. A line with a
// dollar or unknown cost has no profit («غير محسوب»); profit % is over the lines that have one.
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import {
    ArrowDown, ArrowUp, BadgePercent, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CircleHelp,
    FileSpreadsheet, List, Loader2, ReceiptText, RefreshCw, TrendingUp, Wallet, Wrench,
} from "lucide-react";
import * as XLSX from "xlsx";
import { useAuth } from "@/lib/AuthProvider";
import { showError } from "@/lib/alerts";
import { dbMessage, enNum, fmtBaghdad, rpc } from "@/lib/attendance";
import {
    DayRange, dec, EmptyState, filterArgs, Hint, iqdNum, ManagersOnly, NUM, Profit, SalesFilterBar, SkeletonCards, SkeletonRows,
    StatCard, STICKY_HEAD, unpricedWhy, usd, useLookups, useRpcCall, useSalesFilters,
} from "@/lib/salesLedger";
import { setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";

type Line = {
    branch_id: string; sold_at: string; source: "murabba" | "system" | "service"; invoice_no: string; customer: string | null;
    inventory_id: string | null; item_name: string; main_category_id: string | null; brand_id: string | null;
    qty: number; unit: string | null; total: number; cost_iqd: number | null; cost_usd: number | null; profit_iqd: number | null;
    is_service: boolean; is_inter_branch: boolean; cost_currency: "IQD" | "USD" | null;
    /** As sold (20261249): the invoice's quantity and unit («2 لتر»). qty / unit are the item's base unit. */
    sale_qty?: number | null; sale_unit?: string | null;
};
type Totals = {
    lines: number; sales: number; cost_iqd: number; cost_usd: number; profit_iqd: number; profit_pct: number | null;
    unpriced_profit_lines: number; usd_cost_lines: number; invoices: number; discount: number;
    // 20261249: materials with a dinar cost, and labour (sales = profit), apart.
    goods_sales?: number; goods_profit?: number; goods_profit_pct?: number | null; goods_lines?: number;
    labour_sales?: number; labour_profit?: number; labour_lines?: number; unpriced_sales?: number;
};
type Result = { lines: Line[]; totals: Totals; cutover: string };

const PAGE = 100, ALL_PAGE = 2500, FULL_MAX = 5000, EXPORT_PAGE = 2000;

/** Where a line comes from, as a small coloured tag. */
const sourceTag = (l: Pick<Line, "source" | "is_service">) => l.source === "murabba" ? { t: "المربع", c: "bg-sky-500/10 text-sky-500 border-sky-500/30" }
    : l.source === "system" ? { t: "مخزن", c: "bg-emerald-500/10 text-emerald-500 border-emerald-500/30" }
        : l.is_service ? { t: "خدمة", c: "bg-violet-500/10 text-violet-500 border-violet-500/30" }
            : { t: "غير مربوطة", c: "bg-amber-500/10 text-amber-500 border-amber-500/30" };
function Tag({ l }: { l: Pick<Line, "source" | "is_service"> }) {
    const t = sourceTag(l);
    return <span className={`px-1.5 py-px rounded-full text-[10px] font-bold border whitespace-nowrap ${t.c}`}>{t.t}</span>;
}
/** The quantity and unit as sold (the base unit before migration 20261249). */
const soldQty = (l: Line) => Number(l.sale_qty ?? l.qty);
const soldUnit = (l: Line) => (l.sale_qty != null ? l.sale_unit : l.unit) || null;
const unitPrice = (l: Line) => (soldQty(l) ? Number(l.total) / soldQty(l) : null);
const costIqd = (l: Line) => (l.cost_currency === "USD" || l.cost_iqd == null ? null : Number(l.cost_iqd));
const costUsd = (l: Line) => (l.cost_currency === "USD" && l.cost_usd != null ? Number(l.cost_usd) : null);
/** «2026-12-19» over «14:05». */
function When({ at }: { at: string }) {
    const [d, t] = fmtBaghdad(at).split(" ");
    return <span className="inline-flex flex-col leading-tight tabular-nums" dir="ltr"><span className="text-xs">{d}</span><span className="text-[11px] text-muted-foreground">{t}</span></span>;
}

// ── Invoices: the lines of one invoice together ──────────────────────────────────────────────────────
type Invoice = {
    key: string; invoice_no: string; source: Line["source"]; is_service: boolean; branch_id: string; sold_at: string; customer: string | null;
    is_inter_branch: boolean; lines: Line[]; total: number; cost_iqd: number; cost_usd: number; profit: number | null; unpriced: number;
};
const invoiceKey = (l: Line) => `${l.source === "murabba" ? "m" : "s"}|${l.branch_id}|${l.invoice_no}`;
function groupInvoices(lines: Line[]): Invoice[] {
    const m = new Map<string, Invoice>();
    for (const l of lines) {
        const k = invoiceKey(l);
        let g = m.get(k);
        if (!g) {
            g = { key: k, invoice_no: l.invoice_no, source: l.source, is_service: l.is_service, branch_id: l.branch_id, sold_at: l.sold_at, customer: l.customer,
                is_inter_branch: l.is_inter_branch, lines: [], total: 0, cost_iqd: 0, cost_usd: 0, profit: null, unpriced: 0 };
            m.set(k, g);
        }
        g.lines.push(l);
        g.total += Number(l.total || 0);
        g.cost_iqd += costIqd(l) ?? 0;
        g.cost_usd += costUsd(l) ?? 0;
        if (l.profit_iqd == null) g.unpriced++; else g.profit = (g.profit ?? 0) + Number(l.profit_iqd);
        if (l.sold_at > g.sold_at) g.sold_at = l.sold_at;
        if (!g.customer && l.customer) g.customer = l.customer;
        if (l.source !== "murabba" && g.lines.length > 1 && g.source !== l.source) g.source = "system";
    }
    return [...m.values()];
}

// ── Sorting ──────────────────────────────────────────────────────────────────────────────────────────
type SortKey = "date" | "invoice" | "customer" | "item" | "qty" | "price" | "total" | "cost_iqd" | "cost_usd" | "profit" | "lines";
type Dir = "asc" | "desc";
const TEXT_KEYS: SortKey[] = ["invoice", "customer", "item"];
const lineValue: Record<Exclude<SortKey, "lines">, (l: Line) => string | number | null> = {
    date: l => l.sold_at, invoice: l => l.invoice_no, customer: l => l.customer, item: l => l.item_name,
    qty: soldQty, price: unitPrice, total: l => Number(l.total), cost_iqd: costIqd, cost_usd: costUsd,
    profit: l => (l.profit_iqd == null ? null : Number(l.profit_iqd)),
};
const invoiceValue: Partial<Record<SortKey, (g: Invoice) => string | number | null>> = {
    date: g => g.sold_at, invoice: g => g.invoice_no, customer: g => g.customer, lines: g => g.lines.length,
    total: g => g.total, cost_iqd: g => g.cost_iqd, cost_usd: g => g.cost_usd, profit: g => g.profit,
};
/** Empty values last, whichever way. */
function sortBy<T>(rows: T[], get: (r: T) => string | number | null, dir: Dir) {
    const s = dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
        const va = get(a), vb = get(b);
        if (va == null || va === "") return vb == null || vb === "" ? 0 : 1;
        if (vb == null || vb === "") return -1;
        return s * (typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "ar", { numeric: true }));
    });
}

// ── Loading every line of the filters (for a sort or «حسب الفاتورة») ─────────────────────────────────
function useAllLines(args: Record<string, unknown> | null, total: number, tick: number) {
    const key = args ? `${tick}|${JSON.stringify(args)}` : "";
    const [res, setRes] = useState<{ key: string; lines: Line[] | null } | null>(null);
    const [done, setDone] = useState({ key: "", n: 0 });
    useEffect(() => {
        if (!key || !args) return;
        let live = true;
        (async () => {
            const all: Line[] = [];
            for (let off = 0; off < total; off += ALL_PAGE) {
                const { data, error } = await rpc("sales_statement", { ...args, p_limit: ALL_PAGE, p_offset: off });
                if (!live) return;
                if (error) { showError("تعذّر التحميل", dbMessage(error)); setRes({ key, lines: null }); return; }
                const lines = (data as Result).lines;
                all.push(...lines);
                setDone({ key, n: all.length });
                if (lines.length < ALL_PAGE) break;
            }
            if (live) setRes({ key, lines: all });
        })();
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    const fresh = res?.key === key;
    return { lines: fresh ? res!.lines : null, loading: !!key && !fresh, got: done.key === key ? done.n : 0 };
}

export default function SalesStatementPage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const lookups = useLookups(isManager);
    const { filters, clear, active } = useSalesFilters();
    const q = useUrlQuery();
    const grouped = q.get("by") === "invoice";
    const pg = Math.max(1, Number(q.get("pg")) || 1);
    const sortQ = q.get("sort") as SortKey | null;
    const validSort = (k: SortKey | null): k is SortKey => !!k && (grouped ? k in invoiceValue : k in lineValue);
    const sort: SortKey = validSort(sortQ) ? sortQ : "date";
    const dir: Dir = q.get("dir") === "asc" ? "asc" : q.get("dir") === "desc" ? "desc" : TEXT_KEYS.includes(sort) ? "asc" : "desc";
    const sorted = !(sort === "date" && dir === "desc");
    const wantsAll = sorted || grouped;
    const [tick, setTick] = useState(0);
    const [exporting, setExporting] = useState(false);
    const [openInv, setOpenInv] = useState<Set<string>>(new Set());

    const base = useMemo(() => ({ ...filterArgs(filters), p_search: filters.search.trim() || null }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [JSON.stringify(filters)]);
    // The totals, and (when the server's order is enough) the page itself.
    const head = useRpcCall<Result>("sales_statement", isManager
        ? { ...base, p_limit: wantsAll ? 0 : PAGE, p_offset: wantsAll ? 0 : (pg - 1) * PAGE } : null, tick);
    const t = head.shown?.totals ?? null;
    const totalsFresh = !!head.data;
    const tooMany = wantsAll && !!t && Number(t.lines) > FULL_MAX;
    // Past FULL_MAX: the server's page, sorted or grouped within itself.
    const pageCall = useRpcCall<Result>("sales_statement", isManager && tooMany && totalsFresh ? { ...base, p_limit: PAGE, p_offset: (pg - 1) * PAGE } : null, tick);
    const all = useAllLines(isManager && wantsAll && !tooMany && totalsFresh && t && Number(t.lines) > 0 ? base : null, Number(t?.lines || 0), tick);

    const view = useMemo(() => {
        // Lines this view is made of, and whether they are the whole result or one server page.
        const lines: Line[] | null = !wantsAll ? head.shown?.lines ?? null : tooMany ? pageCall.shown?.lines ?? null : all.lines;
        if (!lines) return null;
        const whole = wantsAll && !tooMany;
        if (grouped) {
            const inv = sortBy(groupInvoices(lines), invoiceValue[sort] ?? invoiceValue.date!, dir);
            const count = whole ? inv.length : Number(t?.invoices || inv.length);
            return { kind: "inv" as const, rows: whole ? inv.slice((pg - 1) * PAGE, pg * PAGE) : inv, count };
        }
        const rows = sorted ? sortBy(lines, lineValue[sort as Exclude<SortKey, "lines">] ?? lineValue.date, dir) : lines;
        return { kind: "line" as const, rows: whole ? rows.slice((pg - 1) * PAGE, pg * PAGE) : rows, count: Number(t?.lines || 0) };
    }, [wantsAll, tooMany, head.shown, pageCall.shown, all.lines, grouped, sort, dir, sorted, pg, t]);

    const busy = head.loading || pageCall.loading || all.loading;
    const setSort = (k: SortKey) => {
        const nd: Dir = k === sort ? (dir === "asc" ? "desc" : "asc") : TEXT_KEYS.includes(k) ? "asc" : "desc";
        setUrlQuery({ sort: k === "date" && nd === "desc" ? null : k, dir: k === "date" && nd === "desc" ? null : nd }, { replace: true, drop: ["pg"] });
    };
    const setPage = (p: number) => { setUrlQuery({ pg: p > 1 ? p : null }); window.scrollTo({ top: 0, behavior: "smooth" }); };
    const setGrouped = (g: boolean) => { setOpenInv(new Set()); setUrlQuery({ by: g ? "invoice" : null }, { replace: true, drop: ["pg", "sort", "dir"] }); };
    const toggleInv = (k: string) => setOpenInv(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

    const exportExcel = async () => {
        if (!t) return;
        setExporting(true);
        const lines: Line[] = [];
        for (let off = 0; off < Number(t.lines); off += EXPORT_PAGE) {
            const { data: d, error } = await rpc("sales_statement", { ...base, p_limit: EXPORT_PAGE, p_offset: off });
            if (error) { setExporting(false); showError("ما تصدّر", dbMessage(error)); return; }
            const got = (d as Result).lines;
            lines.push(...got);
            if (got.length < EXPORT_PAGE) break;
        }
        const n = lookups.names;
        const rows = lines.map(l => ({
            "التاريخ": fmtBaghdad(l.sold_at),
            "الفرع": n.branch.get(l.branch_id) || "",
            "الفاتورة": l.invoice_no,
            "المصدر": sourceTag(l).t,
            "الزبون": l.customer || "",
            "المادة": l.item_name,
            "القسم": l.main_category_id ? n.category.get(l.main_category_id) || "" : "",
            "البراند": l.brand_id ? n.brand.get(l.brand_id) || "" : "",
            "الكمية": soldQty(l),
            "الوحدة": soldUnit(l) || "",
            "السعر": unitPrice(l),
            "المجموع": Number(l.total),
            "الكلفة (دينار)": costIqd(l),
            "الكلفة (دولار)": costUsd(l),
            "الربح (دينار)": l.profit_iqd == null ? null : Number(l.profit_iqd),
            "بين الفروع": l.is_inter_branch ? "نعم" : "",
        }));
        const ws = XLSX.utils.json_to_sheet(rows);
        XLSX.utils.sheet_add_json(ws, [
            {}, { "التاريخ": "المجموع", "المجموع": Number(t.sales), "الكلفة (دينار)": Number(t.cost_iqd), "الكلفة (دولار)": Number(t.cost_usd), "الربح (دينار)": Number(t.profit_iqd) },
            { "التاريخ": "الخصم", "المجموع": Number(t.discount) },
            { "التاريخ": "نسبة الربح", "المجموع": t.profit_pct == null ? "" : `${t.profit_pct}%` },
            { "التاريخ": "ربح غير محسوب (أسطر)", "المجموع": t.unpriced_profit_lines },
        ], { origin: -1, skipHeader: true });
        ws["!views"] = [{ RTL: true }] as never;
        const wb = XLSX.utils.book_new();
        wb.Workbook = { Views: [{ RTL: true }] };
        XLSX.utils.book_append_sheet(wb, ws, "كشف مبيعات");
        XLSX.writeFile(wb, `كشف_مبيعات_${filters.from}_${filters.to}.xlsx`);
        setExporting(false);
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <ManagersOnly />;
    const missing = head.missing;
    const names = lookups.names;
    const unit = view?.kind === "inv" ? "فاتورة" : "سطر";
    const count = view?.count ?? 0;
    const pages = Math.max(1, Math.ceil(count / PAGE));

    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-7xl mx-auto space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-500 grid place-items-center"><ReceiptText size={24} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">كشف مبيعات</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "كشف المبيعات مو مفعّل على القاعدة بعد (migration 20261248)."
                        : head.shown ? `قبل ${head.shown.cutover} من المربع، ومن ${head.shown.cutover} من النظام` : "…"}</p></div>
            </div>
            {!missing && <button type="button" onClick={() => setTick(x => x + 1)} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث" aria-label="تحديث">
                <RefreshCw size={16} className={busy ? "animate-spin" : ""} /></button>}
        </header>

        {!missing && <>
            <SalesFilterBar lookups={lookups} searchPlaceholder="بحث بالمادة أو الزبون أو رقم الفاتورة" />

            {/* The figures of the period, and Excel next to them. */}
            <section className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-bold text-sm">ملخص الفترة <span className="text-muted-foreground font-normal text-xs"><DayRange from={filters.from} to={filters.to} /></span></h2>
                    <button type="button" onClick={exportExcel} disabled={exporting || !t?.lines}
                        className="ms-auto h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center gap-2 shadow-sm disabled:opacity-50">
                        {exporting ? <Loader2 size={17} className="animate-spin" /> : <FileSpreadsheet size={17} />} تصدير Excel
                        {t && <span className="text-[11px] font-normal opacity-80 tabular-nums">({enNum(t.lines)} سطر)</span>}</button>
                </div>
                {!t ? <SkeletonCards n={6} className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" />
                    : <div className={`grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 transition-opacity ${head.loading ? "opacity-60" : ""}`}>
                        <StatCard icon={Wallet} tone="text-emerald-500 bg-emerald-500/10" title="المبيعات"
                            sub={<>الكلفة <span className="tabular-nums" dir="ltr">{iqdNum(t.cost_iqd)}</span> د.ع{Number(t.cost_usd) > 0 && <> · <span className="tabular-nums text-sky-500" dir="ltr">{usd(t.cost_usd)}</span></>}</>}>
                            <Big>{iqdNum(t.sales)}</Big></StatCard>
                        {t.goods_sales != null
                            ? <StatCard icon={TrendingUp} tone="text-emerald-500 bg-emerald-500/10" title="ربح المواد ونسبته"
                                sub={t.goods_profit_pct == null ? "ماكو مواد كلفتها بالدينار" : <>من <span className="tabular-nums" dir="ltr">{iqdNum(t.goods_sales)}</span> مبيعات مواد كلفتها معروفة</>}>
                                <div className="flex items-baseline gap-2 flex-wrap"><Big tone={Number(t.goods_profit) < 0 ? "text-red-500" : "text-emerald-500"}>{iqdNum(t.goods_profit)}</Big>
                                    {t.goods_profit_pct != null && <span className="px-1.5 rounded-md bg-emerald-500/10 text-emerald-500 text-xs font-bold tabular-nums" dir="ltr">{t.goods_profit_pct}%</span>}</div></StatCard>
                            : <StatCard icon={TrendingUp} tone="text-emerald-500 bg-emerald-500/10" title="الربح" sub={t.profit_pct == null ? undefined : `${t.profit_pct}% من مبيعاتها`}>
                                <Big tone="text-emerald-500">{iqdNum(t.profit_iqd)}</Big></StatCard>}
                        <StatCard icon={Wrench} tone="text-violet-500 bg-violet-500/10" title="ربح الأجور" sub={`المبيع = الربح · ${enNum(t.labour_lines || 0)} سطر`}>
                            <Big tone={Number(t.labour_profit || 0) > 0 ? "text-emerald-500" : undefined}>{iqdNum(t.labour_profit ?? 0)}</Big></StatCard>
                        <StatCard icon={CircleHelp} tone="text-muted-foreground bg-muted" title="غير المحسوب"
                            sub={<Hint text="أسطر ما ينحسب ربحها: كلفتها بالدولار (ما نحوّل عملة) أو ما إلها سعر شراء معروف. مبيعها داخل بالمبيعات، بس مو داخل بالربح.">
                                <span className="border-b border-dotted border-muted-foreground/60">{t.unpriced_sales != null ? <>بمبيع <span className="tabular-nums" dir="ltr">{iqdNum(t.unpriced_sales)}</span> د.ع</> : "ليش؟"}</span></Hint>}>
                            <Big tone="text-muted-foreground">{enNum(t.unpriced_profit_lines)} <span className="text-xs font-normal">سطر</span></Big></StatCard>
                        <StatCard icon={BadgePercent} tone="text-amber-500 bg-amber-500/10" title="الخصم" sub="على الفواتير، ما يتبع القسم والبحث">
                            <Big>{iqdNum(t.discount)}</Big></StatCard>
                        <StatCard icon={ReceiptText} tone="text-sky-500 bg-sky-500/10" title="عدد الفواتير" sub={`${enNum(t.lines)} سطر`}>
                            <Big>{enNum(t.invoices)}</Big></StatCard>
                    </div>}
            </section>

            {/* The lines. */}
            <section className="glass-card rounded-2xl">
                <div className="p-3 flex flex-wrap items-center gap-2 border-b border-border">
                    <div role="group" aria-label="العرض" className="flex items-center gap-0.5 p-0.5 rounded-xl bg-background border border-border">
                        <button type="button" aria-pressed={!grouped} onClick={() => setGrouped(false)} className={seg(!grouped)}><List size={14} /> كل الأسطر</button>
                        <button type="button" aria-pressed={grouped} onClick={() => setGrouped(true)} className={seg(grouped)}><ReceiptText size={14} /> حسب الفاتورة</button>
                    </div>
                    <MobileSort grouped={grouped} sort={sort} dir={dir} />
                    {tooMany && <span className="text-[11px] text-amber-500">الأسطر أكثر من {enNum(FULL_MAX)}: {grouped ? "التجميع" : "الترتيب"} داخل الصفحة بس</span>}
                    {all.loading && <span className="text-[11px] text-muted-foreground flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> جاري تحميل الأسطر {all.got ? `(${enNum(all.got)} من ${enNum(t?.lines || 0)})` : ""}</span>}
                    {view && count > 0 && <span className="ms-auto text-xs text-muted-foreground tabular-nums">{range(pg, count)} {unit}</span>}
                </div>

                {!t || !view ? <SkeletonRows rows={10} cols={8} />
                    : Number(t.lines) === 0 ? <EmptyState title="ماكو مبيعات بهالفلاتر" hint="جرّب فترة أطول، أو فرع ثاني، أو امسح البحث." onClear={active ? clear : undefined} />
                        : <div className={`transition-opacity ${busy ? "opacity-60" : ""}`}>
                            {view.kind === "line"
                                ? <LinesTable rows={view.rows} totals={t} names={names} sort={sort} dir={dir} onSort={setSort} allBranches={!filters.branch} />
                                : <InvoicesTable rows={view.rows} totals={t} names={names} sort={sort} dir={dir} onSort={setSort} open={openInv} onToggle={toggleInv} allBranches={!filters.branch} />}
                            <Pager pg={pg} pages={pages} count={count} unit={unit} onPage={setPage} disabled={busy} />
                        </div>}
            </section>
        </>}
    </div></main>;
}

const seg = (on: boolean) => `h-8 px-3 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${on ? "bg-rose-600 text-white shadow-sm" : "text-muted-foreground hover:text-foreground"}`;
const range = (pg: number, count: number) => `${enNum((pg - 1) * PAGE + 1)}–${enNum(Math.min(pg * PAGE, count))} من ${enNum(count)}`;
function Big({ children, tone = "" }: { children: ReactNode; tone?: string }) {
    return <div className={`text-xl font-bold tabular-nums truncate ${tone}`} dir="ltr">{children}</div>;
}

// ── Desktop tables ───────────────────────────────────────────────────────────────────────────────────
type Names = ReturnType<typeof useLookups>["names"];
function Th({ k, label, num, sort, dir, onSort, className = "" }: { k?: SortKey; label: string; num?: boolean; sort: SortKey; dir: Dir; onSort: (k: SortKey) => void; className?: string }) {
    const on = k === sort;
    return <th scope="col" aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : undefined}
        className={`px-2.5 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap ${num ? "text-end" : "text-start"} ${className}`}>
        {k ? <button type="button" onClick={() => onSort(k)} className={`inline-flex items-center gap-1 hover:text-foreground ${on ? "text-foreground" : ""}`}>
            {label}{on ? (dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : null}</button> : label}
    </th>;
}
const muted = <span className="text-muted-foreground">—</span>;
function ItemCell({ l, names }: { l: Line; names: Names }) {
    const cat = l.main_category_id ? names.category.get(l.main_category_id) : null, brand = l.brand_id ? names.brand.get(l.brand_id) : null;
    const meta = [cat, brand].filter(Boolean).join(" · ");
    return <><div className="font-bold truncate" title={l.item_name}>{l.item_name}</div>
        <div className="text-[11px] text-muted-foreground truncate" title={meta || undefined}>{meta || "—"}</div></>;
}
function TotalsRow({ t, span, label }: { t: Totals; span: number; label: string }) {
    return <tfoot className="sticky bottom-0 z-10 bg-card shadow-[0_-1px_0_var(--color-border)]"><tr className="font-bold">
        <td className="px-2.5 py-3" colSpan={span}>{label}</td>
        <td className={`px-2.5 py-3 ${NUM}`} dir="ltr">{iqdNum(t.sales)}</td>
        <td className={`px-2.5 py-3 ${NUM}`} dir="ltr">{iqdNum(t.cost_iqd)}</td>
        <td className={`px-2.5 py-3 ${NUM} text-sky-500`} dir="ltr">{Number(t.cost_usd) ? usd(t.cost_usd) : muted}</td>
        <td className={`px-2.5 py-3 ${NUM}`}><Profit v={t.profit_iqd} extra={t.unpriced_profit_lines} /></td>
    </tr></tfoot>;
}

function LinesTable({ rows, totals, names, sort, dir, onSort, allBranches }: { rows: Line[]; totals: Totals; names: Names; sort: SortKey; dir: Dir; onSort: (k: SortKey) => void; allBranches: boolean }) {
    const th = { sort, dir, onSort };
    return <>
        <table className="hidden xl:table w-full text-sm">
            <thead className={STICKY_HEAD}><tr>
                <Th k="date" label="التاريخ" {...th} className="w-[6.5rem]" />
                <Th k="invoice" label="الفاتورة" {...th} />
                <Th k="customer" label="الزبون" {...th} />
                <Th k="item" label="المادة" {...th} className="w-[26%]" />
                <Th k="qty" label="الكمية" num {...th} />
                <Th k="price" label="السعر" num {...th} />
                <Th k="total" label="المجموع (د.ع)" num {...th} />
                <Th k="cost_iqd" label="الكلفة (د.ع)" num {...th} />
                <Th k="cost_usd" label="الكلفة ($)" num {...th} />
                <Th k="profit" label="الربح (د.ع)" num {...th} />
            </tr></thead>
            <tbody>{rows.map((l, i) => <tr key={`${invoiceKey(l)}-${l.item_name}-${i}`} className="border-t border-border/40 even:bg-muted/25 hover:bg-rose-500/5 align-top">
                <td className="px-2.5 py-2"><When at={l.sold_at} /></td>
                <td className="px-2.5 py-2"><div className="font-bold tabular-nums text-xs" dir="ltr">{l.invoice_no}</div>
                    <div className="flex flex-wrap items-center gap-1 mt-0.5"><Tag l={l} />{allBranches && <span className="text-[10px] text-muted-foreground">{names.branch.get(l.branch_id) || ""}</span>}</div></td>
                <td className="px-2.5 py-2 text-xs max-w-[10rem]"><div className="truncate" title={l.customer || undefined}>{l.customer || muted}</div>
                    {l.is_inter_branch && <div className="text-[10px] text-sky-500 font-bold">بين الفروع</div>}</td>
                <td className="px-2.5 py-2 max-w-0"><ItemCell l={l} names={names} /></td>
                <td className={`px-2.5 py-2 ${NUM}`}><span dir="ltr">{dec(soldQty(l))}</span>{soldUnit(l) && <div className="text-[10px] text-muted-foreground">{soldUnit(l)}</div>}</td>
                <td className={`px-2.5 py-2 ${NUM}`} dir="ltr">{iqdNum(unitPrice(l))}</td>
                <td className={`px-2.5 py-2 ${NUM} font-bold`} dir="ltr">{iqdNum(l.total)}</td>
                <td className={`px-2.5 py-2 ${NUM}`} dir="ltr">{costIqd(l) != null ? iqdNum(costIqd(l)) : l.cost_currency === "USD" ? muted : <span className="text-[11px] text-muted-foreground">غير معروفة</span>}</td>
                <td className={`px-2.5 py-2 ${NUM} text-sky-500`} dir="ltr">{costUsd(l) != null ? usd(costUsd(l)) : muted}</td>
                <td className={`px-2.5 py-2 ${NUM}`}><Profit v={l.profit_iqd} why={unpricedWhy(l.cost_currency)} /></td>
            </tr>)}</tbody>
            <TotalsRow t={totals} span={6} label={`المجموع (${enNum(totals.lines)} سطر)`} />
        </table>
        {/* Phones and narrow screens: a small card per line. */}
        <div className="xl:hidden divide-y divide-border/50">
            {rows.map((l, i) => <div key={`${invoiceKey(l)}-${l.item_name}-${i}`} className={`p-3 ${i % 2 ? "bg-muted/25" : ""}`}><LineCard l={l} names={names} allBranches={allBranches} /></div>)}
            <MobileTotals t={totals} />
        </div>
    </>;
}
function LineCard({ l, names, allBranches, compact }: { l: Line; names: Names; allBranches?: boolean; compact?: boolean }) {
    return <div className="space-y-1.5">
        {!compact && <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Tag l={l} />{allBranches && <span>{names.branch.get(l.branch_id)}</span>}
            <span className="ms-auto tabular-nums" dir="ltr">{fmtBaghdad(l.sold_at)}</span></div>}
        <div className="text-sm"><ItemCell l={l} names={names} /></div>
        {!compact && <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-3">
            <span>فاتورة <b className="tabular-nums text-foreground" dir="ltr">{l.invoice_no}</b></span>
            {l.customer && <span className="truncate max-w-[60%]">{l.customer}</span>}
            {l.is_inter_branch && <span className="text-sky-500 font-bold">بين الفروع</span>}</div>}
        <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-xs">
            <Kv k="الكمية" v={<>{dec(soldQty(l))}{soldUnit(l) && <span className="text-[10px] text-muted-foreground"> {soldUnit(l)}</span>}</>} />
            <Kv k="السعر" v={iqdNum(unitPrice(l))} />
            <Kv k="المجموع" v={<b>{iqdNum(l.total)}</b>} />
            <Kv k="الكلفة (د.ع)" v={costIqd(l) != null ? iqdNum(costIqd(l)) : "—"} />
            <Kv k="الكلفة ($)" v={costUsd(l) != null ? <span className="text-sky-500">{usd(costUsd(l))}</span> : "—"} />
            <Kv k="الربح" v={<Profit v={l.profit_iqd} why={unpricedWhy(l.cost_currency)} />} />
        </dl>
    </div>;
}
function Kv({ k, v }: { k: string; v: ReactNode }) {
    return <div className="min-w-0"><dt className="text-[10px] text-muted-foreground truncate">{k}</dt><dd className="font-bold tabular-nums"><span dir="ltr">{v}</span></dd></div>;
}
function MobileTotals({ t }: { t: Totals }) {
    return <div className="p-3 bg-muted/40 rounded-b-2xl">
        <div className="text-xs font-bold mb-1.5">المجموع ({enNum(t.lines)} سطر)</div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
            <Kv k="المبيعات (د.ع)" v={iqdNum(t.sales)} />
            <Kv k="الربح (د.ع)" v={<Profit v={t.profit_iqd} extra={t.unpriced_profit_lines} />} />
            <Kv k="الكلفة (د.ع)" v={iqdNum(t.cost_iqd)} />
            <Kv k="الكلفة ($)" v={<span className="text-sky-500">{usd(t.cost_usd)}</span>} />
        </dl>
    </div>;
}

function InvoicesTable({ rows, totals, names, sort, dir, onSort, open, onToggle, allBranches }: {
    rows: Invoice[]; totals: Totals; names: Names; sort: SortKey; dir: Dir; onSort: (k: SortKey) => void; open: Set<string>; onToggle: (k: string) => void; allBranches: boolean;
}) {
    const th = { sort, dir, onSort };
    const invProfit = (g: Invoice) => <Profit v={g.profit} why={unpricedWhy(null)} extra={g.profit != null ? g.unpriced : undefined} />;
    return <>
        <table className="hidden xl:table w-full text-sm">
            <thead className={STICKY_HEAD}><tr>
                <th className="w-8" aria-hidden />
                <Th k="date" label="التاريخ" {...th} className="w-[6.5rem]" />
                <Th k="invoice" label="الفاتورة" {...th} />
                <Th k="customer" label="الزبون" {...th} />
                <Th k="lines" label="الأسطر" num {...th} />
                <Th k="total" label="المجموع (د.ع)" num {...th} />
                <Th k="cost_iqd" label="الكلفة (د.ع)" num {...th} />
                <Th k="cost_usd" label="الكلفة ($)" num {...th} />
                <Th k="profit" label="الربح (د.ع)" num {...th} />
            </tr></thead>
            <tbody>{rows.map((g, i) => {
                const isOpen = open.has(g.key);
                return <Fragment key={g.key}>
                    <tr onClick={() => onToggle(g.key)} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle(g.key); } }}
                        tabIndex={0} aria-expanded={isOpen}
                        className={`border-t border-border/40 cursor-pointer hover:bg-rose-500/5 focus:outline-none focus:bg-rose-500/5 ${i % 2 ? "bg-muted/25" : ""} ${isOpen ? "bg-rose-500/5" : ""}`}>
                        <td className="px-2 py-2 text-muted-foreground">{isOpen ? <ChevronDown size={16} /> : <ChevronLeft size={16} />}</td>
                        <td className="px-2.5 py-2"><When at={g.sold_at} /></td>
                        <td className="px-2.5 py-2"><span className="font-bold tabular-nums text-xs me-1.5" dir="ltr">{g.invoice_no}</span><Tag l={g} />
                            {allBranches && <span className="ms-1.5 text-[10px] text-muted-foreground">{names.branch.get(g.branch_id)}</span>}</td>
                        <td className="px-2.5 py-2 text-xs max-w-[12rem]"><div className="truncate" title={g.customer || undefined}>{g.customer || muted}</div>
                            {g.is_inter_branch && <div className="text-[10px] text-sky-500 font-bold">بين الفروع</div>}</td>
                        <td className={`px-2.5 py-2 ${NUM}`}>{enNum(g.lines.length)}</td>
                        <td className={`px-2.5 py-2 ${NUM} font-bold`} dir="ltr">{iqdNum(g.total)}</td>
                        <td className={`px-2.5 py-2 ${NUM}`} dir="ltr">{iqdNum(g.cost_iqd)}</td>
                        <td className={`px-2.5 py-2 ${NUM} text-sky-500`} dir="ltr">{g.cost_usd ? usd(g.cost_usd) : muted}</td>
                        <td className={`px-2.5 py-2 ${NUM}`}>{invProfit(g)}</td>
                    </tr>
                    {isOpen && g.lines.map((l, j) => <tr key={j} className="bg-background/60 text-xs">
                        <td />
                        <td className="px-2.5 py-1.5" colSpan={3}><div className="border-s-2 border-rose-500/40 ps-3 max-w-[28rem]"><ItemCell l={l} names={names} /></div></td>
                        <td className={`px-2.5 py-1.5 ${NUM}`}><span dir="ltr">{dec(soldQty(l))}</span>{soldUnit(l) && <span className="text-[10px] text-muted-foreground"> {soldUnit(l)}</span>}</td>
                        <td className={`px-2.5 py-1.5 ${NUM}`} dir="ltr">{iqdNum(l.total)}</td>
                        <td className={`px-2.5 py-1.5 ${NUM}`} dir="ltr">{costIqd(l) != null ? iqdNum(costIqd(l)) : muted}</td>
                        <td className={`px-2.5 py-1.5 ${NUM} text-sky-500`} dir="ltr">{costUsd(l) != null ? usd(costUsd(l)) : muted}</td>
                        <td className={`px-2.5 py-1.5 ${NUM}`}><Profit v={l.profit_iqd} why={unpricedWhy(l.cost_currency)} /></td>
                    </tr>)}
                </Fragment>;
            })}</tbody>
            <TotalsRow t={totals} span={5} label={`المجموع (${enNum(totals.invoices)} فاتورة · ${enNum(totals.lines)} سطر)`} />
        </table>
        <div className="xl:hidden divide-y divide-border/50">
            {rows.map((g, i) => {
                const isOpen = open.has(g.key);
                return <div key={g.key} className={i % 2 ? "bg-muted/25" : ""}>
                    <button type="button" onClick={() => onToggle(g.key)} aria-expanded={isOpen} className="w-full text-start p-3 space-y-1.5">
                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Tag l={g} />{allBranches && <span>{names.branch.get(g.branch_id)}</span>}
                            <span className="ms-auto tabular-nums" dir="ltr">{fmtBaghdad(g.sold_at)}</span></div>
                        <div className="flex items-center gap-2"><span className="font-bold tabular-nums" dir="ltr">#{g.invoice_no}</span>
                            <span className="text-xs text-muted-foreground truncate flex-1">{g.customer || ""}</span>
                            {isOpen ? <ChevronDown size={16} className="text-muted-foreground" /> : <ChevronLeft size={16} className="text-muted-foreground" />}</div>
                        <dl className="grid grid-cols-3 gap-x-3 text-xs">
                            <Kv k="الأسطر" v={enNum(g.lines.length)} /><Kv k="المجموع" v={<b>{iqdNum(g.total)}</b>} /><Kv k="الربح" v={invProfit(g)} />
                        </dl>
                    </button>
                    {isOpen && <div className="px-3 pb-3 space-y-2">{g.lines.map((l, j) => <div key={j} className="border-s-2 border-rose-500/40 ps-3"><LineCard l={l} names={names} compact /></div>)}</div>}
                </div>;
            })}
            <MobileTotals t={totals} />
        </div>
    </>;
}

/** Sort on phones (on wide screens the table's headers sort). */
function MobileSort({ grouped, sort, dir }: { grouped: boolean; sort: SortKey; dir: Dir }) {
    const opts: [SortKey, string][] = grouped
        ? [["date", "التاريخ"], ["total", "المجموع"], ["profit", "الربح"], ["lines", "الأسطر"], ["customer", "الزبون"], ["invoice", "الفاتورة"]]
        : [["date", "التاريخ"], ["total", "المجموع"], ["profit", "الربح"], ["qty", "الكمية"], ["price", "السعر"], ["item", "المادة"], ["customer", "الزبون"]];
    return <select value={`${sort}|${dir}`} aria-label="الترتيب" className="xl:hidden h-9 px-2 rounded-xl bg-background border border-border text-xs"
        onChange={e => { const [k, d] = e.target.value.split("|"); setUrlQuery({ sort: k === "date" && d === "desc" ? null : k, dir: k === "date" && d === "desc" ? null : d }, { replace: true, drop: ["pg"] }); }}>
        {opts.flatMap(([k, l]) => [<option key={`${k}d`} value={`${k}|desc`}>{l} ↓</option>, <option key={`${k}a`} value={`${k}|asc`}>{l} ↑</option>])}
    </select>;
}

function Pager({ pg, pages, count, unit, onPage, disabled }: { pg: number; pages: number; count: number; unit: string; onPage: (p: number) => void; disabled: boolean }) {
    if (count <= PAGE) return <div className="px-3 py-2.5 text-xs text-muted-foreground border-t border-border tabular-nums">{range(1, count)} {unit}</div>;
    const from = Math.max(1, Math.min(pg - 2, pages - 4)), nums = Array.from({ length: Math.min(5, pages) }, (_, i) => from + i);
    const b = "h-8 min-w-8 px-2 rounded-lg border text-xs font-bold grid place-items-center disabled:opacity-40";
    return <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-t border-border">
        <span className="text-xs text-muted-foreground tabular-nums">{range(pg, count)} {unit}</span>
        <nav aria-label="الصفحات" className="flex items-center gap-1">
            <button type="button" onClick={() => onPage(1)} disabled={pg === 1 || disabled} className={`${b} border-border bg-muted`} aria-label="الأولى"><ChevronsRight size={14} /></button>
            <button type="button" onClick={() => onPage(pg - 1)} disabled={pg === 1 || disabled} className={`${b} border-border bg-muted`} aria-label="السابقة"><ChevronRight size={14} /></button>
            {nums.map(n => <button key={n} type="button" onClick={() => onPage(n)} disabled={disabled} aria-current={n === pg ? "page" : undefined}
                className={`${b} tabular-nums ${n === pg ? "bg-rose-600 border-rose-600 text-white" : "border-border bg-background hover:border-rose-500/50"}`}>{enNum(n)}</button>)}
            <button type="button" onClick={() => onPage(pg + 1)} disabled={pg >= pages || disabled} className={`${b} border-border bg-muted`} aria-label="التالية"><ChevronLeft size={14} /></button>
            <button type="button" onClick={() => onPage(pages)} disabled={pg >= pages || disabled} className={`${b} border-border bg-muted`} aria-label="الأخيرة"><ChevronsLeft size={14} /></button>
        </nav>
    </div>;
}
