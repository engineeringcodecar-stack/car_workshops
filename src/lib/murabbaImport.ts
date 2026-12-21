// «استيراد وتحديث» from any المربع file (0-ب): the column mapping, matching by name inside the branch, and the
// preview the screen shows before anything is applied (apply_murabba_import, migration 20261255).
import { deriveBaseQuantity, parseInventoryNumber, parsePurchaseNumber, stockUnitsPerPackage } from "@/lib/inventory";

export type FieldKey =
    | "ignore" | "name" | "stock_text" | "quantity" | "qty1" | "qty2" | "qty3" | "unit1" | "unit2" | "unit3"
    | "f1" | "f2" | "base_unit" | "purchase_price" | "last_purchase_price" | "sell_price" | "price_wholesale"
    | "special_price" | "price_unit1" | "price_unit2" | "price_unit3" | "category" | "supplier" | "location"
    | "min_quantity" | "barcode" | "code" | "branch" | "murabba_id";

/** The fields a column can be, in the order of the list, with المربع's known names for each. */
export const IMPORT_FIELDS: { key: FieldKey; label: string; aliases: string[]; hint?: string }[] = [
    { key: "ignore", label: "تجاهل", aliases: [] },
    { key: "name", label: "اسم المادة", aliases: ["إسم المادة", "اسم المادة", "المادة", "name"] },
    { key: "murabba_id", label: "ت (رقم المادة بالمربع)", aliases: ["ت", "تـ", "murabba_id", "التسلسل"], hint: "رقم سطر يتغيّر؛ ينحفظ بس وما نطابق بيه" },
    { key: "code", label: "رمز المادة", aliases: ["رمز المادة", "الرمز", "كود المادة", "item_code"] },
    { key: "stock_text", label: "الرصيد (نص بالوحدات)", aliases: ["موجود المخزن", "الرصيد", "الموجود"], hint: "مثل «2 كارتون و 1 دبة و 1.3 لتر»" },
    { key: "quantity", label: "العدد", aliases: ["العدد", "الكمية", "quantity", "qty"] },
    { key: "qty1", label: "عدد1", aliases: ["عدد1", "qty_unit1"] },
    { key: "qty2", label: "عدد2", aliases: ["عدد2", "qty_unit2"] },
    { key: "qty3", label: "عدد3", aliases: ["عدد3", "qty_unit3"] },
    { key: "unit1", label: "تعبئة1", aliases: ["تعبئة1", "unit1"] },
    { key: "unit2", label: "تعبئة2", aliases: ["تعبئة2", "unit2"] },
    { key: "unit3", label: "تعبئة3", aliases: ["تعبئة3", "unit3"] },
    { key: "f1", label: "عدد تعبئة 1", aliases: ["عدد تعبئة 1", "unit1_to_unit2"] },
    { key: "f2", label: "عدد تعبئة 2", aliases: ["عدد تعبئة 2", "unit2_to_unit3"] },
    { key: "base_unit", label: "التعبئة", aliases: ["التعبئة", "base_unit"] },
    { key: "purchase_price", label: "سعر الشراء", aliases: ["سعر الشراء", "cost_avg", "purchase_price"] },
    { key: "last_purchase_price", label: "آخر سعر شراء", aliases: ["آخر شراء", "اخر شراء", "آخر سعر شراء", "اخر سعر شراء", "last_purchase_price"] },
    { key: "sell_price", label: "سعر العام", aliases: ["سعر العام", "سعر البيع", "price_public", "sell_price"] },
    { key: "price_wholesale", label: "سعر الجملة", aliases: ["سعر الجملة", "price_wholesale"] },
    { key: "special_price", label: "سعر الخاص", aliases: ["سعر الخاص", "special_price"] },
    { key: "price_unit1", label: "سعر التعبئة 1", aliases: ["سعر التعبئة 1", "سعر التعئبة 1", "price_unit1"] },
    { key: "price_unit2", label: "سعر التعبئة 2", aliases: ["سعر التعبئة 2", "سعر التعئبة 2", "price_unit2"] },
    { key: "price_unit3", label: "سعر التعبئة 3", aliases: ["سعر التعبئة 3", "سعر التعئبة 3", "price_unit3"] },
    { key: "category", label: "المجموعة", aliases: ["المجموعة", "group", "category"] },
    { key: "supplier", label: "الشركة", aliases: ["الشركة", "supplier"] },
    { key: "location", label: "الموقع", aliases: ["الموقع", "location"] },
    { key: "min_quantity", label: "الحد الأدنى", aliases: ["الحد الأدنى", "الحد الادنى", "min_qty", "min_quantity"] },
    { key: "barcode", label: "الباركود", aliases: ["الباركود", "باركود", "barcode"], hint: "يُقرأ للعرض بس" },
    { key: "branch", label: "الفرع", aliases: ["الفرع", "branch"] },
];
export const FIELD_LABEL = Object.fromEntries(IMPORT_FIELDS.map(f => [f.key, f.label])) as Record<FieldKey, string>;
const QTY_FIELDS: FieldKey[] = ["stock_text", "quantity", "qty1", "qty2", "qty3"];
const PRICE_FIELDS: FieldKey[] = ["purchase_price", "last_purchase_price", "sell_price", "price_wholesale", "special_price", "price_unit1", "price_unit2", "price_unit3"];

