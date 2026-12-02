"use client";

// «مواد من المخزن» on a work order: materials picked from the branch stock by packaging.
// Each one is kept as a customServices line (kind "stock") so the invoice, the print, the audit
// and every total show it like any other line; the database deducts it from stock when the
// order is finished and gives it back if the order is reopened, cancelled or deleted
// (migration 20261129_work_order_stock.sql).
//
// Every item of the branch is listed. One with no stock left is grey and marked «نافد»: it cannot
// be added (finishing the order would fail on the missing stock) and has a «طلب توفير» button that
// opens a parts request for it.
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatInventoryStock, packagingOptions, getBaseUnit, isServiceItem, type InventoryPackaging } from "@/lib/inventory";
import { decimalsOnly, withCommasDecimal } from "@/lib/format";
import PartsRequestModal, { type RequestDraft } from "@/components/PartsRequestModal";
import { Package, Plus, Trash2, PackageSearch } from "lucide-react";

export type StockLine = {
    id: string; kind: "stock"; label: string; status: string; qty: string; price: string; notes?: string;
    stock: { inventory_id: string; name: string; code: string | null; packageUnit: string; qty: string; unitPrice: string };
};
type Item = InventoryPackaging & { id: string; name: string; item_code: string | null; murabba_id: string | null; category?: string | null };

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

