"use client";

// «قطع لأوامر الورشة»: the spare-parts counter adds items from its own stock to an open work order of
// the workshop it serves (الصناعية). The item leaves the parts stock at once and comes back if the line is
// removed (migration 20261312_workshop_parts_lines). The lines live in work_order_branch_lines, not in the
// order itself, so the workshop's own edits never wipe them and its sales never count them.
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { showError, showSuccess } from "@/lib/alerts";
import { formatInventoryStock, getBaseUnit, packagingOptions } from "@/lib/inventory";
import { stockHits, useBranchStock, type StockItem } from "@/app/reception/components/serviceStock";
import { Search, Loader2, Wrench, Package, Plus, Trash2, Car, RefreshCw, ChevronLeft, Inbox } from "lucide-react";

type OpenOrder = {
    report_id: string; report_number: number; branch_id: string; branch_name: string; created_at: string;
    workflow_stage: string | null; customer: string | null; car: string | null; plate: string | null;
    lines: number; lines_total: number;
};
export type BranchLine = {
    id: string; report_id: string; source_branch_id: string; inventory_id: string; item_name: string; item_code: string | null;
    package_unit: string; quantity: number; unit_price: number; total_price: number; created_at: string;
};

const fmt = (n: number) => Math.round(Number(n || 0)).toLocaleString("en-US");
const fmtTime = (iso: string) => new Date(iso).toLocaleString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the new tables and functions are not in the generated types yet
const db = supabase as any;

