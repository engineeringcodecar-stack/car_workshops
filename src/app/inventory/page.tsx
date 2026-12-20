"use client";

import { useBranchFilter } from "@/lib/useBranchFilter";
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { issueLabel, parseInventorySheet, type ImportIssue, type ImportMode, type ParsedRow } from "@/lib/inventoryImport";
import { Download, FileUp, Loader2, Package, Pencil, Plus, RefreshCw, Search, ShieldAlert, ShoppingCart, Upload } from "lucide-react";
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
import { fetchAllPaged } from "@/lib/paged";
import { CategoryChips, ItemCards, orderQuantity, ShortageList, StatusTiles, type Category, type SaleStats, type ShortageRow, type StockStatus } from "./StockOverview";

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
/** In stock but no sale in the last 30 days (the sales ledger, inventory_sale_lines). */
const isStagnant = (item: InventoryRow, sales: Map<string, SaleStats>) =>
    stockState(item) !== "service" && Number(item.quantity || 0) > 0 && !(sales.get(item.id)?.sold30);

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
    const [showShortages, setShowShortages] = useState(false);
    const [categories, setCategories] = useState<Category[]>([]);
    const [sales, setSales] = useState<Map<string, SaleStats>>(new Map());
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
                const branchFilter = allBranches ? selectedBranch : employeeBranchId;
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
    }, [selectedBranch, priceFields, allBranches, employeeBranchId]);

    useEffect(() => {
        if (!isAuthorized) return;
        fetchBranches().catch(error => showError("تعذر تحميل الفروع", errorMessage(error)));
    }, [isAuthorized, fetchBranches]);

    // The last 60 days of sales per item, for «راكدة» and the shortage list. A failure only hides those.
    const fetchSales = useCallback(async () => {
        const branchFilter = allBranches ? selectedBranch : employeeBranchId;
        if (!allBranches && !branchFilter) return;
        const since = new Date(Date.now() - 60 * DAY).toISOString();
        const cut30 = Date.now() - 30 * DAY;
        try {
            type Line = { inventory_id: string | null; created_at: string; stock_quantity: number | null; quantity: number | null };
            const lines = await fetchAllPaged<Line>((from, to) => {
                let q = supabase.from("inventory_sale_lines").select("inventory_id,created_at,stock_quantity,quantity")
                    .gte("created_at", since).order("created_at").order("id").range(from, to);
                if (branchFilter) q = q.eq("branch_id", branchFilter);
                return q as unknown as PromiseLike<{ data: Line[] | null; error: unknown }>;
            });
            const map = new Map<string, SaleStats>();
            for (const l of lines) {
                if (!l.inventory_id) continue;
                const qty = Math.abs(Number(l.stock_quantity ?? l.quantity ?? 0));
                const cur = map.get(l.inventory_id) || { last: l.created_at, sold30: 0, sold60: 0 };
                cur.sold60 += qty;
                if (new Date(l.created_at).getTime() >= cut30) cur.sold30 += qty;
                if (l.created_at > cur.last) cur.last = l.created_at;
                map.set(l.inventory_id, cur);
            }
            setSales(map);
        } catch {
            setSales(new Map());
        }
    }, [allBranches, selectedBranch, employeeBranchId]);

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

    const words = useMemo(() => searchWords(search), [search]);
    const filteredItems = useMemo(() => items.filter(item => {
        // Every word anywhere in the item, in any order («لكوي رصاصي»), one Arabic spelling.
        const matches = matchesWords(words, item.name, item.item_code, item.murabba_id, item.category, item.supplier, item.store, item.branches?.name);
        const state = stockState(item);
        const kindOk = kind === "all" || (kind === "services" ? state === "service" : state !== "service");
        const statusOk = status === "all" || (status === "stagnant" ? isStagnant(item, sales) : state === status);
        const categoryOk = !category || item.main_category_id === category;
        return matches && kindOk && statusOk && categoryOk;
    }), [items, words, kind, status, category, sales]);
    const counts = useMemo(() => {
        const c = { materials: 0, services: 0, low: 0, out: 0, ok: 0, stagnant: 0, withStock: 0 };
        items.forEach(i => {
            const st = stockState(i);
            if (st === "service") { c.services++; return; }
            c.materials++;
            if (st === "low") c.low++;
            if (st === "ok") c.ok++;
            if (st === "out") c.out++; else c.withStock++;
            if (isStagnant(i, sales)) c.stagnant++;
        });
        return c;
    }, [items, sales]);
    // Per main category, for the chips: the items of the chosen kind, and how many are out.
    const categoryCounts = useMemo(() => {
        const m = new Map<string, { total: number; out: number }>();
        for (const i of items) {
            const st = stockState(i);
            if (!i.main_category_id || (kind === "materials" && st === "service") || (kind === "services" && st !== "service")) continue;
            const c = m.get(i.main_category_id) || { total: 0, out: 0 };
            c.total++;
            if (st === "out") c.out++;
            m.set(i.main_category_id, c);
        }
        return m;
    }, [items, kind]);
    const categoryName = useMemo(() => new Map(categories.map(c => [c.id, c.name])), [categories]);
    // What to buy: out or low, sold in the last 60 days; the most sold first.
    const shortages = useMemo<ShortageRow[]>(() => items
        .filter(i => { const st = stockState(i); return (st === "out" || st === "low") && (sales.get(i.id)?.sold60 || 0) > 0; })
        .map(i => {
            const s = sales.get(i.id)!;
            const min = Number(i.min_quantity ?? 5);
            const qty = Number(i.quantity || 0);
            return {
                id: i.id, name: i.name, code: i.murabba_id || i.item_code || "",
                category: (i.main_category_id && categoryName.get(i.main_category_id)) || i.category || "—",
                branch: i.branches?.name || branches.find(b => b.id === i.branch_id)?.name || "",
                stock: String(formatInventoryStock(i)), quantity: qty, min, sold30: s.sold30, last: s.last,
                need: orderQuantity(qty, min, s.sold30), unit: i.base_unit || i.unit1 || "قطعة",
            };
        })
        .sort((a, b) => b.sold30 - a.sold30 || (sales.get(b.id)?.sold60 || 0) - (sales.get(a.id)?.sold60 || 0)),
    [items, sales, categoryName, branches]);
    // Back to the first page whenever the list changes.
    const listKey = `${search}|${status}|${category}|${kind}|${selectedBranch}`;
    const [lastKey, setLastKey] = useState(listKey);
    if (lastKey !== listKey) { setLastKey(listKey); setShown(PAGE_ROWS); }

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

    const exportShortages = () => {
        const rows = shortages.map((r, i) => ({
            "#": i + 1, "الفرع": r.branch, "ت / كود المادة": r.code, "إسم المادة": r.name, "القسم": r.category,
            "الرصيد": r.quantity <= 0 ? "نافد" : r.stock, "الحد الأدنى": r.min,
            "انباع آخر 30 يوم": Math.round(r.sold30), "الكمية المقترحة": r.need, "التعبئة": r.unit,
        }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "النواقص");
        XLSX.writeFile(wb, `قائمة_النواقص_${new Date().toISOString().slice(0, 10)}.xlsx`);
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
                {(editing || adding) && <ItemEditor item={adding ? null : editing} units={unitOptions} priceFields={priceFields} branches={branches}
                    branchId={(allBranches && selectedBranch) || employeeBranchId || ""} canPickBranch={allBranches} canDelete={canDelete} existing={items}
                    onClose={() => { setEditing(null); setAdding(false); }} onSaved={() => { setEditing(null); setAdding(false); fetchInventory(); }} onRefresh={fetchInventory} />}
                {!loading && counts.materials > 0 && counts.withStock === 0 && (
                    <div className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm text-blue-200">
                        كل المواد رصيدها صفر: الأرصدة لم تُدخل بعد. تُدخل مرة واحدة عند الجرد (ساعة الصفر) من «استيراد وتحديث ← تحديث الكميات»، وبعدها يظهر النافد والمنخفض الحقيقي.
                    </div>
                )}
                <StatusTiles counts={counts} active={status} onPick={s => { setStatus(s); if (s !== "all" && kind === "services") setKind("materials"); }}
                    extra={canSee("purchase_price")
                        ? <StatTile title="قيمة الرصيد بسعر الشراء" value={formatPurchaseSums(items.filter(i => !isServiceItem(i)).map(i => ({ amount: Number(i.quantity || 0) * Number(i.purchase_price || 0), currency: i.purchase_currency })))} hint={`${counts.materials.toLocaleString("en-US")} مادة • ${counts.services.toLocaleString("en-US")} خدمة`} />
                        : <StatTile icon={<Package size={18} />} tone="text-rose-400 bg-rose-500/10" title="المواد" value={counts.materials.toLocaleString("en-US")} hint={`منها ${counts.withStock.toLocaleString("en-US")} لها رصيد`} />} />
                <div className="flex flex-wrap gap-2">
                    {([["materials", `المواد (${counts.materials})`], ["services", `الخدمات والأجور (${counts.services})`], ["all", "الكل"]] as const).map(([k, label]) =>
                        <button key={k} onClick={() => setKind(k)} className={`px-4 py-2 rounded-xl border text-sm font-bold ${kind === k ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-muted-foreground"}`}>{label}</button>)}
                    <button onClick={() => setShowShortages(v => !v)}
                        className={`px-4 py-2 rounded-xl border text-sm font-bold flex items-center gap-1.5 md:mr-auto ${showShortages ? "bg-amber-500 text-black border-amber-400" : "border-amber-500/40 bg-amber-500/10 text-amber-300"}`}>
                        <ShoppingCart size={16} /> قائمة النواقص للشراء{shortages.length ? ` (${shortages.length.toLocaleString("en-US")})` : ""}
                    </button>
                </div>
                {showShortages && <ShortageList rows={shortages} onExport={exportShortages} onClose={() => setShowShortages(false)} />}
                <CategoryChips categories={categories} counts={categoryCounts} active={category} onPick={setCategory} />
                <div className="glass-card rounded-2xl p-4 grid grid-cols-2 md:flex md:flex-row gap-3 relative z-20">
                    <div className="relative flex-1 col-span-2"><Search size={17} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" /><input value={search} onChange={e => setSearch(e.target.value)} className="input-field w-full pr-10" placeholder="بحث بالاسم أو رقم المادة أو الشركة..." /></div>
                    {allBranches && <select value={selectedBranch} onChange={e => setSelectedBranch(e.target.value)} className="input-field col-span-2 md:w-56"><option value="">كل الفروع</option>{branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select>}
                    <button onClick={() => { fetchInventory(); fetchSales(); }} className="p-2.5 rounded-xl border border-border flex items-center justify-center gap-2 font-bold" title="تحديث القائمة"><RefreshCw size={18} /><span className="md:hidden">تحديث</span></button>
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
                {/* Phone: one card per item; from md up, the table with the chosen columns. */}
                <div className="md:hidden">
                    {loading ? <div className="p-12 text-center"><Loader2 className="animate-spin inline ml-2" />جارٍ تحميل المخزن...</div>
                        : filteredItems.length === 0 ? <div className="glass-card rounded-2xl p-10 text-center text-muted-foreground">لا توجد مواد مطابقة.</div>
                        : <ItemCards canEdit={canEdit} onEdit={id => setEditing(items.find(i => i.id === id) || null)}
                            items={filteredItems.slice(0, shown).map(item => ({
                                id: item.id, name: item.name, code: item.murabba_id || item.item_code || "",
                                category: (item.main_category_id && categoryName.get(item.main_category_id)) || item.category || "",
                                branch: allBranches && !selectedBranch ? (item.branches?.name || null) : null,
                                stock: String(formatInventoryStock(item)),
                                price: canSee("sell_price") ? formatMoney(item.sell_price) : null,
                                state: stockState(item), stagnant: isStagnant(item, sales), negative: Number(item.quantity || 0) < 0,
                            }))} />}
                </div>
                <div className="hidden md:block glass-card rounded-2xl border border-border overflow-auto">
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
