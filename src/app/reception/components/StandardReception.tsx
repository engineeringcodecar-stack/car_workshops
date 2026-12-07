"use client";

import { billedLines } from "@/lib/closedInvoice";
import { HandoverDialog } from "@/components/WorkOrderStageButtons";
import { transitionOrder } from "@/lib/workflow";
import { ROUTE_CITIES, ROUTE_SEP, routeCities, normalizeRoute } from "@/lib/driverRoutes";
import { useUnsavedGuard, useScrollTopOn } from "@/lib/useUnsavedGuard";
import { useState, useEffect, useMemo, useRef } from "react";
import StockMaterials, { isStockLine } from "./StockMaterials";
import { useBranchStock, stockHits, linkStock, unlinkIfRenamed, hasStockLink, withPackField, StockHitList, PackSelect, OutOfStockTag, type StockLink } from "./serviceStock";
import { useSearchParams, useRouter } from "next/navigation";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { useAuth } from "@/lib/AuthProvider";
import { useCan } from "@/lib/useCan";
import { discountProblem, useDiscountCap } from "@/lib/discount";
import { normalizeIraqiPhone, phoneProblem, vehicleFieldProblem, focusField, type FieldProblem } from "@/lib/validate";
import { supabase } from "@/lib/supabase";
import { normalizeBookletCode } from "@/lib/booklet";
import {
    UserPlus, Car, Save, Phone, Hash, AlertCircle, Loader2,
    CheckCircle2, ArrowLeft, ArrowRight, FileText, Printer, Play, X
} from "lucide-react";
import { showSuccess, showError } from "@/lib/alerts";
import { withCommas, withCommasDecimal, digitsOnly, decimalsOnly, toLatinDigits } from "@/lib/format";
import { PrintableInspectionReport } from "@/components/PrintableInspectionReport";
import { syncOrderToGoogleSheets } from "@/lib/googleSheetsSync";
import { useContracts } from "@/lib/contracts";
import ContractBanner from "@/components/ContractBanner";
import { hiddenMainServices, serviceInUse, usesMaterialForm, branchFormKind, matchSavedCar, defaultSavedCar, type SavedCar } from "@/lib/reception";
import { matchesWords, searchWords } from "@/lib/textMatch";

type Step = 1 | 2 | 3;

// Each of the 14 services has a status and type-specific detail fields
type ServiceEntry = {
    status: "جيد" | "يحتاج تغيير" | "";
    details: Record<string, string>; // flexible detail fields (type, number, qty, etc.)
    price: string;
    stock?: Record<string, StockLink>; // material fields picked from the branch stock (deducted on finish)
};

const makeService = (): ServiceEntry => ({ status: "", details: {}, price: "" });

// غسل السيارة (المجر and الكراج branches). It is saved as one of the order's extra lines
// (customServices) under this fixed id, so the invoice, the totals and every report pick it
// up like any other extra line; the form only gives it a row of its own.
const CAR_WASH_ID = "car-wash";
type CarWashLine = { id: string; label: string; status: string; price: string; kind: "carWash"; washType: string; notes: string };
const CAR_WASH_TYPES = ["غسل خارجي", "غسل داخلي", "غسل داخلي وخارجي", "غسل كامل", "غسل محرك", "غسل وتلميع"];

const FREE_SERVICES = [
    { key: "windshieldWater", label: "ماء المساحات" },
    { key: "tirePressure",    label: "ضغط الإطارات" },
    { key: "engineClean",    label: "تنظيف محرك بالبخار" },
];

