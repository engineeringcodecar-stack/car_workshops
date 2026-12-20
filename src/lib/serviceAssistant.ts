// Server-only data helpers for the service assistant on the home page (/api/assistant/service).
// Everything here only reads. The service details of every work order are kept in
// inspection_reports.selected_services[0].services: one key per service (engineOil, oilFilter…)
// whose details hold the material used ({type, qty, pack}). That history is the source of every
// suggestion: what this same car got before, and what cars of the same make (and year) usually get.
import type { SupabaseClient } from "@supabase/supabase-js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = SupabaseClient<any, any, any>;

/** Arabic names of the service keys (the same as SERVICE_NAMES in RequestedServices.tsx). */
export const SERVICE_LABELS: Record<string, string> = {
    engineOil: "زيت المحرك", oilFilter: "فلتر زيت المحرك", airFilter: "فلتر الهواء", acFilter: "فلتر التبريد",
    brakeFluid: "زيت المكابح", coolant: "ماء الراديتر", battery: "البطارية", engineBelts: "قايش المحرك",
    brakePads: "دسكات السيارة", sparkPlugs: "شمعات الاحتراق", gearboxHydraulic: "هايدروليك الكير", gearboxFilter: "فلتر الكير",
    wipers: "الماسحات", additives: "المضافات والمحسنات",
    engineFlash: "فلاش محرك", engineCeramic: "سيراميك محرك", linerCleaner: "منظف بطانة (جكجكة)", oilLeakPreventer: "مانع تسريب زيت",
    smokePreventer: "مانع دخان / نقص زيت", gearboxFlash: "فلاش كير", gearboxOil: "زيت كير", gearboxCeramic: "سيراميك كير",
    gearboxAntiSlip: "مانع انزلاق الكير", acCleaner: "منظف دورة التبريد", injectorCleaner: "منظف بخاخات",
    fuelSystemCleaner: "منظف نظام الوقود", octaneBooster: "أوكتان بنزين", batteryFilter: "فلتر البطارية",
    windshieldFluid: "سائل غسيل جام", tires: "إطارات", transOil: "زيت الفتيس (ناقل الحركة)",
};

/**
 * Kilometres after which a service is due again, counted from the last time this car got it
 * with us. A first set for the alerts, to be confirmed by the owner. Engine oil is not here:
 * it follows the «العداد القادم» written on the previous visit.
 */
export const SERVICE_INTERVAL_KM: Record<string, number> = {
    airFilter: 15000, acFilter: 15000, sparkPlugs: 40000, coolant: 40000, brakeFluid: 40000,
    gearboxOil: 60000, gearboxFilter: 60000,
};

const OPEN_STATUSES = ["تم الاستلام", "قيد العمل"];
const CANCELLED = ["ملغى", "ملغي", "cancelled"];

const toLatinDigits = (s: string) => s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0));
/** Letters with spelling variants become "_" so «احمد» finds «أحمد»; PostgREST-unsafe characters are dropped. */
const wild = (s: string) => s.replace(/[,()*%\\]/g, " ").trim().replace(/[اأإآ]/g, "_").replace(/[يى]/g, "_").replace(/[هة]/g, "_");
const patterns = (term: string) => {
    const t = toLatinDigits(term.trim());
    const arabicDigits = t.replace(/\d/g, d => String.fromCharCode(0x0660 + Number(d)));
    return [...new Set([wild(t), wild(arabicDigits)])].filter(Boolean);
};
const fold = (s: string) => toLatinDigits(s || "").toLowerCase().replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[\s_\-()]+/g, " ").trim();
const num = (v: unknown) => { const n = Number(toLatinDigits(String(v ?? "")).replace(/,/g, "")); return Number.isFinite(n) && n > 0 ? n : null; };
const day = (ts: string | null | undefined) => (ts || "").slice(0, 10);

type ServiceEntry = { status?: string; price?: string; details?: { type?: string; qty?: string | number; pack?: string } };
type ServicesObj = Record<string, ServiceEntry> | null | undefined;
type Line = { key: string; service: string; type: string | null; qty: number | null; pack: string | null };

/** The services a work order did (or asked for): a material picked or marked «يحتاج تغيير». */
export function servicesOf(services: ServicesObj, custom?: unknown): Line[] {
    const out: Line[] = [];
    if (services && typeof services === "object") {
        for (const [key, v] of Object.entries(services)) {
            if (!v || typeof v !== "object") continue;
            const type = (v.details?.type || "").toString().trim();
            if (!type && v.status !== "يحتاج تغيير") continue;
            out.push({ key, service: SERVICE_LABELS[key] || key, type: type || null, qty: num(v.details?.qty), pack: v.details?.pack || null });
        }
    }
    if (Array.isArray(custom)) {
        for (const c of custom as { label?: string; qty?: string }[]) {
            if (c?.label) out.push({ key: "custom", service: c.label, type: null, qty: num(c.qty), pack: null });
        }
    }
    return out;
}

