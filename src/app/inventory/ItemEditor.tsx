"use client";

import { branchLabel } from "@/lib/branchLabel";
import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { formatInventoryStock, parseInventoryNumber, parsePurchaseNumber, stockUnitsPerPackage } from "@/lib/inventory";
import { purchaseCurrency, type PurchaseCurrency } from "@/lib/inventoryPrices";
import { foldText } from "@/lib/textMatch";
import { withCommasDecimal } from "@/lib/format";
import { NamePicker, NameSelect, useNameLists } from "./NamePicker";

export type EditableItem = {
    id: string; name: string; murabba_id: string | null; item_code: string; category: string | null;
    quantity: number; min_quantity: number | null; base_unit: string | null;
    unit1: string | null; unit2: string | null; unit3: string | null;
    unit1_to_unit2: number | null; unit2_to_unit3: number | null;
    sell_price?: number | null; purchase_price?: number | null; purchase_currency?: string | null; special_price?: number | null; price_wholesale?: number | null;
    price_unit1?: number | null; price_unit2?: number | null; price_unit3?: number | null;
    supplier: string | null; store: string | null; location: string | null; notes: string | null;
    /** «service»: a مادة خدمية (غسل، أجور عمل…), sold with its price, no balance (migration 20261252). */
    item_kind?: string | null;
};

/** 0 = no packaging (قطعة), 1 = one named unit, 2 and 3 = nested packagings (كارتون → دبة → لتر). */
type Level = 0 | 1 | 2 | 3;
const LEVELS: { level: Level; label: string; hint: string }[] = [
    { level: 0, label: "بدون تعبئة", hint: "اعتيادية" },
    { level: 1, label: "تعبئة واحدة", hint: "مثل: دبة" },
    { level: 2, label: "تعبئتين", hint: "مثل: كارتون ← دبة" },
    { level: 3, label: "ثلاث تعبئات", hint: "مثل: كارتون ← دبة ← لتر" },
];
/** «قطعة» is the unit of an item with no packaging; Abbas wants it read «اعتيادية» (it stays «قطعة» in the data). */
const str = (v: number | string | null | undefined) => (v === null || v === undefined ? "" : String(v));
const NEW_ITEM: EditableItem = {
    id: "", name: "", murabba_id: null, item_code: "", category: null, quantity: 0, min_quantity: 5, base_unit: "قطعة",
    unit1: "قطعة", unit2: null, unit3: null, unit1_to_unit2: null, unit2_to_unit3: null,
    supplier: null, store: null, location: null, notes: null,
};
/** An item's packaging and prices as the form holds them (used to start the form and to copy an item). */
function formOf(item: EditableItem) {
    const units = [item.unit1 || item.base_unit || "قطعة", item.unit2, item.unit3].filter((u): u is string => !!u?.trim());
    const base = item.base_unit || units[0];
    return {
        units, base,
        level: (item.unit3 ? 3 : item.unit2 ? 2 : units[0] !== "قطعة" ? 1 : 0) as Level,
        names: [units[0] === "قطعة" && !item.unit2 ? "" : units[0], item.unit2 || "", item.unit3 || ""],
        // Prices are kept by unit name, so «قطعة» keeps its price when a carton is added above it.
        priceBy: Object.fromEntries(units.map((u, i) => {
            const own = [item.price_unit1, item.price_unit2, item.price_unit3][i];
            return [u, str(own ?? (u === base ? item.sell_price : null))];
        })) as Record<string, string>,
    };
}
/** Selling prices go down to a multiple of 500 dinars (owner, 2026-12-21): no price with a fraction of 500. */
// The packaging levels before they have names: «كم التعبئة الثانية بـالتعبئة الأولى».
// Thousands separators are shown in the add screen's numbers (owner, 2026-12-21); the state keeps the plain number.
const noCommas = (v: string) => v.replace(/[,،٬]/g, "");
const ORD = ["التعبئة الأولى", "التعبئة الثانية", "التعبئة الثالثة"];
const floor500 = (n: number) => Math.floor(n / 500) * 500;
const floor500Text = (v: string) => { const n = parseInventoryNumber(v); return n === null ? v : String(floor500(n)); };
const errorText = (e: unknown) => e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "";

