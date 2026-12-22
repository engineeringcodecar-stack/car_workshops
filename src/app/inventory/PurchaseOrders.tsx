"use client";

// «طلب البضاعة» (owner, 2026-12-21; spec «فكرة تبويب طلب البضاعة»). Owner/Admin only, like «الملخص المخزني».
// Step 1 is «بلا مورد»: a purchase order is grouped by the company set on the item (inventory.supplier), so an item that
// sold with no company (or the placeholder «شركة 1»), or whose same-named items in the branches carry different
// companies, is reviewed here first. The company chosen is saved on the item itself (all its branches by default), so
// the summary and the reports gain too; an item that is not bought is left out of orders for good. Nothing is deleted.
// Data: inventory_order_review / inventory_set_supplier / inventory_set_order_excluded (20261268).

import { useCallback, useEffect, useMemo, useState } from "react";
import { Ban, Check, Loader2, Plus, Printer, RefreshCw, Search, Truck } from "lucide-react";
import { matchesWords, searchWords } from "@/lib/textMatch";
import { supabase } from "@/lib/supabase";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { branchLabel } from "@/lib/branchLabel";
import { Pills } from "./summary/shared";
import { NameSelect, useNameLists } from "./NamePicker";
import { Combobox } from "@/components/shared/Combobox";

type Branch = { id: string; name: string };
type ReviewItem = { id: string; branch_id: string; supplier: string | null; quantity: number | null; unit: string | null; sales: number };
type PoRow = { inventory_id: string; name: string; supplier: string | null; unit: string; needs: Record<string, number>; buyer_sales: number;
    total: number; with_margin: number; buyer_stock: number; order: number };
type PoReview = { name: string; branch_id: string; unit: string; need: number; reason: "twins" | "unit" | "no_buyer" };
type Po = { buyer: string; branches: string[]; margin: number; period_from: string; period_to: string; rows: PoRow[]; review: PoReview[]; notes: Record<string, string> };
const REVIEW_LABEL: Record<PoReview["reason"], string> = {
    no_buyer: "الكراج ما عنده مادة بنفس الاسم", unit: "وحدة الفرع ما موجودة بمادة الكراج", twins: "مادتين بنفس الاسم بنفس الفرع" };
type NeedLine = { branch_id: string; target_inventory_id: string; source_inventory_id: string; name: string; unit: string; branch_unit: string;
    factor: number; branch_sold: number; branch_stock: number; ordered: number; need: number; garage_stock: number; garage_sold: number;
    available: number; send_now: number; waiting: number; shared: boolean };
type BOrder = { id: string; order_no: number; branch_id: string; supplier_branch_id: string; status: "draft" | "sent" | "prepared" | "received" | "cancelled";
    period_days: number | null; note: string | null; created_at: string; created_by: string | null; prepared_at: string | null; prepared_by: string | null;
    lines: { id: string; name: string; unit: string; need: number; qty: number; branch_qty: number; branch_unit: string }[] };
