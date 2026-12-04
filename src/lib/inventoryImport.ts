import * as XLSX from "xlsx";
import { deriveBaseQuantity, INVENTORY_UNITS, normalizeInventoryHeader, parseInventoryNumber } from "@/lib/inventory";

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

function cleanKey(value: unknown): string {
    return String(value ?? "").trim().replace(/\.0+$/, "");
}

/** Reads one sheet of the inventory template (row 0 = headers) into the rows sent to import_inventory_rows,
 *  plus a note for every row that cannot be imported. */
export function parseInventorySheet(matrix: unknown[][], selectedMode: ImportMode, branches: { id: string; name: string }[], importBranch: string | null | undefined): { parsed: ParsedRow[]; warnings: string[] } {
    const headers = matrix[0].map(normalizeInventoryHeader);
    const headerMap = new Map<string, number>();
    headers.forEach((header, i) => { if (header && !headerMap.has(header)) headerMap.set(header, i); });
    const branchByName = new Map(branches.map(branch => [normalizeInventoryHeader(branch.name), branch.id]));
    const parsed: ParsedRow[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();

    matrix.slice(1).forEach((rawRow, rowOffset) => {
        const row = rawRow as unknown[];
        if (row.every(value => String(value ?? "").trim() === "")) return;
        const excelRow = rowOffset + 2;
        const itemKey = cleanKey(readText(row, headerMap, ["ت", "murabba_id", "item_code", "كود المادة"]));
        const name = readText(row, headerMap, ["إسم المادة", "اسم المادة", "name"]);
        const branchName = readText(row, headerMap, ["الفرع", "branch"]);
        const branchId = branchName ? branchByName.get(normalizeInventoryHeader(branchName)) : importBranch;
        if (!itemKey || !branchId) {
            warnings.push(`السطر ${excelRow}: ${!itemKey ? "رقم المادة (ت) مفقود" : `الفرع «${branchName}» غير معروف`}.`);
            return;
        }
        const uniqueKey = `${branchId}:${itemKey}`;
        if (seen.has(uniqueKey)) { warnings.push(`السطر ${excelRow}: المفتاح (الفرع، ت) مكرر: ${branchName || branches.find(b => b.id === branchId)?.name}، ${itemKey}.`); return; }
        seen.add(uniqueKey);

        const output: ParsedRow = { __row: excelRow, __key: uniqueKey, branch_id: branchId, murabba_id: itemKey, item_code: itemKey };
        if (selectedMode === "quantities") {
            const quantity = readNumber(row, headerMap, ["العدد", "quantity", "qty"]);
            if (quantity === null || quantity < 0) { warnings.push(`السطر ${excelRow}: العدد مفقود أو سالب.`); return; }
            output.quantity = quantity;
            output.name = name;
        } else if (selectedMode === "prices") {
            output.name = name;
            const priceColumns: [string, string[]][] = [
                ["sell_price", ["سعر العام", "price_public", "sell_price"]],
                ["special_price", ["سعر الخاص", "special_price"]],
                ["purchase_price", ["سعر الشراء", "cost_avg", "purchase_price"]],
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
            if (!Object.keys(output).some(field => priceColumns.some(([key]) => key === field))) {
                warnings.push(`السطر ${excelRow}: لا يحتوي على سعر لتحديثه.`); return;
            }
        } else {
            if (!name) { warnings.push(`السطر ${excelRow}: اسم المادة مطلوب.`); return; }
            const unit1 = readText(row, headerMap, ["تعبئة1", "unit1"]);
            const unit2 = readText(row, headerMap, ["تعبئة2", "unit2"]);
            const unit3 = readText(row, headerMap, ["تعبئة3", "unit3"]);
            const baseUnitText = readText(row, headerMap, ["التعبئة", "base_unit"]);
            const baseUnit = baseUnitText || unit1 || "قطعة";
            const unit1To2 = readNumber(row, headerMap, ["عدد تعبئة 1", "unit1_to_unit2"]);
            const unit2To3 = readNumber(row, headerMap, ["عدد تعبئة 2", "unit2_to_unit3"]);
            if (!unit1) { warnings.push(`السطر ${excelRow}: تعبئة1 مطلوبة للمادة «${name}».`); return; }
            if (unit2 && (!unit1To2 || unit1To2 <= 0)) { warnings.push(`السطر ${excelRow}: عامل تحويل تعبئة1 إلى تعبئة2 غير صالح.`); return; }
            if (unit3 && (!unit2 || !unit2To3 || unit2To3 <= 0)) { warnings.push(`السطر ${excelRow}: تعبئة3 تحتاج تعبئة2 وعامل تحويل صالح.`); return; }
            if (![unit1, unit2, unit3].includes(baseUnit)) { warnings.push(`السطر ${excelRow}: التعبئة «${baseUnit}» ليست من تعبئات المادة (تعبئة1/2/3).`); return; }
            const sellPrice = readNumber(row, headerMap, ["سعر العام", "price_public", "sell_price"]);
            if (sellPrice === null || sellPrice < 0) { warnings.push(`السطر ${excelRow}: سعر العام مطلوب ويجب ألا يكون سالباً.`); return; }
            const raw: Record<string, unknown> = {
                name, base_unit: baseUnit, unit1, unit2: unit2 || null, unit3: unit3 || null,
                unit1_to_unit2: unit1To2, unit2_to_unit3: unit2To3,
                qty_unit1: readNumber(row, headerMap, ["عدد1", "qty_unit1"]),
                qty_unit2: readNumber(row, headerMap, ["عدد2", "qty_unit2"]),
                qty_unit3: readNumber(row, headerMap, ["عدد3", "qty_unit3"]),
                quantity: readNumber(row, headerMap, ["العدد", "qty", "quantity"]),
            };
            const quantity = deriveBaseQuantity(raw);
            if (quantity === null || quantity < 0) { warnings.push(`السطر ${excelRow}: لا يمكن تحديد الرصيد. أدخل العدد أو عدد1/عدد2/عدد3.`); return; }
            const unitSet = new Set(INVENTORY_UNITS);
            if ([unit1, unit2, unit3].filter(Boolean).some(unit => !unitSet.has(unit))) {
                warnings.push(`السطر ${excelRow}: توجد وحدة غير موجودة في قائمة الوحدات المعتمدة.`); return;
            }
            Object.assign(output, {
                // The packaging goes to the database too (it was read and checked here but never sent, so
                // import_inventory_rows refused every new row with «تعبئة1 مطلوبة للمادة»).
                base_unit: baseUnit, unit1, unit2: unit2 || null, unit3: unit3 || null,
                // A factor only belongs to a packaging that exists (a 0 in an unused column is refused by the database).
                unit1_to_unit2: unit2 ? unit1To2 : null, unit2_to_unit3: unit3 ? unit2To3 : null,
                name, category: readText(row, headerMap, ["المجموعة", "group", "category"]) || "غير مصنف",
                quantity, sell_price: sellPrice,
                purchase_price: readNumber(row, headerMap, ["سعر الشراء", "cost_avg", "purchase_price"]),
                special_price: readNumber(row, headerMap, ["سعر الخاص", "special_price"]),
                price_wholesale: readNumber(row, headerMap, ["سعر الجملة", "price_wholesale"]),
                last_purchase_price: readNumber(row, headerMap, ["آخر شراء", "last_purchase_price"]),
                price_unit2: readPackagePrice(row, headerMap, ["سعر التعبئة 2", "سعر التعئبة 2", "price_unit2"]),
                price_unit3: readPackagePrice(row, headerMap, ["سعر التعبئة 3", "سعر التعئبة 3", "price_unit3"]),
                price_unit1: readPackagePrice(row, headerMap, ["سعر التعبئة 1", "سعر التعئبة 1", "price_unit1"]),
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
    return { parsed, warnings };
}
