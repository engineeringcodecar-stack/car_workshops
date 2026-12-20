"use client";

import { useBranchFilter } from "@/lib/useBranchFilter";
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { issueLabel, parseInventorySheet, type ImportIssue, type ImportMode, type ParsedRow } from "@/lib/inventoryImport";
import { AlertTriangle, Boxes, ClipboardCheck, Download, FileUp, Loader2, Package, Pencil, Plus, RefreshCw, Search, ShieldAlert, ShoppingCart, Snowflake, TrendingUp, Upload } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import {
    formatInventoryStock, INVENTORY_UNITS, normalizeInventoryHeader,
    stockUnitsPerPackage,
    isServiceItem,
} from "@/lib/inventory";
import { StatTile } from "@/components/shared/StatTile";
import { ItemEditor } from "./ItemEditor";
import { ALL_PRICE_FIELDS, formatPurchase, formatPurchaseSums, importedPurchaseCurrency, type InventoryPriceField } from "@/lib/inventoryPrices";
import { priceColumnsFor } from "@/lib/permissions";
import { useCan } from "@/lib/useCan";
import { matchesWords, searchWords } from "@/lib/textMatch";
import { CategoryChips, ItemCards, StatusTiles, type Category, type StockStatus } from "./StockOverview";
import { ItemDetails } from "./ItemDetails";
import { PurchasePlan, type BuyRow } from "./PurchasePlan";
import { ItemAlertsPanel, StockCount, type AlertRow, type CountRow } from "./AlertsAndCount";
import { ALERT_ORDER, ALERTS, decide, itemAlerts, normName, type BuyPlan, type ItemAlert } from "./itemRules";
import { BranchPicker, formatCount, InsightPanels, PeriodPicker, Section, type InsightRow } from "./StockInsights";
import { StagnantPlan, type StagnantRow, ACTIONS as STAGNANT_ACTIONS } from "./StagnantPlan";

type Branch = { id: string; name: string };
type InventoryRow = {
    id: string; branch_id: string; item_code: string; murabba_id: string | null; name: string;
    category: string | null; quantity: number; min_quantity: number | null; purchase_price: number | null; purchase_currency?: string | null;
    sell_price: number; special_price: number | null; price_wholesale: number | null; last_purchase_price: number | null;
    base_unit: string | null; unit1: string | null; unit2: string | null; unit3: string | null;
    unit1_to_unit2: number | null; unit2_to_unit3: number | null; price_unit1: number | null;
    price_unit2: number | null; price_unit3: number | null; supplier: string | null; store: string | null;
    location: string | null; notes: string | null; created_at: string | null; branches?: { name: string } | null;
    main_category_id?: string | null;
};
type InventoryColumn = { key: string; label: string; price?: InventoryPriceField; defaultVisible?: boolean; value: (item: InventoryRow, branches: Branch[]) => ReactNode; exportValue?: (item: InventoryRow, branches: Branch[]) => unknown };
/** skipped: the file's rows left out (header row first, the reason in a last column), to download, fix and import again. */
type Preview = { mode: ImportMode; fileName: string; sheetName: string; rows: ParsedRow[]; rejected: ImportIssue[]; warned: ImportIssue[]; summary: string[]; skipped: unknown[][] };
/** What the last import did, kept on screen with every row that had a note. */
type ImportReport = Omit<Preview, "rows" | "mode"> & { inserted: number; updated: number };

const MODE_LABEL: Record<ImportMode, string> = {
    full: "تحميل/تحديث المخزن الكامل",
    new: "مواد جديدة",
    quantities: "تحديث الكميات",
    prices: "تحديث الأسعار",
};

const INVENTORY_HEADERS = [
    "آخر شراء", "سعر التعئبة 3", "سعر التعئبة 2", "عدد3", "تاريخ الاضافة", "عدد تعبئة 2", "عدد تعبئة 1",
    "الحد الأدنى", "الشركة", "تعبئة3", "تعبئة2", "تعبئة1", "التعبئة", "موجود المخزن", "المجموعة",
    "المخزن", "سعر الجملة", "عدد2", "عدد1", "سعر الشراء", "سعر العام", "العدد", "إسم المادة", "ت", "الفرع",
];
const NEW_ITEM_HEADERS = [
    ...INVENTORY_HEADERS.slice(0, 16), "سعر الخاص", "سعر التعبئة 1", "سعر الجملة", "عدد2", "عدد1", "الموقع",
    "سعر الشراء", "سعر العام", "العدد", "إسم المادة", "ت", "الفرع",
];
const QUANTITY_HEADERS = ["المخزن", "العدد", "إسم المادة", "ت", "الفرع"];
const PRICE_HEADERS = ["آخر شراء", "سعر التعئبة 3", "سعر التعئبة 2", "سعر الخاص", "سعر الجملة", "سعر الشراء", "سعر العام", "إسم المادة", "ت", "الفرع", "سعر التعبئة 1"];
const TEMPLATE_GUIDE = [
    ["تمبلت المخزن الموحد — هندسة السيارات"],
    ["كل سطر مادة واحدة في فرع واحد. المفتاح هو (الفرع، ت)."],
    ["العدد والأسعار والحد الأدنى بوحدة التعبئة المحددة في العمود (التعبئة)."],
    ["للرصيد الدقيق: عند غياب العدد، يستخرج النظام الكمية من عدد3 ثم عدد2 ثم عدد1."],
    ["تحديث الكميات: العدد الجديد يحل محل الرصيد القديم."],
    ["تحديث الأسعار: الخلية الفارغة تترك السعر الحالي كما هو."],
    ["تعبئة1 هي الوحدة الكبرى، ثم تعبئة2، ثم تعبئة3؛ عوامل التحويل تعبئة1 إلى 2 وتعبئة2 إلى 3."],
    ["أسماء التعبئات حرة (تك، صيانة، كارتون…): تُقبل كما هي. ورقة «القوائم» اقتراحات فقط."],
    ["سطر فيه تعبئة2 أو تعبئة3 وتعبئة1 فارغة يُستورد بتنبيه، وتُنقل تعبئاته مكاناً للأعلى حتى تصحّحه."],
    ["إذا لم يُدخل سعر تعبئة فرعية، يحسبه النظام من سعر التعبئة الأساسية وعامل التحويل؛ يمكن إدخال سعر مستقل للتعبئة 1/2/3 لتجاوز الحساب."],
    ["تُقرأ الأعمدة من عناوينها العربية؛ يمكن حذف الأعمدة المحسوبة قبل الاستيراد."],
];

function buildTemplate(branches: Branch[], units: string[]) {
    const wb = XLSX.utils.book_new();
    const add = (name: string, headers: string[]) => {
        const ws = XLSX.utils.aoa_to_sheet([headers]);
        ws["!cols"] = headers.map(h => ({ wch: Math.max(12, Math.min(28, h.length + 4)) }));
        XLSX.utils.book_append_sheet(wb, ws, name);
    };
    const guide = XLSX.utils.aoa_to_sheet(TEMPLATE_GUIDE);
    guide["!cols"] = [{ wch: 110 }];
    XLSX.utils.book_append_sheet(wb, guide, "الدليل");
    add("المخزن", INVENTORY_HEADERS);
    add("مواد جديدة", NEW_ITEM_HEADERS);
    add("تحديث الكميات", QUANTITY_HEADERS);
    add("تحديث الأسعار", PRICE_HEADERS);
    const lists = XLSX.utils.aoa_to_sheet([
        ["الفرع", "الوحدات"],
        ...branches.map((branch, index) => [branch.name, units[index] || ""]),
        ...units.slice(branches.length).map(unit => ["", unit]),
    ]);
    XLSX.utils.book_append_sheet(wb, lists, "القوائم");
    XLSX.writeFile(wb, "تمبلت_المخزن_الموحد.xlsx");
}

function modeForSheet(name: string): ImportMode | null {
    const normalized = normalizeInventoryHeader(name);
    if (normalized.includes("تحديثالكميات")) return "quantities";
    if (normalized.includes("تحديثالاسعار")) return "prices";
    if (normalized.includes("موادجديدة")) return "new";
    if (normalized.includes("المخزن")) return "full";
    return null;
}

/** The prices of a price-update row, named: «عام 25,000 • شراء $9». */
function previewPrices(row: Record<string, unknown>): string {
    const named: [string, string][] = [["sell_price", "عام"], ["price_unit1", "تعبئة1"], ["price_unit2", "تعبئة2"], ["price_unit3", "تعبئة3"], ["special_price", "خاص"], ["price_wholesale", "جملة"]];
    const parts = named.filter(([k]) => row[k] !== undefined && row[k] !== null).map(([k, label]) => `${label} ${Number(row[k]).toLocaleString("en-US")}`);
    if (row.purchase_price !== undefined && row.purchase_price !== null) {
        const amount = Number(row.purchase_price);
        parts.push(`شراء ${formatPurchase(amount, importedPurchaseCurrency(amount, row.purchase_currency))}`);
    }
    return parts.join(" • ");
}

function formatMoney(value: number | null | undefined) {
    return value === null || value === undefined ? "—" : `${Number(value).toLocaleString("en-US")} د.ع`;
}