const STATUS: Record<BOrder["status"], { label: string; cls: string }> = {
    draft: { label: "مسودة", cls: "bg-muted text-muted-foreground" }, sent: { label: "أُرسل للكراج", cls: "bg-sky-500/15 text-sky-400" },
    prepared: { label: "جهّزه الكراج", cls: "bg-amber-500/15 text-amber-400" }, received: { label: "استلمه الفرع", cls: "bg-emerald-500/15 text-emerald-400" },
    cancelled: { label: "ملغى", cls: "bg-rose-500/10 text-rose-400" } };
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
const DAYS = [30, 90] as const;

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
    const [company, setCompany] = useState("");
    const [edits, setEdits] = useState<Record<string, string>>({});
    const [loading, setLoading] = useState(false);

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

    const companies = useMemo(() => {
        const m = new Map<string, number>();
        (po?.rows || []).forEach(r => { const k = r.supplier || ""; m.set(k, (m.get(k) || 0) + 1); });
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
    }, [po]);
    const current = company && companies.some(([c]) => c === company) ? company : companies[0]?.[0] ?? "";
    const lines = useMemo(() => (po?.rows || []).filter(r => (r.supplier || "") === current), [po, current]);
    const qtyOf = (r: PoRow) => { const e = edits[r.inventory_id]; if (e === undefined) return r.order; const n = Number(e.replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };

    const tabBtn = (v: typeof view, label: string, n?: number) => <button type="button" aria-pressed={view === v} onClick={() => { setView(v); setKind("all"); }}
        className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${view === v ? "bg-rose-600 text-white border-rose-600" : "border-border"}`}>{label}{n !== undefined && <span className="opacity-80"> ({n})</span>}</button>;

    return <div className="space-y-4">
        <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                <h2 className="font-bold text-lg flex items-center gap-2 me-auto"><Truck size={18} className="text-rose-500" /> طلب البضاعة</h2>
                {view !== "branches" && <>
                    <Pills size="sm" label="مبيعات آخر" value={days} onChange={(d: number) => setDays(d)} options={DAYS.map(d => ({ v: d, label: `${d} يوم` }))} />
                    <button type="button" onClick={() => (view === "companies" || view === "review" ? loadPo() : loadReview())} className="p-2 rounded-xl bg-muted border border-border" title="تحديث" aria-label="تحديث"><RefreshCw size={16} /></button>
                </>}
            </div>
            <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                {tabBtn("companies", "من الشركات", po ? po.rows.length : undefined)}
                {tabBtn("branches", "بين الأفرع")}
                {tabBtn("review", "تحتاج مراجعة", po ? po.review.length : undefined)}
                {tabBtn("no_supplier", "بلا مورد")}
                {tabBtn("conflict", "شركة تختلف بين الأفرع")}
            </div>
            {(view === "companies" || view === "review") && <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                <span className="text-muted-foreground">المشتري: <b className="text-foreground">{branchName(buyerId)}</b></span>
                <span className="flex flex-wrap items-center gap-2"><span className="text-muted-foreground">الأفرع:</span>
                    {others.map(b => <label key={b.id} className="flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" checked={chosen.includes(b.id)} onChange={e => setPicked(e.target.checked ? [...chosen, b.id] : chosen.filter(x => x !== b.id))} /> {branchLabel(b.name)}</label>)}</span>
                <label className="flex items-center gap-2"><span className="text-muted-foreground">هامش الأمان %</span>
                    <input inputMode="decimal" dir="ltr" value={margin} onChange={e => setMargin(e.target.value)} className="input-field w-20 py-1 text-sm" /></label>
            </div>}
            {view === "no_supplier" || view === "conflict" ? <>
                <p className="text-xs text-muted-foreground">{view === "no_supplier"
                    ? "مواد انباعت وما إلها شركة (أو «شركة 1»). اختار شركتها وتنحفظ على المادة بالمخزن، أو استثنِها إذا ما تنشترى."
                    : "نفس المادة مسجلة على شركات مختلفة بالأفرع. اختار الشركة الصحيحة وتنحفظ على المادة بكل الأفرع."}</p>
                {inView.length > 0 && <Pills size="sm" scroll label="النوع" value={kind} onChange={setKind}
                    options={[{ v: "all", label: "الكل", count: counts.all }, ...KINDS.filter(k => counts[k.key]).map(k => ({ v: k.key, label: k.label, count: counts[k.key] })),
                        ...(counts.other ? [{ v: "other", label: "غيرها", count: counts.other }] : [])]} />}
            </> : view === "branches" ? <p className="text-xs text-muted-foreground">
                كل فرع يطلب من الكراج: الاحتياج = (مبيعات الفرع − رصيده) × (1 + الهامش) − اللي طلبه بنفس الفترة، ويتقرّب للأعلى بوحدة الفرع. المتاح = رصيد الكراج − مبيعاته − اللي وعد بيه بنفس الفترة. إذا المتاح ما يكفي يتوزع حسب نسبة احتياج كل فرع، والباقي «ينتظر الشراء» (محسوب بطلبية الكراج من الشركات). الطلب ما يغيّر المخزن: النقل ينسجل بالمربع ويوصل بالاستيراد. تكدر تضيف أي مادة يدوياً.
            </p>
            : view === "companies" ? <p className="text-xs text-muted-foreground">
                الطلبية = (احتياج كل فرع + مبيعات الكراج) × (1 + الهامش) − رصيد الكراج، وتتقرّب للأعلى. احتياج الفرع = مبيعاته − رصيده (السالب صفر). كله بتعبئة الكراج الافتراضية. العدد يتعدّل قبل الطباعة.</p>
            : <p className="text-xs text-muted-foreground">احتياج بالأفرع ما انحسب بالطلبيات لأن ما ينربط بمادة الكراج بأمان. صحّح الاسم أو التعبئة بالمخزن، أو استثنِ المادة إذا ما تنشترى.</p>}
        </div>

        {view === "companies" && <SalesSource days={days} branches={[...chosen, buyerId]} branchName={branchName} />}
        {view === "branches" ? <BranchOrders branches={others} buyerId={buyerId} branchName={branchName} />
        : loading ? <div className="p-10 text-center text-muted-foreground"><Loader2 className="inline animate-spin" /></div>
        : view === "companies" ? (!po || companies.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground">ماكو طلبيات بهالفترة.</div>
            : <CompanyOrder company={current} companies={companies} onCompany={setCompany} lines={lines} po={po} branchName={branchName}
                qtyOf={qtyOf} onEdit={(id, v) => setEdits(prev => ({ ...prev, [id]: v }))} onNote={(n) => setPo(prev => prev ? { ...prev, notes: { ...prev.notes, [current]: n } } : prev)} />)
        : view === "review" ? (!po || po.review.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> ماكو شي يحتاج مراجعة.</div>
            : <div className="glass-card rounded-2xl overflow-x-auto"><table className="w-full text-sm text-right">
                <thead className="bg-muted/60 text-muted-foreground"><tr><th className="p-2.5">المادة</th><th className="p-2.5">الفرع</th><th className="p-2.5">الاحتياج</th><th className="p-2.5">السبب</th></tr></thead>
                <tbody>{po.review.map((r, i) => <tr key={i} className="border-t border-border/60">
                    <td className="p-2.5 font-bold">{r.name}</td><td className="p-2.5">{branchName(r.branch_id)}</td>
                    <td className="p-2.5" dir="ltr">{fmt(r.need)} {r.unit}</td><td className="p-2.5 text-xs text-amber-400">{REVIEW_LABEL[r.reason]}</td></tr>)}</tbody>
            </table></div>)
        : shown.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> ماكو مواد هنا.</div>
        : <div className="space-y-2">{shown.map(r => <ReviewCard key={r.key} row={r} branchName={branchName} suppliers={names.suppliers} onDone={() => drop(r.key)} />)}</div>}
    </div>;
}

function CompanyOrder({ company, companies, onCompany, lines, po, branchName, qtyOf, onEdit, onNote }: {
    company: string; companies: [string, number][]; onCompany: (c: string) => void; lines: PoRow[]; po: Po;
    branchName: (id: string) => string; qtyOf: (r: PoRow) => number; onEdit: (id: string, v: string) => void; onNote: (n: string) => void;
}) {
    const [note, setNote] = useState(po.notes[company] || "");
    const [noteFor, setNoteFor] = useState(company);
    if (noteFor !== company) { setNoteFor(company); setNote(po.notes[company] || ""); }
    const [savingNote, setSavingNote] = useState(false);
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
        const w = window.open("", "_blank");
        if (!w) { showError("ما انفتحت الطباعة", "اسمح للنوافذ المنبثقة بالمتصفح."); return; }
        w.document.write(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>طلب ${esc(company)}</title><style>
            body{font-family:Tahoma,Arial,sans-serif;margin:28px;color:#000} h1{font-size:18px;margin:0 0 4px} .m{display:flex;justify-content:space-between;font-size:13px;margin:10px 0 16px}
            table{width:100%;border-collapse:collapse;font-size:13px} th,td{border:1px solid #444;padding:6px 8px;text-align:center} th{background:#eee} td.n{text-align:right}
            .note{margin-top:14px;font-size:13px;white-space:pre-wrap} .sig{margin-top:40px;display:flex;justify-content:space-between;font-size:13px}</style></head><body>
            <h1>الى / شركة ${esc(company || "—")}</h1><div>م / تجهيز بضاعة — ${esc(company || "—")}</div>
            <div class="m"><span>من: ${esc(branchName(po.buyer))}</span><span>التاريخ: ${date}</span></div>
            <table><thead><tr><th>ت</th><th>المادة</th><th>العدد المطلوب</th><th>الوحدة</th></tr></thead><tbody>${rowsHtml}</tbody>
            <tfoot><tr><th colspan="2">الإجمالي (${kept.length} مادة)</th><th>${total.toLocaleString("en-US")}</th><th></th></tr></tfoot></table>
            ${note.trim() ? `<div class="note"><b>ملاحظة:</b> ${esc(note.trim())}</div>` : ""}
            <div class="sig"><span>توقيع المسؤول: ................</span><span>الختم: ................</span></div>
            <script>window.onload=()=>{window.print();}</script></body></html>`);
        w.document.close();
    };

    return <div className="space-y-3">
        <div className="glass-card rounded-2xl p-3 flex flex-col md:flex-row md:items-end gap-3">
            <div className="md:w-80"><Combobox label="الشركة" value={company} onChange={onCompany}
                options={companies.map(([c, n]) => ({ value: c, label: c || "بلا شركة", count: n }))} /></div>
            <div className="text-sm text-muted-foreground md:ms-auto">{kept.length} مادة بالطلبية</div>
            <button type="button" onClick={print} disabled={!kept.length} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold disabled:opacity-50 flex items-center gap-1.5"><Printer size={15} /> طباعة الطلبية</button>
        </div>
        <div className="glass-card rounded-2xl overflow-x-auto">
            <table className="w-full text-sm text-right">
                <thead className="bg-muted/60 text-muted-foreground"><tr>
                    <th className="p-2.5">المادة</th>{cols.map(b => <th key={b} className="p-2.5 whitespace-nowrap">احتياج {branchName(b)}</th>)}
                    <th className="p-2.5 whitespace-nowrap">مبيعات الكراج</th><th className="p-2.5">المجموع</th><th className="p-2.5 whitespace-nowrap">+{po.margin}%</th>
                    <th className="p-2.5 whitespace-nowrap">رصيد الكراج</th><th className="p-2.5">الطلبية</th><th className="p-2.5">الوحدة</th></tr></thead>
                <tbody>{lines.map(l => <tr key={l.inventory_id} className={`border-t border-border/60 ${qtyOf(l) > 0 ? "" : "opacity-50"}`}>
                    <td className="p-2.5 font-bold">{l.name}</td>{cols.map(b => <td key={b} className="p-2.5" dir="ltr">{l.needs[b] ? fmt(l.needs[b]) : "—"}</td>)}
                    <td className="p-2.5" dir="ltr">{fmt(l.buyer_sales)}</td><td className="p-2.5" dir="ltr">{fmt(l.total)}</td><td className="p-2.5" dir="ltr">{fmt(l.with_margin)}</td>
                    <td className="p-2.5" dir="ltr">{fmt(l.buyer_stock)}</td>
                    <td className="p-2"><input inputMode="decimal" dir="ltr" value={String(qtyOf(l))} onChange={e => onEdit(l.inventory_id, e.target.value)} className="input-field w-24 py-1 text-sm font-bold" aria-label={`الطلبية: ${l.name}`} /></td>
                    <td className="p-2.5 text-muted-foreground">{l.unit}</td></tr>)}</tbody>
            </table>
        </div>
        <div className="glass-card rounded-2xl p-3 space-y-2">
            <label className="text-sm font-bold block">ملاحظة الشركة <span className="font-normal text-xs text-muted-foreground">(طريقة التعامل والتسديد، تطلع تحت الطلبية بالطباعة)</span></label>
            <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} className="input-field w-full text-sm" placeholder="مثلاً: نقدي عند الاستلام، التسديد لـ..." />
            <button type="button" onClick={saveNote} disabled={savingNote || note === (po.notes[company] || "")} className="px-3 py-1.5 rounded-lg border border-border text-sm font-bold disabled:opacity-50">{savingNote ? <Loader2 size={14} className="inline animate-spin" /> : "حفظ الملاحظة"}</button>
        </div>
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

