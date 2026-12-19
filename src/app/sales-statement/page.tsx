"use client";

// «كشف مبيعات» (Owner and Admin; inventory summary, phase 3). Every sold line of the period from
// sales_statement() (migration 20261248): the Murabba history before the cutover, the system after it.
// 100 lines a page from the server; the totals are for all the lines of the filters. Export to Excel.
// Money: a cost in dollars stays in dollars, next to the dinar cost, never added to it. A line with a
// dollar or unknown cost has no profit («غير محسوب»); profit % is over the lines that have one.
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, FileDown, Loader2, ReceiptText, RefreshCw } from "lucide-react";
import * as XLSX from "xlsx";
import { useAuth } from "@/lib/AuthProvider";
import { showError } from "@/lib/alerts";
import { attendanceMissing, dbMessage, enNum, fmtBaghdad, rpc } from "@/lib/attendance";
import { defaultFilters, dec, filterArgs, iqdNum, ManagersOnly, SalesFilterBar, type SalesFilters, Stat, usd, useLookups } from "@/lib/salesLedger";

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

const PAGE = 100, EXPORT_PAGE = 2000;

/** Where a line comes from, as a short tag. */
const sourceTag = (l: Line) => l.source === "murabba" ? { t: "المربع", c: "bg-sky-500/10 text-sky-500 border-sky-500/30" }
    : l.source === "system" ? { t: "مخزن", c: "bg-emerald-500/10 text-emerald-500 border-emerald-500/30" }
        : l.is_service ? { t: "خدمة", c: "bg-violet-500/10 text-violet-500 border-violet-500/30" }
            : { t: "غير مربوطة", c: "bg-amber-500/10 text-amber-500 border-amber-500/30" };
/** The quantity and unit as sold (the base unit before migration 20261249). */
const soldQty = (l: Line) => Number(l.sale_qty ?? l.qty);
const soldUnit = (l: Line) => (l.sale_qty != null ? l.sale_unit : l.unit) || null;
const unitPrice = (l: Line) => (soldQty(l) ? Number(l.total) / soldQty(l) : null);
/** The line's cost in its own currency; null = unknown. */
const costText = (l: Line) => l.cost_currency === "USD" ? usd(l.cost_usd) : l.cost_iqd == null ? null : iqdNum(l.cost_iqd);

