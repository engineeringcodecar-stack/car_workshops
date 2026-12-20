// The service assistant's proactive notes: the open work orders (received or in progress, last two
// days) whose car is due for something by its odometer and its history with us — the oil change
// mileage written on the last visit, the oil and filter it got, and services past their interval.
// Read only; no model call. Owner / Admin follow the branch picked in the sidebar, everyone else
// sees their own branch.
import { requireEmployee } from "@/lib/supabase-server";
import { openOrderAlerts } from "@/lib/serviceAssistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
    const guard = await requireEmployee();
    if (!guard.ok) return Response.json({ error: guard.error }, { status: 403 });
    const picked = new URL(request.url).searchParams.get("branch") || "";
    const branch = guard.isAdmin ? (UUID.test(picked) ? picked : null) : guard.branchId;
    if (!guard.isAdmin && !branch) return Response.json({ alerts: [] });
    try {
        const db = guard.supabaseAdmin as unknown as Parameters<typeof openOrderAlerts>[0];
        return Response.json(await openOrderAlerts(db, branch), { headers: { "Cache-Control": "no-store" } });
    } catch (e) {
        console.error("service alerts error:", e);
        return Response.json({ error: "تعذّر تحميل التنبيهات." }, { status: 500 });
    }
}
