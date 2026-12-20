// «المستشار الذكي» — a service advisor for supervisors, stock and sales, on Claude.
//
// POST { mode: "chat", messages: [{ role, content }], branchId? }  → { reply }
//   The supervisor writes a car and model (or any question); Claude reads the workshop's own history
//   (what the same cars took: oil type and litres, filters), the stock and its stagnant items, and
//   answers.
// POST { mode: "yard", branchId?, refresh? }                       → { summary, suggestions[], generatedAt }
//   For the home page: extra services and products for the cars in the yard now, by the day's goals
//   and the stagnant stock. Kept for 10 minutes per branch, so opening the home page does not call
//   Claude every time.
//
// Every signed-in employee may use it. Reads only, through the fixed queries in src/lib/advisor/tools.ts,
// scoped to the account's branch (Owner/Admin: the branch they pass, or all).
// Runs on Claude when ANTHROPIC_API_KEY is set, else on the free Gemini key the project already has
// (GEMINI_API_KEY, as /assistant): adding the Claude key later switches it over with no code change.
import Anthropic from "@anthropic-ai/sdk";
import { requireEmployee } from "@/lib/supabase-server";
import { ADVISOR_TOOLS, runAdvisorTool, type AdvisorScope } from "@/lib/advisor/tools";
import { converseGemini, parseJsonLoose } from "@/lib/advisor/gemini";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MODEL = "claude-opus-5-5";
const FALLBACK_MODEL = "claude-opus-4-8";
const BETAS = ["server-side-fallback-2026-07-01"];
const MAX_TOOL_ROUNDS = 6;
const DEADLINE_MS = 52_000;
const YARD_CACHE_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SYSTEM = `أنت «المستشار الذكي» لورشة صيانة سيارات بالعراق: مستشار خدمة (service advisor) يساعد المشرفين وموظفي المخزن والمبيعات.
تحچي باللهجة العراقية، مختصر وعملي، وبالأرقام.

شغلك:
- لما يكتبلك المشرف سيارة وموديل (مثلاً «توسان 2019» أو «النترا 1.6»): استخدم similar_cars_history وشوف شنو الورشة فعلاً حطت لنفس السيارات — نوع الزيت والكمية باللتر أو بالقطعة، الفلاتر، والخدمات الشائعة. اقترح الأكثر استخداماً واذكر كم مرة انحط من أصل كم سيارة. بعدها تأكد من التوفر بـ search_stock، وإذا اكو مادة راكدة (slow_moving_stock) تناسب نفس السيارة اقترحها كبديل.
- للسيارات اللي بالساحة (yard_cars): اقترح خدمات أو منتجات إضافية تناسب كل سيارة، وخصوصاً اللي تخدم أهداف اليوم (daily_goals) أو تصرّف المخزن الراكد. استفاد من الزيارات السابقة (مثلاً فلتر هواء صارله زمان ما تبدل).
- للمخزن والمبيعات: جاوب عن التوفر والراكد وشنو ينباع ويه شنو.

قواعد:
- لا تخمّن أرقام أبداً. كل رقم أو اسم مادة لازم يجي من الأدوات. إذا ماكو بيانات كافية (سيارة نادرة) گول هذا بصراحة، وإذا تعطي رأي فني عام وضّح إنه رأي عام مو من سجل الورشة.
- الكميات مثل ما مسجلة (qty مع pack). إذا الكمية فارغة لا تخترع كمية.
- الأسعار بالدينار العراقي بأسعار البيع فقط.
- الاقتراح لازم يكون صادق ويفيد الزبون: لا تقترح خدمة السيارة ما تحتاجها بس حتى نوصل للهدف.
- اسم السيارة بالبيانات عربي (مثل توسان، النترا، سورنتو، كامري)؛ إذا المستخدم كتب بالإنگليزي حوّله للعربي قبل البحث.`;

const YARD_INSTRUCTIONS = `هذي بيانات الساحة الحالية وأهداف اليوم والمخزن الراكد (من الأدوات، محدّثة الآن).
اقترح لكل سيارة تستاهل (مو لازم كلها) خدمة أو منتج إضافي واحد أو اثنين، مرتبة حسب الأهمية: أولاً اللي تخدم هدف اليوم الناقص، بعدها اللي تصرّف مادة راكدة تناسب السيارة، بعدها اللي الزيارات السابقة تبين إنها مستحقة.
إذا تحتاج تعرف شنو زيت أو فلتر يناسب سيارة، استخدم similar_cars_history (بس لسيارات قليلة، الوقت محدود).
الملخص (summary) جملة أو جملتين للمشرف: وين وصلنا من الأهداف وشنو أهم شي يسويه هسه.
الرد النهائي JSON فقط حسب المخطط.`;

