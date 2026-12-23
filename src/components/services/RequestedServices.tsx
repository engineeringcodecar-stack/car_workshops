"use client";

// «الخدمات المطلوبة» on the work-order page: one card per service, the same height and layout for
// every kind of line (reception's services, free checks, extra lines, stock materials, services
// added on the floor), read from the fields themselves, never from a joined text.
//   line 1: the service, with «إضافية» when it was added during the work
//   line 2: the material, with a mark when it is linked to the branch stock
//   line 3: packaging × quantity («لتر × 4»)
//   left:   the price and the time in minutes
// Reception's lines come first, then the added ones by the time they were added.
import { Package } from "lucide-react";
import { SERVICE_ESTIMATED_MINUTES } from "@/lib/workOrderServices";

/** Names of the service keys saved in selected_services[0].services (both reception forms). */
export const SERVICE_NAMES: Record<string, string> = {
    engineOil: "زيت المحرك", oilFilter: "فلتر زيت المحرك", airFilter: "فلتر الهواء", acFilter: "فلتر التبريد",
    brakeFluid: "زيت المكابح", coolant: "ماء الراديتر", battery: "البطارية", engineBelts: "قايش المحرك",
    brakePads: "دسكات السيارة", sparkPlugs: "شمعات الاحتراق", gearboxHydraulic: "هايدروليك الكير", gearboxFilter: "فلتر الكير",
    wipers: "الماسحات", additives: "المضافات والمحسنات",
    engineFlash: "فلاش محرك", engineCeramic: "سيراميك محرك", linerCleaner: "منظف بطانة (جكجكة)", oilLeakPreventer: "مانع تسريب زيت",
    smokePreventer: "مانع دخان / نقص زيت", gearboxFlash: "فلاش كير", gearboxOil: "زيت كير", gearboxCeramic: "سيراميك كير",
    gearboxAntiSlip: "مانع انزلاق الكير", acCleaner: "منظف دورة التبريد", injectorCleaner: "منظف بخاخات",
    fuelSystemCleaner: "منظف نظام الوقود", octaneBooster: "أوكتان بنزين", batteryFilter: "فلتر البطارية",
    windshieldFluid: "سائل غسيل جام", tires: "إطارات",
    transOil: "زيت الفتيس (ناقل الحركة)", brakeCable: "تيل الفرامل", shockAbsorbers: "المساعدين",
    hydraulics: "الهيدروليك والمصمات", workshopNotes: "ملاحظة الصيانة",
};
const FREE_SERVICE_NAMES: Record<string, string> = { windshieldWater: "ماء المساحات", tirePressure: "ضغط الإطارات", engineClean: "تنظيف محرك بالبخار" };

export type ServiceLine = {
    name: string;
    added: boolean;
    addedAt?: string;
    materials: Material[];
    price: number;
    minutes: number | null;
    note?: string;
    seq: number;
};

const str = (v: unknown) => String(v ?? "").trim();
const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/,/g, "")); return isFinite(n) ? n : 0; };

/** A material of a line: its name, the stock item it is linked to (if any), packaging and count. */
export type Material = { name: string; linked: boolean; service?: boolean; inventoryId?: string; pack: string; qty: string };

/** The materials of one reception service (selected_services[0].services[key]), from its fields:
 *  one per product row (prod_N) for المضافات/المساحات/الإطارات, otherwise the brand/type field. */
export function materialsOf(value: any): Material[] {
    const d: Record<string, string> = value?.details || {};
    const stock = value?.stock || {};
    const prods = Object.keys(d).filter(k => k.startsWith("prod_") && str(d[k]));
    if (prods.length > 0) {
        return prods.map(k => {
            const suf = k.slice(5);
            return { name: str(d[k]), linked: !!stock[k], service: !!stock[k]?.service, inventoryId: stock[k]?.inventory_id, pack: str(d[`pack_${suf}`]) || str(stock[k]?.packageUnit), qty: str(d[`qty_${suf}`]) || "1" };
        });
    }
    const field = str(d.brand) ? "brand" : str(d.type) ? "type" : "";
    const name = [field ? str(d[field]) : "", str(d.viscosity), str(d.filterNum) && `#${str(d.filterNum)}`, str(d.num) && `#${str(d.num)}`, str(d.size)]
        .filter(Boolean).join(" · ");
    const qty = str(d.qty) || str(d.liters);
    const pack = str(d.pack) || (field ? str(stock[field]?.packageUnit) : "") || (str(d.liters) && !str(d.qty) ? "لتر" : "");
    return name || qty ? [{ name, linked: !!(field && stock[field]), service: !!(field && stock[field]?.service), inventoryId: field ? stock[field]?.inventory_id : undefined, pack, qty }] : [];
}

