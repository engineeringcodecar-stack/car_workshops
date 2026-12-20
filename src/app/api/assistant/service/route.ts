// src/app/api/assistant/service/route.ts
// «مساعد الخدمة» on the home page, on Claude. Any employee may chat with it: they name a car (plate,
// customer, phone) or a make and the service they want (engine oil, gearbox oil…), and it answers
// from the workshop's own records: what this same car got before (material, quantity, filter numbers),
// what cars of the same make usually get, what is in stock, and what the car is due for by its odometer.
// It only reads: every tool is a fixed read in src/lib/serviceAssistant.ts, no SQL from the model.
//
// Needs ANTHROPIC_API_KEY in the project's environment. The reply is streamed as NDJSON lines:
//   {"t":"text","d":"…"}  a piece of the answer
//   {"t":"tool","name":"…"} the assistant is reading something (shown as a status)
//   {"t":"error","msg":"…"} / {"t":"done"}
import Anthropic from "@anthropic-ai/sdk";
import { requireEmployee } from "@/lib/supabase-server";
import { dueServices, findVehicles, searchStock, SERVICE_LABELS, similarCars, vehicleHistory } from "@/lib/serviceAssistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MODEL = "claude-opus-5-5";
const MAX_LOOPS = 8;

const SYSTEM = `أنت «مساعد الخدمة» بورشة صيانة سيارات بالعراق. يستعملك موظفو الاستقبال والمشرفون والفنيون. جاوب باللهجة العراقية، باختصار ووضوح.

شغلك: الموظف يكتبلك السيارة (رقم اللوحة، اسم الزبون، رقم تلفونه، أو نوع السيارة وسنتها) والخدمة اليريدها (تبديل دهن محرك، دهن كير، فلاتر…)، وانت تقترح المادة والكمية وأرقام الفلاتر من سجلات الورشة.

طريقة الشغل:
- إذا انطاك رقم لوحة أو اسم زبون أو تلفون: دوّر السيارة بـ find_vehicle، بعدين اقرا تاريخها بـ vehicle_history. اقتراحك الأول يكون اللي استعملناه لنفس السيارة آخر مرة (المادة، الكمية، الفلتر، والتاريخ والعداد).
- إذا السيارة جديدة علينا أو ما الها تاريخ بهاي الخدمة: استعمل similar_cars بنوع السيارة (وسنتها إذا معروفة) وقول شنو الأكثر استعمالاً وبأي كمية وكم مرة.
- إذا لكيت أكثر من سيارة، اسأل الموظف يا هي، واعرض اللوحة والزبون.
- شيّك المادة المقترحة بالمخزن بـ search_stock (بكلمات قصيرة من اسمها، مثل «ماكناتك 5w30» أو رقم الفلتر) وقول الكمية الموجودة. إذا خلصانة، اقترح بديل موجود بنفس المواصفة.
- إذا انطاك عداد السيارة، أو تاريخها بيه عداد، استعمل due_services وقول شنو صار وقته (موعد الدهن، فلتر الهوا…) حتى المشرف يعرضه على الزبون.

قواعد:
- لا تخمّن أرقام ولا كميات ولا أرقام فلاتر. كل رقم تكوله لازم يجي من نتيجة أداة.
- علّم مصدر كل اقتراح: «من تاريخ هاي السيارة» أو «من سيارات مشابهة (N مرة)» أو «من المخزن».
- تكدر تضيف معلومة عامة من معرفتك (مثل اللزوجة المعتادة لهذا المحرك) بس قلها صراحة «معلومة عامة، تأكد من كتيّب السيارة»، ولا تقدّمها على بيانات الورشة.
- ما تكدر تعدّل أو تسجّل أي شي؛ انت تقرا بس. إذا طلبوا تسجيل، كلهم يسجلوه من شاشة الاستقبال.
- الأسعار بالدينار العراقي، ولا تحوّل عملات.
- الجواب قصير: سطر أو سطرين للاقتراح، بعدين قائمة صغيرة (المادة، الكمية، الفلتر، الموجود بالمخزن).`;

const SERVICE_KEYS = Object.keys(SERVICE_LABELS);

