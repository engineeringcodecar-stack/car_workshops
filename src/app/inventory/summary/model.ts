// What the six sub-tabs of «الملخص المخزني» work out from one answer of inventory_insights(p_days)
// (migration 20261251): every stock item of every branch with its sales in the period, last sale,
// sales of the last 365 days and last count. Nothing here is saved.
// The rules are the manager's (branch claude/adoring-bell-b80frt, itemRules / StagnantPlan / AlertsAndCount),
// on our numbers: sales and the last sale from sales_ledger, and one stagnant definition everywhere,
// the server's (stock, created more than N days ago, no sale in the last N days; N = the period button).
import { formatInventoryStock, getBaseUnit, type InventoryPackaging } from "@/lib/inventory";

export type Item = {
    id: string; branch: string; name: string; itemCode: string | null; murabba: string | null;
    cat: string | null; brand: string | null; supplier: string | null; store: string | null; location: string | null;
    qty: number; min: number;
    sell: number | null; cost: number | null; currency: "IQD" | "USD"; created: string | null;
    /** Period: quantity sold (the item's unit), sales (IQD), profit (IQD; null without the price permission), lines without profit. */
    pq: number; ps: number; pp: number | null; pu: number;
    last: string | null; year: number; counted: string | null; stagnant: boolean; badUnitLines: number;
    pkg: InventoryPackaging;
    /** Set when the record's unit does not fit the item (a tyre in «لتر»): the unit as recorded; pkg then counts in «قطعة». */
    wrongUnit: string | null;
};
export type Insights = {
    days: number; periodFrom: string; sell: boolean; money: boolean; ledgerFrom: string | null;
    categories: { id: string; name: string; isService: boolean }[];
    brands: { id: string; name: string }[];
    items: Item[];
};

type Raw = {
    days: number; period_from: string; sell: boolean; money: boolean; ledger_from: string | null;
    categories: [string, string, boolean][]; brands: [string, string][]; items: unknown[][];
};
const num = (v: unknown) => (v == null ? 0 : Number(v) || 0);
const numOrNull = (v: unknown) => (v == null ? null : Number(v));
const str = (v: unknown) => (v == null || v === "" ? null : String(v));

// A countable item (a tyre, a battery, a filter…) recorded with a single package that is a liquid or a box
// («2 لتر» for a tyre, «251 كارتون» for a block): Murabba's sheet put one there. With no second package the
// number counts the item itself, so the screens say «قطعة» and «تنبيهات المواد» lists the record to fix.
// Nothing is changed in the data.
const LOOSE_UNITS = new Set(["لتر", "كارتون", "غالون", "دبة", "برميل", "سطل"]);
const COUNTABLE_CATS = new Set(["إطارات", "بطاريات", "دسكات وفرامل", "بلكات", "فلاتر", "ماسحات"]);
const COUNTABLE_NAME = /(اطار|إطار|بطارية|بطاريه|دسك|فحمات|بلك|سبيس|بلوك|فلتر|ماسحة|مساحة)/;
export function wrongUnitOf(pkg: InventoryPackaging, name: string, catName: string | null): string | null {
    const u = getBaseUnit(pkg);
    if (pkg.unit2 || !LOOSE_UNITS.has(u)) return null;
    return (catName && COUNTABLE_CATS.has(catName)) || COUNTABLE_NAME.test(name) ? u : null;
}
export function fixPkg(pkg: InventoryPackaging, wrong: string | null): InventoryPackaging {
    return wrong ? { ...pkg, base_unit: "قطعة", unit1: "قطعة" } : pkg;
}