// Gemini cannot take a schema together with tools: the shape is spelled out instead.
const YARD_JSON_SHAPE = `الرد JSON فقط، بلا أي نص قبله أو بعده، بهذا الشكل بالضبط:
{"summary": "…", "suggestions": [{"report_number": 123 أو null, "car": "…", "bay": "…" أو null, "kind": "goal" أو "stagnant" أو "due" أو "other", "title": "الاقتراح بكلمات قليلة", "reason": "سطر واحد ليش"}]}`;

const YARD_SCHEMA = {
    type: "object",
    properties: {
        summary: { type: "string" },
        suggestions: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    report_number: { type: ["integer", "null"] },
                    car: { type: "string" },
                    bay: { type: ["string", "null"] },
                    kind: { type: "string", enum: ["goal", "stagnant", "due", "other"] },
                    title: { type: "string", description: "The suggestion in a few words, e.g. «فلاش محرك»." },
                    reason: { type: "string", description: "One short line why." },
                },
                required: ["report_number", "car", "bay", "kind", "title", "reason"],
                additionalProperties: false,
            },
        },
    },
    required: ["summary", "suggestions"],
    additionalProperties: false,
} as const;

type YardResult = {
    summary: string;
    suggestions: { report_number: number | null; car: string; bay: string | null; kind: string; title: string; reason: string }[];
    generatedAt: string;
};
const yardCache = new Map<string, { at: number; data: YardResult }>();

function textOf(content: Anthropic.Beta.BetaContentBlock[]): string {
    return content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map(b => b.text).join("\n").trim();
}

/** The tool loop: call Claude, run the tools it asks for, until it answers or time runs out. */
async function converse(
    client: Anthropic,
    scope: AdvisorScope,
    messages: Anthropic.Beta.BetaMessageParam[],
    outputFormat?: Anthropic.Beta.BetaJSONOutputFormat,
): Promise<{ text: string } | { error: string; status: number }> {
    const deadline = Date.now() + DEADLINE_MS;
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        if (Date.now() > deadline) break;
        const last = round === MAX_TOOL_ROUNDS; // the final round answers without tools
        const response = await client.beta.messages.create({
            model: MODEL,
            max_tokens: 16000,
            betas: BETAS,
            fallbacks: [{ model: FALLBACK_MODEL }],
            cache_control: { type: "ephemeral" },
            system: SYSTEM,
            tools: ADVISOR_TOOLS,
            ...(last ? { tool_choice: { type: "none" as const } } : {}),
            output_config: { effort: "low", ...(outputFormat ? { format: outputFormat } : {}) },
            messages,
        }, { timeout: Math.max(5_000, deadline - Date.now()) });

        if (response.stop_reason === "refusal") {
            return { error: "المستشار ما گدر يجاوب على هذا الطلب. جرّب صياغة ثانية.", status: 422 };
        }
        // Keep the whole content (thinking and fallback blocks included) for the next round.
        messages.push({ role: "assistant", content: response.content });

        const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        if (response.stop_reason !== "tool_use" || calls.length === 0) {
            return { text: textOf(response.content) };
        }
        const results = await Promise.all(calls.map(async (c) => {
            const r = await runAdvisorTool(scope, c.name, c.input);
            return { type: "tool_result" as const, tool_use_id: c.id, content: r.content, is_error: r.isError };
        }));
        messages.push({ role: "user", content: results }); // every result in one message
    }
    return { error: "المستشار أخذ وقت أكثر من اللازم. جرّب سؤال أقصر.", status: 504 };
}

function apiError(e: unknown): Response {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        return Response.json({ error: "مفتاح Claude مرفوض. على مدير النظام تجديد ANTHROPIC_API_KEY في إعدادات Vercel." }, { status: 502 });
    }
    if (e instanceof Anthropic.RateLimitError) {
        return Response.json({ error: "المستشار عليه ضغط هسه، جرّب بعد دقيقة." }, { status: 429 });
    }
    if (e instanceof Anthropic.APIConnectionTimeoutError) {
        return Response.json({ error: "المستشار أخذ وقت أكثر من اللازم. جرّب مرة ثانية." }, { status: 504 });
    }
    if (e instanceof Anthropic.APIError) {
        console.error("advisor API error:", e.status, e.message);
        return Response.json({ error: "تعذّر الاتصال بالمستشار. جرّب مرة ثانية." }, { status: 502 });
    }
    console.error("advisor error:", e);
    return Response.json({ error: "صار خطأ بالمستشار. جرّب مرة ثانية." }, { status: 500 });
}