// ─── Tools ────────────────────────────────────────────────────────────────────

/** Cars by plate, booklet serial, customer name or phone. */
export async function findVehicles(db: DB, query: string) {
    const pats = patterns(query);
    if (pats.length === 0) return { vehicles: [], note: "اكتب رقم السيارة أو اسم الزبون أو رقم تلفونه." };
    const [{ data: byClient }, { data: byCar }] = await Promise.all([
        db.from("clients").select("id").or(pats.flatMap(p => [`name.ilike.%${p}%`, `phone.ilike.%${p}%`]).join(",")).limit(30),
        db.from("vehicles").select("id").or(pats.flatMap(p => [`plate_number.ilike.%${p}%`, `booklet_serial.ilike.%${p}%`]).join(",")).limit(30),
    ]);
    const clientIds = (byClient || []).map((c: { id: string }) => c.id);
    const carIds = (byCar || []).map((v: { id: string }) => v.id);
    if (clientIds.length === 0 && carIds.length === 0) return { vehicles: [] };
    const ors = [carIds.length ? `id.in.(${carIds.join(",")})` : "", clientIds.length ? `client_id.in.(${clientIds.join(",")})` : ""].filter(Boolean).join(",");
    const { data: cars, error } = await db.from("vehicles")
        .select("id, make, model, engine_size, plate_number, booklet_serial, clients(name, phone)")
        .or(ors).limit(12);
    if (error) throw new Error(error.message);
    const ids = (cars || []).map((v: { id: string }) => v.id);
    const { data: visits } = ids.length
        ? await db.from("inspection_reports").select("vehicle_id, created_at, odometer_reading").in("vehicle_id", ids).order("created_at", { ascending: false }).limit(400)
        : { data: [] };
    type V = { id: string; make: string | null; model: string | null; engine_size: string | null; plate_number: string | null; booklet_serial: string | null; clients: { name: string | null; phone: string | null } | null };
    return {
        vehicles: ((cars as unknown as V[]) || []).map(v => {
            const mine = (visits || []).filter((r: { vehicle_id: string }) => r.vehicle_id === v.id);
            return {
                vehicle_id: v.id, car: v.make, year: v.model || null, engine: v.engine_size || null,
                plate: v.plate_number || null, booklet: v.booklet_serial || null,
                customer: v.clients?.name || null, phone: v.clients?.phone || null,
                visits: mine.length, last_visit: day(mine[0]?.created_at) || null,
                last_odometer: mine.find((r: { odometer_reading: number | null }) => (r.odometer_reading || 0) > 0)?.odometer_reading ?? null,
            };
        }),
    };
}

type HistRow = {
    id: string; report_number: number | null; created_at: string; status: string | null;
    odometer_reading: number | null; odometer_unit: string | null; branch_id: string | null; vehicle_id: string | null;
    ss: { services?: ServicesObj; customServices?: unknown; futureOdometer?: string } | null;
};
const HIST_COLS = "id, report_number, created_at, status, odometer_reading, odometer_unit, branch_id, vehicle_id, ss:selected_services->0";

/** One car's past visits, newest first, with the materials of each service. */
export async function vehicleHistory(db: DB, vehicleId: string, limit = 12) {
    const [{ data: car }, { data: rows, error }] = await Promise.all([
        db.from("vehicles").select("make, model, engine_size, plate_number, clients(name)").eq("id", vehicleId).maybeSingle(),
        db.from("inspection_reports").select(HIST_COLS).eq("vehicle_id", vehicleId).eq("order_type", "maintenance")
            .order("created_at", { ascending: false }).limit(limit),
    ]);
    if (error) throw new Error(error.message);
    if (!car) return { error: "ما لكيت هاي السيارة." };
    const c = car as unknown as { make: string | null; model: string | null; engine_size: string | null; plate_number: string | null; clients: { name: string | null } | null };
    return {
        car: c.make, year: c.model || null, engine: c.engine_size || null, plate: c.plate_number || null, customer: c.clients?.name || null,
        visits: ((rows as unknown as HistRow[]) || []).filter(r => !CANCELLED.includes(r.status || "")).map(r => ({
            date: day(r.created_at), order_no: r.report_number, status: r.status,
            odometer: r.odometer_reading || null, unit: r.odometer_unit || null,
            next_oil_change_at: num(r.ss?.futureOdometer),
            services: servicesOf(r.ss?.services, r.ss?.customServices).map(({ key: _k, ...l }) => l),
        })),
    };
}

