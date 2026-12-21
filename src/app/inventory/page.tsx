"use client";

import { useBranchFilter } from "@/lib/useBranchFilter";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { ChartPie, Download, FileUp, List, Loader2, Package, Pencil, Plus, RefreshCw, Search, ShieldAlert } from "lucide-react";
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
import { ItemEditor } from "./ItemEditor";
import { InventorySummary } from "./InventorySummary";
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

const INVENTORY_COLUMNS: InventoryColumn[] = [
    { key: "branch", label: "الفرع", defaultVisible: true, value: (item, branches) => item.branches?.name || branches.find(b => b.id === item.branch_id)?.name || "—" },
    { key: "code", label: "ت / كود المادة", defaultVisible: true, value: item => item.murabba_id || item.item_code || "—" },
    { key: "name", label: "إسم المادة", defaultVisible: true, value: item => <><b>{item.name}</b><div className="text-xs text-muted-foreground">{item.supplier || ""}</div></>, exportValue: item => item.name },
    { key: "category", label: "المجموعة", defaultVisible: true, value: item => item.category || "—" },
    { key: "stock", label: "موجود المخزن", defaultVisible: true, value: item => formatInventoryStock(item) },
    { key: "quantity", label: "العدد", value: item => Number(item.quantity || 0).toLocaleString("en-US") },
    { key: "count1", label: "عدد1", value: item => item.unit1 ? Number(item.quantity) / stockUnitsPerPackage(item, item.unit1) : "—" },
    { key: "count2", label: "عدد2", value: item => item.unit2 ? Number(item.quantity) / stockUnitsPerPackage(item, item.unit2) : "—" },
    { key: "count3", label: "عدد3", value: item => item.unit3 ? Number(item.quantity) / stockUnitsPerPackage(item, item.unit3) : "—" },
    { key: "unit", label: "التعبئة", defaultVisible: true, value: item => item.base_unit || item.unit1 || "قطعة" },
    { key: "unit1", label: "تعبئة 1", value: item => item.unit1 || "—" },
    { key: "unit2", label: "تعبئة 2", value: item => item.unit2 || "—" },
    { key: "unit3", label: "تعبئة 3", value: item => item.unit3 || "—" },
    { key: "units_per1", label: "عدد تعبئة 1", value: item => item.unit1_to_unit2 ?? "—" },
    { key: "units_per2", label: "عدد تعبئة 2", value: item => item.unit2_to_unit3 ?? "—" },
    { key: "sell_price", label: "سعر العام", price: "sell_price", defaultVisible: true, value: item => formatMoney(item.sell_price) },
    { key: "purchase_price", label: "سعر الشراء", price: "purchase_price", value: item => formatPurchase(item.purchase_price, item.purchase_currency) },
    { key: "special_price", label: "سعر الخاص", price: "special_price", value: item => formatMoney(item.special_price) },
    { key: "wholesale", label: "سعر الجملة", price: "price_wholesale", value: item => formatMoney(item.price_wholesale) },
    { key: "price_unit1", label: "سعر التعبئة 1", price: "price_unit1", value: item => formatMoney(item.price_unit1) },
    { key: "price_unit2", label: "سعر التعبئة 2", price: "price_unit2", value: item => formatMoney(item.price_unit2) },
    { key: "price_unit3", label: "سعر التعبئة 3", price: "price_unit3", value: item => formatMoney(item.price_unit3) },
    { key: "last_purchase", label: "آخر شراء", price: "last_purchase_price", value: item => formatPurchase(item.last_purchase_price, item.purchase_currency) },
    { key: "minimum", label: "الحد الأدنى", defaultVisible: true, value: item => hasNoStock(item) ? "—" : Number(item.min_quantity ?? 5).toLocaleString("en-US") },
    { key: "supplier", label: "الشركة", value: item => item.supplier || "—" },
    { key: "store", label: "المخزن", defaultVisible: true, value: item => item.store || "—" },
    { key: "location", label: "الموقع", value: item => item.location || "—" },
    { key: "notes", label: "ملاحظات", value: item => item.notes || "—" },
    { key: "added", label: "تاريخ الإضافة", value: item => item.created_at ? new Date(item.created_at).toLocaleDateString("en-GB") : "—" },
];
// Labour and services (no stock) are told apart by item_kind «service» or by isServiceItem (src/lib/inventory.ts).
// A material is «منخفض» only when some stock is left at or under its minimum; zero is «نافد».
const stockState = (item: InventoryRow): "service" | "out" | "low" | "ok" => {
    if (hasNoStock(item)) return "service";
    const q = Number(item.quantity || 0);
    if (q <= 0) return "out";
    return q <= (item.min_quantity ?? 5) ? "low" : "ok";
};
const PAGE_ROWS = 100;

