// The work-order services and their fields, shared by the two reception forms (StandardReception,
// SectorReception) and «إضافة خدمة» on the work-order page, so a service added on the floor is saved
// exactly like reception saves it: selected_services[0].services[key] = { status, details, price, stock }.
// The database reads the stock links from there (public.work_order_stock_lines) and deducts them
// when the order is finished.
import { hiddenMainServices, branchFormKind } from "@/lib/reception";
import { unlinkIfRenamed, type StockLink } from "@/app/reception/components/serviceStock";

// Each service has a status and type-specific detail fields
export type ServiceEntry = {
    status: "جيد" | "يحتاج تغيير" | "";
    details: Record<string, string>; // flexible detail fields (type, number, qty, etc.)
    price: string;
    stock?: Record<string, StockLink>; // material fields picked from the branch stock (deducted on finish)
};

export type DetailField = { key: string; label: string; listId?: string };
export type ServiceDef = { key: string; label: string; detailFields: DetailField[]; guide?: string };

export const makeService = (): ServiceEntry => ({ status: "", details: {}, price: "" });

// The 14 main services — updated to match official paper form
export const MAIN_SERVICES: ServiceDef[] = [
    {
        key: "engineOil",
        label: "زيت المحرك",
        detailFields: [
            { key: "brand",     label: "نوع الزيت", listId: "oilBrands" },
            { key: "viscosity", label: "درجة اللزوجة", listId: "viscosities" },
            { key: "liters",    label: "عدد اللترات" },
             { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "oilFilter",
        label: "فلتر زيت المحرك",
        detailFields: [
            { key: "type",      label: "نوع الفلتر", listId: "oilFilterBrands" },
            { key: "filterNum", label: "رقم الفلتر", listId: "oilFilterCodes" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "airFilter",
        label: "فلتر الهواء",
        detailFields: [
            { key: "type",      label: "نوع الفلتر", listId: "airFilterBrands" },
            { key: "filterNum", label: "رقم الفلتر", listId: "airFilterCodes" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "acFilter",
        label: "فلتر التبريد",
        detailFields: [
            { key: "type",      label: "نوع الفلتر", listId: "acFilterBrands" },
            { key: "filterNum", label: "رقم الفلتر", listId: "acFilterCodes" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "brakeFluid",
        label: "زيت المكابح",
        detailFields: [
            { key: "type", label: "نوع الزيت", listId: "brakeFluids" },
            { key: "qty",  label: "عدد القطع" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "coolant",
        label: "ماء الراديتر",
        detailFields: [
            { key: "type", label: "نوع الماء", listId: "coolants" },
            { key: "size", label: "الحجم (4L / 1L)" },
            { key: "qty",  label: "العدد" },
             { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "battery",
        label: "البطارية",
        detailFields: [{ key: "type", label: "نوع البطارية والسعة", listId: "batteries" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "engineBelts",
        label: "قايش المحرك",
        detailFields: [
            { key: "type", label: "نوع القايش", listId: "engineBeltsBrands" },
            { key: "num",  label: "رقم القايش" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "brakePads",
        label: "دسكات السيارة",
        detailFields: [
            { key: "type", label: "نوع الدسكات", listId: "brakePadsBrands" },
            { key: "num",  label: "رقم الدسكات" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "sparkPlugs",
        label: "شمعات الاحتراق",
        detailFields: [
            { key: "type", label: "نوع الشمعات", listId: "sparkPlugsBrands" },
            { key: "num",  label: "رقم البلكات" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "gearboxHydraulic",
        label: "هايدروليك الكير",
        detailFields: [
            { key: "type", label: "نوع الهيدروليك", listId: "gearboxOils" },
            { key: "qty",  label: "عدد اللترات" }, { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "gearboxFilter",
        label: "فلتر الكير",
        detailFields: [
            { key: "type", label: "نوع الفلتر", listId: "gearboxFilterBrands" },
            { key: "filterNum", label: "رقم الفلتر", listId: "gearboxFilterCodes" },
             { key: "notes", label: "ملاحظات" }],
    },
    {
        key: "wipers",
        label: "المساحات",
        detailFields: [], // multi-product like additives (add more than one wiper)
    },
    {
        key: "additives",
        label: "المضافات والمحسنات",
        detailFields: [], // Rendered custom below
    },
];

// القطاع form: one material name and a count per service, in sections (SectorReception).
export const SECTOR_FORM_SERVICES: { section: string; items: ServiceDef[] }[] = [
    {
        section: "المحرك",
        items: [
            { key: "engineFlash", label: "فلاش محرك", guide: "أول زيارة / 30K كم", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "engineOil", label: "زيت محرك", guide: "5K - 10K km", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "oilFilter", label: "فلتر زيت محرك", guide: "مع تغيير الزيت", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "coolant", label: "ماء / سائل تبريد", guide: "عند النقص", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "engineCeramic", label: "سيراميك محرك", guide: "30K - 50K km", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "linerCleaner", label: "منظف بطانة (جكجكة)", guide: "كل 20K - 30K", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "oilLeakPreventer", label: "مانع تسريب زيت", guide: "عند نضوح زيت", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "smokePreventer", label: "مانع دخان / نقص زيت", guide: "عند نقص الزيت / دخان", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
        ]
    },
    {
        section: "الكير",
        items: [
            { key: "gearboxFlash", label: "فلاش كير", guide: "التبديل الكامل", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "gearboxOil", label: "زيت كير", guide: "40K - 60K km", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "gearboxFilter", label: "فلتر كير", guide: "مع زيت الكير", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "gearboxCeramic", label: "سيراميك كير", guide: "لحماية التروس", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "gearboxAntiSlip", label: "مانع انزلاق الكير", guide: "عند النتعة / التأخير", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
        ]
    },
    {
        section: "التبريد والفرامل",
        items: [
            { key: "airFilter", label: "فلتر هواء", guide: "5K - 10K km", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "acFilter", label: "فلتر تبريد", guide: "مع الفلتر / 6 أشهر", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "acCleaner", label: "منظف دورة التبريد", guide: "مع فلتر التبريد", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "brakeFluid", label: "زيت بريك", guide: "40K km", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
        ]
    },
    {
        section: "المنظفات والأساسيات",
        items: [
            { key: "injectorCleaner", label: "منظف بخاخات", guide: "10K - 20K km", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "fuelSystemCleaner", label: "منظف نظام الوقود", guide: "10K - 20K km", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "octaneBooster", label: "أوكتان بنزين", guide: "أساسي للوقود", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "battery", label: "البطارية", guide: "فحص دوري", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "batteryFilter", label: "فلتر البطارية", guide: "حسب الصيانة", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "wipers", label: "مساحات زجاج", guide: "موسمي", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
            { key: "windshieldFluid", label: "سائل غسيل جام", guide: "عند النقص", detailFields: [{ key: "type", label: "اسم المادة", listId: "materials" }, { key: "qty", label: "العدد" }, { key: "notes", label: "ملاحظات" }] },
        ]
    },
    {
        section: "الإطارات",
        items: [
            // Multi-product like additives: each tire = name + qty + note + unit price, "+" to add more.
            { key: "tires", label: "إطارات", guide: "بيع / تركيب", detailFields: [] },
        ]
    }
];

// Estimated minutes per service that needs work (reception's starting estimate).
export const SERVICE_ESTIMATED_MINUTES: Record<string, number> = {
    engineOil: 30,
    oilFilter: 20,
    airFilter: 20,
    acFilter: 20,
    brakeFluid: 25,
    coolant: 30,
    battery: 20,
    engineBelts: 30,
    brakePads: 30,
    sparkPlugs: 30,
    gearboxHydraulic: 45,
    gearboxFilter: 30,
    wipers: 15,
    additives: 10,
    // Sector Branch new service keys mapping
    engineFlash: 20,
    engineCeramic: 15,
    linerCleaner: 15,
    oilLeakPreventer: 15,
    smokePreventer: 15,
    gearboxFlash: 25,
    gearboxOil: 35,
    gearboxCeramic: 15,
    gearboxAntiSlip: 15,
    acCleaner: 20,
    injectorCleaner: 20,
    fuelSystemCleaner: 20,
    octaneBooster: 10,
    batteryFilter: 15,
    windshieldFluid: 10,
};

// Extra detail fields so EVERY service gets العدد × سعر الوحدة (price auto-computes as qty × unitPrice
// in setServiceDetail). Skips العدد when the service already has a qty/liters field.
export function priceFields(svc: { detailFields: { key: string }[] }): { key: string; label: string; listId?: string }[] {
    const keys = new Set(svc.detailFields.map(f => f.key));
    const extra: { key: string; label: string; listId?: string }[] = [];
    if (!keys.has('qty') && !keys.has('liters')) extra.push({ key: 'qty', label: 'العدد' });
    if (!keys.has('unitPrice')) extra.push({ key: 'unitPrice', label: 'سعر الوحدة' });
    return extra;
}

// Sum a multi-product service (additives): line total = price × quantity, quantity defaults to 1.
export function sumMultiProduct(details: Record<string, any>): number {
    let sum = 0;
    for (const dk of Object.keys(details)) {
        if (dk.startsWith('price_')) {
            const price = Number(details[dk] || 0);
            const qty = Number(details[dk.replace('price_', 'qty_')] || 0) || 1;
            sum += price * qty;
        }
    }
    return Math.round(sum);
}


/**
 * The material branches (الصناعية، الكراج، المجر): one «اسم المادة» and a count per service
 * instead of separate boxes such as oil brand, viscosity and litres (StandardReception).
 */
export function materialFormFields(svc: ServiceDef): DetailField[] {
    if (svc.key === 'coolant') {
        return [
            { key: "type",      label: "اسم المادة", listId: "coolants" },
            { key: "size",      label: "الحجم (4L / 1L)" },
            { key: "qty",       label: "العدد" },
            { key: "notes",     label: "ملاحظات" },
        ];
    }
    if (svc.key === 'additives' || svc.key === 'wipers') return []; // multi-product
    const nameKey = svc.key === 'engineOil' ? 'brand' : 'type';
    const originalField = svc.detailFields.find(f => f.key === nameKey || f.key === 'brand' || f.key === 'type');
    return [
        { key: nameKey,     label: "اسم المادة", listId: originalField?.listId },
        { key: "qty",       label: "العدد" },
        { key: "notes",     label: "ملاحظات" },
    ];
}

/** Multi-product services: several rows prod_N / qty_N / price_N, priced as their sum. */
export const MULTI_PRODUCT_KEYS = ["additives", "cleaners", "wipers", "tires"];

/**
 * One detail typed into a service: the value is stored, the line price follows (العدد × سعر الوحدة,
 * or the sum of a multi-product service's rows), and a material renamed by hand loses its stock
 * link. Same as the forms' setServiceDetail (whose material suggestion lists are empty since
 * 2026-12-05: materials come from the branch stock only).
 */
export function applyServiceDetail<T extends ServiceEntry>(entry: T, field: string, value: string, multi: boolean): T {
    const newDet = { ...entry.details, [field]: value };
    let newPrice = entry.price;
    if (multi) {
        const sum = sumMultiProduct(newDet);
        newPrice = sum > 0 ? String(sum) : '';
    } else {
        const q = parseFloat(newDet.qty || newDet.liters);
        const up = parseFloat(newDet.unitPrice);
        if (!isNaN(q) && !isNaN(up) && q > 0 && up > 0) {
            newPrice = Math.round(q * up).toString();
        } else if (!isNaN(up) && up > 0) {
            newPrice = up.toString();
        }
    }
    return unlinkIfRenamed({ ...entry, details: newDet, price: newPrice }, field);
}

/** The services a branch's work order offers, with the fields its reception form shows. */
export type BranchService = ServiceDef & { multi: "stock" | "plain" | null; section?: string };
export function servicesForBranch(branchName?: string | null): BranchService[] {
    const kind = branchFormKind(branchName);
    if (kind === "sector") {
        return SECTOR_FORM_SERVICES.flatMap(sec => sec.items.map(svc => ({
            ...svc, section: sec.section,
            multi: svc.key === "tires" || svc.key === "wipers" ? "plain" as const : null,
        })));
    }
    const hidden = hiddenMainServices(branchName);
    return MAIN_SERVICES.filter(svc => !hidden.includes(svc.key)).map(svc => ({
        ...svc,
        detailFields: kind === "material" ? materialFormFields(svc) : svc.detailFields,
        multi: svc.key === "additives" || svc.key === "wipers" ? "stock" as const : null,
    }));
}
