// «المستشار الذكي» (service advisor) — the tools Claude may call, server-only.
//
// Every tool is a FIXED, read-only query written here; the model only fills in plain values (a car
// name, a year, a search word), never SQL. Values are reduced to letters, digits, spaces, «.» and
// «-», so they cannot change the query. The queries run through public.assistant_query (20260625:
// SELECT/WITH only, 10s timeout, 1000-row cap, service_role only), which already exists, so the
// advisor needs no change to the database.
//
// Branch scope: a non-admin account always reads its own branch (the branch argument is ignored);
// Owner/Admin read the branch they ask for, or the one picked in the sidebar, or every branch.
// Purchase prices are never returned.
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_LABEL } from "@/lib/serviceCatalog";

export type AdvisorScope = {
    supabaseAdmin: SupabaseClient;
    /** null = every branch (Owner/Admin with no branch picked). */
    branchId: string | null;
    isAdmin: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A plain value, safe inside a SQL string literal: letters (any script), digits, space, «.», «-». */
function clean(v: unknown, max = 60): string {
    return String(v ?? "")
        .replace(/[^\p{L}\p{N} .\-]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const int = (v: unknown, def: number, min: number, max: number) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

/** The branch predicate for a column, or "" for every branch. */
function branchWhere(scope: AdvisorScope, column: string): string {
    return scope.branchId && UUID.test(scope.branchId) ? ` AND ${column} = ${lit(scope.branchId)}` : "";
}

async function run(scope: AdvisorScope, sql: string): Promise<unknown> {
    const { data, error } = await scope.supabaseAdmin.rpc("assistant_query", { query_text: sql });
    if (error) throw new Error(error.message);
    return data ?? [];
}

const labelOf = (key: string) => SERVICE_LABEL[key] || key;

// ── Tool definitions ────────────────────────────────────────────────────────────────────────────

export const ADVISOR_TOOLS: Anthropic.Beta.BetaTool[] = [
    {
        name: "similar_cars_history",
        description:
            "What the workshop actually did on cars of the same type: for finished work orders of the past year " +
            "on this car (matched by name, optionally year and engine size), every service done with the material, " +
            "quantity and packaging used, most common first. Use it to recommend the oil type and how many litres, " +
            "the filters, and the services such cars usually get.",
        input_schema: {
            type: "object",
            properties: {
                car: { type: "string", description: "Car name as written in Arabic, e.g. «توسان», «النترا», «كامري»." },
                year: { type: "string", description: "Model year, e.g. «2019». Optional." },
                engine_size: { type: "string", description: "Engine size, e.g. «2.0» or «2.4». Optional." },
            },
            required: ["car"],
            additionalProperties: false,
        },
    },
    {
        name: "search_stock",
        description:
            "Search the branch stock by words (all words must appear, any order). Returns name, group, quantity " +
            "on hand, base unit, selling price in IQD, and when it last sold. Use it to check that a material you " +
            "recommend is available, or to find alternatives.",
        input_schema: {
            type: "object",
            properties: { query: { type: "string", description: "Words to search, e.g. «5w30», «فلتر هواء توسان»." } },
            required: ["query"],
            additionalProperties: false,
        },
    },
    {
        name: "slow_moving_stock",
        description:
            "Stock that is sitting still (راكد): items with quantity on hand that did not sell in the last N days, " +
            "highest stock value first. Optionally filtered by words (e.g. «زيت», «فلتر»). Use it to push stagnant " +
            "items when they fit the car.",
        input_schema: {
            type: "object",
            properties: {
                days: { type: "integer", description: "Days without a sale. Default 30." },
                query: { type: "string", description: "Optional words to narrow the items." },
            },
            additionalProperties: false,
        },
    },
    {
        name: "yard_cars",
        description:
            "The cars in the workshop now (open work orders): order number, car, year, engine, bay, odometer, " +
            "services already on the order, technician, and what the same car had on its previous visits with dates.",
        input_schema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
        name: "daily_goals",
        description:
            "Today's sales goals for the branch (general daily tasks: a service and a daily count) with how many " +
            "were done today so far.",
        input_schema: { type: "object", properties: {}, additionalProperties: false },
    },
];

// ── Tool implementations ────────────────────────────────────────────────────────────────────────

const FINISHED_MAINTENANCE = `r.status = 'تم الانتهاء' AND COALESCE(r.order_type, '') <> 'sale'`;
const SERVICES = `r.selected_services -> 0 -> 'services'`;

async function similarCarsHistory(scope: AdvisorScope, input: Record<string, unknown>) {
    const car = clean(input.car, 40);
    if (!car) return { error: "اكتب اسم السيارة." };
    const year = clean(input.year, 8);
    const engine = clean(input.engine_size, 8);
    const filters = [
        `fold_ar(v.make) LIKE '%' || fold_ar(${lit(car)}) || '%'`,
        year ? `btrim(v.model) = ${lit(year)}` : "",
        engine ? `btrim(v.engine_size) = ${lit(engine)}` : "",
    ].filter(Boolean).join(" AND ");
    // Every branch's history: the same car takes the same oil whichever branch served it.
    const sql = `WITH o AS (
        SELECT r.id, ${SERVICES} AS s FROM inspection_reports r JOIN vehicles v ON v.id = r.vehicle_id
        WHERE ${FINISHED_MAINTENANCE} AND r.created_at > now() - interval '365 days'
          AND jsonb_typeof(${SERVICES}) = 'object' AND ${filters})
    SELECT k AS service,
           COALESCE(NULLIF(e->'details'->>'brand',''), NULLIF(e->'details'->>'type',''), NULLIF(e->'details'->>'name','')) AS material,
           NULLIF(e->'details'->>'qty','') AS qty, NULLIF(e->'details'->>'pack','') AS pack,
           count(*) AS times, (SELECT count(*) FROM o) AS cars_matched
    FROM o, jsonb_each(o.s) x(k, e)
    WHERE jsonb_typeof(e) = 'object' AND e->>'status' = 'يحتاج تغيير'
    GROUP BY 1, 2, 3, 4 ORDER BY times DESC LIMIT 60`;
    const rows = (await run(scope, sql)) as { service: string; cars_matched: number }[];
    return {
        cars_matched: rows[0]?.cars_matched ?? 0,
        rows: rows.map(r => ({ ...r, cars_matched: undefined, service_name: labelOf(r.service) })),
    };
}

async function searchStock(scope: AdvisorScope, input: Record<string, unknown>) {
    const words = clean(input.query, 60).split(" ").filter(Boolean).slice(0, 6);
    if (!words.length) return { error: "اكتب كلمة للبحث." };
    const match = words
        .map(w => `fold_ar(i.name || ' ' || COALESCE(i.item_code,'') || ' ' || COALESCE(i.category,'')) LIKE '%' || fold_ar(${lit(w)}) || '%'`)
        .join(" AND ");
    const sql = `SELECT i.name, i.category, i.quantity, COALESCE(NULLIF(i.base_unit,''), i.unit1, 'قطعة') AS unit,
            i.sell_price AS sell_price_iqd, (SELECT name FROM branches b WHERE b.id = i.branch_id) AS branch,
            (SELECT max(l.created_at)::date FROM inventory_sale_lines l WHERE l.inventory_id = i.id) AS last_sold
        FROM inventory i WHERE ${match}${branchWhere(scope, "i.branch_id")}
        ORDER BY (i.quantity > 0) DESC, i.quantity DESC LIMIT 25`;
    return { items: await run(scope, sql) };
}

async function slowMovingStock(scope: AdvisorScope, input: Record<string, unknown>) {
    const days = int(input.days, 30, 7, 365);
    const words = clean(input.query, 60).split(" ").filter(Boolean).slice(0, 4);
    const match = words.map(w => ` AND fold_ar(i.name || ' ' || COALESCE(i.category,'')) LIKE '%' || fold_ar(${lit(w)}) || '%'`).join("");
    const sql = `SELECT i.name, i.category, i.quantity, COALESCE(NULLIF(i.base_unit,''), i.unit1, 'قطعة') AS unit,
            i.sell_price AS sell_price_iqd, round(i.quantity * i.sell_price) AS stock_value_iqd,
            (SELECT name FROM branches b WHERE b.id = i.branch_id) AS branch,
            (SELECT max(l.created_at)::date FROM inventory_sale_lines l WHERE l.inventory_id = i.id) AS last_sold
        FROM inventory i
        WHERE i.quantity > 0 AND COALESCE(i.sell_price, 0) > 0${branchWhere(scope, "i.branch_id")}${match}
          AND NOT EXISTS (SELECT 1 FROM inventory_sale_lines l WHERE l.inventory_id = i.id AND l.created_at > now() - interval '${days} days')
        ORDER BY i.quantity * i.sell_price DESC LIMIT 30`;
    return {
        note: "سجل حركة البيع بالمخزن يبدأ من تفعيل ربط المواد بأوامر العمل، فـ«آخر بيع» الفارغ يعني ما انباع من وقتها.",
        days,
        items: await run(scope, sql),
    };
}

async function yardCars(scope: AdvisorScope) {
    const sql = `SELECT r.report_number, r.status, v.make AS car, v.model AS year, v.engine_size, v.plate_number,
            r.bay_number, r.odometer_reading, r.odometer_unit,
            (SELECT name FROM branches b WHERE b.id = r.branch_id) AS branch,
            r.selected_services->0->>'technicianName' AS technician,
            (SELECT json_agg(k) FROM jsonb_each(CASE WHEN jsonb_typeof(${SERVICES}) = 'object' THEN ${SERVICES} ELSE '{}'::jsonb END) x(k, e)
              WHERE jsonb_typeof(e) = 'object' AND e->>'status' = 'يحتاج تغيير') AS services_on_order,
            (SELECT json_agg(json_build_object('date', p.created_at::date, 'odometer', p.odometer_reading, 'services', p.svc) ORDER BY p.created_at DESC)
               FROM (SELECT p.created_at, p.odometer_reading,
                       (SELECT json_agg(k) FROM jsonb_each(CASE WHEN jsonb_typeof(p.selected_services->0->'services') = 'object' THEN p.selected_services->0->'services' ELSE '{}'::jsonb END) x(k, e)
                         WHERE jsonb_typeof(e) = 'object' AND e->>'status' = 'يحتاج تغيير') AS svc
                     FROM inspection_reports p
                     WHERE p.vehicle_id = r.vehicle_id AND p.id <> r.id AND p.status = 'تم الانتهاء'
                     ORDER BY p.created_at DESC LIMIT 4) p) AS previous_visits
        FROM inspection_reports r LEFT JOIN vehicles v ON v.id = r.vehicle_id
        WHERE r.status NOT IN ('تم الانتهاء', 'ملغى') AND COALESCE(r.order_type, '') <> 'sale'${branchWhere(scope, "r.branch_id")}
        ORDER BY r.created_at LIMIT 40`;
    return { cars: await run(scope, sql), service_names: SERVICE_LABEL };
}

async function dailyGoals(scope: AdvisorScope) {
    // A general task with no branch applies to every branch.
    const branchTask = scope.branchId && UUID.test(scope.branchId)
        ? ` AND (g.branch_id IS NULL OR g.branch_id = ${lit(scope.branchId)})` : "";
    const sql = `SELECT g.service_key, g.label, g.daily_qty, (SELECT name FROM branches b WHERE b.id = g.branch_id) AS branch,
            (SELECT count(*) FROM inspection_reports r
              WHERE ${FINISHED_MAINTENANCE}
                AND (r.created_at AT TIME ZONE 'Asia/Baghdad')::date = (now() AT TIME ZONE 'Asia/Baghdad')::date
                AND (g.branch_id IS NULL OR r.branch_id = g.branch_id)${branchWhere(scope, "r.branch_id")}
                AND ${SERVICES} -> g.service_key ->> 'status' = 'يحتاج تغيير') AS done_today
        FROM general_tasks g WHERE true${branchTask} ORDER BY g.daily_qty DESC LIMIT 30`;
    return { goals: await run(scope, sql) };
}

/** Run one tool call; errors come back as text for the model (never thrown at the route). */
export async function runAdvisorTool(scope: AdvisorScope, name: string, input: unknown): Promise<{ content: string; isError: boolean }> {
    const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    try {
        let result: unknown;
        switch (name) {
            case "similar_cars_history": result = await similarCarsHistory(scope, args); break;
            case "search_stock": result = await searchStock(scope, args); break;
            case "slow_moving_stock": result = await slowMovingStock(scope, args); break;
            case "yard_cars": result = await yardCars(scope); break;
            case "daily_goals": result = await dailyGoals(scope); break;
            default: return { content: `Unknown tool: ${name}`, isError: true };
        }
        return { content: JSON.stringify(result).slice(0, 60000), isError: false };
    } catch (e) {
        return { content: `Query failed: ${e instanceof Error ? e.message : String(e)}`, isError: true };
    }
}
