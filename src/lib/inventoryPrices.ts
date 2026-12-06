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

/** The currency of an item's purchase price (and last purchase): dollars for most bought parts. */
export type PurchaseCurrency = "IQD" | "USD";
export const purchaseCurrency = (value: unknown): PurchaseCurrency => (value === "USD" ? "USD" : "IQD");

export function formatPurchase(value: number | string | null | undefined, currency: unknown): string {
    if (value === null || value === undefined || value === "") return "—";
    const n = Number(value).toLocaleString("en-US");
    return purchaseCurrency(currency) === "USD" ? `$${n}` : `${n} د.ع`;
}

/** The currency the database gives an imported purchase price with no «عملة الشراء» and no dollar sign
 *  (inventory_purchase_currency): under 1000 is dollars, apart from round 250s. Used for the preview. */
export function importedPurchaseCurrency(amount: number, given?: unknown): PurchaseCurrency {
    if (given === "USD" || given === "IQD") return given;
    return amount > 0 && amount < 1000 && !(amount >= 250 && amount % 250 === 0) ? "USD" : "IQD";
}

/** Totals kept apart per currency (no exchange rate is stored): «1,250,000 د.ع + $3,400». */
export function formatPurchaseSums(rows: { amount: number; currency: unknown }[]): string {
    let iqd = 0, usd = 0;
    for (const r of rows) { if (purchaseCurrency(r.currency) === "USD") usd += r.amount; else iqd += r.amount; }
    const parts = [];
    if (iqd || !usd) parts.push(`${Math.round(iqd).toLocaleString("en-US")} د.ع`);
    if (usd) parts.push(`$${(Math.round(usd * 100) / 100).toLocaleString("en-US")}`);
    return parts.join(" + ");
}

/** Keep only known price columns (used server-side before storing). */
export function sanitizePriceFields(value: unknown): InventoryPriceField[] {
    if (!Array.isArray(value)) return [];
    return ALL_PRICE_FIELDS.filter(k => value.includes(k));
}

/** What a new account sees: the selling price; the purchase price is hidden. */
export const DEFAULT_PRICE_FIELDS: InventoryPriceField[] = ["sell_price", "price_unit1", "price_unit2", "price_unit3", "special_price", "price_wholesale"];
