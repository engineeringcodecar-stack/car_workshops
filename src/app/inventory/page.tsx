"use client";

import { useBranchFilter } from "@/lib/useBranchFilter";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { ArrowRight, ChartPie, Truck, Columns3, Download, FileUp, List, Loader2, Package, Pencil, Plus, RefreshCw, Search, ShieldAlert } from "lucide-react";
import { setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { showError } from "@/lib/alerts";
import {
    formatInventoryStock, INVENTORY_UNITS,
    stockUnitsPerPackage,
    hasNoStock,
    withItemKind,
} from "@/lib/inventory";
import { StatTile } from "@/components/shared/StatTile";
import { Combobox, type ComboOption } from "@/components/shared/Combobox";
import { branchLabel } from "@/lib/branchLabel";
import { ItemEditor } from "./ItemEditor";
import { InventorySummary } from "./InventorySummary";
import { PurchaseOrders } from "./PurchaseOrders";
import MurabbaImport from "./MurabbaImport";
import { ALL_PRICE_FIELDS, formatPurchase, formatPurchaseSums, type InventoryPriceField } from "@/lib/inventoryPrices";
import { priceColumnsFor } from "@/lib/permissions";
import { useCan } from "@/lib/useCan";
import { matchesWords, searchWords } from "@/lib/textMatch";

type Branch = { id: string; name: string };
type InventoryRow = {
    id: string; branch_id: string; item_code: string; murabba_id: string | null; name: string;
    category: string | null; quantity: number; min_quantity: number | null; purchase_price: number | null; purchase_currency?: string | null;
    sell_price: number; special_price: number | null; price_wholesale: number | null; last_purchase_price: number | null;
    base_unit: string | null; unit1: string | null; unit2: string | null; unit3: string | null;
    unit1_to_unit2: number | null; unit2_to_unit3: number | null; price_unit1: number | null;
    price_unit2: number | null; price_unit3: number | null; supplier: string | null; store: string | null;
    location: string | null; notes: string | null; created_at: string | null; branches?: { name: string } | null;
    item_kind?: string | null;
};
type InventoryColumn = { key: string; label: string; price?: InventoryPriceField; defaultVisible?: boolean; value: (item: InventoryRow, branches: Branch[]) => ReactNode; exportValue?: (item: InventoryRow, branches: Branch[]) => unknown };

function formatMoney(value: number | null | undefined) {
    return value === null || value === undefined ? "—" : `${Number(value).toLocaleString("en-US")} د.ع`;
}

function errorMessage(error: unknown): string {
    return error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
}

// «عرض المواد» like Murabba's (owner, 2026-12-21): name, code, group, company, default packaging, the count in
// packagings («21 كارتون و 2 دبة»), purchase and selling price, location by default; the rest on demand.
const INVENTORY_COLUMNS: InventoryColumn[] = [
    { key: "name", label: "الاسم", defaultVisible: true, value: item => <b>{item.name}</b>, exportValue: item => item.name },
    { key: "code", label: "الكود", defaultVisible: true, value: item => item.murabba_id || item.item_code || "—" },
    { key: "category", label: "المجموعة", defaultVisible: true, value: item => item.category || "—" },
    { key: "supplier", label: "الشركة", defaultVisible: true, value: item => item.supplier || "—" },
    { key: "unit", label: "التعبئة الافتراضية", defaultVisible: true, value: item => item.base_unit || item.unit1 || "قطعة" },
    { key: "stock", label: "العدد", defaultVisible: true, value: item => formatInventoryStock(item) },
    { key: "purchase_price", label: "سعر الشراء", price: "purchase_price", defaultVisible: true, value: item => formatPurchase(item.purchase_price, item.purchase_currency) },
    { key: "sell_price", label: "سعر البيع", price: "sell_price", defaultVisible: true, value: item => formatMoney(item.sell_price) },
    { key: "location", label: "الموقع", defaultVisible: true, value: item => item.location || "—" },
    { key: "branch", label: "الفرع", value: (item, branches) => branchLabel(item.branches?.name || branches.find(b => b.id === item.branch_id)?.name) || "—" },
    { key: "quantity", label: "العدد (بالتعبئة الافتراضية)", value: item => Number(item.quantity || 0).toLocaleString("en-US") },
    { key: "count1", label: "عدد1", value: item => item.unit1 ? Number(item.quantity) / stockUnitsPerPackage(item, item.unit1) : "—" },
    { key: "count2", label: "عدد2", value: item => item.unit2 ? Number(item.quantity) / stockUnitsPerPackage(item, item.unit2) : "—" },
    { key: "count3", label: "عدد3", value: item => item.unit3 ? Number(item.quantity) / stockUnitsPerPackage(item, item.unit3) : "—" },
    { key: "unit1", label: "تعبئة 1", value: item => item.unit1 || "—" },
    { key: "unit2", label: "تعبئة 2", value: item => item.unit2 || "—" },
    { key: "unit3", label: "تعبئة 3", value: item => item.unit3 || "—" },
    { key: "units_per1", label: "عدد تعبئة 1", value: item => item.unit1_to_unit2 ?? "—" },
    { key: "units_per2", label: "عدد تعبئة 2", value: item => item.unit2_to_unit3 ?? "—" },
    { key: "special_price", label: "سعر الخاص", price: "special_price", value: item => formatMoney(item.special_price) },
    { key: "wholesale", label: "سعر الجملة", price: "price_wholesale", value: item => formatMoney(item.price_wholesale) },
    { key: "price_unit1", label: "سعر التعبئة 1", price: "price_unit1", value: item => formatMoney(item.price_unit1) },
    { key: "price_unit2", label: "سعر التعبئة 2", price: "price_unit2", value: item => formatMoney(item.price_unit2) },
    { key: "price_unit3", label: "سعر التعبئة 3", price: "price_unit3", value: item => formatMoney(item.price_unit3) },
    { key: "last_purchase", label: "آخر شراء", price: "last_purchase_price", value: item => formatPurchase(item.last_purchase_price, item.purchase_currency) },
    { key: "minimum", label: "الحد الأدنى", value: item => hasNoStock(item) ? "—" : Number(item.min_quantity ?? 5).toLocaleString("en-US") },
    { key: "store", label: "المخزن", value: item => item.store || "—" },
    { key: "notes", label: "ملاحظات", value: item => item.notes || "—" },
    { key: "added", label: "تاريخ الإضافة", value: item => item.created_at ? new Date(item.created_at).toLocaleDateString("en-GB") : "—" },
];
/** In the address: the group or company «بدون …». */
const NONE = "-";
// Labour and services (no stock) are told apart by item_kind «service» or by isServiceItem (src/lib/inventory.ts).
// A material is «منخفض» only when some stock is left at or under its minimum; zero is «نافد».
const stockState = (item: InventoryRow): "service" | "out" | "low" | "ok" => {
    if (hasNoStock(item)) return "service";
    const q = Number(item.quantity || 0);
    if (q <= 0) return "out";
    return q <= (item.min_quantity ?? 5) ? "low" : "ok";
};
const PAGE_ROWS = 100;

const defaultVisibleColumnKeys = (prices: Set<string>) => INVENTORY_COLUMNS
    .filter(column => column.defaultVisible && (!column.price || prices.has(column.price))).map(column => column.key);
// The stock fields every account reads; each price column is added only when the account may see it.
const BASE_FIELDS = "id,branch_id,item_code,murabba_id,name,category,quantity,min_quantity,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,supplier,store,location,notes,created_at,purchase_currency,barcode";

/** The page's tab buttons: one size and shape, the chosen one filled. */
const tabCls = (on: boolean) => `px-4 py-2 rounded-xl border font-bold flex items-center gap-2 transition ${on ? "bg-rose-600 text-white border-rose-500 shadow-sm" : "bg-card border-border hover:border-rose-500/40"}`;

/** A group or company filter: «الكل» first, then the names with their item counts, «بدون …» last. */
function facetOptions(list: [string, number][], total: number, none: string): ComboOption[] {
    const empty = list.find(([n]) => !n)?.[1] ?? 0;
    return [{ value: "*", label: "الكل", count: total },
        ...list.filter(([n]) => n).map(([n, c]) => ({ value: n, label: n, count: c })),
        { value: NONE, label: none, count: empty }];
}

export default function InventoryPage() {
    const { employeeRole, employeeBranchId, employeeId, permissions, permissionsReady, allowedPages, loading: authLoading } = useAuth();
    const can = useCan();
    const isAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    // Each price is allowed on its own (الإعدادات → أسعار المخزن); Owner/Admin see all.
    // Prices, editing, adding, deleting, importing and other branches each follow a permission
    // (الإعدادات → الصلاحيات → المخزن); the database checks the same keys.
    const priceKey = isAdmin ? "all" : priceColumnsFor(permissions).sort().join(",");
    const priceFields = useMemo(() => new Set<string>(priceKey === "all" ? ALL_PRICE_FIELDS : priceKey.split(",").filter(Boolean)), [priceKey]);
    const canSee = useCallback((field: InventoryPriceField) => priceFields.has(field), [priceFields]);
    // Abbas: the stock shows for every account (its own branch; Owner/Admin every branch). Technicians keep their own pages.
    const isAuthorized = isAdmin || (!!employeeRole && employeeRole !== "Technician" && (Array.isArray(allowedPages) ? allowedPages.includes("inventory") : true));
    const allBranches = can("inventory.all_branches");
    // «الملخص المخزني» and «طلب البضاعة»: Owner/Admin, or an account given the tab (الإعدادات → الصلاحيات → المخزن).
    const canSummary = can("inventory.summary"), canOrders = can("inventory.orders");
    const canAdd = can("inventory.add"), canDelete = can("inventory.delete");
    // «استيراد وتحديث»: the import permission alone updates quantities (20261289); prices and new items also need both prices.
    const canImport = can("inventory.import");
    const canImportPrices = canImport && can("inventory.price_sell") && can("inventory.price_purchase");
    const [adding, setAdding] = useState(false);
    // Abbas: the material itself is edited (name, details, packaging). Checked again in update_inventory_item.
    const canEdit = can("inventory.edit");
    const [editing, setEditing] = useState<InventoryRow | null>(null);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [items, setItems] = useState<InventoryRow[]>([]);
    const [selectedBranch, setSelectedBranch] = useBranchFilter(); // the sidebar's branch
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState("");
    const [onlyLow, setOnlyLow] = useState(false);
    const [kind, setKind] = useState<"materials" | "services" | "all">("materials");
    const [shown, setShown] = useState(PAGE_ROWS);
    // «الملخص المخزني» (summary) and «طلب البضاعة» (orders): by permission. «استيراد وتحديث» (?tab=import) keeps its own step in the address.
    // The tab is kept in the address (?tab=import / ?tab=summary), so a reload or the back button returns to it.
    const query = useUrlQuery();
    const tabParam = query.get("tab");
    const activeTab: "list" | "import" | "summary" | "orders" = tabParam === "import" || tabParam === "summary" || tabParam === "orders" ? tabParam : "list";
    const setActiveTab = (t: "list" | "import" | "summary" | "orders") =>
        setUrlQuery({ tab: t === "list" ? null : t }, { drop: ["card", "grp", "sup", "sbranch", "days", "step", "pt", "cols"] });
    // «عرض المواد» filters, kept in the address: group (g), company (s), count below (lt) / above (gt);
    // ?cols=1 is the screen that picks the columns.
    const groupF = query.get("g"), supplierF = query.get("s");
    const ltF = query.get("lt"), gtF = query.get("gt");
    const lt = ltF != null && ltF !== "" && Number.isFinite(Number(ltF)) ? Number(ltF) : null;
    const gt = gtF != null && gtF !== "" && Number.isFinite(Number(gtF)) ? Number(gtF) : null;
    const pickingColumns = query.get("cols") === "1";
    const [visibleColumns, setVisibleColumns] = useState<string[]>([]);
    const [columnsReady, setColumnsReady] = useState(false);

    // The saved column list, or the default one. Decided only once the permissions have arrived
    // (they load a moment after the account), or the default would be saved without the prices.
    // v3 (2026-12-21): the Murabba columns are the new default, so everyone starts again once.
    useEffect(() => {
        if (!employeeId || (!isAdmin && !permissionsReady)) return;
        const key = `inventoryColumns:v3:${employeeId}`;
        try {
            const saved = localStorage.getItem(key);
            const parsed = saved ? JSON.parse(saved) : null;
            setVisibleColumns(Array.isArray(parsed) ? parsed.filter((column: unknown) => typeof column === "string") : defaultVisibleColumnKeys(priceFields));
        } catch {
            setVisibleColumns(defaultVisibleColumnKeys(priceFields));
        }
        setColumnsReady(true);
    }, [employeeId, priceFields, isAdmin, permissionsReady]);

    useEffect(() => {
        if (!columnsReady || !employeeId) return;
        try { localStorage.setItem(`inventoryColumns:v3:${employeeId}`, JSON.stringify(visibleColumns)); } catch {}
    }, [columnsReady, employeeId, visibleColumns]);

    const fetchBranches = useCallback(async () => {
        const { data, error } = await supabase.from("branches").select("id,name").order("name");
        if (error) throw error;
        const rows = (data || []) as Branch[];
        setBranches(rows);
    }, []);

    const fetchInventory = useCallback(async () => {
        setLoading(true);
        try {
            const all: InventoryRow[] = [];
            const pageSize = 1000;
            await withItemKind(async extra => { all.length = 0;
            for (let from = 0; from < 10000; from += pageSize) {
                const fields = [BASE_FIELDS + extra, ...ALL_PRICE_FIELDS.filter(f => priceFields.has(f)), "branches(name)"].join(",");
                let query = supabase.from("inventory")
                    .select(fields)
                    .order("name").range(from, from + pageSize - 1);
                const branchFilter = allBranches ? selectedBranch : employeeBranchId;
                if (!allBranches && !branchFilter) break; // an account with no branch sees no stock
                if (branchFilter) query = query.eq("branch_id", branchFilter);
                const { data, error } = await query;
                if (error) throw error;
                all.push(...((data || []) as unknown as InventoryRow[]));
                if (!data || data.length < pageSize) break;
            }
            });
            // By the item's number as a number (1, 2, … 10, 11 — not 1, 11, 2), then by name.
            const code = (i: InventoryRow) => String(i.murabba_id || i.item_code || "").trim();
            all.sort((a, b) => (code(a) ? 0 : 1) - (code(b) ? 0 : 1)
                || code(a).localeCompare(code(b), "en", { numeric: true, sensitivity: "base" })
                || a.name.localeCompare(b.name, "ar"));
            setItems(all);
        } catch (error: unknown) {
            showError("تعذر تحميل المخزن", errorMessage(error) || "حدث خطأ أثناء قراءة المواد.");
        } finally {
            setLoading(false);
        }
    }, [selectedBranch, priceFields, allBranches, employeeBranchId]);

    useEffect(() => {
        if (!isAuthorized) return;
        fetchBranches().catch(error => showError("تعذر تحميل الفروع", errorMessage(error)));
    }, [isAuthorized, fetchBranches]);

    useEffect(() => {
        if (isAuthorized) fetchInventory();
    }, [isAuthorized, fetchInventory]);

    const words = useMemo(() => searchWords(search), [search]);
    const filteredItems = useMemo(() => items.filter(item => {
        // Every word anywhere in the item, in any order («لكوي رصاصي»), one Arabic spelling.
        const matches = matchesWords(words, item.name, item.item_code, item.murabba_id);
        const state = stockState(item);
        const kindOk = kind === "all" || (kind === "services" ? state === "service" : state !== "service");
        const g = (item.category || "").trim(), sp = (item.supplier || "").trim(), q = Number(item.quantity || 0);
        return matches && kindOk && (!onlyLow || state === "low" || state === "out")
            && (groupF == null || g === (groupF === NONE ? "" : groupF))
            && (supplierF == null || sp === (supplierF === NONE ? "" : supplierF))
            && (lt == null || q < lt) && (gt == null || q > gt);
    }), [items, words, onlyLow, kind, groupF, supplierF, lt, gt]);
    // The groups and companies of the items on the page (branch and kind), with their counts.
    const facets = useMemo(() => {
        const g = new Map<string, number>(), sp = new Map<string, number>();
        items.forEach(i => {
            const st = stockState(i);
            if (kind !== "all" && (kind === "services") !== (st === "service")) return;
            const a = (i.category || "").trim(), b = (i.supplier || "").trim();
            g.set(a, (g.get(a) ?? 0) + 1); sp.set(b, (sp.get(b) ?? 0) + 1);
        });
        const list = (m: Map<string, number>) => [...m.entries()].sort((x, y) => (x[0] ? 0 : 1) - (y[0] ? 0 : 1) || y[1] - x[1] || x[0].localeCompare(y[0], "ar"));
        let total = 0; g.forEach(n => { total += n; });
        return { groups: list(g), suppliers: list(sp), total };
    }, [items, kind]);
    // Under the table: the count and, for what has stock, the purchase and selling sums and the profit;
    // dinars and dollars each on their own (owner rule), by the purchase currency.
    const totals = useMemo(() => {
        const t = { items: filteredItems.length, iqd: { buy: 0, sell: 0, n: 0 }, usd: { buy: 0, sell: 0, n: 0 } };
        filteredItems.forEach(i => {
            const q = Number(i.quantity || 0);
            if (hasNoStock(i) || q <= 0) return;
            const b = i.purchase_currency === "USD" ? t.usd : t.iqd;
            b.buy += q * Number(i.purchase_price || 0); b.sell += q * Number(i.sell_price || 0); b.n++;
        });
        return t;
    }, [filteredItems]);
    const counts = useMemo(() => {
        const c = { materials: 0, services: 0, low: 0, out: 0, withStock: 0 };
        items.forEach(i => { const st = stockState(i); if (st === "service") c.services++; else { c.materials++; if (st === "low") c.low++; if (st === "out") c.out++; else c.withStock++; } });
        return c;
    }, [items]);
    // Back to the first page whenever the list changes.
    const listKey = `${search}|${onlyLow}|${kind}|${selectedBranch}|${groupF}|${supplierF}|${lt}|${gt}`;
    const [lastKey, setLastKey] = useState(listKey);
    if (lastKey !== listKey) { setLastKey(listKey); setShown(PAGE_ROWS); }

    const unitOptions = useMemo(() => [...new Set([...INVENTORY_UNITS, ...items.flatMap(i => [i.base_unit, i.unit1, i.unit2, i.unit3])
        .map(u => String(u || "").trim()).filter(Boolean)])], [items]);

    const activeColumns = useMemo(() => INVENTORY_COLUMNS.filter(column =>
        visibleColumns.includes(column.key) && (!column.price || canSee(column.price))
    ), [visibleColumns, canSee]);

    const exportInventory = () => {
        const headers = activeColumns.map(column => column.label);
        const rows = filteredItems.map(item => Object.fromEntries(activeColumns.map(column => [
            column.label,
            column.exportValue ? column.exportValue(item, branches) : column.value(item, branches),
        ])));
        const ws = XLSX.utils.json_to_sheet(rows, { header: headers });
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "المخزن");
        XLSX.writeFile(wb, "تصدير_المخزن_الموحد.xlsx");
    };

    if (authLoading) {
        return <div className="min-h-screen flex items-center justify-center" dir="rtl"><Loader2 className="animate-spin text-rose-500" size={36} /></div>;
    }

    if (!isAuthorized) {
        return <div className="min-h-screen flex items-center justify-center p-6" dir="rtl"><div className="glass-card rounded-2xl p-8 text-center"><ShieldAlert className="mx-auto mb-3 text-rose-500" size={36} /><h1 className="text-xl font-bold">هذه الشاشة مخصصة للمالك والمدير</h1></div></div>;
    }

    return (
        <div className="min-h-screen p-5 md:p-8 space-y-6 font-ibm" dir="rtl">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl md:text-3xl font-display font-bold flex items-center gap-3"><Package className="text-rose-500" /> المخزن الموحد</h1>
                    <p className="text-muted-foreground mt-2">مخزون كل فرع بوحدة التعبئة، مع أسعار التعبئة والتحويلات.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button onClick={() => setActiveTab("list")} aria-pressed={activeTab === "list"} className={tabCls(activeTab === "list")}><List size={16} />المواد</button>
                    {canAdd && <button onClick={() => setAdding(true)} className="px-4 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 font-bold flex items-center gap-1.5"><Plus size={16} /> إضافة مادة</button>}
                    {canImport && <button onClick={() => setActiveTab("import")} aria-pressed={activeTab === "import"} className={tabCls(activeTab === "import")}><FileUp size={16} />استيراد وتحديث</button>}
                    {canSummary && <button onClick={() => setActiveTab("summary")} aria-pressed={activeTab === "summary"} className={tabCls(activeTab === "summary")}><ChartPie size={16} />الملخص المخزني</button>}
                    {canOrders && <button onClick={() => setActiveTab("orders")} aria-pressed={activeTab === "orders"} className={tabCls(activeTab === "orders")}><Truck size={16} />طلب البضاعة</button>}
                </div>
            </div>

            {activeTab === "summary" && canSummary ? <InventorySummary branches={branches} />
            : activeTab === "orders" && canOrders ? <PurchaseOrders branches={branches} />
            : (activeTab === "list" || !canImport) && pickingColumns ? <ColumnsScreen columns={INVENTORY_COLUMNS.filter(c => !c.price || canSee(c.price))} visible={visibleColumns}
                onChange={setVisibleColumns} onDefault={() => setVisibleColumns(defaultVisibleColumnKeys(priceFields))} />
            : activeTab === "list" || !canImport ? <>
                {(editing || adding) && <ItemEditor item={adding ? null : editing} units={unitOptions} priceFields={priceFields} branches={branches}
                    branchId={(allBranches && selectedBranch) || employeeBranchId || ""} canPickBranch={allBranches} canDelete={canDelete} existing={items}
                    onClose={() => { setEditing(null); setAdding(false); }} onSaved={() => { setEditing(null); setAdding(false); fetchInventory(); }} onRefresh={fetchInventory} />}
                {!loading && counts.materials > 0 && counts.withStock === 0 && (
                    <div className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm text-blue-200">
                        كل المواد رصيدها صفر: الأرصدة لم تُدخل بعد. تُدخل مرة واحدة عند الجرد (ساعة الصفر) من «استيراد وتحديث» (زر «الكميات بس»)، وبعدها يظهر النافد والمنخفض الحقيقي.
                    </div>
                )}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <StatTile icon={<Package size={18} />} tone="text-rose-400 bg-rose-500/10" title="المواد" value={counts.materials.toLocaleString("en-US")} hint={`منها ${counts.withStock.toLocaleString("en-US")} لها رصيد`} />
                    <StatTile icon={<ShieldAlert size={18} />} tone="text-amber-400 bg-amber-500/10" valueClass="text-amber-400" title="منخفضة عن الحد الأدنى" value={counts.low.toLocaleString("en-US")} hint={`ونافدة (صفر): ${counts.out.toLocaleString("en-US")}`} />
                    {canSee("purchase_price") && <StatTile title="قيمة الرصيد بسعر الشراء" value={formatPurchaseSums(items.filter(i => !hasNoStock(i)).map(i => ({ amount: Number(i.quantity || 0) * Number(i.purchase_price || 0), currency: i.purchase_currency })))} />}
                    <StatTile title="خدمات وأجور" value={counts.services.toLocaleString("en-US")} hint="بدون رصيد، تُعرض منفصلة" />
                </div>
                <div className="flex flex-wrap gap-2">
                    {([["materials", `المواد (${counts.materials})`], ["services", `الخدمات والأجور (${counts.services})`], ["all", "الكل"]] as const).map(([k, label]) =>
                        <button key={k} onClick={() => setKind(k)} className={`px-4 py-2 rounded-xl border text-sm font-bold ${kind === k ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-muted-foreground"}`}>{label}</button>)}
                </div>
                <div className="glass-card rounded-2xl p-4 space-y-3">
                    {/* The filters (owner, 2026-12-21): the search on its own line, then the store, group, company and the
                        count bounds on one line, on a phone too (smaller there). Group and company are lists
                        with a search box; the store is the sidebar's branch, so changing one changes the other. */}
                    <div className="relative"><Search size={17} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" /><input value={search} onChange={e => setSearch(e.target.value)} className="input-field w-full pr-10" placeholder="بحث بالاسم أو الكود..." aria-label="بحث بالاسم أو الكود" /></div>
                    <div className={`grid gap-1.5 md:gap-2 ${allBranches
                        ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_2.75rem_2.75rem] md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,0.8fr)]"
                        : "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem_2.75rem] md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,0.8fr)]"}`}>
                        {allBranches && <Combobox label="المخزن" searchable={false} value={selectedBranch}
                            onChange={v => setSelectedBranch(v)} options={[{ value: "", label: "الكل" }, ...branches.map(b => ({ value: b.id, label: branchLabel(b.name) }))]} />}
                        <Combobox label="المجموعة" value={groupF ?? "*"} onChange={v => setUrlQuery({ g: v === "*" ? null : v }, { replace: true })}
                            options={facetOptions(facets.groups, facets.total, "بدون مجموعة")} />
                        <Combobox label="الشركة" value={supplierF ?? "*"} onChange={v => setUrlQuery({ s: v === "*" ? null : v }, { replace: true })}
                            options={facetOptions(facets.suppliers, facets.total, "بدون شركة")} />
                        <label className="min-w-0 text-[11px] md:text-xs text-muted-foreground"><span className="block mb-1 truncate"><span className="hidden md:inline">العدد </span>أصغر من</span>
                            <input inputMode="decimal" dir="ltr" value={ltF ?? ""} onChange={e => setUrlQuery({ lt: e.target.value.trim() || null }, { replace: true })} aria-label="العدد أصغر من" className="input-field w-full text-xs md:text-sm px-2 md:px-3" placeholder="—" /></label>
                        <label className="min-w-0 text-[11px] md:text-xs text-muted-foreground"><span className="block mb-1 truncate"><span className="hidden md:inline">العدد </span>أكبر من</span>
                            <input inputMode="decimal" dir="ltr" value={gtF ?? ""} onChange={e => setUrlQuery({ gt: e.target.value.trim() || null }, { replace: true })} aria-label="العدد أكبر من" className="input-field w-full text-xs md:text-sm px-2 md:px-3" placeholder="—" /></label>
                    </div>
                    <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                        <button onClick={() => setOnlyLow(v => !v)} className={`px-4 py-2 rounded-xl border font-bold text-sm ${onlyLow ? "border-amber-500/40 bg-amber-500/10 text-amber-300" : "border-border"}`}>المنخفض والنافد</button>
                        {(groupF != null || supplierF != null || lt != null || gt != null) && <button onClick={() => setUrlQuery({ g: null, s: null, lt: null, gt: null }, { replace: true })} className="px-4 py-2 rounded-xl border border-border text-sm font-bold text-rose-400">مسح الفلاتر</button>}
                        <span className="ms-auto" />
                        <button onClick={fetchInventory} className="p-2.5 rounded-xl border border-border flex items-center justify-center gap-2 font-bold text-sm" title="تحديث القائمة"><RefreshCw size={16} /><span className="md:hidden">تحديث</span></button>
                        <button onClick={() => setUrlQuery({ cols: "1" })} className="px-4 py-2 rounded-xl border border-border font-bold text-sm flex items-center gap-1.5"><Columns3 size={16} />الأعمدة</button>
                        <button onClick={exportInventory} className="px-4 py-2 rounded-xl border border-emerald-500/30 text-emerald-400 font-bold text-sm"><Download size={16} className="inline ml-2" />تصدير</button>
                    </div>
                </div>
                <div className="glass-card rounded-2xl border border-border overflow-auto">
                    <table className="w-full min-w-[900px] text-sm text-right">
                        <thead className="bg-muted/50 text-muted-foreground"><tr>{activeColumns.map(column => <th key={column.key} className="p-3 whitespace-nowrap">{column.label}</th>)}{canEdit && <th className="p-3 w-12" aria-label="تعديل" />}</tr></thead>
                        <tbody>
                            {loading ? <tr><td colSpan={activeColumns.length} className="p-12 text-center"><Loader2 className="animate-spin inline ml-2" />جارٍ تحميل المخزن...</td></tr>
                                : filteredItems.length === 0 ? <tr><td colSpan={activeColumns.length} className="p-12 text-center text-muted-foreground">لا توجد مواد مطابقة.</td></tr>
                                    : filteredItems.slice(0, shown).map(item => {
                                        const state = stockState(item);
                                        const stockCls = state === "out" ? "text-rose-400" : state === "low" ? "text-amber-400" : state === "service" ? "text-muted-foreground" : "text-emerald-400";
                                        return <tr key={item.id} className="border-t border-border/70 hover:bg-muted/30">
                                            {activeColumns.map(column => <td key={column.key} className={`p-3 ${column.key === "code" ? "font-mono" : ""} ${column.key === "name" ? "font-bold" : ""} ${column.key === "stock" ? `font-bold ${stockCls}` : ""}`}>{column.key === "stock" && state === "service" ? "خدمة" : column.key === "stock" && state === "out" ? (Number(item.quantity || 0) < 0 ? <>نافد <span dir="ltr">({column.value(item, branches)})</span></> : "نافد") : column.value(item, branches)}</td>)}
                                            {canEdit && <td className="p-2"><button onClick={() => setEditing(item)} title="تعديل المادة" aria-label={`تعديل ${item.name}`} className="p-2 rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-muted"><Pencil size={15} /></button></td>}
                                        </tr>;
                                    })}
                        </tbody>
                    </table>
                </div>
                {!loading && <ListTotals t={totals} seeBuy={canSee("purchase_price")} seeSell={canSee("sell_price")} />}
                {!loading && filteredItems.length > shown && (
                    <div className="flex items-center justify-center gap-3 text-sm text-muted-foreground">
                        <span>معروض {shown.toLocaleString("en-US")} من {filteredItems.length.toLocaleString("en-US")}</span>
                        <button onClick={() => setShown(n => n + PAGE_ROWS * 2)} className="px-4 py-2 rounded-xl border border-border font-bold text-foreground hover:bg-muted">عرض المزيد</button>
                    </div>
                )}
            </> : <MurabbaImport branches={branches.filter(b => allBranches || b.id === employeeBranchId)}
                defaultBranch={(allBranches && selectedBranch) || employeeBranchId || ""} onApplied={fetchInventory} canPrices={canImportPrices} />}
        </div>
    );
}

