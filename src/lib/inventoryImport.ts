import * as XLSX from "xlsx";
import { deriveBaseQuantity, normalizeInventoryHeader, parseInventoryNumber, parsePurchaseNumber } from "@/lib/inventory";

export type ImportMode = "full" | "new" | "quantities" | "prices";
export type ParsedRow = Record<string, unknown> & { __row: number; __key: string };

function cellValue(row: unknown[], indexByHeader: Map<string, number>, aliases: string[]): unknown {
    for (const alias of aliases) {
        const index = indexByHeader.get(normalizeInventoryHeader(alias));
        if (index !== undefined) return row[index];
    }
    return undefined;
}

function readText(row: unknown[], index: Map<string, number>, aliases: string[]): string {
    const value = cellValue(row, index, aliases);
    return value === null || value === undefined ? "" : String(value).trim();
}

function readNumber(row: unknown[], index: Map<string, number>, aliases: string[]): number | null {
    return parseInventoryNumber(cellValue(row, index, aliases));
}

const PURCHASE_ALIASES = ["سعر الشراء", "cost_avg", "purchase_price"];
/** The purchase price and its currency: «عملة الشراء» (دولار / دينار) when the sheet has it, a dollar sign
 *  in the cell, otherwise left to the database (a price under 1000 is taken as dollars). */
function readPurchase(row: unknown[], index: Map<string, number>): { purchase_price: number | null; purchase_currency?: "IQD" | "USD" } {
    const { amount, usd } = parsePurchaseNumber(cellValue(row, index, PURCHASE_ALIASES));
    const named = readText(row, index, ["عملة الشراء", "العملة", "purchase_currency"]);
    const currency = /\$|usd|دولار/i.test(named) ? "USD" : /iqd|دينار|د\.?\s*ع/i.test(named) ? "IQD" : usd ? "USD" : undefined;
    return currency ? { purchase_price: amount, purchase_currency: currency } : { purchase_price: amount };
}

/** A packaging's own price: 0 or blank means "not set", so the price is worked out from سعر العام and the
 *  packaging factors (a stored 0 would sell that packaging for nothing). */
function readPackagePrice(row: unknown[], index: Map<string, number>, aliases: string[]): number | null {
    const value = readNumber(row, index, aliases);
    return value !== null && value > 0 ? value : null;
}

function readDate(row: unknown[], index: Map<string, number>, aliases: string[]): string | null {
    const value = cellValue(row, index, aliases);
    if (value === null || value === undefined || value === "") return null;
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    if (typeof value === "number") {
        const parts = XLSX.SSF.parse_date_code(value);
        if (parts) return new Date(Date.UTC(parts.y, parts.m - 1, parts.d, parts.H, parts.M, Math.floor(parts.S))).toISOString();
    }
    const text = String(value).trim();
    if (/^\d{4}-\d{1,2}-\d{1,2}/.test(text)) return text;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : text;
}

