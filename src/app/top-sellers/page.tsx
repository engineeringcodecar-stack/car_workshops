"use client";

// «الأكثر مبيعاً» (Owner and Admin; inventory summary, phase 3). top_sellers() (migration 20261248): one
// row per item (the stock item when linked, else its name) over the period and filters, ordered by
// quantity, sales value or profit, with its share of the period's sales.
// Money: a dollar cost stays in dollars, next to the dinar cost; profit is dinars only, and an item with
// lines whose cost is in dollars or unknown shows how many of its lines are «غير محسوب».
import { useEffect, useState } from "react";
import { Loader2, RefreshCw, Trophy } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showError } from "@/lib/alerts";
import { attendanceMissing, dbMessage, enNum, fmtBaghdad, rpc } from "@/lib/attendance";
import { dec, defaultFilters, filterArgs, iqdNum, ManagersOnly, SalesFilterBar, type SalesFilters, Stat, usd, useLookups } from "@/lib/salesLedger";

type Item = {
    inventory_id: string | null; item_name: string; main_category_id: string | null; brand_id: string | null; is_service: boolean;
    qty: number; sales: number; cost_iqd: number | null; cost_usd: number | null; profit_iqd: number | null;
    unpriced_profit_lines: number; lines: number; last_sold_at: string; share_pct: number | null;
};
type Result = { total_sales: number; items: Item[] };
type Order = "value" | "qty" | "profit";

const ORDERS: { k: Order; label: string }[] = [{ k: "value", label: "القيمة" }, { k: "qty", label: "الكمية" }, { k: "profit", label: "الربح" }];
const LIMITS = [20, 50, 100];

