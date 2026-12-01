// Server only: called from /api/sheets-sync and the settings action.

// Sends one JSON body to the owner's Google Apps Script web app and reads its answer, so the
// system knows whether the row really arrived (the old browser send could not tell).

/** https://script.google.com/macros/s/<id>/exec (or the Workspace form /a/macros/<domain>/s/<id>/exec). */
export function isAppsScriptUrl(url: string): boolean {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return false; }
    return parsed.protocol === "https:" && parsed.hostname === "script.google.com"
        && /^\/(a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec$/.test(parsed.pathname) && !parsed.search;
}

export type SheetPostResult =
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; reason: "login" | "not-found" | "no-dopost" | "script-error" | "timeout" | "network" | "unexpected"; status?: number };

export async function postToSheet(url: string, body: unknown): Promise<SheetPostResult> {
    if (!isAppsScriptUrl(url)) return { ok: false, reason: "not-found" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
        // Apps Script answers a POST with a redirect to script.googleusercontent.com,
        // which fetch follows (as GET, which is what Google expects) to get the reply.
        const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            redirect: "follow",
            cache: "no-store",
            signal: ctrl.signal,
        });
        const text = await res.text();
        let data: unknown = null;
        try { data = JSON.parse(text); } catch { /* not JSON */ }
        if (data && typeof data === "object" && (data as { ok?: unknown }).ok === true) {
            return { ok: true, data: data as Record<string, unknown> };
        }
        if (data && typeof data === "object") return { ok: false, reason: "script-error", status: res.status };
        if (res.url.includes("accounts.google.com") || /ServiceLogin|accounts\.google\.com/.test(text)) {
            return { ok: false, reason: "login", status: res.status };
        }
        if (/doPost/.test(text)) return { ok: false, reason: "no-dopost", status: res.status };
        if (res.status === 404) return { ok: false, reason: "not-found", status: res.status };
        return { ok: false, reason: "unexpected", status: res.status };
    } catch (e) {
        return { ok: false, reason: e instanceof Error && e.name === "AbortError" ? "timeout" : "network" };
    } finally {
        clearTimeout(timer);
    }
}

/** What the settings page shows when the test fails. */
export function sheetProblemText(r: Extract<SheetPostResult, { ok: false }>): string {
    switch (r.reason) {
        case "login":
            return "جوجل تطلب تسجيل دخول لهذا الرابط. عند النشر اختر Who has access: Anyone، ثم انسخ الرابط الجديد.";
        case "not-found":
            return "الرابط غير موجود أو النشر محذوف. انشر السكريبت من جديد (Deploy ← New deployment) وانسخ رابط Web app.";
        case "no-dopost":
            return "السكريبت المنشور لا يستقبل البيانات. الصق سكريبت النظام كاملاً واحفظه، ثم انشر نسخة جديدة.";
        case "script-error":
            return "السكريبت ردّ بخطأ. تأكد أنك لصقت سكريبت النظام كما هو ونشرت نسخة جديدة (Deploy ← Manage deployments ← New version).";
        case "timeout":
            return "جوجل لم ترد خلال 20 ثانية. جرّب مرة ثانية بعد قليل.";
        case "network":
            return "تعذّر الوصول إلى جوجل من الخادم. جرّب مرة ثانية بعد قليل.";
        default:
            return `لم يصل الرد المتوقع من السكريبت${r.status ? ` (رمز ${r.status})` : ""}. تأكد أن الرابط لسكريبت النظام وأنه منشور كـ Web app.`;
    }
}
