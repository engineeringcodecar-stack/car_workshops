"use client";

// «المستشار الذكي» on the home page (in place of «يحتاج انتباهك») and on /advisor.
// - Ask: the supervisor writes a car and model, or any question about stock and sales; the answer
//   comes from the workshop's own records (src/app/api/advisor/route.ts).
// - Yard: extra services and products for the cars in the workshop now, by the day's goals and the
//   stagnant stock. Loaded once when the page opens (the server keeps it 10 minutes), «تحديث» asks again.
// - The announcements (التبليغات) that the old card showed stay on top, with «تبليغ جديد» for Owner/Admin.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Sparkles, Send, Loader2, RefreshCw, Target, PackageX, CalendarClock, Lightbulb, Megaphone, Car, Maximize2 } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { useBranchFilter } from "@/lib/useBranchFilter";
import AnnouncementList, { useMyAnnouncements } from "@/components/announcements/AnnouncementList";
import AnnouncementDialog from "@/components/announcements/AnnouncementDialog";

type Msg = { role: "user" | "assistant"; content: string };
type Suggestion = { report_number: number | null; car: string; bay: string | null; kind: string; title: string; reason: string };
type Yard = { summary: string; suggestions: Suggestion[]; generatedAt: string };

const KIND: Record<string, { label: string; icon: React.ReactNode; tone: string }> = {
    goal: { label: "هدف اليوم", icon: <Target size={14} />, tone: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" },
    stagnant: { label: "مخزن راكد", icon: <PackageX size={14} />, tone: "bg-amber-500/10 text-amber-400 border-amber-500/30" },
    due: { label: "مستحقة", icon: <CalendarClock size={14} />, tone: "bg-blue-500/10 text-blue-400 border-blue-500/30" },
    other: { label: "اقتراح", icon: <Lightbulb size={14} />, tone: "bg-muted text-muted-foreground border-border" },
};

const EXAMPLES = ["توسان 2019 2.0", "النترا 2017 1.6", "شنو الزيوت الراكدة عدنا؟", "سورنتو 2020 شنو يحتاج فلاتر؟"];

async function post(body: unknown): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
    try {
        const r = await fetch("/api/advisor", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) return { ok: false, error: data?.error || "تعذّر الاتصال بالمستشار." };
        return { ok: true, data };
    } catch {
        return { ok: false, error: "تعذّر الاتصال بالمستشار. تأكد من الإنترنت." };
    }
}

