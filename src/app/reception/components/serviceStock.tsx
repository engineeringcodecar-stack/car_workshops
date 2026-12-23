"use client";

// Picking a service's material (اسم المادة) from the branch stock, with its packaging.
// The link lives on the service entry (entry.stock[field]) — not in details, whose values are
// shown as text on the floor — and the packaging is kept in details (pack / pack_N) so it prints.
// The database deducts linked materials when the order is finished (20261130_service_stock.sql).
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { fetchAllPaged } from "@/lib/paged";
import { formatInventoryStock, getBaseUnit, hasNoStock, isServiceKind, packagingOptions, withItemKind, type InventoryPackaging } from "@/lib/inventory";
import { matchesWords, searchWords } from "@/lib/textMatch";
import { exactName } from "@/lib/murabbaImport";

export type StockItem = InventoryPackaging & { id: string; name: string; item_code: string | null; murabba_id: string | null; category?: string | null; item_kind?: string | null };
export type StockLink = { inventory_id: string; name: string; packageUnit: string; service?: boolean };
type Entry = { details: Record<string, string>; price: string; stock?: Record<string, StockLink> };

/** Every stock item of a branch with its packaging, paged past the 1,000-row cap. */
export function fetchBranchStock<T>(branchId: string): Promise<T[]> {
    return withItemKind(extra => fetchAllPaged<T>((from, to) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- packaging columns are not in the generated types yet
        (supabase as any).from("inventory")
            .select("id,item_code,murabba_id,name,category,quantity,sell_price,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,price_unit1,price_unit2,price_unit3" + extra)
            .eq("branch_id", branchId).order("name").order("id").range(from, to)));
}

/** The branch's stock (every item, including ones at 0 so an old order still finds its item). */
export function useBranchStock(branchId: string) {
    const [items, setItems] = useState<StockItem[]>([]);
    const [loadedFor, setLoadedFor] = useState<string | null>(null);
    useEffect(() => {
        if (!branchId) return;
        let cancelled = false;
        fetchBranchStock<StockItem>(branchId)
            .then(rows => { if (!cancelled) { setItems(rows); setLoadedFor(branchId); } })
            .catch(() => { if (!cancelled) { setItems([]); setLoadedFor(branchId); } });
        return () => { cancelled = true; };
    }, [branchId]);
    const list = useMemo(() => (branchId ? items : []), [items, branchId]);
    const byId = useMemo(() => new Map(list.map(i => [i.id, i])), [list]);
    return { items: list, byId, loaded: !branchId || loadedFor === branchId };
}

// A service (item_kind) has no balance: never «نافد».
const inStock = (i: StockItem) => isServiceKind(i) || Number(i.quantity || 0) > 0;

/** Branch items matching what was typed (name or code), in-stock ones first. Out-of-stock ones are
 *  listed too, marked «نافد», and can be picked: the balance then reads negative (20261215).
 *  Labour and services come after the materials, with their own room in the list (Abbas 2026-12-24). */
export function stockHits(items: StockItem[], text: string, limit = 6): StockItem[] {
    const words = searchWords(text); // every word anywhere, any order, one Arabic spelling
    const all = items.filter(i => matchesWords(words, i.name, i.murabba_id, i.item_code));
    const hit = all.filter(i => !hasNoStock(i));
    return [...[...hit.filter(inStock), ...hit.filter(i => !inStock(i))].slice(0, limit), ...(text.trim() ? all.filter(hasNoStock).slice(0, limit) : [])];
}

/** Under a material typed by hand (not linked to the stock): a new one is refused on save. */
export function OutOfStockTag({ entry, field }: { entry: Entry; field: string }) {
    if (!(entry.details[field] || "").trim() || entry.stock?.[field]) return null;
    return <span className="block mt-0.5 text-xs font-bold text-rose-400">مو من المخزن — اخترها من القائمة</span>;
}