export default function TopSellersPage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const lookups = useLookups(isManager);
    const [filters, setFilters] = useState<SalesFilters>(defaultFilters);
    const [order, setOrder] = useState<Order>("value");
    const [limit, setLimit] = useState(20);
    const [tick, setTick] = useState(0);
    const [res, setRes] = useState<{ key: string; data: Result | null } | null>(null);
    const [missing, setMissing] = useState(false);
    // One request per filter set (and per «تحديث»); loading = the shown result is not this one.
    const argsJson = JSON.stringify({ ...filterArgs(filters), p_order: order, p_limit: limit });
    const key = `${tick}|${argsJson}`;
    const data = res?.data ?? null, loading = res?.key !== key && !missing;

    useEffect(() => {
        if (!isManager) return;
        let live = true;
        rpc("top_sellers", JSON.parse(argsJson)).then(({ data: d, error, status }: { data: unknown; error: { code?: string; message?: string } | null; status: number }) => {
            if (!live) return;
            if (error) {
                if (attendanceMissing(error, status)) { setMissing(true); return; }
                showError("تعذّر التحميل", dbMessage(error));
                setRes(r => ({ key, data: r?.data ?? null })); return;   // keep what was shown, stop the spinner
            }
            setRes({ key, data: d as Result });
        });
        return () => { live = false; };
    }, [isManager, argsJson, key]);
    const load = () => setTick(t => t + 1);

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <ManagersOnly />;

    const items = data?.items || [];
    const shownSales = items.reduce((s, i) => s + Number(i.sales || 0), 0);
    const maxShare = Math.max(...items.map(i => Number(i.share_pct || 0)), 1);
    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-7xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Trophy size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">الأكثر مبيعاً</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "الأكثر مبيعاً مو مفعّل على القاعدة بعد (migration 20261248)." : "المواد والخدمات حسب الكمية أو القيمة أو الربح، ونسبة كل وحدة من مبيعات الفترة"}</p></div>
            </div>
            {!missing && <button type="button" onClick={load} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث"><RefreshCw size={16} /></button>}
        </header>

        {!missing && <section className="glass-card p-4 rounded-2xl space-y-4">
            <SalesFilterBar value={filters} onChange={setFilters} lookups={lookups} />
            <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">الترتيب حسب</span>
                {ORDERS.map(o => <button key={o.k} type="button" onClick={() => setOrder(o.k)}
                    className={`px-3 py-1.5 rounded-full text-sm font-bold border ${order === o.k ? "bg-rose-600 text-white border-rose-600" : "bg-card border-border"}`}>{o.label}</button>)}
                <select value={limit} onChange={e => setLimit(Number(e.target.value))} className="ms-auto px-3 py-1.5 rounded-xl bg-background border border-border text-sm" aria-label="العدد">
                    {LIMITS.map(n => <option key={n} value={n}>أول {n}</option>)}
                </select>
            </div>

            {data && <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <Stat label="مبيعات الفترة (دينار)" value={iqdNum(data.total_sales)} />
                <Stat label={`مبيعات أول ${enNum(items.length)}`} value={iqdNum(shownSales)}
                    sub={Number(data.total_sales) > 0 ? `${(100 * shownSales / Number(data.total_sales)).toFixed(1)}% من الفترة` : undefined} />
                <Stat label="ترتيب" value={ORDERS.find(o => o.k === order)!.label} sub={order === "profit" ? "الربح بالدينار؛ الغير محسوب آخر شي" : undefined} />
            </div>}

            {loading && !data ? <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>
                : items.length === 0 ? <p className="py-10 text-center text-muted-foreground text-sm">ماكو مبيعات بهذا الفلتر.</p>
                    : <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
                        <table className="w-full min-w-[920px] text-sm">
                            <thead><tr className="text-muted-foreground text-xs border-b border-border">
                                <th className="p-2 text-start w-10">#</th>
                                <th className="p-2 text-start">المادة</th>
                                <th className="p-2 text-end">الكمية</th>
                                <th className="p-2 text-end">المبيعات</th>
                                <th className="p-2 text-start w-[180px]">النسبة من المبيعات</th>
                                <th className="p-2 text-end">الكلفة</th>
                                <th className="p-2 text-end">الربح</th>
                                <th className="p-2 text-start">آخر بيع</th>
                            </tr></thead>
                            <tbody>{items.map((it, i) => {
                                const cat = it.main_category_id ? lookups.names.category.get(it.main_category_id) : null;
                                const brand = it.brand_id ? lookups.names.brand.get(it.brand_id) : null;
                                const share = Number(it.share_pct || 0);
                                return <tr key={`${it.inventory_id || it.item_name}-${i}`} className="border-b border-border/50 hover:bg-muted/40 align-top">
                                    <td className="p-2 tabular-nums text-muted-foreground font-bold">{enNum(i + 1)}</td>
                                    <td className="p-2"><div className="font-bold">{it.item_name}</div>
                                        <div className="text-[11px] text-muted-foreground">{[cat, brand].filter(Boolean).join(" · ") || "—"}
                                            {!it.inventory_id && !it.is_service && <span className="ms-1 text-amber-500 font-bold">غير مربوطة بالمخزن</span>}</div></td>
                                    <td className="p-2 text-end tabular-nums" dir="ltr">{dec(it.qty)}</td>
                                    <td className="p-2 text-end tabular-nums font-bold" dir="ltr">{iqdNum(it.sales)}</td>
                                    <td className="p-2"><div className="flex items-center gap-2">
                                        <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full bg-rose-500" style={{ width: `${(100 * share) / maxShare}%` }} /></div>
                                        <span className="text-xs tabular-nums w-12 text-end" dir="ltr">{share.toFixed(2)}%</span></div></td>
                                    <td className="p-2 text-end tabular-nums text-xs" dir="ltr"><div>{iqdNum(it.cost_iqd)}</div>
                                        {Number(it.cost_usd) > 0 && <div>{usd(it.cost_usd)}</div>}</td>
                                    <td className="p-2 text-end tabular-nums" dir="ltr">
                                        {it.profit_iqd == null ? <span className="text-[11px] text-amber-500 font-bold">غير محسوب</span>
                                            : <span className={Number(it.profit_iqd) < 0 ? "text-red-500" : "text-emerald-500"}>{iqdNum(it.profit_iqd)}</span>}
                                        {it.profit_iqd != null && it.unpriced_profit_lines > 0 && <div className="text-[10px] text-amber-500" dir="rtl">+ {enNum(it.unpriced_profit_lines)} سطر غير محسوب</div>}</td>
                                    <td className="p-2 text-xs tabular-nums whitespace-nowrap" dir="ltr">{fmtBaghdad(it.last_sold_at).slice(0, 10)}</td>
                                </tr>;
                            })}</tbody>
                        </table>
                    </div>}
        </section>}
    </div></main>;
}
