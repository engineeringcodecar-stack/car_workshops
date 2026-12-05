"use client";

import { useMemo, useState } from "react";
import { Loader2, Pencil, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { showError, showSuccess } from "@/lib/alerts";
import { formatInventoryStock, parseInventoryNumber, stockUnitsPerPackage } from "@/lib/inventory";

export type EditableItem = {
    id: string; name: string; murabba_id: string | null; item_code: string; category: string | null;
    quantity: number; min_quantity: number | null; base_unit: string | null;
    unit1: string | null; unit2: string | null; unit3: string | null;
    unit1_to_unit2: number | null; unit2_to_unit3: number | null;
    sell_price?: number | null; purchase_price?: number | null; special_price?: number | null; price_wholesale?: number | null;
    price_unit1?: number | null; price_unit2?: number | null; price_unit3?: number | null;
    supplier: string | null; store: string | null; location: string | null; notes: string | null;
};

/** 0 = no packaging (قطعة), 1 = one named unit, 2 and 3 = nested packagings (كارتون → دبة → لتر). */
type Level = 0 | 1 | 2 | 3;
const LEVELS: { level: Level; label: string; hint: string }[] = [
    { level: 0, label: "بدون تعبئة", hint: "تُعدّ بالقطعة" },
    { level: 1, label: "تعبئة واحدة", hint: "مثل: دبة" },
    { level: 2, label: "تعبئتين", hint: "مثل: كارتون ← دبة" },
    { level: 3, label: "ثلاث تعبئات", hint: "مثل: كارتون ← دبة ← لتر" },
];
const str = (v: number | string | null | undefined) => (v === null || v === undefined ? "" : String(v));

export function ItemEditor({ item, units: unitOptions, priceFields, onClose, onSaved }: {
    /** units: suggestions only (the usual ones plus every unit already in the stock); any name is accepted. */
    item: EditableItem; units: string[]; priceFields: Set<string>; onClose: () => void; onSaved: () => void;
}) {
    // The packaging prices go together (the general price is worked out from them), so they are edited
    // only by whoever sees all four; the other prices each on their own. The server drops the rest too.
    const packPrices = ["sell_price", "price_unit1", "price_unit2", "price_unit3"].every(f => priceFields.has(f));
    const seePurchase = priceFields.has("purchase_price"), seeSpecial = priceFields.has("special_price"), seeWholesale = priceFields.has("price_wholesale");
    const oldUnits = [item.unit1 || item.base_unit || "قطعة", item.unit2, item.unit3].filter((u): u is string => !!u?.trim());
    const oldBase = item.base_unit || oldUnits[0];
    const [level, setLevel] = useState<Level>(item.unit3 ? 3 : item.unit2 ? 2 : oldUnits[0] !== "قطعة" ? 1 : 0);
    const [units, setUnits] = useState<string[]>([oldUnits[0] === "قطعة" && !item.unit2 ? "" : oldUnits[0], item.unit2 || "", item.unit3 || ""]);
    const [f1, setF1] = useState(str(item.unit1_to_unit2));
    const [f2, setF2] = useState(str(item.unit2_to_unit3));
    // Prices are kept by unit name, so «قطعة» keeps its price when a carton is added above it.
    const [priceBy, setPriceBy] = useState<Record<string, string>>(() => Object.fromEntries(oldUnits.map((u, i) => {
        const own = [item.price_unit1, item.price_unit2, item.price_unit3][i];
        return [u, str(own ?? (u === oldBase ? item.sell_price : null))];
    })));
    const [purchase, setPurchase] = useState(str(item.purchase_price));
    const [special, setSpecial] = useState(str(item.special_price));
    const [wholesale, setWholesale] = useState(str(item.price_wholesale));
    const [qty, setQty] = useState(str(item.quantity));
    const [name, setName] = useState(item.name);
    const [category, setCategory] = useState(item.category || "");
    const [supplier, setSupplier] = useState(item.supplier || "");
    const [store, setStore] = useState(item.store || "");
    const [location, setLocation] = useState(item.location || "");
    const [notes, setNotes] = useState(item.notes || "");
    const [min, setMin] = useState(str(item.min_quantity ?? 5));
    const [saving, setSaving] = useState(false);

    // The units as they will be saved, and the unit the balance is counted in: the old one when it
    // is still there (adding a carton above «قطعة» keeps the count in pieces), otherwise the unit
    // in the same place (a renamed unit).
    const newUnits = level === 0 ? ["قطعة"] : units.slice(0, level).map(u => u.trim());
    const base = newUnits.includes(oldBase) ? oldBase : newUnits[Math.min(Math.max(oldUnits.indexOf(oldBase), 0), newUnits.length - 1)];
    const prices = newUnits.map(u => priceBy[u] ?? "");
    const draft = {
        quantity: qty, base_unit: base, unit1: newUnits[0], unit2: newUnits[1] || null, unit3: newUnits[2] || null,
        unit1_to_unit2: newUnits[1] ? f1 : null, unit2_to_unit3: newUnits[2] ? f2 : null,
    };
    const preview = useMemo(() => {
        try { return parseInventoryNumber(qty) === null ? "" : formatInventoryStock(draft); } catch { return ""; }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- draft is rebuilt from these on every render
    }, [qty, base, level, units, f1, f2]);

    const problem = (): string | null => {
        if (!name.trim()) return "اكتب اسم المادة.";
        if (newUnits.some(u => !u)) return "اكتب اسم كل تعبئة.";
        if (new Set(newUnits).size !== newUnits.length) return "أسماء التعبئات يجب أن تختلف.";
        if (newUnits[1] && !(Number(parseInventoryNumber(f1)) > 0)) return `اكتب كم ${newUnits[1]} في ${newUnits[0]}.`;
        if (newUnits[2] && !(Number(parseInventoryNumber(f2)) > 0)) return `اكتب كم ${newUnits[2]} في ${newUnits[1]}.`;
        if (parseInventoryNumber(qty) === null) return "اكتب الرصيد (0 إذا لا يوجد).";
        if (packPrices && newUnits.every((_, i) => parseInventoryNumber(prices[i]) === null)) return "اكتب سعر تعبئة واحدة على الأقل.";
        return null;
    };

    const save = async () => {
        const p = problem();
        if (p) { showError("لا يمكن الحفظ", p); return; }
        const num = (v: string) => { const n = parseInventoryNumber(v); return n === null ? "" : String(n); };
        const data: Record<string, string | null> = {
            name: name.trim(), category, supplier, store, location, notes, min_quantity: num(min),
            unit1: newUnits[0], unit2: newUnits[1] || null, unit3: newUnits[2] || null,
            unit1_to_unit2: newUnits[1] ? num(f1) : null, unit2_to_unit3: newUnits[2] ? num(f2) : null,
            base_unit: base, quantity: num(qty),
        };
        if (packPrices) {
            newUnits.forEach((_, i) => { data[`price_unit${i + 1}`] = num(prices[i]); });
            // The general price is the price of the unit the balance is counted in; when only another
            // unit has a price, it is worked out from that one.
            const bi = newUnits.indexOf(base);
            let sell = parseInventoryNumber(prices[bi]);
            if (sell === null) {
                const j = newUnits.findIndex((_, i) => parseInventoryNumber(prices[i]) !== null);
                sell = Math.round(Number(parseInventoryNumber(prices[j])) / stockUnitsPerPackage(draft, newUnits[j]) * 100) / 100;
            }
            data.sell_price = String(sell);
        }
        if (seePurchase) data.purchase_price = num(purchase);
        if (seeSpecial) data.special_price = num(special);
        if (seeWholesale) data.price_wholesale = num(wholesale);
        setSaving(true);
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- update_inventory_item is not in the generated types
            const { error } = await (supabase as any).rpc("update_inventory_item", { p_id: item.id, p_data: data });
            if (error) throw error;
            showSuccess("تم الحفظ", `حُفظت المادة «${name.trim()}».`);
            onSaved();
        } catch (e: unknown) {
            const msg = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "";
            showError("تعذر الحفظ", msg.includes("update_inventory_item") ? "ميزة تعديل المادة تحتاج تحديث قاعدة البيانات." : msg || "حدث خطأ.");
        } finally {
            setSaving(false);
        }
    };

    const field = "input-field w-full text-sm";
    const label = "text-xs text-muted-foreground mb-1 block";
    return (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-3" dir="rtl" onClick={onClose}>
            <div className="bg-background border border-border rounded-3xl w-full max-w-2xl max-h-[92vh] overflow-y-auto p-5 md:p-6 space-y-5" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between gap-3">
                    <h2 className="text-lg font-bold flex items-center gap-2"><Pencil className="text-rose-500" size={18} /> تعديل المادة <span className="font-mono text-sm text-muted-foreground">{item.murabba_id || item.item_code}</span></h2>
                    <button onClick={onClose} className="p-2 rounded-xl bg-muted hover:bg-rose-500 hover:text-white border border-border" aria-label="إغلاق"><X size={18} /></button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="md:col-span-2"><label className={label}>اسم المادة</label><input value={name} onChange={e => setName(e.target.value)} className={field} /></div>
                    <div><label className={label}>المجموعة</label><input value={category} onChange={e => setCategory(e.target.value)} className={field} /></div>
                    <div><label className={label}>الشركة</label><input value={supplier} onChange={e => setSupplier(e.target.value)} className={field} /></div>
                    <div><label className={label}>المخزن</label><input value={store} onChange={e => setStore(e.target.value)} className={field} /></div>
                    <div><label className={label}>الموقع</label><input value={location} onChange={e => setLocation(e.target.value)} className={field} /></div>
                </div>

                <div className="space-y-3">
                    <h3 className="font-bold text-sm">التعبئة</h3>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                        {LEVELS.map(l => (
                            <button key={l.level} type="button" onClick={() => setLevel(l.level)}
                                className={`rounded-xl border p-2.5 text-right ${level === l.level ? "border-rose-500 bg-rose-500/10" : "border-border bg-card hover:bg-muted"}`}>
                                <span className="block font-bold text-sm">{l.label}</span>
                                <span className="block text-xs text-muted-foreground">{l.hint}</span>
                            </button>
                        ))}
                    </div>
                    <datalist id="inventoryUnits">{unitOptions.map(u => <option key={u} value={u} />)}</datalist>
                    <div className="space-y-2">
                        {newUnits.map((u, i) => (
                            <div key={i} className="grid grid-cols-2 md:grid-cols-3 gap-2 items-end rounded-xl border border-border p-3">
                                <div>
                                    <label className={label}>{level === 0 ? "الوحدة" : `التعبئة ${i + 1}${i === 0 && level > 1 ? " (الأكبر)" : ""}`}</label>
                                    {level === 0 ? <div className="input-field text-sm bg-muted/40">قطعة</div>
                                        : <input list="inventoryUnits" value={units[i]} placeholder="دبة، كارتون، لتر…" onChange={e => setUnits(prev => prev.map((x, k) => (k === i ? e.target.value : x)))} className={field} />}
                                </div>
                                {i > 0 ? (
                                    <div>
                                        <label className={label}>كم {u || `التعبئة ${i + 1}`} في {newUnits[i - 1] || `التعبئة ${i}`}</label>
                                        <input inputMode="decimal" dir="ltr" value={i === 1 ? f1 : f2} onChange={e => (i === 1 ? setF1 : setF2)(e.target.value)} className={field} />
                                    </div>
                                ) : <div className="hidden md:block" />}
                                {packPrices && (
                                    <div className={i > 0 ? "col-span-2 md:col-span-1" : ""}>
                                        <label className={label}>سعر {u || "التعبئة"} (د.ع)</label>
                                        <input inputMode="decimal" dir="ltr" value={prices[i]} disabled={!u} onChange={e => setPriceBy(prev => ({ ...prev, [u]: e.target.value }))} className={field} />
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                        <label className={label}>الرصيد بـ{base || "الوحدة"}</label>
                        <input inputMode="decimal" dir="ltr" value={qty} onChange={e => setQty(e.target.value)} className={field} />
                        {preview && <p className="text-xs text-muted-foreground mt-1">يعني: <b className="text-foreground">{preview}</b></p>}
                    </div>
                    <div><label className={label}>الحد الأدنى (بـ{base || "الوحدة"})</label><input inputMode="decimal" dir="ltr" value={min} onChange={e => setMin(e.target.value)} className={field} /></div>
                    {seePurchase && <div><label className={label}>سعر الشراء (لكل {base})</label><input inputMode="decimal" dir="ltr" value={purchase} onChange={e => setPurchase(e.target.value)} className={field} /></div>}
                    {seeSpecial && <div><label className={label}>سعر الخاص (لكل {base})</label><input inputMode="decimal" dir="ltr" value={special} onChange={e => setSpecial(e.target.value)} className={field} /></div>}
                    {seeWholesale && <div><label className={label}>سعر الجملة (لكل {base})</label><input inputMode="decimal" dir="ltr" value={wholesale} onChange={e => setWholesale(e.target.value)} className={field} /></div>}
                    <div className="md:col-span-2"><label className={label}>ملاحظات</label><textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className={field} /></div>
                </div>

                <div className="flex flex-wrap gap-2 justify-end">
                    <button onClick={onClose} className="px-4 py-2.5 rounded-xl border border-border font-bold">إلغاء</button>
                    <button onClick={save} disabled={saving} className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold disabled:opacity-60 flex items-center gap-2">
                        {saving && <Loader2 size={16} className="animate-spin" />} حفظ
                    </button>
                </div>
            </div>
        </div>
    );
}