/** Picking the columns: its own screen (?cols=1) with «رجوع»; the choice is kept for this account. */
function ColumnsScreen({ columns, visible, onChange, onDefault }: { columns: InventoryColumn[]; visible: string[]; onChange: (v: string[]) => void; onDefault: () => void }) {
    const back = () => setUrlQuery({ cols: null });
    const toggle = (k: string) => onChange(visible.includes(k) ? visible.filter(x => x !== k) : [...visible, k]);
    return <section className="space-y-4">
        <div className="glass-card rounded-2xl p-3 md:p-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={back} className="px-3.5 py-2 rounded-xl bg-rose-600 text-white font-bold text-sm flex items-center gap-1.5 shadow-sm"><ArrowRight size={16} /> رجوع</button>
            <h2 className="font-bold">الأعمدة الظاهرة</h2>
            <span className="text-xs text-muted-foreground">{visible.filter(k => columns.some(c => c.key === k)).length} من {columns.length}. ينحفظ اختيارك لحسابك.</span>
            <button type="button" onClick={onDefault} className="ms-auto text-sm font-bold text-rose-400">إعادة الافتراضي</button>
        </div>
        <div className="glass-card rounded-2xl p-4 flex flex-wrap gap-2">
            {columns.map(c => {
                const on = visible.includes(c.key);
                return <button key={c.key} type="button" aria-pressed={on} onClick={() => toggle(c.key)}
                    className={`px-3 py-2 rounded-xl border text-sm font-bold transition ${on ? "bg-rose-600 text-white border-rose-600" : "bg-card border-border hover:border-rose-500/50"}`}>
                    {c.label}{c.price && <span className={`ms-1.5 text-[10px] ${on ? "text-white/80" : "text-amber-400"}`}>سعر</span>}</button>;
            })}
        </div>
    </section>;
}