export async function POST(request: Request) {
    const guard = await requireEmployee();
    if (!guard.ok) return Response.json({ error: guard.error }, { status: 403 });
    const useClaude = !!process.env.ANTHROPIC_API_KEY;
    if (!useClaude && !process.env.GEMINI_API_KEY) {
        return Response.json({ error: "المستشار غير مفعّل: ماكو مفتاح GEMINI_API_KEY ولا ANTHROPIC_API_KEY بإعدادات Vercel." }, { status: 503 });
    }

    let body: { mode?: string; messages?: unknown; branchId?: unknown; refresh?: unknown };
    try { body = await request.json(); } catch { return Response.json({ error: "طلب غير صالح." }, { status: 400 }); }

    // Non-admins always read their own branch; Owner/Admin the branch they pass (or every branch).
    const asked = typeof body.branchId === "string" && UUID.test(body.branchId) ? body.branchId : null;
    const branchId = guard.isAdmin ? asked : guard.branchId;
    if (!guard.isAdmin && !branchId) {
        return Response.json({ error: "حسابك غير مرتبط بفرع. راجع المدير." }, { status: 403 });
    }
    const scope: AdvisorScope = { supabaseAdmin: guard.supabaseAdmin, branchId, isAdmin: guard.isAdmin };
    const client = useClaude ? new Anthropic() : null;
    const today = new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { dateStyle: "full", timeStyle: "short", timeZone: "Asia/Baghdad" }).format(new Date());

    try {
        if (body.mode === "yard") {
            const key = branchId || "all";
            const hit = yardCache.get(key);
            if (hit && body.refresh !== true && Date.now() - hit.at < YARD_CACHE_MS) return Response.json(hit.data);

            // Fetch the three inputs up front: one round trip instead of three tool calls.
            const [yard, goals, stagnant] = await Promise.all([
                runAdvisorTool(scope, "yard_cars", {}),
                runAdvisorTool(scope, "daily_goals", {}),
                runAdvisorTool(scope, "slow_moving_stock", { days: 30 }),
            ]);
            const prompt = `${YARD_INSTRUCTIONS}\n\nالوقت الآن: ${today}\n\n<yard_cars>${yard.content}</yard_cars>\n<daily_goals>${goals.content}</daily_goals>\n<slow_moving_stock>${stagnant.content}</slow_moving_stock>`;
            const out = client
                ? await converse(client, scope, [{ role: "user", content: prompt }], { type: "json_schema", schema: YARD_SCHEMA as unknown as Record<string, unknown> })
                : await converseGemini(scope, SYSTEM, [{ role: "user", content: `${prompt}\n\n${YARD_JSON_SHAPE}` }], { json: true, deadlineMs: DEADLINE_MS, maxRounds: 0 });
            if ("error" in out) return Response.json({ error: out.error }, { status: out.status });
            let parsed: Omit<YardResult, "generatedAt">;
            try { parsed = parseJsonLoose(out.text) as Omit<YardResult, "generatedAt">; } catch { return Response.json({ error: "رد المستشار ما كان مفهوم. جرّب تحديث." }, { status: 502 }); }
            const data: YardResult = {
                summary: String(parsed.summary || ""),
                suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 30) : [],
                generatedAt: new Date().toISOString(),
            };
            yardCache.set(key, { at: Date.now(), data });
            return Response.json(data);
        }

        // Chat: the last 20 turns, text only.
        const raw = Array.isArray(body.messages) ? body.messages : [];
        const history = raw
            .filter((m): m is { role: "user" | "assistant"; content: string } =>
                !!m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim() !== "")
            .slice(-20)
            .map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
        if (!history.length || history[history.length - 1].role !== "user") {
            return Response.json({ error: "اكتب سؤالك." }, { status: 400 });
        }
        while (history.length && history[0].role !== "user") history.shift();
        let out;
        if (client) {
            const messages: Anthropic.Beta.BetaMessageParam[] = [...history];
            // Today's date as a mid-conversation system note keeps the cached system prompt unchanged.
            messages.push({ role: "system", content: `الوقت الآن: ${today}.` } as unknown as Anthropic.Beta.BetaMessageParam);
            out = await converse(client, scope, messages);
        } else {
            out = await converseGemini(scope, `${SYSTEM}\n\nالوقت الآن: ${today}.`, history, { deadlineMs: DEADLINE_MS, maxRounds: MAX_TOOL_ROUNDS });
        }
        if ("error" in out) return Response.json({ error: out.error }, { status: out.status });
        return Response.json({ reply: out.text || "ما لگيت جواب. جرّب تكتب السيارة والموديل بوضوح." });
    } catch (e) {
        return apiError(e);
    }
}
