"use client";

// «مواد من المخزن» on a work order: materials picked from the branch stock by packaging.
// Each one is kept as a customServices line (kind "stock") so the invoice, the print, the audit
// and every total show it like any other line; the database deducts it from stock when the
// order is finished and gives it back if the order is reopened, cancelled or deleted
// (migration 20261129_work_order_stock.sql).
//
// Every item of the branch is listed and can be added, even with no balance left: the balance then
// reads negative (20261215_negative_stock.sql). One at zero or below is marked «نافد» and keeps a
// «طلب توفير» button that opens a parts request for it.
import { useEffect, useMemo, useState } from "react";
import { formatInventoryStock, packagingOptions, getBaseUnit, isServiceItem, isServiceKind, type InventoryPackaging } from "@/lib/inventory";
import { decimalsOnly, digitsOnly, withCommas, withCommasDecimal } from "@/lib/format";
import { supabase } from "@/lib/supabase";
import { extraLineHits, fetchBranchStock, StockHitList, type StockItem } from "./serviceStock";
import { showWarning } from "@/lib/alerts";
import PartsRequestModal, { type RequestDraft } from "@/components/PartsRequestModal";
import { Package, Plus, Trash2, PackageSearch } from "lucide-react";
import { matchesWords, searchWords } from "@/lib/textMatch";

export type StockLine = {
    id: string; kind: "stock"; label: string; status: string; qty: string; price: string; notes?: string;
    stock: { inventory_id: string; name: string; code: string | null; packageUnit: string; qty: string; unitPrice: string; service?: boolean };
};
type Item = InventoryPackaging & { id: string; name: string; item_code: string | null; murabba_id: string | null; category?: string | null; item_kind?: string | null };

export const isStockLine = (line: unknown): line is StockLine =>
    !!line && typeof line === "object" && (line as { kind?: unknown }).kind === "stock";

const newId = () => `stock-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Date.now().toString(36)}`;
const inStock = (i: { quantity?: unknown }) => Number(i.quantity || 0) > 0;

function makeLine(item: { id: string; name: string; code: string | null }, unit: string, qty: string, unitPrice: number, id = newId()): StockLine {
    const q = parseFloat(qty) || 0;
    return {
        id, kind: "stock", label: `${item.name} — ${unit}`, status: "", qty, notes: "",
        price: String(Math.round(q * unitPrice)),
        stock: { inventory_id: item.id, name: item.name, code: item.code, packageUnit: unit, qty, unitPrice: String(unitPrice) },
    };
}

/** Labour or a service picked from the stock («مادة خدمية»): no balance, and its price is set per order. */
export const isServiceLine = (line: unknown): line is StockLine => isStockLine(line) && line.stock.service === true;
/** A material line: what the «مواد إضافية من المخزن» section lists. */
export const isMaterialLine = (line: unknown): line is StockLine => isStockLine(line) && line.stock.service !== true;

/** The stock line of an item picked for the order: its stock price, or 0 for a service with no price yet.
 *  A service keeps the unit price already written on the row (typedPrice). */
export function stockLineOf(item: StockItem, qty = "1", typedPrice = ""): StockLine | null {
    const unit = getBaseUnit(item), service = isServiceKind(item);
    const price = packagingOptions(item).find(o => o.unit === unit)?.price ?? (service ? 0 : null);
    if (price === null) { showWarning("المادة بدون سعر", `«${item.name}» ما إلها سعر بالمخزن. لازم ينضاف سعرها أول.`); return null; }
    const line = makeLine({ id: item.id, name: item.name, code: item.murabba_id || item.item_code }, unit, Number(qty) > 0 ? qty : "1", price);
    if (!service) return line;
    const picked = { ...line, label: item.name, stock: { ...line.stock, service: true } };
    return Number(typedPrice) > 0 ? repriceServiceLine(picked, { unitPrice: typedPrice }) : picked;
}

/** The stock line that replaces a typed row («حدث صيانة») once its item is picked: its count and note stay. */
export function extraLineOf(item: StockItem, row: { price: string; qty?: string; notes?: string }): StockLine | null {
    const line = stockLineOf(item, row.qty, Number(row.qty || 1) === 1 ? row.price : "");
    return line && { ...line, notes: row.notes || "" };
}