export function parseInsights(r: Raw): Insights {
    const catNames = new Map((r.categories || []).map(([id, name]) => [id, name]));
    return {
        days: r.days, periodFrom: r.period_from, sell: r.sell, money: r.money, ledgerFrom: r.ledger_from,
        categories: (r.categories || []).map(([id, name, s]) => ({ id, name, isService: !!s })),
        brands: (r.brands || []).map(([id, name]) => ({ id, name })),
        items: (r.items || []).map(a => {
            const qty = num(a[11]);
            return {
                id: String(a[0]), branch: String(a[1]), name: String(a[2] ?? ""), itemCode: str(a[3]), murabba: str(a[4]),
                cat: str(a[6]), brand: str(a[7]), supplier: str(a[8]), store: str(a[9]), location: str(a[10]),
                qty, min: num(a[12]), sell: numOrNull(a[13]), cost: numOrNull(a[14]), currency: a[15] === "USD" ? "USD" : "IQD",
                created: str(a[16]), pq: num(a[17]), ps: num(a[18]), pp: numOrNull(a[19]), pu: num(a[20]),
                last: str(a[21]), year: num(a[22]), counted: str(a[23]), stagnant: !!a[24], badUnitLines: num(a[25]),
                ...(() => {
                    const pkg = { quantity: qty, base_unit: str(a[5]), unit1: str(a[26]), unit2: str(a[27]), unit3: str(a[28]), unit1_to_unit2: numOrNull(a[29]), unit2_to_unit3: numOrNull(a[30]) };
                    const wrong = wrongUnitOf(pkg, String(a[2] ?? ""), a[6] ? catNames.get(String(a[6])) ?? null : null);
                    return { pkg: fixPkg(pkg, wrong), wrongUnit: wrong };
                })(),
            };
        }),
    };
}

// ── Units: the item's own, the way the inventory page shows a stock («2 كارتون و 3 لتر») ──────────────
export const unitOf = (i: { pkg: InventoryPackaging }) => getBaseUnit(i.pkg);
export function stockText(i: { pkg: InventoryPackaging }, qty?: number) {
    try { return formatInventoryStock({ ...i.pkg, quantity: qty ?? i.pkg.quantity }); }
    catch { return `${fmtQty(Number(qty ?? i.pkg.quantity))} ${unitOf(i)}`; }
}
/** A quantity in the item's unit: whole numbers as they are, otherwise two decimals at most. */
export const fmtQty = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-US") : (Math.round(n * 100) / 100).toLocaleString("en-US"));
export const qtyText = (i: { pkg: InventoryPackaging }, n: number) => `${fmtQty(n)} ${unitOf(i)}`;
export const codeOf = (i: Item) => i.murabba || i.itemCode || "";

// ── Days ──────────────────────────────────────────────────────────────────────────────────────────────
const DAY = 86400000;
export const today = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Baghdad" }));
export const daysSince = (iso: string | null) => (iso ? Math.max(0, Math.floor((today().getTime() - new Date(`${iso.slice(0, 10)}T00:00:00`).getTime()) / DAY)) : null);
/** The days the pace is worked over: the period, or less when the sales record starts later. */
export function paceDays(ins: Insights) {
    const fromLedger = ins.ledgerFrom ? (daysSince(ins.ledgerFrom) ?? 0) + 1 : ins.days;
    return Math.max(1, Math.min(ins.days, fromLedger));
}

// ── Names: the same item in other branches (as inventory_norm on the server) ──────────────────────────
export const normName = (s: string) => s.toLowerCase()
    .replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[ـًٌٍَُِّْ]/g, "")
    .replace(/[^a-z0-9ء-يٱ-ۓ]+/g, " ").trim();

export function byName(items: Item[]) {
    const m = new Map<string, Item[]>();
    for (const i of items) { const k = normName(i.name); const g = m.get(k); if (g) g.push(i); else m.set(k, [i]); }
    return m;
}

// ── Stock status ─────────────────────────────────────────────────────────────────────────────────────
export type Status = "all" | "available" | "low" | "out" | "stagnant" | "negative";
export const STATUS: Record<Status, { label: string; hint: string; tone: string }> = {
    all: { label: "كل المواد", hint: "كل سجلات المواد، حتى اللي رصيدها صفر (بدون الخدمات)", tone: "text-sky-500 bg-sky-500/10" },
    available: { label: "متوفرة", hint: "رصيدها فوق الحد الأدنى", tone: "text-emerald-500 bg-emerald-500/10" },
    low: { label: "منخفضة", hint: "رصيدها موجب ووصل الحد الأدنى أو أقل", tone: "text-amber-500 bg-amber-500/10" },
    out: { label: "نافدة", hint: "رصيدها صفر", tone: "text-orange-500 bg-orange-500/10" },
    stagnant: { label: "راكدة", hint: "بيها رصيد وما انباعت بالفترة", tone: "text-amber-600 bg-amber-600/10" },
    negative: { label: "سالبة", hint: "انباع أكثر من الموجود: تحتاج جرد", tone: "text-red-500 bg-red-500/10" },
};
export const STATUS_ORDER: Status[] = ["all", "available", "low", "out", "stagnant", "negative"];
export function inStatus(i: Item, s: Status) {
    switch (s) {
        case "all": return true;
        case "available": return i.qty > 0 && !(i.min > 0 && i.qty <= i.min);
        case "low": return i.qty > 0 && i.min > 0 && i.qty <= i.min;
        case "out": return i.qty === 0;
        case "stagnant": return i.stagnant;
        case "negative": return i.qty < 0;
    }
}