function errorMessage(error: unknown): string {
    return error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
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
    { key: "minimum", label: "الحد الأدنى", defaultVisible: true, value: item => Number(item.min_quantity ?? 5).toLocaleString("en-US") },
    { key: "supplier", label: "الشركة", value: item => item.supplier || "—" },
    { key: "store", label: "المخزن", defaultVisible: true, value: item => item.store || "—" },
    { key: "location", label: "الموقع", value: item => item.location || "—" },
    { key: "notes", label: "ملاحظات", value: item => item.notes || "—" },
    { key: "added", label: "تاريخ الإضافة", value: item => item.created_at ? new Date(item.created_at).toLocaleDateString("en-GB") : "—" },
];
// Labour and services (no stock) are told apart by isServiceItem (src/lib/inventory.ts).
// A material is «منخفض» only when some stock is left at or under its minimum; zero is «نافد».
const stockState = (item: InventoryRow): "service" | "out" | "low" | "ok" => {
    if (isServiceItem(item)) return "service";
    const q = Number(item.quantity || 0);
    if (q <= 0) return "out";
    return q <= (item.min_quantity ?? 5) ? "low" : "ok";
};
const PAGE_ROWS = 100;
const DAY = 86_400_000;
/** Sales of an item in the chosen period, from inventory_sale_lines, in stock units (as item.quantity). */
/** n: sale lines (an item with lines but no known quantity still sold); profit only where the cost is known. */
type Stats = { qty: number; rev: number; last: string | null; n: number; profit: number; profitRev: number; usdRev: number };
/** One bucket of sales (a week, or a month before 120 days): stock units, money, cost (old system) or none (new). */
type SaleLine = { t: number; at: string; q: number; rev: number; cost: number | null; usd: number; cur: boolean };
/** As /api/inventory/sales sends it: [item, unit, bucket, qty, total, cost, totalUsd, last]. */
type RawSale = [string, string, string, number | null, number | null, number | null, number | null, string | null];
const NO_SALES: Stats = { qty: 0, rev: 0, last: null, n: 0, profit: 0, profitRev: 0, usdRev: 0 };
/** «كل الفروع»: one row per item (same «ت» in every branch), its stock added up; members = the branch rows. */
type ViewRow = InventoryRow & { members?: InventoryRow[] };
const itemKey = (i: InventoryRow) => String(i.murabba_id || i.item_code || i.name || "").trim();
function combineBranches(rows: InventoryRow[]): ViewRow[] {
    const groups = new Map<string, InventoryRow[]>();
    for (const r of rows) { const k = itemKey(r); const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]); }
    const out: ViewRow[] = [];
    for (const [k, g] of groups) {
        if (g.length === 1) { out.push(g[0]); continue; }
        const first = g[0];
        out.push({
            ...first, id: `all:${k}`, branch_id: "", branches: { name: `${g.length} فروع` },
            quantity: g.reduce((s, r) => s + Number(r.quantity || 0), 0),
            min_quantity: g.reduce((s, r) => s + Number(r.min_quantity ?? 5), 0),
            members: g,
        });
    }
    return out;
}
const unitOf = (i: InventoryRow) => i.base_unit || i.unit1 || "قطعة";
const codeOf = (i: InventoryRow) => String(i.murabba_id || i.item_code || "");
const days = (d: number) => d >= 365 ? "+سنة" : `${formatCount(Math.max(1, d))} يوم`;

const priceColumnKeys = INVENTORY_COLUMNS.filter(column => column.price).map(column => column.key);
const defaultVisibleColumnKeys = (prices: Set<string>) => INVENTORY_COLUMNS
    .filter(column => column.defaultVisible && (!column.price || prices.has(column.price))).map(column => column.key);
