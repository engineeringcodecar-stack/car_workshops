// The sales system's analysis: how every service and every stock item sells, what it earns, how
// long the stock lasts at the current pace, and which items are at risk. Pure functions over rows
// the sales page fetches (inspection_reports, inventory_sale_lines, inventory), so the numbers can
// be checked against SQL and reused later by the AI assistant.
/* eslint-disable @typescript-eslint/no-explicit-any -- selected_services is free-form JSON */
import { SERVICE_LABELS } from "./invoiceLines";
import { SERVICE_LABEL } from "./serviceCatalog";
import { IQD_PER_USD } from "./currencyService";

/** Dinars per dollar for purchase prices kept in dollars (the system-wide rate in currencyService). */
export const USD_TO_IQD = IQD_PER_USD;

export const CANCELLED = new Set(["ملغى", "ملغي", "cancelled"]);

export type SalesOrder = {
    id: string; order_type: string | null; status: string | null; total_price?: number | string | null;
    created_at: string; branch_id: string | null; receptionist_id?: string | null; technician_id?: string | null;
    selected_services: any;
};
export type SaleLineRow = {
    report_id: string; inventory_id: string | null; branch_id: string | null; item_name: string | null; item_code: string | null;
    package_unit: string | null; quantity: number | string | null; stock_quantity: number | string | null;
    total_price: number | string | null; created_at: string;
};
export type StockItem = {
    id: string; branch_id: string | null; name: string; item_code: string | null; category: string | null; supplier: string | null;
    quantity: number | string | null; min_quantity: number | string | null; base_unit: string | null;
    purchase_price?: number | string | null; purchase_currency?: string | null; sell_price?: number | string | null;
};

const num = (v: unknown) => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[^\d.-]/g, "")); return Number.isFinite(n) ? n : 0; };
const norm = (s: unknown) => String(s ?? "").toLocaleLowerCase().replace(/[\s_\-()]+/g, " ").trim();
export const payloadOf = (row: { selected_services?: any }) => Array.isArray(row?.selected_services) ? row.selected_services[0] : row?.selected_services;
export const isCancelled = (o: { status?: string | null }) => CANCELLED.has(String(o.status ?? ""));

/** Iraq calendar day (YYYY-MM-DD) of a timestamp. */
export function iraqDay(iso: string): string {
    return new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}
/** Days between two YYYY-MM-DD dates, both included. */
export function daysIn(from: string, to: string): number {
    return Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000) + 1);
}
/** The equal-length period just before [from, to]. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
    const n = daysIn(from, to);
    const end = new Date(Date.parse(`${from}T00:00:00Z`) - 86400_000);
    const start = new Date(end.getTime() - (n - 1) * 86400_000);
    return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}
/** Unit cost in dinars of one base unit, or null when the item has no purchase price. */
export function unitCostIqd(item?: StockItem | null): number | null {
    if (!item) return null;
    const p = num(item.purchase_price);
    if (p <= 0) return null;
    return item.purchase_currency === "USD" ? p * USD_TO_IQD : p;
}

// ---------------------------------------------------------------------------------------------
// Services

export type ServiceSale = { key: string; label: string; price: number; free: boolean };

/** The services one maintenance order sold: services marked «يحتاج تغيير» (or priced), the free
 *  services ticked, and the custom services written by hand. */
export function servicesOf(order: SalesOrder): ServiceSale[] {
    if (order.order_type === "sale") return [];
    const p = payloadOf(order) || {};
    const out: ServiceSale[] = [];
    Object.entries((p.services || {}) as Record<string, any>).forEach(([key, v]) => {
        if (!v) return;
        const price = num(v.price);
        const status = String(v.status || "");
        if (status === "جيد" || status === "سليم") return;
        if (status !== "يحتاج تغيير" && price <= 0) return;
        out.push({ key, label: SERVICE_LABEL[key] || SERVICE_LABELS[key] || key, price, free: false });
    });
    Object.entries((p.freeServices || {}) as Record<string, any>).forEach(([key, v]) => {
        if (v === true || v === "true") out.push({ key, label: SERVICE_LABEL[key] || key, price: 0, free: true });
    });
    const custom = [...(Array.isArray(p.customServices) ? p.customServices : []), ...(Array.isArray(order.selected_services) ? order.selected_services.slice(1).filter((s: any) => !s?.is_paper_v2_format) : [])];
    custom.forEach((c: any) => {
        const label = String(c?.label || c?.name || "").trim();
        if (!label) return;
        out.push({ key: `custom:${norm(label)}`, label, price: num(c.price), free: false });
    });
    return out;
}

