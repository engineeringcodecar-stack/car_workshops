"use client";

// The detail fields of one work-order service, as reception shows them under «يحتاج تغيير»: the
// material picked from the branch stock (with its packaging), the count, the unit price, notes; or,
// for a multi-product service (المضافات، المساحات، الإطارات), one row per product. Used by both
// reception forms and by «إضافة خدمة» on the work-order page, so all three save the same shape.
import { useState } from "react";
import { withCommas, digitsOnly, decimalsOnly } from "@/lib/format";
import { stockHits, linkStock, hasStockLink, withPackField, StockHitList, PackSelect, OutOfStockTag, type StockItem } from "@/app/reception/components/serviceStock";
import { priceFields, sumMultiProduct, type ServiceEntry, type DetailField } from "@/lib/workOrderServices";

type BranchStock = { items: StockItem[]; byId: Map<string, StockItem> };

export type ServiceDetailEditorProps<T extends ServiceEntry> = {
    svc: { key: string; detailFields: DetailField[] };
    entry: T;
    /** "stock": rows linked to the branch stock (standard and material forms); "plain": rows typed
     *  by hand (القطاع's tyres and wipers); null: the service's own fields. */
    multi: "stock" | "plain" | null;
    branchStock: BranchStock;
    /** One field typed (the caller stores it with applyServiceDetail). */
    onDetail: (field: string, value: string) => void;
    /** Any other change of the entry (stock link, packaging, a removed row). */
    onEntry: (update: (entry: T) => T) => void;
    /** Placeholder of a «plain» row's name. */
    rowLabel?: string;
    /** One labelled field per line, and each product row as a small two-column card («إضافة خدمة»
     *  on the work-order page). Reception keeps the default compact row. */
    stacked?: boolean;
};

const prodKeys = (details: Record<string, string>) => {
    const keys = Object.keys(details).filter(k => k.startsWith("prod_"));
    return keys.length === 0 ? ["prod_1"] : keys;
};

