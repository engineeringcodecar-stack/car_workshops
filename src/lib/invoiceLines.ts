// The billable lines of an order, read from its selected_services payload — shared by the
// accounting page and the reports page so both list the same thing.
/* eslint-disable @typescript-eslint/no-explicit-any -- the payload is free-form JSON */

// Service key → Arabic label (mirrors the reception/customers service set).
export const SERVICE_LABELS: Record<string, string> = {
    engineOil: 'زيت المحرك', oilFilter: 'فلتر زيت المحرك', airFilter: 'فلتر الهواء',
    acFilter: 'فلتر التبريد', brakeFluid: 'زيت المكابح', coolant: 'ماء الراديتر',
    battery: 'البطارية', engineBelts: 'قايش المحرك',
    brakePads: 'دسكات السيارة', sparkPlugs: 'شمعات الاحتراق',
    gearboxOil: 'زيت كير', gearboxHydraulic: 'هايدروليك الكير', gearboxFilter: 'فلتر الكير',
    wipers: 'مساحات زجاج', windshieldFluid: 'سائل غسيل جام',
    battery2: 'البطارية فحص دوري', batteryFilter: 'فلتر البطارية',
    engineFlash: 'فلاش المحرك', engineCeramic: 'سيراميك محرك',
    linerCleaner: 'منظف بطانة (جكجكة)', oilLeakPreventer: 'مانع تسريب زيت',
    smokePreventer: 'مانع دخان', gearboxFlash: 'فلاش كير',
    gearboxCeramic: 'سيراميك كير', gearboxAntiSlip: 'مانع انزلاق كير',
    acCleaner: 'منظف دورة تبريد', injectorCleaner: 'منظف بخاخات',
    fuelSystemCleaner: 'منظف نظام وقود', octaneBooster: 'محسن أوكتان',
    additives: 'معالجات ومحسنات', cleaners: 'منظفات وأساسيات',
    transOil: 'زيت ناقل الحركة', differentialOil: 'زيت الدبل / البكك',
    maintenanceUnits: 'وحدات الصيانة'
};

const num = (v: unknown) => parseFloat(String(v ?? "").replace(/[^\d.]/g, "")) || 0;

export type InvoiceLine = { label: string; price: number; added: boolean; note?: string; qty?: number; unitPrice?: number };

export function invoiceLines(o: { selected_services?: any }): InvoiceLine[] {
    const payload = Array.isArray(o.selected_services) ? o.selected_services[0] : o.selected_services;
    const lines: InvoiceLine[] = [];
    // Direct sale: its products.
    (Array.isArray(payload?.products) ? payload.products : []).forEach((p: any) => {
        if (!p?.name) return;
        const qty = num(p.qty) || 1, unitPrice = num(p.price);
        lines.push({ label: p.packageUnit ? `${p.name} (${p.packageUnit})` : p.name, price: qty * unitPrice, added: false, qty, unitPrice });
    });
    const services = payload?.services || {};
    Object.entries(services as Record<string, any>).forEach(([k, v]) => {
        if (!v || v.status === 'جيد' || v.status === 'سليم' || num(v.price) === 0) return;
        lines.push({ label: SERVICE_LABELS[k] || k, price: num(v.price), added: v.addedDuringWork === true });
    });
    (payload?.customServices || []).forEach((c: any) => {
        if (!c?.label && !c?.name || num(c.price) === 0) return;
        lines.push({ label: c.label || c.name, price: num(c.price), added: c.addedDuringWork === true });
    });
    // Extra service entries appended to selected_services (custom services added live).
    (Array.isArray(o.selected_services) ? o.selected_services.slice(1) : []).forEach((s: any) => {
        if (s?.is_paper_v2_format) return;
        if (!s?.name || num(s.price) === 0) return;
        lines.push({ label: s.name, price: num(s.price), added: s.addedDuringWork === true, note: s.details });
    });
    return lines;
}