type Sums = { buy: number; sell: number; n: number };
const money = (n: number) => Math.round(n).toLocaleString("en-US");
const usdMoney = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
/** Under the list: how many items, and for those with stock the purchase and selling sums and the profit,
 *  by purchase currency (dinars and dollars never added together). */
function ListTotals({ t, seeBuy, seeSell }: { t: { items: number; iqd: Sums; usd: Sums }; seeBuy: boolean; seeSell: boolean }) {
    const pct = (b: Sums) => b.buy > 0 ? `${Math.round((1000 * (b.sell - b.buy)) / b.buy) / 10}%` : "—";
    const row = (title: string, b: Sums, usd: boolean) => b.n === 0 ? null :
        <div className="rounded-xl border border-border p-3 space-y-1.5">
            <div className="text-xs font-bold text-muted-foreground">{title} <span className="font-normal">({b.n.toLocaleString("en-US")} مادة بيها رصيد)</span></div>
            <dl className="grid grid-cols-3 gap-2 text-sm">
                {seeBuy && <div><dt className="text-[11px] text-muted-foreground">مجموع الشراء</dt><dd className={`font-bold tabular-nums ${usd ? "text-sky-500" : ""}`}><span dir="ltr">{usd ? usdMoney(b.buy) : money(b.buy)}</span>{usd ? "" : " د.ع"}</dd></div>}
                {seeSell && <div><dt className="text-[11px] text-muted-foreground">مجموع البيع</dt><dd className="font-bold tabular-nums"><span dir="ltr">{money(b.sell)}</span> د.ع</dd></div>}
                {seeBuy && seeSell && <div><dt className="text-[11px] text-muted-foreground">نسبة الربح</dt><dd className="font-bold tabular-nums"><span dir="ltr">{usd ? "—" : pct(b)}</span></dd>
                    {usd && <dd className="text-[10px] text-muted-foreground">الشراء بالدولار والبيع بالدينار</dd>}</div>}
            </dl>
        </div>;
    return <div className="glass-card rounded-2xl p-4 space-y-3">
        <div className="text-sm font-bold">عدد المواد: <span className="tabular-nums">{t.items.toLocaleString("en-US")}</span></div>
        {(seeBuy || seeSell) && <div className="grid md:grid-cols-2 gap-3">
            {row("الشراء بالدينار", t.iqd, false)}
            {row("الشراء بالدولار", t.usd, true)}
        </div>}
    </div>;
}