/** Another quantity or unit price for a service line. The price belongs to this order only: the stock
 *  price stays as it is, and the database bills the line at the order's price. */
export function repriceServiceLine(line: StockLine, change: { qty?: string; unitPrice?: string }): StockLine {
    const qty = change.qty ?? line.qty, unitPrice = change.unitPrice ?? line.stock.unitPrice;
    return { ...line, qty, price: String(Math.round((parseFloat(qty) || 0) * (parseFloat(unitPrice) || 0))), stock: { ...line.stock, qty, unitPrice } };
}

/** The search box of an extra line («حدث صيانة»): labour, a service or a material, from the branch stock. */
export function ExtraLinePicker({ text, items, onType, onPick }: {
    text: string; items: StockItem[]; onType: (value: string) => void; onPick: (item: StockItem) => void;
}) {
    const [open, setOpen] = useState(false);
    const hits = open ? extraLineHits(items, text) : [];
    return <div className="relative flex-1 min-w-[160px]">
        <input type="text" placeholder="ابحث بالمخزن: أجور، خدمة، أو مادة..." aria-label="اختيار خدمة أو مادة من المخزن" value={text} className="input-field text-xs py-1.5 w-full"
            onChange={e => { onType(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} />
        {text.trim() && <span className="block mt-0.5 text-xs font-bold text-rose-400">مو من المخزن — اخترها من القائمة</span>}
        {hits.length > 0 && <div className="suggestion-dropdown scrollbar-thin"><StockHitList hits={hits} onPick={onPick} showPrice /></div>}
    </div>;
}

/** One picked service on the order: its count, note and unit price can be changed. */
export function ServiceLineRow({ line, onChange, onRemove }: { line: StockLine; onChange: (line: StockLine) => void; onRemove: () => void }) {
    return <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[160px] text-sm font-bold">{line.stock.name}
            {!(Number(line.stock.unitPrice) > 0) && <span className="block text-xs font-bold text-amber-400">بدون سعر — اكتب السعر</span>}
        </div>
        <input type="text" inputMode="decimal" placeholder="الكمية" aria-label={`كمية ${line.stock.name}`} value={withCommasDecimal(line.qty)}
            onChange={e => onChange(repriceServiceLine(line, { qty: decimalsOnly(e.target.value) }))} className="input-field text-xs py-1.5 w-16 text-center" />
        <input type="text" placeholder="ملاحظات..." aria-label={`ملاحظات ${line.stock.name}`} value={line.notes || ""}
            onChange={e => onChange({ ...line, notes: e.target.value })} className="input-field text-xs py-1.5 flex-1 min-w-[120px]" />
        <div className="flex items-center gap-1">
            <input type="text" inputMode="numeric" placeholder="السعر" aria-label={`سعر ${line.stock.name}`} dir="ltr" value={withCommas(line.stock.unitPrice)}
                onChange={e => onChange(repriceServiceLine(line, { unitPrice: digitsOnly(e.target.value) }))} className="input-field text-xs py-1.5 w-24 text-left" />
            <span className="text-xs text-muted-foreground">د.ع</span>
        </div>
        {parseFloat(line.qty) !== 1 && <span className="text-xs font-bold text-muted-foreground">= {Number(line.price || 0).toLocaleString("en-US")}</span>}
        <button type="button" onClick={onRemove} title="حذف" className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors">✕</button>
    </div>;
}

export default function StockMaterials({ branchId, lines, onChange, request, reportId, canAdd = true }: {
    branchId: string; lines: StockLine[]; onChange: (lines: StockLine[]) => void;
    /** false: only the lines already on the order are shown (to see or remove); nothing new is added here. */
    canAdd?: boolean;
    /** The order being edited: what it already took from stock counts as available again. */
    reportId?: string | null;
    /** Customer, car and order a «طلب توفير» is filed for. */
    request?: Omit<RequestDraft, "part_name" | "inventory_id">;
}) {
    const [items, setItems] = useState<Item[]>([]);
    const [loadedFor, setLoadedFor] = useState<string | null>(null);
    const loaded = !branchId || loadedFor === branchId;
    const [search, setSearch] = useState("");
    const [pickId, setPickId] = useState("");
    const [unit, setUnit] = useState("");
    const [qty, setQty] = useState("1");
    const [asking, setAsking] = useState<Item | null>(null);

    useEffect(() => {
        if (!branchId) return;
        let cancelled = false;
        fetchBranchStock<Item>(branchId)
            // Labour and services are not materials: left out of this list.
            .then(rows => { if (!cancelled) { setItems(rows.filter(i => !isServiceItem(i))); setLoadedFor(branchId); } })
            .catch(() => { if (!cancelled) { setItems([]); setLoadedFor(branchId); } });
        return () => { cancelled = true; };
    }, [branchId]);

    // What a FINISHED order already took for these extra materials (its saved stock lines). When it is
    // saved again the database gives that back before taking the new amounts, so it counts as available
    // here. Only this picker's own lines: materials of service rows (e.g. the engine-oil row) are not
    // listed here, so counting them would show stock this picker cannot really use.
    const [heldState, setHeldState] = useState<{ for: string; lines: { inventory_id: string; unit: string; qty: number }[] } | null>(null);
    useEffect(() => {
        if (!reportId) return;
        let cancelled = false;
        supabase.from("inspection_reports").select("status, selected_services").eq("id", reportId).single()
            .then(({ data }) => {
                if (cancelled) return;
                const row = data as { status?: string; selected_services?: unknown } | null;
                const root = (Array.isArray(row?.selected_services) ? row!.selected_services[0] : row?.selected_services) as { customServices?: unknown[] } | undefined;
                const saved = row?.status === "تم الانتهاء" && Array.isArray(root?.customServices) ? root!.customServices.filter(isStockLine) : [];
                setHeldState({ for: reportId, lines: saved.map(l => ({ inventory_id: l.stock.inventory_id, unit: l.stock.packageUnit, qty: parseFloat(l.stock.qty) || 0 })) });
            });
        return () => { cancelled = true; };
    }, [reportId]);

    const byId = useMemo(() => new Map((branchId ? items : []).map(i => [i.id, i])), [items, branchId]);
    const perPackage = (item: Item, packageUnit: string) => packagingOptions(item).find(o => o.unit === packageUnit)?.stockPerUnit || 0;
    // Base-unit stock held by the saved order, per item.
    const held = useMemo(() => {
        const map = new Map<string, number>();
        if (!reportId || heldState?.for !== reportId) return map;
        for (const l of heldState.lines) {
            const item = byId.get(l.inventory_id);
            if (!item) continue;
            const per = packagingOptions(item).find(o => o.unit === l.unit)?.stockPerUnit || 0;
            map.set(l.inventory_id, (map.get(l.inventory_id) || 0) + l.qty * per);
        }
        return map;
    }, [heldState, reportId, byId]);
    /** Stock (in the item's base unit) this order may use: the shelf plus what it already holds. */
    const baseAvailable = (item: Item) => (Number(item.quantity) || 0) + (held.get(item.id) || 0);
    /** Base-unit stock the order's lines of this item add up to — the same item on two lines counts once. */
    const usedBy = (item: Item) => lines.filter(l => l.stock.inventory_id === item.id)
        .reduce((t, l) => t + (parseFloat(l.qty) || 0) * perPackage(item, l.stock.packageUnit), 0);
    const EPS = 1e-9;
    // A service (item_kind) has no balance: always usable, never short.
    const usable = (item: Item) => isServiceKind(item) || baseAvailable(item) > 0;
    // Every item that matches, the ones in stock first.
    const matches = useMemo(() => {
        const words = searchWords(search); // every word anywhere, any order, one Arabic spelling
        const has = (i: Item) => (Number(i.quantity) || 0) + (held.get(i.id) || 0) > 0;
        const hit = [...byId.values()].filter(i => matchesWords(words, i.name, i.murabba_id, i.item_code));
        return [...hit.filter(has), ...hit.filter(i => !has(i))].slice(0, 60);
    }, [byId, search, held]);
    // The branch has items but no balances yet (zero hour): say so above the list.
    const anyInStock = useMemo(() => [...byId.values()].some(inStock), [byId]);
    const picked = pickId ? byId.get(pickId) : undefined;
    const options = picked ? packagingOptions(picked) : [];
    const chosen = options.find(o => o.unit === unit);
    const left = picked ? Math.max(0, baseAvailable(picked) - usedBy(picked)) : 0;
    const tooMuch = !!picked && !isServiceKind(picked) && !!chosen && (parseFloat(qty) || 0) * chosen.stockPerUnit > left + EPS;

    const pick = (item: Item) => {
        setPickId(item.id);
        setUnit(getBaseUnit(item));
    };
    const add = () => {
        if (!picked || !chosen || chosen.price === null || !(parseFloat(qty) > 0)) return;
        onChange([...lines, makeLine({ id: picked.id, name: picked.name, code: picked.murabba_id || picked.item_code }, unit, qty, chosen.price)]);
        setPickId(""); setUnit(""); setQty("1"); setSearch("");
    };
    const setLineQty = (line: StockLine, value: string) =>
        onChange(lines.map(l => l.id === line.id ? makeLine({ id: l.stock.inventory_id, name: l.stock.name, code: l.stock.code }, l.stock.packageUnit, value, parseFloat(l.stock.unitPrice) || 0, l.id) : l));
    const remove = (line: StockLine) => onChange(lines.filter(l => l.id !== line.id));

    return <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
            <span className="font-bold text-sm flex items-center gap-2"><Package size={16} className="text-emerald-400" />مواد إضافية من المخزن</span>
            <span className="text-xs text-muted-foreground">تُخصم من مخزن الفرع عند إنجاز أمر العمل، وتعود للمخزن إذا حُذف الأمر أو أُلغي أو أُعيد فتحه.</span>
        </div>

        {lines.length > 0 && <div className="px-3 pb-3 space-y-2">
            {lines.map(line => {
                const item = byId.get(line.stock.inventory_id);
                const foreign = loaded && !item;
                const short = !!item && !isServiceKind(item) && usedBy(item) > baseAvailable(item) + EPS;
                return <div key={line.id} className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 ${foreign ? "border-rose-500/40 bg-rose-500/5" : short ? "border-amber-500/40 bg-amber-500/5" : "border-border bg-background/40"}`}>
                    <div className="flex-1 min-w-[160px]">
                        <div className="text-sm font-bold">{line.stock.name} <span className="text-muted-foreground font-normal">— {line.stock.packageUnit}</span></div>
                        <div className={`text-xs ${foreign ? "text-rose-400 font-bold" : short ? "text-amber-400 font-bold" : "text-muted-foreground"}`}>{foreign ? "هذه المادة ليست من مخزن هذا الفرع — احذفها واختر من مخزن الفرع"
                            : short ? `الكمية${lines.filter(l => l.stock.inventory_id === item.id).length > 1 ? " (مجموع سطور هذه المادة)" : ""} أكبر من المتوفر (${formatInventoryStock({ ...item, quantity: baseAvailable(item) })}) — عند إنهاء الأمر يصبح رصيدها بالسالب`
                            : `${Number(line.stock.unitPrice).toLocaleString("en-US")} د.ع للـ${line.stock.packageUnit}${item && !isServiceKind(item) ? ` • المتوفر: ${formatInventoryStock(item)}` : ""}`}</div>
                    </div>
                    <input type="text" inputMode="decimal" aria-label="الكمية" value={withCommasDecimal(line.qty)} onChange={e => setLineQty(line, decimalsOnly(e.target.value))} className="input-field text-xs py-1.5 w-20 text-center" />
                    <span className="text-sm font-bold w-28 text-left" dir="ltr">{Number(line.price || 0).toLocaleString("en-US")} د.ع</span>
                    <button type="button" onClick={() => remove(line)} className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg" title="حذف"><Trash2 size={15} /></button>
                </div>;
            })}
        </div>}

        {!canAdd ? null : loaded && byId.size === 0 ? (
            <p className="border-t border-emerald-500/20 px-3 py-2.5 text-xs text-muted-foreground">لا توجد مواد في مخزن هذا الفرع بعد. تظهر هنا بعد تحميل مخزن الفرع.</p>
        ) : <div className="border-t border-emerald-500/20 p-3 space-y-2">
            {loaded && !anyInStock && <p className="text-xs text-amber-400">أرصدة مخزن هذا الفرع لم تُدخل بعد، لذلك كل المواد «نافد» الآن. تُضاف المواد بعد إدخال الجرد، ويمكن طلب توفير أي مادة.</p>}
            <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="ابحث باسم المادة أو رقمها" aria-label="بحث في مخزن الفرع" className="input-field text-xs py-1.5 w-full" />
            <div className="max-h-56 overflow-y-auto rounded-lg border border-border divide-y divide-border/60 bg-background/40">
                {!loaded ? <p className="p-3 text-xs text-muted-foreground">جاري تحميل المخزن...</p>
                    : matches.length === 0 ? <p className="p-3 text-xs text-muted-foreground">لا توجد مادة بهذا الاسم في مخزن الفرع.</p>
                    : matches.map(i => {
                        const out = !usable(i); // نافد: still addable, the balance goes negative
                        const code = i.murabba_id || i.item_code;
                        return <div key={i.id} className={`flex items-center gap-2 px-3 py-2 text-xs cursor-pointer ${pickId === i.id ? "bg-emerald-500/15" : "hover:bg-muted/60"}`}
                            onClick={() => pick(i)} role="button">
                            <span className={`flex-1 min-w-0 truncate font-bold ${out ? "text-muted-foreground" : ""}`}>{i.name}{code ? <span className="font-normal text-muted-foreground"> — {code}</span> : null}</span>
                            {out ? <>
                                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground" dir="rtl">نافد{Number(i.quantity) < 0 ? ` (${formatInventoryStock(i)})` : ""}</span>
                                <button type="button" onClick={e => { e.stopPropagation(); setAsking(i); }}
                                    className="shrink-0 flex items-center gap-1 rounded-lg border border-amber-500/40 px-2 py-1 text-xs font-bold text-amber-400 hover:bg-amber-500/10">
                                    <PackageSearch size={12} /> طلب توفير
                                </button>
                            </> : isServiceKind(i) ? <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground" dir="rtl">خدمة</span>
                            : <span className="shrink-0 text-xs text-emerald-400" dir="ltr">{formatInventoryStock(i)}</span>}
                        </div>;
                    })}
            </div>
            {picked && <div className="grid gap-2 sm:grid-cols-[1fr_9rem_5rem_auto] items-end">
                <div className="text-xs font-bold self-center">{picked.name}</div>
                <label className="text-xs text-muted-foreground">التعبئة
                    <select value={unit} onChange={e => setUnit(e.target.value)} className="input-field text-xs py-1.5 w-full mt-1">
                        {options.map(o => <option key={o.unit} value={o.unit} disabled={o.price === null}>{o.unit}{o.price === null ? " — بدون سعر" : ` — ${o.price.toLocaleString("en-US")}`}</option>)}
                    </select>
                </label>
                <label className="text-xs text-muted-foreground">الكمية
                    <input type="text" inputMode="decimal" value={withCommasDecimal(qty)} onChange={e => setQty(decimalsOnly(e.target.value))} className="input-field text-xs py-1.5 w-full mt-1 text-center" />
                </label>
                <button type="button" onClick={add} disabled={!chosen || chosen.price === null || !(parseFloat(qty) > 0)}
                    className="flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold disabled:opacity-40"><Plus size={14} />إضافة</button>
                {tooMuch && <p className="sm:col-span-4 text-xs font-bold text-amber-400">المتوفر {formatInventoryStock({ ...picked, quantity: left })} فقط{usedBy(picked) > 0 ? " بعد ما أُضيف منها في هذا الأمر" : ""} — تُضاف ويصبح رصيدها بالسالب.</p>}
            </div>}
        </div>}

        {asking && <PartsRequestModal branchId={branchId} onClose={() => setAsking(null)}
            initial={{ ...request, part_name: asking.name, part_number: asking.murabba_id || asking.item_code || "", inventory_id: asking.id }} />}
    </div>;
}
