// One row of the Google Sheets copy of an order (used by /api/sheets-sync on the server).
// The keys are the ones the Apps Script in sheetsAppsScript.ts writes into its columns.
/* eslint-disable @typescript-eslint/no-explicit-any -- the order payload is free-form JSON */

/** Columns that select must return for buildSheetsRow. */
export const SHEETS_REPORT_SELECT = `
    id, report_number, created_at, total_price, status, order_type, selected_services, odometer_reading, branch_id,
    receptionist:employees!receptionist_id(name),
    vehicles(make, model, plate_number, booklet_serial, clients(name, phone)), branches(name)
`;

export function buildSheetsRow(r: any) {
    const vehicle = Array.isArray(r.vehicles) ? r.vehicles[0] : r.vehicles;
    const client  = vehicle ? (Array.isArray(vehicle.clients) ? vehicle.clients[0] : vehicle.clients) : null;
    const payload = Array.isArray(r.selected_services) ? r.selected_services[0] : r.selected_services;

    const services   = payload?.services  || {};
    const bookletObj = payload?.booklet   || {};
    const customLabels: string[] = (Array.isArray(payload?.customServices) ? payload.customServices : [])
        .map((c: any) => String(c?.label || '').trim()).filter(Boolean);

    const isSale = r.order_type === 'sale' || payload?.is_sale === true;
    let saleOilType = "", saleOilVisc = "", saleOilLiters = "", saleExtra = "";
    if (isSale) {
        const oils: { name: string; qty: number; visc: string }[] = [];
        const others: { name: string; qty: number }[] = [];
        (Array.isArray(payload?.products) ? payload.products : []).forEach((p: any) => {
            const name = String(p?.name || '').trim();
            if (!name) return;
            const qty = Number(p?.qty || 0);
            const visc = (name.match(/\d+\s*w\s*[-_ ]?\s*\d+/i) || [''])[0].replace(/\s+/g, '');
            const isOil = !visc || /زيت|oil/i.test(name);
            if (isOil) oils.push({ name, qty, visc });
            else others.push({ name, qty });
        });
        saleOilType = oils.map(o => o.name).join('، ');
        saleOilVisc = oils.map(o => o.visc).filter(Boolean).join('، ');
        saleOilLiters = oils.map(o => o.qty).filter(Boolean).join('، ');
        saleExtra = others.map(o => (o.qty > 1 ? `${o.name} ×${o.qty}` : o.name)).join('، ');
    }

    const oilSvc  = services.engineOil || {};
    const oilType = oilSvc.details?.type || oilSvc.details?.brand || "";
    const oilVisc = oilSvc.details?.viscosity || "";
    const oilLiters = oilSvc.details?.liters || oilSvc.details?.qty || "";

    const SERVICE_LABELS: Record<string, string> = {
        engineOil: 'زيت المحرك', oilFilter: 'فلتر زيت المحرك',
        airFilter: 'فلتر الهواء', acFilter: 'فلتر التبريد',
        brakeFluid: 'زيت المكابح', coolant: 'ماء الراديتر',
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

    const needChange = Object.entries(services as Record<string, any>)
        .filter(([, v]) => v?.status === "يحتاج تغيير")
        .map(([k, v]) => {
            const label = SERVICE_LABELS[k] || k;
            const det = v?.details || {};
            const parts = [];
            if (k === 'additives' || k === 'cleaners' || k === 'wipers') {
                // Match the reception multi-product format: prod_<key> + qty_<key> + notes_<key>.
                Object.keys(det).forEach(dk => {
                    if (dk.startsWith('prod_') && det[dk]) {
                        let s = String(det[dk]);
                        const q = det[dk.replace('prod_', 'qty_')] || "1";
                        s += ` ×${q}`;
                        if (det['notes_' + dk]) s += ` (${det['notes_' + dk]})`;
                        parts.push(s);
                    }
                });
            } else if (k !== 'engineOil') {
                for (const [dk, dval] of Object.entries(det)) {
                    if (dk === 'unitPrice' || !dval) continue;
                    if (dk === 'notes') parts.push(`ملاحظات: ${dval}`);
                    else if (dk === 'qty' || dk === 'liters') parts.push(`العدد/اللترات: ${dval}`);
                    else parts.push(String(dval));
                }
            }
            return parts.length ? `${label}: ${parts.join(' - ')}` : label;
        });

    const serviceType = isSale 
        ? ("بيع منتج: " + (saleExtra || saleOilType || 'منتجات متنوعة'))
        : (needChange.join("، ") || "فحص دوري");

    const createdYmd = (() => { 
        const d = new Date(r.created_at); 
        return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; 
    })();

    // A parts-branch sale carries the customer's car in its payload.
    const dbCar = isSale ? `${payload?.carMake || ""} ${payload?.carModel || ""}`.trim() : `${vehicle?.make || ""} ${vehicle?.model || ""}`.trim();
    // Join type + viscosity, but skip the viscosity when the type string already contains it
    // (e.g. "شل 5W30 HX8" + "5W30" would duplicate the viscosity in the sheet).
    const dbOilTypeVisc = (() => {
        const t = (isSale ? saleOilType : oilType) || "";
        const vsc = (isSale ? saleOilVisc : oilVisc) || "";
        const norm = (s: string) => s.toLowerCase().replace(/[\s\-_]/g, "");
        return (vsc && !norm(t).includes(norm(vsc))) ? `${t} ${vsc}`.trim() : t.trim();
    })();
    const dbLiters = isSale ? saleOilLiters : (oilLiters || "");

    const technicianName = payload?.technicianName || "";
    const shiftName = payload?.shiftName || "";
    const receptionistName = r.receptionist?.name || payload?.receptionistName || "";
    const supervisorName = payload?.shiftSupervisor || "";

    // 3. Post to Google Web App Webhook URL
    return {
        report_id: r.id,
        seq: r.report_number,
        client_name: isSale ? (payload?.customerName || "عميل نقدي") : (client?.name  || "—"),
        client_phone: isSale ? (payload?.customerPhone || "—") : (client?.phone || "—"),
        car: dbCar,
        car_make: isSale ? (payload?.carMake || "") : (vehicle?.make || ""),
        car_model: isSale ? (payload?.carModel || "") : (vehicle?.model || ""),
        oil_type: ((isSale ? saleOilType : oilType) || "").trim(),
        oil_viscosity: ((isSale ? saleOilVisc : oilVisc) || "").trim(),
        extra_services: isSale ? saleExtra : customLabels.join("، "),
        date: createdYmd,
        service_type: serviceType,
        oil_type_viscosity: dbOilTypeVisc,
        liters: dbLiters,
        odometer: isSale ? "" : (r.odometer_reading || ""),
        future_odometer: payload?.futureOdometer || "",
        price: r.total_price || 0,
        booklet_type: bookletObj.type || "",
        booklet_changes: bookletObj.changes || "",
        shift: shiftName || "",
        receptionist: receptionistName || "",
        supervisor: supervisorName || "",
        technician: isSale ? "" : (technicianName || ""),
        status: r.status || "",
        branch: (Array.isArray(r.branches) ? r.branches[0]?.name : r.branches?.name) || "",
    };
}