/** Purchase value of the stock: dinars and dollars apart, never added (owner rule). */
export function valueOf(i: Item) {
    const v = i.qty > 0 && i.cost ? i.qty * i.cost : 0;
    return i.currency === "USD" ? { iqd: 0, usd: v } : { iqd: v, usd: 0 };
}

// ── Purchasing: buy / watch / to sales ───────────────────────────────────────────────────────────────
export type Decision = "buy" | "watch" | "sales" | "idle";
export type BuyPlan = { cover: number; growth: number };
export const COVER = [15, 30, 45, 60, 90];
export const GROWTH = [0, 10, 20, 30, 50];

/**
 * rate: units sold per day in the period.
 * buy   — it sells and its stock lasts less than the cover days (or is out): order up to the cover;
 * watch — it sells and the stock is enough;
 * sales — it has stock and did not sell: the sales department clears it;
 * idle  — no stock, no sales.
 */
export function decide(i: Item, rate: number, plan: BuyPlan): { kind: Decision; order: number; cover: number | null; want: number } {
    const have = Math.max(0, i.qty);
    const cover = rate > 0 ? have / rate : null;
    const want = Math.max(i.min, rate * plan.cover * (1 + plan.growth / 100));
    if (i.pq > 0 && rate > 0) {
        if (have < want && (cover === null || cover < plan.cover)) return { kind: "buy", order: Math.max(1, Math.ceil(want - have)), cover, want };
        return { kind: "watch", order: 0, cover, want };
    }
    // To the sales department only what is stagnant (the one definition): a new item that has not sold yet is watched.
    if (have > 0) return { kind: i.stagnant ? "sales" : "watch", order: 0, cover, want };
    return { kind: "idle", order: 0, cover, want };
}

// ── Stagnant: what to do with it ─────────────────────────────────────────────────────────────────────
export type Action = "transfer" | "offer" | "discount" | "watch";
export const ACTIONS: Record<Action, { label: string; hint: string; tone: string }> = {
    transfer: { label: "نقل لفرع يبيعها", hint: "نفس المادة انباعت بفرع ثاني بالفترة: تنقل بدون صرف فلوس", tone: "text-sky-600 dark:text-sky-400 bg-sky-500/10 border-sky-500/30" },
    offer: { label: "باقة صيانة", hint: "مادة استهلاكية (زيت، فلتر، سوائل…): المشرفين يعرضوها ويه الصيانة", tone: "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/30" },
    discount: { label: "عرض سعر", hint: "قيمتها عالية أو عمرها أكثر من سنة: عرض لقسم المبيعات", tone: "text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/30" },
    watch: { label: "مراقبة", hint: "قيمتها قليلة: تنترك وتنشاف بعدين", tone: "text-muted-foreground bg-muted/60 border-border" },
};
export const ACTION_ORDER: Action[] = ["transfer", "offer", "discount", "watch"];
const CONSUMABLE = /زيت|زيوت|فلتر|فلاتر|سوائل|سائل|بواجي|بلك|دهن|شحم|منظف|ماء راديتر|مضاف/;
export type AgeBucket = "lt3" | "3to6" | "6to12" | "gt12";
export const AGES: Record<AgeBucket, string> = { lt3: "أقل من 3 أشهر", "3to6": "3–6 أشهر", "6to12": "6–12 شهر", gt12: "أكثر من سنة" };
export const AGE_ORDER: AgeBucket[] = ["lt3", "3to6", "6to12", "gt12"];
/** How long it has been still: since its last sale, or since it was added when it never sold. */
export const stillDays = (i: Item) => daysSince(i.last ?? i.created);
export function ageOf(i: Item): AgeBucket {
    const d = stillDays(i) ?? 0;
    return d < 90 ? "lt3" : d < 180 ? "3to6" : d < 365 ? "6to12" : "gt12";
}