export default function AdvisorCard({ variant = "card" }: { variant?: "card" | "page" }) {
    const { employeeRole } = useAuth();
    const [selectedBranchId] = useBranchFilter();
    const isBranchAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const branchId = isBranchAdmin ? (selectedBranchId || null) : undefined; // the server pins non-admins

    // Announcements, kept from «يحتاج انتباهك».
    const anns = useMyAnnouncements(!!employeeRole, 0);
    const [creating, setCreating] = useState(false);

    // Chat
    const [messages, setMessages] = useState<Msg[]>([]);
    const [input, setInput] = useState("");
    const [asking, setAsking] = useState(false);
    const [askError, setAskError] = useState<string | null>(null);
    const chatEnd = useRef<HTMLDivElement | null>(null);

    // Yard suggestions
    const [yard, setYard] = useState<Yard | null>(null);
    const [yardLoading, setYardLoading] = useState(false);
    const [yardError, setYardError] = useState<string | null>(null);

    const loadYard = useCallback(async (refresh = false) => {
        setYardLoading(true);
        setYardError(null);
        const r = await post({ mode: "yard", branchId, refresh });
        if (r.ok) setYard(r.data as unknown as Yard);
        else setYardError(r.error);
        setYardLoading(false);
    }, [branchId]);

    useEffect(() => {
        if (!employeeRole) return;
        void Promise.resolve().then(() => loadYard(false));
    }, [employeeRole, loadYard]);

    useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [messages, asking]);

    const ask = async (text?: string) => {
        const q = (text ?? input).trim();
        if (!q || asking) return;
        const next: Msg[] = [...messages, { role: "user", content: q }];
        setMessages(next);
        setInput("");
        setAsking(true);
        setAskError(null);
        const r = await post({ mode: "chat", messages: next, branchId });
        if (r.ok) setMessages([...next, { role: "assistant", content: String(r.data.reply || "") }]);
        else setAskError(r.error);
        setAsking(false);
    };

    const isPage = variant === "page";
    const time = yard ? new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { timeStyle: "short", timeZone: "Asia/Baghdad" }).format(new Date(yard.generatedAt)) : "";

    return (
        <div className={`glass-card rounded-2xl border border-border p-5 space-y-4 ${isPage ? "min-h-[80vh]" : ""}`} dir="rtl">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-lg flex items-center gap-2">
                    <Sparkles size={20} className="text-violet-400" />
                    المستشار الذكي
                    <span className="text-xs font-normal text-muted-foreground hidden sm:inline">يقترح من سجل الورشة والمخزن والأهداف</span>
                </h2>
                <div className="flex items-center gap-2">
                    {isBranchAdmin && (
                        <button type="button" onClick={() => setCreating(true)}
                            className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shrink-0">
                            <Megaphone size={14} /> تبليغ جديد
                        </button>
                    )}
                    {!isPage && (
                        <Link href="/advisor" className="p-2 rounded-xl hover:bg-muted text-muted-foreground" title="فتح المستشار بصفحة كاملة">
                            <Maximize2 size={16} />
                        </Link>
                    )}
                </div>
            </div>

            {anns.list.length > 0 && <AnnouncementList list={anns.list} onChanged={anns.reload} />}

            <div className={`grid gap-4 ${isPage ? "lg:grid-cols-5" : "lg:grid-cols-2"}`}>
                {/* Ask */}
                <section className={`flex flex-col rounded-xl border border-border bg-background/40 ${isPage ? "lg:col-span-3 min-h-[60vh]" : "min-h-[18rem]"}`}>
                    <div className={`flex-1 overflow-y-auto p-3 space-y-3 ${isPage ? "max-h-[65vh]" : "max-h-80"}`}>
                        {messages.length === 0 && !asking && (
                            <div className="text-sm text-muted-foreground space-y-3">
                                <p>اكتب السيارة والموديل وأگلك شنو الزيت والكمية والفلاتر اللي انحطت لنفس السيارات بالورشة، وشنو متوفر بالمخزن، أو اسأل عن المخزن والمبيعات.</p>
                                <div className="flex flex-wrap gap-2">
                                    {EXAMPLES.map(e => (
                                        <button key={e} type="button" onClick={() => ask(e)}
                                            className="px-3 py-1.5 rounded-lg bg-muted hover:bg-violet-500/15 hover:text-violet-300 text-xs font-bold transition-colors">
                                            {e}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        {messages.map((m, i) => (
                            <div key={i} className={`flex ${m.role === "user" ? "justify-start" : "justify-end"}`}>
                                <div className={`max-w-[90%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap leading-relaxed ${
                                    m.role === "user" ? "bg-violet-600 text-white" : "bg-muted text-foreground"}`}>
                                    {m.content}
                                </div>
                            </div>
                        ))}
                        {asking && (
                            <div className="flex justify-end">
                                <div className="rounded-2xl px-3 py-2 text-sm bg-muted text-muted-foreground flex items-center gap-2">
                                    <Loader2 size={14} className="animate-spin" /> يدور بسجل الورشة والمخزن...
                                </div>
                            </div>
                        )}
                        {askError && <p className="text-sm text-rose-400">{askError}</p>}
                        <div ref={chatEnd} />
                    </div>
                    <form onSubmit={e => { e.preventDefault(); void ask(); }} className="flex gap-2 p-3 border-t border-border">
                        <input value={input} onChange={e => setInput(e.target.value)} disabled={asking}
                            placeholder="مثلاً: توسان 2019 2.0"
                            className="input-field flex-1 min-w-0" />
                        <button type="submit" disabled={asking || !input.trim()}
                            className="px-4 rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white flex items-center gap-1.5 font-bold text-sm">
                            {asking ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} className="rotate-180" />}
                            اسأل
                        </button>
                    </form>
                </section>

                {/* Yard suggestions */}
                <section className={`flex flex-col rounded-xl border border-border bg-background/40 ${isPage ? "lg:col-span-2" : ""}`}>
                    <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
                        <h3 className="font-bold text-sm flex items-center gap-2"><Car size={16} className="text-blue-400" /> اقتراحات لسيارات الساحة</h3>
                        <button type="button" onClick={() => loadYard(true)} disabled={yardLoading}
                            className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 disabled:opacity-50" title="تحديث الاقتراحات">
                            <RefreshCw size={14} className={yardLoading ? "animate-spin" : ""} /> {time ? `آخر تحديث ${time}` : "تحديث"}
                        </button>
                    </div>
                    <div className={`flex-1 overflow-y-auto p-3 space-y-2 ${isPage ? "max-h-[65vh]" : "max-h-80"}`}>
                        {yardLoading && !yard && (
                            <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> يحلل السيارات بالساحة والأهداف والمخزن...</p>
                        )}
                        {yardError && <p className="text-sm text-rose-400">{yardError}</p>}
                        {yard && (
                            <>
                                {yard.summary && <p className="text-sm font-bold text-foreground bg-violet-500/10 border border-violet-500/20 rounded-xl p-3">{yard.summary}</p>}
                                {yard.suggestions.length === 0 && <p className="text-sm text-muted-foreground">ماكو اقتراحات هسه.</p>}
                                {yard.suggestions.map((s, i) => {
                                    const k = KIND[s.kind] || KIND.other;
                                    return (
                                        <div key={i} className="rounded-xl border border-border p-3 space-y-1.5">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="font-bold text-sm truncate">
                                                    {s.car}{s.bay ? ` · ${s.bay}` : ""}{s.report_number ? <span className="text-muted-foreground font-mono"> #{s.report_number}</span> : null}
                                                </span>
                                                <span className={`text-[11px] px-2 py-0.5 rounded-lg border flex items-center gap-1 shrink-0 ${k.tone}`}>{k.icon}{k.label}</span>
                                            </div>
                                            <p className="text-sm font-bold text-violet-300">{s.title}</p>
                                            <p className="text-xs text-muted-foreground">{s.reason}</p>
                                        </div>
                                    );
                                })}
                            </>
                        )}
                    </div>
                </section>
            </div>

            {isBranchAdmin && <AnnouncementDialog open={creating} onClose={() => setCreating(false)} onSaved={anns.reload} />}
        </div>
    );
}