/** How many of `unit` the «موجود المخزن» text holds, e.g. "2 كارتون و 2 دبة و 1.3 لتر" → 2 for كارتون. */
function countInStockText(text: string, unit: string): number {
    if (!text || !unit) return 0;
    const match = text.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`));
    return match ? Number(match[1]) : 0;
}

/** A factor worked out from rounded counts: a whole number when it is that within the rounding, else 2 decimals. */
function snapFactor(value: number, tolerance: number): number {
    const whole = Math.round(value);
    return whole > 0 && Math.abs(value - whole) <= tolerance * value ? whole : Math.round(value * 100) / 100;
}

/** «عدد تعبئة 1» (how many تعبئة2 in one تعبئة1) when the sheet leaves it out, as the exported stock sheet does.
 *  In order: the «موجود المخزن» text against the smaller count (exact), عدد2 ÷ عدد1 (عدد1 is rounded to 2 decimals),
 *  then a whole-number ratio of سعر العام to سعر التعبئة 2. Null when none of them says. */
function guessFirstFactor(stockText: string, units: [string, string, string], secondFactor: number | null,
    counts: [number | null, number | null, number | null], prices: [number | null, number | null]): number | null {
    const [unit1, unit2, unit3] = units;
    const [q1, q2, q3] = counts.map(v => v ?? 0);
    const n1 = countInStockText(stockText, unit1);
    if (n1 > 0) {
        const n2 = countInStockText(stockText, unit2);
        const exact = unit3
            ? (secondFactor && secondFactor > 0 && q3 > 0 ? (q3 - n2 * secondFactor - countInStockText(stockText, unit3)) / (n1 * secondFactor) : 0)
            : (q2 > 0 ? (q2 - n2) / n1 : 0);
        if (exact > 0) return snapFactor(exact, 0.002);
    }
    if (q1 >= 0.1 && q2 > 0) return snapFactor(q2 / q1, 0.005 / q1 + 0.002);
    const [p1, p2] = prices;
    if (p1 && p2 && p1 / p2 >= 2 && Number.isInteger(p1 / p2)) return p1 / p2;
    return null;
}

function cleanKey(value: unknown): string {
    return String(value ?? "").trim().replace(/\.0+$/, "");
}

/** A row of the file that needs a look: rejected (not imported) or imported with a warning. */
export type ImportIssue = { row: number; key: string; name: string; reason: string };

/** Reads one sheet of the inventory template (row 0 = headers) into the rows sent to import_inventory_rows.
 *  rejected: rows left out, with why. warned: rows imported, with what was filled in or needs checking.
 *  summary: one-line totals for the top of the preview. */
export function parseInventorySheet(matrix: unknown[][], selectedMode: ImportMode, branches: { id: string; name: string }[], importBranch: string | null | undefined): { parsed: ParsedRow[]; rejected: ImportIssue[]; warned: ImportIssue[]; summary: string[] } {
    const headers = matrix[0].map(normalizeInventoryHeader);
    const headerMap = new Map<string, number>();
    headers.forEach((header, i) => { if (header && !headerMap.has(header)) headerMap.set(header, i); });
    const branchByName = new Map(branches.map(branch => [normalizeInventoryHeader(branch.name), branch.id]));
    const parsed: ParsedRow[] = [];
    const rejected: ImportIssue[] = [];
    const warned: ImportIssue[] = [];
    let plainCount = 0, guessedCount = 0, shiftedCount = 0, renamedCount = 0;
    const seen = new Set<string>();

    matrix.slice(1).forEach((rawRow, rowOffset) => {
        const row = rawRow as unknown[];
        if (row.every(value => String(value ?? "").trim() === "")) return;
        const excelRow = rowOffset + 2;
        const itemKey = cleanKey(readText(row, headerMap, ["ت", "murabba_id", "item_code", "كود المادة"]));
        const name = readText(row, headerMap, ["إسم المادة", "اسم المادة", "name"]);
        const reject = (reason: string) => rejected.push({ row: excelRow, key: itemKey, name, reason });
        const warn = (reason: string) => warned.push({ row: excelRow, key: itemKey, name, reason });
        const branchName = readText(row, headerMap, ["الفرع", "branch"]);
        const branchId = branchName ? branchByName.get(normalizeInventoryHeader(branchName)) : importBranch;
        if (!itemKey || !branchId) {
            reject(!itemKey ? "رقم المادة (ت) مفقود." : `الفرع «${branchName}» غير معروف.`);
            return;
        }
        const uniqueKey = `${branchId}:${itemKey}`;
        if (seen.has(uniqueKey)) { reject(`ت ${itemKey} مكرر في نفس الفرع (${branchName || branches.find(b => b.id === branchId)?.name}).`); return; }
        seen.add(uniqueKey);

        const output: ParsedRow = { __row: excelRow, __key: uniqueKey, branch_id: branchId, murabba_id: itemKey, item_code: itemKey };
        if (selectedMode === "quantities") {
            const quantity = readNumber(row, headerMap, ["العدد", "quantity", "qty"]);
            if (quantity === null || quantity < 0) { reject("العدد مفقود أو سالب."); return; }
            output.quantity = quantity;
            output.name = name;
        } else if (selectedMode === "prices") {
            output.name = name;
            const priceColumns: [string, string[]][] = [
                ["sell_price", ["سعر العام", "price_public", "sell_price"]],
                ["special_price", ["سعر الخاص", "special_price"]],
                ["price_wholesale", ["سعر الجملة", "price_wholesale"]],
                ["price_unit2", ["سعر التعبئة 2", "سعر التعئبة 2", "price_unit2"]],
                ["price_unit3", ["سعر التعبئة 3", "سعر التعئبة 3", "price_unit3"]],
                ["price_unit1", ["سعر التعبئة 1", "سعر التعئبة 1", "price_unit1"]],
                ["last_purchase_price", ["آخر شراء", "last_purchase_price"]],
            ];
            for (const [field, aliases] of priceColumns) {
                const value = readNumber(row, headerMap, aliases);
                if (value !== null) output[field] = value;
            }
            const purchase = readPurchase(row, headerMap);
            if (purchase.purchase_price !== null) Object.assign(output, purchase);
            if (!Object.keys(output).some(field => field === "purchase_price" || priceColumns.some(([key]) => key === field))) {
                reject("لا يحتوي على سعر لتحديثه."); return;
            }
        } else {
            if (!name) { reject("اسم المادة مطلوب."); return; }
            // The packaging is taken as the sheet writes it: any name is a unit («تك»، «صيانة»…).
            // Columns 1..3 of each kind, so a row whose تعبئة1 is empty can move up one place.
            let units = [readText(row, headerMap, ["تعبئة1", "unit1"]), readText(row, headerMap, ["تعبئة2", "unit2"]), readText(row, headerMap, ["تعبئة3", "unit3"])];
            let factors: (number | null)[] = [readNumber(row, headerMap, ["عدد تعبئة 1", "unit1_to_unit2"]), readNumber(row, headerMap, ["عدد تعبئة 2", "unit2_to_unit3"])];
            let counts = [readNumber(row, headerMap, ["عدد1", "qty_unit1"]), readNumber(row, headerMap, ["عدد2", "qty_unit2"]), readNumber(row, headerMap, ["عدد3", "qty_unit3"])];
            const priceAliases = [["سعر التعبئة 1", "سعر التعئبة 1", "price_unit1"], ["سعر التعبئة 2", "سعر التعئبة 2", "price_unit2"], ["سعر التعبئة 3", "سعر التعئبة 3", "price_unit3"]];
            let prices = priceAliases.map(a => readPackagePrice(row, headerMap, a));
            let rawPrices = priceAliases.map(a => readNumber(row, headerMap, a));
            const baseUnitText = readText(row, headerMap, ["التعبئة", "base_unit"]);

            if (!units[0] && (units[1] || units[2])) {
                // تعبئة2/3 without تعبئة1: imported with the units moved up, and flagged to be fixed later.
                const keep = [1, 2].filter(i => units[i]);
                const was = keep.map(i => `«${units[i]}» (تعبئة${i + 1})`).join(" و ");
                const pick = <T,>(arr: T[], fill: T) => [0, 1, 2].map(k => (k < keep.length ? arr[keep[k]] : fill));
                factors = keep.length === 2 && keep[0] === 1 ? [factors[1], null] : [null, null];
                units = pick(units, ""); counts = pick(counts, null); prices = pick(prices, null); rawPrices = pick(rawPrices, null);
                shiftedCount++;
                warn(`تعبئة1 فارغة: ${was} صارت ${keep.length === 2 ? "تعبئة1 وتعبئة2" : "تعبئة1"}. صحّحها لاحقاً.`);
            }
            // The same name twice («دبة» و«دبة»): one unit, so the repeat is dropped and the factors joined
            // (the stock arithmetic matches a unit by name and would take the wrong one).
            for (let i = 2; i >= 1; i--) {
                if (!units[i] || !units.slice(0, i).includes(units[i])) continue;
                const before = factors[i - 1] ?? 1, after = i === 1 ? factors[1] : null;
                warn(`تعبئة${i + 1} «${units[i]}» مكررة فحُذفت.`);
                units = [...units.slice(0, i), ...units.slice(i + 1), ""];
                counts = [...counts.slice(0, i), ...counts.slice(i + 1), null];
                prices = [...prices.slice(0, i), ...prices.slice(i + 1), null];
                rawPrices = [...rawPrices.slice(0, i), ...rawPrices.slice(i + 1), null];
                factors = i === 1 ? [after !== null ? before * after : null, null] : [factors[0], null];
            }
            // An item with no packaging columns is counted in what «التعبئة» says, or as a plain piece.
            if (!units[0]) {
                units[0] = baseUnitText || "قطعة";
                if (!baseUnitText) plainCount++;
            }
            let [unit1] = units;
            const [, unit2, unit3] = units;
            let baseUnit = baseUnitText || unit1;
            let [unit1To2] = factors;
            const unit2To3 = factors[1];
            const [qty1, qty2, qty3] = counts;
            if (unit2 && (!unit1To2 || unit1To2 <= 0)) {
                unit1To2 = guessFirstFactor(readText(row, headerMap, ["موجود المخزن"]), [unit1, unit2, unit3], unit2To3, [qty1, qty2, qty3],
                    [readNumber(row, headerMap, ["سعر العام", "price_public", "sell_price"]), rawPrices[1]]);
                if (!unit1To2) { reject(`لا يُعرف كم ${unit2} في ${unit1} (الرصيد صفر). اكتب «عدد تعبئة 1».`); return; }
                guessedCount++;
                warn(`حُسب «عدد تعبئة 1»: 1 ${unit1} = ${unit1To2} ${unit2}.`);
            }
            if (unit3 && (!unit2 || !unit2To3 || unit2To3 <= 0)) { reject("تعبئة3 تحتاج تعبئة2 و«عدد تعبئة 2»."); return; }
            if (![unit1, unit2, unit3].includes(baseUnit)) {
                if (!unit2) {
                    // One unit only, and «التعبئة» names another («تك» against a «كارتون» the program fills in by
                    // itself): «التعبئة» is what the item is counted in, so it becomes the unit.
                    unit1 = baseUnit;
                    renamedCount++;
                } else {
                    warn(`التعبئة «${baseUnit}» ليست من تعبئات المادة، فحُسب الرصيد بـ«${unit1}».`);
                    baseUnit = unit1;
                }
            }
            const sellPrice = readNumber(row, headerMap, ["سعر العام", "price_public", "sell_price"]);
            if (sellPrice === null && /\$|usd|دولار/i.test(readText(row, headerMap, ["سعر العام", "price_public", "sell_price"]))) {
                reject("سعر العام يُكتب بالدينار. الدولار لسعر الشراء فقط."); return;
            }
            if (sellPrice === null || sellPrice < 0) { reject("سعر العام مطلوب ويجب ألا يكون سالباً."); return; }
            const raw: Record<string, unknown> = {
                name, base_unit: baseUnit, unit1, unit2: unit2 || null, unit3: unit3 || null,
                unit1_to_unit2: unit1To2, unit2_to_unit3: unit2To3,
                qty_unit1: qty1, qty_unit2: qty2, qty_unit3: qty3,
                quantity: readNumber(row, headerMap, ["العدد", "qty", "quantity"]),
            };
            // العدد is rounded to 2 decimals of the big packaging (2.57 كارتون); the smallest packaging's count
            // (51.3 لتر) is exact, so it wins when the two agree within that rounding.
            const smallestCount = unit3 ? qty3 : unit2 ? qty2 : null;
            const smallPerUnit1 = unit3 ? (unit1To2 ?? 0) * (unit2To3 ?? 0) : unit2 ? unit1To2 ?? 0 : 0;
            if (baseUnit === unit1 && smallestCount && smallestCount > 0 && smallPerUnit1 > 0) {
                const exact = smallestCount / smallPerUnit1;
                const rounded = raw.quantity as number | null;
                if (rounded === null || Math.abs(exact - rounded) <= 0.006 + 0.01 * rounded) raw.quantity = Math.round(exact * 1e6) / 1e6;
            }
            const quantity = deriveBaseQuantity(raw);
            if (quantity === null || quantity < 0) { reject("لا يمكن تحديد الرصيد. أدخل العدد أو عدد1/عدد2/عدد3."); return; }
            Object.assign(output, {
                base_unit: baseUnit, unit1, unit2: unit2 || null, unit3: unit3 || null,
                // A factor only belongs to a packaging that exists (a 0 in an unused column is refused by the database).
                unit1_to_unit2: unit2 ? unit1To2 : null, unit2_to_unit3: unit3 ? unit2To3 : null,
                name, category: readText(row, headerMap, ["المجموعة", "group", "category"]) || "غير مصنف",
                quantity, sell_price: sellPrice,
                ...readPurchase(row, headerMap),
                special_price: readNumber(row, headerMap, ["سعر الخاص", "special_price"]),
                price_wholesale: readNumber(row, headerMap, ["سعر الجملة", "price_wholesale"]),
                last_purchase_price: readNumber(row, headerMap, ["آخر شراء", "last_purchase_price"]),
                price_unit1: prices[0], price_unit2: unit2 ? prices[1] : null, price_unit3: unit3 ? prices[2] : null,
                min_quantity: readNumber(row, headerMap, ["الحد الأدنى", "min_qty", "min_quantity"]),
                supplier: readText(row, headerMap, ["الشركة", "supplier"]) || null,
                store: readText(row, headerMap, ["المخزن", "store"]) || null,
                location: readText(row, headerMap, ["الموقع", "location"]) || null,
                created_at: readDate(row, headerMap, ["تاريخ الاضافة", "created_at"]),
                notes: readText(row, headerMap, ["ملاحظة", "ملاحظات", "ملاحظة للمبرمج", "notes"]) || null,
            });
        }
        parsed.push(output);
    });
    const summary: string[] = [];
    if (plainCount) summary.push(`${plainCount} مادة بدون تعبئة سُجّلت بـ«قطعة».`);
    if (guessedCount) summary.push(`حُسب «عدد تعبئة 1» من الكميات أو الأسعار لـ ${guessedCount} مادة (العمود غير موجود في الملف).`);
    if (renamedCount) summary.push(`${renamedCount} مادة بوحدة واحدة سُجّلت باسم «التعبئة» (مثل «تك») بدل اسم تعبئة1 بدون عدد.`);
    if (shiftedCount) summary.push(`${shiftedCount} مادة فيها تعبئة2 أو تعبئة3 بدون تعبئة1: استُوردت ونُقلت تعبئاتها مكاناً للأعلى.`);
    return { parsed, rejected, warned, summary };
}

/** «ت 22 — «زيت» (السطر 24)» for the report lines. */
export function issueLabel(issue: ImportIssue): string {
    const who = [issue.key ? `ت ${issue.key}` : "", issue.name ? `«${issue.name}»` : ""].filter(Boolean).join(" — ");
    return `${who || "بدون ت ولا اسم"} (السطر ${issue.row})`;
}