/** The order's lines, from the fields of selected_services. */
export function serviceLines(selected: unknown): ServiceLine[] {
    const arr: any[] = Array.isArray(selected) ? selected : selected ? [selected] : [];
    const out: ServiceLine[] = [];
    let seq = 0;
    arr.forEach(svc => {
        if (!svc || typeof svc !== "object") return;
        if (svc.is_paper_v2_format) {
            Object.entries((svc.services || {}) as Record<string, any>).forEach(([key, value]) => {
                if (!value || !SERVICE_NAMES[key] || value.status === "جيد") return;
                const d: Record<string, string> = value.details || {};
                const hasDetails = Object.values(d).some(v => str(v) !== "");
                if (!value.status && str(value.price) === "" && !hasDetails) return;
                const materials = materialsOf(value);
                out.push({
                    name: SERVICE_NAMES[key], added: value.addedDuringWork === true, addedAt: value.addedAt,
                    materials, price: num(value.price), minutes: SERVICE_ESTIMATED_MINUTES[key] || 30,
                    note: str(d.notes) || undefined, seq: seq++,
                });
            });
            Object.entries(FREE_SERVICE_NAMES).forEach(([key, label]) => {
                if (svc.freeServices?.[key]) out.push({ name: label, added: false, materials: [], price: 0, minutes: 10, note: "فحص مجاني", seq: seq++ });
            });
            ((svc.customServices || []) as any[]).forEach(cs => {
                if (!cs) return;
                const isStock = cs.kind === "stock" && cs.stock && !cs.stock.service; // labour from the stock is work, not a material
                out.push({
                    name: str(cs.label) || (isStock ? str(cs.stock?.name) : "") || "خدمة",
                    added: cs.addedDuringWork === true, addedAt: cs.addedAt,
                    materials: isStock ? [{ name: str(cs.stock.name), linked: true, inventoryId: cs.stock.inventory_id, pack: str(cs.stock.packageUnit), qty: str(cs.stock.qty) || "1" }]
                        : cs.kind === "carWash" && str(cs.washType) ? [{ name: str(cs.washType), linked: false, pack: "", qty: "" }]
                        : str(cs.qty) ? [{ name: "", linked: false, pack: "", qty: str(cs.qty) }] : [],
                    price: num(cs.price), minutes: isStock ? null : 30, note: str(cs.notes) || undefined, seq: seq++,
                });
            });
        } else if (svc.is_paper_format) {
            const legacy: [boolean, string, number][] = [
                [!!svc.services?.engineOil, "تغيير زيت المحرك", 30], [!!svc.services?.transOil, "تغيير زيت ناقل الحركة", 45],
                [!!svc.services?.filters, "تغيير الفلاتر", 20], [!!svc.services?.cooling, "تنظيف دورة التبريد", 60],
                [!!svc.services?.brakes, "فحص نظام الفرامل", 30], [!!svc.services?.comprehensive, "فحص شامل (خدمة الإعزاز)", 60],
                [!!svc.texts?.deviceCheck, `فحص بالجهاز: ${str(svc.texts?.deviceCheck)}`, 30], [!!svc.texts?.maintenanceText, `ادامة: ${str(svc.texts?.maintenanceText)}`, 45],
            ];
            legacy.forEach(([on, name, minutes]) => { if (on) out.push({ name, added: false, materials: [], price: 0, minutes, seq: seq++ }); });
        } else {
            // A line added on the floor (selected_services[1..]) or an old free-form entry.
            const details = typeof svc.details === "string" ? str(svc.details) : "";
            out.push({
                name: str(svc.name) || "خدمة", added: svc.addedDuringWork === true,
                addedAt: svc.addedAt,
                materials: str(svc.qty) ? [{ name: "", linked: false, pack: "", qty: str(svc.qty) }] : [],
                price: num(svc.price), minutes: num(svc.estimatedMinutes) || 30,
                note: str(svc.notes) || details || undefined, seq: seq++,
            });
        }
    });
    const reception = out.filter(l => !l.added);
    const added = out.filter(l => l.added).sort((a, b) => (a.addedAt || "").localeCompare(b.addedAt || "") || a.seq - b.seq);
    return [...reception, ...added];
}

export default function RequestedServices({ selected }: { selected: unknown }) {
    const lines = serviceLines(selected);
    if (lines.length === 0) return <p className="text-muted-foreground text-sm">لم يتم تحديد خدمات رئيسية.</p>;
    return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {lines.map((l, i) => (
                <div key={i} title={l.note} className={`flex justify-between gap-3 p-3 min-h-[92px] bg-card border rounded-xl shadow-sm transition-colors ${l.added ? "border-amber-500/40" : "border-border hover:border-rose-500/30"}`}>
                    <div className="min-w-0 flex-1 space-y-1">
                        <p className="flex items-center gap-2 font-bold text-foreground text-sm">
                            <span className="truncate">{l.name}</span>
                            {l.added && <span className="shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/10 text-amber-400 border border-amber-500/30">إضافية</span>}
                        </p>
                        {l.materials.length === 0 ? (
                            <p className="text-xs text-muted-foreground">{l.note || "—"}</p>
                        ) : l.materials.map((m, j) => (
                            <div key={j} className="text-xs">
                                <p className="flex items-center gap-1.5 text-foreground/90 truncate">
                                    {m.name || <span className="text-muted-foreground">بدون مادة</span>}
                                    {m.linked && <span title="مربوطة بمخزن الفرع: تنخصم بالإنهاء" className="shrink-0 text-emerald-400"><Package size={12} /></span>}
                                </p>
                                {m.qty && <p className="text-muted-foreground" dir="rtl">{m.pack || "العدد"} × <span className="font-mono">{m.qty}</span></p>}
                            </div>
                        ))}
                    </div>
                    <div className="shrink-0 flex flex-col items-end justify-between gap-2 text-left">
                        <span className={`font-mono text-xs font-bold px-2 py-0.5 rounded border ${l.price > 0 ? "text-emerald-500 bg-emerald-500/10 border-emerald-500/20" : "text-muted-foreground bg-muted border-border"}`}>
                            {l.price > 0 ? `${l.price.toLocaleString("en-US")} د.ع` : "—"}
                        </span>
                        {l.minutes != null && <span className="font-mono text-xs font-bold text-rose-500 bg-rose-500/10 border border-rose-500/20 px-2 py-0.5 rounded">{l.minutes} د</span>}
                    </div>
                </div>
            ))}
        </div>
    );
}