const BDAYS = [7, 14, 30] as const;
type Pair = { target_inventory_id: string; source_inventory_id: string; name: string; unit: string; branch_unit: string; factor: number; branch_stock: number; garage_stock: number };
type SalesCheck = { period_from: string; period_to: string; branches: { branch_id: string; murabba_until: string | null; counted: number; murabba: number; system: number;
    by_name: number; skipped: number; skipped_total: number; skipped_lines: { name: string; why: "no_item" | "many" | "unit"; n: number; total: number }[] }[] };
const WHY: Record<SalesCheck["branches"][number]["skipped_lines"][number]["why"], string> = {
    no_item: "ما لگيت مادة بهالاسم بالفرع", many: "أكثر من مادة بنفس الاسم", unit: "ما عرفت التعبئة" };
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
    if (!data) return null;
    const rows = data.branches.filter(b => branches.includes(b.branch_id));
    const cur = rows.find(b => b.branch_id === open);
    return <div className="glass-card rounded-2xl p-3 space-y-2 text-xs">
        <div className="font-bold text-sm">مصدر المبيعات <span className="font-normal text-muted-foreground">({dmy(data.period_from)} – {dmy(data.period_to)}): المربع لحد آخر تقرير مرفوع لكل فرع، والنظام للأيام اللي بعده.</span></div>
        <div className="flex flex-wrap gap-2">{rows.map(b => <button type="button" key={b.branch_id} onClick={() => setOpen(open === b.branch_id ? null : b.branch_id)}
            className={`text-right rounded-lg border px-2.5 py-1.5 ${open === b.branch_id ? "border-rose-500" : "border-border"}`}>
            <b>{branchName(b.branch_id)}</b> • المربع لحد {dmy(b.murabba_until)} • {b.counted} سطر محسوب
            {b.skipped > 0 ? <span className="text-amber-400"> • {b.skipped} ما انحسب ({fmt(b.skipped_total)} د.ع)</span> : <span className="text-emerald-400"> • كله محسوب</span>}</button>)}</div>
        {cur && cur.skipped > 0 && <div className="overflow-x-auto max-h-64 overflow-y-auto border-t border-border pt-2">
            <p className="text-muted-foreground mb-1">أسطر من النظام (أوامر العمل) ما ارتبطت بمادة، فما دخلت بالحساب. تنحل إذا انربطت المادة بأمر العمل، أو من ينرفع تقرير مبيعات المربع لهالأيام.</p>
            <table className="w-full text-right"><thead className="text-muted-foreground"><tr><th className="p-1">الاسم</th><th className="p-1">السبب</th><th className="p-1">مرات</th><th className="p-1">المبلغ</th></tr></thead>
                <tbody>{cur.skipped_lines.map((l, i) => <tr key={i} className="border-t border-border/40"><td className="p-1">{l.name}</td><td className="p-1 text-amber-400">{WHY[l.why]}</td>
                    <td className="p-1" dir="ltr">{l.n}</td><td className="p-1" dir="ltr">{fmt(l.total)}</td></tr>)}</tbody></table></div>}
    </div>;
}