// Materials and labour are picked from the branch stock, never typed (Abbas 2026-12-24). An older order keeps
// the typed materials it was saved with (nothing recorded is changed); only new ones are refused.
type LooseEntry = { status?: string; price?: unknown; details?: Record<string, unknown>; stock?: Record<string, unknown> };
type LooseCustom = { kind?: unknown; label?: unknown; price?: unknown };
type TypedLine = { key: string; name: string };
const isMaterialField = (field: string) => field === "type" || field === "brand" || field.startsWith("prod_");
const customKey = (label: unknown) => "custom|" + exactName(label);

function typedServiceMaterials(services: Record<string, LooseEntry> | null | undefined): TypedLine[] {
    return Object.entries(services || {}).flatMap(([svc, entry]) => {
        if (!entry || (entry.status !== "يحتاج تغيير" && !(Number(entry.price) > 0))) return [];
        return Object.entries(entry.details || {})
            .filter(([field, value]) => isMaterialField(field) && String(value ?? "").trim() && !entry.stock?.[field])
            .map(([, value]) => ({ key: svc + "|" + exactName(value), name: String(value).trim() }));
    });
}

/** The typed lines an order was saved with: they stay allowed while it is edited. */
export function typedLinesOf(payload: { services?: Record<string, LooseEntry>; customServices?: unknown } | null | undefined): Set<string> {
    const customs = Array.isArray(payload?.customServices) ? payload.customServices as LooseCustom[] : [];
    return new Set([...typedServiceMaterials(payload?.services).map(l => l.key), ...customs.filter(c => c?.kind !== "stock").map(c => customKey(c?.label))]);
}

/**
 * Why this order can't be saved yet: a material typed by hand in a service row, or an extra line
 * («حدث صيانة»: labour, a check, a material) that was not picked from the branch stock. Labour is
 * in the stock as «مادة خدمية» (Abbas 2026-12-24). The car wash row has its own fixed types.
 */
export function typedMaterialProblem(services: Record<string, LooseEntry>, customs: LooseCustom[], saved: Set<string> = new Set()): string | null {
    const typed = typedServiceMaterials(services).filter(l => !saved.has(l.key)).map(l => l.name);
    const loose = customs.filter(c => c.kind !== "stock" && c.kind !== "carWash" && !saved.has(customKey(c.label)));
    const extra = loose.map(c => String(c.label ?? "").trim()).filter(Boolean);
    const names = Array.from(new Set([...typed, ...extra]));
    if (names.length > 0) return `لازم تنختار من المخزن، مو كتابة باليد: ${names.map(n => `«${n}»`).join("، ")}. اكتب جزء من الاسم واختره من القائمة. إذا ما يطلع، لازم ينضاف لمخزن الفرع أول (الأجور تنضاف كمادة خدمية).`;
    if (loose.some(c => Number(c.price) > 0)) return "بأحداث الصيانة سطر بيه سعر وبدون اسم. اختر الخدمة من المخزن أو احذف السطر.";
    return null;
}

/** What an extra line may be: the branch's services and labour first (all of them listed before
 *  anything is typed), then its materials. */
export function extraLineHits(items: StockItem[], text: string, limit = 12): StockItem[] {
    const words = searchWords(text);
    const hit = items.filter(i => matchesWords(words, i.name, i.murabba_id, i.item_code));
    const services = hit.filter(isServiceKind);
    return text.trim() ? [...services, ...hit.filter(i => !isServiceKind(i))].slice(0, limit) : services;
}

const packKey = (field: string) => field.startsWith("prod_") ? field.replace("prod_", "pack_") : "pack";
const unitPriceKey = (field: string) => field.startsWith("prod_") ? field.replace("prod_", "price_") : "unitPrice";

function recompute(field: string, details: Record<string, string>, fallback: string): string {
    if (field.startsWith("prod_")) {
        let sum = 0;
        for (const k of Object.keys(details)) if (k.startsWith("price_")) sum += (Number(details[k] || 0)) * ((Number(details[k.replace("price_", "qty_")] || 0)) || 1);
        return sum > 0 ? String(Math.round(sum)) : "";
    }
    const q = parseFloat(details.qty || details.liters), up = parseFloat(details.unitPrice);
    if (!isNaN(up) && up > 0) return String(Math.round(!isNaN(q) && q > 0 ? q * up : up));
    return fallback;
}

