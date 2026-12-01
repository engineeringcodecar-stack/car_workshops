// Copies one order into the owner's Google Sheet. Called by the browser after an order is
// saved; the sheet's address never reaches the browser (RLS hides it, migration 20261203).
import { createSupabaseServerClient, readProtectedSettings } from "@/lib/supabase-server";
import { buildSheetsRow, SHEETS_REPORT_SELECT } from "@/lib/sheetsPayload";
import { postToSheet } from "@/lib/sheetsPost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Status = "sent" | "skip" | "fail";
const answer = (status: Status, code = 200) => Response.json({ status }, { status: code });

export async function POST(request: Request) {
    let reportId = "";
    try { reportId = String((await request.json())?.reportId ?? ""); } catch { /* bad body */ }
    if (!/^[0-9a-f-]{36}$/i.test(reportId)) return answer("skip", 400);

    // The caller's own session: the order is read under their RLS, so only staff who can
    // see an order can copy it.
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return answer("fail", 401);

    const settings = await readProtectedSettings(["google_sheets_sync_enabled", "google_sheets_webhook_url"]);
    const url = settings.google_sheets_webhook_url || "";
    if (settings.google_sheets_sync_enabled !== "true" || !url) return answer("skip");

    const { data: report, error } = await supabase.from("inspection_reports")
        .select(SHEETS_REPORT_SELECT).eq("id", reportId).maybeSingle();
    if (error) return answer("fail", 502);
    if (!report) return answer("skip", 404);

    const res = await postToSheet(url, buildSheetsRow(report));
    if (res.ok) return answer("sent");
    // Kept in the browser's retry queue; «اختبار الاتصال» in settings shows the reason.
    return answer("fail", 502);
}