// The 14 main services — updated to match official paper form
const MAIN_SERVICES: { key: string; label: string; detailFields: { key: string; label: string; listId?: string }[] }[] = [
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

// Extra detail fields so EVERY service gets العدد × سعر الوحدة (price auto-computes as qty × unitPrice
// in setServiceDetail). Skips العدد when the service already has a qty/liters field.
function priceFields(svc: { detailFields: { key: string }[] }): { key: string; label: string; listId?: string }[] {
    const keys = new Set(svc.detailFields.map(f => f.key));
    const extra: { key: string; label: string; listId?: string }[] = [];
    if (!keys.has('qty') && !keys.has('liters')) extra.push({ key: 'qty', label: 'العدد' });
    if (!keys.has('unitPrice')) extra.push({ key: 'unitPrice', label: 'سعر الوحدة' });
    return extra;
}

// Sum a multi-product service (additives): line total = price × quantity, quantity defaults to 1.
function sumMultiProduct(details: Record<string, any>): number {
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

// Net order total: line prices minus the discount (never below 0). extrasTotal is what the
// workshop floor appended after reception (selected_services[1..]); it was added to
// total_price on its own, so it sits outside the discount.
// Line prices before the discount (the floor's later extras sit outside the discount).
function grossOfLines(services: Record<string, { price: string }>, customServices: { price: string }[]): number {
    return Object.values(services).reduce((acc, svc) => acc + (parseFloat(svc.price) || 0), 0)
        + customServices.reduce((acc, svc) => acc + (parseFloat(svc.price) || 0), 0);
}

function computeNetTotal(
    services: Record<string, ServiceEntry>,
    customServices: { price: string }[],
    discount: string,
    extrasTotal = 0
): string {
    const sumServices = Object.values(services).reduce((acc, svc) => acc + (parseFloat(svc.price) || 0), 0);
    const sumCustom = customServices.reduce((acc, svc) => acc + (parseFloat(svc.price) || 0), 0);
    const netTotal = Math.max(0, sumServices + sumCustom - (parseFloat(discount) || 0));
    return Math.round(netTotal + extrasTotal).toString();
}

// Prices of the entries the work-order page appends after selected_services[0]
// (read the same way the audit page reads them).
function sumExtraEntries(selected: unknown): number {
    if (!Array.isArray(selected)) return 0;
    return selected.slice(1).reduce((acc: number, e: { price?: unknown; is_paper_v2_format?: boolean } | null) =>
        e && !e.is_paper_v2_format ? acc + (Number(e.price) || 0) : acc, 0);
}

// Phones are matched/stored as typed digits only: Arabic-Indic -> Latin, no spaces or
// dashes (a leading "+" stays), so the same number always hits the unique clients.phone.
// A valid Iraqi mobile is stored as 07XXXXXXXXX (+964 / spaces removed); anything else is
// only cleaned, so an old customer saved another way is still found.
const normalizePhone = (value: string): string => {
    const iraqi = normalizeIraqiPhone(value);
    return /^07\d{9}(\/\d{1,4})?$/.test(iraqi) ? iraqi : toLatinDigits(value).replace(/[\s-]/g, "");
};

// Estimated minutes per service that needs work (reception's starting estimate).
const SERVICE_ESTIMATED_MINUTES: Record<string, number> = {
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

// Module-level so an edit can compare against the estimate the loaded order implies.
function estimateMinutes(
    services: Record<string, { status?: string } | null>,
    freeServices: Record<string, boolean>,
    customServices: unknown[]
): number {
    let calculatedDuration = 0;
    Object.entries(services).forEach(([key, val]) => {
        if (val && val.status === 'يحتاج تغيير') {
            calculatedDuration += SERVICE_ESTIMATED_MINUTES[key] || 30;
        }
    });
    Object.values(freeServices).forEach(val => {
        if (val) {
            calculatedDuration += 10;
        }
    });
    if (Array.isArray(customServices)) {
        // Stock materials are not work of their own: they don't add time.
        calculatedDuration += customServices.filter(c => !isStockLine(c)).length * 30;
    }
    return calculatedDuration || 30; // fallback minimum
}

const SECTOR_BRANCH_SERVICES = [
    {
        section: "المحرك",
        items: [
            { key: "engineFlash", label: "فلاش محرك", guide: "أول زيارة / 30K كم", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "engineFlashBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "engineOil", label: "زيت محرك", guide: "5K - 10K km", detailFields: [
                { key: "brand", label: "النوع / الماركة", listId: "oilBrands" },
                { key: "viscosity", label: "درجة اللزوجة", listId: "viscosities" },
                { key: "qty", label: "عدد اللترات" },
                 { key: "notes", label: "ملاحظات" }]},
            { key: "oilFilter", label: "فلتر زيت محرك", guide: "مع تغيير الزيت", detailFields: [
                { key: "brand",      label: "النوع / الماركة", listId: "oilFilterBrands" },
                { key: "filterNum", label: "رقم الفلتر", listId: "oilFilterCodes" }, { key: "notes", label: "ملاحظات" }]},
            { key: "coolant", label: "ماء / سائل تبريد", guide: "عند النقص", detailFields: [
                { key: "brand", label: "النوع / الماركة", listId: "coolants" },
                { key: "qty",  label: "العدد" },
                 { key: "notes", label: "ملاحظات" }]},
            { key: "engineCeramic", label: "سيراميك محرك", guide: "30K - 50K km", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "engineCeramicBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "linerCleaner", label: "منظف بطانة (جكجكة)", guide: "كل 20K - 30K", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "linerCleanerBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "oilLeakPreventer", label: "مانع تسريب زيت", guide: "عند نضوح زيت", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "oilLeakPreventerBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "smokePreventer", label: "مانع دخان / نقص زيت", guide: "عند نقص الزيت / دخان", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "smokePreventerBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
        ]
    },
    {
        section: "الكير",
        items: [
            { key: "gearboxFlash", label: "فلاش كير", guide: "التبديل الكامل", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "gearboxFlashBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "gearboxOil", label: "زيت كير", guide: "40K - 60K km", detailFields: [
                { key: "brand", label: "النوع / الماركة", listId: "gearboxOils" },
                { key: "qty",  label: "اللترات" }, { key: "notes", label: "ملاحظات" }]},
            { key: "gearboxFilter", label: "فلتر كير", guide: "مع زيت الكير", detailFields: [
                { key: "brand", label: "النوع / الماركة", listId: "gearboxFilterBrands" },
                { key: "filterNum", label: "رقم الفلتر", listId: "gearboxFilterCodes" },
                 { key: "notes", label: "ملاحظات" }]},
            { key: "gearboxCeramic", label: "سيراميك كير", guide: "لحماية التروس", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "gearboxCeramicBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "gearboxAntiSlip", label: "مانع انزلاق الكير", guide: "عند النتعة / التأخير", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "gearboxAntiSlipBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
        ]
    },
    {
        section: "التبريد والفرامل",
        items: [
            { key: "airFilter", label: "فلتر هواء", guide: "5K - 10K km", detailFields: [
                { key: "brand",      label: "النوع / الماركة", listId: "airFilterBrands" },
                { key: "filterNum", label: "رقم الفلتر", listId: "airFilterCodes" }, { key: "notes", label: "ملاحظات" }]},
            { key: "acFilter", label: "فلتر تبريد", guide: "مع الفلتر / 6 أشهر", detailFields: [
                { key: "brand",      label: "النوع / الماركة", listId: "acFilterBrands" },
                { key: "filterNum", label: "رقم الفلتر", listId: "acFilterCodes" }, { key: "notes", label: "ملاحظات" }]},
            { key: "acCleaner", label: "منظف دورة التبريد", guide: "مع فلتر التبريد", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "acCleanerBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "brakeFluid", label: "زيت بريك", guide: "40K km", detailFields: [
                { key: "brand", label: "النوع / الماركة", listId: "brakeFluids" },
                { key: "qty",  label: "عدد القطع" }, { key: "notes", label: "ملاحظات" }]},
        ]
    },
    {
        section: "المنظفات والأساسيات",
        items: [
            { key: "injectorCleaner", label: "منظف بخاخات", guide: "10K - 20K km", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "injectorCleanerBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "fuelSystemCleaner", label: "منظف نظام الوقود", guide: "10K - 20K km", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "fuelSystemCleanerBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "octaneBooster", label: "أوكتان بنزين", guide: "أساسي للوقود", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "octaneBoosterBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "battery", label: "البطارية", guide: "فحص دوري", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "batteries" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "batteryFilter", label: "فلتر البطارية", guide: "حسب الصيانة", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "batteryFilterBrands" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
            { key: "wipers", label: "مساحات زجاج", guide: "موسمي", detailFields: [
                { key: "brand", label: "النوع / الماركة", listId: "wiperBrands" },
                { key: "size", label: "حجم الماسحات", listId: "wiperSizes" }, { key: "notes", label: "ملاحظات" }]},
            { key: "windshieldFluid", label: "سائل غسيل جام", guide: "عند النقص", detailFields: [{ key: "brand", label: "النوع / الماركة", listId: "windshieldFluids" }, { key: "qty", label: "الكمية" }, { key: "notes", label: "ملاحظات" }] },
        ]
    }
];

const initServices = (): Record<string, ServiceEntry> => {
    const obj: Record<string, ServiceEntry> = {};
    MAIN_SERVICES.forEach(s => { obj[s.key] = makeService(); });
    SECTOR_BRANCH_SERVICES.forEach(section => {
        section.items.forEach(s => {
            obj[s.key] = makeService();
        });
    });
    return obj;
};

// ==================== لستات الاقتراحات الافتراضية الثابتة ====================

const DEFAULT_SUGGESTION_LISTS: Record<string, string[]> = {
    materials: [],
    oilBrands: [],
    viscosities: [],
    brakeFluids: [],
    coolants: [],
    oilFilterBrands: [],
    oilFilterCodes: [],
    airFilterBrands: [],
    airFilterCodes: [],
    acFilterBrands: [],
    acFilterCodes: [],
    gearboxFilterBrands: [],
    gearboxFilterCodes: [],
    batteryFilterBrands: [],
    gearboxOils: [],
    engineFlashBrands: [],
    engineCeramicBrands: [],
    linerCleanerBrands: [],
    oilLeakPreventerBrands: [],
    smokePreventerBrands: [],
    gearboxFlashBrands: [],
    gearboxCeramicBrands: [],
    gearboxAntiSlipBrands: [],
    acCleanerBrands: [],
    injectorCleanerBrands: [],
    fuelSystemCleanerBrands: [],
    octaneBoosterBrands: [],
    batteries: [],
    wiperBrands: [],
    wiperSizes: [],
    engineBeltsBrands: [],
    brakePadsBrands: [],
    sparkPlugsBrands: [],
    windshieldFluids: [],
    technicianNames: [],
    receptionistNames: [],
    supervisorNames: [],
    bayNumbers: []
};

// Tire size entered in ONE field and auto-slashed like a date: "205 / 55 / 16"
// (width 3 / aspect 2 / rim diameter 2). Kept split into {width,aspect,diameter} on save.
const formatTireSize = (raw: string): string => {
    const d = raw.replace(/\D/g, "").slice(0, 7);
    return [d.slice(0, 3), d.slice(3, 5), d.slice(5, 7)].filter(Boolean).join(" / ");
};
const parseTireSize = (val: string): { width: string; aspect: string; diameter: string } => {
    const [width = "", aspect = "", diameter = ""] = val.split("/").map(s => s.trim());
    return { width, aspect, diameter };
};

export default function StandardReception({
    branches,
    selectedBranchId,
    setSelectedBranchId,
    onClose,
    saleMode = false
}: {
    branches: { id: string; name: string }[];
    selectedBranchId: string;
    setSelectedBranchId: (id: string) => void;
    onClose: () => void;
    saleMode?: boolean;
}) {
    // "بيع منتج" order: same flow as a normal work order, but tagged as a sale so it
    // never requires a technician to finish. Initialized from the prop for new orders,
    // and overridden from the loaded record when editing an existing sale.
    const [isSale, setIsSale] = useState<boolean>(saleMode);
    const [originalBranchId, setOriginalBranchId] = useState<string | null>(null); // the edited order's branch as saved
    const { t } = useLanguage();
    const { user, employeeRole, employeeBranchId, employeeId } = useAuth();
    const searchParams = useSearchParams();
    const router = useRouter();
    const editId = searchParams.get('edit');
    const [editReportId, setEditReportId] = useState<string | null>(null);
    // Moving an order to another branch follows its permission (الصلاحيات ← الاستقبال); staff pinned
    // to a branch load only their own, so the full list is fetched for whoever may move orders.
    const can = useCan();
    const mayMove = can('orders.move_branch');
    const [allBranchList, setAllBranchList] = useState<{ id: string; name: string }[]>([]);
    useEffect(() => {
        if (!editReportId || !mayMove || branches.length > 1) return;
        supabase.from('branches').select('id, name').then(({ data }) => { if (data) setAllBranchList(data); });
    }, [editReportId, mayMove, branches.length]);
    const moveBranches = allBranchList.length > branches.length ? allBranchList : branches;
    // Edit-only: the order's own car (a corrected plate updates it instead of adding a car),
    // the floor-added extras' total, and the duration estimate the loaded services imply.
    const [editVehicleId, setEditVehicleId] = useState<string | null>(null);
    const [extrasTotal, setExtrasTotal] = useState(0);
    const [loadedEstimate, setLoadedEstimate] = useState<number | null>(null);

    // Wizard step
    const [step, setStep] = useState<Step>(1);

    // ---------- Branches ----------
    const [branchChangePending, setBranchChangePending] = useState<string | null>(null);

    // ---------- Suggestion Lists (from Supabase Database) ----------
    const [suggestionLists, setSuggestionLists] = useState<Record<string, any[]>>(DEFAULT_SUGGESTION_LISTS);
    const [focusedListId, setFocusedListId] = useState<string | null>(null);
    const [focusedInputValue, setFocusedInputValue] = useState<string>("");
    const [focusedFieldKey, setFocusedFieldKey] = useState<string | null>(null);

    useEffect(() => {
        // Fetch from Supabase
        async function loadFromDB() {
            const activeBranchId = selectedBranchId || employeeBranchId;
            if (!activeBranchId) return;

            try {
                let query = (supabase as any).from('suggestion_lists').select('key, items, branch_id');
                query = query.eq('branch_id', activeBranchId);
                // Abbas 2026-12-05: materials come from the branch stock only; the typed-in material
                // lists are not offered any more. Only the staff and bay lists are read.
                query = query.in('key', ['technicianNames', 'supervisorNames', 'receptionistNames', 'bayNumbers']);
                const { data, error } = await query;
                
                if (error) throw error;
                
                const fetchedLists: Record<string, any[]> = {};
                if (data && data.length > 0) {
                    // Sort data to ensure the active branch's entries come last and override others
                    const sortedData = [...data].sort((a, b) => {
                        if (a.branch_id === activeBranchId) return 1;
                        if (b.branch_id === activeBranchId) return -1;
                        return 0;
                    });

                    sortedData.forEach((row: any) => {
                        fetchedLists[row.key] = Array.isArray(row.items) ? row.items : [];
                    });
                }

                setSuggestionLists(() => {
                    const merged: Record<string, any[]> = {};
                    for (const key of Object.keys(DEFAULT_SUGGESTION_LISTS)) {
                        const src = fetchedLists[key] || DEFAULT_SUGGESTION_LISTS[key];
                        // الاقتراحات بدون أسعار (حسب طلب المستخدم): نُفرّغ أي سعر مخزّن حتى
                        // لا يظهر بالقوائم المنسدلة ولا يُعبّأ تلقائياً بخانات الفاتورة.
                        merged[key] = Array.isArray(src)
                            ? src.map((it: any) => (typeof it === 'object' && it !== null ? { ...it, price: "" } : it))
                            : src;
                    }
                    return merged;
                });
            } catch (err) {
                console.error("Failed to load suggestion lists from DB:", err);
            }
        }
        loadFromDB();
    }, [selectedBranchId, employeeBranchId]);

    const getFilteredSuggestions = () => {
        if (!focusedListId || !suggestionLists[focusedListId]) return [];
        
        const listItems = suggestionLists[focusedListId];
        const query = focusedInputValue.trim().toLowerCase();
        
        const normalized = listItems.map(item => {
            if (typeof item === 'object' && item !== null) {
                return {
                    name: item.name || "",
                    price: item.price || "",
                    serial: item.serial || ""
                };
            }
            return {
                name: String(item),
                price: "",
                serial: ""
            };
        });

        if (query.length === 0) {
            return normalized.slice(0, 10);
        }

        const words = searchWords(query); // every word anywhere, any order, one Arabic spelling
        return normalized.filter(item => matchesWords(words, item.name, item.serial)).slice(0, 30);
    };

    // ---------- Additional Fields ----------
    const [shiftName, setShiftName] = useState<string>("");
    const [shiftSupervisor, setShiftSupervisor] = useState<string>("");

    // ---------- Employees ----------
    const [employees, setEmployees] = useState<{ id: string; name: string; role: string }[]>([]);
    // Held as a NAME, not an employee id: reception staff are picked from the
    // "أسماء موظفي الاستقبال" suggestion list and don't need a login account.
    const [receptionistName, setReceptionistName] = useState<string>("");

    useEffect(() => {
        // Default to the signed-in user's own name for a new card.
        if (employeeId && !editId && !receptionistName) {
            const me = employees.find(e => e.id === employeeId);
            if (me) setReceptionistName(me.name);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [employeeId, editId, employees]);

    // Resolve the typed name back to an employee row when one exists, so
    // receptionist_id (and everything joining on it) keeps working as before.
    const resolvedReceptionistId = employees.find(
        e => e.name.trim() === receptionistName.trim()
    )?.id || "";

    const [selectedTechnicianId, setSelectedTechnicianId] = useState<string>("");
    const [assignedTechnician, setAssignedTechnician] = useState<string>("");

    // ---------- STEP 1: Customer & Vehicle ----------
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    // The number on file for the picked customer: an old record is not re-checked unless it is edited here.
    const loadedPhone = useRef("");
    // A failed step-1 check names its field: the form scrolls to it and shows the message under it.
    const [fieldErr, setFieldErr] = useState<FieldProblem | null>(null);
    const [clientSuggestions, setClientSuggestions] = useState<{ id: string; name: string; phone: string; vehicles: any[] }[]>([]);
    const [isSearchingClient, setIsSearchingClient] = useState(false);
    const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
    const [make, setMake] = useState("");
    const [model, setModel] = useState("");
    const [engineSize, setEngineSize] = useState("");
    // The returning customer's saved cars, and the engine size the form last filled in by
    // itself, so the box can follow the car being typed without overwriting a typed value.
    const [clientVehicles, setClientVehicles] = useState<SavedCar[]>([]);
    const filledEngine = useRef("");
    const [odometer, setOdometer] = useState("");
    const [odometerUnit, setOdometerUnit] = useState<'km' | 'mi'>('km');
    // Future odometer = current reading + a service interval. Quick buttons add the interval
    // in km; if the unit is miles the increment is converted (km × 0.6214).
    const [futureOdometer, setFutureOdometer] = useState("");
    // جهة التعاقد: "" = an ordinary cash customer, otherwise the contract this
    // order is billed to on credit (آجل) — it then lands in the contracts tab.
    // Reception never picks it: a contract order is only started from the contracts
    // tab, whose link carries ?contract=<id>. Editing reads it back from the order.
    const contractFromUrl = searchParams.get('contract') || "";
    const [contractId, setContractId] = useState(contractFromUrl);
    const contracts = useContracts();
    const [tireSize, setTireSize] = useState("");
    const FUTURE_INTERVALS = [3000, 5000, 8000, 10000];
    const addFutureKm = (km: number) => {
        const base = parseInt(odometer || "0") || 0;
        const inc = odometerUnit === 'mi' ? Math.round(km * 0.6214) : km;
        setFutureOdometer(String(base + inc));
    };
    const [plateNumber, setPlateNumber] = useState("");
    // Driver route (فرع الكراج) — intercity line, e.g. بصرة - بغداد - ناصرية.
    // The driver's name is the client name itself, so no separate name field.
    const [driverRoute, setDriverRoute] = useState("");

    // ---------- STEP 2: Services ----------
    const [freeServices, setFreeServices] = useState<Record<string, boolean>>({
        windshieldWater: false, tirePressure: false, engineClean: false,
    });
    const [services, setServices] = useState<Record<string, ServiceEntry>>(initServices());
    const [customServices, setCustomServices] = useState<{ id: string; label: string; status: string; price: string }[]>([]);

    // ---------- دفتر الخدمة ----------
    const [bookletType, setBookletType] = useState<"جديد" | "قديم" | "لا يوجد" | "">("");
    const [bookletChanges, setBookletChanges] = useState("");
    const [bookletSerial, setBookletSerial] = useState("");

    // ---------- STEP 3: Pricing & Notes ----------
    const [notes, setNotes] = useState("");
    const [bayNumber, setBayNumber] = useState("");
    const [totalPrice, setTotalPrice] = useState("");
    const [discount, setDiscount] = useState("");
    const discountCap = useDiscountCap();
    const [amountReceived, setAmountReceived] = useState("");
    // The order being edited has a closed invoice: its discount is shown but not editable (reopen first).
    const [closedInvoice, setClosedInvoice] = useState(false);

    // ---------- UI States ----------
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [createdWorkOrderId, setCreatedWorkOrderId] = useState<string | null>(null);
    // «تسليم للورشة» opens the supervisor window right after saving (a supervisor's own order is received at once).
    const [handoverTarget, setHandoverTarget] = useState<{ id: string; branchId: string | null } | null>(null);
    // Leaving with typed data asks first; each step opens at the top of the page.
    const formDirty = !createdWorkOrderId && (!!editReportId || step > 1 || !!(name.trim() || phone.trim() || make.trim() || plateNumber.trim()));
    const mayLeave = useUnsavedGuard(formDirty);
    useScrollTopOn(step);
    const [reportNumber, setReportNumber] = useState<number | null>(null);

    const isSectorBranch = branches.find(b => b.id === selectedBranchId)?.name === 'القطاع' || branches.find(b => b.id === selectedBranchId)?.name === 'فرع القطاع';
    const isIndustrialBranch = usesMaterialForm(branches.find(b => b.id === selectedBranchId)?.name);
    const isGarageBranch = ['الكراج', 'فرع الكراج'].includes(branches.find(b => b.id === selectedBranchId)?.name || '');
    // Matched by the word in the name, not the exact name: المجر is a new branch and no other
    // code depends on how it is spelled in the branches table.
    const hasCarWash = /المجر|الكراج/.test(branches.find(b => b.id === selectedBranchId)?.name || '');
    const branchStock = useBranchStock(selectedBranchId || "");

    // Services this branch does not offer are left out, unless the order already has them filled in.
    const hiddenServiceKeys = hiddenMainServices(branches.find(b => b.id === selectedBranchId)?.name)
        .filter(k => !serviceInUse(services[k])).join(',');

    const activeServicesList = useMemo(() => {
        return MAIN_SERVICES.filter(svc => !hiddenServiceKeys.split(',').includes(svc.key)).map(svc => {
            if (!isIndustrialBranch) return svc;
            
            let detailFields: { key: string; label: string; listId?: string }[] = [];
            
            if (svc.key === 'coolant') {
                detailFields = [
                    { key: "type",      label: "اسم المادة", listId: "coolants" },
                    { key: "size",      label: "الحجم (4L / 1L)" },
                    { key: "qty",       label: "العدد" },
                    
                    { key: "notes",     label: "ملاحظات" },
                ];
            } else if (svc.key === 'additives' || svc.key === 'wipers') {
                detailFields = []; // additives & wipers (المساحات) are handled custom (multi-product)
            } else {
                const nameKey = svc.key === 'engineOil' ? 'brand' : 'type';
                const originalField = svc.detailFields.find(f => f.key === nameKey || f.key === 'brand' || f.key === 'type');
                detailFields = [
                    { key: nameKey,     label: "اسم المادة", listId: originalField?.listId },
                    { key: "qty",       label: "العدد" },
                    
                    { key: "notes",     label: "ملاحظات" },
                ];
            }
            
            return { ...svc, detailFields };
        });
    }, [isIndustrialBranch, hiddenServiceKeys]);
    // ---------- Print Preview States ----------
    const [previewReportId, setPreviewReportId] = useState<string | null>(null);
    const [previewMode, setPreviewMode] = useState<'full' | 'short'>('full');
    const [previewReport, setPreviewReport] = useState<any>(null);
    const [previewLoading, setPreviewLoading] = useState(false);

    useEffect(() => {
        if (!previewReportId) {
            setPreviewReport(null);
            return;
        }
        const fetchPreview = async () => {
            setPreviewLoading(true);
            const { data } = await supabase
                .from("inspection_reports")
                .select(`
                    id, report_number, status, created_at, completed_at, odometer_reading,
                    estimated_duration, elapsed_time, start_time, selected_services, notes, branch_id, total_price, bay_number,
                    branches(id, name),
                    vehicles (make, model, plate_number, engine_size, clients (name, phone)),
                    receptionist:receptionist_id(name)
                `)
                .eq("id", previewReportId)
                .single();
            if (data) {
                setPreviewReport(data);
            }
            setPreviewLoading(false);
        };
        fetchPreview();
    }, [previewReportId]);
    // Fetch employees on mount
    useEffect(() => {
        let empQuery = supabase.from('employees').select('id, name, role, branch_id').is('archived_at', null).order('name');

        const activeBranchId = selectedBranchId || employeeBranchId;
        if (activeBranchId) {
            empQuery = empQuery.eq('branch_id', activeBranchId);
        }

        empQuery.then(({ data }) => {
            if (data) setEmployees(data);
        });

        // Initialize active branch ID if it is not set yet
        if (!selectedBranchId && employeeBranchId) {
            setSelectedBranchId(employeeBranchId);
        } else if (!selectedBranchId && branches && branches.length > 0) {
            setSelectedBranchId(branches[0].id);
        }
    }, [employeeRole, employeeBranchId, selectedBranchId, branches]);

    // Load existing report for editing
    useEffect(() => {
        if (!editId) return;
        const loadReport = async () => {
            const { data } = await supabase.from('inspection_reports')
                .select(`id, report_number, status, notes, total_price, odometer_reading, odometer_unit, order_type, selected_services, branch_id, bay_number, receptionist_id, contract_id,
                         vehicles(id, make, model, engine_size, plate_number, booklet_serial, clients(id, name, phone))`)
                .eq('id', editId).single();

            if (data) {
                setEditReportId(data.id);
                setReportNumber((data as { report_number?: number | null }).report_number ?? null);
                setIsSale((data as { order_type?: string }).order_type === 'sale');
                setContractId((data as { contract_id?: string | null }).contract_id || "");
                const vehicle = Array.isArray(data.vehicles) ? data.vehicles[0] : data.vehicles;
                const client = vehicle ? (Array.isArray(vehicle.clients) ? vehicle.clients[0] : vehicle.clients) : null;
                
                if (client) {
                    setName(client.name); setPhone(client.phone); loadedPhone.current = client.phone || ""; setSelectedClientId(client.id);
                }
                if (vehicle) {
                    setMake(vehicle.make || ""); setModel(vehicle.model || "");
                    setEngineSize(vehicle.engine_size || ""); setPlateNumber(vehicle.plate_number || "");
                    setBookletSerial(vehicle.booklet_serial || "");
                    setEditVehicleId(vehicle.id);
                }
                setOdometer(data.odometer_reading?.toString() || "");
                setOdometerUnit((data as { odometer_unit?: string }).odometer_unit === 'mi' ? 'mi' : 'km');
                setNotes(data.notes || "");
                setBayNumber(data.bay_number || "");
                if (data.branch_id) { setSelectedBranchId(data.branch_id); setOriginalBranchId(data.branch_id); }
                // Fall back to the linked employee's name; the payload's own
                // receptionistName (set just below) wins when present.
                if (data.receptionist_id) {
                    const linked = employees.find(e => e.id === data.receptionist_id);
                    if (linked) setReceptionistName(linked.name);
                }
                
                const payload = Array.isArray(data.selected_services) ? data.selected_services[0] : data.selected_services;
                setExtrasTotal(sumExtraEntries(data.selected_services));
                // Same inputs the form state gets below, so an unchanged edit compares equal.
                setLoadedEstimate(estimateMinutes(payload?.services || {}, payload?.freeServices || {}, payload?.customServices || []));
                if (payload) {
                    setFutureOdometer(payload.futureOdometer || "");
                    setDriverRoute(payload.driverRoute || "");
                    if (payload.tireSize) {
                        const t = payload.tireSize;
                        setTireSize([t.width, t.aspect, t.diameter].filter(Boolean).join(" / "));
                    }
                    if (payload.freeServices) setFreeServices(payload.freeServices);
                    if (payload.services) setServices({ ...initServices(), ...payload.services });
                    if (payload.customServices) setCustomServices(payload.customServices);
                    if (payload.shiftName) setShiftName(payload.shiftName);
                    if (payload.shiftSupervisor) setShiftSupervisor(payload.shiftSupervisor);
                    if (payload.receptionistName) setReceptionistName(payload.receptionistName);
                    if (payload.technicianName) setAssignedTechnician(payload.technicianName);
                    if (payload.booklet) {
                        setBookletType(payload.booklet.type || "");
                        setBookletChanges(payload.booklet.changes || "");
                    }
                    if (payload.pricing) {
                        setTotalPrice(payload.pricing.totalPrice || data.total_price?.toString() || "");
                        setDiscount(payload.pricing.discount || "");
                        setClosedInvoice(payload.pricing.accounted === true);
                        setAmountReceived(payload.pricing.amountReceived || "");
                    } else {
                        setTotalPrice(data.total_price?.toString() || "");
                    }
                }
            }
        };
        loadReport();
    }, [editId]);

    // Barcode-scan flow: /reception?vehicle=<id> — prefill everything the system already knows
    // (name, phone, vehicle, tire size, booklet) so staff never re-ask a returning customer.
    const prefillVehicleId = searchParams.get('vehicle');
    useEffect(() => {
        if (!prefillVehicleId || editId) return;
        const loadPrefill = async () => {
            const { data: v } = await supabase.from('vehicles')
                .select('id, make, model, engine_size, plate_number, booklet_serial, clients(id, name, phone)')
                .eq('id', prefillVehicleId).single();
            if (!v) return;
            const client = Array.isArray(v.clients) ? v.clients[0] : v.clients;
            if (client) { setName(client.name || ""); setPhone(client.phone || ""); loadedPhone.current = client.phone || ""; setSelectedClientId(client.id); }
            setMake(v.make || ""); setModel(v.model || "");
            setEngineSize(v.engine_size || ""); setPlateNumber(v.plate_number || "");
            setBookletSerial(v.booklet_serial || "");
            if (v.booklet_serial) setBookletType("قديم");
            // Latest known tire size + booklet changes count from previous visits.
            const { data: reps } = await supabase.from('inspection_reports')
                .select('selected_services, created_at')
                .eq('vehicle_id', prefillVehicleId)
                .order('created_at', { ascending: false })
                .limit(15);
            let tire: any = null; let changes = "";
            for (const r of reps || []) {
                const p = Array.isArray(r.selected_services) ? r.selected_services[0] : r.selected_services;
                if (!tire && p?.tireSize) tire = p.tireSize;
                if (!changes && p?.booklet?.changes) changes = String(p.booklet.changes);
                if (tire && changes) break;
            }
            if (tire) setTireSize([tire.width, tire.aspect, tire.diameter].filter(Boolean).join(" / "));
            if (changes) setBookletChanges(changes);
        };
        loadPrefill();
    }, [prefillVehicleId, editId]);

    // Real-time calculation of total price, discount, and owed amounts
    useEffect(() => {
        setTotalPrice(computeNetTotal(services, customServices, discount, extrasTotal));
    }, [services, customServices, discount, extrasTotal]);

    // Custom services helpers
    const addCustomService = () => {
        setCustomServices(prev => [...prev, { id: Date.now().toString(), label: "", status: "", price: "" }]);
    };
    const removeCustomService = (id: string) => setCustomServices(prev => prev.filter(s => s.id !== id));
    const setCustomSvcField = (id: string, field: string, value: string) => {
        setCustomServices(prev => prev.map(s => {
            if (s.id === id) {
                const updated = { ...s, [field]: value };
                if (field === 'label') {
                    const list = suggestionLists["materials"];
                    if (list) {
                        const matched = list.find((item: any) => {
                            const itemName = typeof item === 'object' && item !== null ? item.name : String(item);
                            return itemName.trim().toLowerCase() === value.trim().toLowerCase();
                        });
                        if (matched && typeof matched === 'object' && matched !== null && matched.price) {
                            updated.price = String(matched.price);
                        }
                    }
                }
                return updated;
            }
            return s;
        }));
    };

    // Car wash row: type, notes and price, kept as one extra line with a fixed id.
    const carWash = customServices.find(s => s.id === CAR_WASH_ID) as CarWashLine | undefined;
    const setCarWashField = (field: "washType" | "notes" | "price", value: string) => {
        setCustomServices(prev => {
            const cur = prev.find(s => s.id === CAR_WASH_ID) as CarWashLine | undefined;
            const next: CarWashLine = { id: CAR_WASH_ID, kind: "carWash", label: "", status: "", washType: "", notes: "", price: "", ...cur, [field]: value };
            next.label = next.washType.trim() ? `غسل السيارة — ${next.washType.trim()}` : "غسل السيارة";
            const rest = prev.filter(s => s.id !== CAR_WASH_ID);
            // Every field cleared means the order has no wash.
            return !next.washType.trim() && !next.notes.trim() && next.price === "" ? rest : [next, ...rest];
        });
    };
    // Where the wash has its own row, it is left out of the general list of extra lines.
    // Stock materials have their own section («مواد من المخزن»).
    const otherCustoms = customServices.filter(s => (!hasCarWash || s.id !== CAR_WASH_ID) && !isStockLine(s));

    // Phone or Booklet Serial search
    useEffect(() => {
        if (typeof window !== "undefined") {
            const params = new URLSearchParams(window.location.search);
            const searchVal = params.get("search");
            if (searchVal && !phone) {
                setPhone(searchVal);
            }
        }
    }, []);

    useEffect(() => {
        if (!phone || phone.length < 3) { setClientSuggestions([]); setClientVehicles([]); return; }
        if (selectedClientId) return;
        let cancelled = false;
        const searchClient = async () => {
            setIsSearchingClient(true);
            // A scanner types the whole booklet URL — reduce it to the serial first.
            const trimmed = normalizeBookletCode(toLatinDigits(phone));
            if (trimmed.toUpperCase().startsWith("BK")) {
                // Query by booklet serial number
                const { data } = await supabase
                    .from('clients')
                    .select('id, name, phone, vehicles(make, model, engine_size, plate_number, booklet_serial)')
                    .eq('vehicles.booklet_serial', trimmed.toUpperCase());
                
                const filtered = data?.filter(c => c.vehicles?.some(v => v.booklet_serial?.toUpperCase() === trimmed.toUpperCase())) || [];
                setClientSuggestions(filtered);
            } else {
                // Query by phone
                const { data } = await supabase
                    .from('clients')
                    .select('id, name, phone, vehicles(make, model, engine_size, plate_number, booklet_serial)')
                    .ilike('phone', `%${normalizePhone(phone)}%`)
                    .limit(5);
                setClientSuggestions(data || []);
                // The whole number typed by hand, without picking the name from the list:
                // it is still this customer, so their saved cars are known.
                const exact = (data || []).filter(c => normalizePhone(c.phone || "") === normalizePhone(phone));
                if (!cancelled) setClientVehicles(exact.length === 1 ? exact[0].vehicles || [] : []);
            }
            setIsSearchingClient(false);
        };
        const timeout = setTimeout(searchClient, 500);
        return () => { cancelled = true; clearTimeout(timeout); };
    }, [phone, selectedClientId]);

    const selectSuggestion = (client: any) => {
        setPhone(client.phone);
        loadedPhone.current = client.phone || "";
        setName(client.name);
        setSelectedClientId(client.id);
        setClientSuggestions([]);
        setClientVehicles(client.vehicles || []);
        const v = defaultSavedCar(client.vehicles || []);
        if (v) {
            setMake(v.make || ""); setModel(v.model || "");
            setEngineSize(v.engine_size || ""); setPlateNumber(v.plate_number || "");
            setBookletSerial(v.booklet_serial || "");
            filledEngine.current = (v.engine_size || "").trim();
        }
    };

    // Returning customer: the engine size comes from their saved car. It follows the car
    // being typed (same plate, else same make and model), and only replaces an empty box or
    // a value this form filled in itself, never one the receptionist typed.
    useEffect(() => {
        const car = matchSavedCar(clientVehicles, plateNumber, make, model);
        if (!car) return;
        const size = (car.engine_size || "").trim();
        const current = engineSize.trim();
        if (current === size || (current !== "" && current !== filledEngine.current)) return;
        setEngineSize(size);
        filledEngine.current = size;
    // Deliberately not run when the box itself is edited, so it can be cleared and retyped.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clientVehicles, plateNumber, make, model]);

    const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setPhone(e.target.value);
        // Editing an order corrects THIS customer's number (the save patches the client
        // row). Dropping the selection made the save create a new client and vehicle.
        if (editReportId) return;
        if (selectedClientId) {
            setSelectedClientId(null);
            setName(""); setMake(""); setModel(""); setPlateNumber(""); setBookletSerial("");
            // The previous customer's engine size must not carry over to the next one.
            setEngineSize(""); setClientVehicles([]); filledEngine.current = "";
        }
    };

    // Update a service's status
    const setServiceStatus = (key: string, status: "جيد" | "يحتاج تغيير") => {
        setServices(prev => ({ ...prev, [key]: { ...prev[key], status } }));
    };

    // Update a service's detail field
    const setServiceDetail = (key: string, field: string, value: string) => {
        setServices(prev => {
            const newDet = { ...prev[key].details, [field]: value };
            let newPrice = prev[key].price;

            // Find listId
            let listId: string | undefined = undefined;
            const mainSvc = activeServicesList.find(s => s.key === key);
            const mainField = mainSvc?.detailFields.find(f => f.key === field);
            if (mainField?.listId) {
                listId = mainField.listId;
            } else {
                for (const sec of SECTOR_BRANCH_SERVICES) {
                    const item = sec.items.find(it => it.key === key);
                    const fld = item?.detailFields?.find(f => f.key === field);
                    if (fld?.listId) {
                        listId = fld.listId;
                        break;
                    }
                }
            }

            // Override listId for non-sector branches:
            if (!isSectorBranch) {
                if (listId && listId !== "technicianNames" && listId !== "supervisorNames" && listId !== "receptionistNames" && listId !== "bayNumbers") {
                    listId = "materials";
                } else if (field.startsWith('prod_')) {
                    listId = "materials";
                }
            }

            // Look up price in suggestions
            if (listId && suggestionLists[listId]) {
                const matchedItem = suggestionLists[listId].find(item => {
                    const itemName = typeof item === 'object' && item !== null ? item.name : String(item);
                    return itemName.trim().toLowerCase() === value.trim().toLowerCase();
                });
                
                if (matchedItem && typeof matchedItem === 'object' && matchedItem !== null && matchedItem.price) {
                    const itemPrice = String(matchedItem.price);
                    
                    if (itemPrice) {
                        newDet.unitPrice = itemPrice;
                    } else if (field.startsWith('prod_')) {
                        const priceKey = field.replace('prod_', 'price_');
                        newDet[priceKey] = itemPrice;
                    } else {
                        newPrice = itemPrice;
                    }
                }
            }

            // Recalculate totals for services with subtotal calculations
            if (key === 'additives' || key === 'cleaners' || key === 'wipers') {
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

            return {
                ...prev,
                [key]: unlinkIfRenamed({ ...prev[key], details: newDet, price: newPrice }, field)
            };
        });
    };

    const handleServiceDetailBlur = (key: string, field: string, value: string) => {
        let listId: string | undefined = undefined;
        const mainSvc = activeServicesList.find(s => s.key === key);
        const mainField = mainSvc?.detailFields.find(f => f.key === field);
        if (mainField?.listId) {
            listId = mainField.listId;
        } else {
            for (const sec of SECTOR_BRANCH_SERVICES) {
                const item = sec.items.find(it => it.key === key);
                const fld = item?.detailFields?.find(f => f.key === field);
                if (fld?.listId) {
                    listId = fld.listId;
                    break;
                }
            }
        }

        // Override listId for non-sector branches:
        if (!isSectorBranch) {
            if (listId && listId !== "technicianNames" && listId !== "supervisorNames" && listId !== "receptionistNames" && listId !== "bayNumbers") {
                listId = "materials";
            } else if (field.startsWith('prod_')) {
                listId = "materials";
            }
        }

        if (listId && suggestionLists[listId]) {
            const matchedItem = suggestionLists[listId].find(item => {
                if (typeof item === 'object' && item !== null) {
                    const itemSerial = String(item.serial || '').trim();
                    return itemSerial && itemSerial === value.trim();
                }
                return false;
            });

            if (matchedItem) {
                setServiceDetail(key, field, matchedItem.name);
            }
        }
    };

    // Update a service's price
    const setServicePrice = (key: string, value: string) => {
        setServices(prev => ({ ...prev, [key]: { ...prev[key], price: value } }));
    };

    // Same net figure as the live effect — this used to skip the discount, so moving
    // between steps saved the pre-discount sum.
    const calcTotal = () => {
        setTotalPrice(computeNetTotal(services, customServices, discount, extrasTotal));
    };

    const handleNextStep1 = () => {
        // The message used to show only at the top of the page while the receptionist was down at
        // «التالي», so the button looked dead: now the form scrolls to the field and says it there.
        const fail = (p: FieldProblem) => { setError(p.msg); setFieldErr(p); focusField(p.field); };
        if (!name || !phone || !make || !engineSize.trim()) {
            const field: FieldProblem["field"] = !phone ? "phone" : !name ? "name" : !make ? "make" : "engineSize";
            fail({ field, msg: "يرجى تعبئة الحقول المطلوبة (اسم، هاتف، نوع السيارة، حجم المحرك)" });
            return;
        }
        // A new customer, or a number edited on this card, must be a valid mobile («0770abc» passed
        // before when a customer was picked). An old number on file is left as it is unless edited.
        const phoneEdited = !!selectedClientId && normalizePhone(phone) !== normalizePhone(loadedPhone.current);
        const phoneIssue = !selectedClientId || phoneEdited ? phoneProblem(phone) : null;
        const fieldIssue: FieldProblem | null = phoneIssue ? { field: "phone", msg: phoneIssue }
            : vehicleFieldProblem({ engineSize, model, odometer, tireSize });
        if (fieldIssue) { fail(fieldIssue); return; }
        setError(null); setFieldErr(null); setStep(2);
    };

    const handleNextStep2 = () => { 
        setError(null); 
        calcTotal();
        setStep(3); 
    };

    // «حفظ فقط» and «حفظ وطباعة / مسودة» keep the order «مفتوح» (reception may still edit it).
    const handleSaveDraft = async () => saveWorkOrder('تم الاستلام', null, false);
    const handleSaveOnly = async () => saveWorkOrder('تم الاستلام', null, true);
    // Hand the car over to the workshop floor as "received" — the timer does NOT start here.
    // The supervisor starts the service (and sets its estimated time) from ساحة الورشة.
    // «تسليم للورشة»: save, then hand it over (opened → awaiting_supervisor) in the same go.
    const handleStartWorkOrder = async () => saveWorkOrder('تم الاستلام', null, false, true);

    /**
     * The client row for this card, creating one only when the number is genuinely new.
     *
     * clients.phone is UNIQUE. This used to insert blindly whenever the customer wasn't
     * picked from the suggestions list, so a RETURNING customer whose number the
     * receptionist typed by hand failed the whole order with
     * "duplicate key value violates unique constraint clients_phone_key".
     *
     * An existing row is reused as-is — the stored name is not overwritten, because the
     * number is the identity here and the saved name is usually the more complete one.
     */
    const resolveClientId = async (): Promise<string> => {
        if (selectedClientId) return selectedClientId;

        const cleanPhone = normalizePhone(phone);
        const cleanName = name.trim();

        const { data: existing } = await supabase
            .from('clients').select('id').eq('phone', cleanPhone).limit(1).maybeSingle();
        if (existing) return existing.id;

        const { data: nc, error: ce } = await supabase
            .from('clients').insert({ name: cleanName, phone: cleanPhone }).select('id').single();

        if (ce) {
            // 23505 = another receptionist registered the same number between the check
            // above and this insert. Fall back to their row instead of failing the card.
            if (ce.code === '23505') {
                const { data: raced } = await supabase
                    .from('clients').select('id').eq('phone', cleanPhone).limit(1).maybeSingle();
                if (raced) return raced.id;
            }
            throw ce;
        }
        return nc!.id;
    };

    /**
     * Editing an order whose invoice is CLOSED (pricing.accounted): its lines, total and discount are
     * frozen until it is reopened («إرجاع للعمل», logged in الرقابة), and it cannot be turned into a
     * direct sale. Notes, phone, plate and other details can still change. The database refuses the
     * same (closed_invoice_guard, 20261207/20261209). Closed direct sales keep their own path.
     */
    const CLOSED_LINES_MSG = "الفاتورة محاسَبة ومغلقة: لا تتغيّر بنودها ولا موادها ولا مجموعها ولا خصمها بالتعديل. افتحها أولاً بزر «إرجاع للعمل» (يُسجَّل في الرقابة)، ثم عدّل.";
    const closedEditProblem = async (): Promise<string | null> => {
        if (!editReportId) return null;
        const { data: row, error } = await supabase.from('inspection_reports')
            .select('selected_services, order_type').eq('id', editReportId).single();
        // Without the current state nothing is saved: an unchecked edit could change a closed invoice.
        if (error || !row) return "تعذّر التحقق من حالة الفاتورة قبل الحفظ. تحقق من الاتصال وحاول مجدداً.";
        const ex = (Array.isArray(row.selected_services) ? row.selected_services[0] : row.selected_services) || {};
        if ((ex.pricing || {}).accounted !== true || row.order_type === 'sale') return null;
        if (isSale) return "الفاتورة محاسَبة ومغلقة ولا تتحوّل إلى بيع مباشر. افتحها أولاً بزر «إرجاع للعمل» (يُسجَّل في الرقابة).";
        return billedLines(ex.services, ex.customServices) !== billedLines(services, customServices) ? CLOSED_LINES_MSG : null;
    };

    // After saving with «تسليم للورشة»: a supervisor receives the order himself; anyone else picks
    // the supervisor. Only an order still «مفتوح» is handed over.
    const handOverAfterSave = async (reportId: string, orderBranchId: string | null, roleNow: string | null) => {
        const { data: row } = await supabase.from('inspection_reports').select('workflow_stage').eq('id', reportId).maybeSingle();
        if (row?.workflow_stage !== 'opened') return;
        if (roleNow === 'Supervisor') {
            const { error: tErr } = await transitionOrder(reportId, 'preparing');
            if (tErr) showError("تم الحفظ", `لكن تعذّر استلامه: ${tErr}`);
            return;
        }
        setHandoverTarget({ id: reportId, branchId: orderBranchId });
    };

    const saveWorkOrder = async (status: 'تم الاستلام' | 'قيد العمل', startTime: string | null, skipStep3 = false, handover = false) => {
        setLoading(true); setError(null);
        try {
            // Engine size is mandatory. Step 1 already asks for it; this covers any other way in.
            if (!engineSize.trim()) throw new Error('حجم المحرك مطلوب. ارجع إلى بيانات السيارة وأدخله.');
            const discountIssue = discountProblem(parseFloat(discount) || 0, grossOfLines(services, customServices), discountCap);
            if (discountIssue) throw new Error(discountIssue);
            let branchId = null, employeeId = null, employeeRoleNow: string | null = null;
            if (user?.id) {
                const { data: emp } = await supabase.from('employees').select('id, branch_id, role').eq('auth_id', user.id).maybeSingle();
                if (emp) { employeeId = emp.id; branchId = emp.branch_id; employeeRoleNow = emp.role; }
            }

            // A closed invoice is checked BEFORE anything is written, so a refused edit leaves the
            // customer and the car untouched as well (they used to be saved before the refusal).
            const closedIssue = await closedEditProblem();
            if (closedIssue) throw new Error(closedIssue);

            const clientId = await resolveClientId();
            // Editing an order: the customer box edits THAT customer. resolveClientId keeps
            // the order's existing customer (selectedClientId), so a corrected name or phone
            // used to be thrown away and the order kept showing the old name.
            if (editReportId && selectedClientId) {
                const patch: { name?: string; phone?: string } = {};
                if (name.trim()) patch.name = name.trim();
                // Only a number edited on this card is written: rewriting an old number in a new spelling
                // (spaces removed) would hit the server's phone check although nobody changed it.
                if (normalizePhone(phone) && normalizePhone(phone) !== normalizePhone(loadedPhone.current)) patch.phone = normalizePhone(phone);
                const { error: ue } = await supabase.from('clients').update(patch).eq('id', selectedClientId);
                if (ue) {
                    if (ue.code === '23505') throw new Error('رقم الهاتف هذا مسجّل لعميل آخر. أعد الرقم الأصلي أو اختر العميل الصحيح.');
                    throw ue;
                }
            }

            let vehicleId: string | null = null;
            const cleanedPlate = plateNumber ? plateNumber.trim() : "";
            const cleanedMake = make ? make.trim() : "";
            const cleanedModel = model ? model.trim() : "";
            const cleanedEngine = engineSize ? engineSize.trim() : "";

            if (cleanedPlate !== "") {
                // Scope to THIS client so a returning customer's new car doesn't match
                // (or hijack) another client's vehicle with the same plate.
                const { data: evs } = await supabase.from('vehicles')
                    .select('id')
                    .eq('client_id', clientId)
                    .eq('plate_number', cleanedPlate)
                    .limit(1);
                if (evs && evs.length > 0) vehicleId = evs[0].id;
            } else if (cleanedMake !== "" || cleanedModel !== "") {
                const { data: evs } = await supabase.from('vehicles')
                    .select('id')
                    .eq('client_id', clientId)
                    .eq('make', cleanedMake)
                    .eq('model', cleanedModel)
                    .limit(1);
                if (evs && evs.length > 0) vehicleId = evs[0].id;
            }
            // Editing: a corrected plate/make/model fixes THIS order's car. With no other car
            // of the client matching, update the loaded vehicle instead of inserting a duplicate.
            if (!vehicleId && editReportId && editVehicleId) vehicleId = editVehicleId;

            let finalBookletSerial = bookletSerial ? bookletSerial.trim() : "";
            if (bookletType === 'جديد' && !finalBookletSerial) {
                const { data: lastVeh } = await supabase
                    .from('vehicles')
                    .select('booklet_serial')
                    .not('booklet_serial', 'is', null)
                    .order('booklet_serial', { ascending: false })
                    .limit(1);
                
                let nextNum = 10001;
                if (lastVeh && lastVeh.length > 0 && lastVeh[0].booklet_serial) {
                    const match = lastVeh[0].booklet_serial.match(/BK-(\d+)/);
                    if (match) {
                        nextNum = parseInt(match[1]) + 1;
                    }
                }
                finalBookletSerial = `BK-${nextNum}`;
                setBookletSerial(finalBookletSerial);
            }

            if (vehicleId) {
                const { error: vue } = await supabase.from('vehicles')
                    .update({
                        client_id: clientId,
                        make: cleanedMake,
                        model: cleanedModel,
                        engine_size: cleanedEngine,
                        plate_number: cleanedPlate || null,
                        booklet_serial: finalBookletSerial || null
                    })
                    .eq('id', vehicleId);
                if (vue) {
                    // booklet_serial is UNIQUE — this used to be ignored and the order saved anyway.
                    if (vue.code === '23505') throw new Error('رقم دفتر الخدمة هذا مسجّل لسيارة أخرى. صحّح رقم الدفتر أو اتركه فارغاً.');
                    throw vue;
                }
            } else {
                // New car for this client. booklet_serial is globally UNIQUE, so never
                // reuse a serial that already belongs to another vehicle (e.g. the old
                // car's serial auto-filled into the form) — that caused the insert to be
                // rejected and blocked the whole order. Drop it; staff can assign a
                // booklet to the new car separately.
                if (finalBookletSerial) {
                    const { data: dup } = await supabase.from('vehicles')
                        .select('id')
                        .eq('booklet_serial', finalBookletSerial)
                        .limit(1);
                    if (dup && dup.length > 0) finalBookletSerial = "";
                }
                const { data: nv, error: ve } = await supabase.from('vehicles')
                    .insert({
                        client_id: clientId,
                        make: cleanedMake,
                        model: cleanedModel,
                        engine_size: cleanedEngine,
                        plate_number: cleanedPlate || null,
                        booklet_serial: finalBookletSerial || null
                    })
                    .select('id').single();
                if (ve) throw ve;
                vehicleId = nv!.id;
            }

            const receptionistNameToSave = receptionistName.trim();

            const calculatedDuration = estimateMinutes(services, freeServices, customServices);

            const paperPayload = {
                is_paper_v2_format: true,
                freeServices,
                services,
                customServices,
                shiftName,
                shiftSupervisor,
                technicianName: assignedTechnician,
                booklet: { type: bookletType, changes: bookletChanges, serial: finalBookletSerial },
                pricing: { totalPrice, discount, amountReceived: contractId ? "0" : amountReceived, amountOwedByClient: "0", amountOwedToClient: "0" },
                receptionistName: receptionistNameToSave,
                futureOdometer: futureOdometer || "",
                tireSize: parseTireSize(tireSize),
                driverRoute: normalizeRoute(driverRoute),
            };

            const finalBranchId = selectedBranchId || branchId;

            if (editReportId) {
                // Merge over the CURRENT payload instead of replacing it, so fields reception
                // doesn't manage survive an edit: the per-technician ratings array (work-order
                // page) and the accounting state (pricing.accounted/accountedAt/grandTotal/
                // auditExcluded from the audit page). Replacing wholesale wiped them.
                const { data: freshRow, error: freshErr } = await supabase.from('inspection_reports')
                    .select('selected_services, estimated_duration, total_price').eq('id', editReportId).single();
                // Merging over a row we could not read would drop the accounting state (and its lock).
                if (freshErr || !freshRow) throw new Error("تعذّر قراءة الطلب قبل الحفظ. تحقق من الاتصال وحاول مجدداً.");
                const existing = (Array.isArray(freshRow?.selected_services) ? freshRow!.selected_services[0] : freshRow?.selected_services) || {};
                // A CLOSED invoice's money is frozen. Editing an accounted order used to
                // rewrite total_price (back to reception's pre-discount figure) and stomp
                // pricing.discount/amountReceived, while keeping the audit's grandTotal/
                // accounted/accountedAt — leaving the invoice showing totals from one
                // epoch and a net from another (e.g. مجموع 95,000, خصم 0, صافي 80,000).
                // Services/details may still be edited; the closed amounts may not.
                const isClosedInvoice = (existing.pricing || {}).accounted === true;
                // Closed: lines and money stay as they are. closedEditProblem refused any change above; checked
                // again on the row read just now, in case the invoice was closed in between.
                if (isClosedInvoice && !isSale && billedLines(existing.services, existing.customServices) !== billedLines(services, customServices)) {
                    throw new Error(CLOSED_LINES_MSG);
                }
                // A closed direct sale still follows its edited lines.
                let closedPricing: Record<string, unknown> = { ...(existing.pricing || {}) };
                let closedNet: number | null = null;
                if (isClosedInvoice && isSale) {
                    const num = (x: unknown) => parseFloat(String(x ?? '').replace(/,/g, '')) || 0;
                    const p = existing.pricing || {};
                    const extras = sumExtraEntries(freshRow?.selected_services);
                    const oldLines = parseFloat(computeNetTotal(existing.services || {}, existing.customServices || [], "0", extras));
                    const newLines = parseFloat(computeNetTotal(services, customServices, "0", extras));
                    const hasGrand = p.grandTotal !== undefined && p.grandTotal !== null && p.grandTotal !== "";
                    const oldGrand = hasGrand ? num(p.grandTotal) : num(freshRow?.total_price) + num(p.discount);
                    const grand = Math.max(0, newLines - Math.max(0, oldLines - oldGrand));
                    const fits = num(p.amountReceived) + num(p.discount) <= grand;
                    if (grand !== oldGrand && !fits && newLines !== oldLines) {
                        throw new Error("الفاتورة مغلقة والمبلغ الواصل أو الخصم أكبر من المجموع الجديد. أعد فتح الطلب أولاً ثم عدّل السعر.");
                    }
                    if (grand !== oldGrand && fits) {
                        closedPricing = { ...p, grandTotal: String(grand) };
                        closedNet = grand - num(p.discount);
                    }
                }
                const mergedPayload = {
                    ...existing,
                    ...paperPayload,
                    pricing: isClosedInvoice
                        ? closedPricing
                        : { ...(existing.pricing || {}), ...paperPayload.pricing },
                };
                const extraEntries = Array.isArray(freshRow?.selected_services) ? freshRow!.selected_services.slice(1) : [];

                const editUpdate: Record<string, unknown> = {
                    branch_id: finalBranchId, vehicle_id: vehicleId, receptionist_id: resolvedReceptionistId || employeeId,
                    odometer_reading: parseInt(odometer || "0") || 0,
                    odometer_unit: odometerUnit,
                    order_type: isSale ? 'sale' : 'maintenance',
                    contract_id: contractId || null,
                    notes, bay_number: bayNumber,
                    selected_services: [mergedPayload, ...extraEntries],
                };
                // estimated_duration is the supervisor's once the car is on the floor (and grows
                // with services added there). Only shift it by what this edit changed.
                const durationDelta = loadedEstimate === null ? 0 : calculatedDuration - loadedEstimate;
                if (durationDelta !== 0) editUpdate.estimated_duration = Math.max(1, (freshRow?.estimated_duration || 0) + durationDelta);
                // total_price on a closed invoice is the accountant's NET — only a repriced line moves it.
                // Otherwise keep the services the floor appended (selected_services[1..]) in it.
                if (closedNet !== null) editUpdate.total_price = closedNet;
                if (!isClosedInvoice) editUpdate.total_price = parseFloat(computeNetTotal(services, customServices, discount, sumExtraEntries(freshRow?.selected_services)));

                const { error: re } = await supabase.from('inspection_reports')
                    .update(editUpdate)
                    .eq('id', editReportId);

                if (re) throw re;
                syncOrderToGoogleSheets(editReportId); // fire-and-forget Google Sheets sync

                if (skipStep3) {
                    showSuccess(
                        "تم التعديل",
                        isClosedInvoice
                            ? closedNet !== null
                                ? `تم حفظ التعديلات. الفاتورة محاسَبة، وتم تعديل مجموعها إلى ${Number(closedPricing.grandTotal).toLocaleString('en-US')} د.ع حسب السعر الجديد.`
                                : "تم حفظ التعديلات. الفاتورة محاسَبة ومغلقة، فالمبالغ (المجموع/الخصم/الواصل) لم تتغير."
                            : "تم حفظ التعديلات بنجاح."
                    );
                    router.push('/work-orders');
                    setLoading(false);
                    return;
                }

                if (handover) await handOverAfterSave(editReportId, finalBranchId, employeeRoleNow);
                const { data: rd } = await supabase.from('inspection_reports').select('report_number').eq('id', editReportId).single();
                setCreatedWorkOrderId(editReportId);
                if (rd) setReportNumber(rd.report_number);
                setLoading(false);
                return;
            }

            const { data: rd, error: re } = await supabase.from('inspection_reports')
                .insert({
                    branch_id: finalBranchId, vehicle_id: vehicleId, receptionist_id: resolvedReceptionistId || employeeId,
                    odometer_reading: parseInt(odometer || "0") || 0,
                    odometer_unit: odometerUnit,
                    order_type: isSale ? 'sale' : 'maintenance',
                    contract_id: contractId || null,
                    status, total_price: parseFloat(totalPrice || "0"),
                    // Stage «مفتوح»: still reception's to edit, until it is handed to a supervisor.
                    // opened_by is stamped by the database (wo_stage_sync).
                    workflow_stage: 'opened',
                    notes, bay_number: bayNumber, start_time: startTime,
                    selected_services: [paperPayload],
                    estimated_duration: calculatedDuration,
                })
                .select('id, report_number').single();

            if (re) throw re;
            if (rd) syncOrderToGoogleSheets(rd.id); // fire-and-forget Google Sheets sync

            // A supervisor who opens the order receives it himself (opened → preparing, he is its supervisor).
            if (rd && employeeRoleNow === 'Supervisor') {
                const { error: tErr } = await transitionOrder(rd.id, 'preparing');
                if (tErr) showError("تم إنشاء الأمر", `لكن تعذّر استلامه: ${tErr}`);
            } else if (rd && handover) {
                setHandoverTarget({ id: rd.id, branchId: finalBranchId });
            }

            if (skipStep3) {
                showSuccess("تم الحفظ", "تم إنشاء أمر العمل بنجاح.");
                router.push('/work-orders');
                setLoading(false);
                return;
            }

            setCreatedWorkOrderId(rd!.id);
            setReportNumber(rd!.report_number);
        } catch (err: any) {
            console.error(err);
            setError(err.message || "حدث خطأ أثناء الحفظ.");
        } finally {
            setLoading(false);
        }
    };

    const resetWizard = (newBranchId?: string) => {
        setName(""); setPhone(""); setMake(""); setModel(""); setEngineSize("");
        setOdometer(""); setOdometerUnit('km'); setFutureOdometer(""); setTireSize(""); setPlateNumber(""); setNotes(""); setBayNumber("");
        setFreeServices({ windshieldWater: false, tirePressure: false, engineClean: false });
        setServices(initServices());
        setCustomServices([]);
        setBookletType("");
        setBookletChanges("");
        setContractId(contractFromUrl);
        setSelectedBranchId(newBranchId || "");
        setReceptionistName(employees.find(e => e.id === employeeId)?.name || ""); setSelectedTechnicianId(""); setAssignedTechnician("");
        setTotalPrice(""); setDiscount(""); setAmountReceived(""); setClosedInvoice(false);
        setCreatedWorkOrderId(null); setHandoverTarget(null); setReportNumber(null); setSelectedClientId(null); setEditReportId(null);
        setEditVehicleId(null); setExtrasTotal(0); setLoadedEstimate(null);
        setStep(1);
        // Clear the edit param but stay in the contract, like SaleForm's "new sale".
        router.replace(contractFromUrl ? `/reception?contract=${contractFromUrl}` : '/reception');
    };

    // ===================== JSX =====================
    return (
        <div className="p-6 md:p-8 space-y-8 animate-fade-in" dir="rtl">

            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                    <button onClick={async () => { if (step > 1) setStep((step - 1) as Step); else if (await mayLeave()) onClose(); }} className="p-2 bg-muted hover:bg-rose-500 hover:text-white rounded-xl transition-colors border border-border" title={step > 1 ? "رجوع خطوة واحدة" : "رجوع إلى قائمة أوامر العمل"}>
                        <ArrowRight size={24} />
                    </button>
                    <div>
                        <h1 className="text-2xl md:text-3xl font-display font-bold text-foreground mb-2 flex items-center gap-3">
                            <FileText className="text-rose-500" size={32} />
                            {editReportId
                                ? `${isSale ? "تعديل بيع" : "تعديل أمر العمل"}${reportNumber ? ` \u2066#${reportNumber}\u2069` : ""}`
                                : isSale ? "بيع منتج" : "أمر عمل جديد"}
                        </h1>
                        <p className="text-muted-foreground">{editReportId ? "عدّل البيانات ثم احفظ — لن يتغيّر شيء قبل الحفظ." : isSale ? "بيع منتج مباشر للعميل (بدون اسم فني)" : "إنشاء بطاقة عمل مفصّلة مطابقة للنموذج الرسمي للورشة"}</p>
                    </div>
                </div>
                <div className="flex items-center gap-2 bg-background/40 p-2 rounded-xl border border-border">
                    {["1. البيانات", "2. الفحص", "3. المراجعة"].map((label, i) => (
                        <div key={i} className={`px-4 py-1.5 rounded-lg text-sm font-bold transition-colors ${step >= i + 1 ? 'bg-rose-600 text-white' : 'text-muted-foreground'}`}>{label}</div>
                    ))}
                </div>
            </div>

            {error && (
                <div className="bg-rose-950/40 border border-rose-900/50 rounded-xl p-4 flex gap-3 text-rose-200">
                    <AlertCircle className="text-rose-400 shrink-0" size={20} />
                    <p>{error}</p>
                </div>
            )}

            {/* ===== STEP 1: Customer & Vehicle ===== */}
            {step === 1 && !createdWorkOrderId && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 animate-fade-in">
                    {/* Customer */}
                    <div className="glass-card p-6 rounded-2xl border border-rose-900/20">
                        <h2 className="text-xl font-bold text-foreground mb-6 flex items-center gap-2 border-b border-rose-500/20 pb-4">
                            <UserPlus className="text-rose-400" size={24} /> بيانات العميل
                        </h2>
                        <div className="space-y-4">
                            <div className="space-y-2 relative">
                                <label className="text-sm font-medium text-muted-foreground">رقم الهاتف <span className="text-rose-500">*</span></label>
                                <div className="relative">
                                    <Phone className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" size={18} />
                                    <input data-field="phone" type="tel" dir="ltr" placeholder="+964 7X XXX XXXX" className="input-field text-right" style={{ paddingRight: '2.5rem' }} value={phone} onChange={handlePhoneChange} />
                                    {isSearchingClient && <Loader2 className="absolute left-3 top-1/2 -translate-y-1/2 text-rose-500 animate-spin" size={16} />}
                                </div>
                                {fieldErr?.field === "phone" && <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{fieldErr.msg}</p>}
                                {clientSuggestions.length > 0 && (
                                    <div className="absolute z-50 w-full mt-1 bg-popover border border-border rounded-xl shadow-2xl overflow-hidden max-h-48 overflow-y-auto">
                                        {clientSuggestions.map(c => (
                                            <div key={c.id} onClick={() => selectSuggestion(c)} className="p-3 hover:bg-muted cursor-pointer border-b border-border last:border-0">
                                                <div className="flex justify-between text-sm">
                                                    <span className="font-bold text-foreground">{c.name}</span>
                                                    <span className="text-muted-foreground font-mono">{c.phone}</span>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">اسم العميل <span className="text-rose-500">*</span></label>
                                <input data-field="name" type="text" placeholder="مثال: أحمد محمد" className="input-field" value={name} onChange={e => setName(e.target.value)} />
                                {fieldErr?.field === "name" && <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{fieldErr.msg}</p>}
                            </div>
                            <ContractBanner contracts={contracts} contractId={contractId} />
                            {isGarageBranch && (
                                <div className="space-y-2">
                                    <label className="text-sm font-medium text-muted-foreground">خط السائق</label>
                                    {/* Cities from a fixed list, so one line is always written the same way. */}
                                    <div className="flex flex-wrap items-center gap-2">
                                        {routeCities(driverRoute).map((city, i, all) => (
                                            <span key={`${city}-${i}`} className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-300 text-sm font-bold px-3 py-1">
                                                {city}
                                                <button type="button" aria-label={`حذف ${city}`} onClick={() => setDriverRoute(all.filter((_, j) => j !== i).join(ROUTE_SEP))} className="text-rose-300/70 hover:text-rose-200">×</button>
                                            </span>
                                        ))}
                                        <select className="input-field w-auto" value="" onChange={e => { const c = e.target.value; if (c) setDriverRoute([...routeCities(driverRoute), c].join(ROUTE_SEP)); }}>
                                            <option value="">{driverRoute.trim() ? "+ مدينة بعدها" : "اختر مدن الخط بالترتيب"}</option>
                                            {ROUTE_CITIES.map(c => <option key={c} value={c}>{c}</option>)}
                                        </select>
                                        <input type="text" className="input-field w-40" placeholder="مدينة غير موجودة؟ اكتبها"
                                            onKeyDown={e => { if (e.key !== "Enter") return; e.preventDefault(); const c = e.currentTarget.value.trim(); if (c) { setDriverRoute([...routeCities(driverRoute), c].join(ROUTE_SEP)); e.currentTarget.value = ""; } }}
                                            onBlur={e => { const c = e.currentTarget.value.trim(); if (c) { setDriverRoute([...routeCities(driverRoute), c].join(ROUTE_SEP)); e.currentTarget.value = ""; } }} />
                                    </div>
                                </div>
                            )}
                            {/* Moving the order being edited (owner/admin): only to a branch with the same form, and not while
                                it holds the old branch's stock materials. Saved with the edit; the database checks it again. */}
                            {editReportId && !isSale && mayMove && moveBranches.length > 1 && (() => {
                                const nameOf = (id: string | null) => moveBranches.find(b => b.id === id)?.name || "";
                                const kind = branchFormKind(nameOf(originalBranchId || selectedBranchId));
                                const moved = !!originalBranchId && !!selectedBranchId && selectedBranchId !== originalBranchId;
                                return (
                                    <div className="space-y-2">
                                        <label className="text-sm font-medium text-muted-foreground">الفرع</label>
                                        <select
                                            aria-label="فرع الأمر"
                                            value={selectedBranchId}
                                            onChange={(e) => {
                                                const to = e.target.value;
                                                if (!to || to === selectedBranchId) return;
                                                const holdsStock = Object.values(services).some(s => s.stock && Object.keys(s.stock).some(f => String(s.details?.[f] ?? "").trim() !== ""))
                                                    || customServices.some(isStockLine);
                                                if (holdsStock) {
                                                    showError("احذف مواد المخزن أولاً", `الأمر فيه مواد من مخزن «${nameOf(selectedBranchId)}». احذفها، ثم انقل الأمر واخترها من مخزن الفرع الجديد.`);
                                                    return;
                                                }
                                                setSelectedBranchId(to);
                                            }}
                                            className="input-field"
                                        >
                                            {moveBranches.filter(b => b.id === selectedBranchId || branchFormKind(b.name) === kind).map(b => (
                                                <option key={b.id} value={b.id}>{b.name}</option>
                                            ))}
                                        </select>
                                        {moved && <p className="text-xs font-bold text-amber-400">سيُنقل الأمر من «{nameOf(originalBranchId)}» إلى «{nameOf(selectedBranchId)}» عند الحفظ. الفنيون ومواد المخزن تُختار من الفرع الجديد.</p>}
                                    </div>
                                );
                            })()}
                            {/* A new order: changing the branch starts over (asks first when something was typed). */}
                            {!editReportId && branches.length > 0 && (employeeRole === 'Owner' || employeeRole === 'Admin' || !employeeBranchId) && (
                                <div className="space-y-2">
                                    <label className="text-sm font-medium text-muted-foreground">الفرع <span className="text-rose-500">*</span></label>
                                    <select
                                        value={selectedBranchId}
                                        onChange={(e) => {
                                            const newBranchId = e.target.value;
                                            const hasData = name.trim() !== "" || phone.trim() !== "" || make.trim() !== "" || model.trim() !== "" || odometer.trim() !== "" || plateNumber.trim() !== "" || driverRoute.trim() !== "" ||
                                                Object.values(freeServices).some(v => v) ||
                                                Object.values(services).some(s => s.status !== "") ||
                                                customServices.length > 0;
                                            
                                            if (hasData) {
                                                setBranchChangePending(newBranchId);
                                            } else {
                                                setSelectedBranchId(newBranchId);
                                            }
                                        }}
                                        className="input-field"
                                    >
                                        <option value="">-- اختر الفرع --</option>
                                        {branches.map(b => (
                                            <option key={b.id} value={b.id}>{b.name}</option>
                                        ))}
                                    </select>
                                </div>
                            )}
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">موظف الاستقبال</label>
                                {/* Free text backed by the "أسماء موظفي الاستقبال" suggestion list, the
                                    same way the technician and supervisor fields work. It used to be a
                                    dropdown of `employees`, which meant a receptionist had to be given a
                                    login account just to be named on a work order. Staff who DO have an
                                    account still resolve to their employee row (so receptionist_id keeps
                                    working); anyone else is simply recorded by name. */}
                                <input
                                    type="text"
                                    list="receptionist-names-list"
                                    className="input-field"
                                    placeholder="اسم موظف الاستقبال..."
                                    value={receptionistName}
                                    onChange={e => setReceptionistName(e.target.value)}
                                />
                                <datalist id="receptionist-names-list">
                                    {(suggestionLists.receptionistNames || []).map((s: any, i: number) => (
                                        <option key={`s${i}`} value={typeof s === 'object' && s !== null ? s.name : s} />
                                    ))}
                                    {employees
                                        .filter(e => e.role === 'Receptionist' || e.role === 'Admin' || e.role === 'Owner')
                                        .map(e => <option key={e.id} value={e.name} />)}
                                </datalist>
                            </div>
                        </div>
                    </div>

                    {/* Vehicle */}
                    <div className="glass-card p-6 rounded-2xl border border-rose-900/20">
                        <h2 className="text-xl font-bold text-foreground mb-6 flex items-center gap-2 border-b border-rose-500/20 pb-4">
                            <Car className="text-rose-400" size={24} /> بيانات السيارة
                        </h2>
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">نوع السيارة <span className="text-rose-500">*</span></label>
                                <input data-field="make" type="text" placeholder="تويوتا" className="input-field" value={make} onChange={e => setMake(e.target.value)} />
                                {fieldErr?.field === "make" && <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{fieldErr.msg}</p>}
                            </div>
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">الموديل</label>
                                <input data-field="model" type="text" placeholder="كامري 2022" className="input-field" value={model} onChange={e => setModel(e.target.value)} />
                                {fieldErr?.field === "model" && <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{fieldErr.msg}</p>}
                            </div>
                            <div className="space-y-2 col-span-2">
                                <label className="text-sm font-medium text-muted-foreground">رقم اللوحة</label>
                                <div className="relative">
                                    <Hash className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" size={18} />
                                    <input type="text" placeholder="بغداد ١٢٣٤" className="input-field" style={{ paddingRight: '2.5rem' }} value={plateNumber} onChange={e => setPlateNumber(e.target.value)} />
                                </div>
                            </div>
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">حجم المحرك <span className="text-rose-500">*</span></label>
                                <div className="flex gap-2">
                                    <input data-field="engineSize" type="text" placeholder="2.5L" className="input-field flex-1 min-w-0" value={engineSize} onChange={e => setEngineSize(e.target.value)} />
                                </div>
                                {fieldErr?.field === "engineSize" && <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{fieldErr.msg}</p>}
                            </div>
                            <div className="space-y-2">
                                <label className="text-sm font-medium text-muted-foreground">عداد السيارة</label>
                                <div className="flex gap-2">
                                    <input data-field="odometer" type="text" inputMode="numeric" dir="ltr" placeholder="0" className="input-field text-right flex-1" value={withCommas(odometer)} onChange={e => setOdometer(digitsOnly(e.target.value))} />
                                    <div className="flex rounded-xl border border-border overflow-hidden shrink-0">
                                        <button type="button" onClick={() => setOdometerUnit('km')} className={`px-3 text-sm font-bold transition-colors ${odometerUnit === 'km' ? 'bg-rose-600 text-white' : 'bg-card text-muted-foreground hover:bg-muted'}`}>كم</button>
                                        <button type="button" onClick={() => setOdometerUnit('mi')} className={`px-3 text-sm font-bold transition-colors ${odometerUnit === 'mi' ? 'bg-rose-600 text-white' : 'bg-card text-muted-foreground hover:bg-muted'}`}>ميل</button>
                                    </div>
                                </div>
                                {fieldErr?.field === "odometer" && <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{fieldErr.msg}</p>}
                                {/* Future odometer: current reading + a service interval (km auto-converted to miles). */}
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                    {FUTURE_INTERVALS.map(km => (
                                        <button type="button" key={km} onClick={() => addFutureKm(km)}
                                            className="px-3 py-1.5 rounded-lg text-xs font-bold border border-border bg-card text-muted-foreground hover:border-rose-500/60 hover:text-rose-400 transition-colors">
                                            +{km.toLocaleString('en-US')}
                                        </button>
                                    ))}
                                </div>
                                <div className="flex gap-2 items-center">
                                    <label className="text-sm font-medium text-muted-foreground whitespace-nowrap">العداد المستقبلي</label>
                                    <input type="text" inputMode="numeric" dir="ltr" placeholder="0" className="input-field text-right flex-1" value={withCommas(futureOdometer)} onChange={e => setFutureOdometer(digitsOnly(e.target.value))} />
                                    <span className="text-xs text-muted-foreground shrink-0 w-8 text-center">{odometerUnit === 'mi' ? 'ميل' : 'كم'}</span>
                                </div>
                                {/* Tire size (all branches) — one auto-slashing box like the date: 205 / 55 / 16. */}
                                <div className="pt-1">
                                    <label className="text-sm font-medium text-muted-foreground">حجم الإطار</label>
                                    <div className="mt-1" dir="ltr">
                                        <input data-field="tireSize" type="text" inputMode="numeric" placeholder="205 / 55 / 16" title="العرض / الارتفاع / قطر الجنط" className="input-field text-center w-full" value={tireSize} onChange={e => setTireSize(formatTireSize(e.target.value))} />
                                    </div>
                                    {fieldErr?.field === "tireSize" && <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{fieldErr.msg}</p>}
                                    <span className="text-xs text-muted-foreground mt-1 block">العرض / الارتفاع / قطر الجنط (اختياري).</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* دفتر الخدمة — full width row */}
                    <div className="lg:col-span-2 glass-card p-6 rounded-2xl border border-rose-900/20">
                        <h2 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2 border-b border-rose-500/20 pb-3">
                            <FileText className="text-rose-400" size={20} /> دفتر الخدمة
                        </h2>
                        <div className="flex flex-wrap items-center gap-4">
                            {(['جديد', 'قديم', 'لا يوجد'] as const).map(opt => (
                                <label key={opt} className={`flex items-center gap-3 px-5 py-3 rounded-xl border-2 cursor-pointer transition-all select-none ${
                                    bookletType === opt
                                        ? opt === 'لا يوجد' ? 'border-rose-500 bg-rose-500/10 text-rose-300'
                                        : opt === 'جديد'   ? 'border-emerald-500 bg-emerald-500/10 text-emerald-300'
                                        : 'border-amber-500 bg-amber-500/10 text-amber-300'
                                        : 'border-border hover:border-rose-500/40 text-muted-foreground'
                                }`}>
                                    <input
                                        type="radio"
                                        name="bookletType"
                                        value={opt}
                                        checked={bookletType === opt}
                                        onChange={() => {
                                            setBookletType(opt);
                                            if (opt === 'جديد') setBookletChanges("1");
                                            else if (opt === 'لا يوجد') setBookletChanges("");
                                        }}
                                        className="w-4 h-4 accent-rose-600"
                                    />
                                    <span className="font-bold text-sm">دفتر {opt}</span>
                                </label>
                            ))}
                            {bookletType !== 'لا يوجد' && bookletType !== '' && (
                                <>
                                    <div className="flex items-center gap-3 flex-1 min-w-[220px]">
                                        <label className="text-sm font-medium text-muted-foreground whitespace-nowrap">عدد التبديلات داخل الدفتر:</label>
                                        <input
                                            type="text" inputMode="numeric"
                                            min="0"
                                            placeholder="0"
                                            value={withCommas(bookletChanges)}
                                            onChange={e => setBookletChanges(digitsOnly(e.target.value))}
                                            className="input-field w-24 text-center"
                                            dir="ltr"
                                        />
                                    </div>
                                    {false && (
                                        <div className="flex items-center gap-3 flex-1 min-w-[220px]">
                                            <label className="text-sm font-medium text-muted-foreground whitespace-nowrap">رقم الدفتر التسلسلي:</label>
                                            <input
                                                type="text"
                                                placeholder={bookletType === 'جديد' ? "توليد تلقائي..." : "مثال: BK-10001"}
                                                value={bookletSerial}
                                                onChange={e => setBookletSerial(e.target.value)}
                                                className="input-field w-40 text-center font-bold text-amber-400 font-mono"
                                                dir="ltr"
                                            />
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                    <div className="lg:col-span-2 flex justify-end">
                        <button onClick={handleNextStep1} className="px-8 py-3 rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-500 transition-colors flex items-center gap-2">
                            التالي: الفحص والخدمات <ArrowLeft size={20} />
                        </button>
                    </div>
                </div>
            )}

            {/* ===== STEP 2: Services Form ===== */}
            {step === 2 && !createdWorkOrderId && (
                <div className="space-y-6 animate-fade-in-up">
                    <div className="glass-card p-6 rounded-2xl border border-rose-500/20 max-w-5xl mx-auto space-y-8">

                        {/* Free Services */}
                        <div>
                            <h3 className="text-lg font-bold mb-4 pb-2 border-b border-border text-foreground">خدمات الفحص المجاني</h3>
                            <div className="flex flex-wrap gap-4">
                                {FREE_SERVICES.map(fs => (
                                    <label key={fs.key} className="flex items-center gap-3 p-3 bg-background border border-border rounded-xl cursor-pointer hover:border-emerald-500/50 transition-colors">
                                        <input
                                            type="checkbox"
                                            checked={freeServices[fs.key]}
                                            onChange={e => setFreeServices(prev => ({ ...prev, [fs.key]: e.target.checked }))}
                                            className="w-5 h-5 accent-emerald-600 rounded"
                                        />
                                        <span className="font-bold text-sm">{fs.label}</span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        {/* Main 14 Services */}
                        <div>
                            <h3 className="text-lg font-bold mb-4 pb-2 border-b border-border text-foreground">
                                {isSectorBranch 
                                    ? "خدمات فرع القطاع — فحص دوري مع كل زيارة"
                                    : `خدمات العميل (1-${activeServicesList.length}) — فحص دوري مع كل زيارة`
                                }
                            </h3>

                            {isSectorBranch ? (
                                <div className="space-y-6">
                                    {SECTOR_BRANCH_SERVICES.map((section) => (
                                        <div key={section.section} className="space-y-3">
                                            <h4 className="text-md font-bold text-rose-500 border-r-4 border-rose-500 pr-2 dark:text-rose-400">
                                                {section.section}
                                            </h4>
                                            <div className="space-y-3">
                                                {section.items.map((svc, idx) => {
                                                    const entry = services[svc.key] || { status: "", details: {}, price: "" };
                                                    return (
                                                        <div key={svc.key} className={`rounded-xl border transition-colors ${entry.status === 'يحتاج تغيير' ? 'border-rose-500/40 bg-rose-950/10' : entry.status === 'جيد' ? 'border-emerald-500/30 bg-emerald-950/10' : 'border-border bg-background/40'}`}>
                                                            <div className="flex flex-wrap items-center gap-3 p-3">
                                                                <span className="text-xs font-mono text-muted-foreground w-5 text-center">{idx + 1}</span>
                                                                <div className="flex flex-col flex-1 min-w-[140px]">
                                                                    <span className="font-bold text-sm">{svc.label}</span>
                                                                    <span className="text-xs text-muted-foreground">{svc.guide}</span>
                                                                </div>

                                                                {/* Status buttons */}
                                                                <div className="flex gap-2">
                                                                    <button onClick={() => setServiceStatus(svc.key, "جيد")}
                                                                        className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${entry.status === "جيد" ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-muted border-border hover:border-emerald-500/50'}`}>
                                                                        جيد ✓
                                                                    </button>
                                                                    <button onClick={() => setServiceStatus(svc.key, "يحتاج تغيير")}
                                                                        className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${entry.status === "يحتاج تغيير" ? 'bg-rose-600 border-rose-500 text-white' : 'bg-muted border-border hover:border-rose-500/50'}`}>
                                                                        يحتاج تغيير
                                                                    </button>
                                                                </div>

                                                                {/* Price field */}
                                                                <div className="flex items-center gap-1">
                                                                    <input
                                                                        type="text" inputMode="numeric"
                                                                        placeholder="السعر"
                                                                        className="input-field text-xs py-1.5 w-24 text-left"
                                                                        dir="ltr"
                                                                        value={withCommas(entry.price)}
                                                                        onChange={e => setServicePrice(svc.key, digitsOnly(e.target.value))}
                                                                    />
                                                                    <span className="text-xs text-muted-foreground">د.ع</span>
                                                                </div>
                                                            </div>

                                                            {/* Expandable detail fields when يحتاج تغيير is selected */}
                                                            {entry.status === "يحتاج تغيير" && svc.detailFields.length > 0 && (
                                                                <div className="flex flex-wrap gap-2 px-4 pb-3 pr-10 border-t border-border/50 pt-3">
                                                                    {withPackField([...svc.detailFields, ...priceFields(svc)], entry).map(df0 => {
                                                                        if ('forField' in df0) {
                                                                            const f = df0.forField, l = entry.stock?.[f], it = l ? branchStock.byId.get(l.inventory_id) : undefined;
                                                                            return <PackSelect key={df0.key} className="flex-1 min-w-[120px]" item={it} value={l?.packageUnit || ""}
                                                                                onChange={u => { if (it) setServices(prev => ({ ...prev, [svc.key]: linkStock(prev[svc.key], f, it, u) })); }} />;
                                                                        }
                                                                        const df = df0;
                                                                        const resolvedListId = !isSectorBranch && df.listId && df.listId !== 'technicianNames' && df.listId !== 'supervisorNames' && df.listId !== 'receptionistNames' && df.listId !== 'bayNumbers' ? "materials" : df.listId;
                                                                        const fieldKey = svc.key + "_" + df.key;
                                                                        const isMat = df.key === "brand" || df.key === "type";
                                                                        // A material is suggested from the branch stock only (no typed-in list).
                                                                        const suggestions = !isMat && (focusedListId === resolvedListId && focusedFieldKey === fieldKey) ? getFilteredSuggestions() : [];
                                                                        const hits = isMat && focusedFieldKey === fieldKey ? stockHits(branchStock.items, entry.details[df.key] || "") : [];
                                                                        return (
                                                                            <div key={df.key} className="relative flex-1 min-w-[120px]">
                                                                                <input
                                                                                    type={df.key === 'unitPrice' || df.key === 'qty' || df.key === 'liters' ? "number" : "text"}
                                                                                    placeholder={df.label}
                                                                                readOnly={df.key === "unitPrice" && hasStockLink(entry)}
                                                                                    className="input-field text-xs py-1.5 w-full"
                                                                                    value={entry.details[df.key] || ""}
                                                                                    onChange={e => {
                                                                                        setServiceDetail(svc.key, df.key, e.target.value);
                                                                                        if (resolvedListId) setFocusedInputValue(e.target.value);
                                                                                    }}
                                                                                    onFocus={() => {
                                                                                        if (resolvedListId) {
                                                                                            setFocusedListId(resolvedListId);
                                                                                            setFocusedFieldKey(fieldKey);
                                                                                            setFocusedInputValue(entry.details[df.key] || "");
                                                                                        }
                                                                                    }}
                                                                                    onBlur={e => {
                                                                                        handleServiceDetailBlur(svc.key, df.key, e.target.value);
                                                                                        setTimeout(() => {
                                                                                            setFocusedListId(null);
                                                                                            setFocusedFieldKey(null);
                                                                                        }, 250);
                                                                                    }}
                                                                                />
                                                                                {isMat && <OutOfStockTag entry={entry} field={df.key} />}
                                                                                {focusedFieldKey === fieldKey && (suggestions.length > 0 || hits.length > 0) && (
                                                                                    <div className="suggestion-dropdown scrollbar-thin">
                                                                                        <StockHitList hits={hits} onPick={it => setServices(prev => ({ ...prev, [svc.key]: linkStock(prev[svc.key], df.key, it) }))} />
                                                                                        {suggestions.map((item, sidx) => (
                                                                                            <button
                                                                                                key={sidx}
                                                                                                type="button"
                                                                                                onMouseDown={() => {
                                                                                                    setServiceDetail(svc.key, df.key, item.name);
                                                                                                }}
                                                                                                className="suggestion-item"
                                                                                            >
                                                                                                <span className="font-bold truncate text-right flex-1">{item.name}</span>
                                                                                                <div className="flex items-center gap-1.5 shrink-0" dir="ltr">
                                                                                                    {item.price && (
                                                                                                        <span className="suggestion-price">{Number(item.price).toLocaleString()} د.ع</span>
                                                                                                    )}
                                                                                                    {item.serial && (
                                                                                                        <span className="suggestion-serial">{item.serial}</span>
                                                                                                    )}
                                                                                                </div>
                                                                                            </button>
                                                                                        ))}
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        );
                                                                    })}
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {activeServicesList.map((svc, idx) => {
                                        const entry = services[svc.key];
                                        return (
                                            <div key={svc.key} className={`rounded-xl border transition-colors ${entry.status === 'يحتاج تغيير' ? 'border-rose-500/40 bg-rose-950/10' : entry.status === 'جيد' ? 'border-emerald-500/30 bg-emerald-950/10' : 'border-border bg-background/40'}`}>
                                                <div className="flex flex-wrap items-center gap-3 p-3">
                                                    {/* Row number + name */}
                                                    <span className="text-xs font-mono text-muted-foreground w-5 text-center">{idx + 1}</span>
                                                    <span className="font-bold text-sm flex-1 min-w-[140px]">{svc.label}</span>

                                                    {/* Status buttons */}
                                                    <div className="flex gap-2">
                                                        <button onClick={() => setServiceStatus(svc.key, "جيد")}
                                                            className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${entry.status === "جيد" ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-muted border-border hover:border-emerald-500/50'}`}>
                                                            جيد ✓
                                                        </button>
                                                        <button onClick={() => setServiceStatus(svc.key, "يحتاج تغيير")}
                                                            className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${entry.status === "يحتاج تغيير" ? 'bg-rose-600 border-rose-500 text-white' : 'bg-muted border-border hover:border-rose-500/50'}`}>
                                                            يحتاج تغيير
                                                        </button>
                                                    </div>

                                                    {/* Price field */}
                                                    <div className="flex items-center gap-1">
                                                        <input
                                                            type="text" inputMode="numeric"
                                                            placeholder="السعر"
                                                            className="input-field text-xs py-1.5 w-24 text-left"
                                                            dir="ltr"
                                                            value={withCommas(entry.price)}
                                                            onChange={e => setServicePrice(svc.key, digitsOnly(e.target.value))}
                                                        />
                                                        <span className="text-xs text-muted-foreground">د.ع</span>
                                                    </div>
                                                </div>

                                                {/* Expandable detail fields when يحتاج تغيير is selected */}
                                                {entry.status === "يحتاج تغيير" && (svc.detailFields.length > 0 || svc.key === 'additives' || svc.key === 'wipers') && (
                                                    <div className="flex flex-wrap gap-2 px-4 pb-3 pr-10 border-t border-border/50 pt-3">
                                                        {(svc.key === 'additives' || svc.key === 'wipers') ? (
                                                            <div className="flex flex-col gap-2 w-full">
                                                                {(Object.keys(entry.details).filter(k => k.startsWith('prod_')).length === 0 ? ['prod_1'] : Object.keys(entry.details).filter(k => k.startsWith('prod_'))).map((k, i) => {
                                                                    const priceKey = k.replace('prod_', 'price_');
                                                                    return (
                                                                        <div key={k} className="flex items-center gap-2">
                                                                            <div className="relative flex-1">
                                                                                <input
                                                                                    type="text"
                                                                                    placeholder={`اسم المنتج ${i + 1}`}
                                                                                    className="input-field text-xs py-1.5 w-full"
                                                                                    value={entry.details[k] || ""}
                                                                                    onChange={e => {
                                                                                        setServiceDetail(svc.key, k, e.target.value);
                                                                                        setFocusedInputValue(e.target.value);
                                                                                    }}
                                                                                    onFocus={() => {
                                                                                        setFocusedListId(null); // products are suggested from the branch stock only
                                                                                        setFocusedFieldKey(svc.key + "_" + k);
                                                                                        setFocusedInputValue(entry.details[k] || "");
                                                                                    }}
                                                                                    onBlur={e => {
                                                                                        handleServiceDetailBlur(svc.key, k, e.target.value);
                                                                                        setTimeout(() => {
                                                                                            setFocusedListId(null);
                                                                                            setFocusedFieldKey(null);
                                                                                        }, 250);
                                                                                    }}
                                                                                />
                                                                                <OutOfStockTag entry={entry} field={k} />
                                                                                {focusedFieldKey === (svc.key + "_" + k) && (getFilteredSuggestions().length > 0 || stockHits(branchStock.items, entry.details[k] || "").length > 0) && (
                                                                                    <div className="suggestion-dropdown scrollbar-thin">
                                                                                        <StockHitList hits={stockHits(branchStock.items, entry.details[k] || "")} onPick={it => setServices(prev => ({ ...prev, [svc.key]: linkStock(prev[svc.key], k, it) }))} />
                                                                                        {getFilteredSuggestions().map((item, sidx) => (
                                                                                            <button
                                                                                                key={sidx}
                                                                                                type="button"
                                                                                                onMouseDown={() => {
                                                                                                    setServiceDetail(svc.key, k, item.name);
                                                                                                    if (item.price) {
                                                                                                        setServiceDetail(svc.key, priceKey, item.price);
                                                                                                        setTimeout(() => {
                                                                                                            setServices(prev => {
                                                                                                                const svcData = prev[svc.key];
                                                                                                                const details = { ...svcData.details, [priceKey]: item.price, [k]: item.name };
                                                                                                                const sum = sumMultiProduct(details);
                                                                                                                return { ...prev, [svc.key]: { ...svcData, details, price: sum > 0 ? String(sum) : "" } };
                                                                                                            });
                                                                                                        }, 50);
                                                                                                    }
                                                                                                }}
                                                                                                className="suggestion-item"
                                                                                            >
                                                                                                <span className="font-bold truncate text-right flex-1">{item.name}</span>
                                                                                                <div className="flex items-center gap-1.5 shrink-0" dir="ltr">
                                                                                                    {item.price && (
                                                                                                        <span className="suggestion-price">{Number(item.price).toLocaleString()} د.ع</span>
                                                                                                    )}
                                                                                                    {item.serial && (
                                                                                                        <span className="suggestion-serial">{item.serial}</span>
                                                                                                    )}
                                                                                                </div>
                                                                                            </button>
                                                                                        ))}
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                            {entry.stock?.[k] && <PackSelect className="w-32" item={branchStock.byId.get(entry.stock[k].inventory_id)} value={entry.stock[k].packageUnit}
                                                                                onChange={u => { const it = branchStock.byId.get(entry.stock?.[k]?.inventory_id || ""); if (it) setServices(prev => ({ ...prev, [svc.key]: linkStock(prev[svc.key], k, it, u) })); }} />}
                                                                            <div className="flex items-center gap-1 w-24">
                                                                                <input
                                                                                    type="text"
                                                                                    placeholder="ملاحظات"
                                                                                    className="input-field text-xs py-1.5 w-full text-right"
                                                                                    value={entry.details[`notes_${k}`] || ""}
                                                                                    onChange={e => setServiceDetail(svc.key, `notes_${k}`, e.target.value)}
                                                                                />
                                                                            </div>
                                                                            <div className="flex items-center gap-1 w-16">
                                                                                <input
                                                                                    type="text" inputMode="numeric"
                                                                                    placeholder="العدد"
                                                                                    className="input-field text-xs py-1.5 w-full text-center"
                                                                                    dir="ltr"
                                                                                    value={entry.details[k.replace('prod_', 'qty_')] || ""}
                                                                                    onChange={e => setServiceDetail(svc.key, k.replace('prod_', 'qty_'), decimalsOnly(e.target.value))}
                                                                                />
                                                                            </div>
                                                                            <div className="flex items-center gap-1 w-24">
                                                                                <input
                                                                                    type="text" inputMode="numeric"
                                                                                    placeholder="سعر الوحدة"
                                                                                readOnly={hasStockLink(entry, k)}
                                                                                    className="input-field text-xs py-1.5 w-full text-left"
                                                                                    dir="ltr"
                                                                                    value={withCommas(entry.details[priceKey] || "")}
                                                                                    onChange={e => {
                                                                                        setServiceDetail(svc.key, priceKey, digitsOnly(e.target.value));
                                                                                        setTimeout(() => {
                                                                                            setServices(prev => {
                                                                                                const svcData = prev[svc.key];
                                                                                                const details = svcData.details;
                                                                                                const sum = sumMultiProduct(details);
                                                                                                return { ...prev, [svc.key]: { ...svcData, price: sum > 0 ? String(sum) : "" } };
                                                                                            });
                                                                                        }, 50);
                                                                                    }}
                                                                                />
                                                                            </div>
                                                                            {i > 0 && (
                                                                                <button type="button" onClick={() => {
                                                                                    const newDetails = {...entry.details};
                                                                                    delete newDetails[k]; delete newDetails[k.replace('prod_', 'pack_')];
                                                                                    delete newDetails[priceKey];
                                                                                    delete newDetails[k.replace('prod_', 'qty_')];
                                                                                    const sum = sumMultiProduct(newDetails);
                                                                                    setServices(prev => ({...prev, [svc.key]: {...prev[svc.key], details: newDetails, price: sum > 0 ? String(sum) : "", stock: Object.fromEntries(Object.entries(prev[svc.key].stock || {}).filter(([f]) => f !== k))}}));
                                                                                }} className="text-rose-500 hover:bg-rose-500/10 p-1.5 rounded-lg">✕</button>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })}
                                                                <button 
                                                                    type="button" 
                                                                    onClick={() => setServiceDetail(svc.key, `prod_${Date.now()}`, '')}
                                                                    className="text-xs text-rose-500 font-bold border border-rose-500/30 rounded-lg py-1.5 hover:bg-rose-500/10 transition-colors w-max px-3"
                                                                >
                                                                    + منتج آخر
                                                                </button>
                                                            </div>
                                                        ) : withPackField([...svc.detailFields, ...priceFields(svc)], entry).map(df0 => {
                                                            if ('forField' in df0) {
                                                                const f = df0.forField, l = entry.stock?.[f], it = l ? branchStock.byId.get(l.inventory_id) : undefined;
                                                                return <PackSelect key={df0.key} className="flex-1 min-w-[120px]" item={it} value={l?.packageUnit || ""}
                                                                    onChange={u => { if (it) setServices(prev => ({ ...prev, [svc.key]: linkStock(prev[svc.key], f, it, u) })); }} />;
                                                            }
                                                            const df = df0;
                                                            if (df.key === 'size') {
                                                                return (
                                                                    <select 
                                                                        key={df.key} 
                                                                        className="input-field text-xs py-1.5 flex-1 min-w-[120px]"
                                                                        value={entry.details[df.key] || ""}
                                                                        onChange={e => setServiceDetail(svc.key, df.key, e.target.value)}
                                                                    >
                                                                        <option value="">اختر الحجم</option>
                                                                        <option value="دبة 1 لتر">دبة 1 لتر</option>
                                                                        <option value="دبة 4 لتر">دبة 4 لتر</option>
                                                                    </select>
                                                                );
                                                            }
                                                            const resolvedListId = !isSectorBranch && df.listId && df.listId !== 'technicianNames' && df.listId !== 'supervisorNames' && df.listId !== 'receptionistNames' && df.listId !== 'bayNumbers' ? "materials" : df.listId;
                                                            const fieldKey = svc.key + "_" + df.key;
                                                            const isMat = df.key === "brand" || df.key === "type";
                                                            // A material is suggested from the branch stock only (no typed-in list).
                                                            const suggestions = !isMat && (focusedListId === resolvedListId && focusedFieldKey === fieldKey) ? getFilteredSuggestions() : [];
                                                            const hits = isMat && focusedFieldKey === fieldKey ? stockHits(branchStock.items, entry.details[df.key] || "") : [];
                                                            return (
                                                                <div key={df.key} className="relative flex-1 min-w-[120px]">
                                                                    <input
                                                                        type={df.key === 'unitPrice' || df.key === 'qty' ? "number" : "text"}
                                                                        placeholder={df.label}
                                                                    readOnly={df.key === "unitPrice" && hasStockLink(entry)}
                                                                        className="input-field text-xs py-1.5 w-full"
                                                                        value={entry.details[df.key] || ""}
                                                                        onChange={e => {
                                                                            setServiceDetail(svc.key, df.key, e.target.value);
                                                                            if (resolvedListId) setFocusedInputValue(e.target.value);
                                                                        }}
                                                                        onFocus={() => {
                                                                            if (resolvedListId) {
                                                                                setFocusedListId(resolvedListId);
                                                                                setFocusedFieldKey(fieldKey);
                                                                                setFocusedInputValue(entry.details[df.key] || "");
                                                                            }
                                                                        }}
                                                                        onBlur={e => {
                                                                            handleServiceDetailBlur(svc.key, df.key, e.target.value);
                                                                            setTimeout(() => {
                                                                                setFocusedListId(null);
                                                                                setFocusedFieldKey(null);
                                                                            }, 250);
                                                                        }}
                                                                    />
                                                                    {isMat && <OutOfStockTag entry={entry} field={df.key} />}
                                                                    {focusedFieldKey === fieldKey && (suggestions.length > 0 || hits.length > 0) && (
                                                                        <div className="suggestion-dropdown scrollbar-thin">
                                                                            <StockHitList hits={hits} onPick={it => setServices(prev => ({ ...prev, [svc.key]: linkStock(prev[svc.key], df.key, it) }))} />
                                                                            {suggestions.map((item, sidx) => (
                                                                                <button
                                                                                    key={sidx}
                                                                                    type="button"
                                                                                    onMouseDown={() => {
                                                                                        setServiceDetail(svc.key, df.key, item.name);
                                                                                    }}
                                                                                    className="suggestion-item"
                                                                                >
                                                                                    <span className="font-bold truncate text-right flex-1">{item.name}</span>
                                                                                    <div className="flex items-center gap-1.5 shrink-0" dir="ltr">
                                                                                        {item.price && (
                                                                                            <span className="suggestion-price">{Number(item.price).toLocaleString()} د.ع</span>
                                                                                        )}
                                                                                        {item.serial && (
                                                                                            <span className="suggestion-serial">{item.serial}</span>
                                                                                        )}
                                                                                    </div>
                                                                                </button>
                                                                            ))}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Car wash (المجر and الكراج): type, notes and price */}
                        {hasCarWash && (
                            <div className={`rounded-xl border transition-colors ${carWash ? 'border-rose-500/40 bg-rose-950/10' : 'border-border bg-background/40'}`}>
                                <div className="flex flex-wrap items-center gap-3 p-3">
                                    <span className="text-xs font-mono text-muted-foreground w-5 text-center">{activeServicesList.length + 1}</span>
                                    <span className="font-bold text-sm min-w-[140px]">غسل السيارة</span>
                                    <input
                                        type="text"
                                        placeholder="نوع الغسل..."
                                        list="carWashTypes"
                                        value={carWash?.washType || ""}
                                        onChange={e => setCarWashField("washType", e.target.value)}
                                        className="input-field text-xs py-1.5 flex-1 min-w-[120px]"
                                    />
                                    <input
                                        type="text"
                                        placeholder="ملاحظات..."
                                        value={carWash?.notes || ""}
                                        onChange={e => setCarWashField("notes", e.target.value)}
                                        className="input-field text-xs py-1.5 flex-1 min-w-[120px]"
                                    />
                                    <div className="flex items-center gap-1">
                                        <input
                                            type="text" inputMode="numeric"
                                            placeholder="السعر"
                                            value={withCommas(carWash?.price || "")}
                                            onChange={e => setCarWashField("price", digitsOnly(e.target.value))}
                                            className="input-field text-xs py-1.5 w-24 text-left"
                                            dir="ltr"
                                        />
                                        <span className="text-xs text-muted-foreground">د.ع</span>
                                    </div>
                                </div>
                                <p className="px-3 pb-2 pr-[3.25rem] text-xs text-muted-foreground">اكتب السعر 0 إذا كان الغسل هدية، فيُطبع «هدية» في الفاتورة بدل السعر.</p>
                            </div>
                        )}

                        {/* Materials from the branch stock, by packaging (deducted when the order is finished). */}
                        {/* Materials are picked from the stock inside the service rows. This section stays only for an older
                            order that already holds materials from it, to see or remove them; nothing new is added here. */}
                        {!isSale && customServices.some(isStockLine) && <StockMaterials
                            canAdd={false}
                            reportId={editReportId}
                            branchId={selectedBranchId || ""}
                            lines={customServices.filter(isStockLine)}
                            onChange={lines => setCustomServices(prev => [...prev.filter(s => !isStockLine(s)), ...lines])}
                            request={{ customer_name: name.trim(), customer_phone: normalizePhone(phone) || phone.trim(), car: [make, model].map(x => x.trim()).filter(Boolean).join(" "), source_report_id: editReportId || null }}
                        />}

                        {/* Maintenance Events (أحداث الصيانة - previously Custom Services) */}
                        <div className="rounded-xl border border-border bg-background/40">
                            <div className="flex flex-wrap items-center justify-between gap-3 p-3">
                                <div className="flex items-center gap-3">
                                    <span className="text-xs font-mono text-muted-foreground w-5 text-center">
                                        {isSectorBranch
                                            ? SECTOR_BRANCH_SERVICES.reduce((acc, s) => acc + s.items.length, 0) + 1
                                            : activeServicesList.length + (hasCarWash ? 2 : 1)
                                        }
                                    </span>
                                    <span className="font-bold text-sm min-w-[140px]">أحداث الصيانة (خدمات إضافية)</span>
                                </div>
                                {otherCustoms.length === 0 && (
                                    <button
                                        type="button"
                                        onClick={addCustomService}
                                        className="flex items-center gap-1.5 px-3 py-1.5 border border-rose-500/30 text-rose-500 hover:bg-rose-600 hover:text-white hover:border-rose-600 text-xs font-bold rounded-lg transition-all"
                                    >
                                        <span className="text-base leading-none">+</span> إضافة حدث صيانة
                                    </button>
                                )}
                            </div>

                            {otherCustoms.length > 0 && (
                                <div className="px-4 pb-3 pr-[3.25rem] border-t border-border/50 pt-3 space-y-3">
                                    {otherCustoms.map((cs, idx) => (
                                        <div key={cs.id} className="flex flex-wrap items-center gap-3">
                                            <input
                                                type="text"
                                                placeholder="النوع / الصنف..."
                                                list="customServicesList"
                                                value={cs.label}
                                                onChange={e => setCustomSvcField(cs.id, 'label', e.target.value)}
                                                className="input-field text-xs py-1.5 flex-1 min-w-[120px]"
                                            />

                                            <input
                                                type="text" inputMode="numeric"
                                                placeholder="الكمية"
                                                value={withCommasDecimal((cs as any).qty || "")}
                                                onChange={e => setCustomSvcField(cs.id, 'qty', decimalsOnly(e.target.value))}
                                                className="input-field text-xs py-1.5 w-24 text-center"
                                                min="1"
                                            />

                                            <input
                                                type="text"
                                                placeholder="ملاحظات..."
                                                value={(cs as any).notes || ""}
                                                onChange={e => setCustomSvcField(cs.id, 'notes', e.target.value)}
                                                className="input-field text-xs py-1.5 flex-1 min-w-[120px]"
                                            />

                                            <div className="flex items-center gap-1">
                                                <input
                                                    type="text" inputMode="numeric"
                                                    placeholder="السعر"
                                                    value={withCommas(cs.price)}
                                                    onChange={e => setCustomSvcField(cs.id, 'price', digitsOnly(e.target.value))}
                                                    className="input-field text-xs py-1.5 w-24 text-left"
                                                    dir="ltr"
                                                />
                                                <span className="text-xs text-muted-foreground">د.ع</span>
                                            </div>
                                            <button type="button" onClick={() => removeCustomService(cs.id)}
                                                className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors">
                                                ✕
                                            </button>
                                        </div>
                                    ))}
                                    
                                    <div className="pt-2">
                                        <button
                                            type="button"
                                            onClick={addCustomService}
                                            className="flex items-center gap-1.5 px-3 py-1.5 border border-rose-500/30 text-rose-500 hover:bg-rose-600 hover:text-white hover:border-rose-600 text-xs font-bold rounded-lg transition-all"
                                        >
                                            <span className="text-base leading-none">+</span> إضافة حدث صيانة آخر
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {isIndustrialBranch && (
                            <div className="rounded-xl border border-border bg-background/40 p-4 mt-4">
                                <label className="text-sm font-bold text-rose-400 mb-2 block">ملاحظات الصيانة:</label>
                                <textarea
                                    className="input-field h-20 py-3 bg-background w-full text-xs"
                                    placeholder="اكتب ملاحظات الصيانة هنا..."
                                    value={notes}
                                    onChange={e => setNotes(e.target.value)}
                                />
                            </div>
                        )}
                    </div>

                    <div className="flex justify-between items-center max-w-5xl mx-auto">
                        <button onClick={() => setStep(1)} className="px-6 py-3 rounded-xl bg-muted text-foreground font-bold hover:bg-muted transition-colors flex items-center gap-2">
                            <ArrowRight size={20} /> رجوع
                        </button>
                        <button onClick={handleNextStep2} className="px-8 py-3 rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-500 transition-colors flex items-center gap-2 shadow-lg shadow-rose-500/20">
                            مراجعة وحفظ <ArrowLeft size={20} />
                        </button>
                    </div>
                </div>
            )}

            {/* ===== STEP 3: Review & Pricing ===== */}
            {step === 3 && !createdWorkOrderId && (
                <div className="space-y-6 animate-fade-in-up">
                    <div className="glass-card p-4 sm:p-8 rounded-3xl border border-rose-500/30 max-w-2xl mx-auto space-y-6">
                        <h2 className="text-2xl font-display font-bold text-foreground text-center border-b border-border pb-4">مراجعة والتسعير</h2>

                        {/* Summary */}
                        <div className="bg-background/40 rounded-2xl p-5 border border-border space-y-3">
                            <h3 className="text-muted-foreground text-sm font-bold">ملخص</h3>
                            <div className="flex justify-between text-sm"><span className="text-muted-foreground">العميل</span><span className="font-bold">{name}</span></div>
                            <div className="flex justify-between text-sm"><span className="text-muted-foreground">السيارة</span><span className="font-bold">{make} {model} ({plateNumber})</span></div>
                            {contractId && (
                                <div className="flex justify-between text-sm"><span className="text-muted-foreground">جهة التعاقد</span><span className="font-bold text-amber-400">عقد {contracts.find(c => c.id === contractId)?.name || ""} (آجل)</span></div>
                            )}
                            {driverRoute.trim() !== "" && (
                                <div className="flex justify-between text-sm"><span className="text-muted-foreground">خط السائق</span><span className="font-bold">{driverRoute}</span></div>
                            )}
                            <div className="flex justify-between text-sm">
                                <span className="text-muted-foreground">الخدمات المحتاجة للتغيير</span>
                                <span className="font-bold text-rose-400">
                                    {Object.values(services).filter(s => s.status === "يحتاج تغيير").length} خدمة
                                </span>
                            </div>
                        </div>

                        {/* Notes, Bay, and Shift */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label className="text-sm font-bold text-rose-400 mb-2 block">رقم الخانة (الموقف):</label>
                                <input
                                    type="text"
                                    list="bay-number-list"
                                    className="input-field bg-background text-lg font-bold"
                                    placeholder="مثال: الخانة 1..."
                                    value={bayNumber}
                                    onChange={e => setBayNumber(e.target.value)}
                                />
                                <datalist id="bay-number-list">
                                    {(suggestionLists.bayNumbers || []).map((b, i) => (
                                        <option key={i} value={typeof b === 'object' && b !== null ? b.name : b} />
                                    ))}
                                </datalist>
                            </div>
                            <div>
                                <label className="text-sm font-bold text-rose-400 mb-2 block">ملاحظات إضافية:</label>
                                <textarea className="input-field h-12 py-3 bg-background" placeholder="ملاحظات للفاتورة..." value={notes} onChange={e => setNotes(e.target.value)} />
                            </div>
                            <div>
                                <label className="text-sm font-bold text-rose-400 mb-2 block">الشفت (الوردية):</label>
                                <select className="input-field bg-background text-lg font-bold" value={shiftName} onChange={e => setShiftName(e.target.value)}>
                                    <option value="">اختيار الشفت...</option>
                                    <option value="صباحي">صباحي</option>
                                    <option value="مسائي">مسائي</option>
                                    <option value="ليلي">ليلي</option>
                                </select>
                            </div>
                            <div>
                                <label className="text-sm font-bold text-rose-400 mb-2 block">مشرف الشفت:</label>
                                <input
                                    type="text"
                                    list="supervisor-names-list"
                                    className="input-field bg-background text-lg font-bold"
                                    placeholder="اسم المشرف..."
                                    value={shiftSupervisor}
                                    onChange={e => setShiftSupervisor(e.target.value)}
                                />
                                <datalist id="supervisor-names-list">
                                    {(suggestionLists.supervisorNames || []).map((s, i) => (
                                        <option key={i} value={typeof s === 'object' && s !== null ? s.name : s} />
                                    ))}
                                </datalist>
                            </div>
                        </div>

                        {/* Pricing */}
                        <div className="bg-rose-950/20 border border-rose-900/30 p-5 rounded-xl space-y-3">
                            <h3 className="text-sm font-bold text-rose-300 mb-3">الأسعار</h3>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                    <label className="text-xs text-muted-foreground block mb-1">المجموع الكلي (د.ع)</label>
                                    <input type="text" inputMode="numeric" className="input-field bg-background text-lg font-bold" placeholder="0" value={withCommas(totalPrice)} onChange={e => setTotalPrice(digitsOnly(e.target.value))} disabled />
                                </div>
                                <div>
                                    <label className="text-xs text-rose-400 font-bold block mb-1">الخصم (د.ع)</label>
                                    <input type="text" inputMode="numeric" className="input-field bg-rose-950/30 text-rose-300 font-bold border-rose-500/30 disabled:opacity-60" placeholder="0" value={withCommas(discount)} onChange={e => setDiscount(digitsOnly(e.target.value))} disabled={closedInvoice} />
                                    {closedInvoice && <p className="text-xs font-bold text-amber-400 mt-1">الفاتورة مغلقة: الخصم لا يتغيّر إلا بعد «إرجاع للعمل».</p>}
                                    {(() => { const dp = discountProblem(parseFloat(discount) || 0, grossOfLines(services, customServices), discountCap); return dp ? <p role="alert" className="text-xs font-bold text-rose-400 mt-1">{dp}</p> : null; })()}
                                </div>
                                <div>
                                    <label className="text-xs text-muted-foreground block mb-1">الواصل (د.ع)</label>
                                    {contractId ? (
                                        <div className="input-field bg-background text-sm font-bold text-amber-400 flex items-center">آجل على العقد</div>
                                    ) : (
                                        <input type="text" inputMode="numeric" className="input-field bg-background text-lg" placeholder="0" value={withCommas(amountReceived)} onChange={e => setAmountReceived(digitsOnly(e.target.value))} />
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-col md:flex-row gap-3 justify-center pt-2">
                            <button onClick={() => setStep(2)} className="px-6 py-3 rounded-xl bg-muted text-foreground font-bold hover:bg-muted/80 transition-colors font-ibm">
                                رجوع للتعديل
                            </button>
                            <button onClick={handleSaveOnly} disabled={loading} className="px-6 py-3 rounded-xl bg-muted border border-border text-muted-foreground font-bold hover:bg-muted/80 flex items-center justify-center gap-2 font-ibm">
                                {loading ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
                                حفظ فقط
                            </button>
                            <button onClick={handleSaveDraft} disabled={loading} className="px-6 py-3 rounded-xl bg-blue-600/20 border border-blue-500/30 text-blue-300 font-bold hover:bg-blue-600/30 flex items-center justify-center gap-2 font-ibm">
                                {loading ? <Loader2 className="animate-spin" size={20} /> : <Printer size={20} />}
                                حفظ وطباعة / مسودة
                            </button>
                            <button onClick={handleStartWorkOrder} disabled={loading} className="px-8 py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-500 text-white font-bold hover:shadow-[0_0_20px_rgba(16,185,129,0.4)] transition-all flex items-center justify-center gap-2 font-ibm">
                                {loading ? <Loader2 className="animate-spin" size={20} /> : <Play size={20} />}
                                تسليم للورشة
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ===== SUCCESS SCREEN ===== */}
            {handoverTarget && (
                <HandoverDialog open reportId={handoverTarget.id} branchId={handoverTarget.branchId}
                    onClose={() => setHandoverTarget(null)} />
            )}
            {step === 3 && createdWorkOrderId && (
                <div className="glass-card p-10 rounded-3xl border border-emerald-500/30 text-center animate-scale-in">
                    <div className="w-24 h-24 bg-emerald-500/10 rounded-full mx-auto flex items-center justify-center mb-6">
                        <CheckCircle2 className="text-emerald-500" size={48} />
                    </div>
                    <h2 className="text-3xl font-display font-bold text-foreground mb-2">تم إنشاء أمر العمل!</h2>
                    <p className="text-muted-foreground mb-8">رقم الطلب: <span className="text-foreground font-mono bg-muted px-3 py-1 rounded-lg">#{reportNumber}</span></p>
                    <div className="flex flex-col sm:flex-row justify-center gap-4">
                        <button onClick={() => { setPreviewReportId(createdWorkOrderId); setPreviewMode('full'); }}
                            className="px-6 py-3 rounded-xl bg-blue-600/20 text-blue-500 font-bold hover:bg-blue-600/30 transition-colors flex items-center justify-center gap-2">
                            <Printer size={20} /> طباعة للعميل (شامل)
                        </button>
                        <button onClick={() => { setPreviewReportId(createdWorkOrderId); setPreviewMode('short'); }}
                            className="px-6 py-3 rounded-xl bg-amber-600/20 text-amber-500 font-bold hover:bg-amber-600/30 transition-colors flex items-center justify-center gap-2">
                            <Printer size={20} /> طباعة للفني (مختصر)
                        </button>
                        <a href={`/work-orders/${createdWorkOrderId}`}
                            className="px-8 py-3 rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-500 transition-all flex items-center justify-center gap-2">
                            متابعة المركبة أونلاين <ArrowLeft size={20} />
                        </a>
                    </div>
                    <div className="mt-8 pt-8 border-t border-border">
                        <button onClick={() => resetWizard()} className="text-muted-foreground hover:text-foreground transition-colors text-sm font-bold">
                            + إنشاء أمر عمل جديد
                        </button>
                    </div>
                </div>
            )}



            <datalist id="carWashTypes">
                {CAR_WASH_TYPES.map(t => <option key={t} value={t} />)}
            </datalist>

            <datalist id="customServicesList">
                {suggestionLists["materials"] && suggestionLists["materials"].length > 0 ? (
                    suggestionLists["materials"].map((item: any, idx: number) => (
                        <option key={idx} value={typeof item === 'object' && item !== null ? item.name : item} />
                    ))
                ) : (
                    <>
                        <option value="فحص شامل (كمبيوتر)" />
                        <option value="تنظيف البخاخات" />
                        <option value="تبديل بواجي (شمعات)" />
                        <option value="ميزانية وتويتر إطارات" />
                        <option value="غسيل راديتر" />
                        <option value="تبديل سفايف (بريكات)" />
                        <option value="شحن غاز تبريد" />
                        <option value="تبديل بطارية" />
                    </>
                )}
            </datalist>

            {branchChangePending && (
                <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-fade-in font-ibm">
                    <div className="bg-card border border-rose-900/30 rounded-3xl p-6 max-w-md w-full shadow-[0_0_50px_rgba(244,63,94,0.15)] animate-scale-in text-center space-y-6" dir="rtl">
                        {/* Glowing Alert Icon */}
                        <div className="w-16 h-16 bg-rose-500/10 border border-rose-500/30 rounded-full flex items-center justify-center mx-auto shadow-[0_0_20px_rgba(244,63,94,0.2)]">
                            <AlertCircle className="text-rose-500 w-8 h-8 animate-pulse" />
                        </div>
                        
                        <div className="space-y-2">
                            <h3 className="text-xl font-bold text-foreground">تغيير الفرع الحالي</h3>
                            <p className="text-sm text-muted-foreground leading-relaxed">
                                سيتم مسح جميع البيانات التي قمت بإدخالها والبدء من جديد عند تبديل الفرع. هل أنت متأكد من الاستمرار؟
                            </p>
                        </div>
                        
                        <div className="flex gap-3 justify-center pt-2">
                            <button
                                onClick={() => {
                                    resetWizard(branchChangePending);
                                    setBranchChangePending(null);
                                }}
                                className="px-5 py-2.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-xl transition-all shadow-lg hover:shadow-rose-600/20 w-1/2"
                            >
                                نعم، تبديل ومسح
                            </button>
                            <button
                                onClick={() => setBranchChangePending(null)}
                                className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 text-foreground border border-slate-700 font-bold rounded-xl transition-all w-1/2"
                            >
                                إلغاء
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {previewReportId && (
                <>
                    {/* Backdrop */}
                    <div
                        className="fixed inset-0 z-[9998] bg-black/80 backdrop-blur-sm"
                        onClick={() => setPreviewReportId(null)}
                    />
                    {/* Outer: grid centering — no transform conflict */}
                    <div
                        className="fixed inset-0 z-[9999] font-ibm"
                        style={{ display: 'grid', alignItems: 'start', justifyItems: 'center', padding: '16px', paddingTop: '24px' }}
                    >
                        {/* Inner card: animate here only, not on the centering wrapper */}
                        <div
                            className="bg-card border border-cyan-900/30 rounded-3xl shadow-[0_0_60px_rgba(6,182,212,0.15)] animate-scale-in flex flex-col overflow-hidden w-full"
                            style={{ maxHeight: '90vh', maxWidth: '900px' }}
                            dir="rtl"
                        >
                            {/* ── Header — wraps on mobile so the close (X) is always reachable ── */}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 px-4 sm:px-6 py-3 flex-shrink-0">
                                <div className="flex items-center gap-2 min-w-0">
                                    <button
                                        onClick={() => setPreviewReportId(null)}
                                        className="p-2 bg-rose-500/10 hover:bg-rose-600 hover:text-white text-rose-400 rounded-xl transition-all border border-rose-500/30 shrink-0"
                                        title="إغلاق"
                                    >
                                        <X size={18} />
                                    </button>
                                    <h3 className="text-base sm:text-xl font-bold text-foreground truncate">🔍 معاينة التقرير</h3>
                                    {previewReport && (
                                        <span className="text-xs bg-cyan-500/10 text-cyan-400 border border-cyan-500/30 rounded-lg px-2 py-1 font-mono shrink-0">
                                            #{previewReport.report_number}
                                        </span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2 flex-wrap justify-end">
                                    <div className="flex bg-muted rounded-xl p-1 border border-border/40">
                                        <button
                                            onClick={() => setPreviewMode('full')}
                                            className={`px-2.5 sm:px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${previewMode === 'full' ? 'bg-cyan-600 text-white shadow-lg shadow-cyan-600/20' : 'text-muted-foreground hover:text-foreground'}`}
                                        >
                                            شامل (للعميل)
                                        </button>
                                        <button
                                            onClick={() => setPreviewMode('short')}
                                            className={`px-2.5 sm:px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${previewMode === 'short' ? 'bg-cyan-600 text-white shadow-lg shadow-cyan-600/20' : 'text-muted-foreground hover:text-foreground'}`}
                                        >
                                            مختصر (للفني)
                                        </button>
                                    </div>
                                    <button
                                        onClick={() => window.open(`/print/${previewReportId}?mode=${previewMode}`, '_blank')}
                                        className="flex items-center gap-1.5 px-3 sm:px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl transition-all shadow-lg hover:shadow-emerald-600/20 text-xs"
                                    >
                                        <Printer size={16} /> <span className="hidden sm:inline">إرسال للطباعة</span> 🖨️
                                    </button>
                                </div>
                            </div>

                            {/* ── Scrollable document preview ── */}
                            <div className="flex-1 overflow-auto bg-neutral-950/60 p-4 flex justify-center items-start min-h-0">
                                {previewLoading ? (
                                    <div className="flex flex-col items-center justify-center gap-3 py-20">
                                        <Loader2 className="animate-spin text-cyan-500 w-10 h-10" />
                                        <p className="text-sm text-muted-foreground">جاري تحميل تفاصيل الفاتورة...</p>
                                    </div>
                                ) : previewReport ? (
                                    <div
                                        className="bg-white rounded-2xl shadow-2xl print-preview-doc"
                                        style={{ zoom: '0.68', minWidth: '800px', transformOrigin: 'top center' }}
                                    >
                                        <PrintableInspectionReport report={previewReport} mode={previewMode} />
                                    </div>
                                ) : (
                                    <div className="text-center text-muted-foreground py-10">حدث خطأ أثناء تحميل التقرير.</div>
                                )}
                            </div>
                        </div>
                    </div>
                </>
            )}

        </div>
    );
}