export default function ServiceDetailEditor<T extends ServiceEntry>({ svc, entry, multi, branchStock, onDetail, onEntry, rowLabel = "اسم المادة", stacked = false }: ServiceDetailEditorProps<T>) {
    // The field whose stock list is open («<service>_<field>»).
    const [focused, setFocused] = useState<string | null>(null);
    const closeSoon = () => setTimeout(() => setFocused(null), 250);
    // Stacked: a product row is a two-column card whose name spans the row; fixed widths go full.
    const rowCls = (compact: string) => stacked ? "grid grid-cols-2 gap-2 p-3 rounded-xl border border-border bg-background/40" : compact;
    const wide = (compact: string) => stacked ? "col-span-2 " + compact : compact;
    const width = (compact: string) => stacked ? "w-full" : compact;
    const labelled = (key: string, label: string, node: React.ReactNode) => stacked
        ? <label key={key} className="block text-xs font-bold text-muted-foreground"><span className="block mb-1">{label}</span>{node}</label>
        : node;

    if (multi === "plain") {
        return (
            <div className="flex flex-col gap-2 w-full">
                {prodKeys(entry.details).map((k, i) => {
                    const suf = k.replace("prod_", "");
                    const priceKey = `price_${suf}`, qtyKey = `qty_${suf}`, noteKey = `notes_${suf}`;
                    return (
                        <div key={k} className={rowCls("flex flex-wrap items-center gap-2")}>
                            <input type="text" placeholder={`${rowLabel} ${i + 1}`} className={wide("input-field text-xs py-1.5 flex-1 min-w-[120px]")} value={entry.details[k] || ""} onChange={e => onDetail(k, e.target.value)} />
                            <input type="text" inputMode="numeric" placeholder="العدد" dir="ltr" className="input-field text-xs py-1.5 flex-1 min-w-[80px] text-center" value={entry.details[qtyKey] || ""} onChange={e => onDetail(qtyKey, decimalsOnly(e.target.value))} />
                            <input type="text" inputMode="numeric" placeholder="سعر الوحدة" dir="ltr" className="input-field text-xs py-1.5 flex-1 min-w-[120px] text-left" value={withCommas(entry.details[priceKey] || "")} onChange={e => onDetail(priceKey, digitsOnly(e.target.value))} />
                            <input type="text" placeholder="ملاحظة" className="input-field text-xs py-1.5 flex-1 min-w-[120px]" value={entry.details[noteKey] || ""} onChange={e => onDetail(noteKey, e.target.value)} />
                            {i > 0 && (
                                <button type="button" onClick={() => onEntry(prev => {
                                    const nd = { ...prev.details }; delete nd[k]; delete nd[priceKey]; delete nd[qtyKey]; delete nd[noteKey];
                                    const sum = sumMultiProduct(nd);
                                    return { ...prev, details: nd, price: sum > 0 ? String(sum) : "" };
                                })} className="text-rose-500 hover:bg-rose-500/10 p-1.5 rounded-lg">✕</button>
                            )}
                        </div>
                    );
                })}
                <button type="button" onClick={() => onDetail(`prod_${Date.now()}`, "")} className="text-xs text-rose-500 font-bold border border-rose-500/30 rounded-lg py-1.5 hover:bg-rose-500/10 transition-colors w-max px-3">+ إضافة أخرى</button>
            </div>
        );
    }

    if (multi === "stock") {
        return (
            <div className="flex flex-col gap-2 w-full">
                {prodKeys(entry.details).map((k, i) => {
                    const priceKey = k.replace("prod_", "price_");
                    const fieldKey = svc.key + "_" + k;
                    const hits = focused === fieldKey ? stockHits(branchStock.items, entry.details[k] || "") : [];
                    return (
                        <div key={k} className={rowCls("flex items-center gap-2")}>
                            <div className={wide("relative flex-1")}>
                                <input
                                    type="text"
                                    placeholder={`اسم المنتج ${i + 1}`}
                                    className="input-field text-xs py-1.5 w-full"
                                    value={entry.details[k] || ""}
                                    onChange={e => onDetail(k, e.target.value)}
                                    onFocus={() => setFocused(fieldKey)}
                                    onBlur={closeSoon}
                                />
                                <OutOfStockTag entry={entry} field={k} />
                                {hits.length > 0 && (
                                    <div className="suggestion-dropdown scrollbar-thin">
                                        <StockHitList hits={hits} onPick={it => onEntry(prev => linkStock(prev, k, it))} />
                                    </div>
                                )}
                            </div>
                            {entry.stock?.[k] && <PackSelect className={width("w-32")} item={branchStock.byId.get(entry.stock[k].inventory_id)} value={entry.stock[k].packageUnit}
                                onChange={u => { const it = branchStock.byId.get(entry.stock?.[k]?.inventory_id || ""); if (it) onEntry(prev => linkStock(prev, k, it, u)); }} />}
                            <div className={`flex items-center gap-1 ${width("w-24")}`}>
                                <input type="text" placeholder="ملاحظات" className="input-field text-xs py-1.5 w-full text-right"
                                    value={entry.details[`notes_${k}`] || ""} onChange={e => onDetail(`notes_${k}`, e.target.value)} />
                            </div>
                            <div className={`flex items-center gap-1 ${width("w-16")}`}>
                                <input type="text" inputMode="numeric" placeholder="العدد" className="input-field text-xs py-1.5 w-full text-center" dir="ltr"
                                    value={entry.details[k.replace("prod_", "qty_")] || ""} onChange={e => onDetail(k.replace("prod_", "qty_"), decimalsOnly(e.target.value))} />
                            </div>
                            <div className={`flex items-center gap-1 ${width("w-24")}`}>
                                <input type="text" inputMode="numeric" placeholder="سعر الوحدة" readOnly={hasStockLink(entry, k)} className="input-field text-xs py-1.5 w-full text-left" dir="ltr"
                                    value={withCommas(entry.details[priceKey] || "")} onChange={e => onDetail(priceKey, digitsOnly(e.target.value))} />
                            </div>
                            {i > 0 && (
                                <button type="button" onClick={() => onEntry(prev => {
                                    const newDetails = { ...prev.details };
                                    delete newDetails[k]; delete newDetails[k.replace("prod_", "pack_")];
                                    delete newDetails[priceKey];
                                    delete newDetails[k.replace("prod_", "qty_")];
                                    const sum = sumMultiProduct(newDetails);
                                    return { ...prev, details: newDetails, price: sum > 0 ? String(sum) : "", stock: Object.fromEntries(Object.entries(prev.stock || {}).filter(([f]) => f !== k)) };
                                })} className="text-rose-500 hover:bg-rose-500/10 p-1.5 rounded-lg">✕</button>
                            )}
                        </div>
                    );
                })}
                <button type="button" onClick={() => onDetail(`prod_${Date.now()}`, "")}
                    className="text-xs text-rose-500 font-bold border border-rose-500/30 rounded-lg py-1.5 hover:bg-rose-500/10 transition-colors w-max px-3">
                    + منتج آخر
                </button>
            </div>
        );
    }

    return (
        <>
            {withPackField([...svc.detailFields, ...priceFields(svc)], entry).map(df0 => {
                if ("forField" in df0) {
                    const f = df0.forField, l = entry.stock?.[f], it = l ? branchStock.byId.get(l.inventory_id) : undefined;
                    return labelled(df0.key, "التعبئة", <PackSelect key={df0.key} className="flex-1 min-w-[120px]" item={it} value={l?.packageUnit || ""}
                        onChange={u => { if (it) onEntry(prev => linkStock(prev, f, it, u)); }} />);
                }
                const df = df0;
                if (df.key === "size") {
                    return labelled(df.key, "الحجم",
                        <select key={df.key} className="input-field text-xs py-1.5 flex-1 min-w-[120px]"
                            value={entry.details[df.key] || ""} onChange={e => onDetail(df.key, e.target.value)}>
                            <option value="">اختر الحجم</option>
                            <option value="دبة 1 لتر">دبة 1 لتر</option>
                            <option value="دبة 4 لتر">دبة 4 لتر</option>
                        </select>
                    );
                }
                const fieldKey = svc.key + "_" + df.key;
                // A material is suggested from the branch stock only (no typed-in list).
                const isMat = df.key === "brand" || df.key === "type";
                const hits = isMat && focused === fieldKey ? stockHits(branchStock.items, entry.details[df.key] || "") : [];
                return labelled(df.key, df.label,
                    <div key={df.key} className="relative flex-1 min-w-[120px]">
                        <input
                            type={df.key === "unitPrice" || df.key === "qty" ? "number" : "text"}
                            placeholder={df.label}
                            readOnly={df.key === "unitPrice" && hasStockLink(entry)}
                            className="input-field text-xs py-1.5 w-full"
                            value={entry.details[df.key] || ""}
                            onChange={e => onDetail(df.key, e.target.value)}
                            onFocus={() => { if (isMat) setFocused(fieldKey); }}
                            onBlur={closeSoon}
                        />
                        {isMat && <OutOfStockTag entry={entry} field={df.key} />}
                        {hits.length > 0 && (
                            <div className="suggestion-dropdown scrollbar-thin">
                                <StockHitList hits={hits} onPick={it => onEntry(prev => linkStock(prev, df.key, it))} />
                            </div>
                        )}
                    </div>
                );
            })}
        </>
    );
}