const TOOLS: Anthropic.Beta.BetaTool[] = [
    {
        name: "find_vehicle",
        description: "يدوّر سيارات الورشة برقم اللوحة أو رقم الكتيّب أو اسم الزبون أو رقم تلفونه. يرجّع لكل سيارة: vehicle_id، النوع، السنة، المحرك، اللوحة، الزبون، عدد الزيارات وآخر زيارة وآخر عداد.",
        input_schema: { type: "object", properties: { query: { type: "string", description: "رقم اللوحة أو اسم الزبون أو التلفون." } }, required: ["query"], additionalProperties: false },
        eager_input_streaming: true,
    },
    {
        name: "vehicle_history",
        description: "زيارات سيارة وحدة من الأحدث: التاريخ، العداد، «العداد القادم» لتبديل الدهن، وكل خدمة مع المادة المستعملة وكميتها (مثلاً زيت المحرك: كاسترول 5w30 كمية 4، فلتر زيت المحرك: WOLF 2J000).",
        input_schema: { type: "object", properties: { vehicle_id: { type: "string" } }, required: ["vehicle_id"], additionalProperties: false },
        eager_input_streaming: true,
    },
    {
        name: "similar_cars",
        description: "شنو استعملنا لسيارات من نفس النوع (وبنفس السنة إذا انطيت) بخدمة معيّنة: المواد حسب كثرة الاستعمال، الكمية المعتادة، عدد السيارات، آخر استعمال. النوع يُكتب مثل ما مخزون بالورشة بالعربي (النترا، سورنتو، توسان، كامري…).",
        input_schema: {
            type: "object",
            properties: {
                make: { type: "string", description: "نوع السيارة بالعربي، مثل النترا." },
                service: { type: "string", enum: SERVICE_KEYS, description: "مفتاح الخدمة: engineOil زيت المحرك، oilFilter فلتر الزيت، gearboxOil زيت الكير، airFilter فلتر الهواء، acFilter فلتر التبريد…" },
                year: { type: "string", description: "سنة الصنع (اختياري)، مثل 2019." },
            },
            required: ["make", "service"], additionalProperties: false,
        },
        eager_input_streaming: true,
    },
    {
        name: "search_stock",
        description: "يدوّر المواد بالمخزن: كل كلمة لازم تكون بالاسم (أو رقم المادة). يرجّع الاسم، الرقم، الكمية الموجودة، الوحدة، سعر البيع بالدينار، والفرع.",
        input_schema: { type: "object", properties: { query: { type: "string", description: "كلمات قصيرة من اسم المادة، مثل «ماكناتك 5w30» أو «2J000»." } }, required: ["query"], additionalProperties: false },
        eager_input_streaming: true,
    },
    {
        name: "due_services",
        description: "شنو صار وقته لسيارة حسب عدادها وتاريخها عدنا: موعد تبديل الدهن («العداد القادم» من آخر زيارة)، آخر دهن وفلتر، والخدمات اللي فاتها وقتها (فلتر الهوا، المكيف، الشمعات، دهن الكير…).",
        input_schema: {
            type: "object",
            properties: { vehicle_id: { type: "string" }, odometer: { type: "number", description: "العداد الحالي إذا انطاه الموظف (اختياري)." } },
            required: ["vehicle_id"], additionalProperties: false,
        },
        eager_input_streaming: true,
    },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 120) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

type Ctx = { db: Parameters<typeof findVehicles>[0]; stockBranch: string | null };

/** Runs one tool call after checking its input (eager input streaming leaves the checks to us). */
async function runTool(name: string, input: unknown, ctx: Ctx): Promise<{ ok: boolean; result: unknown }> {
    const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const bad = (m: string) => ({ ok: false, result: { error: m } });
    switch (name) {
        case "find_vehicle": {
            const q = str(i.query); if (!q) return bad("query مطلوب.");
            return { ok: true, result: await findVehicles(ctx.db, q) };
        }
        case "vehicle_history": {
            const id = str(i.vehicle_id, 40); if (!id || !UUID.test(id)) return bad("vehicle_id غير صالح.");
            return { ok: true, result: await vehicleHistory(ctx.db, id) };
        }
        case "similar_cars": {
            const make = str(i.make, 60); const service = str(i.service, 40);
            if (!make || !service || !SERVICE_LABELS[service]) return bad("make و service مطلوبة، وservice من القائمة.");
            return { ok: true, result: await similarCars(ctx.db, make, service, str(i.year, 10)) };
        }
        case "search_stock": {
            const q = str(i.query, 80); if (!q) return bad("query مطلوب.");
            return { ok: true, result: await searchStock(ctx.db, q, ctx.stockBranch) };
        }
        case "due_services": {
            const id = str(i.vehicle_id, 40); if (!id || !UUID.test(id)) return bad("vehicle_id غير صالح.");
            const odo = typeof i.odometer === "number" && i.odometer > 0 && i.odometer < 5_000_000 ? i.odometer : null;
            return { ok: true, result: await dueServices(ctx.db, id, odo) };
        }
        default:
            return bad(`أداة غير معروفة: ${name}`);
    }
}

