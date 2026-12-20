// What «المخزن الموحد» says about one item, shared by the item page, the alerts and the purchasing plan.
// Nothing here is saved: it reads the item as it is and its sales in the chosen period.

export type RuleItem = {
    id: string; name: string; branch_id: string; quantity: number; min_quantity: number | null;
    sell_price?: number | null; purchase_price?: number | null; purchase_currency?: string | null;
    supplier: string | null; main_category_id?: string | null;
};

// ── Alerts ──────────────────────────────────────────────────────────────────────────────────────

export type AlertKind = "no_category" | "no_supplier" | "no_sell" | "no_cost" | "loss" | "low_margin" | "high_margin" | "negative" | "duplicate";
export type ItemAlert = { kind: AlertKind; text: string };

export const ALERTS: Record<AlertKind, { label: string; tone: string; hint: string }> = {
    loss: { label: "يبيع بخسارة", tone: "text-rose-300 bg-rose-500/15 border-rose-500/30", hint: "سعر البيع أقل من سعر الشراء" },
    negative: { label: "رصيد سالب", tone: "text-rose-300 bg-rose-500/15 border-rose-500/30", hint: "انباع أكثر من الموجود: يحتاج جرد" },
    low_margin: { label: "هامش ضعيف", tone: "text-amber-300 bg-amber-500/15 border-amber-500/30", hint: "الربح أقل من 10% من سعر البيع" },
    high_margin: { label: "هامش عالي", tone: "text-violet-300 bg-violet-500/15 border-violet-500/30", hint: "الربح أكثر من 75% من سعر البيع: تأكد من السعر" },
    no_sell: { label: "بدون سعر بيع", tone: "text-amber-300 bg-amber-500/15 border-amber-500/30", hint: "ما ينباع بسعر صحيح" },
    no_cost: { label: "بدون سعر شراء", tone: "text-amber-300 bg-amber-500/15 border-amber-500/30", hint: "ما ينحسب ربحه ولا قيمته" },
    no_supplier: { label: "بدون مورد", tone: "text-sky-300 bg-sky-500/15 border-sky-500/30", hint: "ما نعرف منين نشتريه" },
    no_category: { label: "بدون صنف", tone: "text-sky-300 bg-sky-500/15 border-sky-500/30", hint: "قسمه «أخرى» أو فارغ" },
    duplicate: { label: "مكررة", tone: "text-muted-foreground bg-muted/60 border-border", hint: "نفس الاسم مرتين بنفس الفرع" },
};
export const ALERT_ORDER: AlertKind[] = ["loss", "negative", "low_margin", "high_margin", "no_sell", "no_cost", "no_supplier", "no_category", "duplicate"];

/** Margin on the selling price, for dinar-bought items with both prices; null otherwise. */
export function marginOf(i: RuleItem): number | null {
    const sell = Number(i.sell_price || 0), cost = Number(i.purchase_price || 0);
    if (i.purchase_currency === "USD" || sell <= 0 || cost <= 0) return null;
    return (sell - cost) / sell;
}

export const normName = (s: string) => s.trim().replace(/\s+/g, " ").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").toLowerCase();

export function itemAlerts(i: RuleItem, opts: { sell: boolean; cost: boolean; otherCategoryId: string | null; duplicate: boolean }): ItemAlert[] {
    const out: ItemAlert[] = [];
    const m = opts.sell && opts.cost ? marginOf(i) : null;
    if (m !== null && m < 0) out.push({ kind: "loss", text: `خسارة ${Math.round(-m * 100)}% بكل بيعة` });
    if (Number(i.quantity) < 0) out.push({ kind: "negative", text: "الرصيد بالسالب" });
    if (m !== null && m >= 0 && m < 0.1) out.push({ kind: "low_margin", text: `هامش ${Math.round(m * 100)}%` });
    if (m !== null && m > 0.75) out.push({ kind: "high_margin", text: `هامش ${Math.round(m * 100)}%` });
    if (opts.sell && !(Number(i.sell_price) > 0)) out.push({ kind: "no_sell", text: ALERTS.no_sell.hint });
    if (opts.cost && !(Number(i.purchase_price) > 0)) out.push({ kind: "no_cost", text: ALERTS.no_cost.hint });
    if (!i.supplier?.trim()) out.push({ kind: "no_supplier", text: ALERTS.no_supplier.hint });
    if (!i.main_category_id || i.main_category_id === opts.otherCategoryId) out.push({ kind: "no_category", text: ALERTS.no_category.hint });
    if (opts.duplicate) out.push({ kind: "duplicate", text: ALERTS.duplicate.hint });
    return out;
}

// ── Decision: buy / monitor / to sales ──────────────────────────────────────────────────────────

export type Decision = "buy" | "watch" | "sales" | "idle";
export const DECISIONS: Record<Decision, { label: string; tone: string }> = {
    buy: { label: "يحتاج شراء", tone: "text-amber-300 bg-amber-500/15 border-amber-500/30" },
    watch: { label: "تحت المراقبة", tone: "text-emerald-300 bg-emerald-500/15 border-emerald-500/30" },
    sales: { label: "لقسم المبيعات (تصريف)", tone: "text-sky-300 bg-sky-500/15 border-sky-500/30" },
    idle: { label: "ماكو حركة ولا رصيد", tone: "text-muted-foreground bg-muted/60 border-border" },
};

/** Purchasing settings: stock for `coverDays` at the period's pace, raised by `growth` (0.1 = +10%). */
export type BuyPlan = { coverDays: number; growth: number };

/**
 * rate: stock units sold per day in the period; sold: any sale in the period.
 * buy   — it sells and its stock lasts less than the cover days (or is out): order up to the cover;
 * watch — it sells and the stock is enough;
 * sales — it has stock and did not sell: the sales department clears it;
 * idle  — no stock, no sales.
 */
export function decide(qty: number, min: number, rate: number, sold: boolean, plan: BuyPlan): { kind: Decision; order: number; cover: number | null } {
    const have = Math.max(0, qty);
    const cover = rate > 0 ? have / rate : null;
    if (sold && rate > 0) {
        const want = Math.max(min, rate * plan.coverDays * (1 + plan.growth));
        if (have < want && (cover === null || cover < plan.coverDays)) return { kind: "buy", order: Math.max(1, Math.ceil(want - have)), cover };
        return { kind: "watch", order: 0, cover };
    }
    if (have > 0) return { kind: sold ? "watch" : "sales", order: 0, cover };
    return { kind: "idle", order: 0, cover };
}