export default function WorkshopPartsPage() {
    const { loading: authLoading } = useAuth();
    const [sources, setSources] = useState<{ id: string; name: string }[] | null>(null);
    const [source, setSource] = useState("");
    const [orders, setOrders] = useState<OpenOrder[] | null>(null);
    const [picked, setPicked] = useState<string | null>(null);
    const [filter, setFilter] = useState("");
    const [tick, setTick] = useState(0);

    // The branches whose stock this account may hand out (its own parts branch; Owner/Admin: every linked one).
    useEffect(() => {
        if (authLoading) return;
        (async () => {
            const { data: ids } = await db.rpc("workshop_parts_my_sources");
            const list = ((ids || []) as (string | { workshop_parts_my_sources: string })[]).map(x => typeof x === "string" ? x : x.workshop_parts_my_sources);
            if (!list.length) { setSources([]); return; }
            const { data: br } = await supabase.from("branches").select("id, name").in("id", list).order("name");
            const rows = (br || []) as { id: string; name: string }[];
            setSources(rows);
            setSource(s => s || rows[0]?.id || "");
        })();
    }, [authLoading]);

    useEffect(() => {
        if (!source) return;
        let alive = true;
        db.rpc("workshop_parts_open_orders", { p_source: source }).then(({ data, error }: { data: OpenOrder[] | null; error: { message: string } | null }) => {
            if (!alive) return;
            if (error) { showError("ما انقرت الأوامر", error.message); setOrders([]); return; }
            setOrders(data || []);
        });
        return () => { alive = false; };
    }, [source, tick]);
    // New orders open all day on the workshop floor: look again every 30 seconds.
    useEffect(() => { const t = setInterval(() => setTick(x => x + 1), 30000); return () => clearInterval(t); }, []);

    const shown = useMemo(() => {
        const q = filter.trim();
        if (!q) return orders || [];
        return (orders || []).filter(o => [String(o.report_number), o.customer, o.car, o.plate].some(v => (v || "").includes(q)));
    }, [orders, filter]);
    const current = (orders || []).find(o => o.report_id === picked) || null;

    if (authLoading || sources === null) {
        return <div className="min-h-[50vh] flex items-center justify-center"><Loader2 className="animate-spin text-rose-500 w-10 h-10" /></div>;
    }
    if (!sources.length) {
        return <div className="p-8 min-h-[50vh] flex flex-col items-center justify-center gap-2 font-ibm text-center" dir="rtl">
            <Package className="w-10 h-10 text-muted-foreground" />
            <p className="text-lg font-bold">هاي الشاشة لفرع قطع الغيار</p>
            <p className="text-muted-foreground text-sm">حسابك مو مربوط بفرع يوزّع قطع لأوامر الورشة.</p>
        </div>;
    }

    return (
        <div className="p-4 md:p-8 space-y-5 font-ibm animate-fade-in" dir="rtl">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
                <div>
                    <h1 className="text-2xl md:text-3xl font-display font-bold text-foreground">قطع لأوامر الورشة</h1>
                    <p className="text-muted-foreground mt-1">اختار سيارة مفتوحة بالورشة وضيف القطع من مخزنك. القطعة تنقص من مخزنك فوراً، وتطلع بفاتورة الزبون كجزء «قطع الغيار».</p>
                </div>
                <div className="flex gap-2 items-center">
                    {sources.length > 1 && (
                        <select value={source} onChange={e => { setSource(e.target.value); setPicked(null); }} className="input-field h-11 w-auto text-sm">
                            {sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                    )}
                    <button onClick={() => setTick(x => x + 1)} className="h-11 px-4 rounded-xl border border-border bg-card hover:bg-muted flex items-center gap-2 text-sm font-bold">
                        <RefreshCw size={16} /> تحديث
                    </button>
                </div>
            </div>

            <div className="grid lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] gap-4 items-start">
                {/* Open orders */}
                <div className={`glass-card rounded-2xl border border-border p-3 space-y-3 ${picked ? "hidden lg:block" : ""}`}>
                    <div className="relative">
                        <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                        <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="رقم الأمر، الزبون، السيارة، اللوحة" className="input-field w-full h-10 text-sm" style={{ paddingRight: "2.25rem" }} />
                    </div>
                    {orders === null ? <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-rose-500" /></div>
                        : !shown.length ? <div className="py-10 text-center text-muted-foreground text-sm flex flex-col items-center gap-2"><Inbox size={28} />ماكو أوامر مفتوحة بالورشة هسه</div>
                        : <ul className="space-y-2 max-h-[70vh] overflow-y-auto scrollbar-thin">
                            {shown.map(o => {
                                const on = o.report_id === picked;
                                return <li key={o.report_id}>
                                    <button onClick={() => setPicked(o.report_id)}
                                        className={`w-full text-right rounded-xl border p-3 transition-colors ${on ? "border-rose-500 bg-rose-500/10" : "border-border bg-card hover:bg-muted"}`}>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-bold text-foreground">#{o.report_number} · {o.customer || "—"}</span>
                                            <span className="text-xs text-muted-foreground">{fmtTime(o.created_at)}</span>
                                        </div>
                                        <div className="text-sm text-muted-foreground mt-1 flex items-center gap-1.5"><Car size={14} />{o.car || "—"}{o.plate ? ` · ${o.plate}` : ""}</div>
                                        <div className="text-xs mt-1.5 flex items-center justify-between">
                                            <span className="text-muted-foreground">{o.branch_name}</span>
                                            {o.lines > 0 && <span className="rounded-md bg-emerald-500/15 text-emerald-500 px-2 py-0.5 font-bold">{o.lines} قطعة · {fmt(o.lines_total)}</span>}
                                        </div>
                                    </button>
                                </li>;
                            })}
                        </ul>}
                </div>

                {/* The picked order */}
                {current
                    ? <OrderParts key={current.report_id} order={current} sourceId={source} onBack={() => setPicked(null)} onChanged={() => setTick(x => x + 1)} />
                    : <div className="hidden lg:flex glass-card rounded-2xl border border-dashed border-border p-10 flex-col items-center justify-center text-muted-foreground gap-2 min-h-[20rem]">
                        <Wrench size={28} /> اختار سيارة من القائمة
                    </div>}
            </div>
        </div>
    );
}

function OrderParts({ order, sourceId, onBack, onChanged }: { order: OpenOrder; sourceId: string; onBack: () => void; onChanged: () => void }) {
    const { items, loaded } = useBranchStock(sourceId);
    const [lines, setLines] = useState<BranchLine[] | null>(null);
    const [text, setText] = useState("");
    const [chosen, setChosen] = useState<StockItem | null>(null);
    const [unit, setUnit] = useState("");
    const [qty, setQty] = useState("1");
    const [busy, setBusy] = useState(false);

    const [linesTick, setLinesTick] = useState(0);
    const loadLines = () => setLinesTick(x => x + 1);
    useEffect(() => {
        let alive = true;
        db.from("work_order_branch_lines").select("*").eq("report_id", order.report_id).eq("source_branch_id", sourceId).order("created_at")
            .then(({ data }: { data: BranchLine[] | null }) => { if (alive) setLines(data || []); });
        return () => { alive = false; };
    }, [order.report_id, sourceId, linesTick]);

    const hits = useMemo(() => (text.trim().length >= 2 && !chosen ? stockHits(items, text, 8) : []), [items, text, chosen]);
    const options = chosen ? packagingOptions(chosen) : [];
    const unitPrice = options.find(o => o.unit === unit)?.price ?? null;
    const q = parseFloat(qty) || 0;
    const total = (lines || []).reduce((s, l) => s + Number(l.total_price || 0), 0);

    const pick = (item: StockItem) => { setChosen(item); setUnit(getBaseUnit(item)); setQty("1"); setText(item.name); };
    const clearPick = () => { setChosen(null); setText(""); setUnit(""); setQty("1"); };

    const add = async () => {
        if (!chosen || q <= 0) return;
        setBusy(true);
        const { error } = await db.rpc("workshop_parts_add", { p_report: order.report_id, p_inventory: chosen.id, p_unit: unit, p_qty: q });
        setBusy(false);
        if (error) { showError("ما انضافت", error.message); return; }
        showSuccess("انضافت", `${chosen.name} لأمر #${order.report_number}`);
        clearPick(); loadLines(); onChanged();
    };
    const remove = async (l: BranchLine) => {
        setBusy(true);
        const { error } = await db.rpc("workshop_parts_remove", { p_line: l.id });
        setBusy(false);
        if (error) { showError("ما انشالت", error.message); return; }
        loadLines(); onChanged();
    };

    return (
        <div className="glass-card rounded-2xl border border-border p-4 space-y-4">
            <div className="flex items-start justify-between gap-3">
                <div>
                    <button onClick={onBack} className="lg:hidden text-sm text-muted-foreground flex items-center gap-1 mb-2"><ChevronLeft size={16} className="rotate-180" /> الأوامر</button>
                    <h2 className="text-xl font-bold text-foreground">#{order.report_number} · {order.customer || "—"}</h2>
                    <p className="text-sm text-muted-foreground mt-0.5">{order.car || "—"}{order.plate ? ` · ${order.plate}` : ""} · {order.branch_name}</p>
                </div>
                <div className="text-left shrink-0">
                    <div className="text-xs text-muted-foreground">جزء قطع الغيار</div>
                    <div className="text-2xl font-bold text-emerald-500">{fmt(total)}</div>
                </div>
            </div>

            {/* Add */}
            <div className="rounded-xl border border-border bg-card p-3 space-y-3">
                <div className="relative">
                    <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                    <input value={text} onChange={e => { setText(e.target.value); if (chosen) setChosen(null); }} disabled={!loaded}
                        placeholder={loaded ? "ابحث بمخزنك: اسم القطعة أو الكود" : "يحمّل المخزن..."} className="input-field w-full h-11" style={{ paddingRight: "2.25rem" }} />
                    {hits.length > 0 && (
                        <ul className="absolute z-20 mt-1 w-full rounded-xl border border-border bg-popover shadow-xl max-h-72 overflow-y-auto">
                            {hits.map(h => <li key={h.id}>
                                <button onClick={() => pick(h)} className="w-full text-right px-3 py-2 hover:bg-muted flex items-center justify-between gap-2">
                                    <span className="font-bold text-sm">{h.name}{h.murabba_id || h.item_code ? <span className="text-muted-foreground font-normal"> · {h.murabba_id || h.item_code}</span> : null}</span>
                                    <span className={`text-xs shrink-0 ${Number(h.quantity || 0) > 0 ? "text-emerald-500" : "text-rose-400"}`}>{Number(h.quantity || 0) > 0 ? formatInventoryStock(h) : "نافد"}</span>
                                </button>
                            </li>)}
                        </ul>
                    )}
                </div>
                {chosen && (
                    <div className="flex flex-wrap items-end gap-2">
                        <label className="text-xs text-muted-foreground flex flex-col gap-1">التعبئة
                            <select value={unit} onChange={e => setUnit(e.target.value)} className="input-field h-10 w-auto text-sm">
                                {options.map(o => <option key={o.unit} value={o.unit}>{o.unit}{o.price !== null ? ` — ${fmt(o.price)}` : ""}</option>)}
                            </select>
                        </label>
                        <label className="text-xs text-muted-foreground flex flex-col gap-1">العدد
                            <input value={qty} onChange={e => setQty(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" className="input-field h-10 w-24 text-sm text-center" />
                        </label>
                        <div className="text-sm pb-2.5 text-muted-foreground">المبلغ: <b className="text-foreground">{unitPrice === null ? "—" : fmt(unitPrice * q)}</b></div>
                        <div className="flex-1" />
                        <button onClick={clearPick} className="h-10 px-3 rounded-xl border border-border text-sm">إلغاء</button>
                        <button onClick={add} disabled={busy || q <= 0 || unitPrice === null}
                            className="h-10 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold flex items-center gap-1.5">
                            {busy ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} أضف للأمر
                        </button>
                    </div>
                )}
                {chosen && unitPrice === null && <p className="text-xs text-rose-400">هاي التعبئة ما إلها سعر بالمخزن.</p>}
            </div>

            {/* Lines */}
            {lines === null ? <div className="py-6 flex justify-center"><Loader2 className="animate-spin text-rose-500" /></div>
                : !lines.length ? <p className="text-center text-sm text-muted-foreground py-6">ما انضافت قطع لهذا الأمر بعد.</p>
                : <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead><tr className="text-muted-foreground text-xs border-b border-border">
                            <th className="text-right py-2 font-medium">القطعة</th><th className="py-2 font-medium">العدد</th>
                            <th className="py-2 font-medium">السعر</th><th className="py-2 font-medium">المبلغ</th><th />
                        </tr></thead>
                        <tbody>
                            {lines.map(l => {
                                return <tr key={l.id} className="border-b border-border/50">
                                    <td className="py-2 text-right"><div className="font-bold">{l.item_name}</div>{l.item_code && <div className="text-xs text-muted-foreground">{l.item_code}</div>}</td>
                                    <td className="py-2 text-center">{Number(l.quantity)} {l.package_unit}</td>
                                    <td className="py-2 text-center">{fmt(l.unit_price)}</td>
                                    <td className="py-2 text-center font-bold">{fmt(l.total_price)}</td>
                                    <td className="py-2 text-left">
                                        <button onClick={() => remove(l)} disabled={busy} aria-label="شيل القطعة" title="شيلها وترجع للمخزن"
                                            className="p-2 rounded-lg text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"><Trash2 size={16} /></button>
                                    </td>
                                </tr>;
                            })}
                        </tbody>
                    </table>
                </div>}
        </div>
    );
}
