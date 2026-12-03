"use client";

// البحث العام (Ctrl+K or «/»): pages of the menu, work orders by number / customer / phone / plate,
// and customers. Reads only what the signed-in account may read (the database rules decide),
// within the branch picked in the sidebar — the window says which, and an owner can widen it to
// every branch. An exact order number is looked up in every branch and listed first, with its
// branch, so «10836» finds the order even from another branch instead of a phone that contains it.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { Search, X, Loader2, FileText, User, CornerDownLeft } from "lucide-react";

export type SearchPage = { href: string; label: string; icon: React.ReactNode };
type Hit = { key: string; kind: "page" | "order" | "customer"; title: string; sub?: string; href: string; icon?: React.ReactNode };

const toLatin = (s: string) => s.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
// Characters that would break the PostgREST filter grammar.
const clean = (s: string) => s.replace(/[%,()*\\:"']/g, " ").replace(/\s+/g, " ").trim();
const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? x[0] ?? null : x ?? null);

type OrderRow = { id: string; report_number: number | null; order_type: string | null; created_at: string; selected_services: unknown; vehicles: unknown; branches?: unknown };
function orderHit(o: OrderRow, branchLabel?: string): Hit {
    const v = one(o.vehicles as { make?: string; model?: string; plate_number?: string; clients?: unknown } | null);
    const c = one(v?.clients as { name?: string; phone?: string } | null);
    const sale = o.order_type === "sale" ? one<Record<string, string>>(o.selected_services as Record<string, string> | null) : null;
    const name = c?.name || sale?.customerName || "بدون اسم";
    const car = [v?.make, v?.model].filter(Boolean).join(" ");
    const d = new Date(o.created_at);
    const date = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
    return { key: `o-${o.id}`, kind: "order", title: `#${o.report_number ?? "—"} — ${name}`, sub: [branchLabel, car, v?.plate_number, date].filter(Boolean).join(" • "), href: `/reception?open=${o.id}` };
}

export default function GlobalSearch({ open, onClose, pages, canOrders, canCustomers, branchName, canAllBranches }: {
    open: boolean; onClose: () => void; pages: SearchPage[]; canOrders: boolean; canCustomers: boolean;
    /** The branch picked in the sidebar (empty = all branches). */
    branchName?: string;
    /** Owner/Admin: may widen the search to every branch. */
    canAllBranches?: boolean;
}) {
    const router = useRouter();
    const { employeeBranchId } = useAuth();
    const [everyBranch, setEveryBranch] = useState(false);
    const scopeBranch = everyBranch ? null : employeeBranchId;
    const [q, setQ] = useState("");
    const [found, setFound] = useState<{ term: string; hits: Hit[] }>({ term: "", hits: [] });
    const [active, setActive] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 30); }, [open]);

    const term = clean(q);
    useEffect(() => {
        if (!open || term.length < 2 || (!canOrders && !canCustomers)) return;
        let cancelled = false;
        const t = setTimeout(async () => {
            const latin = toLatin(term);
            const digits = latin.replace(/\D/g, "");
            const like = `%${term}%`;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST builder types differ per select
            const branch = (x: any) => (scopeBranch ? x.eq("branch_id", scopeBranch) : x);
            const sel = "id, report_number, order_type, created_at, selected_services, vehicles!inner (make, model, plate_number, clients!inner (name, phone))";
            const runs: PromiseLike<Hit[]>[] = [];
            if (canOrders) {
                // Exact order number: every branch the account may read, first in the list.
                if (/^#?\d+$/.test(latin)) runs.push(supabase.from("inspection_reports").select("id, report_number, order_type, created_at, selected_services, branch_id, branches (name), vehicles (make, model, plate_number, clients (name, phone))")
                    .eq("report_number", parseInt(digits, 10)).limit(3).then((r: { data: unknown }) => ((r.data || []) as (OrderRow & { branch_id?: string })[])
                        .map(o => orderHit(o, o.branch_id && o.branch_id !== scopeBranch ? `فرع ${String(one(o.branches as { name?: string } | null)?.name || "آخر").replace(/^فرع\s+/, "")}` : undefined))));
                runs.push(branch(supabase.from("inspection_reports").select(sel))
                    .or(`name.ilike.${like}${digits.length >= 4 ? `,phone.ilike.%${digits}%` : ""}`, { referencedTable: "vehicles.clients" })
                    .order("created_at", { ascending: false }).limit(5).then((r: { data: unknown }) => ((r.data || []) as OrderRow[]).map(o => orderHit(o))));
                runs.push(branch(supabase.from("inspection_reports").select(sel))
                    .or(`plate_number.ilike.${like},make.ilike.${like},model.ilike.${like}`, { referencedTable: "vehicles" })
                    .order("created_at", { ascending: false }).limit(5).then((r: { data: unknown }) => ((r.data || []) as OrderRow[]).map(o => orderHit(o))));
                // Direct sales have no car: their customer is kept on the order itself.
                runs.push(branch(supabase.from("inspection_reports").select("id, report_number, order_type, created_at, selected_services, vehicles (make, model, plate_number, clients (name, phone))"))
                    .eq("order_type", "sale")
                    .or(`selected_services->0->>customerName.ilike.${like}${digits.length >= 4 ? `,selected_services->0->>customerPhone.ilike.%${digits}%` : ""}`)
                    .order("created_at", { ascending: false }).limit(5).then((r: { data: unknown }) => ((r.data || []) as OrderRow[]).map(o => orderHit(o))));
            }
            if (canCustomers) {
                runs.push(supabase.from("clients").select("id, name, phone")
                    .or(`name.ilike.${like}${digits.length >= 4 ? `,phone.ilike.%${digits}%` : ""}`).limit(5)
                    .then(r => ((r.data || []) as { id: string; name: string; phone: string }[]).map(c => ({
                        key: `c-${c.id}`, kind: "customer" as const, title: c.name, sub: c.phone, href: `/customers?q=${encodeURIComponent(c.phone || c.name)}`,
                    }))));
            }
            const lists = await Promise.all(runs.map(p => Promise.resolve(p).catch(() => [] as Hit[])));
            if (cancelled) return;
            const seen = new Set<string>();
            setFound({ term: `${term}|${scopeBranch || ""}`, hits: lists.flat().filter(h => !seen.has(h.key) && !!seen.add(h.key)) });
        }, 250);
        return () => { cancelled = true; clearTimeout(t); };
    }, [open, term, canOrders, canCustomers, scopeBranch]);

    const norm = term.toLowerCase();
    const pageHits: Hit[] = pages.filter(p => !norm || p.label.toLowerCase().includes(norm))
        .slice(0, norm ? 5 : 8).map(p => ({ key: `p-${p.href}`, kind: "page", title: p.label, href: p.href, icon: p.icon }));
    // The results belong to the term AND the scope they were searched in.
    const scopeKey = `${term}|${scopeBranch || ""}`;
    const dataHits = term.length >= 2 && found.term === scopeKey ? found.hits : [];
    const loading = term.length >= 2 && (canOrders || canCustomers) && found.term !== scopeKey;
    const all = [...pageHits, ...dataHits];
    const sel = Math.min(active, Math.max(0, all.length - 1));

    const go = (h: Hit) => { onClose(); setQ(""); router.push(h.href); };
    const close = () => { onClose(); setQ(""); };

    if (!open) return null;
    const section = (title: string, hits: Hit[]) => hits.length > 0 && (
        <div className="py-1">
            <p className="px-4 pt-2 pb-1 text-[11px] font-bold text-muted-foreground">{title}</p>
            {hits.map(h => {
                const i = all.indexOf(h);
                return (
                    <button key={h.key} onClick={() => go(h)} onMouseEnter={() => setActive(i)}
                        className={`w-full text-right px-4 py-2.5 flex items-center gap-3 ${i === sel ? "bg-rose-500/10" : ""}`}>
                        <span className="w-8 h-8 rounded-lg bg-muted flex items-center justify-center text-muted-foreground shrink-0">
                            {h.icon || (h.kind === "order" ? <FileText size={16} /> : <User size={16} />)}
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="block font-bold text-sm truncate">{h.title}</span>
                            {h.sub && <span className="block text-xs text-muted-foreground truncate" dir="auto">{h.sub}</span>}
                        </span>
                        {i === sel && <CornerDownLeft size={14} className="text-muted-foreground shrink-0" />}
                    </button>
                );
            })}
        </div>
    );

    return (
        <div className="fixed inset-0 z-[300] bg-black/60 backdrop-blur-sm flex items-start justify-center p-3 pt-[10vh] print:hidden font-ibm" dir="rtl" onClick={close}>
            <div className="w-full max-w-xl bg-background border border-border rounded-2xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
                <div className="flex items-center gap-3 px-4 border-b border-border">
                    <Search size={18} className="text-muted-foreground shrink-0" />
                    <input ref={inputRef} value={q} onChange={e => { setQ(e.target.value); setActive(0); }}
                        onKeyDown={e => {
                            if (e.key === "Escape") { e.preventDefault(); close(); }
                            else if (e.key === "ArrowDown") { e.preventDefault(); setActive(Math.min(sel + 1, all.length - 1)); }
                            else if (e.key === "ArrowUp") { e.preventDefault(); setActive(Math.max(sel - 1, 0)); }
                            else if (e.key === "Enter" && all[sel]) { e.preventDefault(); go(all[sel]); }
                        }}
                        placeholder={canOrders ? "رقم أمر، اسم زبون، هاتف، لوحة، أو اسم صفحة" : "اسم صفحة"}
                        className="flex-1 h-14 bg-transparent outline-none text-base" />
                    {loading && <Loader2 size={16} className="animate-spin text-muted-foreground" />}
                    <button onClick={close} aria-label="إغلاق" className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"><X size={18} /></button>
                </div>
                {(canOrders || canCustomers) && (
                    <div className="px-4 py-1.5 border-b border-border text-[11px] text-muted-foreground flex items-center justify-between gap-2">
                        <span>يبحث في: <b className="text-foreground">{scopeBranch ? (branchName || "فرعك") : "كل الفروع"}</b>{scopeBranch ? " — رقم الأمر يُبحث في كل الفروع" : ""}</span>
                        {canAllBranches && employeeBranchId && (
                            <button type="button" onClick={() => setEveryBranch(v => !v)} className="px-2 py-0.5 rounded-md border border-border hover:bg-muted font-bold">
                                {everyBranch ? `${branchName || "الفرع المختار"} فقط` : "كل الفروع"}
                            </button>
                        )}
                    </div>
                )}
                <div className="max-h-[60vh] overflow-y-auto">
                    {section("الصفحات", pageHits)}
                    {section("أوامر العمل", dataHits.filter(h => h.kind === "order"))}
                    {section("العملاء", dataHits.filter(h => h.kind === "customer"))}
                    {all.length === 0 && !loading && <p className="p-6 text-center text-sm text-muted-foreground">لا توجد نتائج.</p>}
                </div>
                <div className="px-4 py-2 border-t border-border text-[11px] text-muted-foreground flex gap-4">
                    <span><kbd className="font-sans">↑↓</kbd> تنقّل</span><span><kbd className="font-sans">Enter</kbd> فتح</span><span><kbd className="font-sans">Esc</kbd> إغلاق</span>
                </div>
            </div>
        </div>
    );
}