const priceColumnKeys = INVENTORY_COLUMNS.filter(column => column.price).map(column => column.key);
const defaultVisibleColumnKeys = (prices: Set<string>) => INVENTORY_COLUMNS
    .filter(column => column.defaultVisible && (!column.price || prices.has(column.price))).map(column => column.key);
// The stock fields every account reads; each price column is added only when the account may see it.
const BASE_FIELDS = "id,branch_id,item_code,murabba_id,name,category,quantity,min_quantity,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,supplier,store,location,notes,created_at,purchase_currency";

/** The page's tab buttons: one size and shape, the chosen one filled. */
const tabCls = (on: boolean) => `px-4 py-2 rounded-xl border font-bold flex items-center gap-2 transition ${on ? "bg-rose-600 text-white border-rose-500 shadow-sm" : "bg-card border-border hover:border-rose-500/40"}`;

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
    const canAdd = can("inventory.add"), canDelete = can("inventory.delete");
    const canImport = can("inventory.import") && can("inventory.price_sell") && can("inventory.price_purchase");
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
    // «الملخص المخزني» (summary): Owner and Admin only. «استيراد وتحديث» (?tab=import) keeps its own step in the address.
    // The tab is kept in the address (?tab=import / ?tab=summary), so a reload or the back button returns to it.
    const query = useUrlQuery();
    const tabParam = query.get("tab");
    const activeTab: "list" | "import" | "summary" = tabParam === "import" || tabParam === "summary" ? tabParam : "list";
    const setActiveTab = (t: "list" | "import" | "summary") =>
        setUrlQuery({ tab: t === "list" ? null : t }, { drop: ["card", "cat", "brand", "sbranch", "days", "sub", "view", "step", "pt"] });
    const [visibleColumns, setVisibleColumns] = useState<string[]>([]);
    const [columnsReady, setColumnsReady] = useState(false);
    const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);

    // The saved column list, or the default one. Decided only once the permissions have arrived
    // (they load a moment after the account), or the default would be saved without the prices.
    // v2: lists saved before that fix were missing the selling price, so everyone starts again once.
    useEffect(() => {
        if (!employeeId || (!isAdmin && !permissionsReady)) return;
        const key = `inventoryColumns:v2:${employeeId}`;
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
        try { localStorage.setItem(`inventoryColumns:v2:${employeeId}`, JSON.stringify(visibleColumns)); } catch {}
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
        const matches = matchesWords(words, item.name, item.item_code, item.murabba_id, item.category, item.supplier, item.store, item.branches?.name);
        const state = stockState(item);
        const kindOk = kind === "all" || (kind === "services" ? state === "service" : state !== "service");
        return matches && kindOk && (!onlyLow || state === "low" || state === "out");
    }), [items, words, onlyLow, kind]);
    const counts = useMemo(() => {
        const c = { materials: 0, services: 0, low: 0, out: 0, withStock: 0 };
        items.forEach(i => { const st = stockState(i); if (st === "service") c.services++; else { c.materials++; if (st === "low") c.low++; if (st === "out") c.out++; else c.withStock++; } });
        return c;
    }, [items]);
    // Back to the first page whenever the list changes.
    const listKey = `${search}|${onlyLow}|${kind}|${selectedBranch}`;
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
                    {isAdmin && <button onClick={() => setActiveTab("summary")} aria-pressed={activeTab === "summary"} className={tabCls(activeTab === "summary")}><ChartPie size={16} />الملخص المخزني</button>}
                </div>
            </div>

            {activeTab === "summary" && isAdmin ? <InventorySummary branches={branches} /> : activeTab === "list" || !canImport ? <>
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
                <div className="glass-card rounded-2xl p-4 grid grid-cols-2 md:flex md:flex-row gap-3 relative z-20">
                    <div className="relative flex-1 col-span-2"><Search size={17} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" /><input value={search} onChange={e => setSearch(e.target.value)} className="input-field w-full pr-10" placeholder="بحث بالاسم أو رقم المادة أو الشركة..." /></div>
                    {allBranches && <select value={selectedBranch} onChange={e => setSelectedBranch(e.target.value)} className="input-field col-span-2 md:w-56"><option value="">كل الفروع</option>{branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select>}
                    <button onClick={() => setOnlyLow(v => !v)} className={`px-4 py-2 rounded-xl border font-bold ${onlyLow ? "border-amber-500/40 bg-amber-500/10 text-amber-300" : "border-border"}`}>المنخفض والنافد</button>
                    <button onClick={fetchInventory} className="p-2.5 rounded-xl border border-border flex items-center justify-center gap-2 font-bold" title="تحديث القائمة"><RefreshCw size={18} /><span className="md:hidden">تحديث</span></button>
                    <div className="relative">
                        <button onClick={() => setColumnsMenuOpen(value => !value)} className="w-full h-full px-4 py-2 rounded-xl border border-border font-bold">اختيار الأعمدة</button>
                        {/* Above the table (the bar is z-20), and on a phone it opens towards the screen, not off its edge. */}
                        {columnsMenuOpen && <div className="absolute z-30 right-0 md:right-auto md:left-0 top-full mt-2 w-72 max-w-[calc(100vw-2.5rem)] max-h-[60vh] overflow-auto rounded-xl border border-border bg-card p-3 shadow-2xl">
                            <div className="flex justify-between items-center mb-2"><span className="font-bold text-sm">الأعمدة الظاهرة</span><button onClick={() => setVisibleColumns(defaultVisibleColumnKeys(priceFields))} className="text-xs text-rose-400">إعادة الافتراضي</button></div>
                            {INVENTORY_COLUMNS.filter(column => !column.price || canSee(column.price)).map(column => <label key={column.key} className="flex items-center gap-2 py-1.5 text-sm">
                                <input type="checkbox" checked={visibleColumns.includes(column.key)} onChange={event => setVisibleColumns(current => event.target.checked ? [...new Set([...current, column.key])] : current.filter(key => key !== column.key))} />
                                <span>{column.label}</span>{column.price && <span className="text-xs text-amber-400">سعر</span>}
                            </label>)}
                            <button onClick={() => setColumnsMenuOpen(false)} className="sticky bottom-0 mt-2 w-full py-2 rounded-lg bg-rose-600 text-white text-sm font-bold">تم</button>
                        </div>}
                    </div>
                    <button onClick={exportInventory} className="px-4 py-2 rounded-xl border border-emerald-500/30 text-emerald-400 font-bold"><Download size={16} className="inline ml-2" />تصدير</button>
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
                {!loading && filteredItems.length > shown && (
                    <div className="flex items-center justify-center gap-3 text-sm text-muted-foreground">
                        <span>معروض {shown.toLocaleString("en-US")} من {filteredItems.length.toLocaleString("en-US")}</span>
                        <button onClick={() => setShown(n => n + PAGE_ROWS * 2)} className="px-4 py-2 rounded-xl border border-border font-bold text-foreground hover:bg-muted">عرض المزيد</button>
                    </div>
                )}
            </> : <MurabbaImport branches={branches.filter(b => allBranches || b.id === employeeBranchId)}
                defaultBranch={(allBranches && selectedBranch) || employeeBranchId || ""} onApplied={fetchInventory} />}
        </div>
    );
}
