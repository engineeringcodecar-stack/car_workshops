"use client";

// نظام المبيعات — how every service and stock item sells, what it earns, how long the stock lasts,
// and what needs action now («عقل المبيعات»). The numbers come from src/lib/salesAnalysis.ts.
/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase rows with free-form JSON */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, BarChart3, Boxes, Brain, Car, Loader2, Package, Search, TrendingDown, TrendingUp, Users, Wallet, Wrench } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { useBranchFilter } from "@/lib/useBranchFilter";
import { fetchAllPaged } from "@/lib/paged";
import { StatTile } from "@/components/shared/StatTile";
import {
    analyzeProducts, analyzeServices, daysIn, findRisks, isCancelled, overview, payloadOf, previousPeriod, RISK_LABEL,
    type ProductRow, type Risk, type RiskKind, type SaleLineRow, type SalesOrder, type ServiceRow, type StockItem,
} from "@/lib/salesAnalysis";

type Employee = { id: string; name: string; role: string; branch_id: string | null };
type Tab = "overview" | "services" | "products" | "risks" | "staff";

const money = (n: number) => `${Math.round(n).toLocaleString("en-US")} د.ع`;
const short = (n: number) => Math.abs(n) >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}م` : Math.abs(n) >= 1000 ? `${Math.round(n / 1000)}ألف` : String(Math.round(n));
const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const pct = (n: number | null) => n === null ? "—" : `${(n * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const startOf = (day: string) => new Date(`${day}T00:00:00+03:00`).toISOString();
const endOf = (day: string) => new Date(`${day}T23:59:59.999+03:00`).toISOString();

const isAssignedTech = (row: SalesOrder, employee: Employee) => {
    if (row.technician_id === employee.id) return true;
    const payload = payloadOf(row);
    const names = [...(Array.isArray(payload?.technicians) ? payload.technicians.map((t: any) => String(t?.name || "")) : []), String(payload?.technicianName || "")];
    return names.some(n => n.trim() && n.trim() === employee.name.trim());
};

export default function SalesSystemPage() {
    const { employeeRole, employeeBranchId, allowedPages, permissionInventoryPrices, inventoryPriceFields, loading: authLoading } = useAuth();
    const isAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const canSeePrices = isAdmin || !!permissionInventoryPrices;
    const canSeeCost = isAdmin || (inventoryPriceFields || []).includes("purchase_price");
    const authorized = isAdmin || employeeRole === "Supervisor" || employeeRole === "BranchManager" || !!allowedPages?.includes("sales-reports");

    const [from, setFrom] = useState(() => dayOf(new Date(Date.now() - 29 * 86400000)));
    const [to, setTo] = useState(() => dayOf(new Date()));
    const [branch, setBranch] = useBranchFilter();
    const [tab, setTab] = useState<Tab>("overview");
    const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [orders, setOrders] = useState<SalesOrder[]>([]);
    const [lines, setLines] = useState<SaleLineRow[]>([]);
    const [items, setItems] = useState<StockItem[]>([]);
    const [complaints, setComplaints] = useState<any[]>([]);
    const [firstLineDay, setFirstLineDay] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const scope = isAdmin ? branch : (employeeBranchId || "");
    const prev = useMemo(() => previousPeriod(from, to), [from, to]);

    useEffect(() => {
        if (!authorized) return;
        supabase.from("branches").select("id,name").order("name").then(({ data }) => setBranches((data || []) as any));
        supabase.from("employees").select("id,name,role,branch_id").is("archived_at", null).order("name").then(({ data }) => setEmployees((data || []) as Employee[]));
        (supabase as any).from("inventory_sale_lines").select("created_at").order("created_at", { ascending: true }).limit(1)
            .then(({ data }: any) => setFirstLineDay(data?.[0]?.created_at ? dayOf(new Date(data[0].created_at)) : null));
    }, [authorized]);

    const fetchAll = useCallback(async () => {
        if (!authorized || !from || !to || from > to) return;
        setLoading(true); setError("");
        const start = startOf(prev.from), end = endOf(to);
        try {
            const orderCols = `id,order_type,status,${canSeePrices ? "total_price," : ""}created_at,branch_id,receptionist_id,technician_id,selected_services`;
            const lineCols = `report_id,inventory_id,branch_id,item_name,item_code,package_unit,quantity,stock_quantity,${canSeePrices ? "total_price," : ""}created_at`;
            const itemCols = `id,branch_id,name,item_code,category,supplier,quantity,min_quantity,base_unit${canSeeCost ? ",purchase_price,purchase_currency" : ""}${canSeePrices ? ",sell_price" : ""}`;
            const [o, l, i, c] = await Promise.all([
                fetchAllPaged<SalesOrder>((a, b) => { let q: any = supabase.from("inspection_reports").select(orderCols).gte("created_at", start).lte("created_at", end); if (scope) q = q.eq("branch_id", scope); return q.order("created_at").order("id").range(a, b); }),
                fetchAllPaged<SaleLineRow>((a, b) => { let q: any = (supabase as any).from("inventory_sale_lines").select(lineCols).gte("created_at", start).lte("created_at", end); if (scope) q = q.eq("branch_id", scope); return q.order("created_at").order("id").range(a, b); }),
                fetchAllPaged<StockItem>((a, b) => (supabase as any).from("inventory").select(itemCols).order("id").range(a, b)),
                (supabase as any).from("service_complaints").select("id,employee_id,status").gte("received_at", startOf(from)).lte("received_at", end),
            ]);
            setOrders(o); setLines(l); setItems(i); setComplaints(c?.data || []);
        } catch (e: any) {
            setError(e?.message || "تعذر تحميل بيانات المبيعات.");
            setOrders([]); setLines([]); setItems([]);
        } finally { setLoading(false); }
    }, [authorized, from, to, prev.from, scope, canSeePrices, canSeeCost]);

    useEffect(() => { fetchAll(); }, [fetchAll]);

    const branchName = useCallback((id: string | null) => branches.find(b => b.id === id)?.name || "بدون فرع", [branches]);
    const warehouseId = useMemo(() => branches.find(b => b.name.includes("الكراج"))?.id || null, [branches]);

    const a = useMemo(() => {
        const curStart = startOf(from);
        const curOrders = orders.filter(o => o.created_at >= curStart);
        const prevOrders = orders.filter(o => o.created_at < curStart);
        const cancelled = new Set(orders.filter(isCancelled).map(o => o.id));
        const curLines = lines.filter(l => l.created_at >= curStart);
        const prevLines = lines.filter(l => l.created_at < curStart);
        const days = daysIn(from, to);
        const svc = analyzeServices(curOrders, prevOrders);
        const products = analyzeProducts(curLines, prevLines, items, days, cancelled);
        const ov = overview(curOrders, products, from, to);
        const prevOv = overview(prevOrders, [], prev.from, prev.to);
        // Comparisons with the previous period are fair only when stock lines already existed then.
        const linesCoverPrev = !!firstLineDay && firstLineDay <= prev.from;
        const linesCoverCur = !!firstLineDay && firstLineDay <= from;
        const soldIds = new Set(curLines.map(l => l.inventory_id || ""));
        const risks = findRisks({ products, services: svc.rows, items, branchName, warehouseBranchId: warehouseId, scopeBranchId: scope || null, soldIds, comparePrev: linesCoverPrev, canSeeCost });
        const completed = curOrders.filter(o => !isCancelled(o) && o.order_type !== "sale" && o.status === "تم الانتهاء");
        const staff = employees.map(e => {
            const received = curOrders.filter(o => o.receptionist_id === e.id && o.order_type !== "sale" && !isCancelled(o));
            const done = completed.filter(o => isAssignedTech(o, e));
            const sold = curOrders.filter(o => o.receptionist_id === e.id && o.order_type === "sale" && !isCancelled(o));
            return { ...e, received: received.length, receivedValue: received.reduce((s, o) => s + Number(o.total_price || 0), 0), sold: sold.length, completed: done.length, complaints: complaints.filter(c => c.employee_id === e.id).length };
        }).filter(e => e.received || e.completed || e.sold || e.complaints).sort((x, y) => y.receivedValue - x.receivedValue || y.completed - x.completed);
        return { svc, products, ov, prevOv, risks, staff, linesCoverPrev, linesCoverCur };
    }, [orders, lines, items, employees, complaints, from, to, prev, firstLineDay, branchName, warehouseId, scope, canSeeCost]);

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin" /></div>;
    if (!authorized) return <div className="min-h-screen flex items-center justify-center p-6" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center"><h1 className="text-xl font-bold">غير مصرح بالوصول</h1><p className="text-muted-foreground mt-2">لا تملك صلاحية نظام المبيعات.</p></div></div>;

    const highRisks = a.risks.filter(r => r.level === "high").length;
    const tabs: { key: Tab; label: string; icon: React.ReactNode; badge?: number }[] = [
        { key: "overview", label: "نظرة عامة", icon: <BarChart3 size={16} /> },
        { key: "services", label: "الخدمات", icon: <Wrench size={16} />, badge: a.svc.rows.length },
        { key: "products", label: "المنتجات", icon: <Package size={16} />, badge: a.products.length },
        { key: "risks", label: "عقل المبيعات", icon: <Brain size={16} />, badge: highRisks || undefined },
        { key: "staff", label: "الموظفين", icon: <Users size={16} /> },
    ];
    const preset = (d: number) => { setFrom(dayOf(new Date(Date.now() - (d - 1) * 86400000))); setTo(dayOf(new Date())); };
    const thisMonth = () => { const n = new Date(); setFrom(dayOf(new Date(n.getFullYear(), n.getMonth(), 1))); setTo(dayOf(n)); };

    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-7xl mx-auto space-y-5">
        <header className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-border pb-5">
            <div>
                <h1 className="text-2xl md:text-3xl font-bold flex items-center gap-3 font-display"><TrendingUp className="text-emerald-400 shrink-0" />نظام المبيعات</h1>
                <p className="text-muted-foreground mt-2 text-sm">كل خدمة وكل مادة: شگد انباعت، شگد ربحت، المخزن يكفي لمتى، وشنو يحتاج تصرف هسه.</p>
            </div>
            <div className="flex flex-wrap gap-2 items-end">
                <div className="flex gap-1">{[["7", 7], ["30", 30], ["90", 90]].map(([l, d]) => <button key={l} onClick={() => preset(d as number)} className="px-3 py-2 rounded-lg text-xs font-bold border border-border bg-card hover:border-emerald-500/40">{l} يوم</button>)}<button onClick={thisMonth} className="px-3 py-2 rounded-lg text-xs font-bold border border-border bg-card hover:border-emerald-500/40">هالشهر</button></div>
                <label className="text-xs text-muted-foreground">من<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} className="input-field block mt-1" /></label>
                <label className="text-xs text-muted-foreground">إلى<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} className="input-field block mt-1" /></label>
                {isAdmin && <label className="text-xs text-muted-foreground">الفرع<select value={branch} onChange={e => setBranch(e.target.value)} className="input-field block mt-1"><option value="">كل الفروع</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
            </div>
        </header>

        <nav className="flex gap-2 overflow-x-auto pb-1">{tabs.map(t => <button key={t.key} onClick={() => setTab(t.key)} className={`shrink-0 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold border transition-colors ${tab === t.key ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/40" : "bg-card text-muted-foreground border-border hover:text-foreground"}`}>{t.icon}{t.label}{t.badge ? <span className={`text-[11px] px-1.5 rounded-md ${t.key === "risks" ? "bg-rose-500/20 text-rose-400" : "bg-muted"}`}>{t.badge}</span> : null}</button>)}</nav>

        {error && <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">{error}<button onClick={fetchAll} className="underline mr-3">إعادة المحاولة</button></div>}
        {!a.linesCoverCur && firstLineDay && <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs">ربط المواد بالمخزن بدأ {firstLineDay}: المنتجات والأرباح قبل هذا التاريخ ما محسوبة، والخدمات محسوبة كاملة.</div>}

        {loading ? <div className="glass-card p-12 rounded-2xl text-center"><Loader2 className="animate-spin inline ml-2" />جاري تحليل المبيعات والمخزن...</div> : <>
            {tab === "overview" && <Overview a={a} canSeePrices={canSeePrices} canSeeCost={canSeeCost} branchName={branchName} showBranches={!scope} onRisks={() => setTab("risks")} />}
            {tab === "services" && <Services rows={a.svc.rows} cars={a.svc.maintenanceCars} carsByBranch={a.svc.carsByBranch} branches={scope ? [] : branches} canSeePrices={canSeePrices} comparePrev />}
            {tab === "products" && <Products rows={a.products} canSeePrices={canSeePrices} canSeeCost={canSeeCost} branchName={branchName} showBranch={!scope} comparePrev={a.linesCoverPrev} />}
            {tab === "risks" && <Risks risks={a.risks} />}
            {tab === "staff" && <Staff rows={a.staff} canSeePrices={canSeePrices} />}
        </>}
    </div></main>;
}

// ---------------------------------------------------------------------------------------------

function Change({ now, before }: { now: number; before: number }) {
    if (!before) return null;
    const c = (now - before) / before;
    return <span className={`text-xs font-bold ${c >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{c >= 0 ? "▲" : "▼"} {Math.abs(c * 100).toFixed(0)}% عن الفترة السابقة</span>;
}

function Overview({ a, canSeePrices, canSeeCost, branchName, showBranches, onRisks }: { a: any; canSeePrices: boolean; canSeeCost: boolean; branchName: (id: string | null) => string; showBranches: boolean; onRisks: () => void }) {
    const { ov, prevOv } = a;
    const top = (a.risks as Risk[]).slice(0, 5);
    return <div className="space-y-5">
        <section className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            {canSeePrices && <StatTile icon={<Wallet size={20} />} tone="text-emerald-400 bg-emerald-500/10" title="مجموع المبيعات" value={money(ov.total)} hint={<Change now={ov.total} before={prevOv.total} />} />}
            <StatTile icon={<Car size={20} />} tone="text-cyan-400 bg-cyan-500/10" title="سيارات صيانة" value={ov.cars.toLocaleString("en-US")} hint={<Change now={ov.cars} before={prevOv.cars} />} />
            {canSeePrices && <StatTile icon={<Wrench size={20} />} tone="text-violet-400 bg-violet-500/10" title="معدل فاتورة السيارة" value={money(ov.avgTicket)} hint={<Change now={ov.avgTicket} before={prevOv.avgTicket} />} />}
            {canSeePrices && canSeeCost && <StatTile icon={<TrendingUp size={20} />} tone="text-amber-400 bg-amber-500/10" title="ربح المواد" value={money(ov.materialProfit)} hint={`هامش ${pct(ov.materialMargin)}${ov.unknownCostRevenue ? ` · ${short(ov.unknownCostRevenue)} مبيعات بلا سعر شراء` : ""}`} />}
            {!canSeePrices && <StatTile icon={<Package size={20} />} tone="text-amber-400 bg-amber-500/10" title="طلبات بيع مواد" value={ov.saleOrders.toLocaleString("en-US")} />}
        </section>

        {top.length > 0 && <section className="glass-card rounded-2xl p-4 border border-rose-500/20">
            <div className="flex items-center justify-between mb-3"><h2 className="font-bold flex items-center gap-2"><Brain className="text-rose-400" size={18} />أهم شي يحتاج تصرف</h2><button onClick={onRisks} className="text-xs text-cyan-400 underline">كل التنبيهات ({a.risks.length})</button></div>
            <div className="space-y-2">{top.map(r => <RiskCard key={r.id} r={r} compact />)}</div>
        </section>}

        {canSeePrices && <section className="glass-card rounded-2xl p-4">
            <h2 className="font-bold mb-3">المبيعات باليوم</h2>
            <div className="h-64" dir="ltr"><ResponsiveContainer width="100%" height="100%"><BarChart data={ov.days.map((d: any) => ({ ...d, label: d.day.slice(5) }))}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#94a3b8" }} interval="preserveStartEnd" />
                <YAxis tickFormatter={short} tick={{ fontSize: 10, fill: "#94a3b8" }} width={48} />
                <Tooltip formatter={(v: any, n: any) => [money(Number(v)), n === "maintenance" ? "صيانة" : "بيع مواد"]} contentStyle={{ background: "#071912", border: "1px solid rgba(16,185,129,0.2)", borderRadius: 12, direction: "rtl" }} />
                <Bar dataKey="maintenance" stackId="a" fill="#10b981" radius={[0, 0, 0, 0]} />
                <Bar dataKey="sale" stackId="a" fill="#f59e0b" radius={[4, 4, 0, 0]} />
            </BarChart></ResponsiveContainer></div>
            <div className="flex gap-4 text-xs text-muted-foreground mt-2"><span><i className="inline-block w-3 h-3 rounded-sm bg-emerald-500 ml-1 align-middle" />صيانة {money(ov.maintenanceRevenue)}</span><span><i className="inline-block w-3 h-3 rounded-sm bg-amber-500 ml-1 align-middle" />بيع مواد {money(ov.saleRevenue)}</span></div>
        </section>}

        {showBranches && <section className="glass-card rounded-2xl overflow-hidden"><div className="p-4 border-b border-border"><h2 className="font-bold">الفروع</h2></div><div className="overflow-auto"><table className="w-full min-w-[680px] text-sm text-right"><thead className="bg-muted/40 text-muted-foreground"><tr>{["الفرع", "سيارات", "طلبات بيع", ...(canSeePrices ? ["صيانة", "بيع مواد", "معدل الفاتورة"] : []), ...(canSeePrices && canSeeCost ? ["ربح المواد"] : [])].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>
            {ov.branchRows.map((b: any) => <tr key={b.branchId} className="border-t border-border"><td className="p-3 font-bold">{branchName(b.branchId)}</td><td className="p-3">{b.cars}</td><td className="p-3">{b.saleOrders}</td>{canSeePrices && <><td className="p-3">{money(b.maintenanceRevenue)}</td><td className="p-3">{money(b.saleRevenue)}</td><td className="p-3">{money(b.avgTicket)}</td></>}{canSeePrices && canSeeCost && <td className="p-3">{b.materialProfit === null ? "—" : money(b.materialProfit)}</td>}</tr>)}
        </tbody></table></div></section>}
    </div>;
}

function Services({ rows, cars, carsByBranch, branches, canSeePrices, comparePrev }: { rows: ServiceRow[]; cars: number; carsByBranch: Record<string, number>; branches: { id: string; name: string }[]; canSeePrices: boolean; comparePrev: boolean }) {
    const [showCustom, setShowCustom] = useState(false);
    const list = rows.filter(r => showCustom || !r.custom);
    const shownBranches = branches.filter(b => carsByBranch[b.id]);
    return <section className="glass-card rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-border flex flex-wrap gap-3 items-center justify-between">
            <div><h2 className="font-bold">كل خدمة وشلون تبيع</h2><p className="text-xs text-muted-foreground mt-1">من {cars.toLocaleString("en-US")} سيارة صيانة. «النسبة» = كم سيارة من كل 100 أخذت الخدمة.</p></div>
            <label className="text-xs flex items-center gap-2"><input type="checkbox" checked={showCustom} onChange={e => setShowCustom(e.target.checked)} />اعرض الخدمات المكتوبة باليد</label>
        </div>
        <div className="overflow-auto"><table className="w-full min-w-[760px] text-sm text-right"><thead className="bg-muted/40 text-muted-foreground"><tr>
            {["الخدمة", "سيارات", "النسبة", ...(comparePrev ? ["قبلها"] : []), ...(canSeePrices ? ["المبلغ", "المعدل"] : []), ...shownBranches.map(b => b.name)].map(h => <th key={h} className="p-3 whitespace-nowrap">{h}</th>)}
        </tr></thead><tbody>
            {list.map(r => <tr key={r.key} className="border-t border-border hover:bg-muted/20">
                <td className="p-3 font-bold">{r.label}{r.free && <span className="mr-2 text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">مجانية</span>}</td>
                <td className="p-3">{r.cars.toLocaleString("en-US")}</td>
                <td className="p-3"><div className="flex items-center gap-2"><div className="w-16 h-1.5 rounded bg-muted overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, r.attach * 100)}%` }} /></div>{pct(r.attach)}</div></td>
                {comparePrev && <td className="p-3">{r.change === null ? <span className="text-muted-foreground">—</span> : <span className={r.change >= 0 ? "text-emerald-400" : "text-rose-400"}>{r.change >= 0 ? "▲" : "▼"}{Math.abs(r.change * 100).toFixed(0)}%</span>}</td>}
                {canSeePrices && <><td className="p-3">{money(r.revenue)}</td><td className="p-3">{money(r.avgPrice)}</td></>}
                {shownBranches.map(b => <td key={b.id} className="p-3 text-xs">{pct((r.byBranch[b.id] || 0) / carsByBranch[b.id])}</td>)}
            </tr>)}
            {list.length === 0 && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">ما كو خدمات بالفترة.</td></tr>}
        </tbody></table></div>
    </section>;
}

type SortKey = "revenue" | "soldBase" | "profit" | "margin" | "coverDays" | "change";
function Products({ rows, canSeePrices, canSeeCost, branchName, showBranch, comparePrev }: { rows: ProductRow[]; canSeePrices: boolean; canSeeCost: boolean; branchName: (id: string | null) => string; showBranch: boolean; comparePrev: boolean }) {
    const [q, setQ] = useState("");
    const [sort, setSort] = useState<SortKey>(canSeePrices ? "revenue" : "soldBase");
    const list = useMemo(() => {
        const s = q.trim().toLocaleLowerCase();
        const f = s ? rows.filter(r => `${r.name} ${r.code || ""} ${r.category || ""} ${r.supplier || ""}`.toLocaleLowerCase().includes(s)) : rows;
        const val = (r: ProductRow) => sort === "coverDays" ? -(r.coverDays ?? 1e9) : Number(r[sort] ?? -1e15);
        return [...f].sort((x, y) => val(y) - val(x)).slice(0, 150);
    }, [rows, q, sort]);
    const sorts: [SortKey, string][] = [["soldBase", "الكمية"], ...(canSeePrices ? [["revenue", "المبلغ"]] as [SortKey, string][] : []), ...(canSeeCost && canSeePrices ? [["profit", "الربح"], ["margin", "الهامش"]] as [SortKey, string][] : []), ["coverDays", "الأقرب للنفاد"], ...(comparePrev ? [["change", "التغيير"]] as [SortKey, string][] : [])];
    return <section className="glass-card rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-border flex flex-wrap gap-3 items-center justify-between">
            <div><h2 className="font-bold flex items-center gap-2"><Boxes size={18} className="text-emerald-400" />كل مادة انباعت</h2><p className="text-xs text-muted-foreground mt-1">من مواد أوامر الصيانة والبيع المباشر. الكمية بوحدة المخزن الأساسية.</p></div>
            <div className="flex flex-wrap gap-2 items-center">
                <div className="relative"><Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" /><input value={q} onChange={e => setQ(e.target.value)} placeholder="اسم، كود، صنف، مورد" className="input-field pr-8 w-52" /></div>
                <select value={sort} onChange={e => setSort(e.target.value as SortKey)} className="input-field">{sorts.map(([k, l]) => <option key={k} value={k}>رتّب: {l}</option>)}</select>
            </div>
        </div>
        <div className="overflow-auto"><table className="w-full min-w-[900px] text-sm text-right"><thead className="bg-muted/40 text-muted-foreground"><tr>
            {["المادة", ...(showBranch ? ["الفرع"] : []), "انباع", "طلبات", ...(canSeePrices ? ["المبلغ"] : []), ...(canSeePrices && canSeeCost ? ["الربح", "الهامش"] : []), ...(comparePrev ? ["قبلها"] : []), "الرصيد", "يكفي"].map(h => <th key={h} className="p-3 whitespace-nowrap">{h}</th>)}
        </tr></thead><tbody>
            {list.map(r => <tr key={r.inventoryId} className="border-t border-border hover:bg-muted/20">
                <td className="p-3"><div className="font-bold">{r.name}</div><div className="text-[11px] text-muted-foreground font-mono">{[r.code, r.category, r.supplier].filter(Boolean).join(" · ")}</div></td>
                {showBranch && <td className="p-3 text-xs">{branchName(r.branchId)}</td>}
                <td className="p-3 whitespace-nowrap">{qty(r.soldBase)} <span className="text-xs text-muted-foreground">{r.baseUnit}</span></td>
                <td className="p-3">{r.orders}</td>
                {canSeePrices && <td className="p-3 whitespace-nowrap">{money(r.revenue)}</td>}
                {canSeePrices && canSeeCost && <><td className={`p-3 whitespace-nowrap ${r.profit !== null && r.profit < 0 ? "text-rose-400 font-bold" : ""}`}>{r.profit === null ? "—" : money(r.profit)}</td><td className={`p-3 ${r.margin !== null && r.margin < 0.1 ? "text-rose-400" : ""}`}>{pct(r.margin)}</td></>}
                {comparePrev && <td className="p-3">{r.change === null ? "—" : <span className={r.change >= 0 ? "text-emerald-400" : "text-rose-400"}>{r.change >= 0 ? "▲" : "▼"}{Math.abs(r.change * 100).toFixed(0)}%</span>}</td>}
                <td className={`p-3 whitespace-nowrap ${r.stock <= 0 ? "text-rose-400 font-bold" : ""}`}>{qty(r.stock)}</td>
                <td className="p-3 whitespace-nowrap">{r.coverDays === null ? "—" : <span className={r.coverDays < 3 ? "text-rose-400 font-bold" : r.coverDays < 7 ? "text-amber-400" : ""}>{r.coverDays > 365 ? "+سنة" : `${Math.round(r.coverDays)} يوم`}</span>}</td>
            </tr>)}
            {list.length === 0 && <tr><td colSpan={10} className="p-8 text-center text-muted-foreground">ما كو مواد مباعة بالفترة.</td></tr>}
        </tbody></table></div>
        {rows.length > 150 && <p className="p-3 text-xs text-muted-foreground">يعرض أول 150 من {rows.length} — استخدم البحث.</p>}
    </section>;
}

const LEVEL_STYLE = { high: "border-rose-500/40 bg-rose-500/10 text-rose-400", medium: "border-amber-500/40 bg-amber-500/10 text-amber-400", low: "border-sky-500/30 bg-sky-500/5 text-sky-400" };
const LEVEL_LABEL = { high: "عاجل", medium: "مهم", low: "انتباه" };

function RiskCard({ r, compact }: { r: Risk; compact?: boolean }) {
    return <div className={`rounded-xl border p-3 ${LEVEL_STYLE[r.level].split(" ").slice(0, 2).join(" ")}`}>
        <div className="flex items-start gap-2">
            <AlertTriangle size={16} className={`shrink-0 mt-0.5 ${LEVEL_STYLE[r.level].split(" ")[2]}`} />
            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><span className="font-bold text-foreground">{r.title}</span><span className={`text-[10px] px-1.5 py-0.5 rounded border ${LEVEL_STYLE[r.level]}`}>{RISK_LABEL[r.kind]}</span></div>
                <p className="text-xs text-muted-foreground mt-1">{r.detail}</p>
                {!compact && <p className="text-xs mt-1.5 text-foreground">← {r.action}</p>}
            </div>
        </div>
    </div>;
}

function Risks({ risks }: { risks: Risk[] }) {
    const [kind, setKind] = useState<RiskKind | "">("");
    const counts = risks.reduce((m, r) => { m[r.kind] = (m[r.kind] || 0) + 1; return m; }, {} as Record<string, number>);
    const list = kind ? risks.filter(r => r.kind === kind) : risks;
    return <section className="space-y-3">
        <div className="glass-card rounded-2xl p-4">
            <h2 className="font-bold flex items-center gap-2"><Brain size={18} className="text-rose-400" />عقل المبيعات</h2>
            <p className="text-xs text-muted-foreground mt-1">يقرا المبيعات والمخزن والمورد سوية، ويطلع شنو بخطر ويقترح التصرف: تحويل من مخزن الكراج أول، وإذا ما متوفر طلب من المورد.</p>
            <div className="flex flex-wrap gap-2 mt-3">
                <button onClick={() => setKind("")} className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${!kind ? "border-emerald-500/40 text-emerald-400 bg-emerald-500/10" : "border-border"}`}>الكل {risks.length}</button>
                {(Object.keys(RISK_LABEL) as RiskKind[]).filter(k => counts[k]).map(k => <button key={k} onClick={() => setKind(k)} className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${kind === k ? "border-emerald-500/40 text-emerald-400 bg-emerald-500/10" : "border-border"}`}>{RISK_LABEL[k]} {counts[k]}</button>)}
            </div>
        </div>
        {(["high", "medium", "low"] as const).map(level => {
            const group = list.filter(r => r.level === level);
            if (!group.length) return null;
            return <div key={level} className="space-y-2"><h3 className={`text-sm font-bold ${LEVEL_STYLE[level].split(" ")[2]}`}>{LEVEL_LABEL[level]} ({group.length})</h3>{group.slice(0, 60).map(r => <RiskCard key={r.id} r={r} />)}</div>;
        })}
        {list.length === 0 && <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground">ما كو تنبيهات بالفترة. <TrendingDown className="inline" size={14} /></div>}
    </section>;
}