export default function StockMaterials({ branchId, lines, onChange, request }: {
    branchId: string; lines: StockLine[]; onChange: (lines: StockLine[]) => void;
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
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- packaging columns are not in the generated types yet
        (supabase as any).from("inventory")
            .select("id,item_code,murabba_id,name,category,quantity,sell_price,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,price_unit1,price_unit2,price_unit3")
            .eq("branch_id", branchId).order("name").limit(5000)
            // Labour and services are not materials: left out of this list.
            .then(({ data }: { data: Item[] | null }) => { if (!cancelled) { setItems((data || []).filter(i => !isServiceItem(i))); setLoadedFor(branchId); } });
        return () => { cancelled = true; };
    }, [branchId]);

    const byId = useMemo(() => new Map((branchId ? items : []).map(i => [i.id, i])), [items, branchId]);
    // Every item that matches, the ones in stock first.
    const matches = useMemo(() => {
        const s = search.trim().toLowerCase();
        const hit = [...byId.values()].filter(i => !s || i.name.toLowerCase().includes(s) || String(i.murabba_id || i.item_code || "").toLowerCase().includes(s));
        return [...hit.filter(inStock), ...hit.filter(i => !inStock(i))].slice(0, 60);
    }, [byId, search]);
    // The branch has items but no balances yet (zero hour): say so above the list.
    const anyInStock = useMemo(() => [...byId.values()].some(inStock), [byId]);
    const picked = pickId ? byId.get(pickId) : undefined;
    const options = picked ? packagingOptions(picked) : [];
    const chosen = options.find(o => o.unit === unit);
    const tooMuch = !!chosen && (parseFloat(qty) || 0) > chosen.available;

    const pick = (item: Item) => {
        setPickId(item.id);
        setUnit(getBaseUnit(item));
    };
    const add = () => {
        if (!picked || !chosen || chosen.price === null || !(parseFloat(qty) > 0) || tooMuch) return;
        onChange([...lines, makeLine({ id: picked.id, name: picked.name, code: picked.murabba_id || picked.item_code }, unit, qty, chosen.price)]);
        setPickId(""); setUnit(""); setQty("1"); setSearch("");
    };
    const setLineQty = (line: StockLine, value: string) =>
        onChange(lines.map(l => l.id === line.id ? makeLine({ id: l.stock.inventory_id, name: l.stock.name, code: l.stock.code }, l.stock.packageUnit, value, parseFloat(l.stock.unitPrice) || 0, l.id) : l));
    const remove = (line: StockLine) => onChange(lines.filter(l => l.id !== line.id));

    return <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
            <span className="font-bold text-sm flex items-center gap-2"><Package size={16} className="text-emerald-400" />مواد إضافية من المخزن</span>
            <span className="text-[11px] text-muted-foreground">تُخصم من مخزن الفرع عند إنجاز أمر العمل، وتعود للمخزن إذا حُذف الأمر أو أُلغي أو أُعيد فتحه.</span>
        </div>

        {lines.length > 0 && <div className="px-3 pb-3 space-y-2">
            {lines.map(line => {
                const item = byId.get(line.stock.inventory_id);
                const foreign = loaded && !item;
                const short = !!item && (parseFloat(line.qty) || 0) > (packagingOptions(item).find(o => o.unit === line.stock.packageUnit)?.available ?? Infinity);
                return <div key={line.id} className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 ${foreign || short ? "border-rose-500/40 bg-rose-500/5" : "border-border bg-background/40"}`}>
                    <div className="flex-1 min-w-[160px]">
                        <div className="text-sm font-bold">{line.stock.name} <span className="text-muted-foreground font-normal">— {line.stock.packageUnit}</span></div>
                        <div className={`text-[11px] ${short ? "text-rose-400 font-bold" : "text-muted-foreground"}`}>{foreign ? "هذه المادة ليست من مخزن هذا الفرع — احذفها واختر من مخزن الفرع"
                            : short ? `الكمية أكبر من المتوفر (${formatInventoryStock(item)}) — لن يكتمل أمر العمل حتى تُقلَّل أو يُضاف رصيد`
                            : `${Number(line.stock.unitPrice).toLocaleString("en-US")} د.ع للـ${line.stock.packageUnit}${item ? ` • المتوفر: ${formatInventoryStock(item)}` : ""}`}</div>
                    </div>
                    <input type="text" inputMode="decimal" aria-label="الكمية" value={withCommasDecimal(line.qty)} onChange={e => setLineQty(line, decimalsOnly(e.target.value))} className="input-field text-xs py-1.5 w-20 text-center" />
                    <span className="text-sm font-bold w-28 text-left" dir="ltr">{Number(line.price || 0).toLocaleString("en-US")} د.ع</span>
                    <button type="button" onClick={() => remove(line)} className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg" title="حذف"><Trash2 size={15} /></button>
                </div>;
            })}
        </div>}

        {loaded && byId.size === 0 ? (
            <p className="border-t border-emerald-500/20 px-3 py-2.5 text-xs text-muted-foreground">لا توجد مواد في مخزن هذا الفرع بعد. تظهر هنا بعد تحميل مخزن الفرع.</p>
        ) : <div className="border-t border-emerald-500/20 p-3 space-y-2">
            {loaded && !anyInStock && <p className="text-[11px] text-amber-400">أرصدة مخزن هذا الفرع لم تُدخل بعد، لذلك كل المواد «نافد» الآن. تُضاف المواد بعد إدخال الجرد، ويمكن طلب توفير أي مادة.</p>}
            <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="ابحث باسم المادة أو رقمها" aria-label="بحث في مخزن الفرع" className="input-field text-xs py-1.5 w-full" />
            <div className="max-h-56 overflow-y-auto rounded-lg border border-border divide-y divide-border/60 bg-background/40">
                {!loaded ? <p className="p-3 text-xs text-muted-foreground">جاري تحميل المخزن...</p>
                    : matches.length === 0 ? <p className="p-3 text-xs text-muted-foreground">لا توجد مادة بهذا الاسم في مخزن الفرع.</p>
                    : matches.map(i => {
                        const out = !inStock(i);
                        const code = i.murabba_id || i.item_code;
                        return <div key={i.id} className={`flex items-center gap-2 px-3 py-2 text-xs ${out ? "opacity-60" : pickId === i.id ? "bg-emerald-500/15" : "hover:bg-muted/60 cursor-pointer"}`}
                            onClick={() => { if (!out) pick(i); }} role={out ? undefined : "button"} aria-disabled={out || undefined}>
                            <span className={`flex-1 min-w-0 truncate font-bold ${out ? "text-muted-foreground" : ""}`}>{i.name}{code ? <span className="font-normal text-muted-foreground"> — {code}</span> : null}</span>
                            {out ? <>
                                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground">نافد</span>
                                <button type="button" onClick={e => { e.stopPropagation(); setAsking(i); }}
                                    className="shrink-0 flex items-center gap-1 rounded-lg border border-amber-500/40 px-2 py-1 text-[10px] font-bold text-amber-400 hover:bg-amber-500/10">
                                    <PackageSearch size={12} /> طلب توفير
                                </button>
                            </> : <span className="shrink-0 text-[10px] text-emerald-400" dir="ltr">{formatInventoryStock(i)}</span>}
                        </div>;
                    })}
            </div>
            {picked && <div className="grid gap-2 sm:grid-cols-[1fr_9rem_5rem_auto] items-end">
                <div className="text-xs font-bold self-center">{picked.name}</div>
                <label className="text-[11px] text-muted-foreground">التعبئة
                    <select value={unit} onChange={e => setUnit(e.target.value)} className="input-field text-xs py-1.5 w-full mt-1">
                        {options.map(o => <option key={o.unit} value={o.unit} disabled={o.price === null}>{o.unit}{o.price === null ? " — بدون سعر" : ` — ${o.price.toLocaleString("en-US")}`}</option>)}
                    </select>
                </label>
                <label className="text-[11px] text-muted-foreground">الكمية
                    <input type="text" inputMode="decimal" value={withCommasDecimal(qty)} onChange={e => setQty(decimalsOnly(e.target.value))} className="input-field text-xs py-1.5 w-full mt-1 text-center" />
                </label>
                <button type="button" onClick={add} disabled={!chosen || chosen.price === null || !(parseFloat(qty) > 0) || tooMuch}
                    className="flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold disabled:opacity-40"><Plus size={14} />إضافة</button>
                {tooMuch && <p className="sm:col-span-4 text-[11px] font-bold text-rose-400">المتوفر {formatInventoryStock(picked)} فقط — قلّل الكمية حتى تُضاف.</p>}
            </div>}
        </div>}

        {asking && <PartsRequestModal branchId={branchId} onClose={() => setAsking(null)}
            initial={{ ...request, part_name: asking.name, part_number: asking.murabba_id || asking.item_code || "", inventory_id: asking.id }} />}
    </div>;
}