export type ServiceRow = {
    key: string; label: string; custom: boolean; free: boolean;
    cars: number; revenue: number; avgPrice: number; attach: number;
    prevCars: number; prevAttach: number; change: number | null;
    byBranch: Record<string, number>;
};

export function analyzeServices(orders: SalesOrder[], prevOrders: SalesOrder[]): { rows: ServiceRow[]; maintenanceCars: number; prevMaintenanceCars: number; carsByBranch: Record<string, number> } {
    const live = orders.filter(o => !isCancelled(o) && o.order_type !== "sale");
    const prevLive = prevOrders.filter(o => !isCancelled(o) && o.order_type !== "sale");
    const carsByBranch: Record<string, number> = {};
    live.forEach(o => { const b = o.branch_id || "—"; carsByBranch[b] = (carsByBranch[b] || 0) + 1; });
    const map = new Map<string, ServiceRow>();
    const row = (s: ServiceSale) => {
        let r = map.get(s.key);
        if (!r) { r = { key: s.key, label: s.label, custom: s.key.startsWith("custom:"), free: s.free, cars: 0, revenue: 0, avgPrice: 0, attach: 0, prevCars: 0, prevAttach: 0, change: null, byBranch: {} }; map.set(s.key, r); }
        return r;
    };
    for (const o of live) {
        const seen = new Set<string>();
        for (const s of servicesOf(o)) {
            const r = row(s);
            r.revenue += s.price;
            if (seen.has(s.key)) continue; // one car counts once per service
            seen.add(s.key);
            r.cars += 1;
            const b = o.branch_id || "—"; r.byBranch[b] = (r.byBranch[b] || 0) + 1;
        }
    }
    for (const o of prevLive) {
        const seen = new Set<string>();
        for (const s of servicesOf(o)) { if (seen.has(s.key)) continue; seen.add(s.key); row(s).prevCars += 1; }
    }
    const rows = [...map.values()].map(r => ({
        ...r,
        avgPrice: r.cars ? r.revenue / r.cars : 0,
        attach: live.length ? r.cars / live.length : 0,
        prevAttach: prevLive.length ? r.prevCars / prevLive.length : 0,
        change: r.prevCars ? (r.cars - r.prevCars) / r.prevCars : null,
    })).filter(r => r.cars > 0 || r.prevCars > 0).sort((a, b) => b.revenue - a.revenue || b.cars - a.cars);
    return { rows, maintenanceCars: live.length, prevMaintenanceCars: prevLive.length, carsByBranch };
}

// ---------------------------------------------------------------------------------------------
// Products (stock items sold, from inventory_sale_lines: work-order materials and direct sales)

export type ProductRow = {
    inventoryId: string; name: string; code: string | null; category: string | null; supplier: string | null; branchId: string | null;
    baseUnit: string; soldBase: number; orders: number; revenue: number;
    cost: number | null; profit: number | null; margin: number | null;
    prevSoldBase: number; prevOrders: number; change: number | null;
    stock: number; minQty: number; perDay: number; coverDays: number | null;
    stockValue: number | null;
};