export type PlanRow = { item: Item; action: Action; why: string; target: Item | null; price: number | null; priceNote: string | null };
/**
 * The manager's order: transfer (it sold elsewhere) → service package (a consumable) → price offer (much money in
 * it, or older than a year) → watch. The offer price: 15% off, never under the purchase price + 5%
 * (owner, 2026-12-20); rounded up to 250 dinars, only when it is under today's price.
 */
export function planOf(i: Item, sameName: Item[], catName: string, branchName: (id: string) => string, money: boolean): PlanRow {
    const target = sameName.filter(o => o.branch !== i.branch && o.pq > 0).sort((a, b) => b.pq - a.pq)[0] ?? null;
    const v = valueOf(i);
    const high = money ? v.iqd >= 250_000 || v.usd >= 200 : i.qty >= 10;
    const old = (daysSince(i.created) ?? 0) > 365;
    let action: Action, why: string;
    if (target) { action = "transfer"; why = `انقلها لـ${branchName(target.branch)}: باعت ${qtyText(target, target.pq)} بالفترة`; }
    else if (CONSUMABLE.test(`${catName} ${i.name}`)) { action = "offer"; why = "تنعرض ويه الصيانة على سيارات الساحة"; }
    else if (high || old) { action = "discount"; why = i.last ? "عرض سعر للزبائن: آخر بيع قبل فترة طويلة" : "عرض سعر: ما انباعت أبداً بالسجل"; }
    else { action = "watch"; why = "قيمتها قليلة: راقبها"; }
    let price: number | null = null, priceNote: string | null = null;
    if ((action === "offer" || action === "discount") && i.sell && i.sell > 0) {
        const floor = i.currency === "IQD" && i.cost && i.cost > 0 ? i.cost * 1.05 : 0;
        const p = Math.ceil(Math.max(i.sell * 0.85, floor) / 250) * 250;
        if (p < i.sell) price = p;
        else priceNote = "ما ينزل: سعر الشراء قريب من البيع";
    }
    return { item: i, action, why, target, price, priceNote };
}

// ── Counting: ABC by 365-day sales, a cycle per class ────────────────────────────────────────────────
export type Cls = "A" | "B" | "C";
export const CYCLE: Record<Cls, number> = { A: 4, B: 13, C: 26 };   // weeks
export type CountRow = { item: Item; cls: Cls; due: boolean; urgent: boolean; weeks: number | null };
/**
 * One branch. Ranked by 365-day sales money: A = the items that bring the first 80%, B the next 15%, C the rest
 * (and what did not sell). Due: not counted («استيراد رصيد») within its cycle; never counted: spread over the
 * cycle's weeks, so a few are counted each week. A negative stock is counted now.
 */
export function countPlan(items: Item[]): CountRow[] {
    const ranked = items.filter(i => i.year > 0 || i.qty !== 0).sort((a, b) => b.year - a.year || a.name.localeCompare(b.name, "ar"));
    const total = ranked.reduce((s, i) => s + i.year, 0);
    const week = Math.floor(today().getTime() / (7 * DAY));
    const seen: Record<Cls, number> = { A: 0, B: 0, C: 0 };
    let acc = 0;
    return ranked.map(i => {
        const cls: Cls = i.year > 0 && acc < total * 0.8 ? "A" : i.year > 0 && acc < total * 0.95 ? "B" : "C";
        acc += i.year;
        const k = seen[cls]++, cycle = CYCLE[cls];
        const d = daysSince(i.counted);
        const weeks = d == null ? null : Math.floor(d / 7);
        const due = weeks == null ? k % cycle === week % cycle : weeks >= cycle;
        return { item: i, cls, due, urgent: i.qty < 0, weeks };
    });
}

