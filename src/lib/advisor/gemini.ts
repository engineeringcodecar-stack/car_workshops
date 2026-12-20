// «المستشار الذكي» on Google Gemini (the free tier the existing /assistant already uses, GEMINI_API_KEY).
// Used while the project has no ANTHROPIC_API_KEY; the same tools (src/lib/advisor/tools.ts), the same
// branch scope, the same answers to the page. Server-only.
import { ADVISOR_TOOLS, runAdvisorTool, type AdvisorScope } from "@/lib/advisor/tools";

// The models /assistant uses; on a busy (503) or slow answer, the next one is tried.
const MODELS = ["gemini-flash-lite-latest", "gemini-3.6-flash"];
const PER_CALL_TIMEOUT_MS = 15_000;

type Part = { text?: string; functionCall?: { name: string; args?: unknown }; functionResponse?: unknown; thought?: boolean };
type Content = { role: "user" | "model"; parts: Part[] };
export type GeminiOutcome = { text: string } | { error: string; status: number };

/** Gemini reads an OpenAPI subset: drop the JSON-Schema keys it refuses (additionalProperties). */
function toGeminiSchema(schema: unknown): unknown {
    if (Array.isArray(schema)) return schema.map(toGeminiSchema);
    if (!schema || typeof schema !== "object") return schema;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema)) {
        if (k === "additionalProperties") continue;
        out[k] = toGeminiSchema(v);
    }
    return out;
}

const GEMINI_TOOLS = [{
    functionDeclarations: ADVISOR_TOOLS.map(t => ({
        name: t.name,
        description: t.description,
        ...(Object.keys((t.input_schema as { properties?: object }).properties || {}).length
            ? { parameters: toGeminiSchema(t.input_schema) } : {}),
    })),
}];

class GeminiError extends Error { constructor(public status: number) { super(`gemini-${status}`); } }

async function callOnce(model: string, body: unknown, apiKey: string) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PER_CALL_TIMEOUT_MS);
    try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            body: JSON.stringify(body),
            signal: ctrl.signal,
        });
        if (!r.ok) throw new GeminiError(r.status);
        return await r.json();
    } finally {
        clearTimeout(timer);
    }
}

async function call(body: unknown, apiKey: string, deadline: number) {
    let last: unknown = null;
    for (let attempt = 0; attempt < 4 && Date.now() < deadline; attempt++) {
        try {
            return await callOnce(MODELS[attempt % MODELS.length], body, apiKey);
        } catch (e) {
            last = e;
            // A refused key or a bad request does not get better by retrying.
            if (e instanceof GeminiError && [400, 401, 403, 404].includes(e.status)) throw e;
            await new Promise(res => setTimeout(res, 500 * (attempt + 1)));
        }
    }
    throw last ?? new Error("deadline");
}

function failure(e: unknown): { error: string; status: number } {
    if (e instanceof GeminiError && (e.status === 401 || e.status === 403)) {
        return { error: "مفتاح Gemini مرفوض أو منتهي. على مدير النظام تجديد GEMINI_API_KEY في إعدادات Vercel.", status: 502 };
    }
    if (e instanceof GeminiError && e.status === 429) {
        return { error: "المستشار وصل حد الاستخدام المجاني مؤقتاً، جرّب بعد دقيقة.", status: 429 };
    }
    console.error("advisor gemini error:", e);
    return { error: "المستشار مشغول مؤقتاً، جرّب بعد لحظات.", status: 503 };
}

/**
 * The tool loop on Gemini. `history` is the chat (user/assistant text); `json` asks for a JSON
 * answer (the yard suggestions), which Gemini cannot combine with tools, so that call has none.
 */
export async function converseGemini(
    scope: AdvisorScope,
    system: string,
    history: { role: "user" | "assistant"; content: string }[],
    opts: { json?: boolean; deadlineMs: number; maxRounds: number },
): Promise<GeminiOutcome> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return { error: "المستشار غير مفعّل: ماكو مفتاح GEMINI_API_KEY ولا ANTHROPIC_API_KEY بإعدادات Vercel.", status: 503 };

    const deadline = Date.now() + opts.deadlineMs;
    const contents: Content[] = history.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
    const body: Record<string, unknown> = {
        systemInstruction: { parts: [{ text: system }] },
        contents,
        ...(opts.json
            ? { generationConfig: { responseMimeType: "application/json" } }
            : { tools: GEMINI_TOOLS }),
    };

    try {
        for (let round = 0; round <= opts.maxRounds; round++) {
            if (Date.now() > deadline) break;
            if (round === opts.maxRounds && !opts.json) {
                // The last round answers from what it has: no more tool calls.
                body.toolConfig = { functionCallingConfig: { mode: "NONE" } };
            }
            const data = await call(body, apiKey, deadline);
            const parts: Part[] = data?.candidates?.[0]?.content?.parts || [];
            const calls = parts.filter(p => p.functionCall);
            if (calls.length === 0) {
                const text = parts.filter(p => typeof p.text === "string" && !p.thought).map(p => p.text).join("\n").trim();
                return { text };
            }
            contents.push({ role: "model", parts });
            const responses = await Promise.all(calls.map(async p => {
                const name = p.functionCall!.name;
                const r = await runAdvisorTool(scope, name, p.functionCall!.args ?? {});
                return { functionResponse: { name, response: r.isError ? { error: r.content } : { result: r.content } } };
            }));
            contents.push({ role: "user", parts: responses });
        }
        return { error: "المستشار أخذ وقت أكثر من اللازم. جرّب سؤال أقصر.", status: 504 };
    } catch (e) {
        return failure(e);
    }
}

/** Gemini sometimes wraps JSON in ``` fences; take the outermost object. */
export function parseJsonLoose(text: string): unknown {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("no JSON");
    return JSON.parse(text.slice(start, end + 1));
}