export function analyzeProducts(lines: SaleLineRow[], prevLines: SaleLineRow[], items: StockItem[], days: number, excludeReports: Set<string>): ProductRow[] {
    const byId = new Map(items.map(i => [i.id, i]));
    const map = new Map<string, ProductRow & { reports: Set<string> }>();
    for (const l of lines) {
        if (!l.inventory_id || excludeReports.has(l.report_id)) continue;
        const item = byId.get(l.inventory_id);
        let r = map.get(l.inventory_id);
        if (!r) {
            r = {
                inventoryId: l.inventory_id, name: item?.name || l.item_name || "مادة", code: item?.item_code || l.item_code, category: item?.category || null, supplier: item?.supplier || null,
                branchId: item?.branch_id ?? l.branch_id, baseUnit: item?.base_unit || "قطعة", soldBase: 0, orders: 0, revenue: 0, cost: 0, profit: null, margin: null,
                prevSoldBase: 0, prevOrders: 0, change: null, stock: num(item?.quantity), minQty: num(item?.min_quantity), perDay: 0, coverDays: null, stockValue: null, reports: new Set(),
            };
            map.set(l.inventory_id, r);
        }
        r.soldBase += num(l.stock_quantity);
        r.revenue += num(l.total_price);
        r.reports.add(l.report_id);
        const uc = unitCostIqd(item);
        if (uc === null) r.cost = null; else if (r.cost !== null) r.cost += uc * num(l.stock_quantity);
    }
    const prev = new Map<string, number>();
    const prevReports = new Map<string, Set<string>>();
    for (const l of prevLines) if (l.inventory_id && !excludeReports.has(l.report_id)) {
        prev.set(l.inventory_id, (prev.get(l.inventory_id) || 0) + num(l.stock_quantity));
        if (!prevReports.has(l.inventory_id)) prevReports.set(l.inventory_id, new Set());
        prevReports.get(l.inventory_id)!.add(l.report_id);
    }
    return [...map.values()].map(({ reports, ...r }) => {
        const item = byId.get(r.inventoryId);
        const uc = unitCostIqd(item);
        const perDay = r.soldBase / days;
        const prevSoldBase = prev.get(r.inventoryId) || 0;
        return {
            ...r, orders: reports.size,
            profit: r.cost === null ? null : r.revenue - r.cost,
            margin: r.cost === null || r.revenue <= 0 ? null : (r.revenue - r.cost) / r.revenue,
            prevSoldBase, prevOrders: prevReports.get(r.inventoryId)?.size || 0, change: prevSoldBase ? (r.soldBase - prevSoldBase) / prevSoldBase : null,
            perDay, coverDays: perDay > 0 ? Math.max(0, r.stock) / perDay : null,
            stockValue: uc === null ? null : Math.max(0, r.stock) * uc,
        };
    }).sort((a, b) => b.revenue - a.revenue);
}

// ---------------------------------------------------------------------------------------------
// Risk: the «brain» list — what needs action now, with the suggested action.

export type RiskLevel = "high" | "medium" | "low";
export type RiskKind = "out" | "runs_out" | "below_min" | "loss" | "low_margin" | "no_cost" | "dropping" | "dormant" | "service_drop";
export type Risk = { id: string; level: RiskLevel; kind: RiskKind; title: string; detail: string; action: string; branchId: string | null; inventoryId?: string; value?: number };

export const RISK_LABEL: Record<RiskKind, string> = {
    out: "نافد وعليه طلب", runs_out: "راح يخلص قريب", below_min: "تحت حد التنبيه", loss: "ينباع بخسارة", low_margin: "ربح ضعيف",
    no_cost: "بلا سعر شراء", dropping: "مبيعه نازل", dormant: "راكد وفلوسه محبوسة", service_drop: "خدمة نازلة",
};

const fmt = (n: number, d = 0) => n.toLocaleString("en-US", { maximumFractionDigits: d });