export default function SalesStatementPage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const lookups = useLookups(isManager);
    const [filters, setFilters] = useState<SalesFilters>(defaultFilters);
    // The search box waits for typing to stop before it asks the server.
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(0);
    const [tick, setTick] = useState(0);
    const [res, setRes] = useState<{ key: string; data: Result | null } | null>(null);
    const [missing, setMissing] = useState(false);
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        const t = setTimeout(() => { setSearch(filters.search.trim()); setPage(0); }, 400);
        return () => clearTimeout(t);
    }, [filters.search]);

    // One request per filter set and page (and per «تحديث»); loading = the shown result is not this one.
    const baseJson = JSON.stringify({ ...filterArgs(filters), p_search: search || null });
    const key = `${tick}|${page}|${baseJson}`;
    const data = res?.data ?? null, loading = res?.key !== key && !missing;
    useEffect(() => {
        if (!isManager) return;
        let live = true;
        rpc("sales_statement", { ...JSON.parse(baseJson), p_limit: PAGE, p_offset: page * PAGE })
            .then(({ data: d, error, status }: { data: unknown; error: { code?: string; message?: string } | null; status: number }) => {
                if (!live) return;
                if (error) {
                    if (attendanceMissing(error, status)) { setMissing(true); return; }
                    showError("تعذّر التحميل", dbMessage(error));
                    setRes(r => ({ key, data: r?.data ?? null })); return;   // keep what was shown, stop the spinner
                }
                setRes({ key, data: d as Result });
            });
        return () => { live = false; };
    }, [isManager, baseJson, page, key]);
    const load = () => setTick(t => t + 1);

    const change = (f: SalesFilters) => { if (f.search === filters.search) setPage(0); setFilters(f); };

    const exportExcel = async () => {
        if (!data) return;
        setExporting(true);
        const all: Line[] = [];
        for (let off = 0; off < data.totals.lines; off += EXPORT_PAGE) {
            const { data: d, error } = await rpc("sales_statement", { ...JSON.parse(baseJson), p_limit: EXPORT_PAGE, p_offset: off });
            if (error) { setExporting(false); showError("ما تصدّر", dbMessage(error)); return; }
            const lines = (d as Result).lines;
            all.push(...lines);
            if (lines.length < EXPORT_PAGE) break;
        }
        const n = lookups.names;
        const rows = all.map(l => ({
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
            "الكلفة (دينار)": l.cost_currency === "USD" ? null : l.cost_iqd == null ? null : Number(l.cost_iqd),
            "الكلفة (دولار)": l.cost_currency === "USD" ? Number(l.cost_usd) : null,
            "الربح (دينار)": l.profit_iqd == null ? null : Number(l.profit_iqd),
            "بين الفروع": l.is_inter_branch ? "نعم" : "",
        }));
        const t = data.totals;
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
        XLSX.writeFile(wb, `كشف_مبيعات_${filters.from || "البداية"}_${filters.to || "اليوم"}.xlsx`);
        setExporting(false);
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <ManagersOnly />;

    const t = data?.totals;
    const pages = t ? Math.max(1, Math.ceil(t.lines / PAGE)) : 1;
    const allBranches = !filters.branch;
    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-7xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><ReceiptText size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">كشف مبيعات</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "كشف المبيعات مو مفعّل على القاعدة بعد (migration 20261248)."
                        : data ? `قبل ${data.cutover} من المربع، ومن ${data.cutover} من النظام` : "…"}</p></div>
            </div>
            {!missing && <div className="flex items-center gap-2">
                <button type="button" onClick={exportExcel} disabled={exporting || !t?.lines} className="px-4 py-2 rounded-xl bg-muted border border-border text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                    {exporting ? <Loader2 size={16} className="animate-spin" /> : <FileDown size={16} />} Excel</button>
                <button type="button" onClick={load} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث"><RefreshCw size={16} /></button>
            </div>}
        </header>

        {!missing && <section className="glass-card p-4 rounded-2xl space-y-4">
            <SalesFilterBar value={filters} onChange={change} lookups={lookups} withSearch />

            {t && <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                <Stat label="المبيعات (دينار)" value={iqdNum(t.sales)} sub={`${enNum(t.lines)} سطر · ${enNum(t.invoices)} فاتورة`} />
                <Stat label="الكلفة بالدينار" value={iqdNum(t.cost_iqd)} />
                <Stat label="الكلفة بالدولار" value={usd(t.cost_usd)} sub={t.usd_cost_lines ? `${enNum(t.usd_cost_lines)} سطر كلفته دولار` : undefined} />
                {t.goods_sales != null ? <>
                    {/* Two profits, never one figure: materials over the lines with a dinar cost, labour = its sales. */}
                    <Stat label="ربح المواد (دينار)" value={iqdNum(t.goods_profit)} tone="good"
                        sub={t.goods_profit_pct == null ? "ماكو مواد كلفتها بالدينار" : `${t.goods_profit_pct}% من ${iqdNum(t.goods_sales)} مبيعات مواد كلفتها معروفة`} />
                    <Stat label="ربح الأجور (دينار)" value={iqdNum(t.labour_profit)} tone="good" sub={`المبيع = الربح · ${enNum(t.labour_lines || 0)} سطر`} />
                </> : <Stat label="الربح (دينار)" value={iqdNum(t.profit_iqd)} tone="good" sub={t.profit_pct == null ? undefined : `${t.profit_pct}% من مبيعاتها`} />}
                <Stat label="ربح غير محسوب" value={enNum(t.unpriced_profit_lines)} tone={t.unpriced_profit_lines ? "warn" : undefined}
                    sub={t.unpriced_sales != null ? `سطر بمبيع ${iqdNum(t.unpriced_sales)}: كلفته دولار أو غير معروفة` : "سطر: كلفته دولار أو غير معروفة"} />
                <Stat label="الخصم" value={iqdNum(t.discount)} sub="على الفواتير، ما يتبع القسم والبحث" />
            </div>}

            {loading && !data ? <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>
                : !data || data.lines.length === 0 ? <p className="py-10 text-center text-muted-foreground text-sm">ماكو مبيعات بهذا الفلتر.</p>
                    : <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
                        <table className="w-full min-w-[980px] text-sm">
                            <thead><tr className="text-muted-foreground text-xs border-b border-border">
                                <th className="p-2 text-start">التاريخ</th>
                                <th className="p-2 text-start">الفاتورة</th>
                                <th className="p-2 text-start">الزبون</th>
                                <th className="p-2 text-start">المادة</th>
                                <th className="p-2 text-end">الكمية</th>
                                <th className="p-2 text-end">السعر</th>
                                <th className="p-2 text-end">المجموع</th>
                                <th className="p-2 text-end">الكلفة</th>
                                <th className="p-2 text-end">الربح</th>
                            </tr></thead>
                            <tbody>{data.lines.map((l, i) => {
                                const tag = sourceTag(l), cost = costText(l), cat = l.main_category_id ? lookups.names.category.get(l.main_category_id) : null;
                                const brand = l.brand_id ? lookups.names.brand.get(l.brand_id) : null;
                                return <tr key={`${l.source}-${l.invoice_no}-${i}`} className="border-b border-border/50 hover:bg-muted/40 align-top">
                                    <td className="p-2 text-xs tabular-nums whitespace-nowrap" dir="ltr">{fmtBaghdad(l.sold_at)}</td>
                                    <td className="p-2 text-xs"><div className="font-bold tabular-nums" dir="ltr">{l.invoice_no}</div>
                                        <div className="flex flex-wrap gap-1 mt-0.5"><span className={`px-1.5 rounded-full text-[10px] font-bold border ${tag.c}`}>{tag.t}</span>
                                            {allBranches && <span className="text-[10px] text-muted-foreground">{lookups.names.branch.get(l.branch_id) || ""}</span>}</div></td>
                                    <td className="p-2 text-xs">{l.customer || <span className="text-muted-foreground">—</span>}
                                        {l.is_inter_branch && <div className="text-[10px] text-sky-500 font-bold">بين الفروع</div>}</td>
                                    <td className="p-2"><div className="font-bold">{l.item_name}</div>
                                        <div className="text-[11px] text-muted-foreground">{[cat, brand].filter(Boolean).join(" · ") || "—"}</div></td>
                                    <td className="p-2 text-end tabular-nums whitespace-nowrap"><span dir="ltr">{dec(soldQty(l))}</span>{soldUnit(l) && <span className="text-[11px] text-muted-foreground ms-1">{soldUnit(l)}</span>}</td>
                                    <td className="p-2 text-end tabular-nums" dir="ltr">{iqdNum(unitPrice(l))}</td>
                                    <td className="p-2 text-end tabular-nums font-bold" dir="ltr">{iqdNum(l.total)}</td>
                                    <td className="p-2 text-end tabular-nums" dir="ltr">{cost ?? <span className="text-[11px] text-muted-foreground">غير معروفة</span>}</td>
                                    <td className="p-2 text-end tabular-nums" dir="ltr">{l.profit_iqd == null
                                        ? <span className="text-[11px] text-amber-500 font-bold">غير محسوب</span>
                                        : <span className={Number(l.profit_iqd) < 0 ? "text-red-500" : "text-emerald-500"}>{iqdNum(l.profit_iqd)}</span>}</td>
                                </tr>;
                            })}</tbody>
                            {t && <tfoot><tr className="border-t-2 border-border font-bold text-sm">
                                <td className="p-2" colSpan={6}>المجموع ({enNum(t.lines)} سطر)</td>
                                <td className="p-2 text-end tabular-nums" dir="ltr">{iqdNum(t.sales)}</td>
                                <td className="p-2 text-end tabular-nums" dir="ltr"><div>{iqdNum(t.cost_iqd)}</div>{Number(t.cost_usd) > 0 && <div className="text-xs">{usd(t.cost_usd)}</div>}</td>
                                <td className="p-2 text-end tabular-nums text-emerald-500" dir="ltr">{iqdNum(t.profit_iqd)}</td>
                            </tr></tfoot>}
                        </table>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-xs text-muted-foreground">
                            <span>صفحة {enNum(page + 1)} من {enNum(pages)} · {enNum(page * PAGE + 1)}–{enNum(Math.min((page + 1) * PAGE, t?.lines || 0))} من {enNum(t?.lines || 0)}</span>
                            <div className="flex items-center gap-1">
                                <button type="button" onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0 || loading}
                                    className="px-3 py-1.5 rounded-lg bg-muted border border-border font-bold flex items-center gap-1 disabled:opacity-40"><ChevronRight size={14} /> السابقة</button>
                                <button type="button" onClick={() => setPage(p => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1 || loading}
                                    className="px-3 py-1.5 rounded-lg bg-muted border border-border font-bold flex items-center gap-1 disabled:opacity-40">التالية <ChevronLeft size={14} /></button>
                            </div>
                        </div>
                    </div>}
        </section>}
    </div></main>;
}
