"use client";

// «طلب البضاعة» (owner, 2026-12-21; spec «فكرة تبويب طلب البضاعة»). Owner/Admin only, like «الملخص المخزني».
// Step 1 is «بلا مورد»: a purchase order is grouped by the company set on the item (inventory.supplier), so an item that
// sold with no company (or the placeholder «شركة 1»), or whose same-named items in the branches carry different
// companies, is reviewed here first. The company chosen is saved on the item itself (all its branches by default), so
// the summary and the reports gain too; an item that is not bought is left out of orders for good. Nothing is deleted.
// Data: inventory_order_review / inventory_set_supplier / inventory_set_order_excluded (20261268).

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Ban, Check, ChevronDown, ChevronRight, FileSpreadsheet, FileText, Info, Loader2, MessageCircle, Plus, RefreshCw, Search, X } from "lucide-react";
import { matchesWords, searchWords } from "@/lib/textMatch";
import { supabase } from "@/lib/supabase";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { branchLabel } from "@/lib/branchLabel";
import { exportXlsx, Pills } from "./summary/shared";
import { NameSelect, useNameLists } from "./NamePicker";

type Branch = { id: string; name: string };
type ReviewItem = { id: string; branch_id: string; supplier: string | null; quantity: number | null; unit: string | null; sales: number };
type PoRow = { inventory_id: string; name: string; supplier: string | null; unit: string; needs: Record<string, number>; buyer_sales: number;
    total: number; with_margin: number; buyer_stock: number; order: number; manual?: boolean };
type PoReview = { id: string; name: string; branch_id: string; unit: string; need: number; reason: "twins" | "unit" | "no_buyer" };
type Po = { buyer: string; branches: string[]; margin: number; period_from: string; period_to: string; rows: PoRow[]; review: PoReview[]; notes: Record<string, string> };
const REVIEW_LABEL: Record<PoReview["reason"], string> = {
    no_buyer: "الكراج ما عنده مادة بنفس الاسم", unit: "وحدة الفرع ما موجودة بمادة الكراج", twins: "مادتين بنفس الاسم بنفس الفرع" };
type NeedLine = { branch_id: string; target_inventory_id: string; name: string; unit: string; supplier: string | null; sold: number; stock: number; ordered: number; need: number;
    garage_stock: number | null; garage_has: boolean };
type ReviewRow = { key: string; reason: "no_supplier" | "conflict"; name: string; group: string | null; sales: number; lines: number; last_sold_at: string | null; items: ReviewItem[] };

// The review is split by the kind of item so each kind is fixed together (the spec's «التقسيم حسب السبب»).
const KINDS: { key: string; label: string; test: (n: string) => boolean }[] = [
    { key: "service", label: "خدمات وأجور", test: n => /اجور|أجور|ميزانية|موازنة|غسل|خدمة|فحص|تبديل|تصليح|عمل /.test(n) },
    { key: "tyre", label: "إطارات", test: n => /اطار|إطار|تاير/.test(n) },
    { key: "filter", label: "فلاتر", test: n => /فلتر/.test(n) },
    { key: "battery", label: "بطاريات", test: n => /بطارية|بطاريه/.test(n) },
    { key: "plug", label: "بلكات", test: n => /بلك/.test(n) },
];
const kindOf = (name: string) => KINDS.find(k => k.test(name))?.key ?? "other";
const fmt = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const DAYS = [30, 60, 90] as const;