export function findRisks(opts: {
    products: ProductRow[]; services: ServiceRow[]; items: StockItem[]; branchName: (id: string | null) => string;
    warehouseBranchId: string | null; scopeBranchId: string | null; soldIds: Set<string>; comparePrev: boolean; canSeeCost: boolean;
}): Risk[] {
    const { products, services, items, branchName, warehouseBranchId, scopeBranchId, soldIds, comparePrev, canSeeCost } = opts;
    const risks: Risk[] = [];
    // Stock in the purchasing warehouse (الكراج), by code and by name, to suggest a transfer before a purchase.
    const wh = new Map<string, number>();
    if (warehouseBranchId) for (const i of items) if (i.branch_id === warehouseBranchId && num(i.quantity) > 0) {
        if (i.item_code) wh.set(`c:${norm(i.item_code)}`, num(i.quantity));
        wh.set(`n:${norm(i.name)}`, num(i.quantity));
    }
    const supplyAction = (p: ProductRow, need: number) => {
        if (p.branchId !== warehouseBranchId) {
            const have = (p.code && wh.get(`c:${norm(p.code)}`)) || wh.get(`n:${norm(p.name)}`) || 0;
            if (have > 0) return `حوّل ${fmt(Math.min(have, Math.ceil(need)), 1)} ${p.baseUnit} من مخزن الكراج (متوفر ${fmt(have, 1)})`;
        }
        return p.supplier ? `اطلب ${fmt(Math.ceil(need))} ${p.baseUnit} من المورد: ${p.supplier}` : `اطلب شراء ${fmt(Math.ceil(need))} ${p.baseUnit} (ما مسجل مورد)`;
    };
    for (const p of products) {
        const where = branchName(p.branchId);
        const need30 = p.perDay * 30 - Math.max(0, p.stock);
        if (p.stock <= 0) {
            risks.push({ id: `out:${p.inventoryId}`, level: "high", kind: "out", inventoryId: p.inventoryId, branchId: p.branchId, value: p.revenue,
                title: p.name, detail: `${where} · الرصيد ${fmt(p.stock, 2)} وانباع منه ${fmt(p.soldBase, 2)} ${p.baseUnit} بالفترة`, action: supplyAction(p, Math.max(need30, p.perDay * 14)) });
        } else if (p.coverDays !== null && p.coverDays < 7) {
            risks.push({ id: `run:${p.inventoryId}`, level: p.coverDays < 3 ? "high" : "medium", kind: "runs_out", inventoryId: p.inventoryId, branchId: p.branchId, value: p.revenue,
                title: p.name, detail: `${where} · يكفي ~${fmt(p.coverDays, 1)} يوم (يبيع ${fmt(p.perDay, 2)} ${p.baseUnit} باليوم، الرصيد ${fmt(p.stock, 2)})`, action: supplyAction(p, need30) });
        } else if (p.minQty > 0 && p.stock <= p.minQty) {
            risks.push({ id: `min:${p.inventoryId}`, level: "medium", kind: "below_min", inventoryId: p.inventoryId, branchId: p.branchId, value: p.revenue,
                title: p.name, detail: `${where} · الرصيد ${fmt(p.stock, 2)} وحد التنبيه ${fmt(p.minQty, 2)}`, action: supplyAction(p, Math.max(need30, p.minQty * 2 - p.stock)) });
        }
        if (canSeeCost) {
            if (p.margin !== null && p.margin < 0) {
                risks.push({ id: `loss:${p.inventoryId}`, level: "high", kind: "loss", inventoryId: p.inventoryId, branchId: p.branchId, value: -(p.profit || 0),
                    title: p.name, detail: `${where} · خسارة ${fmt(-(p.profit || 0))} د.ع على ${fmt(p.soldBase, 2)} ${p.baseUnit}`, action: "راجع سعر البيع أو سعر الشراء المسجل — ممكن خطأ بوحدة التعبئة" });
            } else if (p.margin !== null && p.margin < 0.1 && p.revenue > 0) {
                risks.push({ id: `low:${p.inventoryId}`, level: "medium", kind: "low_margin", inventoryId: p.inventoryId, branchId: p.branchId, value: p.revenue,
                    title: p.name, detail: `${where} · الربح ${fmt(p.margin * 100, 1)}% من ${fmt(p.revenue)} د.ع`, action: "ارفع السعر أو فاوض المورد على سعر أحسن" });
            } else if (p.cost === null) {
                risks.push({ id: `nocost:${p.inventoryId}`, level: "low", kind: "no_cost", inventoryId: p.inventoryId, branchId: p.branchId, value: p.revenue,
                    title: p.name, detail: `${where} · انباع بـ${fmt(p.revenue)} د.ع وما نعرف ربحه`, action: "سجّل سعر الشراء بالمخزن حتى ينحسب الربح" });
            }
        }
        if (comparePrev && p.change !== null && p.change <= -0.4 && p.prevOrders >= 4) {
            risks.push({ id: `drop:${p.inventoryId}`, level: "medium", kind: "dropping", inventoryId: p.inventoryId, branchId: p.branchId, value: p.revenue,
                title: p.name, detail: `${where} · نزل ${fmt(-p.change * 100)}% عن الفترة اللي قبلها (${fmt(p.prevSoldBase, 2)} ← ${fmt(p.soldBase, 2)} ${p.baseUnit})`, action: "شوف السبب: نفاد، سعر، أو بديل صار يبيع بداله" });
        }
    }
    // Dormant stock worth the most money (only in branches in scope).
    const dormant = items.filter(i => (!scopeBranchId || i.branch_id === scopeBranchId) && num(i.quantity) > 0 && !soldIds.has(i.id))
        .map(i => ({ i, value: (unitCostIqd(i) ?? 0) * num(i.quantity) }))
        .filter(d => canSeeCost ? d.value > 0 : true)
        .sort((a, b) => b.value - a.value).slice(0, 15);
    for (const { i, value } of dormant) {
        risks.push({ id: `dorm:${i.id}`, level: "low", kind: "dormant", inventoryId: i.id, branchId: i.branch_id, value,
            title: i.name, detail: `${branchName(i.branch_id)} · رصيد ${fmt(num(i.quantity), 2)} ${i.base_unit || ""}${canSeeCost ? ` بقيمة ${fmt(value)} د.ع` : ""} وما انباع ولا مرة بالفترة`, action: "اعرضه بعرض أو حطه مهمة بيع للاستقبال، أو حوّله لفرع يبيعه" });
    }
    if (comparePrev) for (const s of services) {
        if (s.free || s.prevCars < 10) continue;
        if (s.prevAttach > 0 && s.attach < s.prevAttach * 0.7) {
            risks.push({ id: `svc:${s.key}`, level: "medium", kind: "service_drop", branchId: null, value: s.revenue,
                title: s.label, detail: `نسبة السيارات اللي أخذتها نزلت من ${fmt(s.prevAttach * 100, 1)}% إلى ${fmt(s.attach * 100, 1)}%`, action: "ذكّر الاستقبال يعرض الخدمة على كل سيارة، أو حطها هدف بخطة المبيعات" });
        }
    }
    const order: Record<RiskLevel, number> = { high: 0, medium: 1, low: 2 };
    return risks.sort((a, b) => order[a.level] - order[b.level] || (b.value || 0) - (a.value || 0));
}