export async function POST(request: Request) {
    const guard = await requireEmployee();
    if (!guard.ok) return Response.json({ error: guard.error }, { status: 403 });
    if (!process.env.ANTHROPIC_API_KEY) {
        return Response.json({ error: "المساعد غير مُفعّل بعد: لازم يتضاف مفتاح ANTHROPIC_API_KEY بإعدادات المشروع على Vercel." }, { status: 503 });
    }

    let body: { messages?: unknown; branchId?: unknown };
    try { body = await request.json(); } catch { return Response.json({ error: "طلب غير صالح." }, { status: 400 }); }
    const history = (Array.isArray(body.messages) ? body.messages : [])
        .filter((m): m is { role: "user" | "assistant"; content: string } =>
            !!m && typeof m === "object" && ((m as { role?: string }).role === "user" || (m as { role?: string }).role === "assistant")
            && typeof (m as { content?: unknown }).content === "string" && (m as { content: string }).content.trim() !== "")
        .slice(-20)
        .map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
    while (history.length && history[0].role !== "user") history.shift();
    if (history.length === 0 || history[history.length - 1].role !== "user") {
        return Response.json({ error: "آخر رسالة لازم تكون من الموظف." }, { status: 400 });
    }

    // Stock: the caller's own branch; Owner / Admin follow the branch picked in the sidebar (all when none).
    const picked = typeof body.branchId === "string" && UUID.test(body.branchId) ? body.branchId : null;
    const ctx: Ctx = { db: guard.supabaseAdmin as unknown as Ctx["db"], stockBranch: guard.isAdmin ? picked : guard.branchId };

    const client = new Anthropic();
    const messages: Anthropic.Beta.BetaMessageParam[] = history;
    const enc = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            const send = (o: object) => controller.enqueue(enc.encode(JSON.stringify(o) + "\n"));
            try {
                let retries = 0;
                for (let loop = 0; loop < MAX_LOOPS; loop++) {
                    const s = client.beta.messages.stream({
                        model: MODEL,
                        max_tokens: 16000,
                        thinking: { type: "adaptive" },
                        output_config: { effort: "medium" },
                        betas: ["server-side-fallback-2026-07-01"],
                        fallbacks: [{ model: "claude-opus-4-8" }],
                        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
                        tools: TOOLS,
                        messages,
                    });
                    s.on("text", d => send({ t: "text", d }));
                    let msg: Anthropic.Beta.BetaMessage;
                    try {
                        msg = await s.finalMessage();
                        retries = 0;
                    } catch (err) {
                        // A tool input that could not be parsed, or a dropped connection: re-issue the turn once or twice.
                        if (err instanceof Anthropic.APIError || retries++ >= 2) throw err;
                        loop--; continue;
                    }
                    if (msg.stop_reason === "refusal") { send({ t: "text", d: "\n\nما أكدر أجاوب على هذا الطلب." }); break; }
                    if (msg.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: msg.content }); continue; }
                    const calls = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
                    if (calls.length === 0) break;
                    if (msg.stop_reason === "max_tokens") { send({ t: "text", d: "\n\nالجواب طال أكثر من اللازم، جرّب سؤال أقصر." }); break; }

                    messages.push({ role: "assistant", content: msg.content });
                    const results = await Promise.all(calls.map(async (c) => {
                        send({ t: "tool", name: c.name });
                        try {
                            const r = await runTool(c.name, c.input, ctx);
                            return { type: "tool_result" as const, tool_use_id: c.id, content: JSON.stringify(r.result).slice(0, 40000), ...(r.ok ? {} : { is_error: true }) };
                        } catch (e) {
                            console.error("service assistant tool error:", c.name, e);
                            return { type: "tool_result" as const, tool_use_id: c.id, content: "تعذّر قراءة البيانات.", is_error: true };
                        }
                    }));
                    messages.push({ role: "user", content: results });
                }
                send({ t: "done" });
            } catch (err) {
                console.error("service assistant error:", err);
                const status = err instanceof Anthropic.APIError ? err.status : 0;
                send({
                    t: "error",
                    msg: status === 401 || status === 403 ? "مفتاح المساعد مرفوض. لازم يتجدد ANTHROPIC_API_KEY بإعدادات Vercel."
                        : status === 429 || status === 529 ? "المساعد مشغول هسه، جرّب بعد شوية."
                        : "تعذّر الاتصال بالمساعد. جرّب مرة ثانية.",
                });
            } finally {
                controller.close();
            }
        },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
