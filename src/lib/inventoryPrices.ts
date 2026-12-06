// The inventory prices an account may see, one by one (الإعدادات → أسعار المخزن).
// Stored in employees.inventory_price_fields as the inventory column names; Owner/Admin see all.
export const INVENTORY_PRICE_FIELDS = [
    { key: "sell_price", label: "سعر العام" },
    { key: "purchase_price", label: "سعر الشراء" },
    { key: "special_price", label: "سعر الخاص" },
    { key: "price_wholesale", label: "سعر الجملة" },
    { key: "price_unit1", label: "سعر التعبئة 1" },
    { key: "price_unit2", label: "سعر التعبئة 2" },
    { key: "price_unit3", label: "سعر التعبئة 3" },
    { key: "last_purchase_price", label: "آخر شراء" },
] as const;

export type InventoryPriceField = typeof INVENTORY_PRICE_FIELDS[number]["key"];
export const ALL_PRICE_FIELDS: InventoryPriceField[] = INVENTORY_PRICE_FIELDS.map(f => f.key);

/** Keep only known price columns (used server-side before storing). */
export function sanitizePriceFields(value: unknown): InventoryPriceField[] {
    if (!Array.isArray(value)) return [];
    return ALL_PRICE_FIELDS.filter(k => value.includes(k));
}

/** What a new account sees: the selling price; the purchase price is hidden. */
export const DEFAULT_PRICE_FIELDS: InventoryPriceField[] = ["sell_price", "price_unit1", "price_unit2", "price_unit3", "special_price", "price_wholesale"];