/** A header as compared: no spaces or tatweel, one alef, lower case («تـ» = «ت»). */
export function headerKey(value: unknown): string {
    return String(value ?? "").trim().replace(/[\sـ]+/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").toLowerCase();
}
const ALIAS_TO_FIELD = new Map<string, FieldKey>();
for (const f of IMPORT_FIELDS) for (const a of f.aliases) if (!ALIAS_TO_FIELD.has(headerKey(a))) ALIAS_TO_FIELD.set(headerKey(a), f.key);

/** An item name as matched: letters and digits only, أ/إ/آ = ا، ى = ي، ة = ه, no marks, spaces or symbols. */
export function normalizeName(value: unknown): string {
    return String(value ?? "").normalize("NFKC")
        .replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
        .replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
        .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
        .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
        .toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const cellText = (v: unknown) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

/** The header row: the row (of the first 40) with most known column names. A print report of المربع has 8
 *  title rows above it. -1 when no row has two known names. */
export function findHeaderRow(matrix: unknown[][]): number {
    let best = -1, bestScore = 1;
    matrix.slice(0, 40).forEach((row, i) => {
        const score = new Set((row || []).map(c => ALIAS_TO_FIELD.get(headerKey(c))).filter(Boolean)).size;
        if (score > bestScore) { best = i; bestScore = score; }
    });
    return best;
}

export type Mapping = Record<number, FieldKey>;
export type Column = { index: number; header: string; samples: string[] };

/** The file's columns (those with a header or a value), each with its first 3 values. */
export function fileColumns(matrix: unknown[][], headerRow: number): Column[] {
    const header = matrix[headerRow] || [];
    const width = Math.max(header.length, ...matrix.slice(headerRow + 1, headerRow + 50).map(r => (r || []).length));
    const body = dataRows(matrix, headerRow, {});
    const cols: Column[] = [];
    for (let i = 0; i < width; i++) {
        const samples = body.map(r => cellText(r.cells[i])).filter(Boolean).slice(0, 3);
        const h = cellText(header[i]);
        if (h || samples.length) cols.push({ index: i, header: h || `عمود ${i + 1}`, samples });
    }
    return cols;
}

/** A first mapping from المربع's known names; a field is given to one column only. */
export function guessMapping(columns: Column[]): Mapping {
    const used = new Set<FieldKey>();
    const map: Mapping = {};
    for (const c of columns) {
        const f = ALIAS_TO_FIELD.get(headerKey(c.header));
        if (f && !used.has(f)) { map[c.index] = f; used.add(f); } else map[c.index] = "ignore";
    }
    return map;
}

export const headersKeyOf = (columns: Column[]) => columns.map(c => headerKey(c.header)).join("|");

/** What the mapping allows: the name is required; quantities need a balance field, prices a price field. */
export function mappingCheck(map: Mapping): { errors: string[]; canQty: boolean; canPrice: boolean } {
    const fields = Object.values(map).filter(f => f !== "ignore");
    const errors: string[] = [];
    const twice = [...new Set(fields.filter((f, i) => fields.indexOf(f) !== i))];
    for (const f of twice) errors.push(`«${FIELD_LABEL[f]}» مربوط بأكثر من عمود.`);
    if (!fields.includes("name")) errors.push("اربط عمود «اسم المادة».");
    const canQty = fields.some(f => QTY_FIELDS.includes(f));
    const canPrice = fields.some(f => PRICE_FIELDS.includes(f));
    if (!canQty && !canPrice) errors.push("اربط عمود رصيد (الرصيد، العدد، عدد1/2/3) أو عمود سعر.");
    return { errors, canQty: canQty && !errors.length, canPrice: canPrice && !errors.length };
}

type RawRow = { row: number; cells: unknown[] };
const TOTAL_ROW = /^(ال)?(مجموع|اجمالي|المجموع|الاجمالي|المجاميع|total)/;

/** The item rows under the header: empty rows, repeated headers (a new page of the report) and total rows left out. */
function dataRows(matrix: unknown[][], headerRow: number, map: Mapping): RawRow[] {
    const nameCol = Object.entries(map).find(([, f]) => f === "name")?.[0];
    const out: RawRow[] = [];
    matrix.slice(headerRow + 1).forEach((cells, k) => {
        const row = (cells || []) as unknown[];
        const texts = row.map(cellText);
        if (texts.every(t => !t)) return;
        if (new Set(row.map(c => ALIAS_TO_FIELD.get(headerKey(c))).filter(Boolean)).size >= 2) return;
        if (texts.some(t => TOTAL_ROW.test(headerKey(t)))) return;
        if (nameCol !== undefined && !texts[Number(nameCol)]) return;
        out.push({ row: headerRow + k + 2, cells: row });
    });
    return out;
}

export type Packaging = {
    base_unit: string | null; unit1: string | null; unit2: string | null; unit3: string | null;
    unit1_to_unit2: number | null; unit2_to_unit3: number | null;
};
export type StockItem = Packaging & {
    id: string; name: string; murabba_id: string | null; murabba_name: string | null; murabba_code: string | null;
    quantity: number | null; needs_packaging?: boolean | null;
    sell_price: number | null; purchase_price: number | null; purchase_currency: string | null; last_purchase_price: number | null;
    price_wholesale: number | null; special_price: number | null; price_unit1: number | null; price_unit2: number | null; price_unit3: number | null;
};

/** «2 كارتون و 1 دبة و 1.3 لتر» in the item's balance unit; null for an empty cell; an error names a unit the item does not have. */
export function parseStockText(text: string, item: Packaging): { qty: number | null; error?: string } {
    const t = text.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/٫/g, ".").trim();
    if (!t || t === "-" || t === "—") return { qty: null };
    if (/^-?[\d.,]+$/.test(t)) return { qty: parseInventoryNumber(t) };
    const units = [...new Set([item.unit1, item.unit2, item.unit3, item.base_unit].filter((u): u is string => !!u?.trim()))];
    let total = 0;
    for (const part of t.split(/\s+و\s*|\s*\+\s*|،/).map(p => p.trim()).filter(Boolean)) {
        // «2 كارتون», or «كارتون 2».
        const front = part.match(/^(-?[\d.,]+)\s*(.+)$/), back = part.match(/^(.+?)\s*(-?[\d.,]+)$/);
        const [numText, unitText] = front ? [front[1], front[2].trim()] : back ? [back[2], back[1].trim()] : ["", part];
        const count = parseInventoryNumber(numText);
        if (count === null) return { qty: null, error: `ما انقرا «${part}».` };
        const unit = units.find(u => headerKey(u) === headerKey(unitText));
        if (!unit) return { qty: null, error: `وحدة غير مطابقة: «${unitText}» (تعبئات المادة: ${units.join("، ") || "ماكو"}).` };
        total += count * stockUnitsPerPackage({ ...item, quantity: 0 }, unit);
    }
    return { qty: Math.round(total * 1e6) / 1e6 };
}

export type LineStatus = "matched" | "new" | "duplicate" | "error";
export type PriceSet = Partial<Record<"sell_price" | "purchase_price" | "last_purchase_price" | "price_wholesale" | "special_price" | "price_unit1" | "price_unit2" | "price_unit3", number>> & { purchase_currency?: "IQD" | "USD" };
export type Line = {
    row: number; name: string; murabba_id: string; code: string; barcode: string; stockText: string;
    status: LineStatus; reason?: string;
    item?: StockItem; candidates?: StockItem[];
    oldQty?: number | null; newQty?: number | null; prices: PriceSet;
    fresh?: Packaging & { quantity: number | null; category: string; supplier: string; location: string; min_quantity: number | null };
};

const num = (v: unknown) => parseInventoryNumber(v);

/** Every line of the file, matched inside the branch's items:
 *  «رمز المادة» first (when the file has it and one item holds it), then the name (ours or المربع's last one). */
export function buildLines(matrix: unknown[][], headerRow: number, map: Mapping, items: StockItem[], branchName: string,
    choices: Record<number, string> = {}): { lines: Line[]; missing: StockItem[] } {
    const col = (f: FieldKey) => { const e = Object.entries(map).find(([, v]) => v === f); return e ? Number(e[0]) : -1; };
    const at = (cells: unknown[], f: FieldKey) => { const i = col(f); return i < 0 ? undefined : cells[i]; };
    const text = (cells: unknown[], f: FieldKey) => cellText(at(cells, f));
    const byName = new Map<string, StockItem[]>();
    const byCode = new Map<string, StockItem[]>();
    const push = (m: Map<string, StockItem[]>, k: string, it: StockItem) => { if (!k) return; const l = m.get(k) || []; if (!l.includes(it)) l.push(it); m.set(k, l); };
    for (const it of items) { push(byName, normalizeName(it.name), it); push(byName, normalizeName(it.murabba_name), it); push(byCode, headerKey(it.murabba_code), it); }
    const taken = new Map<string, number>();
    const lines: Line[] = [];

    for (const { row, cells } of dataRows(matrix, headerRow, map)) {
        const name = text(cells, "name");
        const line: Line = { row, name, murabba_id: text(cells, "murabba_id").replace(/\.0+$/, ""), code: text(cells, "code"), barcode: text(cells, "barcode"),
            stockText: text(cells, "stock_text"), status: "new", prices: {} };
        const fileBranch = text(cells, "branch");
        if (fileBranch && normalizeName(fileBranch) !== normalizeName(branchName)) {
            lines.push({ ...line, status: "error", reason: `السطر لفرع «${fileBranch}» مو للفرع المختار.` }); continue;
        }
        // Prices, cleaned of «د.ع» and commas; the purchase price keeps a «$» in its cell.
        for (const f of ["sell_price", "last_purchase_price", "price_wholesale", "special_price", "price_unit1", "price_unit2", "price_unit3"] as const) {
            const v = num(at(cells, f)); if (v !== null && v > 0) line.prices[f] = v;
        }
        const pp = parsePurchaseNumber(at(cells, "purchase_price"));
        if (pp.amount !== null && pp.amount > 0) { line.prices.purchase_price = pp.amount; if (pp.usd) line.prices.purchase_currency = "USD"; }

        // A line of «يحتاج اختيار» decided on screen: the item picked, or left out.
        const choice = choices[row];
        if (choice === "skip") { lines.push({ ...line, status: "error", reason: "تُرك بالاختيار." }); continue; }
        const codeHits = line.code ? byCode.get(headerKey(line.code)) || [] : [];
        const chosen = choice ? items.filter(i => i.id === choice) : [];
        const hits = chosen.length ? chosen : codeHits.length === 1 ? codeHits : byName.get(normalizeName(name)) || [];
        if (hits.length > 1) { lines.push({ ...line, status: "duplicate", candidates: hits, reason: `${hits.length} مواد بنفس الاسم بالفرع: اختار وحدة.` }); continue; }
        if (hits.length === 1) {
            const item = hits[0];
            const before = taken.get(item.id);
            if (before !== undefined) { lines.push({ ...line, status: "duplicate", candidates: [item], reason: `نفس المادة انطابقت بالسطر ${before}.` }); continue; }
            const q = quantityFor(cells, at, text, item);
            if (q.error) { lines.push({ ...line, status: "error", item, reason: q.error }); continue; }
            taken.set(item.id, row);
            lines.push({ ...line, status: "matched", item, oldQty: item.quantity, newQty: sameWithinText(item, q.qty) });
            continue;
        }
        // Not found: a new item, with the file's packaging (or none: «تحتاج إكمال التعبئة»).
        const pack: Packaging = {
            unit1: text(cells, "unit1") || null, unit2: text(cells, "unit2") || null, unit3: text(cells, "unit3") || null,
            unit1_to_unit2: num(at(cells, "f1")), unit2_to_unit3: num(at(cells, "f2")), base_unit: text(cells, "base_unit") || null,
        };
        if (!pack.unit1 && pack.base_unit) pack.unit1 = pack.base_unit;
        const q = pack.unit1 ? quantityFor(cells, at, text, pack) : { qty: null as number | null };
        if (q.error) { lines.push({ ...line, status: "error", reason: q.error }); continue; }
        lines.push({ ...line, status: "new", fresh: { ...pack, quantity: q.qty, category: text(cells, "category"), supplier: text(cells, "supplier"),
            location: text(cells, "location"), min_quantity: num(at(cells, "min_quantity")) } });
    }
    const inFile = new Set(lines.flatMap(l => (l.item ? [l.item.id] : l.candidates?.map(c => c.id) || [])));
    return { lines, missing: items.filter(i => !inFile.has(i.id)) };
}

/** A balance read from the text is rounded to المربع's decimals of the smallest packaging (184.8 لتر of a
 *  208-لتر barrel): a difference under 0.01 of that packaging is no change, and writes no move. */
function sameWithinText(item: StockItem, qty: number | null): number | null {
    if (qty === null || item.quantity === null) return qty;
    const smallest = item.unit3 || item.unit2 || item.unit1;
    let per = 1;
    try { per = smallest ? stockUnitsPerPackage({ ...item, quantity: 0 }, smallest) : 1; } catch { per = 1; }
    return Math.abs(qty - Number(item.quantity)) / per < 0.01 ? Number(item.quantity) : qty;
}

/** The balance from the text («الرصيد») first, then عدد1/2/3, then «العدد» (in المربع's default packaging, which
 *  is not always ours: the text is preferred). */
function quantityFor(cells: unknown[], at: (c: unknown[], f: FieldKey) => unknown, text: (c: unknown[], f: FieldKey) => string, pack: Packaging): { qty: number | null; error?: string } {
    const stock = text(cells, "stock_text");
    if (stock) {
        try { const r = parseStockText(stock, pack); if (r.error || r.qty !== null) return r; } catch (e) { return { qty: null, error: e instanceof Error ? e.message : String(e) }; }
    }
    const counts = { qty_unit1: num(at(cells, "qty1")), qty_unit2: num(at(cells, "qty2")), qty_unit3: num(at(cells, "qty3")) };
    if (counts.qty_unit1 !== null || counts.qty_unit2 !== null || counts.qty_unit3 !== null) {
        return { qty: deriveBaseQuantity({ ...pack, ...counts }) };
    }
    return { qty: num(at(cells, "quantity")) };
}

/** The balance a line leaves (20261262): an item whose balance is negative now (sold before it was counted) gets
 *  the file's number plus that balance, −5 and 15 → 10; otherwise the file's number. A line that leaves the balance
 *  as it is (the same number) stays as it is. The file's number is what is sent; the server adds the negative. */
export function finalQty(l: Line): number | null {
    if (l.newQty === null || l.newQty === undefined) return null;
    const old = Number(l.oldQty ?? 0);
    return old < 0 && l.newQty !== old && !l.item?.needs_packaging ? Math.round((l.newQty + old) * 1e6) / 1e6 : l.newQty;
}
/** A matched line whose negative balance comes off the file's number. */
export const takesNegative = (l: Line) => l.status === "matched" && finalQty(l) !== l.newQty;

/** The rows sent to apply_murabba_import for one apply mode. */
export function rowsToApply(lines: Line[], mode: "quantities" | "prices" | "all"): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const l of lines) {
        const base = { murabba_id: l.murabba_id || null, murabba_name: l.name, murabba_code: l.code || null };
        if (l.status === "matched" && l.item) {
            const r: Record<string, unknown> = { inventory_id: l.item.id, ...base };
            if (mode !== "prices" && l.newQty !== null && l.newQty !== undefined) r.quantity = l.newQty;
            if (mode !== "quantities") Object.assign(r, l.prices);
            out.push(r);
        } else if (l.status === "new" && mode === "all" && l.fresh) {
            out.push({ ...base, name: l.name, ...l.fresh, stock_text: l.stockText || null, ...l.prices });
        }
    }
    return out;
}

/** Each priced field that changes, «القديم ← الجديد». */
export function priceChanges(l: Line): string[] {
    if (!l.item) return [];
    const labels: Record<string, string> = { sell_price: "العام", purchase_price: "الشراء", last_purchase_price: "آخر شراء", price_wholesale: "الجملة", special_price: "الخاص", price_unit1: "تعبئة1", price_unit2: "تعبئة2", price_unit3: "تعبئة3" };
    return Object.entries(labels).flatMap(([k, label]) => {
        const v = l.prices[k as keyof PriceSet] as number | undefined;
        const old = (l.item as unknown as Record<string, number | null>)[k];
        return v !== undefined && Number(old ?? 0) !== v ? [`${label}: ${Number(old ?? 0).toLocaleString("en-US")} ← ${v.toLocaleString("en-US")}`] : [];
    });
}
