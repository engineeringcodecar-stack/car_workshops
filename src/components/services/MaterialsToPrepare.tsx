"use client";

// «المواد المطلوب تجهيزها» at the top of «استلام وتجهيز المواد»: what the supervisor has to bring
// out for this order, read from the order itself (selected_services, as the unified cards read it).
//   - every reception service marked «يحتاج تغيير» or added during the work, and every stock line
//     (customServices of kind "stock"): the material, packaging × count, and the stock of the
//     order's branch in that packaging, or «غير مربوطة بالمخزن» when it was typed by hand;
//   - a service that needs a material but has none written is shown in red («المادة غير محددة»);
//   - services that need no material (free checks, labour lines, custom lines) are listed below.
// «جاهز» is a checklist for the supervisor while preparing; it is not saved.
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Package, Wrench } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { getBaseUnit, packagingOptions, type InventoryPackaging } from "@/lib/inventory";
import { SERVICE_NAMES, materialsOf, type Material } from "@/components/services/RequestedServices";

const str = (v: unknown) => String(v ?? "").trim();
const NEEDS_CHANGE = "يحتاج تغيير";
/** Reception keys that are a note, not a part. Every other service key is a material to change. */
const NO_MATERIAL_KEYS = new Set(["workshopNotes"]);
const FREE_NAMES: Record<string, string> = { windshieldWater: "ماء المساحات", tirePressure: "ضغط الإطارات", engineClean: "تنظيف محرك بالبخار" };

export type PrepLine = { service: string; added: boolean; material: Material | null };
export type PrepList = { materials: PrepLine[]; withoutMaterials: { service: string; added: boolean }[] };

/** What the order asks to prepare. `materials` also holds the services whose material is missing (material: null). */
export function prepList(selected: unknown): PrepList {
    const arr: any[] = Array.isArray(selected) ? selected : selected ? [selected] : [];
    const materials: PrepLine[] = [];
    const withoutMaterials: { service: string; added: boolean }[] = [];
    arr.forEach(svc => {
        if (!svc || typeof svc !== "object") return;
        if (svc.is_paper_v2_format) {
            Object.entries((svc.services || {}) as Record<string, any>).forEach(([key, value]) => {
                if (!value || !SERVICE_NAMES[key]) return;
                const added = value.addedDuringWork === true;
                if (value.status !== NEEDS_CHANGE && !added) return;
                const service = SERVICE_NAMES[key];
                if (NO_MATERIAL_KEYS.has(key)) { withoutMaterials.push({ service, added }); return; }
                const named = materialsOf(value).filter(m => m.name);
                if (named.length === 0) materials.push({ service, added, material: null });
                else named.forEach(m => m.service ? withoutMaterials.push({ service: m.name, added }) : materials.push({ service, added, material: m }));
            });
            Object.entries(FREE_NAMES).forEach(([key, label]) => { if (svc.freeServices?.[key]) withoutMaterials.push({ service: label, added: false }); });
            ((svc.customServices || []) as any[]).forEach(cs => {
                if (!cs) return;
                const added = cs.addedDuringWork === true;
                if (cs.kind === "stock" && cs.stock && !cs.stock.service) {
                    materials.push({
                        service: "مادة من المخزن", added,
                        material: { name: str(cs.stock.name) || str(cs.label), linked: !!cs.stock.inventory_id, inventoryId: cs.stock.inventory_id, pack: str(cs.stock.packageUnit), qty: str(cs.stock.qty) || str(cs.qty) || "1" },
                    });
                } else {
                    withoutMaterials.push({ service: str(cs.label) || (cs.kind === "carWash" ? "غسل" : "خدمة"), added });
                }
            });
        } else if (svc.is_paper_format) {
            // Old orders: checkboxes only, no materials written.
            const legacy: [unknown, string][] = [[svc.services?.engineOil, "تغيير زيت المحرك"], [svc.services?.transOil, "تغيير زيت ناقل الحركة"],
                [svc.services?.filters, "تغيير الفلاتر"], [svc.services?.cooling, "تنظيف دورة التبريد"], [svc.services?.brakes, "فحص نظام الفرامل"],
                [svc.services?.comprehensive, "فحص شامل"]];
            legacy.forEach(([on, name]) => { if (on) withoutMaterials.push({ service: name, added: false }); });
        } else if (str(svc.name)) {
            // A custom line added on the floor (selected_services[1..]).
            withoutMaterials.push({ service: str(svc.name), added: svc.addedDuringWork === true });
        }
    });
    return { materials, withoutMaterials };
}

/** Nothing to prepare and nothing to do: reception has not written the order's services yet. */
export const prepIsEmpty = (p: PrepList) => p.materials.length === 0 && p.withoutMaterials.length === 0;

type StockRow = InventoryPackaging & { id: string; name: string; branch_id: string | null };
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-US");
const qtyOf = (m: Material) => { const n = parseFloat(String(m.qty).replace(/,/g, "")); return isFinite(n) && n > 0 ? n : 1; };

/** The linked stock items, read from the order's branch. */
function useLinkedStock(ids: string[], branchId: string | null | undefined) {
    const key = ids.slice().sort().join(",");
    const [rows, setRows] = useState<Map<string, StockRow> | null>(null);
    useEffect(() => {
        if (!key) { setRows(new Map()); return; }
        let alive = true;
        setRows(null);
        (supabase as any).from("inventory")
            .select("id,name,branch_id,quantity,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,price_unit1,price_unit2,price_unit3")
            .in("id", key.split(","))
            .then(({ data }: { data: StockRow[] | null }) => {
                if (!alive) return;
                setRows(new Map((data || []).filter(r => !branchId || !r.branch_id || r.branch_id === branchId).map(r => [r.id, r])));
            });
        return () => { alive = false; };
    }, [key, branchId]);
    return rows;
}