function Staff({ rows, canSeePrices }: { rows: any[]; canSeePrices: boolean }) {
    return <section className="glass-card rounded-2xl overflow-hidden"><div className="p-4 border-b border-border"><h2 className="font-bold flex gap-2 items-center"><Users className="text-cyan-400" size={18} />مبيعات الموظفين</h2><p className="text-xs text-muted-foreground mt-1">الاستقبال حسب الموظف المسجل بأمر العمل، والفني حسب الفني المعيّن.</p></div><div className="overflow-auto"><table className="w-full min-w-[760px] text-sm text-right"><thead className="bg-muted/40 text-muted-foreground"><tr>{["الموظف", "الدور", "سيارات استلمها", ...(canSeePrices ? ["قيمتها"] : []), "طلبات بيع", "أعمال أكملها", "شكاوى"].map(h => <th className="p-3" key={h}>{h}</th>)}</tr></thead><tbody>
        {rows.map(e => <tr key={e.id} className="border-t border-border hover:bg-muted/20"><td className="p-3"><Link href={`/employees/${e.id}`} className="font-bold text-cyan-400 hover:underline">{e.name}</Link></td><td className="p-3">{e.role === "Receptionist" ? "استقبال" : e.role === "Supervisor" ? "مشرف" : e.role}</td><td className="p-3">{e.received}</td>{canSeePrices && <td className="p-3">{money(e.receivedValue)}</td>}<td className="p-3">{e.sold}</td><td className="p-3">{e.completed}</td><td className="p-3">{e.complaints}</td></tr>)}
        {rows.length === 0 && <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">ما كو حركات موظفين بالفترة.</td></tr>}
    </tbody></table></div></section>;
}