// ---------------------------------------------------------------------------------------------
// Overview

export type DayPoint = { day: string; maintenance: number; sale: number; cars: number };
export type BranchRow = { branchId: string; cars: number; saleOrders: number; maintenanceRevenue: number; saleRevenue: number; avgTicket: number; materialProfit: number | null };

export function overview(orders: SalesOrder[], products: ProductRow[], from: string, to: string) {
    const live = orders.filter(o => !isCancelled(o));
    const days: DayPoint[] = [];
    for (let d = Date.parse(`${from}T00:00:00Z`); d <= Date.parse(`${to}T00:00:00Z`); d += 86400_000) days.push({ day: new Date(d).toISOString().slice(0, 10), maintenance: 0, sale: 0, cars: 0 });
    const dayIdx = new Map(days.map((p, i) => [p.day, i]));
    const branches = new Map<string, BranchRow>();
    let maintenanceRevenue = 0, saleRevenue = 0, cars = 0, saleOrders = 0;
    for (const o of live) {
        const amount = num(o.total_price);
        const p = days[dayIdx.get(iraqDay(o.created_at)) ?? -1];
        const b = o.branch_id || "—";
        const br = branches.get(b) || { branchId: b, cars: 0, saleOrders: 0, maintenanceRevenue: 0, saleRevenue: 0, avgTicket: 0, materialProfit: 0 };
        if (o.order_type === "sale") { saleRevenue += amount; saleOrders += 1; br.saleOrders += 1; br.saleRevenue += amount; if (p) p.sale += amount; }
        else { maintenanceRevenue += amount; cars += 1; br.cars += 1; br.maintenanceRevenue += amount; if (p) { p.maintenance += amount; p.cars += 1; } }
        branches.set(b, br);
    }
    let materialRevenue = 0, materialCost = 0, unknownCostRevenue = 0;
    for (const p of products) {
        if (p.cost === null) { unknownCostRevenue += p.revenue; continue; }
        materialRevenue += p.revenue; materialCost += p.cost;
        const br = branches.get(p.branchId || "—");
        if (br && br.materialProfit !== null) br.materialProfit += p.revenue - p.cost;
    }
    const branchRows = [...branches.values()].map(b => ({ ...b, avgTicket: b.cars ? b.maintenanceRevenue / b.cars : 0 })).sort((a, b) => (b.maintenanceRevenue + b.saleRevenue) - (a.maintenanceRevenue + a.saleRevenue));
    return {
        days, branchRows, maintenanceRevenue, saleRevenue, total: maintenanceRevenue + saleRevenue, cars, saleOrders,
        avgTicket: cars ? maintenanceRevenue / cars : 0,
        materialProfit: materialRevenue - materialCost, materialMargin: materialRevenue ? (materialRevenue - materialCost) / materialRevenue : null, unknownCostRevenue,
    };
}
