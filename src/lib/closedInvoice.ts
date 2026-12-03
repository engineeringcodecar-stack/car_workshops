/**
 * What an invoice bills, as one comparable string: every priced service row, every custom line and
 * every stock material with its packaging and quantity. A CLOSED invoice may not change any of it
 * by an edit (reopen it with «إرجاع للعمل» first), even when the total stays the same — swapping a
 * material or moving money between lines changes the printed invoice and the stock.
 */
type Link = { inventory_id?: string; packageUnit?: string };
type Row = { price?: unknown; details?: Record<string, unknown>; stock?: Record<string, Link> };
type Custom = { label?: unknown; price?: unknown; qty?: unknown; stock?: { inventory_id?: string; packageUnit?: string; qty?: unknown } };

const n = (x: unknown) => parseFloat(String(x ?? "").replace(/,/g, "")) || 0;
const txt = (v: unknown) => String(v ?? "").trim();
/** The detail fields the database reads for one stock link of a service row (work_order_stock_lines):
 *  the material name field, its quantity and its unit price. Other free-text details are not billed. */
function stockFields(field: string, details: Record<string, unknown> = {}): string {
    if (field.startsWith("prod_")) {
        const n = field.slice(5);
        return `${txt(details[field])}|${txt(details[`qty_${n}`])}|${txt(details[`price_${n}`])}`;
    }
    return `${txt(details[field])}|${txt(details.qty) || txt(details.liters)}|${txt(details.unitPrice)}`;
}

export function billedLines(services: unknown, customServices: unknown): string {
    const rows = Object.entries((services && typeof services === "object" ? services : {}) as Record<string, Row>)
        .filter(([, s]) => s && (n(s.price) !== 0 || (s.stock && Object.keys(s.stock).length > 0)))
        .map(([key, s]) => {
            // A row holding stock: the material, its packaging, quantity and price count too.
            const links = Object.keys(s.stock || {}).sort()
                .map(f => `${f}:${s.stock![f]?.inventory_id}|${s.stock![f]?.packageUnit}|${stockFields(f, s.details)}`).join(",");
            return `s:${key}:${n(s.price)}${links ? `:${links}` : ""}`;
        });
    const customs = (Array.isArray(customServices) ? customServices : []).map(c => (c || {}) as Custom)
        .filter(c => n(c.price) !== 0 || c.stock)
        .map(c => `c:${String(c.label ?? "").trim()}:${n(c.price)}${c.stock ? `:${c.stock.inventory_id}|${c.stock.packageUnit}|${n(c.stock.qty)}` : ""}`);
    return [...rows, ...customs].sort().join("\n");
}
