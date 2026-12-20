import { NextResponse } from "next/server";
import { requireEmployee } from "@/lib/supabase-server";

// Sales of every item over the last year, for «المخزن الموحد» (sold, profit, stagnant, cover, purchasing).
// Two sources, joined where the new system starts so nothing is counted twice:
//   sales_history         — the old system's sales (imported, 2026), before the first line of the new ledger;
//   inventory_sale_lines  — the new system's sales, from its first line on.
// sales_history is readable only by sales managers (RLS), so it is read here, read-only, through
// assistant_query (SELECT only, read-only transaction, 10 s) and scoped to what the caller may see:
// their own branch unless they see every branch; costs only for those who see purchase prices.
// Buckets: weeks for the last 120 days, months before that. One row: [item, unit, bucket, qty, total, cost, totalUsd, last].
//   unit "#" = already in stock units (new ledger); "" = the item's base unit; else a packaging unit to convert.

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cache = new Map<string, { at: number; body: unknown }>();
const TTL = 10 * 60_000;

function salesSql(branch: string | null, money: boolean) {
    const where = branch ? ` and branch_id = '${branch}'` : "";
    const cost = money ? "sum(case when coalesce(cost_usd, 0) = 0 then cost_iqd end)" : "null::numeric";
    const usd = money ? "sum(case when coalesce(cost_usd, 0) > 0 then total end)" : "null::numeric";
    return `with cut as (select coalesce(min(created_at), now()) c from inventory_sale_lines),
h as (select inventory_id id, coalesce(unit, '') u,
    (case when sold_at >= now() - interval '120 days' then date_trunc('week', sold_at) else date_trunc('month', sold_at) end)::date w,
    sum(qty) q, sum(total) t, ${cost} ci, ${usd} tu, max(sold_at)::date l
  from sales_history, cut
  where not is_inter_branch and inventory_id is not null and sold_at >= now() - interval '370 days' and sold_at < cut.c${where}
  group by 1, 2, 3),
n as (select inventory_id id, '#' u,
    (case when created_at >= now() - interval '120 days' then date_trunc('week', created_at) else date_trunc('month', created_at) end)::date w,
    sum(abs(coalesce(stock_quantity, quantity))) q, sum(total_price) t, null::numeric ci, null::numeric tu, max(created_at)::date l
  from inventory_sale_lines
  where inventory_id is not null and created_at >= now() - interval '370 days'${where}
  group by 1, 2, 3)
select (select c from cut) cut,
  (select min(sold_at) from sales_history where not is_inter_branch${where}) since,
  (select coalesce(json_agg(json_build_array(id, u, w, round(q, 3), round(t), round(ci), round(tu), l)), '[]')
     from (select * from h union all select * from n) x) rows_json`;
}

export async function GET(request: Request) {
    const guard = await requireEmployee();
    if (!guard.ok) return NextResponse.json({ error: guard.error }, { status: 401 });

    const allBranches = guard.isAdmin || guard.permissions.includes("inventory.all_branches");
    const money = guard.isAdmin || guard.permissions.includes("inventory.price_purchase");
    const asked = new URL(request.url).searchParams.get("branch") || "";
    let branch: string | null;
    if (allBranches) branch = UUID.test(asked) ? asked : null;
    else if (guard.branchId && UUID.test(guard.branchId)) branch = guard.branchId;
    else return NextResponse.json({ error: "الحساب غير مربوط بفرع." }, { status: 403 });

    const key = `${branch || "all"}|${money ? 1 : 0}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.body);

    const { data, error } = await guard.supabaseAdmin.rpc("assistant_query" as never, { query_text: salesSql(branch, money) } as never);
    if (error) return NextResponse.json({ error: (error as { message?: string }).message || "تعذر قراءة المبيعات" }, { status: 500 });
    const row = (Array.isArray(data) ? data[0] : null) as { cut: string | null; since: string | null; rows_json: unknown[] } | null;
    const body = { cut: row?.cut ?? null, since: row?.since ?? null, money, rows: row?.rows_json ?? [] };
    cache.set(key, { at: Date.now(), body });
    return NextResponse.json(body);
}