// «بين الأفرع»: what each branch the garage supplies needs, how much the garage can send now (shared in proportion
// to each branch's need when it cannot cover them all), and the orders: draft → sent → prepared → received. No stock
// is moved: Murabba records the transfer and the counts come in by import (owner, 2026-12-21). Need = (sales − stock)
// × (1 + margin) − asked already, in whole branch units (owner, 2026-12-22). Lines can be added by hand.
// Data: inventory_branch_needs / inventory_branch_pair_search / branch_order_* (20261270, 20261271).
function BranchOrders({ branches, buyerId, branchName }: { branches: Branch[]; buyerId: string; branchName: (id: string) => string }) {
    const [days, setDays] = useState<number>(7);
    const [margin, setMargin] = useState("10");
    const marginNum = Math.max(0, Number(margin) || 0);
    const [branch, setBranch] = useState(branches[0]?.id || "");
    const [needs, setNeeds] = useState<NeedLine[] | null>(null);
    const [orders, setOrders] = useState<BOrder[] | null>(null);
    const [qty, setQty] = useState<Record<string, string>>({});
    const [manual, setManual] = useState<Record<string, (Pair & { branch_id: string })[]>>({});
    const [filter, setFilter] = useState("");
    const [q, setQ] = useState("");
    const [found, setFound] = useState<Pair[] | null>(null);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        setBusy(true);
        /* eslint-disable @typescript-eslint/no-explicit-any -- the branch-order functions are not in the generated types */
        const [n, o] = await Promise.all([(supabase as any).rpc("inventory_branch_needs", { p_days: days, p_branches: null, p_margin: marginNum }), (supabase as any).rpc("branch_orders_list", { p_days: 60 })]);
        /* eslint-enable @typescript-eslint/no-explicit-any */
        setBusy(false);
        if (n.error || o.error) { showError("تعذّر التحميل", (n.error || o.error).message); return; }
        setNeeds(((n.data as { lines: NeedLine[] }) || { lines: [] }).lines || []); setOrders((o.data as BOrder[]) || []); setQty({});
    }, [days, marginNum]);
    useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

    // The manual search: every word, items the branch and the garage both have.
    useEffect(() => {
        const text = q.trim();
        if (text.length < 2) { const t = setTimeout(() => setFound(null), 0); return () => clearTimeout(t); }
        let live = true;
        const t = setTimeout(async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_branch_pair_search is not in the generated types
            const { data, error } = await (supabase as any).rpc("inventory_branch_pair_search", { p_branch: branch, p_q: text });
            if (!live) return;
            if (error) { showError("تعذّر البحث", error.message); return; }
            setFound((data as Pair[]) || []);
        }, 300);
        return () => { live = false; clearTimeout(t); };
    }, [q, branch]);

    const words = useMemo(() => searchWords(filter), [filter]);
    const auto = useMemo(() => (needs || []).filter(l => l.branch_id === branch), [needs, branch]);
    const extra = useMemo(() => (manual[branch] || []).filter(m => !auto.some(a => a.target_inventory_id === m.target_inventory_id)), [manual, branch, auto]);
    const shown = useMemo(() => auto.filter(l => matchesWords(words, l.name)), [auto, words]);
    const qOf = (l: NeedLine) => { const e = qty[l.target_inventory_id]; return e === undefined ? l.send_now : num(e); };
    const mOf = (m: Pair) => num(qty[m.target_inventory_id] ?? "0");
    const countBy = useMemo(() => { const c: Record<string, number> = {}; (needs || []).forEach(l => { c[l.branch_id] = (c[l.branch_id] || 0) + 1; }); return c; }, [needs]);
    const picked = [...auto.filter(l => qOf(l) > 0).map(l => ({ source_inventory_id: l.source_inventory_id, target_inventory_id: l.target_inventory_id, qty: qOf(l), need: l.need })),
        ...extra.filter(m => mOf(m) > 0).map(m => ({ source_inventory_id: m.source_inventory_id, target_inventory_id: m.target_inventory_id, qty: mOf(m), need: 0 }))];
    const shortBy = auto.filter(l => l.waiting > 0).length;

    const addManual = (p: Pair) => {
        if (auto.some(a => a.target_inventory_id === p.target_inventory_id) || extra.some(m => m.target_inventory_id === p.target_inventory_id)) {
            showError("موجودة بالجدول", `«${p.name}» موجودة، عدّل عددها بالجدول.`); return; }
        setManual(prev => ({ ...prev, [branch]: [...(prev[branch] || []), { ...p, branch_id: branch }] }));
        setQty(prev => ({ ...prev, [p.target_inventory_id]: "1" }));
        setQ(""); setFound(null);
    };
    const create = async () => {
        if (!picked.length) { showError("الطلب فارغ", "اكتب عدد لمادة وحدة على الأقل."); return; }
        setBusy(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- branch_order_create is not in the generated types
        const { error } = await (supabase as any).rpc("branch_order_create", { p_branch: branch, p_days: days, p_note: null, p_lines: picked });
        setBusy(false);
        if (error) { showError("ما انسوى الطلب", error.message); return; }
        showSuccess("انسوى الطلب", `${branchName(branch)}: ${picked.length} مادة (مسودة)`);
        setManual(prev => ({ ...prev, [branch]: [] }));
        load();
    };
    const move = async (o: BOrder, status: BOrder["status"]) => {
        if (status === "cancelled" && !(await showConfirm("إلغاء الطلب", `طلب رقم ${o.order_no} يتلغى.`, "إلغاء الطلب"))) return;
        setBusy(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- branch_order_set_status is not in the generated types
        const { error } = await (supabase as any).rpc("branch_order_set_status", { p_id: o.id, p_status: status });
        setBusy(false);
        if (error) { showError("ما تغيّر الطلب", error.message); return; }
        load();
    };
    const setLineQty = async (lineId: string, v: string) => {
        const n = Number(v.replace(/,/g, ""));
        if (!Number.isFinite(n) || n < 0) { showError("العدد غلط", "اكتب صفر أو أكثر."); return; }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- branch_order_set_qty is not in the generated types
        const { error } = await (supabase as any).rpc("branch_order_set_qty", { p_line: lineId, p_qty: n });
        if (error) { showError("ما انحفظ العدد", error.message); return; }
        load();
    };
    const print = (o: BOrder) => {
        const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
        const rowsHtml = o.lines.filter(l => l.qty > 0).map((l, i) => `<tr><td>${i + 1}</td><td class="n">${esc(l.name)}</td><td>${fmt(l.qty)}</td><td>${esc(l.unit)}</td><td>${fmt(l.branch_qty)} ${esc(l.branch_unit)}</td></tr>`).join("");
        const w = window.open("", "_blank");
        if (!w) { showError("ما انفتحت الطباعة", "اسمح للنوافذ المنبثقة بالمتصفح."); return; }
        w.document.write(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>مستند نقل ${o.order_no}</title><style>
            body{font-family:Tahoma,Arial,sans-serif;margin:28px;color:#000} h1{font-size:18px;margin:0 0 6px} .m{display:flex;justify-content:space-between;font-size:13px;margin:6px 0 16px}
            table{width:100%;border-collapse:collapse;font-size:13px} th,td{border:1px solid #444;padding:6px 8px;text-align:center} th{background:#eee} td.n{text-align:right}
            .sig{margin-top:40px;display:flex;justify-content:space-between;font-size:13px}</style></head><body>
            <h1>مستند نقل بضاعة رقم ${o.order_no}</h1>
            <div class="m"><span>من: ${esc(branchName(o.supplier_branch_id))}</span><span>إلى: ${esc(branchName(o.branch_id))}</span><span>التاريخ: ${new Date(o.prepared_at || o.created_at).toLocaleDateString("en-GB")}</span></div>
            <div class="m"><span>الحالة: ${STATUS[o.status].label}</span>${o.prepared_by ? `<span>جهّزه: ${esc(o.prepared_by)}</span>` : ""}</div>
            <table><thead><tr><th>ت</th><th>المادة</th><th>العدد</th><th>الوحدة</th><th>يستلم الفرع</th></tr></thead><tbody>${rowsHtml}</tbody></table>
            <div class="sig"><span>المسلّم (الكراج): ................</span><span>المستلم (${esc(branchName(o.branch_id))}): ................</span></div>
            <script>window.onload=()=>{window.print();}</script></body></html>`);
        w.document.close();
    };
    const qtyInput = (id: string, value: string, label: string) => <input inputMode="decimal" dir="ltr" value={value} onChange={e => setQty(prev => ({ ...prev, [id]: e.target.value }))}
        className="input-field w-20 py-1 text-sm font-bold" aria-label={`يتحوّل هسه: ${label}`} />;
    const th = "p-2.5 whitespace-nowrap";
    const td = "p-2.5 tabular-nums";

    return <div className="space-y-3">
        <div className="glass-card rounded-2xl p-3 flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted-foreground">يجهّز: <b className="text-foreground">{branchName(buyerId)}</b></span>
            <Pills size="sm" label="الفرع" value={branch} onChange={setBranch} options={branches.map(b => ({ v: b.id, label: branchLabel(b.name), count: countBy[b.id] || 0 }))} />
            <Pills size="sm" label="مبيعات آخر" value={days} onChange={(d: number) => setDays(d)} options={BDAYS.map(d => ({ v: d, label: `${d} يوم` }))} />
            <label className="flex items-center gap-2 text-sm"><span className="text-muted-foreground">الهامش %</span>
                <input inputMode="decimal" dir="ltr" value={margin} onChange={e => setMargin(e.target.value)} className="input-field w-16 py-1 text-sm" /></label>
            <button type="button" onClick={load} className="p-2 rounded-xl bg-muted border border-border ms-auto" title="تحديث" aria-label="تحديث">{busy ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}</button>
        </div>

        <SalesSource days={days} branches={[...branches.map(b => b.id), buyerId]} branchName={branchName} />

        {needs && <div className="glass-card rounded-2xl overflow-hidden">
            <div className="p-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border text-sm">
                <b>{branchName(branch)}</b>
                <span className="text-muted-foreground">{auto.length} مادة تحتاج{shortBy ? <> • <span className="text-amber-400">{shortBy} الكراج ما يكفيها</span></> : null}</span>
                <div className="relative ms-auto w-full md:w-64"><Search size={14} className="absolute top-1/2 -translate-y-1/2 right-2.5 text-muted-foreground" />
                    <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="فلترة الجدول بالاسم" className="input-field w-full py-1.5 pr-8 text-sm" /></div>
            </div>
            {auto.length === 0 && extra.length === 0 ? <div className="p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> {branchName(branch)} ما يحتاج شي من الكراج بهالفترة. تكدر تضيف مواد يدوياً من تحت.</div>
            : <div className="overflow-x-auto"><table className="w-full text-sm text-right">
                <thead className="bg-muted/60 text-muted-foreground"><tr>
                    <th className={th}>المادة</th><th className={th}>مبيعات الفرع</th><th className={th}>رصيد الفرع</th><th className={th}>طلب سابق</th>
                    <th className={th}>الاحتياج +{marginNum}%</th><th className={th}>رصيد الكراج</th><th className={th}>المتاح</th>
                    <th className={th}>يتحوّل هسه</th><th className={th}>ينتظر الشراء</th><th className={th}>الوحدة</th></tr></thead>
                <tbody>
                    {shown.map(l => { const v = qOf(l); return <tr key={l.target_inventory_id} className={`border-t border-border/60 ${v > 0 ? "" : "opacity-60"}`}>
                        <td className="p-2.5 font-bold">{l.name}{l.available <= 0 ? <span className="mr-2 text-[11px] font-normal text-rose-400">الكراج ما عنده</span>
                            : l.shared && <span className="mr-2 text-[11px] font-normal text-amber-400">مقسوم على الأفرع</span>}</td>
                        <td className={td} dir="ltr">{fmt(l.branch_sold)}</td><td className={td} dir="ltr">{fmt(l.branch_stock)}</td>
                        <td className={td} dir="ltr">{l.ordered ? fmt(l.ordered) : "—"}</td><td className={`${td} font-bold`} dir="ltr">{fmt(l.need)}</td>
                        <td className={td} dir="ltr">{fmt(l.garage_stock)}</td><td className={td} dir="ltr">{fmt(l.available)}</td>
                        <td className="p-2">{qtyInput(l.target_inventory_id, qty[l.target_inventory_id] ?? String(l.send_now), l.name)}</td>
                        <td className={`${td} ${l.need - v > 0 ? "text-amber-400" : ""}`} dir="ltr">{fmt(Math.max(l.need - v, 0))}</td><td className="p-2.5 text-muted-foreground">{l.unit}</td></tr>; })}
                    {extra.map(m => <tr key={m.target_inventory_id} className="border-t border-border/60 bg-sky-500/5">
                        <td className="p-2.5 font-bold">{m.name}<span className="mr-2 text-[11px] font-normal text-sky-400">يدوي</span></td>
                        <td className={td}>—</td><td className={td} dir="ltr">{fmt(m.branch_stock)}</td><td className={td}>—</td><td className={td}>—</td>
                        <td className={td} dir="ltr">{fmt(m.garage_stock)}</td><td className={td}>—</td>
                        <td className="p-2">{qtyInput(m.target_inventory_id, qty[m.target_inventory_id] ?? "0", m.name)}</td>
                        <td className="p-2.5"><button type="button" onClick={() => setManual(prev => ({ ...prev, [branch]: (prev[branch] || []).filter(x => x.target_inventory_id !== m.target_inventory_id) }))}
                            className="text-xs text-rose-400 hover:underline">شيل</button></td><td className="p-2.5 text-muted-foreground">{m.unit}</td></tr>)}
                </tbody></table></div>}
            <div className="p-3 border-t border-border space-y-2">
                <div className="relative md:w-96">
                    <Plus size={14} className="absolute top-1/2 -translate-y-1/2 right-2.5 text-muted-foreground" />
                    <input value={q} onChange={e => setQ(e.target.value)} placeholder="أضف مادة يدوياً: اكتب اسمها" className="input-field w-full py-1.5 pr-8 text-sm" aria-label="أضف مادة يدوياً" />
                    {found && <div className="absolute z-20 mt-1 w-full max-h-72 overflow-y-auto rounded-xl border border-border bg-background shadow-xl">
                        {found.length === 0 ? <div className="p-3 text-xs text-muted-foreground">ماكو مادة بهالاسم عند {branchName(branch)} والكراج سوه.</div>
                        : found.map(p => <button type="button" key={p.target_inventory_id} onClick={() => addManual(p)} className="w-full text-right px-3 py-2 text-sm hover:bg-muted border-b border-border/40 last:border-0">
                            <div className="font-bold">{p.name}</div>
                            <div className="text-xs text-muted-foreground">رصيد الفرع {fmt(p.branch_stock)} • رصيد الكراج {fmt(p.garage_stock)} {p.unit}</div></button>)}
                    </div>}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <span className="text-sm text-muted-foreground">{picked.length} مادة بالطلب</span>
                    <button type="button" onClick={create} disabled={busy || !picked.length} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold disabled:opacity-50 ms-auto">إنشاء طلب {branchName(branch)} من الكراج</button>
                </div>
            </div>
        </div>}

        <h3 className="font-bold pt-2">الطلبات</h3>
        {orders && (orders.length === 0 ? <div className="glass-card rounded-2xl p-6 text-center text-muted-foreground text-sm">ماكو طلبات بعد.</div>
            : orders.map(o => <div key={o.id} className="glass-card rounded-2xl p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                    <b>طلب {o.order_no}</b><span className="text-sm">{branchName(o.branch_id)}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-md ${STATUS[o.status].cls}`}>{STATUS[o.status].label}</span>
                    <span className="text-xs text-muted-foreground">{new Date(o.created_at).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}{o.created_by ? ` • ${o.created_by}` : ""}</span>
                    <div className="flex flex-wrap gap-1.5 ms-auto">
                        {o.status === "draft" && <button type="button" onClick={() => move(o, "sent")} disabled={busy} className="px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-bold">إرسال للكراج</button>}
                        {o.status === "sent" && <button type="button" onClick={() => move(o, "prepared")} disabled={busy} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold">جهّزه الكراج</button>}
                        {o.status === "prepared" && <button type="button" onClick={() => move(o, "received")} disabled={busy} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold">استلمه الفرع</button>}
                        {(o.status === "draft" || o.status === "sent") && <button type="button" onClick={() => move(o, "cancelled")} disabled={busy} className="px-3 py-1.5 rounded-lg border border-border text-xs font-bold">إلغاء</button>}
                        {o.status !== "cancelled" && <button type="button" onClick={() => print(o)} className="px-3 py-1.5 rounded-lg border border-border text-xs font-bold flex items-center gap-1"><Printer size={13} /> مستند نقل</button>}
                    </div>
                </div>
                <div className="overflow-x-auto"><table className="w-full text-xs text-right">
                    <thead className="text-muted-foreground"><tr><th className="p-1.5">المادة</th><th className="p-1.5">الاحتياج</th><th className="p-1.5">العدد</th><th className="p-1.5">يستلم الفرع</th></tr></thead>
                    <tbody>{o.lines.map(l => <tr key={l.id} className="border-t border-border/40">
                        <td className="p-1.5">{l.name}</td><td className="p-1.5" dir="ltr">{l.need ? `${fmt(l.need)} ${l.unit}` : "يدوي"}</td>
                        <td className="p-1.5">{o.status === "draft" || o.status === "sent"
                            ? <input inputMode="decimal" dir="ltr" defaultValue={String(l.qty)} onBlur={e => { if (Number(e.target.value) !== Number(l.qty)) setLineQty(l.id, e.target.value); }} className="input-field w-20 py-0.5 text-xs" aria-label={`العدد: ${l.name}`} />
                            : <span dir="ltr">{fmt(l.qty)}</span>} {l.unit}</td>
                        <td className="p-1.5" dir="ltr">{fmt(l.branch_qty)} {l.branch_unit}</td></tr>)}</tbody>
                </table></div>
            </div>))}
    </div>;
}
