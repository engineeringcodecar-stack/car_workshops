"use client";

// «طلب البضاعة» (owner, 2026-12-21; spec «فكرة تبويب طلب البضاعة»). Owner/Admin only, like «الملخص المخزني».
// Step 1 is «بلا مورد»: a purchase order is grouped by the company set on the item (inventory.supplier), so an item that
// sold with no company (or the placeholder «شركة 1»), or whose same-named items in the branches carry different
// companies, is reviewed here first. The company chosen is saved on the item itself (all its branches by default), so
// the summary and the reports gain too; an item that is not bought is left out of orders for good. Nothing is deleted.
// Data: inventory_order_review / inventory_set_supplier / inventory_set_order_excluded (20261268).

import { useCallback, useEffect, useMemo, useState } from "react";
import { Ban, Check, Loader2, RefreshCw, Truck } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { branchLabel } from "@/lib/branchLabel";
import { Pills } from "./summary/shared";
import { NameSelect, useNameLists } from "./NamePicker";

type Branch = { id: string; name: string };
type ReviewItem = { id: string; branch_id: string; supplier: string | null; quantity: number | null; unit: string | null; sales: number };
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
    const [rows, setRows] = useState<ReviewRow[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [view, setView] = useState<"no_supplier" | "conflict">("no_supplier");
    const [kind, setKind] = useState("all");
    const names = useNameLists([]);
    const branchName = useCallback((id: string) => branchLabel(branches.find(b => b.id === id)?.name || "—"), [branches]);

    const load = useCallback(async () => {
        setLoading(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_order_review is not in the generated types
        const { data, error } = await (supabase as any).rpc("inventory_order_review", { p_days: days });
        setLoading(false);
        if (error) { showError("تعذّر تحميل المراجعة", error.message); return; }
        setRows(((data as { rows: ReviewRow[] }) || { rows: [] }).rows || []);
    }, [days]);
    useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

    const inView = useMemo(() => (rows || []).filter(r => r.reason === view), [rows, view]);
    const counts = useMemo(() => {
        const c: Record<string, number> = { all: inView.length };
        inView.forEach(r => { const k = kindOf(r.name); c[k] = (c[k] || 0) + 1; });
        return c;
    }, [inView]);
    const shown = useMemo(() => inView.filter(r => kind === "all" || kindOf(r.name) === kind), [inView, kind]);
    const drop = (key: string) => setRows(prev => (prev || []).filter(r => r.key !== key));

    return <div className="space-y-4">
        <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                <h2 className="font-bold text-lg flex items-center gap-2 me-auto"><Truck size={18} className="text-rose-500" /> طلب البضاعة</h2>
                <Pills size="sm" label="مبيعات آخر" value={days} onChange={(d: number) => setDays(d)} options={DAYS.map(d => ({ v: d, label: `${d} يوم` }))} />
                <button type="button" onClick={load} className="p-2 rounded-xl bg-muted border border-border" title="تحديث" aria-label="تحديث"><RefreshCw size={16} /></button>
            </div>
            {/* Sub-tabs; «من الشركات» and «بين الأفرع» come in the next steps, once the companies are right. */}
            <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                <button type="button" aria-pressed={view === "no_supplier"} onClick={() => { setView("no_supplier"); setKind("all"); }}
                    className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${view === "no_supplier" ? "bg-rose-600 text-white border-rose-600" : "border-border"}`}>
                    بلا مورد {rows && <span className="opacity-80">({(rows || []).filter(r => r.reason === "no_supplier").length})</span>}</button>
                <button type="button" aria-pressed={view === "conflict"} onClick={() => { setView("conflict"); setKind("all"); }}
                    className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${view === "conflict" ? "bg-rose-600 text-white border-rose-600" : "border-border"}`}>
                    شركة تختلف بين الأفرع {rows && <span className="opacity-80">({(rows || []).filter(r => r.reason === "conflict").length})</span>}</button>
            </div>
            <p className="text-xs text-muted-foreground">{view === "no_supplier"
                ? "مواد انباعت وما إلها شركة (أو «شركة 1»). اختار شركتها وتنحفظ على المادة بالمخزن، أو استثنِها إذا ما تنشترى."
                : "نفس المادة مسجلة على شركات مختلفة بالأفرع. اختار الشركة الصحيحة وتنحفظ على المادة بكل الأفرع."}</p>
            {inView.length > 0 && <Pills size="sm" scroll label="النوع" value={kind} onChange={setKind}
                options={[{ v: "all", label: "الكل", count: counts.all }, ...KINDS.filter(k => counts[k.key]).map(k => ({ v: k.key, label: k.label, count: counts[k.key] })),
                    ...(counts.other ? [{ v: "other", label: "غيرها", count: counts.other }] : [])]} />}
        </div>

        {loading && !rows ? <div className="p-10 text-center text-muted-foreground"><Loader2 className="inline animate-spin" /></div>
            : shown.length === 0 ? <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground"><Check className="inline text-emerald-400 ml-1" size={18} /> ماكو مواد هنا.</div>
            : <div className="space-y-2">{shown.map(r => <ReviewCard key={r.key} row={r} branchName={branchName} suppliers={names.suppliers} onDone={() => drop(r.key)} />)}</div>}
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