/** Link field to a stock item in a packaging (the base unit by default); fills name, packaging and price. */
export function linkStock<T extends Entry>(entry: T, field: string, item: StockItem, unit?: string): T {
    const pack = unit || getBaseUnit(item);
    const price = packagingOptions(item).find(o => o.unit === pack)?.price;
    const details = { ...entry.details, [field]: item.name, [packKey(field)]: pack, [unitPriceKey(field)]: price != null ? String(price) : "" };
    return { ...entry, details, price: recompute(field, details, entry.price), stock: { ...(entry.stock || {}), [field]: { inventory_id: item.id, name: item.name, packageUnit: pack, ...(isServiceKind(item) ? { service: true } : {}) } } };
}

/** Drop the link when the material's name was changed by hand (or the row removed). */
export function unlinkIfRenamed<T extends Entry>(entry: T, field: string): T {
    const link = entry.stock?.[field];
    if (!link || (entry.details[field] ?? "") === link.name) return entry;
    const stock = { ...entry.stock };
    delete stock[field];
    const details = { ...entry.details };
    delete details[packKey(field)];
    return { ...entry, details, stock };
}

/** The unit price of a linked material is the stock's; a service's («مادة خدمية») is set on the order. */
export const priceLocked = (entry: Entry, field?: string) =>
    field ? !!entry.stock?.[field] && !entry.stock[field].service : Object.values(entry.stock || {}).some(l => !l.service);

/** Field list with a «التعبئة» pseudo-field right after a linked material name. */
export const PACK_FIELD = "__pack";
export function withPackField<F extends { key: string; label: string; listId?: string }>(fields: F[], entry: Entry): (F | { key: string; label: string; forField: string })[] {
    const out: (F | { key: string; label: string; forField: string })[] = [];
    for (const f of fields) {
        out.push(f);
        if (entry.stock?.[f.key]) out.push({ key: PACK_FIELD, label: "التعبئة", forField: f.key });
    }
    return out;
}

/** Stock matches shown at the top of a material's suggestion list. */
export function StockHitList({ hits, onPick, showPrice = false }: { hits: StockItem[]; showPrice?: boolean; onPick: (item: StockItem) => void }) {
    if (!hits.length) return null;
    return <>
        <div className="px-3 pt-2 pb-1 text-xs font-bold text-emerald-400">من مخزن الفرع</div>
        {hits.map(it => (
            <button key={it.id} type="button" className="suggestion-item" onMouseDown={() => onPick(it)}
                title={inStock(it) ? undefined : "لا يوجد رصيد: تُضاف ويصبح رصيدها بالسالب"}>
                <span className="font-bold truncate text-right flex-1">{it.name}</span>
                <div className="flex items-center gap-1.5 shrink-0" dir="ltr">
                    {isServiceKind(it) ? <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground" dir="rtl">خدمة{showPrice && Number(it.sell_price) > 0 ? ` — ${Number(it.sell_price).toLocaleString("en-US")}` : ""}</span>
                        : inStock(it) ? <span className="suggestion-price">{formatInventoryStock(it)}</span>
                        : <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-bold text-amber-400" dir="rtl">نافد{Number(it.quantity) < 0 ? ` (${formatInventoryStock(it)})` : ""}</span>}
                    {(it.murabba_id || it.item_code) && <span className="suggestion-serial">{it.murabba_id || it.item_code}</span>}
                </div>
            </button>
        ))}
    </>;
}

/** Packaging choice for a linked material, each with its own price. */
export function PackSelect({ item, value, onChange, className = "" }: { item: StockItem | undefined; value: string; onChange: (unit: string) => void; className?: string }) {
    const options = item ? packagingOptions(item) : [];
    return (
        <select aria-label="التعبئة" title="التعبئة" value={value} onChange={e => onChange(e.target.value)}
            className={`input-field text-xs py-1.5 border-emerald-500/40 ${className}`}>
            {!options.some(o => o.unit === value) && <option value={value}>{value}</option>}
            {options.map(o => <option key={o.unit} value={o.unit} disabled={o.price === null}>
                {o.unit}{o.price === null ? " — بدون سعر" : ` — ${o.price.toLocaleString("en-US")} د.ع`}
            </option>)}
        </select>
    );
}