export default function MaterialsToPrepare({ prep, branchId, onDetails }: {
    prep: PrepList;
    branchId: string | null | undefined;
    /** «تفاصيل الصيانة» when the order has nothing written yet. */
    onDetails: () => void;
}) {
    const ids = useMemo(() => Array.from(new Set(prep.materials.map(l => l.material?.inventoryId).filter((x): x is string => !!x))), [prep]);
    const stock = useLinkedStock(ids, branchId);
    const [ready, setReady] = useState<Set<number>>(new Set());

    // What all the lines of one item need, in its base unit: two lines of the same oil share its stock.
    const needBase = useMemo(() => {
        const m = new Map<string, number>();
        prep.materials.forEach(l => {
            const it = l.material?.inventoryId ? stock?.get(l.material.inventoryId) : undefined;
            if (!it || !l.material) return;
            const opt = packagingOptions(it).find(o => o.unit === (l.material!.pack || getBaseUnit(it)));
            m.set(it.id, (m.get(it.id) || 0) + qtyOf(l.material) * (opt?.stockPerUnit || 1));
        });
        return m;
    }, [prep, stock]);

    if (prepIsEmpty(prep)) {
        return (
            <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 space-y-3" dir="rtl">
                <p className="flex items-start gap-2 text-sm font-bold text-amber-500">
                    <AlertTriangle size={18} className="shrink-0 mt-0.5" />
                    لم تُحدَّد المواد من قبل الاستقبال. اضغط «تفاصيل الصيانة» ثم أضف الخدمات.
                </p>
                <button type="button" onClick={onDetails} className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-sm flex items-center justify-center gap-2">
                    <Wrench size={16} /> تفاصيل الصيانة
                </button>
            </div>
        );
    }

    const toggle = (i: number) => setReady(prev => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; });

    const stockTag = (m: Material) => {
        if (!m.inventoryId) return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-muted text-muted-foreground border border-border">غير مربوطة بالمخزن</span>;
        if (stock === null) return <Loader2 size={12} className="animate-spin text-muted-foreground" />;
        const it = stock.get(m.inventoryId);
        if (!it) return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-orange-500/10 text-orange-500 border border-orange-500/30">مو موجودة بمخزن الفرع</span>;
        const unit = m.pack || getBaseUnit(it);
        const opt = packagingOptions(it).find(o => o.unit === unit);
        const perUnit = opt?.stockPerUnit || 1;
        const available = (Number(it.quantity) || 0) / perUnit;
        const enough = (Number(it.quantity) || 0) >= (needBase.get(it.id) || qtyOf(m) * perUnit);
        return enough
            ? <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/30">متوفر {fmt(available)}</span>
            : <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-orange-500/10 text-orange-500 border border-orange-500/30">الرصيد ما يكفي: {fmt(available)}</span>;
    };

    return (
        <div className="space-y-4" dir="rtl">
            {prep.materials.length > 0 && (
                <div className="space-y-2">
                    <h4 className="text-sm font-bold text-foreground flex items-center gap-2"><Package size={16} className="text-rose-500" /> المواد المطلوب تجهيزها</h4>
                    {prep.materials.map((l, i) => {
                        const m = l.material;
                        if (!m) {
                            return (
                                <div key={i} className="p-3 rounded-xl border border-rose-500/50 bg-rose-500/10">
                                    <p className="text-sm font-bold text-foreground">{l.service}{l.added && <span className="mr-2 text-[11px] text-amber-500">إضافية</span>}</p>
                                    <p className="text-xs font-bold text-rose-500 mt-1">المادة غير محددة</p>
                                </div>
                            );
                        }
                        const done = ready.has(i);
                        return (
                            <label key={i} className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${done ? "border-emerald-500/50 bg-emerald-500/5" : "border-border bg-background/40"}`}>
                                <div className="min-w-0 flex-1 space-y-1">
                                    <p className="text-sm font-bold text-foreground">{l.service}{l.added && <span className="mr-2 text-[11px] text-amber-500">إضافية</span>}</p>
                                    <p className="text-sm text-foreground/90 break-words">{m.name}</p>
                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <span className="text-muted-foreground">{m.pack || "العدد"} × <span className="font-mono">{m.qty || "1"}</span></span>
                                        {stockTag(m)}
                                    </div>
                                </div>
                                <span className="shrink-0 flex flex-col items-center gap-1 pt-0.5">
                                    <input type="checkbox" checked={done} onChange={() => toggle(i)} className="w-5 h-5 accent-emerald-500" />
                                    <span className={`text-[11px] font-bold ${done ? "text-emerald-500" : "text-muted-foreground"}`}>{done ? <CheckCircle2 size={12} className="inline" /> : null} جاهز</span>
                                </span>
                            </label>
                        );
                    })}
                </div>
            )}
            {prep.withoutMaterials.length > 0 && (
                <div className="space-y-1.5">
                    <h4 className="text-xs font-bold text-muted-foreground">خدمات بدون مواد</h4>
                    {prep.withoutMaterials.map((w, i) => (
                        <p key={i} className="text-sm text-foreground px-3 py-2 rounded-lg bg-muted/50 border border-border">
                            {w.service}{w.added && <span className="mr-2 text-[11px] text-amber-500">إضافية</span>}
                        </p>
                    ))}
                </div>
            )}
        </div>
    );
}