export function ItemEditor({ item: given, units: unitOptions, priceFields, branches = [], branchId = "", canPickBranch = false, canDelete = false, existing = [], onClose, onSaved, onRefresh }: {
    /** item: null adds a new material (add_inventory_item); otherwise it is edited (update_inventory_item).
     *  units: suggestions only (the usual ones plus every unit already in the stock); any name is accepted. */
    item: EditableItem | null; units: string[]; priceFields: Set<string>;
    branches?: { id: string; name: string }[]; branchId?: string; canPickBranch?: boolean; canDelete?: boolean;
    /** The items on the page: adding a material suggests similar ones to copy from and warns about the same name. */
    existing?: (EditableItem & { branch_id?: string | null })[];
    onClose: () => void; onSaved: () => void;
    /** «إضافة وأخرى»: the list is reloaded and the window stays open for the next material. */
    onRefresh?: () => void;
}) {
    const isNew = !given;
    const item = given ?? NEW_ITEM;
    const [branch, setBranch] = useState(branchId || branches[0]?.id || "");
    const [code, setCode] = useState("");
    // The packaging prices go together (the general price is worked out from them), so they are edited
    // only by whoever sees all four; the other prices each on their own. The server drops the rest too.
    const packPrices = ["sell_price", "price_unit1", "price_unit2", "price_unit3"].every(f => priceFields.has(f));
    const seePurchase = priceFields.has("purchase_price"), seeSpecial = priceFields.has("special_price"), seeWholesale = priceFields.has("price_wholesale");
    const start = formOf(item);
    const oldUnits = start.units;
    const oldBase = start.base;
    const [level, setLevel] = useState<Level>(start.level);
    const [units, setUnits] = useState<string[]>(start.names);
    const [f1, setF1] = useState(str(item.unit1_to_unit2));
    const [f2, setF2] = useState(str(item.unit2_to_unit3));
    const [priceBy, setPriceBy] = useState<Record<string, string>>(start.priceBy);
    // The unit the balance is counted in: the item's own, or the copied item's when adding.
    const [baseHint, setBaseHint] = useState(isNew ? "" : oldBase);
    const [purchase, setPurchase] = useState(str(item.purchase_price));
    const [buyCur, setBuyCur] = useState<PurchaseCurrency>(purchaseCurrency(item.purchase_currency));
    // «$13.5» or «13.5 دولار» typed in the purchase price switches it to dollars.
    const typePurchase = (v: string) => { const p = parsePurchaseNumber(v); if (p.usd) { setBuyCur("USD"); setPurchase(p.amount === null ? "" : String(p.amount)); } else setPurchase(v); };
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
    // «مادة خدمية»: no balance, minimum, purchase price or packaging; the name, group and selling price stay.
    const [service, setService] = useState(item.item_kind === "service");
    const [saving, setSaving] = useState(false);
    const [barcode, setBarcode] = useState("");
    const [buyEdit, setBuyEdit] = useState<{ i: number; text: string } | null>(null);
    // «إضافة مادة» like Murabba's «عام»: the count is typed per packaging level (العدد under each level) and
    // added up in the default unit; «اعتماد النسبة» keeps each level's selling price on its profit when the
    // purchase price changes.
    const [qtyBy, setQtyBy] = useState<string[]>(["", "", ""]);
    const [lockPct, setLockPct] = useState<(number | null)[] | null>(null);
    // Levels whose selling price the employee typed himself: the first level's price no longer fills them.
    const [ownSell, setOwnSell] = useState<boolean[]>([false, false, false]);
    // «نوع المادة»: اعتيادية (no packaging), معبئة (1–3 levels) or خدمية.
    const kindNow: "plain" | "packed" | "service" = service ? "service" : level === 0 ? "plain" : "packed";
    const setKind = (k: "plain" | "packed" | "service") => {
        setService(k === "service");
        if (k === "plain") setLevel(0);
        if (k === "packed" && level === 0) setLevel(1);
    };
    const nameRef = useRef<HTMLInputElement>(null);
    // Packaging names the staff added to the suggestions (inventory_units), on top of the built-in ones.
    const [ownUnits, setOwnUnits] = useState<string[]>([]);
    const [newUnit, setNewUnit] = useState("");
    useEffect(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_units is not in the generated types
        (supabase as any).from("inventory_units").select("name").order("name").then(({ data }: { data: { name: string }[] | null }) => setOwnUnits((data || []).map(r => r.name)));
    }, []);
    const suggestions = [...new Set([...unitOptions, ...ownUnits])].filter(u => u !== "قطعة");
    const addUnit = async () => {
        const u = newUnit.trim().replace(/\s+/g, " ");
        if (!u) return;
        if (suggestions.includes(u)) { setNewUnit(""); return; }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_units is not in the generated types
        const { error } = await (supabase as any).from("inventory_units").insert({ name: u });
        if (error) { showError("تعذرت إضافة التعبئة", error.code === "42501" ? "ما عندك صلاحية إضافة أو تعديل المواد." : errorText(error) || "حدث خطأ."); return; }
        setOwnUnits(prev => [...prev, u].sort()); setNewUnit("");
        showSuccess("تمت الإضافة", `صارت «${u}» ضمن اقتراحات التعبئات.`);
    };
    const removeUnit = async (u: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_units is not in the generated types
        const { error } = await (supabase as any).from("inventory_units").delete().eq("name", u);
        if (error) { showError("تعذر الحذف", errorText(error) || "حدث خطأ."); return; }
        setOwnUnits(prev => prev.filter(x => x !== u));
    };

    // The units as they will be saved, and the unit the balance is counted in: the old one when it
    // is still there (adding a carton above «قطعة» keeps the count in pieces), otherwise the unit
    // in the same place (a renamed unit).
    const newUnits = level === 0 ? ["قطعة"] : units.slice(0, level).map(u => u.trim());
    // A new item counts in its first (largest) packaging until another is marked «التعبئة الافتراضية», as in Murabba.
    const base = newUnits.includes(baseHint) ? baseHint
        : isNew ? newUnits[0]
        : newUnits.includes(oldBase) ? oldBase : newUnits[Math.min(Math.max(oldUnits.indexOf(oldBase), 0), newUnits.length - 1)];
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
        if (isNew && !branch) return "اختر الفرع.";
        if (!name.trim()) return "اكتب اسم المادة.";
        if (newUnits.some(u => !u)) return "اكتب اسم كل تعبئة.";
        if (new Set(newUnits).size !== newUnits.length) return "أسماء التعبئات يجب أن تختلف.";
        if (newUnits[1] && !(Number(parseInventoryNumber(f1)) > 0)) return `اكتب كم ${newUnits[1]} في ${newUnits[0]}.`;
        if (newUnits[2] && !(Number(parseInventoryNumber(f2)) > 0)) return `اكتب كم ${newUnits[2]} في ${newUnits[1]}.`;
        if (!service && !isNew && parseInventoryNumber(qty) === null) return "اكتب الرصيد (0 إذا لا يوجد).";
        if (!service && isNew && newUnits.some((_, i) => qtyBy[i].trim() !== "" && parseInventoryNumber(qtyBy[i]) === null)) return "العدد لازم يكون رقم.";
        if (packPrices && newUnits.every((_, i) => parseInventoryNumber(prices[i]) === null)) return "اكتب سعر تعبئة واحدة على الأقل.";
        if (isNew && packPrices && prices.some(v => { const n = parseInventoryNumber(v); return n !== null && n > 0 && n < 500; })) return "سعر البيع أقل من 500 دينار: ينقرّب لأدنى 500 ويصير صفر.";
        return null;
    };

    // Adding: the branch's items like the name being typed (to copy from), and one with the same name.
    const branchItems = useMemo(() => existing.filter(x => !x.branch_id || !branch || x.branch_id === branch), [existing, branch]);
    const sameName = isNew && !!name.trim() && branchItems.some(x => foldText(x.name) === foldText(name));
    const names = useNameLists(existing);

    const save = async (again = false) => {
        const p = problem();
        if (p) { showError("لا يمكن الحفظ", p); return; }
        const num = (v: string) => { const n = parseInventoryNumber(v); return n === null ? "" : String(n); };
        // A new item's selling prices: down to a multiple of 500.
        const sellNum = (v: string) => (isNew ? num(floor500Text(v)) : num(v));
        const data: Record<string, string | null> = {
            name: name.trim(), category, supplier, store, location, notes, min_quantity: num(min),
            unit1: newUnits[0], unit2: newUnits[1] || null, unit3: newUnits[2] || null,
            unit1_to_unit2: newUnits[1] ? num(f1) : null, unit2_to_unit3: newUnits[2] ? num(f2) : null,
            base_unit: base, quantity: isNew ? String(newQty) : num(qty),
            item_kind: service ? "service" : "product",
        };
        // A service: balance and minimum 0 (the server does the same).
        if (service) { data.quantity = "0"; data.min_quantity = "0"; }
        if (packPrices) {
            newUnits.forEach((_, i) => { data[`price_unit${i + 1}`] = sellNum(prices[i]); });
            // The general price is the price of the unit the balance is counted in; when only another
            // unit has a price, it is worked out from that one.
            const bi = newUnits.indexOf(base);
            let sell = parseInventoryNumber(prices[bi]);
            if (sell === null) {
                const j = newUnits.findIndex((_, i) => parseInventoryNumber(prices[i]) !== null);
                sell = Math.round(Number(parseInventoryNumber(prices[j])) / stockUnitsPerPackage(draft, newUnits[j]) * 100) / 100;
            }
            data.sell_price = String(isNew ? floor500(sell) : sell);
        }
        if (seePurchase) { data.purchase_price = service ? "" : num(purchase); data.purchase_currency = buyCur; }
        if (seeSpecial) data.special_price = sellNum(special);
        if (seeWholesale) data.price_wholesale = sellNum(wholesale);
        if (isNew && barcode.trim()) data.barcode = barcode.trim();
        setSaving(true);
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- these functions are not in the generated types
            const db = supabase as any;
            const { error } = isNew
                ? await db.rpc("add_inventory_item", { p_branch: branch, p_data: { ...data, murabba_id: code.trim() } })
                : await db.rpc("update_inventory_item", { p_id: item.id, p_data: data });
            if (error) throw error;
            if (again && onRefresh) {
                // Next material: the branch, group, company, store and packaging stay; name, number,
                // stock, prices and notes are cleared.
                showSuccess("تمت الإضافة", `أُضيفت «${name.trim()}». اكتب المادة التالية.`);
                onRefresh();
                setName(""); setCode(""); setBarcode(""); setQty(""); setQtyBy(["", "", ""]); setNotes(""); setPriceBy({}); setPurchase(""); setSpecial(""); setWholesale(""); setLockPct(null);
                setTimeout(() => nameRef.current?.focus(), 50);
                return;
            }
            showSuccess(isNew ? "تمت الإضافة" : "تم الحفظ", `${isNew ? "أُضيفت" : "حُفظت"} المادة «${name.trim()}».`);
            onSaved();
        } catch (e: unknown) {
            showError(isNew ? "تعذرت الإضافة" : "تعذر الحفظ", errorText(e) || "حدث خطأ.");
        } finally {
            setSaving(false);
        }
    };

    const remove = async () => {
        if (!(await showConfirm("حذف المادة", `سيتم حذف «${item.name}» من المخزن نهائياً. المادة المستعملة بأوامر عمل ما تنحذف: صفّر رصيدها بدل الحذف.`, "حذف", true))) return;
        setSaving(true);
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- delete_inventory_item is not in the generated types
            const { error } = await (supabase as any).rpc("delete_inventory_item", { p_id: item.id });
            if (error) throw error;
            showSuccess("تم الحذف", `حُذفت المادة «${item.name}».`);
            onSaved();
        } catch (e: unknown) {
            showError("تعذر الحذف", errorText(e) || "حدث خطأ.");
        } finally {
            setSaving(false);
        }
    };

    const field = "input-field w-full text-sm";
    const serviceSwitch = (
        <button type="button" role="switch" aria-checked={service} onClick={() => setService(v => !v)}
            className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-right ${service ? "border-rose-500 bg-rose-500/10" : "border-border bg-card hover:bg-muted"}`}>
            <span>
                <span className="block font-bold text-sm">مادة خدمية</span>
                <span className="block text-xs text-muted-foreground">غسل، أجور عمل، فحص… تنباع بسعرها وما تنخصم من المخزن (بدون رصيد ولا سعر شراء ولا تعبئة).</span>
            </span>
            <span className={`shrink-0 w-10 h-6 rounded-full p-0.5 transition-colors ${service ? "bg-rose-600" : "bg-muted-foreground/30"}`}>
                <span className={`block w-5 h-5 rounded-full bg-white transition-transform ${service ? "-translate-x-4" : ""}`} />
            </span>
        </button>
    );
    const per = base === "قطعة" ? "" : base; // «الرصيد», not «الرصيد بـقطعة»
    const label = "text-xs text-muted-foreground mb-1 block";
    const onEnter = (e: React.KeyboardEvent) => { if (e.key === "Enter" && !saving) { e.preventDefault(); save(); } };

    const packaging = (
        <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {LEVELS.map(l => (
                    <button key={l.level} type="button" onClick={() => setLevel(l.level)}
                        className={`rounded-xl border p-2.5 text-right ${level === l.level ? "border-rose-500 bg-rose-500/10" : "border-border bg-card hover:bg-muted"}`}>
                        <span className="block font-bold text-sm">{l.label}</span>
                        <span className="block text-xs text-muted-foreground">{l.hint}</span>
                    </button>
                ))}
            </div>
            <datalist id="inventoryUnits">{suggestions.map(u => <option key={u} value={u} />)}</datalist>
            <div className="space-y-2">
                {newUnits.map((u, i) => (
                    <div key={i} className="grid grid-cols-2 md:grid-cols-3 gap-2 items-end rounded-xl border border-border p-3">
                        <div>
                            <label className={label}>{level === 0 ? "الوحدة" : `التعبئة ${i + 1}${i === 0 && level > 1 ? " (الأكبر)" : ""}`}</label>
                            {level === 0 ? <div className="input-field text-sm bg-muted/40">اعتيادية</div>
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
                                <label className={label}>{level === 0 ? "السعر" : `سعر ${u || "التعبئة"}`} (د.ع)</label>
                                <input inputMode="decimal" dir="ltr" value={prices[i]} disabled={!u} onChange={e => setPriceBy(prev => ({ ...prev, [u]: e.target.value }))} className={field} />
                            </div>
                        )}
                    </div>
                ))}
            </div>
            {level > 0 && <div className="rounded-xl border border-dashed border-border p-3 space-y-2">
                <p className="text-xs text-muted-foreground">التعبئة مو موجودة بالاقتراحات؟ أضفها هنا وتطلع للكل.</p>
                <div className="flex gap-2">
                    <input value={newUnit} onChange={e => setNewUnit(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addUnit(); } }} placeholder="مثلاً: شوال، رول، بكت" className={field} />
                    <button type="button" onClick={addUnit} className="shrink-0 px-3 rounded-xl border border-border text-sm font-bold flex items-center gap-1 hover:bg-muted"><Plus size={14} /> أضف للاقتراحات</button>
                </div>
                {ownUnits.length > 0 && <div className="flex flex-wrap gap-1.5">
                    {ownUnits.map(u => <span key={u} className="text-xs rounded-lg bg-muted px-2 py-1 flex items-center gap-1">{u}
                        <button type="button" onClick={() => removeUnit(u)} aria-label={`حذف ${u} من الاقتراحات`} className="text-muted-foreground hover:text-rose-400"><X size={12} /></button></span>)}
                </div>}
            </div>}
        </div>
    );
    const details = <>
        <NamePicker label="المجموعة" what="مجموعة" value={category} names={names.groups} onChange={setCategory} />
        <NamePicker label="الشركة" what="شركة" value={supplier} names={names.suppliers} onChange={setSupplier} />
        <div><label className={label}>المخزن</label><input value={store} onChange={e => setStore(e.target.value)} className={field} /></div>
        <div><label className={label}>الموقع</label><input value={location} onChange={e => setLocation(e.target.value)} className={field} /></div>
    </>;
    const minField = <div><label className={label}>الحد الأدنى{per ? ` (بـ${per})` : ""}</label><input inputMode="decimal" dir="ltr" value={min} onChange={e => setMin(e.target.value)} className={field} /></div>;
    const purchaseField = seePurchase && <div><label className={label}>سعر الشراء{per ? ` (لكل ${per})` : ""}</label>
        <div className="flex gap-1.5">
            <input inputMode="decimal" dir="ltr" value={purchase} onChange={e => typePurchase(e.target.value)} onKeyDown={isNew ? onEnter : undefined} className={field} />
            {/* The purchase price is often in dollars (Abbas); the selling prices stay in dinars. */}
            <div className="shrink-0 flex rounded-xl border border-border overflow-hidden text-sm font-bold" role="group" aria-label="عملة سعر الشراء">
                {(["IQD", "USD"] as const).map(c => <button key={c} type="button" onClick={() => setBuyCur(c)} aria-pressed={buyCur === c}
                    className={`px-3 ${buyCur === c ? "bg-rose-600 text-white" : "hover:bg-muted"}`}>{c === "USD" ? "$" : "د.ع"}</button>)}
            </div>
        </div></div>;
    const otherPrices = <>
        {seeSpecial && <div><label className={label}>سعر الخاص{per ? ` (لكل ${per})` : ""}</label><input inputMode="decimal" dir="ltr" value={special} onChange={e => setSpecial(e.target.value)} className={field} /></div>}
        {seeWholesale && <div><label className={label}>سعر الجملة{per ? ` (لكل ${per})` : ""}</label><input inputMode="decimal" dir="ltr" value={wholesale} onChange={e => setWholesale(e.target.value)} className={field} /></div>}
    </>;
    // A service's one price: the price of the unit its balance would be counted in (its selling price).
    const bi = Math.max(newUnits.indexOf(base), 0);
    const servicePrice = packPrices && <div><label className={label}>سعر البيع (د.ع)</label>
        <input inputMode="decimal" dir="ltr" value={prices[bi]} onChange={e => setPriceBy(prev => ({ ...prev, [newUnits[bi]]: e.target.value }))} onKeyDown={isNew ? onEnter : undefined} className={field} /></div>;
    const notesField = <div className="md:col-span-2"><label className={label}>ملاحظات</label><textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className={field} /></div>;
    const qtyField = (
        <div>
            <label className={label}>الرصيد{per ? ` بـ${per}` : ""}</label>
            <input inputMode="decimal" dir="ltr" value={qty} placeholder={isNew ? "0" : undefined} onChange={e => setQty(e.target.value)} onKeyDown={isNew ? onEnter : undefined} className={field} />
            {preview && level > 0 && newUnits.every(Boolean) && <p className="text-xs text-muted-foreground mt-1">يعني: <b className="text-foreground">{preview}</b></p>}
        </div>
    );

    // «جدول التعبئة» of the add card: up to 3 levels, each with its unit, its ratio to the level above, the purchase
    // and selling price of that unit, the profit, and «افتراضية» (the unit the balance is counted in).
    // One purchase price is kept (per default unit): a row's purchase is it × the row's size; typing a row's
    // purchase sets it back. The profit is (sell − buy) ÷ buy, only when the purchase is in dinars.
    const sizeOf = (i: number): number | null => { try { return stockUnitsPerPackage(draft, newUnits[i]); } catch { return null; } };
    const buyBase = parseInventoryNumber(purchase);
    const buyOf = (i: number) => { const s = sizeOf(i); return buyBase === null || s === null ? null : Math.round(buyBase * s * 100) / 100; };
    const profitOf = (i: number) => {
        const b = buyOf(i), sell = parseInventoryNumber(prices[i]);
        return buyCur !== "IQD" || !b || sell === null ? null : Math.round((1000 * (sell - b)) / b) / 10;
    };
    const setRowBuy = (i: number, v: string) => {
        setBuyEdit({ i, text: v });
        const p = parsePurchaseNumber(v); if (p.usd) setBuyCur("USD");
        const s = sizeOf(i);
        if (p.amount === null || !s) { setPurchase(p.amount === null ? "" : String(p.amount)); return; }
        setPurchase(String(Math.round((p.amount / s) * 1e6) / 1e6));
    };
    // «تعبئة افتراضية»: the purchase price and the balance are kept per default unit, so moving the default
    // converts them (a دبة at 21,500 stays 21,500 when the default goes from كارتون to دبة). The minimum is a
    // threshold the employee types for the default unit, so it stays as typed.
    const makeBase = (i: number) => {
        const u = newUnits[i], s = sizeOf(i);
        if (!u || u === base) return;
        if (s) {
            const conv = (v: string) => { const n = parseInventoryNumber(v); return n === null ? v : String(Math.round(n * 1e6 / s) / 1e6); };
            const b = buyOf(i); if (b !== null) setPurchase(String(b));
            setQty(conv);
        }
        setBaseHint(u);
    };
    const setRowProfit = (i: number, v: string) => {
        const pct = parseInventoryNumber(v), b = buyOf(i);
        if (pct === null || !b) return;
        setPriceBy(prev => ({ ...prev, [newUnits[i]]: String(floor500(b * (1 + pct / 100))) }));
    };
    // A new item's balance in the default unit: each level's count × its size in that unit.
    const newQty = newUnits.reduce((sum, _, i) => {
        const n = parseInventoryNumber(qtyBy[i]); const z = sizeOf(i);
        return n === null || z === null ? sum : sum + n * z;
    }, 0);
    // «اعتماد النسبة»: a purchase change reprices every level on the profit it had when the box was ticked.
    // The first level's selling price fills the others by their size (owner, 2026-12-21): a carton at 240,000 with
    // 20 litres gives the litre 12,000. Rounded down to 500 (a price under 500 to the dinar); a level typed by hand
    // keeps its price. Also re-run when a ratio or a unit changes.
    const fillSell = (first: string) => {
        const p = parseInventoryNumber(first), z0 = sizeOf(0);
        if (p === null || !z0) return;
        setPriceBy(prev => {
            const next = { ...prev };
            newUnits.forEach((u, i) => {
                if (i === 0 || !u || ownSell[i]) return;
                const z = sizeOf(i); if (!z) return;
                const v = (p * z) / z0;
                next[u] = String(v >= 500 ? floor500(v) : Math.round(v));
            });
            return next;
        });
    };
    const fillKey = `${prices[0]}|${f1}|${f2}|${newUnits.join("/")}|${base}`;
    useEffect(() => {
        if (isNew && level > 1) fillSell(prices[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when an input in fillKey changes
    }, [fillKey]);
    const typeBuy = (i: number, v: string) => {
        setRowBuy(i, v);
        if (!lockPct) return;
        const p = parsePurchaseNumber(v).amount, z = sizeOf(i);
        if (p === null || !z) return;
        const unitBuy = p / z;
        setPriceBy(prev => {
            const next = { ...prev };
            newUnits.forEach((u, k) => { const pct = lockPct[k], zk = sizeOf(k); if (u && pct != null && zk) next[u] = String(floor500(unitBuy * zk * (1 + pct / 100))); });
            return next;
        });
    };
    const resetNew = () => {
        setName(""); setCode(""); setBarcode(""); setQty(""); setQtyBy(["", "", ""]); setNotes(""); setPriceBy({}); setPurchase("");
        setSpecial(""); setWholesale(""); setLockPct(null); setOwnSell([false, false, false]); setService(false); setLevel(0); setUnits(["", "", ""]); setF1(""); setF2("");
        setTimeout(() => nameRef.current?.focus(), 50);
    };
    // Murabba's form: the label on the right of its field, two columns.
    // (A plain function, not a component: a component made inside render would remount and lose the focus.)
    const row = (t: string, children: React.ReactNode, key?: string) => (
        <label key={key} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2 text-sm"><span className="text-muted-foreground">{t}</span><span className="min-w-0">{children}</span></label>);
    return (
        // «إضافة مادة» is a full screen, like Murabba's add card (owner, 2026-12-21): compact fields, the buttons in the
        // header so nothing needs scrolling to save. Editing stays a window.
        <div className={isNew ? "fixed inset-0 z-50 bg-background" : "fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-3"} dir="rtl" onClick={isNew ? undefined : onClose}>
            <div className={isNew ? "compact-form h-full overflow-y-auto" : "bg-background border border-border rounded-3xl w-full max-w-2xl max-h-[92vh] overflow-y-auto p-5 md:p-6 space-y-5"} onClick={e => e.stopPropagation()}>
                {isNew ? <div className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border">
                    <div className="max-w-6xl mx-auto px-4 py-2.5 flex items-center gap-2">
                        <h2 className="text-base font-bold flex items-center gap-2 me-auto"><Plus className="text-rose-500" size={18} /> إضافة مادة</h2>
                        <button onClick={resetNew} disabled={saving} className="px-3 py-1.5 rounded-lg border border-border text-sm font-bold flex items-center gap-1.5 hover:bg-muted"><Plus size={15} /> جديد</button>
                        <button onClick={() => save(!!onRefresh)} disabled={saving} className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold disabled:opacity-60 flex items-center gap-1.5">
                            {saving && <Loader2 size={15} className="animate-spin" />} حفظ</button>
                        <button onClick={onClose} className="p-1.5 rounded-lg bg-muted hover:bg-rose-500 hover:text-white border border-border" aria-label="إغلاق"><X size={17} /></button>
                    </div>
                </div>
                : <div className="flex items-center justify-between gap-3">
                    <h2 className="text-lg font-bold flex items-center gap-2"><Pencil className="text-rose-500" size={18} /> تعديل المادة <span className="font-mono text-sm text-muted-foreground">{item.murabba_id || item.item_code}</span></h2>
                    <button onClick={onClose} className="p-2 rounded-xl bg-muted hover:bg-rose-500 hover:text-white border border-border" aria-label="إغلاق"><X size={18} /></button>
                </div>}

                {isNew ? <div className="max-w-6xl mx-auto p-4 space-y-3">
                    {/* «إضافة مادة» laid out like Murabba's add card, tab «عام» (owner, 2026-12-21: «مطابق للمربع»):
                        the head (type, store, name, company, code, group, barcode, الإضافة), then the packaging columns
                        (default, unit, count; the ratio between two levels), then purchase / general sale / profit per level
                        with the currencies, «اعتماد النسبة», «آخر شراء» and «احتساب الكلفة». */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 rounded-xl border border-border p-3">
                        {row("نوع المادة", <select value={kindNow} onChange={e => setKind(e.target.value as "plain" | "packed" | "service")} className={field}>
                            <option value="plain">اعتيادية</option><option value="packed">معبئة</option><option value="service">خدمية</option></select>)}
                        {row("المخزن", canPickBranch && branches.length > 1
                            ? <select value={branch} onChange={e => setBranch(e.target.value)} className={field}>{branches.map(b => <option key={b.id} value={b.id}>{branchLabel(b.name)}</option>)}</select>
                            : <div className="input-field text-sm bg-muted/40">{branchLabel(branches.find(b => b.id === branch)?.name || "—")}</div>)}
                        {row("إسم المادة", <input ref={nameRef} autoFocus value={name} onChange={e => setName(e.target.value)} className={field} />)}
                        {row("الشركة", <NameSelect label="الشركة" what="شركة" value={supplier} names={names.suppliers} onChange={setSupplier} />)}
                        {row("كود المادة", <input value={code} onChange={e => setCode(e.target.value)} dir="ltr" placeholder="تلقائي" className={field} />)}
                        {row("المجموعة", <NameSelect label="المجموعة" what="مجموعة" value={category} names={names.groups} onChange={setCategory} />)}
                        {row("الباركود", <input value={barcode} onChange={e => setBarcode(e.target.value)} dir="ltr" placeholder="بحث عن طريق الباركود" className={field} />)}
                        {row("الإضافة", <input value={notes} onChange={e => setNotes(e.target.value)} className={field} />)}
                        {sameName && <p className="md:col-span-2 text-xs text-amber-400 font-bold">موجودة مادة بنفس الاسم بهذا المخزن. إذا هي غيرها (حجم ثاني) خلّي الحجم بالاسم.</p>}
                    </div>

                    <div className="rounded-xl border border-border p-3 space-y-3">
                        <div className="text-sm font-bold border-b border-border pb-2">عام</div>
                        {!service && <>
                            {level > 0 && row("عدد التعبئات", <select value={level} onChange={e => setLevel(Number(e.target.value) as Level)} className="input-field text-sm w-24">
                                {[1, 2, 3].map(n => <option key={n} value={n}>{n}</option>)}</select>)}
                            <datalist id="inventoryUnits">{suggestions.map(u => <option key={u} value={u} />)}</datalist>
                            <div className="flex flex-col md:flex-row md:items-end gap-3">
                                {newUnits.map((u, i) => <div key={i} className="contents">
                                    {i > 0 && <label className="text-xs text-muted-foreground md:w-32 shrink-0 leading-snug">كم {u || ORD[i]} بـ{newUnits[i - 1] || ORD[i - 1]}
                                        <input inputMode="decimal" dir="ltr" value={i === 1 ? f1 : f2} onChange={e => (i === 1 ? setF1 : setF2)(e.target.value)} className={`${field} mt-1`} /></label>}
                                    <div className="flex-1 min-w-0 space-y-1.5 rounded-lg border border-border p-2">
                                        {level > 0 && <label className="flex items-center gap-2 text-xs cursor-pointer">
                                            <input type="radio" name="defaultUnit" checked={i === newUnits.indexOf(base)} onChange={() => makeBase(i)} /> التعبئة الافتراضية</label>}
                                        {level > 0 && row("التعبئة", <input list="inventoryUnits" value={units[i]} placeholder={i === 0 ? "كارتون" : i === 1 ? "دبة" : "لتر"}
                                            onChange={e => setUnits(prev => prev.map((x, k) => (k === i ? e.target.value : x)))} className={field} />)}
                                        {row("العدد", <input inputMode="decimal" dir="ltr" value={withCommasDecimal(qtyBy[i])} placeholder="0" onChange={e => setQtyBy(prev => prev.map((x, k) => (k === i ? noCommas(e.target.value) : x)))} className={field} />)}
                                    </div>
                                </div>)}
                            </div>
                        </>}

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-2">
                            {!service && seePurchase ? row("عملة الشراء", <select value={buyCur} onChange={e => setBuyCur(e.target.value as PurchaseCurrency)} className={field}>
                                <option value="IQD">دينار</option><option value="USD">دولار</option></select>) : <div className="hidden md:block" />}
                            {row("عملة البيع", <div className="input-field text-sm bg-muted/40">دينار</div>)}
                            {!service && seePurchase && packPrices ? <label className="flex items-center gap-2 text-sm cursor-pointer">
                                <input type="checkbox" checked={!!lockPct} onChange={e => setLockPct(e.target.checked ? newUnits.map((_, i) => profitOf(i)) : null)} /> اعتماد النسبة</label> : <div className="hidden md:block" />}

                            {newUnits.map((u, i) => <div key={i} className="contents">
                                {!service && seePurchase ? row(`شراء ${level === 0 ? "" : u || ORD[i]}`.trim(), <input inputMode="decimal" dir="ltr"
                                    value={withCommasDecimal(buyEdit?.i === i ? buyEdit.text : buyOf(i) ?? (i === 0 ? purchase : ""))} onBlur={() => setBuyEdit(null)}
                                    onChange={e => typeBuy(i, noCommas(e.target.value))} className={field} />) : <div className="hidden md:block" />}
                                {packPrices ? row(i === 0 ? `بيع ${level === 0 ? "" : `${u || ORD[i]} `}العام` : `بيع ${u || ORD[i]}`, <input inputMode="decimal" dir="ltr" value={withCommasDecimal(prices[i])} disabled={!u}
                                    onChange={e => { const v = noCommas(e.target.value); setPriceBy(prev => ({ ...prev, [u]: v })); if (i > 0) setOwnSell(prev => prev.map((x, k) => (k === i ? v.trim() !== "" : x))); }}
                                    onBlur={() => setPriceBy(prev => ({ ...prev, [u]: floor500Text(prev[u] ?? "") }))} className={field} />)
                                    : <div className="hidden md:block" />}
                                {!service && seePurchase && packPrices ? row("نسبة الربح", buyCur === "IQD"
                                    ? <input inputMode="decimal" dir="ltr" key={`${i}|${profitOf(i)}`} defaultValue={profitOf(i) ?? ""} placeholder="%"
                                        onBlur={e => setRowProfit(i, e.target.value)} onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} className={field} />
                                    : <div className="input-field text-sm bg-muted/40 text-muted-foreground">—</div>) : <div className="hidden md:block" />}
                                {i === 0 && !service && seePurchase && <>
                                    {row("آخر شراء", <div className="input-field text-sm bg-muted/40 text-muted-foreground">—</div>)}<div className="hidden md:block" /><div className="hidden md:block" />
                                    {row("احتساب الكلفة", <div className="input-field text-sm bg-muted/40">معدل الكلفة</div>)}<div className="hidden md:block" /><div className="hidden md:block" />
                                </>}
                            </div>)}
                        </div>
                        {!service && newQty > 0 && level > 0 && newUnits.every(Boolean) && <p className="text-xs text-muted-foreground">الرصيد: <b className="text-foreground">{formatInventoryStock({ ...draft, quantity: String(newQty) })}</b></p>}
                    </div>
                </div> : <>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="md:col-span-2"><label className={label}>اسم المادة</label><input value={name} onChange={e => setName(e.target.value)} className={field} /></div>
                        {details}
                    </div>
                    <div className="space-y-3">{serviceSwitch}{!service && <><h3 className="font-bold text-sm">التعبئة</h3>{packaging}</>}</div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {service ? servicePrice : <>{qtyField}{minField}{purchaseField}</>}{otherPrices}{notesField}
                    </div>
                </>}

                {!isNew && <div className="flex flex-wrap gap-2 justify-end">
                    {canDelete && <button onClick={remove} disabled={saving} className="ml-auto px-4 py-2.5 rounded-xl border border-rose-500/40 text-rose-400 hover:bg-rose-500/10 font-bold flex items-center gap-2"><Trash2 size={16} /> حذف المادة</button>}
                    <button onClick={onClose} className="px-4 py-2.5 rounded-xl border border-border font-bold">إلغاء</button>
                    <button onClick={() => save()} disabled={saving} className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold disabled:opacity-60 flex items-center gap-2">
                        {saving && <Loader2 size={16} className="animate-spin" />} حفظ</button>
                </div>}
            </div>
        </div>
    );
}