/** What cars of this make (and year) got for one service: the materials by how often, with the usual quantity. */
export async function similarCars(db: DB, make: string, service: string, year?: string | null) {
    if (!SERVICE_LABELS[service]) return { error: `خدمة غير معروفة: ${service}. المتاح: ${Object.keys(SERVICE_LABELS).join(", ")}` };
    const pat = patterns(make)[0];
    if (!pat) return { error: "اكتب نوع السيارة." };
    let q = db.from("inspection_reports")
        .select(`created_at, vehicle_id, d:selected_services->0->services->${service}->details, vehicles!inner(make, model, engine_size)`)
        .eq("order_type", "maintenance").ilike("vehicles.make", `%${pat}%`)
        .order("created_at", { ascending: false }).limit(1500);
    if (year && /^\d{4}$/.test(toLatinDigits(year.trim()))) q = q.eq("vehicles.model", toLatinDigits(year.trim()));
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    type R = { created_at: string; vehicle_id: string; d: { type?: string; qty?: string; pack?: string } | null; vehicles: { make: string | null; model: string | null; engine_size: string | null } };
    const groups = new Map<string, { type: string; times: number; cars: Set<string>; qty: Map<number, number>; pack: string | null; last: string; makes: Set<string>; years: Set<string>; engines: Set<string> }>();
    let total = 0;
    for (const r of ((data as unknown as R[]) || [])) {
        const type = (r.d?.type || "").toString().trim();
        if (!type) continue;
        total++;
        const k = fold(type);
        const g = groups.get(k) || { type, times: 0, cars: new Set(), qty: new Map(), pack: r.d?.pack || null, last: day(r.created_at), makes: new Set(), years: new Set(), engines: new Set() };
        g.times++; g.cars.add(r.vehicle_id);
        const qn = num(r.d?.qty); if (qn) g.qty.set(qn, (g.qty.get(qn) || 0) + 1);
        if (r.vehicles?.make) g.makes.add(r.vehicles.make);
        if (r.vehicles?.model) g.years.add(r.vehicles.model);
        if (r.vehicles?.engine_size) g.engines.add(r.vehicles.engine_size);
        groups.set(k, g);
    }
    const top = [...groups.values()].sort((a, b) => b.times - a.times).slice(0, 8).map(g => {
        const qtys = [...g.qty.entries()].sort((a, b) => b[1] - a[1]);
        return {
            material: g.type, times: g.times, cars: g.cars.size, usual_qty: qtys[0]?.[0] ?? null, other_qtys: qtys.slice(1, 3).map(q => q[0]),
            pack: g.pack, last_used: g.last, makes_matched: [...g.makes].slice(0, 4), years: [...g.years].sort().slice(-6), engines: [...g.engines].slice(0, 4),
        };
    });
    return { service: SERVICE_LABELS[service], make, year: year || null, orders_with_material: total, top };
}

/** Materials in stock whose name holds every word of the query (or whose code is the query). */
export async function searchStock(db: DB, query: string, branchId: string | null) {
    const words = query.split(/\s+/).map(w => wild(toLatinDigits(w))).filter(w => w.length >= 2).slice(0, 5);
    if (words.length === 0) return { items: [] };
    let q = db.from("inventory").select("name, item_code, quantity, base_unit, sell_price, branch_id, branches(name)");
    for (const w of words) q = q.ilike("name", `%${w}%`);
    if (branchId) q = q.eq("branch_id", branchId);
    const { data, error } = await q.order("quantity", { ascending: false }).limit(25);
    if (error) throw new Error(error.message);
    type I = { name: string; item_code: string | null; quantity: number | null; base_unit: string | null; sell_price: number | null; branches: { name: string | null } | null };
    return {
        scope: branchId ? "مخزن فرعك" : "كل الفروع",
        items: ((data as unknown as I[]) || []).map(i => ({ name: i.name, code: i.item_code, qty: i.quantity ?? 0, unit: i.base_unit, sell_price_iqd: i.sell_price, branch: i.branches?.name || null })),
    };
}

// ─── Due services (the alerts) ────────────────────────────────────────────────

export type DueItem = { kind: "oil_due" | "last_oil" | "interval" ; service: string; text: string };

/**
 * What a car is due for at `odometer`, from its earlier visits (newest first). `current` are the
 * service keys already on the open order, which are not suggested again.
 */