// The stock fields every account reads; each price column is added only when the account may see it.
const BASE_FIELDS = "id,branch_id,item_code,murabba_id,name,category,quantity,min_quantity,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,supplier,store,location,notes,created_at,purchase_currency,main_category_id";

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
    const [status, setStatus] = useState<StockStatus>("all");
    const [category, setCategory] = useState(""); // "" = every main category
    const [detailId, setDetailId] = useState<string | null>(null); // the item page open
    const [buyPlan, setBuyPlan] = useState<BuyPlan>({ coverDays: 30, growth: 0 });
    const [categories, setCategories] = useState<Category[]>([]);
    const [rawSales, setRawSales] = useState<RawSale[]>([]);
    const [salesAt, setSalesAt] = useState(0); // when the sales were read: «now» for the period
    const [ledgerStart, setLedgerStart] = useState<number | null>(null);
    const [period, setPeriod] = useState(90);
    // Which sections are open (each folds; remembered on this device). Open unless closed.
    const [open, setOpen] = useState<Record<string, boolean>>(() => {
        if (typeof window === "undefined") return {};
        try { const v = JSON.parse(localStorage.getItem("inventorySections") || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
    });
    useEffect(() => { try { localStorage.setItem("inventorySections", JSON.stringify(open)); } catch {} }, [open]);
    // The working lists (alerts, count) start closed; the rest open.
    const startsOpen = (k: string) => k !== "alerts" && k !== "count";
    const isOpen = (k: string) => open[k] ?? startsOpen(k);
    const toggle = (k: string) => setOpen(o => ({ ...o, [k]: !(o[k] ?? startsOpen(k)) }));
    const goTo = (k: string) => {
        setOpen(o => ({ ...o, [k]: true }));
        setTimeout(() => document.getElementById(`inventory-${k}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    };
    const listOpen = open.list !== false;
    const setListOpen = (v: boolean) => setOpen(o => (o.list !== false) === v ? o : { ...o, list: v });
    const [kind, setKind] = useState<"materials" | "services" | "all">("materials");
    const [shown, setShown] = useState(PAGE_ROWS);
    const [activeTab, setActiveTab] = useState<"list" | "import">("list");
    const [mode, setMode] = useState<ImportMode>("full");
    const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
    const [fileName, setFileName] = useState("");
    const [sheetName, setSheetName] = useState("");
    const [importBranch, setImportBranch] = useState("");
    const [preview, setPreview] = useState<Preview | null>(null);
    const [importing, setImporting] = useState(false);
    const [report, setReport] = useState<ImportReport | null>(null);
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
        if (!importBranch && employeeBranchId) setImportBranch(employeeBranchId);
    }, [employeeBranchId, importBranch]);

    const fetchInventory = useCallback(async () => {
        setLoading(true);
        try {
            const all: InventoryRow[] = [];
            const pageSize = 1000;
            for (let from = 0; from < 10000; from += pageSize) {
                const fields = [BASE_FIELDS, ...ALL_PRICE_FIELDS.filter(f => priceFields.has(f)), "branches(name)"].join(",");
                let query = supabase.from("inventory")
                    .select(fields)
                    .order("name").range(from, from + pageSize - 1);
                // Every branch at once for an account that sees them all (switching branch is then instant,
                // and the shortage list can say which other branch has an item); else its own branch.
                const branchFilter = allBranches ? "" : employeeBranchId;
                if (!allBranches && !branchFilter) break; // an account with no branch sees no stock
                if (branchFilter) query = query.eq("branch_id", branchFilter);
                const { data, error } = await query;
                if (error) throw error;
                all.push(...((data || []) as unknown as InventoryRow[]));
                if (!data || data.length < pageSize) break;
            }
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
    }, [priceFields, allBranches, employeeBranchId]);

    useEffect(() => {
        if (!isAuthorized) return;
        fetchBranches().catch(error => showError("تعذر تحميل الفروع", errorMessage(error)));
    }, [isAuthorized, fetchBranches]);

    // A year of sales per item (the old system's history, then the new ledger), from the server:
    // sales_history is for sales managers only, so /api/inventory/sales reads it within what this account may see.
    const fetchSales = useCallback(async () => {
        if (!allBranches && !employeeBranchId) return;
        try {
            const res = await fetch("/api/inventory/sales", { cache: "no-store" });
            const body = await res.json();
            if (!res.ok) throw new Error(body?.error || "تعذر قراءة المبيعات");
            setRawSales(Array.isArray(body.rows) ? body.rows : []);
            setLedgerStart(body.since ? new Date(body.since).getTime() : null);
            setSalesAt(Date.now());
        } catch {
            setRawSales([]); // only the sales figures go missing
        }
    }, [allBranches, employeeBranchId]);

    useEffect(() => {
        if (isAuthorized) fetchInventory();
    }, [isAuthorized, fetchInventory]);
    useEffect(() => {
        if (isAuthorized) void Promise.resolve().then(fetchSales);
    }, [isAuthorized, fetchSales]);
    useEffect(() => {
        if (!isAuthorized) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- product_categories is not in the generated types yet
        (supabase as any).from("product_categories").select("id,name,sort,is_service").order("sort").order("name")
            .then(({ data }: { data: Category[] | null }) => setCategories(data || []));
    }, [isAuthorized]);

    // The branch picked on screen; «كل الفروع» shows each item once with its stock added up.
    const combined = allBranches && !selectedBranch;
    const branchItems = useMemo(() => allBranches && selectedBranch ? items.filter(i => i.branch_id === selectedBranch) : items, [items, allBranches, selectedBranch]);
    const viewItems = useMemo<ViewRow[]>(() => combined ? combineBranches(branchItems) : branchItems, [combined, branchItems]);

    // The sales in stock units: a line sold by another packaging («لتر» of a carton) is converted;
    // an unknown packaging keeps its money and date but no quantity.
    const itemById = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
    const saleLines = useMemo(() => {
        const map = new Map<string, SaleLine[]>();
        for (const [id, unit, w, q, t, ci, tu, l] of rawSales) {
            const item = itemById.get(id);
            if (!item) continue;
            let qty = Number(q || 0);
            if (unit && unit !== "#") { try { qty *= stockUnitsPerPackage(item, unit); } catch { qty = 0; } }
            const line: SaleLine = { t: Date.parse(w), at: l || w, q: qty, rev: Number(t || 0), cost: ci === null || ci === undefined ? null : Number(ci), usd: Number(tu || 0), cur: unit === "#" };
            const list = map.get(id);
            if (list) list.push(line); else map.set(id, [line]);
        }
        return map;
    }, [rawSales, itemById]);
    // Sales in the period. Profit: the old system's cost of each sale, or today's purchase price for the new
    // ledger; dollar-bought items are left out (no exchange rate is stored), and so are sales with no cost.
    const periodStats = useMemo(() => {
        const since = salesAt - period * DAY;
        const m = new Map<string, Stats>();
        for (const [id, lines] of saleLines) {
            const item = itemById.get(id);
            const pp = item && item.purchase_currency !== "USD" ? Number(item.purchase_price || 0) : 0;
            const st: Stats = { ...NO_SALES };
            for (const l of lines) {
                if (l.t < since) continue;
                st.n++; st.qty += l.q; st.rev += l.rev;
                if (!st.last || l.at > st.last) st.last = l.at;
                if (l.usd) st.usdRev += l.usd;
                else if (l.cost) { st.profit += l.rev - l.cost; st.profitRev += l.rev; }
                else if (l.cur && pp > 0) { st.profit += l.rev - l.q * pp; st.profitRev += l.rev; }
                else if (l.cur && item?.purchase_currency === "USD") st.usdRev += l.rev;
            }
            if (st.n) m.set(id, st);
        }
        return m;
    }, [saleLines, salesAt, period, itemById]);
    const effDays = ledgerStart && salesAt ? Math.max(1, Math.min(period, (salesAt - ledgerStart) / DAY)) : period;
    const statsOf = useCallback((row: ViewRow): Stats => {
        if (!row.members) return periodStats.get(row.id) || NO_SALES;
        const t: Stats = { ...NO_SALES };
        for (const m of row.members) {
            const s = periodStats.get(m.id);
            if (!s) continue;
            t.qty += s.qty; t.rev += s.rev; t.n += s.n; t.profit += s.profit; t.profitRev += s.profitRev; t.usdRev += s.usdRev;
            if (s.last && (!t.last || s.last > t.last)) t.last = s.last;
        }
        return t;
    }, [periodStats]);
    /** In stock but no sale in the period. */
    const isStagnant = useCallback((row: ViewRow) => stockState(row) !== "service" && Number(row.quantity || 0) > 0 && !statsOf(row).n, [statsOf]);
    /** Days the stock lasts at the period's pace; null with no sales or no stock. */
    const coverOf = useCallback((row: ViewRow) => {
        const rate = statsOf(row).qty / effDays, q = Number(row.quantity || 0);
        return rate > 0 && q > 0 ? q / rate : null;
    }, [statsOf, effDays]);

    const words = useMemo(() => searchWords(search), [search]);
    const filteredItems = useMemo(() => viewItems.filter(item => {
        // Every word anywhere in the item, in any order («لكوي رصاصي»), one Arabic spelling.
        const matches = matchesWords(words, item.name, item.item_code, item.murabba_id, item.category, item.supplier, item.store, item.branches?.name);
        const state = stockState(item);
        const kindOk = kind === "all" || (kind === "services" ? state === "service" : state !== "service");
        const statusOk = status === "all" || (status === "stagnant" ? isStagnant(item) : state === status);
        const categoryOk = !category || item.main_category_id === category;
        return matches && kindOk && statusOk && categoryOk;
    }), [viewItems, words, kind, status, category, isStagnant]);
    const counts = useMemo(() => {
        const c = { materials: 0, services: 0, low: 0, out: 0, ok: 0, stagnant: 0, withStock: 0 };
        viewItems.forEach(i => {
            const st = stockState(i);
            if (st === "service") { c.services++; return; }
            c.materials++;
            if (st === "low") c.low++;
            if (st === "ok") c.ok++;
            if (st === "out") c.out++; else c.withStock++;
            if (isStagnant(i)) c.stagnant++;
        });
        return c;
    }, [viewItems, isStagnant]);
    // Per main category, for the chips: the items of the chosen kind, and how many are out.
    const categoryCounts = useMemo(() => {
        const m = new Map<string, { total: number; out: number }>();
        for (const i of viewItems) {
            const st = stockState(i);
            if (!i.main_category_id || (kind === "materials" && st === "service") || (kind === "services" && st !== "service")) continue;
            const c = m.get(i.main_category_id) || { total: 0, out: 0 };
            c.total++;
            if (st === "out") c.out++;
            m.set(i.main_category_id, c);
        }
        return m;
    }, [viewItems, kind]);
    const categoryName = useMemo(() => new Map(categories.map(c => [c.id, c.name])), [categories]);
    const branchName = useCallback((i: { branch_id: string; branches?: { name: string } | null }) => i.branches?.name || branches.find(b => b.id === i.branch_id)?.name || "", [branches]);
    // The same item in every branch, to say where else a missing item is.
    const byKey = useMemo(() => {
        const m = new Map<string, InventoryRow[]>();
        for (const i of items) { const k = itemKey(i); const g = m.get(k); if (g) g.push(i); else m.set(k, [i]); }
        return m;
    }, [items]);
    // The panels above the list.
    const insights = useMemo(() => {
        const materials = viewItems.filter(i => stockState(i) !== "service");
        const find = (i: InventoryRow) => i.id; // opens the item page
        const withStats = materials.map(i => ({ i, s: statsOf(i) }));
        const soldTop = withStats.filter(x => x.s.qty > 0).sort((a, b) => b.s.qty - a.s.qty).slice(0, 5);
        const sold: InsightRow[] = soldTop.map(({ i, s }) => ({
            key: i.id, name: i.name, find: find(i), value: `${formatCount(s.qty)} ${unitOf(i)}`, tone: "text-emerald-400", weight: s.qty / soldTop[0].s.qty,
            sub: canSee("sell_price") && s.rev ? `${formatCount(s.rev)} د.ع` : (i.main_category_id && categoryName.get(i.main_category_id)) || i.category || undefined,
        }));
        let profit: InsightRow[] | null = null, usdSold = 0;
        if (canSee("purchase_price")) {
            const rows: { i: InventoryRow; p: number; rev: number }[] = [];
            for (const { i, s } of withStats) {
                if (s.usdRev) usdSold++;
                if (s.profit > 0) rows.push({ i, p: s.profit, rev: s.profitRev });
            }
            const top = rows.sort((a, b) => b.p - a.p).slice(0, 5);
            profit = top.map(({ i, p, rev }) => ({
                key: i.id, name: i.name, find: find(i), value: `${formatCount(p)} د.ع`, tone: "text-amber-400", weight: p / top[0].p,
                sub: rev ? `هامش ${Math.round(p / rev * 100)}%` : undefined,
            }));
        }
        const cover: InsightRow[] = materials.map(i => ({ i, d: coverOf(i) })).filter((x): x is { i: ViewRow; d: number } => x.d !== null)
            .sort((a, b) => a.d - b.d).slice(0, 5).map(({ i, d }) => ({
                key: i.id, name: i.name, find: find(i), value: days(d), weight: Math.max(0.05, 1 - d / 30),
                tone: d < 7 ? "text-rose-400" : d < 14 ? "text-amber-400" : "text-emerald-400",
                sub: `الرصيد ${formatInventoryStock(i)}`,
            }));
        const stagnantRows = materials.filter(isStagnant);
        const value = (i: ViewRow) => (i.members || [i]).reduce((s, m) => s + (m.purchase_currency === "USD" ? 0 : Math.max(0, Number(m.quantity || 0)) * Number(m.purchase_price || 0)), 0);
        const prices = canSee("purchase_price");
        const stagnantTop = [...stagnantRows].sort((a, b) => prices ? value(b) - value(a) : Number(b.quantity) - Number(a.quantity)).slice(0, 5);
        const weigh = (i: ViewRow) => prices ? value(i) : Number(i.quantity || 0);
        const stagnant: InsightRow[] = stagnantTop.map(i => ({
            key: i.id, name: i.name, find: find(i), tone: "text-sky-400", weight: weigh(stagnantTop[0]) ? weigh(i) / weigh(stagnantTop[0]) : undefined,
            value: prices && value(i) ? `${formatCount(value(i))} د.ع` : String(formatInventoryStock(i)),
            sub: prices ? `الرصيد ${formatInventoryStock(i)}` : (i.main_category_id && categoryName.get(i.main_category_id)) || undefined,
        }));
        const stagnantValue = prices ? formatPurchaseSums(stagnantRows.flatMap(i => (i.members || [i]).map(m => ({ amount: Math.max(0, Number(m.quantity || 0)) * Number(m.purchase_price || 0), currency: m.purchase_currency })))) : null;
        return { sold, profit, cover, stagnant, stagnantCount: stagnantRows.length, stagnantValue, usdSold };
    }, [viewItems, statsOf, coverOf, isStagnant, canSee, categoryName]);

    // «الراكد وخطة التصريف»: per branch row (an action is taken in a branch), the most money first.
    const lastSaleAll = useMemo(() => {
        const m = new Map<string, string>();
        for (const [id, lines] of saleLines) m.set(id, lines.reduce((a, l) => l.at > a ? l.at : a, ""));
        return m;
    }, [saleLines]);
    const stagnantPlan = useMemo(() => {
        const money = canSee("purchase_price"), sell = canSee("sell_price");
        const since = salesAt - period * DAY;
        const rows: StagnantRow[] = [];
        let newCount = 0, stockValue = 0;
        const CONSUMABLE = /زيت|زيوت|فلتر|فلاتر|سوائل|سائل|بواجي|دهن|شحم|منظف/;
        for (const i of branchItems) {
            if (stockState(i) === "service") continue;
            const q = Number(i.quantity || 0);
            const pp = Number(i.purchase_price || 0), usd = i.purchase_currency === "USD";
            if (money && q > 0 && !usd) stockValue += q * pp;
            if (q <= 0 || periodStats.get(i.id)?.n) continue;
            const added = i.created_at ? new Date(i.created_at).getTime() : null;
            if (added && added > since) { newCount++; continue; } // too new to call stagnant
            const cat = (i.main_category_id && categoryName.get(i.main_category_id)) || i.category || "";
            const value = money && !usd ? q * pp : 0;
            const sp = Number(i.sell_price || 0);
            // The same item in other branches that sold it in the period: the best seller first.
            const target = (byKey.get(itemKey(i)) || []).filter(o => o.branch_id !== i.branch_id)
                .map(o => ({ o, sold: periodStats.get(o.id)?.qty || 0 })).filter(x => x.sold > 0).sort((a, b) => b.sold - a.sold)[0];
            const last = lastSaleAll.get(i.id) || null;
            const high = money ? value >= 250_000 : q >= 10;
            let action: StagnantRow["action"], actionText: string, price: string | null = null;
            if (target) { action = "transfer"; actionText = `انقلها لـ${branchName(target.o)} — باعت ${formatCount(target.sold)} ${unitOf(i)}`; }
            else if (CONSUMABLE.test(cat + " " + i.name)) { action = "offer"; actionText = "باقة ويه الصيانة — المشرفين يعرضوها على سيارات الساحة"; }
            else if (high || (added && salesAt - added > 365 * DAY)) { action = "discount"; actionText = last ? "عرض سعر للزبائن — آخر بيع قبل فترة طويلة" : "عرض سعر — ما انباعت أبداً بالسجل"; }
            else { action = "watch"; actionText = "قيمتها قليلة — راقبها"; }
            if (sell && sp > 0 && (action === "discount" || action === "offer")) {
                // A sale price: 15% off, never under the purchase price + 5% (dinar items, when it is visible).
                const floor = money && !usd && pp > 0 ? pp * 1.05 : sp * 0.8;
                const p = Math.ceil(Math.max(floor, sp * 0.85) / 250) * 250;
                if (p < sp) price = `${formatCount(p)} د.ع بدل ${formatCount(sp)}`;
            }
            rows.push({
                id: i.id, name: i.name, code: codeOf(i), branch: branchName(i), category: cat,
                stock: String(formatInventoryStock(i)), qty: q, unit: unitOf(i),
                value, usd: money && usd ? q * pp : 0, sellValue: sell ? q * sp : 0,
                lastSale: last, ageDays: added ? (salesAt - added) / DAY : null, supplier: i.supplier,
                action, actionText, price,
            });
        }
        rows.sort((a, b) => b.value - a.value || b.sellValue - a.sellValue || b.qty - a.qty);
        return { rows, newCount, stockValue, value: rows.reduce((s, r) => s + r.value, 0) };
    }, [branchItems, periodStats, salesAt, period, canSee, categoryName, byKey, lastSaleAll, branchName]);
    const exportStagnant = (list: StagnantRow[]) => {
        const money = canSee("purchase_price");
        const rows = list.map((r, i) => ({
            "#": i + 1, "الفرع": r.branch, "ت / كود المادة": r.code, "إسم المادة": r.name, "القسم": r.category, "الرصيد": r.stock,
            ...(money ? { "القيمة بسعر الشراء (د.ع)": Math.round(r.value), "القيمة بالدولار": r.usd ? Math.round(r.usd) : "" } : {}),
            "آخر بيع": r.lastSale ? new Date(r.lastSale).toLocaleDateString("en-GB") : "ما انباعت",
            "عمر المادة (يوم)": r.ageDays !== null ? Math.round(r.ageDays) : "", "الإجراء": STAGNANT_ACTIONS[r.action].label, "التفصيل": r.actionText, "سعر مقترح": r.price || "",
        }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "خطة التصريف");
        XLSX.writeFile(wb, `خطة_تصريف_الراكد_${new Date().toISOString().slice(0, 10)}.xlsx`);
    };

    // ── Alerts, decisions, purchasing, counting ─────────────────────────────────────────────────
    const otherCategoryId = useMemo(() => categories.find(c => c.name.trim() === "أخرى")?.id || null, [categories]);
    const duplicates = useMemo(() => {
        const seen = new Map<string, string>(), dup = new Set<string>();
        for (const i of items) {
            if (isServiceItem(i)) continue;
            const k = `${i.branch_id}|${normName(i.name)}`, first = seen.get(k);
            if (first) { dup.add(first); dup.add(i.id); } else seen.set(k, i.id);
        }
        return dup;
    }, [items]);
    const alertsOf = useCallback((i: InventoryRow) => itemAlerts(i, { sell: canSee("sell_price"), cost: canSee("purchase_price"), otherCategoryId, duplicate: duplicates.has(i.id) }), [canSee, otherCategoryId, duplicates]);
    const decisionOf = useCallback((row: ViewRow) => {
        const s = statsOf(row);
        return decide(Number(row.quantity || 0), Number(row.min_quantity ?? 5), s.qty / effDays, s.n > 0, buyPlan);
    }, [statsOf, effDays, buyPlan]);
    const openDetail = useCallback((id: string) => setDetailId(id), []);

    // «المشتريات»: per branch row (each branch is supplied), most urgent first.
    const purchase = useMemo(() => {
        const money = canSee("purchase_price");
        const rows: BuyRow[] = [];
        let watch = 0;
        for (const i of branchItems) {
            if (stockState(i) === "service") continue;
            const d = decisionOf(i);
            if (d.kind === "watch") { watch++; continue; }
            if (d.kind !== "buy") continue;
            const s = statsOf(i), pp = Number(i.purchase_price || 0), usd = i.purchase_currency === "USD";
            const elsewhere = (byKey.get(itemKey(i)) || []).filter(o => o.branch_id !== i.branch_id && Number(o.quantity || 0) > 0)
                .map(o => `${branchName(o)} ${formatInventoryStock(o)}`).join(" • ");
            rows.push({
                id: i.id, name: i.name, code: codeOf(i), branch: branchName(i), supplier: (i.supplier || "").trim(),
                stock: String(formatInventoryStock(i)), out: Number(i.quantity || 0) <= 0, unit: unitOf(i),
                month: s.qty / effDays * 30, cover: d.cover, order: d.order, elsewhere,
                cost: money ? (!usd ? d.order * pp : 0) : null, costUsd: money ? (usd ? d.order * pp : 0) : null,
            });
        }
        rows.sort((a, b) => (a.cover ?? 0) - (b.cover ?? 0) || b.month - a.month);
        return { rows, watch };
    }, [branchItems, decisionOf, statsOf, effDays, byKey, branchName, canSee]);
    const exportPurchases = (rows: BuyRow[]) => {
        const money = canSee("purchase_price");
        const wb = XLSX.utils.book_new();
        const bySupplier = new Map<string, BuyRow[]>();
        for (const r of rows) { const k = r.supplier || "بدون مورد"; bySupplier.set(k, [...(bySupplier.get(k) || []), r]); }
        const used = new Set<string>();
        for (const [supplier, list] of bySupplier) {
            let name = supplier.replace(/[\\/?*:[\]]/g, " ").trim().slice(0, 28) || "مورد";
            for (let n = 2; used.has(name); n++) name = `${name.slice(0, 25)} ${n}`;
            used.add(name);
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(list.map((r, i) => ({
                "#": i + 1, "الفرع": r.branch, "ت / كود المادة": r.code, "إسم المادة": r.name, "الرصيد": r.out ? "نافد" : r.stock,
                "بيع الشهر": Math.round(r.month), "تكفي (يوم)": r.cover === null ? "" : Math.round(r.cover), "الكمية المطلوبة": r.order, "التعبئة": r.unit,
                ...(money ? { "الكلفة التقديرية (د.ع)": Math.round(r.cost || 0), "الكلفة بالدولار": r.costUsd ? Math.round(r.costUsd) : "" } : {}),
                "موجودة بفرع ثاني": r.elsewhere,
            }))), name);
        }
        XLSX.writeFile(wb, `طلبيات_المشتريات_${new Date().toISOString().slice(0, 10)}.xlsx`);
    };

    const alertRows = useMemo<AlertRow[]>(() => branchItems
        .filter(i => stockState(i) !== "service")
        .map(i => ({ id: i.id, name: i.name, code: codeOf(i), branch: branchName(i), alerts: alertsOf(i) }))
        .filter(r => r.alerts.length)
        .sort((a, b) => ALERT_ORDER.indexOf(a.alerts[0].kind) - ALERT_ORDER.indexOf(b.alerts[0].kind) || b.alerts.length - a.alerts.length),
    [branchItems, alertsOf, branchName]);
    const exportAlerts = (rows: AlertRow[]) => {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.map((r, i) => ({
            "#": i + 1, "الفرع": r.branch, "ت / كود المادة": r.code, "إسم المادة": r.name,
            "التنبيهات": r.alerts.map(a => `${ALERTS[a.kind].label} (${a.text})`).join(" • "),
        }))), "تنبيهات المواد");
        XLSX.writeFile(wb, `تنبيهات_المواد_${new Date().toISOString().slice(0, 10)}.xlsx`);
    };

    // «الجرد»: one branch. ABC by a year of sales money; each class counted on its cycle, spread over the weeks
    // (A in 4 weeks, B in 13, C in 26) so a few items are counted every week; a negative stock is counted now.
    const countBranch = allBranches ? selectedBranch : (employeeBranchId || "");
    const countRows = useMemo<CountRow[]>(() => {
        if (!countBranch || !salesAt) return [];
        const yearSince = salesAt - 365 * DAY;
        const ranked = items.filter(i => i.branch_id === countBranch && stockState(i) !== "service")
            .map(i => ({ i, rev: (saleLines.get(i.id) || []).reduce((s, l) => l.t >= yearSince ? s + l.rev : s, 0) }))
            .filter(x => x.rev > 0 || Number(x.i.quantity || 0) !== 0)
            .sort((a, b) => b.rev - a.rev);
        const total = ranked.reduce((s, x) => s + x.rev, 0);
        const week = Math.floor(salesAt / (7 * DAY));
        const seen = { A: 0, B: 0, C: 0 };
        let acc = 0;
        return ranked.map(({ i, rev }) => {
            const cls: CountRow["cls"] = rev > 0 && acc < total * 0.8 ? "A" : rev > 0 && acc < total * 0.95 ? "B" : "C";
            acc += rev;
            const k = seen[cls]++, cycle = cls === "A" ? 4 : cls === "B" ? 13 : 26;
            return {
                id: i.id, name: i.name, code: codeOf(i), unit: unitOf(i), store: i.store || "", location: i.location || "", cls,
                urgent: Number(i.quantity || 0) < 0 ? "رصيد سالب: انباع أكثر من الموجود" : null, due: k % cycle === week % cycle,
            };
        });
    }, [items, countBranch, saleLines, salesAt]);
    const exportCount = (rows: CountRow[]) => {
        const branch = branches.find(b => b.id === countBranch)?.name || "";
        // The sheet is named and laid out for «استيراد وتحديث ← تحديث الكميات»: ت + الفرع find the item;
        // العدد is left empty (a blind count) and a row left empty is not changed by the import.
        const sheet = rows.map(r => ({ "الفرع": branch, "ت": r.code, "إسم المادة": r.name, "العدد": "", "التعبئة": r.unit, "المخزن": r.store, "الموقع": r.location, "الصنف": r.cls, "ملاحظة": r.urgent || "" }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet), "تحديث الكميات");
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
            ["طريقة الجرد"],
            ["1. اكتب بعمود «العدد» اللي تشوفه بعينك، بوحدة «التعبئة» المكتوبة (كسر الكارتون يكتب 2.5)."],
            ["2. واحد يعد وواحد يكتب؛ مواد الصنف A يعيد عدها شخص ثاني."],
            ["3. امشِ بالترتيب: الورقة مرتبة حسب المخزن والموقع."],
            ["4. السطر اللي ما تعده اتركه فارغ: ما يتغير رصيده."],
            ["5. ارفع الورقة من المخزن الموحد ← استيراد وتحديث ← تحديث الكميات، وراجع الفروقات الكبيرة قبل الاعتماد."],
        ]), "تعليمات");
        XLSX.writeFile(wb, `جرد_${branch}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    };

    // The item page: the row opened (one branch, or every branch in «كل الفروع») and the item in every branch.
    const detail = useMemo(() => {
        if (!detailId) return null;
        const row: ViewRow | undefined = viewItems.find(r => r.id === detailId) || items.find(r => r.id === detailId);
        if (!row) return null;
        const scope = row.members || [row];
        const kinds = new Map<string, ItemAlert>();
        for (const m of scope) for (const a of alertsOf(m)) if (!kinds.has(a.kind)) kinds.set(a.kind, a);
        const s = statsOf(row), d = decisionOf(row);
        return {
            row, scope, siblings: byKey.get(itemKey(row)) || scope,
            lines: scope.flatMap(m => saleLines.get(m.id) || []),
            stats: s, decision: d, alerts: [...kinds.values()],
            category: (row.main_category_id && categoryName.get(row.main_category_id)) || "",
        };
    }, [detailId, viewItems, items, alertsOf, statsOf, decisionOf, byKey, saleLines, categoryName]);


    // Back to the first page whenever the list changes.
    // A search, a status or a category opens the list by itself.
    const listKey = `${search}|${status}|${category}|${kind}|${selectedBranch}|${period}`;
    const [lastKey, setLastKey] = useState(listKey);
    if (lastKey !== listKey) {
        setLastKey(listKey); setShown(PAGE_ROWS);
        if (search.trim() || status !== "all" || category) setListOpen(true);
    }

    const unitOptions = useMemo(() => [...new Set([...INVENTORY_UNITS, ...items.flatMap(i => [i.base_unit, i.unit1, i.unit2, i.unit3])
        .map(u => String(u || "").trim()).filter(Boolean)])], [items]);

    const activeColumns = useMemo(() => INVENTORY_COLUMNS.filter(column =>
        visibleColumns.includes(column.key) && (!column.price || canSee(column.price))
    ), [visibleColumns, canSee]);

    const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        setPreview(null);
        setWorkbook(null);
        setSheetName("");
        if (!file) return;
        try {
            const bytes = await file.arrayBuffer();
            const wb = XLSX.read(bytes, { type: "array", cellDates: true });
            setWorkbook(wb);
            setFileName(file.name);
            const preferred = wb.SheetNames.find(name => modeForSheet(name) !== null) || "";
            setSheetName(preferred);
            const detectedMode = preferred ? modeForSheet(preferred) : null;
            if (detectedMode) setMode(detectedMode);
        } catch {
            showError("ملف غير صالح", "تعذر قراءة الملف. اختر ملف Excel بصيغة xlsx أو xls.");
        } finally {
            event.target.value = "";
        }
    };

    const preparePreview = () => {
        if (!workbook || !sheetName) { showError("اختر ورقة", "اختر ورقة بيانات من الملف قبل المعاينة."); return; }
        const ws = workbook.Sheets[sheetName];
        if (!ws) { showError("ورقة غير موجودة", "تعذر العثور على ورقة البيانات المحددة."); return; }
        const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: true, blankrows: false });
        if (matrix.length < 2) { showError("لا توجد بيانات", "يجب أن يحتوي الملف على صف عناوين وصف بيانات واحد على الأقل."); return; }
        const { parsed, rejected, warned, summary } = parseInventorySheet(matrix, modeForSheet(sheetName) || mode, branches, importBranch);
        const selectedMode = modeForSheet(sheetName) || mode;
        setReport(null);
        // Rejected rows are listed (and can be downloaded as they were in the file); the rest can be imported now.
        if (!parsed.length) {
            showError("لا يوجد صف صالح", rejected.length ? rejected.slice(0, 6).map(r => `${issueLabel(r)}: ${r.reason}`).join("\n") + (rejected.length > 6 ? `\nوهناك ${rejected.length - 6} صفوف أخرى مرفوضة.` : "") : "الملف لا يحتوي صفوفاً.");
            setPreview(null);
            return;
        }
        const reasons = new Map<number, string>();
        for (const r of rejected) reasons.set(r.row, [reasons.get(r.row), r.reason].filter(Boolean).join(" • "));
        const skipped = reasons.size ? [[...(matrix[0] as unknown[]), "سبب الرفض", "سطر الملف"],
            ...[...reasons].sort((a, b) => a[0] - b[0]).map(([row, why]) => [...((matrix[row - 1] as unknown[]) || []), why, row])] : [];
        setPreview({ mode: selectedMode, fileName, sheetName, rows: parsed, rejected, warned, summary, skipped });
    };

    const commitImport = async () => {
        if (!preview) return;
        const confirmed = await showConfirm(
            "تأكيد تحديث المخزن",
            `سيتم تطبيق ${preview.rows.length.toLocaleString("en-US")} صف في وضع «${MODE_LABEL[preview.mode]}».${preview.warned.length ? ` منها ${preview.warned.length.toLocaleString("en-US")} عليها تنبيه.` : ""}${preview.rejected.length ? ` يُرفض ${preview.rejected.length.toLocaleString("en-US")} صف (نزّل قائمتها وصحّحها ثم استوردها لاحقاً).` : ""} سيتم التراجع عن العملية كاملة إذا فشل أي صف.`,
            "تطبيق التحديث",
            false
        );
        if (!confirmed) return;
        setImporting(true);
        try {
            const payload = preview.rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith("__"))));
            const { data, error } = await supabase.rpc("import_inventory_rows", { p_mode: preview.mode, p_rows: payload as unknown as import("@/lib/types").Json });
            if (error) throw error;
            const result = asRecord(data);
            const inserted = Number(result.inserted || 0);
            const updated = Number(result.updated || 0);
            showSuccess("اكتمل الاستيراد", `أضيف ${inserted.toLocaleString("en-US")} مادة، وحُدّث ${updated.toLocaleString("en-US")} صف.`);
            // The report stays on screen: every row with a note, by ت and name, imported with a warning or rejected.
            setReport({ fileName: preview.fileName, sheetName: preview.sheetName, rejected: preview.rejected, warned: preview.warned, summary: preview.summary, skipped: preview.skipped, inserted, updated });
            setPreview(null);
            setWorkbook(null);
            setFileName("");
            await fetchInventory();
        } catch (error: unknown) {
            showError("لم يكتمل الاستيراد", errorMessage(error) || "تعذر تطبيق الملف. لم يتم حفظ أي جزء من الدفعة.");
        } finally {
            setImporting(false);
        }
    };

    // Every row with a note: ت, name, file row, imported with a warning or rejected, and why.
    const downloadReport = (r: { fileName: string; rejected: ImportIssue[]; warned: ImportIssue[] }) => {
        const rows = [["ت", "إسم المادة", "سطر الملف", "الحالة", "الملاحظة"],
            ...[...r.rejected.map(i => ({ ...i, state: "رُفض — لم يُستورد" })), ...r.warned.map(i => ({ ...i, state: "تنبيه — استُورد" }))]
                .sort((a, b) => a.row - b.row).map(i => [i.key, i.name, i.row, i.state, i.reason])];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "التقرير");
        XLSX.writeFile(wb, `تقرير الاستيراد - ${r.fileName.replace(/\.xlsx?$/i, "")}.xlsx`);
    };

    // The rejected rows as they were in the file, plus why: fix them there and import that file again.
    const downloadSkipped = (r: { skipped: unknown[][]; sheetName: string; fileName: string } | null) => {
        if (!r?.skipped.length) return;
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(r.skipped), r.sheetName.slice(0, 31) || "المخزن");
        XLSX.writeFile(wb, `صفوف مرفوضة - ${r.fileName.replace(/\.xlsx?$/i, "")}.xlsx`);
    };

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
                    <button onClick={() => setActiveTab("list")} className={`px-4 py-2 rounded-xl border font-bold ${activeTab === "list" ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border"}`}>المواد</button>
                    {canAdd && <button onClick={() => setAdding(true)} className="px-4 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 font-bold flex items-center gap-1.5"><Plus size={16} /> إضافة مادة</button>}
                    {canImport && <button onClick={() => setActiveTab("import")} className={`px-4 py-2 rounded-xl border font-bold ${activeTab === "import" ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border"}`}><FileUp size={16} className="inline ml-2" />استيراد وتحديث</button>}
                </div>
            </div>

            {activeTab === "list" || !canImport ? <>
                {detail && <ItemDetails item={detail.row} rows={detail.scope} siblings={detail.siblings} lines={detail.lines}
                    stockOf={i => String(formatInventoryStock(i))} branchName={branchName} now={salesAt} category={detail.category} period={period}
                    sold={detail.stats} profit={canSee("purchase_price") ? { profit: detail.stats.profit, rev: detail.stats.profitRev } : null}
                    cover={detail.decision.cover} decision={detail.decision.kind} order={detail.decision.order} alerts={detail.alerts}
                    canSell={canSee("sell_price")} canCost={canSee("purchase_price")} canEdit={canEdit}
                    onEdit={i => { setDetailId(null); setEditing(items.find(x => x.id === i.id) || null); }} onClose={() => setDetailId(null)} />}
                {(editing || adding) && <ItemEditor item={adding ? null : editing} units={unitOptions} priceFields={priceFields} branches={branches}
                    branchId={(allBranches && selectedBranch) || employeeBranchId || ""} canPickBranch={allBranches} canDelete={canDelete} existing={items}
                    onClose={() => { setEditing(null); setAdding(false); }} onSaved={() => { setEditing(null); setAdding(false); fetchInventory(); }} onRefresh={fetchInventory} />}
                {!loading && counts.materials > 0 && counts.withStock === 0 && (
                    <div className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm text-blue-200">
                        كل المواد رصيدها صفر: الأرصدة لم تُدخل بعد. تُدخل مرة واحدة عند الجرد (ساعة الصفر) من «استيراد وتحديث ← تحديث الكميات»، وبعدها يظهر النافد والمنخفض الحقيقي.
                    </div>
                )}
                {/* The branch first (right), then the search and the list tools. */}
                <div className="glass-card rounded-2xl p-3 flex flex-wrap items-center gap-2 relative z-20">
                    <BranchPicker branches={branches} value={allBranches ? selectedBranch : (employeeBranchId || "")} onChange={setSelectedBranch}
                        fixedName={allBranches ? undefined : (branches.find(b => b.id === employeeBranchId)?.name || null)} />
                    <div className="relative flex-1 min-w-[220px]"><Search size={17} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" /><input value={search} onChange={e => setSearch(e.target.value)} className="input-field w-full pr-10" placeholder="بحث بالاسم أو رقم المادة أو الشركة..." /></div>
                    <div className="flex gap-2">
                        <button onClick={() => { fetchInventory(); fetchSales(); }} className="p-2.5 rounded-xl border border-border flex items-center justify-center" title="تحديث" aria-label="تحديث"><RefreshCw size={18} /></button>
                        <div className="relative">
                            <button onClick={() => setColumnsMenuOpen(value => !value)} className="h-full px-3 py-2 rounded-xl border border-border font-bold text-sm">الأعمدة</button>
                            {/* Above the table (the bar is z-20), and on a phone it opens towards the screen, not off its edge. */}
                            {columnsMenuOpen && <div className="absolute z-30 left-0 top-full mt-2 w-72 max-w-[calc(100vw-2.5rem)] max-h-[60vh] overflow-auto rounded-xl border border-border bg-card p-3 shadow-2xl">
                                <div className="flex justify-between items-center mb-2"><span className="font-bold text-sm">الأعمدة الظاهرة</span><button onClick={() => setVisibleColumns(defaultVisibleColumnKeys(priceFields))} className="text-xs text-rose-400">إعادة الافتراضي</button></div>
                                {INVENTORY_COLUMNS.filter(column => !column.price || canSee(column.price)).map(column => <label key={column.key} className="flex items-center gap-2 py-1.5 text-sm">
                                    <input type="checkbox" checked={visibleColumns.includes(column.key)} onChange={event => setVisibleColumns(current => event.target.checked ? [...new Set([...current, column.key])] : current.filter(key => key !== column.key))} />
                                    <span>{column.label}</span>{column.price && <span className="text-xs text-amber-400">سعر</span>}
                                </label>)}
                                <button onClick={() => setColumnsMenuOpen(false)} className="sticky bottom-0 mt-2 w-full py-2 rounded-lg bg-rose-600 text-white text-sm font-bold">تم</button>
                            </div>}
                        </div>
                        <button onClick={exportInventory} className="px-3 py-2 rounded-xl border border-emerald-500/30 text-emerald-400 font-bold text-sm"><Download size={16} className="inline ml-1.5" />تصدير</button>
                    </div>
                </div>
                <Section open={isOpen("status")} onToggle={() => toggle("status")} title="حالة المخزن" icon={<Package size={18} />} tone="text-rose-400 bg-rose-500/10"
                    sub={combined ? "مجموع كل الفروع" : (branches.find(b => b.id === (allBranches ? selectedBranch : employeeBranchId))?.name || "")}
                    actions={<>
                        <button onClick={() => goTo("purchases")} className="px-3 py-2 rounded-xl border text-sm font-bold flex items-center gap-1.5 border-amber-500/40 bg-amber-500/10 text-amber-300">
                            <ShoppingCart size={16} /> المشتريات{purchase.rows.length ? ` (${purchase.rows.length.toLocaleString("en-US")})` : ""}
                        </button>
                        {alertRows.length > 0 && <button onClick={() => goTo("alerts")} className="px-3 py-2 rounded-xl border text-sm font-bold flex items-center gap-1.5 border-border text-muted-foreground hover:text-foreground">
                            <AlertTriangle size={16} className="text-amber-400" /> تنبيهات ({alertRows.length.toLocaleString("en-US")})
                        </button>}
                    </>}>
                    <StatusTiles counts={counts} period={period} active={status} onPick={s => { setStatus(s); if (s !== "all" && kind === "services") setKind("materials"); }}
                        extra={canSee("purchase_price")
                            ? <StatTile title="قيمة الرصيد بسعر الشراء" value={formatPurchaseSums(branchItems.filter(i => !isServiceItem(i)).map(i => ({ amount: Number(i.quantity || 0) * Number(i.purchase_price || 0), currency: i.purchase_currency })))} hint={`${counts.withStock.toLocaleString("en-US")} مادة لها رصيد`} />
                            : undefined} />
                </Section>
                <Section id="inventory-alerts" open={isOpen("alerts")} onToggle={() => toggle("alerts")} title="تنبيهات المواد" icon={<AlertTriangle size={18} />} tone="text-amber-400 bg-amber-500/10"
                    sub={`${formatCount(alertRows.length)} مادة بسجلها ملاحظة: بدون صنف، بدون مورد، أسعار، هامش، رصيد سالب...`}>
                    <ItemAlertsPanel rows={alertRows} showBranch={combined} onOpen={openDetail} onExport={exportAlerts} />
                </Section>
                <Section open={isOpen("sales")} onToggle={() => toggle("sales")} title="البيع والربح" sub={`آخر ${period} يوم • ${combined ? "كل الفروع" : "الفرع المختار"}`} icon={<TrendingUp size={18} />} tone="text-emerald-400 bg-emerald-500/10"
                    actions={<PeriodPicker value={period} onChange={setPeriod} ledgerStart={ledgerStart} now={salesAt} />}>
                    <InsightPanels period={period} onFind={openDetail} sold={insights.sold} profit={insights.profit} cover={insights.cover} stagnant={insights.stagnant}
                        profitFoot={insights.usdSold ? "المواد المشتراة بالدولار ما داخلة بحساب الربح (ماكو سعر صرف مخزون)." : "الربح = المبيع − الكمية × سعر الشراء الحالي."}
                        stagnantFoot={<>{formatCount(insights.stagnantCount)} مادة راكدة{insights.stagnantValue ? <> • قيمتها {insights.stagnantValue}</> : null}{insights.stagnantCount > 0 && <> — <button type="button" className="underline text-sky-300" onClick={() => goTo("stagnant")}>التفاصيل وخطة التصريف</button></>}</>} />
                </Section>
                <Section id="inventory-purchases" open={isOpen("purchases")} onToggle={() => toggle("purchases")} title="المشتريات" icon={<ShoppingCart size={18} />} tone="text-amber-400 bg-amber-500/10"
                    sub={`${formatCount(purchase.rows.length)} مادة تحتاج شراء • حسب بيع آخر ${period} يوم`}>
                    <PurchasePlan rows={purchase.rows} plan={buyPlan} onPlan={setBuyPlan} watch={purchase.watch} sales={stagnantPlan.rows.length}
                        money={canSee("purchase_price")} onOpen={openDetail} onExport={exportPurchases} onGoSales={() => goTo("stagnant")} />
                </Section>
                <Section id="inventory-stagnant" open={isOpen("stagnant")} onToggle={() => toggle("stagnant")} title="الراكد ← قسم المبيعات" icon={<Snowflake size={18} />} tone="text-sky-400 bg-sky-500/10"
                    sub={`${formatCount(stagnantPlan.rows.length)} مادة ما انباعت آخر ${period} يوم${stagnantPlan.value ? ` • ${formatCount(stagnantPlan.value)} د.ع واگفة` : ""}`}
                    actions={<PeriodPicker value={period} onChange={setPeriod} ledgerStart={ledgerStart} now={salesAt} />}>
                    <StagnantPlan rows={stagnantPlan.rows} period={period} newCount={stagnantPlan.newCount} money={canSee("purchase_price")}
                        stockValue={stagnantPlan.stockValue} showBranches={combined} ledgerDays={ledgerStart && salesAt ? Math.max(1, Math.ceil((salesAt - ledgerStart) / DAY)) : null}
                        onFind={openDetail} onExport={exportStagnant} />
                </Section>
                <Section id="inventory-count" open={isOpen("count")} onToggle={() => toggle("count")} title="الجرد" icon={<ClipboardCheck size={18} />} tone="text-emerald-400 bg-emerald-500/10"
                    sub="جرد دوري حسب أهمية المادة (ABC) • ورقة جرد أعمى ترجع بالاستيراد">
                    <StockCount rows={countRows} branch={countBranch ? (branches.find(b => b.id === countBranch)?.name || "الفرع") : null} onExport={exportCount} />
                </Section>
                <Section id="inventory-list" open={listOpen} onToggle={() => toggle("list")} title="قائمة المواد" icon={<Boxes size={18} />} tone="text-sky-400 bg-sky-500/10"
                    sub={<span className="tabular-nums">{filteredItems.length.toLocaleString("en-US")} من {(kind === "services" ? counts.services : kind === "all" ? counts.materials + counts.services : counts.materials).toLocaleString("en-US")}{status !== "all" ? " • مفلترة حسب الحالة" : ""}{combined ? " • مجموع كل الفروع" : ""}</span>}
                    actions={<>
                        <div className="flex rounded-xl border border-border overflow-hidden text-sm font-bold" role="group" aria-label="النوع">
                            {([["materials", "المواد"], ["services", "الخدمات والأجور"], ["all", "الكل"]] as const).map(([k, label]) =>
                                <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k} className={`px-3 py-1.5 ${kind === k ? "bg-rose-600 text-white" : "bg-card text-muted-foreground hover:bg-muted"}`}>{label}</button>)}
                        </div>
                        {(status !== "all" || category || search) && <button onClick={() => { setStatus("all"); setCategory(""); setSearch(""); }} className="px-3 py-1.5 rounded-xl border border-border text-sm text-muted-foreground hover:text-foreground">مسح الفلاتر</button>}
                    </>}>
                <CategoryChips categories={categories} counts={categoryCounts} active={category} onPick={setCategory} />
                <>
                {/* Phone: one card per item; from md up, the table with the chosen columns. */}
                <div className="md:hidden">
                    {loading ? <div className="p-12 text-center"><Loader2 className="animate-spin inline ml-2" />جارٍ تحميل المخزن...</div>
                        : filteredItems.length === 0 ? <div className="glass-card rounded-2xl p-10 text-center text-muted-foreground">لا توجد مواد مطابقة.</div>
                        : <ItemCards canEdit={canEdit} onEdit={id => setEditing(items.find(i => i.id === id) || null)} onOpen={openDetail}
                            items={filteredItems.slice(0, shown).map(item => {
                                const st = statsOf(item), cover = coverOf(item);
                                return {
                                    id: item.id, name: item.name, code: codeOf(item),
                                    category: (item.main_category_id && categoryName.get(item.main_category_id)) || item.category || "",
                                    branch: combined && !item.members ? branchName(item) : null,
                                    perBranch: item.members ? item.members.map(m => `${branchName(m)} ${formatInventoryStock(m)}`).join(" • ") : null,
                                    stock: String(formatInventoryStock(item)),
                                    price: canSee("sell_price") ? formatMoney(item.sell_price) : null,
                                    state: stockState(item), stagnant: isStagnant(item), negative: Number(item.quantity || 0) < 0,
                                    sold: st.qty ? `${formatCount(st.qty)} ${unitOf(item)}` : null, cover: cover !== null ? days(cover) : null,
                                    editable: !item.members,
                                };
                            })} />}
                </div>
                <div className="hidden md:block glass-card rounded-2xl border border-border overflow-auto">
                    <table className="w-full min-w-[900px] text-sm text-right">
                        <thead className="bg-muted/50 text-muted-foreground"><tr>{activeColumns.map(column => <th key={column.key} className="p-2 whitespace-nowrap">{column.label}</th>)}<th className="p-2 whitespace-nowrap">مبيع {period} يوم</th><th className="p-2 whitespace-nowrap">تكفي</th>{canEdit && <th className="p-2 w-12" aria-label="تعديل" />}</tr></thead>
                        <tbody>
                            {loading ? <tr><td colSpan={activeColumns.length + 3} className="p-12 text-center"><Loader2 className="animate-spin inline ml-2" />جارٍ تحميل المخزن...</td></tr>
                                : filteredItems.length === 0 ? <tr><td colSpan={activeColumns.length + 3} className="p-12 text-center text-muted-foreground">لا توجد مواد مطابقة.</td></tr>
                                    : filteredItems.slice(0, shown).map(item => {
                                        const state = stockState(item);
                                        const stockCls = state === "out" ? "text-rose-400" : state === "low" ? "text-amber-400" : state === "service" ? "text-muted-foreground" : "text-emerald-400";
                                        const st = statsOf(item), cover = coverOf(item), stagnant = isStagnant(item);
                                        return <tr key={item.id} onClick={() => setDetailId(item.id)} className="border-t border-border/70 hover:bg-muted/30 cursor-pointer" title="تفاصيل المادة وحركاتها">
                                            {activeColumns.map(column => <td key={column.key} className={`p-2 ${column.key === "code" ? "font-mono" : ""} ${column.key === "name" ? "font-bold" : ""} ${column.key === "stock" ? `font-bold ${stockCls}` : ""}`}>
                                                {column.key === "stock" && state === "service" ? "خدمة" : column.key === "stock" && state === "out" ? (Number(item.quantity || 0) < 0 ? <>نافد <span dir="ltr">({column.value(item, branches)})</span></> : "نافد") : column.value(item, branches)}
                                                {column.key === "name" && item.members && <div className="text-[11px] font-normal text-sky-300/90">{item.members.map(m => `${branchName(m)} ${formatInventoryStock(m)}`).join(" • ")}</div>}
                                            </td>)}
                                            <td className="p-2 tabular-nums whitespace-nowrap">{st.qty ? `${formatCount(st.qty)} ${unitOf(item)}` : stagnant ? <span className="text-sky-400 text-xs">راكدة</span> : "—"}</td>
                                            <td className={`p-2 tabular-nums whitespace-nowrap ${cover !== null && cover < 7 ? "text-rose-400 font-bold" : cover !== null && cover < 14 ? "text-amber-400" : ""}`}>{cover !== null ? days(cover) : "—"}</td>
                                            {canEdit && <td className="p-1.5">{!item.members && <button onClick={e => { e.stopPropagation(); setEditing(item); }} title="تعديل المادة" aria-label={`تعديل ${item.name}`} className="p-2 rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-muted"><Pencil size={15} /></button>}</td>}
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
                </>
                </Section>
            </> : <div className="max-w-5xl space-y-5">
                <div className="glass-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                    <div><h2 className="font-bold text-lg">ملف المخزن</h2><p className="text-sm text-muted-foreground mt-1">ارفع ملف النموذج، اختر ورقة البيانات، ثم راجع المعاينة قبل التطبيق.</p></div>
                    <button onClick={() => buildTemplate(branches, unitOptions)} className="px-4 py-2 rounded-xl border border-emerald-500/30 text-emerald-400 font-bold"><Download size={16} className="inline ml-2" />تنزيل التمبلت</button>
                </div>
                <div className="glass-card rounded-2xl p-5 space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <label className="space-y-2"><span className="text-sm font-bold">نوع العملية</span><select value={mode} onChange={e => { setMode(e.target.value as ImportMode); setPreview(null); }} className="input-field w-full">{Object.entries(MODE_LABEL).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
                        <label className="space-y-2"><span className="text-sm font-bold">فرع الاستيراد الافتراضي</span><select value={importBranch} onChange={e => { setImportBranch(e.target.value); setPreview(null); }} className="input-field w-full"><option value="">اختر الفرع إذا لم يكن في الملف</option>{branches.filter(b => allBranches || b.id === employeeBranchId).map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
                        <label className="space-y-2"><span className="text-sm font-bold">ملف Excel</span><input type="file" accept=".xlsx,.xls" onChange={chooseFile} className="block w-full text-sm file:ml-3 file:rounded-lg file:border-0 file:bg-rose-600 file:px-3 file:py-2 file:text-white" /></label>
                    </div>
                    {workbook && <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="text-sm text-muted-foreground self-center">الملف: <b className="text-foreground">{fileName}</b></div>
                        <label className="space-y-2"><span className="text-sm font-bold">ورقة البيانات</span><select value={sheetName} onChange={e => { setSheetName(e.target.value); setPreview(null); const detected = modeForSheet(e.target.value); if (detected) setMode(detected); }} className="input-field w-full"><option value="">اختر ورقة</option>{workbook.SheetNames.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
                        <div className="md:col-span-2 flex flex-wrap gap-2"><button onClick={preparePreview} className="px-5 py-2.5 rounded-xl bg-rose-600 text-white font-bold"><Upload size={16} className="inline ml-2" />معاينة الصفوف</button><span className="text-xs text-muted-foreground self-center">الرفع يطابق العناوين العربية ويتجاهل الأعمدة الإضافية والمحسوبة.</span></div>
                    </div>}
                </div>
                {report && !preview && <div className="glass-card rounded-2xl p-5 space-y-4">
                    <div><h3 className="text-lg font-bold">تقرير الاستيراد</h3><p className="text-sm text-muted-foreground">{report.fileName} • {report.sheetName} • أضيف {report.inserted.toLocaleString("en-US")} مادة، وحُدّث {report.updated.toLocaleString("en-US")} صف</p></div>
                    {report.warned.length + report.rejected.length === 0 ? <p className="text-sm text-emerald-500 font-bold">كل الصفوف استُوردت بدون ملاحظات.</p>
                        : <ImportIssues summary={report.summary} warned={report.warned} rejected={report.rejected} done
                            onDownloadRejected={report.skipped.length > 0 ? () => downloadSkipped(report) : undefined} onDownloadReport={() => downloadReport(report)} />}
                </div>}
                {preview && <div className="glass-card rounded-2xl p-5 space-y-4">
                    <div className="flex flex-wrap justify-between items-center gap-3"><div><h3 className="text-lg font-bold">المعاينة: {MODE_LABEL[preview.mode]}</h3><p className="text-sm text-muted-foreground">{preview.fileName} • {preview.sheetName} • {preview.rows.length.toLocaleString("en-US")} صف صالح</p></div><button onClick={commitImport} disabled={importing} className="px-5 py-2.5 rounded-xl bg-emerald-600 disabled:opacity-60 text-white font-bold">{importing ? <><Loader2 className="animate-spin inline ml-2" size={16} />جارٍ التطبيق...</> : "تطبيق الاستيراد"}</button></div>
                    <ImportIssues summary={preview.summary} warned={preview.warned} rejected={preview.rejected} done={false}
                        onDownloadRejected={preview.skipped.length > 0 ? () => downloadSkipped(preview) : undefined} onDownloadReport={() => downloadReport(preview)} />
                    <div className="overflow-auto border border-border rounded-xl"><table className="w-full text-sm"><thead className="bg-muted"><tr><th className="p-2">سطر الملف</th><th className="p-2">الفرع</th><th className="p-2">ت</th><th className="p-2">المادة</th><th className="p-2">العدد / الأسعار</th></tr></thead><tbody>{preview.rows.slice(0,20).map(row => <tr key={`${row.__key}:${row.__row}`} className="border-t border-border"><td className="p-2 text-center">{row.__row}</td><td className="p-2">{branches.find(b => b.id === row.branch_id)?.name}</td><td className="p-2 font-mono">{row.murabba_id as string}</td><td className="p-2">{String(row.name || "—")}</td><td className="p-2">{row.quantity !== undefined ? String(row.quantity) : previewPrices(row) || "—"}</td></tr>)}</tbody></table></div>
                    {preview.rows.length > 20 && <p className="text-xs text-muted-foreground">معروض أول 20 صفًا؛ سيتم إرسال كل الصفوف الصالحة ({preview.rows.length.toLocaleString("en-US")}).</p>}
                </div>}
            </div>}
        </div>
    );
}

/** The rows of an import that need a look, by ت and name: imported with a warning, or rejected. */
function ImportIssues({ summary, warned, rejected, done, onDownloadRejected, onDownloadReport }: {
    summary: string[]; warned: ImportIssue[]; rejected: ImportIssue[]; done: boolean;
    onDownloadRejected?: () => void; onDownloadReport: () => void;
}) {
    const list = (items: ImportIssue[]) => <ul className="max-h-56 overflow-y-auto text-xs space-y-1 list-disc pr-5">
        {items.map((i, k) => <li key={k}><b>{issueLabel(i)}</b>: {i.reason}</li>)}
    </ul>;
    return <div className="space-y-3">
        {summary.length > 0 && <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-foreground space-y-1">{summary.map((n, i) => <p key={i} className="font-bold">{n}</p>)}</div>}
        {(warned.length > 0 || rejected.length > 0) && <div className="flex flex-wrap gap-2">
            <button onClick={onDownloadReport} className="px-3 py-1.5 rounded-lg border border-border text-foreground font-bold hover:bg-muted flex items-center gap-1.5 text-sm"><Download size={14} />تنزيل تقرير الملاحظات</button>
            {onDownloadRejected && <button onClick={onDownloadRejected} className="px-3 py-1.5 rounded-lg border border-rose-500/40 text-foreground font-bold hover:bg-rose-500/10 flex items-center gap-1.5 text-sm"><Download size={14} />تنزيل الصفوف المرفوضة كما في الملف</button>}
        </div>}
        {warned.length > 0 && <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-foreground space-y-2">
            <p className="font-bold">تنبيه — {done ? "استُوردت" : "ستُستورد"} ({warned.length.toLocaleString("en-US")} صف): راجعها وصحّحها لاحقاً.</p>
            {list(warned)}
        </div>}
        {rejected.length > 0 && <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-foreground space-y-2">
            <p className="font-bold">رفض — {done ? "لم تُستورد" : "لن تُستورد"} ({rejected.length.toLocaleString("en-US")} صف): صحّحها في الملف واستوردها مرة ثانية.</p>
            {list(rejected)}
        </div>}
    </div>;
}