// ── Alerts: what is missing or wrong in the item's record ───────────────────────────────────────────
export type AlertKind = "loss" | "negative" | "low_margin" | "high_margin" | "no_sell" | "no_cost" | "no_supplier" | "no_category" | "wrong_unit" | "duplicate";
export const ALERTS: Record<AlertKind, { label: string; hint: string; tone: string }> = {
    loss: { label: "بيع بخسارة", hint: "سعر البيع أقل من سعر الشراء", tone: "text-red-600 dark:text-red-400 bg-red-500/10 border-red-500/30" },
    negative: { label: "رصيد سالب", hint: "انباع أكثر من الموجود: يحتاج جرد", tone: "text-red-600 dark:text-red-400 bg-red-500/10 border-red-500/30" },
    low_margin: { label: "هامش أقل من 10%", hint: "الربح أقل من 10% من سعر البيع", tone: "text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/30" },
    high_margin: { label: "هامش أكثر من 75%", hint: "الربح أكثر من 75% من سعر البيع: تأكد من السعر", tone: "text-violet-600 dark:text-violet-400 bg-violet-500/10 border-violet-500/30" },
    no_sell: { label: "بدون سعر بيع", hint: "ما إلها سعر بيع", tone: "text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/30" },
    no_cost: { label: "بدون سعر شراء", hint: "ما ينحسب ربحها ولا قيمتها", tone: "text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/30" },
    no_supplier: { label: "بدون مورد", hint: "ما نعرف منين نشتريها", tone: "text-sky-600 dark:text-sky-400 bg-sky-500/10 border-sky-500/30" },
    no_category: { label: "بدون صنف", hint: "قسمها فارغ أو «أخرى»", tone: "text-sky-600 dark:text-sky-400 bg-sky-500/10 border-sky-500/30" },
    wrong_unit: { label: "وحدة غير مناسبة", hint: "مادة تنعد بالقطعة ومسجلة بلتر أو كارتون أو دبة: تنعرض «قطعة» بالملخص لحد ما تنصلح", tone: "text-sky-600 dark:text-sky-400 bg-sky-500/10 border-sky-500/30" },
    duplicate: { label: "اسم مكرر", hint: "نفس الاسم مرتين أو أكثر بنفس الفرع", tone: "text-muted-foreground bg-muted/60 border-border" },
};
export const ALERT_ORDER: AlertKind[] = ["loss", "negative", "low_margin", "high_margin", "no_sell", "no_cost", "no_supplier", "no_category", "wrong_unit", "duplicate"];

/** Margin on the selling price: dinar-bought items with both prices; null otherwise (dollars are never turned into dinars). */
export function marginOf(i: Item): number | null {
    if (i.currency === "USD" || !i.sell || i.sell <= 0 || !i.cost || i.cost <= 0) return null;
    return (i.sell - i.cost) / i.sell;
}
export function duplicatesOf(items: Item[]) {
    const seen = new Map<string, string>(), dup = new Set<string>();
    for (const i of items) {
        const k = `${i.branch}|${normName(i.name)}`, first = seen.get(k);
        if (first) { dup.add(first); dup.add(i.id); } else seen.set(k, i.id);
    }
    return dup;
}
export function alertsOf(i: Item, ctx: { sell: boolean; money: boolean; otherCat: string | null; dup: Set<string> }): AlertKind[] {
    const out: AlertKind[] = [];
    const m = ctx.sell && ctx.money ? marginOf(i) : null;
    if (m !== null && m < 0) out.push("loss");
    if (i.qty < 0) out.push("negative");
    if (m !== null && m >= 0 && m < 0.1) out.push("low_margin");
    if (m !== null && m > 0.75) out.push("high_margin");
    if (ctx.sell && !(Number(i.sell) > 0)) out.push("no_sell");
    if (ctx.money && !(Number(i.cost) > 0)) out.push("no_cost");
    if (!i.supplier) out.push("no_supplier");
    if (!i.cat || i.cat === ctx.otherCat) out.push("no_category");
    if (i.wrongUnit) out.push("wrong_unit");
    if (ctx.dup.has(i.id)) out.push("duplicate");
    return out;
}
export const marginText = (i: Item) => { const m = marginOf(i); return m == null ? null : `${Math.round(m * 100)}%`; };