export function dueFrom(history: HistRow[], odometer: number | null, current: Set<string>): DueItem[] {
    const past = history.filter(r => !CANCELLED.includes(r.status || ""));
    if (past.length === 0) return [];
    const out: DueItem[] = [];
    const fmt = (n: number) => n.toLocaleString("en-US");
    const lastNext = past.map(r => num(r.ss?.futureOdometer)).find(Boolean) ?? null;
    if (odometer && lastNext && odometer >= lastNext) {
        out.push({ kind: "oil_due", service: "engineOil", text: `العداد ${fmt(odometer)} وموعد تبديل الدهن كان ${fmt(lastNext)}` });
    }
    const lastOil = past.map(r => servicesOf(r.ss?.services).find(l => l.key === "engineOil" && l.type)).find(Boolean);
    if (lastOil && !current.has("engineOil")) {
        const filter = past.map(r => servicesOf(r.ss?.services).find(l => l.key === "oilFilter" && l.type)).find(Boolean);
        out.push({ kind: "last_oil", service: "engineOil", text: `آخر دهن: ${lastOil.type}${lastOil.qty ? ` بكمية ${lastOil.qty}` : ""}${filter ? ` وفلتر ${filter.type}` : ""}` });
    }
    if (odometer) {
        for (const [key, km] of Object.entries(SERVICE_INTERVAL_KM)) {
            if (current.has(key)) continue;
            const at = past.find(r => servicesOf(r.ss?.services).some(l => l.key === key) && (r.odometer_reading || 0) > 0);
            if (!at) continue;
            const since = odometer - (at.odometer_reading || 0);
            if (since >= km) out.push({ kind: "interval", service: key, text: `${SERVICE_LABELS[key]}: آخر مرة بعداد ${fmt(at.odometer_reading || 0)} (قبل ${fmt(since)} كم)` });
        }
    }
    return out;
}

/** The due services of one car at an odometer reading (for the chat). */
export async function dueServices(db: DB, vehicleId: string, odometer: number | null) {
    const { data, error } = await db.from("inspection_reports").select(HIST_COLS).eq("vehicle_id", vehicleId).eq("order_type", "maintenance")
        .order("created_at", { ascending: false }).limit(30);
    if (error) throw new Error(error.message);
    const rows = (data as unknown as HistRow[]) || [];
    const reading = odometer ?? rows.find(r => (r.odometer_reading || 0) > 0)?.odometer_reading ?? null;
    return { odometer: reading, intervals_km: SERVICE_INTERVAL_KM, due: dueFrom(rows, reading, new Set()) };
}

/** The open work orders (received / in progress) of the last two days whose car is due for something. */
export async function openOrderAlerts(db: DB, branchId: string | null) {
    const since = new Date(Date.now() - 2 * 86400000).toISOString();
    let q = db.from("inspection_reports")
        .select("id, report_number, created_at, status, odometer_reading, vehicle_id, branch_id, branches(name), ss:selected_services->0, vehicles(make, model, plate_number)")
        .eq("order_type", "maintenance").in("status", OPEN_STATUSES).not("vehicle_id", "is", null).gte("created_at", since)
        .order("created_at", { ascending: false }).limit(40);
    if (branchId) q = q.eq("branch_id", branchId);
    const { data: open, error } = await q;
    if (error) throw new Error(error.message);
    type O = HistRow & { branches: { name: string | null } | null; vehicles: { make: string | null; model: string | null; plate_number: string | null } | null };
    const orders = (open as unknown as O[]) || [];
    const ids = [...new Set(orders.map(o => o.vehicle_id).filter(Boolean))] as string[];
    if (ids.length === 0) return { alerts: [] };
    const { data: hist, error: e2 } = await db.from("inspection_reports").select(HIST_COLS)
        .in("vehicle_id", ids).eq("order_type", "maintenance").order("created_at", { ascending: false }).limit(1000);
    if (e2) throw new Error(e2.message);
    const all = (hist as unknown as HistRow[]) || [];
    const alerts = orders.map(o => {
        const before = all.filter(r => r.vehicle_id === o.vehicle_id && r.id !== o.id && r.created_at < o.created_at);
        const current = new Set(servicesOf(o.ss?.services).map(l => l.key));
        const items = dueFrom(before, o.odometer_reading || null, current);
        return {
            report_id: o.id, order_no: o.report_number, created_at: o.created_at, status: o.status, branch: o.branches?.name || null,
            car: [o.vehicles?.make, o.vehicles?.model].filter(Boolean).join(" "), plate: o.vehicles?.plate_number || null,
            odometer: o.odometer_reading || null, visits_before: before.length, items,
        };
    }).filter(a => a.items.length > 0);
    return { alerts };
}