export function PurchaseOrders({ branches }: { branches: Branch[] }) {
    const [days, setDays] = useState<number>(30);
    const [view, setView] = useState<"companies" | "branches" | "review" | "no_supplier" | "conflict">("companies");
    const branchName = useCallback((id: string) => branchLabel(branches.find(b => b.id === id)?.name || "—"), [branches]);
    // «بلا مورد» / «شركة تختلف بين الأفرع»
    const [rows, setRows] = useState<ReviewRow[] | null>(null);
    const [kind, setKind] = useState("all");
    const names = useNameLists([]);
    // «من الشركات»
    const buyerId = useMemo(() => branches.find(b => b.name.includes("الكراج"))?.id || "", [branches]);
    // The branches the garage supplies; «فرع قطع الغيار» orders on its own (owner, 2026-12-21).
    const others = useMemo(() => branches.filter(b => b.id !== buyerId && !b.name.includes("قطع الغيار")), [branches, buyerId]);
    const [picked, setPicked] = useState<string[] | null>(null);
    const chosen = picked ?? others.map(b => b.id);
    const [margin, setMargin] = useState("10");
    const [po, setPo] = useState<Po | null>(null);
    const [company, setCompany] = useState<string | null>(null);
    // Items added by hand to «من الشركات» (garage items); they stay through a recalculation until removed (owner, 2026-12-23).
    const [manual, setManual] = useState<PoRow[]>([]);
    const [edits, setEdits] = useState<Record<string, string>>({});
    const [loading, setLoading] = useState(false);
    const [info, setInfo] = useState(false);

    const loadReview = useCallback(async () => {
        setLoading(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_order_review is not in the generated types
        const { data, error } = await (supabase as any).rpc("inventory_order_review", { p_days: days });
        setLoading(false);
        if (error) { showError("تعذّر تحميل المراجعة", error.message); return; }
        setRows(((data as { rows: ReviewRow[] }) || { rows: [] }).rows || []);
    }, [days]);
    const marginNum = Math.max(0, Number(margin) || 0);
    const chosenKey = chosen.join(",");
    const loadPo = useCallback(async () => {
        setLoading(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_purchase_order is not in the generated types
        const { data, error } = await (supabase as any).rpc("inventory_purchase_order", { p_days: days, p_margin: marginNum, p_branches: chosenKey ? chosenKey.split(",") : [], p_buyer: buyerId || null });
        setLoading(false);
        if (error) { showError("تعذّر حساب الطلبيات", error.message); return; }
        setPo(data as Po); setEdits({});
    }, [days, marginNum, chosenKey, buyerId]);
    useEffect(() => {
        const t = setTimeout(() => { if (view === "companies" || view === "review") loadPo(); else if (view !== "branches") loadReview(); }, 0);
        return () => clearTimeout(t);
    }, [view, loadPo, loadReview]);

    const inView = useMemo(() => (rows || []).filter(r => r.reason === view), [rows, view]);
    const counts = useMemo(() => {
        const c: Record<string, number> = { all: inView.length };
        inView.forEach(r => { const k = kindOf(r.name); c[k] = (c[k] || 0) + 1; });
        return c;
    }, [inView]);
    const shown = useMemo(() => inView.filter(r => kind === "all" || kindOf(r.name) === kind), [inView, kind]);
    const drop = (key: string) => setRows(prev => (prev || []).filter(r => r.key !== key));

    const poAll = useMemo(() => (po ? { ...po, rows: [...po.rows, ...manual.filter(m => !po.rows.some(r => r.inventory_id === m.inventory_id))] } : null), [po, manual]);
    const addManual = (it: Item, to: string | null) => {
        if ((poAll?.rows || []).some(r => r.inventory_id === it.target_inventory_id)) { showError("موجودة بالطلبية", `«${it.name}» موجودة، عدّل عددها بالجدول.`); return false; }
        const sup = to ?? (it.supplier || "");
        setManual(prev => [...prev, { inventory_id: it.target_inventory_id, name: it.name, supplier: sup, unit: it.unit, needs: {}, buyer_sales: 0,
            total: 0, with_margin: 0, buyer_stock: it.stock, order: 1, manual: true }]);
        setEdits(prev => ({ ...prev, [it.target_inventory_id]: "1" }));
        if (to === null) setCompany(sup);
        showSuccess("انضافت", `«${it.name}» ← ${sup || "بلا شركة"}`);
        return true;
    };
    const removeManual = (id: string) => setManual(prev => prev.filter(m => m.inventory_id !== id));
    const companies = useMemo(() => {
        const m = new Map<string, number>();
        (poAll?.rows || []).forEach(r => { const k = r.supplier || ""; m.set(k, (m.get(k) || 0) + 1); });
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
    }, [poAll]);
    // No company picked = the cards of every company; a card opens that company's order (owner, 2026-12-23).
    const current = company !== null && companies.some(([c]) => c === company) ? company : null;
    const lines = useMemo(() => (current === null ? [] : (poAll?.rows || []).filter(r => (r.supplier || "") === current)), [poAll, current]);
    const qtyOf = (r: PoRow) => { const e = edits[r.inventory_id]; if (e === undefined) return r.order; const n = Number(e.replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };

    // Two main views and one «مراجعة» group (its three lists as a second row); the explanations sit behind (i).
    const isReview = view === "review" || view === "no_supplier" || view === "conflict";
    const reviewCount = po ? po.review.length : undefined;
    const mainTab = (v: typeof view, label: string, active: boolean, n?: number) => <button type="button" aria-pressed={active} onClick={() => { setView(v); setKind("all"); }}
        className={`px-4 py-2 rounded-xl text-sm font-bold transition-colors ${active ? "bg-rose-600 text-white shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted"}`}>
        {label}{n !== undefined && <span className={`mr-1.5 text-[11px] px-1.5 py-0.5 rounded-md ${active ? "bg-white/20" : "bg-muted"}`}>{n}</span>}</button>;
    const subTab = (v: typeof view, label: string, n?: number) => <button type="button" aria-pressed={view === v} onClick={() => { setView(v); setKind("all"); }}
        className={`px-3 py-1 rounded-lg text-xs font-bold border ${view === v ? "border-rose-500 text-rose-400 bg-rose-500/10" : "border-border text-muted-foreground hover:text-foreground"}`}>
        {label}{n !== undefined && <span className="opacity-80"> {n}</span>}</button>;
    const INFO: Record<string, string> = {
        companies: "الطلبية = (احتياج كل فرع + مبيعات الكراج) × (1 + الهامش) − رصيد الكراج، وتتقرّب للأعلى. احتياج الفرع = مبيعاته − رصيده. كله بتعبئة الكراج الافتراضية، والعدد يتعدّل قبل الطباعة.",
        branches: "طلبية كل فرع من مبيعاته بس: (مبيعات الفرع − رصيده) × (1 + الهامش)، وتتقرّب للأعلى. ما تعتمد على الكراج (رصيده للعلم). كل شركة إلها كارت يطلع PDF أو Excel أو واتساب. ⇄ نقل لشركة ثانية، ✕ حذف من الطلبية، ⊘ استثناء دائم.",
        review: "مواد يحتاجها فرع وما انحسبت بطلبية الكراج لأن الكراج ما عنده نفس الاسم. اربطها بمادة الكراج المقابلة وتنحفظ الربطة، أو «الفرع يشتريها» وتبقى بطلبية الفرع.",
        no_supplier: "مواد انباعت وما إلها شركة (أو «شركة 1»). اختار شركتها وتنحفظ على المادة، أو استثنِها إذا ما تنشترى.",
        conflict: "نفس المادة مسجلة على شركات مختلفة بالأفرع. اختار الشركة الصحيحة وتنحفظ بكل الأفرع.",
    };

    return <div className="space-y-3">
        <div className="glass-card rounded-2xl p-2 space-y-2">
            <div className="flex flex-wrap items-center gap-1">
                {mainTab("companies", "من الشركات", view === "companies", po ? po.rows.length : undefined)}
                {mainTab("branches", "طلبيات الأفرع", view === "branches")}
                {mainTab("review", "مراجعة", isReview, reviewCount)}
                <div className="flex items-center gap-2 ms-auto pe-1">
                    {view !== "branches" && <Pills size="sm" value={days} onChange={(d: number) => setDays(d)} options={DAYS.map(d => ({ v: d, label: `${d} يوم` }))} />}
                    <button type="button" onClick={() => setInfo(v => !v)} aria-pressed={info} title="شلون تنحسب" aria-label="شلون تنحسب"
                        className={`p-2 rounded-xl border ${info ? "border-sky-500 text-sky-400" : "border-border text-muted-foreground"}`}><Info size={15} /></button>
                    {view !== "branches" && <button type="button" onClick={() => (view === "companies" || view === "review" ? loadPo() : loadReview())} className="p-2 rounded-xl border border-border text-muted-foreground hover:text-foreground" title="تحديث" aria-label="تحديث"><RefreshCw size={15} /></button>}
                </div>
            </div>
            {isReview && <div className="flex flex-wrap items-center gap-1.5 px-1 pb-1">
                {subTab("review", "ربط بالكراج", reviewCount)}{subTab("no_supplier", "بلا شركة")}{subTab("conflict", "شركة تختلف بين الأفرع")}
            </div>}
            {info && <p className="text-xs leading-6 text-muted-foreground bg-muted/40 rounded-xl px-3 py-2 mx-1">{INFO[view]}</p>}
            {view === "companies" && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs px-2 pb-1 text-muted-foreground">
                <span className="flex flex-wrap items-center gap-2">احتياج الأفرع:
                    {others.map(b => <label key={b.id} className={`flex items-center gap-1 cursor-pointer px-2 py-1 rounded-lg border ${chosen.includes(b.id) ? "border-rose-500/50 text-foreground" : "border-border"}`}>
                        <input type="checkbox" className="accent-rose-600" checked={chosen.includes(b.id)} onChange={e => setPicked(e.target.checked ? [...chosen, b.id] : chosen.filter(x => x !== b.id))} /> {branchLabel(b.name)}</label>)}</span>
                <label className="flex items-center gap-1.5">الهامش %
                    <input inputMode="decimal" dir="ltr" value={margin} onChange={e => setMargin(e.target.value)} className="input-field w-14 py-0.5 text-xs" /></label>
            </div>}
            {(view === "no_supplier" || view === "conflict") && inView.length > 0 && <div className="px-1 pb-1"><Pills size="sm" scroll label="النوع" value={kind} onChange={setKind}
                options={[{ v: "all", label: "الكل", count: counts.all }, ...KINDS.filter(k => counts[k.key]).map(k => ({ v: k.key, label: k.label, count: counts[k.key] })),
                    ...(counts.other ? [{ v: "other", label: "غيرها", count: counts.other }] : [])]} /></div>}
        </div>

        {view === "companies" && <SalesSource days={days} branches={[...chosen, buyerId]} branchName={branchName} />}
        {view === "branches" ? <BranchOrders branches={branches.filter(b => b.id !== buyerId)} buyerId={buyerId} branchName={branchName} />
        : loading ? <div className="p-10 text-center text-muted-foreground"><Loader2 className="inline animate-spin" /></div>
        : view === "companies" ? (!poAll ? null
            : current === null ? <CompanyGrid companies={companies} po={poAll} qtyOf={qtyOf} branchName={branchName} onOpen={setCompany} />
            : <CompanyOrder company={current} onBack={() => setCompany(null)} lines={lines} po={poAll} branchName={branchName} onRemove={removeManual}
                adder={<ManualAdd buyerId={buyerId} branchName={branchName} onPick={it => addManual(it, current)} />}
                qtyOf={qtyOf} onEdit={(id, v) => setEdits(prev => ({ ...prev, [id]: v }))} onNote={(n) => setPo(prev => prev ? { ...prev, notes: { ...prev.notes, [current]: n } } : prev)}
                onMoved={(id, sup) => { setPo(prev => prev ? { ...prev, rows: prev.rows.map(r => r.inventory_id === id ? { ...r, supplier: sup } : r) } : prev);
                    setManual(prev => prev.map(r => r.inventory_id === id ? { ...r, supplier: sup } : r)); }} />)
        : view === "review" ? (!po || po.review.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> ماكو شي يحتاج مراجعة.</div>
            : <ReviewLinks review={po.review} buyerId={buyerId} branchName={branchName} onChanged={loadPo} />)
        : shown.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> ماكو مواد هنا.</div>
        : <div className="space-y-2">{shown.map(r => <ReviewCard key={r.key} row={r} branchName={branchName} suppliers={names.suppliers} onDone={() => drop(r.key)} />)}</div>}
    </div>;
}

// «من الشركات» opens on a card per company (items, total pieces, note); a card opens its order. All of them can leave
// as one Excel (a sheet per company) or one PDF.
function CompanyGrid({ companies, po, qtyOf, branchName, onOpen }: {
    companies: [string, number][]; po: Po; qtyOf: (r: PoRow) => number; branchName: (id: string) => string; onOpen: (c: string) => void;
}) {
    const [q, setQ] = useState("");
    const words = useMemo(() => searchWords(q), [q]);
    const byCo = useMemo(() => {
        const m = new Map<string, PoRow[]>();
        po.rows.forEach(r => { const k = r.supplier || ""; m.set(k, [...(m.get(k) || []), r]); });
        return m;
    }, [po]);
    const shown = companies.filter(([c]) => matchesWords(words, c || "بلا شركة") || (byCo.get(c) || []).some(r => matchesWords(words, r.name)));
    const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
    const allPdf = () => {
        const date = new Date().toLocaleDateString("en-GB");
        const body = companies.map(([c]) => { const rs = (byCo.get(c) || []).filter(r => qtyOf(r) > 0); return !rs.length ? "" :
            `<section><h2>الى / شركة ${esc(c || "—")}</h2><table><thead><tr><th>ت</th><th>المادة</th><th>العدد المطلوب</th><th>الوحدة</th></tr></thead><tbody>${
                rs.map((r, i) => `<tr><td>${i + 1}</td><td class="n">${esc(r.name)}</td><td>${qtyOf(r).toLocaleString("en-US")}</td><td>${esc(r.unit)}</td></tr>`).join("")}</tbody></table>
            ${po.notes[c] ? `<div class="note"><b>ملاحظة:</b> ${esc(po.notes[c])}</div>` : ""}</section>`; }).join("");
        printHtml(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>طلبيات الشركات ${date}</title><style>
            body{font-family:Tahoma,Arial,sans-serif;margin:28px;color:#000} h1{font-size:18px;margin:0 0 4px} h2{font-size:15px;margin:0 0 8px}
            section{page-break-after:always} section:last-child{page-break-after:auto}
            table{width:100%;border-collapse:collapse;font-size:13px} th,td{border:1px solid #444;padding:6px 8px;text-align:center} th{background:#eee} td.n{text-align:right}
            .note{margin-top:10px;font-size:13px;white-space:pre-wrap} .m{font-size:13px;margin:0 0 16px}</style></head><body>
            <h1>طلبيات الشركات</h1><div class="m">من: ${esc(branchName(po.buyer))} • التاريخ: ${date}</div>${body}</body></html>`);
    };
    const allExcel = () => exportXlsx(companies.map(([c]) => ({ name: c || "بلا شركة",
        rows: (byCo.get(c) || []).filter(r => qtyOf(r) > 0).map((r, i) => ({ "ت": i + 1, "المادة": r.name, "العدد المطلوب": qtyOf(r), "الوحدة": r.unit })) })).filter(x => x.rows.length),
        `طلبيات_الشركات_${new Date().toISOString().slice(0, 10)}`);
    return <div className="space-y-3">
        <div className="glass-card rounded-2xl px-3 py-2.5 flex flex-wrap items-center gap-3">
            <span className="text-sm"><b>{companies.length} شركة</b> <span className="text-muted-foreground text-xs">• {po.rows.length} مادة</span></span>
            <div className="relative w-full md:w-64"><Search size={14} className="absolute top-1/2 -translate-y-1/2 right-2.5 text-muted-foreground" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="دوّر شركة أو مادة" className="input-field w-full py-1.5 pr-8 text-sm" /></div>
            <div className="flex flex-wrap gap-1.5 ms-auto">
                <button type="button" onClick={allPdf} className="px-3 py-2 text-sm rounded-lg font-bold flex items-center gap-1.5 border border-rose-500/50 text-rose-400 hover:bg-rose-500/10"><FileText size={14} /> PDF الكل</button>
                <button type="button" onClick={allExcel} className="px-3 py-2 text-sm rounded-lg font-bold flex items-center gap-1.5 border border-emerald-500/50 text-emerald-400 hover:bg-emerald-500/10"><FileSpreadsheet size={14} /> Excel الكل</button>
            </div>
        </div>
        {shown.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground">{companies.length ? "ماكو شركة بهالاسم." : "ماكو طلبيات بهالفترة."}</div>
        : <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {shown.map(([c, n]) => { const rs = byCo.get(c) || []; return <button type="button" key={c || "—"} onClick={() => onOpen(c)}
                className={`glass-card rounded-2xl p-4 text-right space-y-2 border transition hover:border-rose-500/60 hover:-translate-y-0.5 ${c && c !== "شركة 1" ? "border-border" : "border-amber-500/40"}`}>
                <div className="font-bold text-base truncate">{c || "بلا شركة"}</div>
                <div className="text-sm"><b className="text-xl tabular-nums">{n}</b> <span className="text-muted-foreground text-xs">مادة بالطلبية</span></div>
                <div className="text-xs text-muted-foreground truncate">{rs.slice(0, 3).map(r => r.name).join(" • ")}{rs.length > 3 ? " …" : ""}</div>
                {po.notes[c] && <div className="text-[11px] text-sky-400 truncate">ملاحظة: {po.notes[c]}</div>}
            </button>; })}
        </div>}
    </div>;
}

// «نقل لشركة ثانية»: a small panel under the item, search then one tap on the company moves it.
function MovePicker({ current, names, onPick, onClose }: { current: string; names: { name: string; items: number }[]; onPick: (to: string) => void; onClose: () => void }) {
    const [q, setQ] = useState("");
    const [busy, setBusy] = useState("");
    const words = useMemo(() => searchWords(q), [q]);
    const list = names.filter(x => x.name && x.name !== "شركة 1" && x.name !== current && matchesWords(words, x.name))
        .sort((a, b) => a.name.localeCompare(b.name, "ar"));
    return <div className="mt-2 w-72 rounded-xl border border-border bg-background shadow-lg font-normal overflow-hidden">
        <div className="flex items-center justify-between px-3 py-2 border-b border-border text-xs text-muted-foreground">
            <span>نقل لشركة ثانية{current ? <> • الحالية: <b className="text-foreground">{current}</b></> : null}</span>
            <button type="button" onClick={onClose} className="p-1 rounded-md hover:text-foreground hover:bg-muted" aria-label="إلغاء"><X size={14} /></button>
        </div>
        <div className="p-2 border-b border-border"><div className="relative"><Search size={13} className="absolute top-1/2 -translate-y-1/2 right-2.5 text-muted-foreground" />
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="دوّر الشركة" className="input-field w-full py-1.5 pr-8 text-sm" aria-label="دوّر الشركة" /></div></div>
        <ul className="max-h-60 overflow-y-auto py-1" role="listbox">
            {list.length === 0 ? <li className="px-3 py-2 text-xs text-muted-foreground">ماكو شركة بهالاسم.</li>
            : list.map(x => <li key={x.name}><button type="button" disabled={!!busy} onClick={async () => { setBusy(x.name); await onPick(x.name); setBusy(""); }}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 text-sm text-right hover:bg-muted disabled:opacity-50">
                <span className="truncate flex items-center gap-1.5">{busy === x.name && <Loader2 size={13} className="animate-spin" />}{x.name}</span>
                <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">{x.items} مادة</span></button></li>)}
        </ul>
    </div>;
}

// «+ مادة» in «من الشركات»: search the garage's items (every word) and add one to the order by hand.
function ManualAdd({ buyerId, branchName, onPick }: { buyerId: string; branchName: (id: string) => string; onPick: (it: Item) => boolean }) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState("");
    const [found, setFound] = useState<Item[] | null>(null);
    useEffect(() => {
        const text = q.trim();
        if (!open || text.length < 2 || !buyerId) { const t = setTimeout(() => setFound(null), 0); return () => clearTimeout(t); }
        let live = true;
        const t = setTimeout(async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_branch_item_search is not in the generated types
            const { data, error } = await (supabase as any).rpc("inventory_branch_item_search", { p_branch: buyerId, p_q: text });
            if (!live) return;
            if (error) { showError("تعذّر البحث", error.message); return; }
            setFound((data as Item[]) || []);
        }, 300);
        return () => { live = false; clearTimeout(t); };
    }, [q, open, buyerId]);
    return <div className="flex flex-wrap items-start gap-2">
        <button type="button" onClick={() => { setOpen(v => !v); setQ(""); setFound(null); }} aria-pressed={open}
            className={`px-3 py-1.5 rounded-xl border text-sm font-bold flex items-center gap-1 whitespace-nowrap ${open ? "border-sky-500 text-sky-400" : "border-border"}`}><Plus size={14} /> مادة</button>
        {open && <div className="w-full md:w-[28rem]">
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={`اكتب اسم مادة من مخزن ${branchName(buyerId)}`} className="input-field w-full py-1.5 text-sm" aria-label="أضف مادة يدوياً" />
            {found && <div className="mt-1 w-full max-h-72 overflow-y-auto rounded-xl border border-border bg-background">
                {found.length === 0 ? <div className="p-3 text-xs text-muted-foreground">ماكو مادة بهالاسم.</div>
                : found.map(it => <button type="button" key={it.target_inventory_id} onClick={() => { if (onPick(it)) { setQ(""); setFound(null); setOpen(false); } }}
                    className="w-full text-right px-3 py-2 text-sm hover:bg-muted border-b border-border/40 last:border-0">
                    <div className="font-bold">{it.name}</div>
                    <div className="text-xs text-muted-foreground">{it.supplier || "بلا شركة"} • الرصيد {fmt(it.stock)} {it.unit}</div></button>)}
            </div>}
        </div>}
    </div>;
}

function CompanyOrder({ company, onBack, lines, po, branchName, qtyOf, onEdit, onNote, onMoved, onRemove, adder }: {
    company: string; onBack: () => void; lines: PoRow[]; po: Po; onRemove: (id: string) => void; adder: React.ReactNode;
    branchName: (id: string) => string; qtyOf: (r: PoRow) => number; onEdit: (id: string, v: string) => void; onNote: (n: string) => void;
    onMoved: (id: string, supplier: string) => void;
}) {
    const [note, setNote] = useState(po.notes[company] || "");
    const [noteFor, setNoteFor] = useState(company);
    if (noteFor !== company) { setNoteFor(company); setNote(po.notes[company] || ""); }
    const [savingNote, setSavingNote] = useState(false);
    const [noteOpen, setNoteOpen] = useState(false);
    const cols = po.branches.filter(b => lines.some(l => l.needs[b]));
    const kept = lines.filter(l => qtyOf(l) > 0);
    const saveNote = async () => {
        setSavingNote(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supplier_note_set is not in the generated types
        const { error } = await (supabase as any).rpc("supplier_note_set", { p_name: company, p_note: note });
        setSavingNote(false);
        if (error) { showError("ما انحفظت الملاحظة", error.message); return; }
        onNote(note); showSuccess("انحفظت ملاحظة الشركة", company);
    };
    const print = () => {
        const date = new Date().toLocaleDateString("en-GB");
        const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
        const rowsHtml = kept.map((l, i) => `<tr><td>${i + 1}</td><td class="n">${esc(l.name)}</td><td>${qtyOf(l).toLocaleString("en-US")}</td><td>${esc(l.unit)}</td></tr>`).join("");
        const total = kept.reduce((a, l) => a + qtyOf(l), 0);
        printHtml(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>طلب ${esc(company)}</title><style>
            body{font-family:Tahoma,Arial,sans-serif;margin:28px;color:#000} h1{font-size:18px;margin:0 0 4px} .m{display:flex;justify-content:space-between;font-size:13px;margin:10px 0 16px}
            table{width:100%;border-collapse:collapse;font-size:13px} th,td{border:1px solid #444;padding:6px 8px;text-align:center} th{background:#eee} td.n{text-align:right}
            .note{margin-top:14px;font-size:13px;white-space:pre-wrap} .sig{margin-top:40px;display:flex;justify-content:space-between;font-size:13px}</style></head><body>
            <h1>الى / شركة ${esc(company || "—")}</h1><div>م / تجهيز بضاعة — ${esc(company || "—")}</div>
            <div class="m"><span>من: ${esc(branchName(po.buyer))}</span><span>التاريخ: ${date}</span></div>
            <table><thead><tr><th>ت</th><th>المادة</th><th>العدد المطلوب</th><th>الوحدة</th></tr></thead><tbody>${rowsHtml}</tbody>
            <tfoot><tr><th colspan="2">الإجمالي (${kept.length} مادة)</th><th>${total.toLocaleString("en-US")}</th><th></th></tr></tfoot></table>
            ${note.trim() ? `<div class="note"><b>ملاحظة:</b> ${esc(note.trim())}</div>` : ""}
            <div class="sig"><span>توقيع المسؤول: ................</span><span>الختم: ................</span></div></body></html>`);
    };
    const toExcel = () => {
        if (!kept.length) { showError("الطلبية فارغة", "اكتب عدد لمادة وحدة على الأقل."); return; }
        exportXlsx([{ name: company || "بلا شركة", rows: kept.map((l, i) => ({ "ت": i + 1, "المادة": l.name, "العدد المطلوب": qtyOf(l), "الوحدة": l.unit })) }],
            `طلبية_${(company || "بلا_شركة").replace(/\s+/g, "_")}`);
    };
    const toWhatsapp = () => {
        if (!kept.length) { showError("الطلبية فارغة", "اكتب عدد لمادة وحدة على الأقل."); return; }
        const text = [`*الى / شركة ${company || "—"}*`, `م / تجهيز بضاعة — من ${branchName(po.buyer)} — ${new Date().toLocaleDateString("en-GB")}`, "",
            ...kept.map((l, i) => `${i + 1}. ${l.name} — ${fmt(qtyOf(l))} ${l.unit}`), ...(note.trim() ? ["", `ملاحظة: ${note.trim()}`] : [])].join("\n");
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
    };
    // «نقل لشركة ثانية»: the garage item's company (inventory.supplier), so it moves to that company's order.
    const [moving, setMoving] = useState<{ id: string; to: string } | null>(null);
    const lists = useNameLists([]);
    const moveTo = async (l: PoRow, to: string) => {
        const name = to.trim();
        if (!name || name === "شركة 1") { showError("اختار الشركة", "اختار شركة صحيحة من القائمة."); return; }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_set_supplier is not in the generated types
        const { error } = await (supabase as any).rpc("inventory_set_supplier", { p_ids: [l.inventory_id], p_supplier: name });
        if (error) { showError("ما انحفظت", error.message); return; }
        setMoving(null); onMoved(l.inventory_id, name);
        showSuccess("انتقلت", `«${l.name}» ← ${name}`);
    };

    const th = "p-2.5 whitespace-nowrap font-medium";
    return <div className="glass-card rounded-2xl overflow-hidden">
        <div className="p-3 flex flex-wrap items-center gap-3 border-b border-border">
            <button type="button" onClick={onBack} className="px-3 py-1.5 rounded-xl border border-border text-sm font-bold flex items-center gap-1 hover:bg-muted"><ChevronRight size={15} /> كل الشركات</button>
            <b className="text-base">{company || "بلا شركة"}</b>
            <span className="text-sm text-muted-foreground">{kept.length} مادة</span>
            <button type="button" onClick={() => setNoteOpen(v => !v)} className={`text-xs hover:underline ${po.notes[company] ? "text-sky-400" : "text-muted-foreground"}`}>
                {po.notes[company] ? `ملاحظة: ${po.notes[company].slice(0, 40)}${po.notes[company].length > 40 ? "…" : ""}` : "+ ملاحظة الشركة"}</button>
            <div className="flex flex-wrap gap-1.5 ms-auto">
                <button type="button" onClick={print} disabled={!kept.length} className="px-3 py-2 text-sm rounded-lg font-bold flex items-center gap-1.5 border border-rose-500/50 text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"><FileText size={14} /> PDF</button>
                <button type="button" onClick={toExcel} disabled={!kept.length} className="px-3 py-2 text-sm rounded-lg font-bold flex items-center gap-1.5 border border-emerald-500/50 text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-50"><FileSpreadsheet size={14} /> Excel</button>
                <button type="button" onClick={toWhatsapp} disabled={!kept.length} className="px-3 py-2 text-sm rounded-lg font-bold flex items-center gap-1.5 border border-green-500/50 text-green-400 hover:bg-green-500/10 disabled:opacity-50"><MessageCircle size={14} /> واتساب</button>
            </div>
        </div>
        {noteOpen && <div className="p-3 border-b border-border bg-muted/30 space-y-2">
            <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} className="input-field w-full text-sm" placeholder="طريقة التعامل والتسديد، تطلع تحت الطلبية بالطباعة. مثلاً: نقدي عند الاستلام" />
            <button type="button" onClick={async () => { await saveNote(); setNoteOpen(false); }} disabled={savingNote || note === (po.notes[company] || "")} className="px-3 py-1.5 rounded-lg border border-border text-xs font-bold disabled:opacity-50">{savingNote ? <Loader2 size={14} className="inline animate-spin" /> : "حفظ الملاحظة"}</button>
        </div>}
        <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
                <thead className="text-xs text-muted-foreground border-b border-border"><tr>
                    <th className={th}>المادة</th><th className={th}>احتياج الأفرع</th><th className={th}>مبيعات الكراج</th>
                    <th className={th}>رصيد الكراج</th><th className={th}>الطلبية</th><th className="p-2.5 w-px"></th></tr></thead>
                <tbody>{lines.map(l => <tr key={l.inventory_id} className={`border-b border-border/40 hover:bg-muted/30 ${qtyOf(l) > 0 ? "" : "opacity-50"}`}>
                    <td className="p-2.5 font-bold">{l.name}{l.manual && <span className="mr-2 text-[10px] font-normal px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400">يدوي</span>}
                        {moving?.id === l.inventory_id && <MovePicker current={l.supplier || ""} names={lists.suppliers} onPick={to => moveTo(l, to)} onClose={() => setMoving(null)} />}</td>
                    <td className="p-2.5 text-xs text-muted-foreground">{cols.filter(b => l.needs[b]).map(b => `${branchName(b)} ${fmt(l.needs[b])}`).join(" • ") || "—"}</td>
                    <td className="p-2.5 tabular-nums" dir="ltr">{fmt(l.buyer_sales)}</td>
                    <td className="p-2.5 tabular-nums" dir="ltr">{fmt(l.buyer_stock)}</td>
                    <td className="p-2 whitespace-nowrap" title={`المجموع ${fmt(l.total)} + ${po.margin}% = ${fmt(l.with_margin)} − رصيد الكراج`}>
                        <div className="flex items-center gap-2"><input inputMode="decimal" dir="ltr" value={String(qtyOf(l))} onChange={e => onEdit(l.inventory_id, e.target.value)} className="input-field !w-20 py-1 text-sm font-bold" aria-label={`الطلبية: ${l.name}`} />
                        <span className="text-xs text-muted-foreground">{l.unit}</span></div></td>
                    <td className="p-1.5 w-px whitespace-nowrap"><button type="button" onClick={() => setMoving({ id: l.inventory_id, to: "" })} title="نقل لشركة ثانية" aria-label={`نقل ${l.name} لشركة ثانية`}
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-sky-400 hover:bg-sky-500/10"><ArrowLeftRight size={15} /></button>
                        {l.manual && <button type="button" onClick={() => onRemove(l.inventory_id)} title="شيلها من الطلبية" aria-label={`شيل ${l.name}`}
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-rose-400 hover:bg-rose-500/10"><X size={15} /></button>}</td></tr>)}</tbody>
            </table>
        </div>
        <div className="p-3 border-t border-border">{adder}</div>
    </div>;
}

function ReviewCard({ row, branchName, suppliers, onDone }: {
    row: ReviewRow; branchName: (id: string) => string; suppliers: { name: string; items: number }[]; onDone: () => void;
}) {
    // The company most branches already use is offered first; «شركة 1» and empty never are.
    const guess = useMemo(() => {
        const c = new Map<string, number>();
        row.items.forEach(i => { const s = (i.supplier || "").trim(); if (s && s !== "شركة 1") c.set(s, (c.get(s) || 0) + 1 + (i.sales > 0 ? 1 : 0)); });
        return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    }, [row.items]);
    const [supplier, setSupplier] = useState(guess);
    const [allBranches, setAllBranches] = useState(true);
    const [busy, setBusy] = useState(false);
    const targetIds = allBranches ? row.items.map(i => i.id) : row.items.filter(i => i.sales > 0).map(i => i.id);

    const save = async () => {
        if (!supplier.trim() || supplier.trim() === "شركة 1") { showError("اختار الشركة", "اختار شركة صحيحة من القائمة."); return; }
        setBusy(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_set_supplier is not in the generated types
        const { data, error } = await (supabase as any).rpc("inventory_set_supplier", { p_ids: targetIds, p_supplier: supplier.trim() });
        setBusy(false);
        if (error) { showError("ما انحفظت", error.message); return; }
        showSuccess("انحفظت الشركة", `«${row.name}» ← ${supplier.trim()} (${data ?? 0} مادة)`);
        onDone();
    };
    const exclude = async () => {
        if (!(await showConfirm("استثناء من الطلبات", `«${row.name}» ما تطلع بأي طلبية بعد (بكل الأفرع). تكدر ترجعها من بطاقة المادة.`, "استثنِ"))) return;
        setBusy(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_set_order_excluded is not in the generated types
        const { error } = await (supabase as any).rpc("inventory_set_order_excluded", { p_ids: row.items.map(i => i.id), p_excluded: true });
        setBusy(false);
        if (error) { showError("ما انحفظ", error.message); return; }
        showSuccess("انستثنت", `«${row.name}» ما تطلع بالطلبات.`);
        onDone();
    };

    return <div className="glass-card rounded-2xl p-3 md:p-4 space-y-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="font-bold">{row.name}</h3>
            {row.group && <span className="text-xs px-2 py-0.5 rounded-md bg-muted text-muted-foreground">{row.group}</span>}
            <span className="text-xs text-muted-foreground ms-auto">مبيعات: <b className="text-foreground">{fmt(row.sales)}</b> د.ع • {row.lines} سطر</span>
        </div>
        <div className="flex flex-wrap gap-2">{row.items.map(i => <div key={i.id} className={`text-xs rounded-lg border px-2.5 py-1.5 ${i.sales > 0 ? "border-border" : "border-border/50 opacity-70"}`}>
            <b>{branchName(i.branch_id)}</b> • {i.supplier ? (i.supplier === "شركة 1" ? <span className="text-amber-400">شركة 1</span> : i.supplier) : <span className="text-amber-400">بلا شركة</span>}
            {" "}• رصيد {fmt(i.quantity)}{i.unit ? ` ${i.unit}` : ""}{i.sales > 0 ? ` • انباع ${fmt(i.sales)}` : ""}</div>)}</div>
        <div className="flex flex-col md:flex-row md:items-center gap-2">
            <div className="md:w-80"><NameSelect label="الشركة" what="شركة" value={supplier} names={suppliers.filter(s => s.name !== "شركة 1")} onChange={setSupplier} /></div>
            {row.items.length > 1 && <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={allBranches} onChange={e => setAllBranches(e.target.checked)} /> نفس المادة بكل الأفرع ({row.items.length})</label>}
            <div className="flex gap-2 md:ms-auto">
                <button type="button" onClick={save} disabled={busy || !supplier} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold disabled:opacity-50 flex items-center gap-1.5">
                    {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} حفظ الشركة</button>
                <button type="button" onClick={exclude} disabled={busy} className="px-3 py-2 rounded-xl border border-border text-sm font-bold flex items-center gap-1.5 hover:bg-muted">
                    <Ban size={15} /> استثنِ من الطلبات دائماً</button>
            </div>
        </div>
    </div>;
}

const BDAYS = [7, 14, 30, 60, 90] as const;

// PDF without a new tab (owner, 2026-12-23): the page is laid out in a hidden frame and the print dialog opens over this
// page; «Save as PDF» there saves the file.
function printHtml(html: string) {
    const f = document.createElement("iframe");
    f.setAttribute("aria-hidden", "true");
    Object.assign(f.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
    document.body.appendChild(f);
    const doc = f.contentWindow?.document;
    if (!doc || !f.contentWindow) { f.remove(); showError("ما انطبعت", "جرّب مرة ثانية."); return; }
    doc.open(); doc.write(html); doc.close();
    const w = f.contentWindow;
    const done = () => setTimeout(() => f.remove(), 500);
    w.addEventListener("afterprint", done);
    setTimeout(() => { w.focus(); w.print(); setTimeout(done, 60000); }, 300);
}
type Item = { target_inventory_id: string; name: string; unit: string; stock: number; supplier: string | null };
type Row = Omit<NeedLine, "branch_id" | "sold" | "supplier"> & { id: string; supplier: string; sold: number | null; manual: boolean };
const ALL = "__all";
type SalesCheck = { period_from: string; period_to: string; branches: { branch_id: string; murabba_until: string | null; counted: number; murabba: number; system: number;
    by_name: number; skipped: number; skipped_total: number; skipped_lines: { name: string; why: "no_item" | "many" | "unit" | "renamed"; n: number; total: number }[] }[] };
const WHY: Record<SalesCheck["branches"][number]["skipped_lines"][number]["why"], string> = {
    no_item: "ما لگيت مادة بهالاسم بالفرع", many: "أكثر من مادة بنفس الاسم", unit: "ما عرفت التعبئة",
    renamed: "المادة المربوطة تغيّرت وما لگيت مادة باسم السطر" };
const dmy = (d: string | null) => (d ? d.split("-").reverse().slice(0, 2).join("/") : "—");
const num = (v: string) => { const n = Number(v.replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };

// Where the sales behind the orders come from, per branch, and what was left out (inventory_order_sales_check, 20261271).
export function SalesSource({ days, branches, branchName }: { days: number; branches: string[]; branchName: (id: string) => string }) {
    const [data, setData] = useState<SalesCheck | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_order_sales_check is not in the generated types
        (supabase as any).rpc("inventory_order_sales_check", { p_days: days }).then(({ data: d, error }: { data: SalesCheck | null; error: { message: string } | null }) => {
            if (!live) return;
            if (error) { showError("تعذّر فحص المبيعات", error.message); return; }
            setData(d);
        });
        return () => { live = false; };
    }, [days]);
    const [expanded, setExpanded] = useState(false);
    if (!data) return null;
    const rows = data.branches.filter(b => branches.includes(b.branch_id));
    const cur = rows.find(b => b.branch_id === open);
    const skipped = rows.reduce((a, b) => a + b.skipped, 0);
    const until = [...new Set(rows.filter(b => b.murabba_until).map(b => dmy(b.murabba_until)))].join(" / ") || "—";
    return <div className="glass-card rounded-2xl text-xs">
        <button type="button" onClick={() => setExpanded(v => !v)} aria-expanded={expanded} className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-right">
            <span className="font-bold text-sm">المبيعات</span>
            <span className="text-muted-foreground">{dmy(data.period_from)} – {dmy(data.period_to)} • المربع لحد {until} والنظام بعده</span>
            {skipped > 0 ? <span className="text-amber-400">{skipped} سطر ما انحسب</span> : <span className="text-emerald-400">كله محسوب</span>}
            <ChevronDown size={14} className={`ms-auto text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`} />
        </button>
        {expanded && <div className="px-3 pb-3 space-y-2 border-t border-border pt-2">
            <div className="flex flex-wrap gap-2">{rows.map(b => <button type="button" key={b.branch_id} onClick={() => setOpen(open === b.branch_id ? null : b.branch_id)}
                className={`text-right rounded-lg border px-2.5 py-1.5 ${open === b.branch_id ? "border-rose-500" : "border-border"}`}>
                <b>{branchName(b.branch_id)}</b> • المربع لحد {dmy(b.murabba_until)} • {b.counted} سطر
                {b.skipped > 0 ? <span className="text-amber-400"> • {b.skipped} ما انحسب ({fmt(b.skipped_total)} د.ع)</span> : <span className="text-emerald-400"> • كله محسوب</span>}</button>)}</div>
            {cur && cur.skipped > 0 && <div className="overflow-x-auto max-h-64 overflow-y-auto">
                <p className="text-muted-foreground mb-1">أسطر من أوامر العمل ما ارتبطت بمادة، فما دخلت بالحساب. تنحل إذا انربطت المادة بأمر العمل، أو من ينرفع تقرير مبيعات المربع لهالأيام.</p>
                <table className="w-full text-right"><thead className="text-muted-foreground"><tr><th className="p-1">الاسم</th><th className="p-1">السبب</th><th className="p-1">مرات</th><th className="p-1">المبلغ</th></tr></thead>
                    <tbody>{cur.skipped_lines.map((l, k) => <tr key={k} className="border-t border-border/40"><td className="p-1">{l.name}</td><td className="p-1 text-amber-400">{WHY[l.why]}</td>
                        <td className="p-1" dir="ltr">{l.n}</td><td className="p-1" dir="ltr">{fmt(l.total)}</td></tr>)}</tbody></table></div>}
        </div>}
    </div>;
}

// «طلبيات الأفرع»: each branch's own order, from its own sales only (owner, 2026-12-22): need = (sales − stock) ×
// (1 + margin) − asked already in the period, in whole units; nothing depends on the garage, whose stock of the item is
// shown for information. «فرع قطع الغيار» orders here too (from the companies). Lines can be added by hand. Orders go
// draft → sent → prepared → received and move no stock (Murabba records it; counts come in by import).
// Data: inventory_branch_needs / inventory_branch_item_search / branch_order_* (20261270–20261272).
function BranchOrders({ branches, buyerId, branchName }: { branches: Branch[]; buyerId: string; branchName: (id: string) => string }) {
    const [days, setDays] = useState<number>(30);
    const [margin, setMargin] = useState("10");
    const marginNum = Math.max(0, Number(margin) || 0);
    const [branch, setBranch] = useState(branches[0]?.id || "");
    const [needs, setNeeds] = useState<NeedLine[] | null>(null);
    const [qty, setQty] = useState<Record<string, string>>({});
    const [manual, setManual] = useState<Record<string, Item[]>>({});
    const [filter, setFilter] = useState("");
    const [company, setCompany] = useState<string>(ALL);
    const [removed, setRemoved] = useState<Record<string, Record<string, true>>>({});
    const [moving, setMoving] = useState<{ id: string; to: string } | null>(null);
    const lists = useNameLists([]);
    const [q, setQ] = useState("");
    const [found, setFound] = useState<Item[] | null>(null);
    const [adding, setAdding] = useState(false);
    const [busy, setBusy] = useState(false);
    const spare = (branches.find(b => b.id === branch)?.name || "").includes("قطع الغيار");

    const load = useCallback(async () => {
        setBusy(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_branch_needs is not in the generated types
        const { data, error } = await (supabase as any).rpc("inventory_branch_needs", { p_days: days, p_branches: null, p_margin: marginNum });
        setBusy(false);
        if (error) { showError("تعذّر التحميل", error.message); return; }
        setNeeds(((data as { lines: NeedLine[] }) || { lines: [] }).lines || []); setQty({});
    }, [days, marginNum]);
    useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

    // The manual search: the branch's own items, every word.
    useEffect(() => {
        const text = q.trim();
        if (text.length < 2) { const t = setTimeout(() => setFound(null), 0); return () => clearTimeout(t); }
        let live = true;
        const t = setTimeout(async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_branch_item_search is not in the generated types
            const { data, error } = await (supabase as any).rpc("inventory_branch_item_search", { p_branch: branch, p_q: text });
            if (!live) return;
            if (error) { showError("تعذّر البحث", error.message); return; }
            setFound((data as Item[]) || []);
        }, 300);
        return () => { live = false; clearTimeout(t); };
    }, [q, branch]);

    const words = useMemo(() => searchWords(filter), [filter]);
    const NONE = "بلا شركة";
    // One list for the table: the lines the sales call for, then the ones added by hand; minus those taken out of this order.
    const rows = useMemo<Row[]>(() => {
        const out: Row[] = (needs || []).filter(l => l.branch_id === branch).map(l => ({ ...l, id: l.target_inventory_id, supplier: l.supplier || NONE, manual: false }));
        (manual[branch] || []).forEach(m => { if (!out.some(r => r.id === m.target_inventory_id)) out.push({ id: m.target_inventory_id, target_inventory_id: m.target_inventory_id,
            name: m.name, unit: m.unit, supplier: m.supplier || NONE, stock: m.stock, sold: null, ordered: 0, need: 0, garage_stock: null, garage_has: false, manual: true }); });
        return out;
    }, [needs, manual, branch]);
    const gone = removed[branch] || {};
    const live = rows.filter(r => !gone[r.id]);
    const hasOrdered = live.some(r => r.ordered > 0);
    const qOf = (r: Row) => { const e = qty[r.id]; return e === undefined ? (r.manual ? 1 : r.need) : num(e); };
    const companies = useMemo(() => {
        const m = new Map<string, number>();
        live.forEach(r => m.set(r.supplier, (m.get(r.supplier) || 0) + 1));
        return [...m.entries()].sort((a, b) => (a[0] === NONE ? 1 : b[0] === NONE ? -1 : b[1] - a[1]));
    }, [live]);
    const cur = company === ALL || companies.some(([c]) => c === company) ? company : ALL;
    const groups = useMemo(() => companies.filter(([c]) => cur === ALL || c === cur)
        .map(([c]) => ({ company: c, rows: live.filter(r => r.supplier === c && matchesWords(words, r.name)) })).filter(g => g.rows.length), [companies, cur, live, words]);
    const countBy = useMemo(() => { const c: Record<string, number> = {}; (needs || []).forEach(l => { c[l.branch_id] = (c[l.branch_id] || 0) + 1; }); return c; }, [needs]);
    const linesOf = (rs: Row[]) => rs.filter(r => qOf(r) > 0).map(r => ({ target_inventory_id: r.id, qty: qOf(r), need: r.need }));

    const addManual = (it: Item) => {
        if (rows.some(r => r.id === it.target_inventory_id && !gone[r.id])) { showError("موجودة بالطلبية", `«${it.name}» موجودة، عدّل عددها بالجدول.`); return; }
        if (gone[it.target_inventory_id]) setRemoved(prev => { const b = { ...(prev[branch] || {}) }; delete b[it.target_inventory_id]; return { ...prev, [branch]: b }; });
        else setManual(prev => ({ ...prev, [branch]: [...(prev[branch] || []), it] }));
        setQty(prev => ({ ...prev, [it.target_inventory_id]: "1" }));
        setQ(""); setFound(null);
    };
    // Out of this order only (it comes back with the next calculation).
    const drop = (r: Row) => setRemoved(prev => ({ ...prev, [branch]: { ...(prev[branch] || {}), [r.id]: true } }));
    // «نقل لشركة ثانية»: the item's company (inventory.supplier, this branch's item), so it goes to that company's card
    // here and in every order and report after. An ordinary edit of the item (audit_log keeps it).
    const moveTo = async (r: Row, to: string) => {
        const name = to.trim();
        if (!name || name === "شركة 1") { showError("اختار الشركة", "اختار شركة صحيحة من القائمة."); return; }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_set_supplier is not in the generated types
        const { error } = await (supabase as any).rpc("inventory_set_supplier", { p_ids: [r.id], p_supplier: name });
        if (error) { showError("ما انحفظت", error.message); return; }
        setNeeds(prev => (prev || []).map(x => x.target_inventory_id === r.id ? { ...x, supplier: name } : x));
        setManual(prev => ({ ...prev, [branch]: (prev[branch] || []).map(m => m.target_inventory_id === r.id ? { ...m, supplier: name } : m) }));
        setMoving(null);
        showSuccess("انتقلت", `«${r.name}» ← ${name}`);
    };
    // Not an item to order (a service written as a product, something never bought): out of every order for good.
    const exclude = async (r: Row) => {
        if (!(await showConfirm("استثناء من الطلبات", `«${r.name}» ما تطلع بأي طلبية بعد لهذا الفرع. تكدر ترجعها من بطاقة المادة.`, "استثنِ"))) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_set_order_excluded is not in the generated types
        const { error } = await (supabase as any).rpc("inventory_set_order_excluded", { p_ids: [r.id], p_excluded: true });
        if (error) { showError("ما انحفظ", error.message); return; }
        setNeeds(prev => (prev || []).filter(x => x.target_inventory_id !== r.id));
        showSuccess("انستثنت", `«${r.name}» ما تطلع بالطلبات.`);
    };
    // The order leaves as a file or a message (owner, 2026-12-22): nothing is saved and nothing goes to the garage.
    // A company card sends its own items; «كل الشركات» sends every card, company by company. Only lines with a quantity.
    const sections = (gs: { company: string; rows: Row[] }[]) => gs.map(g => ({ company: g.company, lines: g.rows.filter(r => qOf(r) > 0).map(r => ({ name: r.name, qty: qOf(r), unit: r.unit })) }))
        .filter(g => g.lines.length);
    const title = (label: string | null) => `طلبية ${branchName(branch)}${label ? ` — ${label}` : ""}`;
    const today = () => new Date().toLocaleDateString("en-GB");
    const toPdf = (gs: { company: string; rows: Row[] }[], label: string | null) => {
        const secs = sections(gs);
        if (!secs.length) { showError("الطلبية فارغة", "اكتب عدد لمادة وحدة على الأقل."); return; }
        const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
        const body = secs.map(sec => `${secs.length > 1 || !label ? `<h2>${esc(sec.company)}</h2>` : ""}<table><thead><tr><th>ت</th><th>المادة</th><th>العدد</th><th>الوحدة</th></tr></thead><tbody>${
            sec.lines.map((l, i) => `<tr><td>${i + 1}</td><td class="n">${esc(l.name)}</td><td>${fmt(l.qty)}</td><td>${esc(l.unit)}</td></tr>`).join("")}</tbody>
            <tfoot><tr><th colspan="2">${sec.lines.length} مادة</th><th colspan="2"></th></tr></tfoot></table>`).join("");
        printHtml(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${esc(title(label))} ${today()}</title><style>
            body{font-family:Tahoma,Arial,sans-serif;margin:28px;color:#000} h1{font-size:18px;margin:0 0 4px} h2{font-size:15px;margin:18px 0 6px}
            .m{display:flex;justify-content:space-between;font-size:13px;margin:6px 0 12px}
            table{width:100%;border-collapse:collapse;font-size:13px} th,td{border:1px solid #444;padding:6px 8px;text-align:center} th{background:#eee} td.n{text-align:right}
            .sig{margin-top:40px;display:flex;justify-content:space-between;font-size:13px} h2{page-break-after:avoid}</style></head><body>
            <h1>${esc(title(label))}</h1><div class="m"><span>تُجهَّز من: ${esc(spare ? "الشركات" : branchName(buyerId))}</span><span>التاريخ: ${today()}</span></div>
            ${body}<div class="sig"><span>المسؤول: ................</span><span>التوقيع: ................</span></div></body></html>`);
    };
    const toExcel = (gs: { company: string; rows: Row[] }[], label: string | null) => {
        const secs = sections(gs);
        if (!secs.length) { showError("الطلبية فارغة", "اكتب عدد لمادة وحدة على الأقل."); return; }
        exportXlsx(secs.map(sec => ({ name: sec.company, rows: sec.lines.map((l, i) => ({ "ت": i + 1, "المادة": l.name, "العدد": l.qty, "الوحدة": l.unit })) })),
            title(label).replace(/\s+/g, "_"));
    };
    const toWhatsapp = (gs: { company: string; rows: Row[] }[], label: string | null) => {
        const secs = sections(gs);
        if (!secs.length) { showError("الطلبية فارغة", "اكتب عدد لمادة وحدة على الأقل."); return; }
        const text = [`*${title(label)}*`, `التاريخ: ${today()}`, ...secs.flatMap(sec => [
            ...(secs.length > 1 || !label ? ["", `*${sec.company}*`] : [""]),
            ...sec.lines.map((l, i) => `${i + 1}. ${l.name} — ${fmt(l.qty)} ${l.unit}`)])].join("\n");
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
    };
    const exportBtns = (gs: { company: string; rows: Row[] }[], label: string | null, big = false) => {
        const cls = `${big ? "px-3 py-2 text-sm" : "px-2.5 py-1.5 text-xs"} rounded-lg font-bold flex items-center gap-1.5 border`;
        return <div className="flex flex-wrap gap-1.5 ms-auto">
            <button type="button" onClick={() => toPdf(gs, label)} className={`${cls} border-rose-500/50 text-rose-400 hover:bg-rose-500/10`}><FileText size={14} /> PDF</button>
            <button type="button" onClick={() => toExcel(gs, label)} className={`${cls} border-emerald-500/50 text-emerald-400 hover:bg-emerald-500/10`}><FileSpreadsheet size={14} /> Excel</button>
            <button type="button" onClick={() => toWhatsapp(gs, label)} className={`${cls} border-green-500/50 text-green-400 hover:bg-green-500/10`}><MessageCircle size={14} /> واتساب</button>
        </div>;
    };
    const qtyInput = (id: string, value: string, label: string) => <input inputMode="decimal" dir="ltr" value={value} onChange={e => setQty(prev => ({ ...prev, [id]: e.target.value }))}
        className="input-field !w-20 py-1 text-sm font-bold" aria-label={`الطلب: ${label}`} />;
    const th = "p-2.5 whitespace-nowrap font-medium";
    const td = "p-2.5 tabular-nums";
    const goneN = Object.keys(gone).length;
    const iconBtn = "p-1.5 rounded-lg text-muted-foreground transition-colors";

    return <div className="space-y-3">
        <div className="glass-card rounded-2xl p-3 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                <Pills size="sm" value={branch} onChange={setBranch} options={branches.map(b => ({ v: b.id, label: branchLabel(b.name), count: countBy[b.id] || 0 }))} />
                <div className="flex flex-wrap items-center gap-3 ms-auto">
                    <Pills size="sm" value={days} onChange={(d: number) => setDays(d)} options={BDAYS.map(d => ({ v: d, label: `${d} يوم` }))} />
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">الهامش %
                        <input inputMode="decimal" dir="ltr" value={margin} onChange={e => setMargin(e.target.value)} className="input-field w-14 py-0.5 text-xs" /></label>
                    <button type="button" onClick={load} className="p-2 rounded-xl border border-border text-muted-foreground hover:text-foreground" title="تحديث" aria-label="تحديث">{busy ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}</button>
                </div>
            </div>
            {needs && <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                <span className="text-sm"><b>{branchName(branch)}</b> <span className="text-muted-foreground text-xs">• {live.length} مادة • من {spare ? "الشركات" : branchName(buyerId)}</span></span>
                {goneN > 0 && <button type="button" onClick={() => setRemoved(prev => ({ ...prev, [branch]: {} }))} className="text-xs text-sky-400 hover:underline">{goneN} محذوفة • رجّعها</button>}
                <div className="flex items-center gap-2 ms-auto w-full md:w-auto">
                    <div className="relative flex-1 md:w-56"><Search size={14} className="absolute top-1/2 -translate-y-1/2 right-2.5 text-muted-foreground" />
                        <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="فلترة بالاسم" className="input-field w-full py-1.5 pr-8 text-sm" /></div>
                    <button type="button" onClick={() => { setAdding(v => !v); setQ(""); setFound(null); }} aria-pressed={adding}
                        className={`px-3 py-1.5 rounded-xl border text-sm font-bold flex items-center gap-1 whitespace-nowrap ${adding ? "border-sky-500 text-sky-400" : "border-border"}`}><Plus size={14} /> مادة</button>
                </div>
            </div>}
            {needs && adding && <div className="relative md:w-[28rem]">
                <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={`اكتب اسم مادة من مخزن ${branchName(branch)}`} className="input-field w-full py-1.5 text-sm" aria-label="أضف مادة يدوياً" />
                {found && <div className="absolute z-20 mt-1 w-full max-h-72 overflow-y-auto rounded-xl border border-border bg-background shadow-xl">
                    {found.length === 0 ? <div className="p-3 text-xs text-muted-foreground">ماكو مادة بهالاسم بمخزن {branchName(branch)}.</div>
                    : found.map(it => <button type="button" key={it.target_inventory_id} onClick={() => addManual(it)} className="w-full text-right px-3 py-2 text-sm hover:bg-muted border-b border-border/40 last:border-0">
                        <div className="font-bold">{it.name}</div>
                        <div className="text-xs text-muted-foreground">{it.supplier || NONE} • الرصيد {fmt(it.stock)} {it.unit}</div></button>)}
                </div>}
            </div>}
            {needs && companies.length > 0 && <Pills size="sm" scroll value={cur} onChange={setCompany}
                options={[{ v: ALL, label: "كل الشركات", count: live.length }, ...companies.map(([c, n]) => ({ v: c, label: c, count: n }))]} />}
        </div>

        <SalesSource days={days} branches={branches.map(b => b.id)} branchName={branchName} />

        {needs && (groups.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> ماكو مادة مبيعاتها أكثر من رصيدها بهالفترة. تكدر تضيف مادة بزر «+ مادة».</div>
        : <>
            {cur === ALL && groups.length > 1 && <div className="glass-card rounded-2xl px-3 py-2.5 flex flex-wrap items-center gap-3 border border-rose-500/20">
                <span className="text-sm"><b>كل الشركات</b> <span className="text-muted-foreground text-xs">• {groups.length} شركة • {linesOf(groups.flatMap(g => g.rows)).length} مادة بالطلبية</span></span>
                {exportBtns(groups, null, true)}
            </div>}
            {groups.map(g => <div key={g.company} className="glass-card rounded-2xl overflow-hidden">
                <div className="px-3 py-2.5 flex flex-wrap items-center gap-3 border-b border-border">
                    <b>{g.company}</b><span className="text-xs text-muted-foreground">{g.rows.length} مادة</span>
                    {exportBtns([g], g.company)}
                </div>
                <div className="overflow-x-auto"><table className="w-full text-sm text-right">
                    <thead className="text-xs text-muted-foreground border-b border-border"><tr>
                        <th className={th}>المادة</th><th className={th}>مبيعات الفرع</th><th className={th}>رصيده</th>{hasOrdered && <th className={th}>طلب سابق</th>}
                        <th className={th}>الاحتياج</th><th className={th}>الطلب</th>{!spare && <th className={th}>رصيد الكراج</th>}<th className="p-2.5 w-px"></th></tr></thead>
                    <tbody>{g.rows.map(r => { const v = qOf(r); return <tr key={r.id} className={`group border-b border-border/40 hover:bg-muted/30 ${r.manual ? "bg-sky-500/5" : ""} ${v > 0 ? "" : "opacity-50"}`}>
                        <td className="p-2.5 font-bold">{r.name}{r.manual && <span className="mr-2 text-[11px] font-normal text-sky-400">يدوي</span>}
                            {moving?.id === r.id && <MovePicker current={r.supplier || ""} names={lists.suppliers} onPick={to => moveTo(r, to)} onClose={() => setMoving(null)} />}</td>
                        <td className={td} dir="ltr">{r.sold == null ? "—" : fmt(r.sold)}</td><td className={td} dir="ltr">{fmt(r.stock)}</td>
                        {hasOrdered && <td className={td} dir="ltr">{r.ordered ? fmt(r.ordered) : "—"}</td>}
                        <td className={`${td} text-muted-foreground`} dir="ltr">{r.manual ? "—" : fmt(r.need)}</td>
                        <td className="p-2"><div className="flex items-center gap-2">{qtyInput(r.id, qty[r.id] ?? String(r.manual ? 1 : r.need), r.name)}<span className="text-xs text-muted-foreground whitespace-nowrap">{r.unit}</span></div></td>
                        {!spare && <td className={td} dir="ltr">{r.garage_stock != null ? fmt(r.garage_stock) : r.manual ? "—" : <span className="text-xs text-muted-foreground">{r.garage_has ? "تعبئة ثانية" : "ما عنده"}</span>}</td>}
                        <td className="p-1.5 whitespace-nowrap">
                            <button type="button" onClick={() => setMoving({ id: r.id, to: "" })} title="نقل لشركة ثانية" aria-label={`نقل ${r.name} لشركة ثانية`} className={`${iconBtn} hover:text-sky-400 hover:bg-sky-500/10`}><ArrowLeftRight size={15} /></button>
                            <button type="button" onClick={() => drop(r)} title="احذفها من هالطلبية" aria-label={`احذف ${r.name} من الطلبية`} className={`${iconBtn} hover:text-rose-400 hover:bg-rose-500/10`}><X size={15} /></button>
                            {!r.manual && <button type="button" onClick={() => exclude(r)} title="استثنِ دائماً: ما تطلع بأي طلبية بعد" aria-label={`استثنِ ${r.name} دائماً`} className={`${iconBtn} hover:text-amber-400 hover:bg-amber-500/10`}><Ban size={15} /></button>}
                        </td></tr>; })}</tbody>
                </table></div>
            </div>)}
        </>)}
    </div>;
}

type Suggest = { garage_item_id: string; name: string; unit: string; supplier: string | null; stock: number; score: number; factor: number | null };
type LinkRow = { item_id: string; branch_id: string; name: string; kind: "link" | "own"; garage_name: string | null; score: number | null; set_by: string | null; set_at: string };

// «تحتاج مراجعة» (20261277): each branch apart; a branch item the garage holds under another name is tied to it once
// (inventory_item_links) and counts in the garage's order from then on; one the garage does not buy is left to the branch.
function ReviewLinks({ review, buyerId, branchName, onChanged }: { review: PoReview[]; buyerId: string; branchName: (id: string) => string; onChanged: () => void }) {
    const branchIds = useMemo(() => [...new Set(review.map(r => r.branch_id))], [review]);
    const [branch, setBranch] = useState(branchIds[0] || "");
    const cur = branchIds.includes(branch) ? branch : branchIds[0] || "";
    const [done, setDone] = useState<Record<string, string>>({});
    const [sugs, setSugs] = useState<Record<string, Suggest[]>>({});
    const [links, setLinks] = useState<LinkRow[] | null>(null);
    const [showLinks, setShowLinks] = useState(false);
    const rows = useMemo(() => review.filter(r => r.branch_id === cur && !done[r.id]), [review, cur, done]);
    const idsKey = rows.filter(r => r.reason === "no_buyer").map(r => r.id).join(",");

    useEffect(() => {
        if (!idsKey) return;
        let live = true;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_link_suggestions is not in the generated types
        (supabase as any).rpc("inventory_link_suggestions", { p_ids: idsKey.split(",") }).then(({ data, error }: { data: Record<string, Suggest[]> | null; error: { message: string } | null }) => {
            if (!live) return;
            if (error) { showError("تعذّر جلب الاقتراحات", error.message); return; }
            // An item with no candidate comes back missing: it is shown as «ما لگيت» rather than loading.
            setSugs(prev => ({ ...prev, ...Object.fromEntries(idsKey.split(",").map(id => [id, []])), ...(data || {}) }));
        });
        return () => { live = false; };
    }, [idsKey]);
    const loadLinks = useCallback(async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_item_links_list is not in the generated types
        const { data, error } = await (supabase as any).rpc("inventory_item_links_list");
        if (error) { showError("تعذّر جلب الربطات", error.message); return; }
        setLinks((data as LinkRow[]) || []);
    }, []);
    useEffect(() => { if (!showLinks) return; const t = setTimeout(loadLinks, 0); return () => clearTimeout(t); }, [showLinks, loadLinks]);

    const set = async (r: { id: string; name: string }, kind: "link" | "own" | "none", garage?: { id: string; name: string }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_item_link_set is not in the generated types
        const { error } = await (supabase as any).rpc("inventory_item_link_set", { p_item: r.id, p_kind: kind, p_garage: garage?.id ?? null });
        if (error) { showError("ما انحفظ", error.message); return false; }
        if (kind === "none") { showSuccess("انفكّت", `«${r.name}» رجعت للمراجعة.`); loadLinks(); onChanged(); return true; }
        setDone(prev => ({ ...prev, [r.id]: kind === "link" ? `← ${garage?.name}` : "الفرع يشتريها" }));
        showSuccess(kind === "link" ? "انربطت" : "انحفظت", kind === "link" ? `«${r.name}» ← «${garage?.name}»` : `«${r.name}»: الفرع يشتريها بنفسه`);
        return true;
    };
    const counts = useMemo(() => { const c: Record<string, number> = {}; review.forEach(r => { if (!done[r.id]) c[r.branch_id] = (c[r.branch_id] || 0) + 1; }); return c; }, [review, done]);
    const doneN = Object.keys(done).length;

    return <div className="space-y-3">
        <div className="glass-card rounded-2xl p-3 flex flex-wrap items-center gap-3">
            <Pills size="sm" label="الفرع" value={cur} onChange={setBranch} options={branchIds.map(b => ({ v: b, label: branchName(b), count: counts[b] || 0 }))} />
            {doneN > 0 && <button type="button" onClick={onChanged} className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold">احسب الطلبية من جديد ({doneN} تغيير)</button>}
            <button type="button" onClick={() => setShowLinks(v => !v)} className="text-xs text-sky-400 hover:underline ms-auto">{showLinks ? "اخفِ الربطات" : "الربطات المحفوظة"}</button>
        </div>
        {showLinks && <div className="glass-card rounded-2xl p-3 text-xs space-y-1 max-h-80 overflow-y-auto">
            {!links ? <Loader2 className="animate-spin" size={16} /> : links.length === 0 ? <span className="text-muted-foreground">ماكو ربطات.</span>
            : links.map(l => <div key={l.item_id} className="flex flex-wrap items-center gap-2 border-b border-border/40 py-1.5">
                <b>{branchName(l.branch_id)}</b><span>{l.name}</span>
                <span className="text-muted-foreground">{l.kind === "link" ? `← ${l.garage_name}` : "← الفرع يشتريها"}</span>
                <span className="text-muted-foreground">{l.set_by}</span>
                <button type="button" onClick={() => set({ id: l.item_id, name: l.name }, "none")} className="text-rose-400 hover:underline ms-auto">فكّ</button></div>)}
        </div>}
        {rows.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> خلصت مراجعة {branchName(cur)}.</div>
        : rows.map(r => <ReviewLinkRow key={r.id} r={r} sugs={sugs[r.id]} buyerId={buyerId} onSet={set} />)}
    </div>;
}

function ReviewLinkRow({ r, sugs, buyerId, onSet }: { r: PoReview; sugs: Suggest[] | undefined; buyerId: string;
    onSet: (r: { id: string; name: string }, kind: "link" | "own" | "none", garage?: { id: string; name: string }) => Promise<boolean> }) {
    const [q, setQ] = useState("");
    const [found, setFound] = useState<Item[] | null>(null);
    useEffect(() => {
        const text = q.trim();
        if (text.length < 2) { const t = setTimeout(() => setFound(null), 0); return () => clearTimeout(t); }
        let live = true;
        const t = setTimeout(async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_branch_item_search is not in the generated types
            const { data } = await (supabase as any).rpc("inventory_branch_item_search", { p_branch: buyerId, p_q: text });
            if (live) setFound((data as Item[]) || []);
        }, 300);
        return () => { live = false; clearTimeout(t); };
    }, [q, buyerId]);
    const good = (sugs || []).filter(s => s.score >= 0.4);
    return <div className="glass-card rounded-2xl p-3 space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <b>{r.name}</b><span className="text-xs text-muted-foreground" dir="ltr">يحتاج {fmt(r.need)} {r.unit}</span>
            <span className="text-xs text-amber-400">{REVIEW_LABEL[r.reason]}</span>
            {r.reason === "no_buyer" && <button type="button" onClick={() => onSet(r, "own")} className="text-xs px-2.5 py-1 rounded-lg border border-border hover:bg-muted ms-auto">الفرع يشتريها (مو من الكراج)</button>}
        </div>
        {r.reason === "no_buyer" ? <>
            {sugs === undefined ? <Loader2 className="animate-spin text-muted-foreground" size={14} />
            : good.length === 0 ? <div className="text-xs text-muted-foreground">ما لگيت مادة مشابهة بالكراج. دوّر عليها بالاسم، أو اختار «الفرع يشتريها».</div>
            : <div className="flex flex-wrap gap-2">{good.map(s => <button type="button" key={s.garage_item_id} disabled={s.factor == null}
                onClick={() => onSet(r, "link", { id: s.garage_item_id, name: s.name })} title={s.factor == null ? `تعبئة الفرع (${r.unit}) ما موجودة بمادة الكراج (${s.unit}): صحّح التعبئة بالمخزن` : ""}
                className={`text-right text-xs rounded-lg border px-2.5 py-1.5 ${s.factor == null ? "border-border/50 opacity-50 cursor-not-allowed" : "border-emerald-500/50 hover:bg-emerald-500/10"}`}>
                <span className="font-bold">اربط ← {s.name}</span> <span className="text-muted-foreground">• {Math.round(s.score * 100)}% • {s.supplier || "بلا شركة"} • رصيد {fmt(s.stock)} {s.unit}{s.factor == null ? " • التعبئة ما تتطابق" : ""}</span></button>)}</div>}
            <div className="relative md:w-96">
                <Search size={13} className="absolute top-1/2 -translate-y-1/2 right-2.5 text-muted-foreground" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="دوّر بمواد الكراج" className="input-field w-full py-1 pr-8 text-xs" aria-label={`دوّر بمواد الكراج: ${r.name}`} />
                {found && <div className="absolute z-20 mt-1 w-full max-h-60 overflow-y-auto rounded-xl border border-border bg-background shadow-xl">
                    {found.length === 0 ? <div className="p-2 text-xs text-muted-foreground">ماكو.</div>
                    : found.map(f => <button type="button" key={f.target_inventory_id} onClick={async () => { if (await onSet(r, "link", { id: f.target_inventory_id, name: f.name })) { setQ(""); setFound(null); } }}
                        className="w-full text-right px-3 py-1.5 text-xs hover:bg-muted border-b border-border/40 last:border-0"><b>{f.name}</b> <span className="text-muted-foreground">• {f.supplier || "بلا شركة"} • {fmt(f.stock)} {f.unit}</span></button>)}
                </div>}
            </div>
        </> : <div className="text-xs text-muted-foreground">{r.reason === "unit" ? "الكراج عنده نفس الاسم بس بتعبئة ثانية: صحّح تعبئة المادة بالمخزن (بالفرع أو بالكراج)." : "مادتين بنفس الاسم بنفس الفرع: غيّر اسم وحدة منهن بالمربع."}</div>}
    </div>;
}
