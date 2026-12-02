// The services a work order records, with one name each: the list the sales plan picks from, so
// its targets count what reception actually writes (services[key] marked «يحتاج تغيير», or a free
// service ticked — see sales_sold in 20261124). The keys match MAIN_SERVICES / SECTOR_BRANCH_SERVICES
// / FREE_SERVICES in the two reception forms; a service added there belongs here too.
export type CatalogService = { key: string; label: string };

/** The 14 services of the workshop form (StandardReception). */
export const MAIN_SERVICE_LIST: CatalogService[] = [
    { key: "engineOil", label: "زيت المحرك" },
    { key: "oilFilter", label: "فلتر زيت المحرك" },
    { key: "airFilter", label: "فلتر الهواء" },
    { key: "acFilter", label: "فلتر التبريد" },
    { key: "brakeFluid", label: "زيت المكابح" },
    { key: "coolant", label: "ماء الراديتر" },
    { key: "battery", label: "البطارية" },
    { key: "engineBelts", label: "قايش المحرك" },
    { key: "brakePads", label: "دسكات السيارة" },
    { key: "sparkPlugs", label: "شمعات الاحتراق" },
    { key: "gearboxHydraulic", label: "هايدروليك الكير" },
    { key: "gearboxFilter", label: "فلتر الكير" },
    { key: "wipers", label: "المساحات" },
    { key: "additives", label: "المضافات والمحسنات" },
];

/** Extra services of the sector-branch form (SectorReception) that the workshop form does not have. */
export const SECTOR_EXTRA_LIST: CatalogService[] = [
    { key: "engineFlash", label: "فلاش محرك" },
    { key: "tires", label: "إطارات" },
    { key: "engineCeramic", label: "سيراميك محرك" },
    { key: "linerCleaner", label: "منظف بطانة (جكجكة)" },
    { key: "oilLeakPreventer", label: "مانع تسريب زيت" },
    { key: "smokePreventer", label: "مانع دخان / نقص زيت" },
    { key: "gearboxFlash", label: "فلاش كير" },
    { key: "gearboxOil", label: "زيت كير" },
    { key: "gearboxCeramic", label: "سيراميك كير" },
    { key: "gearboxAntiSlip", label: "مانع انزلاق الكير" },
    { key: "acCleaner", label: "منظف دورة التبريد" },
    { key: "injectorCleaner", label: "منظف بخاخات" },
    { key: "fuelSystemCleaner", label: "منظف نظام الوقود" },
    { key: "octaneBooster", label: "أوكتان بنزين" },
    { key: "batteryFilter", label: "فلتر البطارية" },
    { key: "windshieldFluid", label: "سائل غسيل جام" },
];

/** The free services ticked on every form. */
export const FREE_SERVICE_LIST: CatalogService[] = [
    { key: "windshieldWater", label: "ماء المساحات" },
    { key: "tirePressure", label: "ضغط الإطارات" },
    { key: "engineClean", label: "تنظيف محرك بالبخار" },
];

export const SERVICE_GROUPS: { title: string; items: CatalogService[] }[] = [
    { title: "الخدمات الأساسية", items: MAIN_SERVICE_LIST },
    { title: "خدمات فرع القطاع", items: SECTOR_EXTRA_LIST },
    { title: "الخدمات المجانية", items: FREE_SERVICE_LIST },
];

export const SERVICE_LABEL: Record<string, string> = Object.fromEntries(
    SERVICE_GROUPS.flatMap(g => g.items).map(s => [s.key, s.label]),
);
