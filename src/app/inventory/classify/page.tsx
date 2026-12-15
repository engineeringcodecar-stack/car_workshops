"use client";

// «تصنيف المواد» (Owner and Admin; inventory summary, phase 1, migration 20261247).
// Every stock item gets a main category («زيوت» … «أخرى») and a brand. inventory_classify() fills them
// from the item's name and its old «الصنف» (inventory.category); this page shows what it could not place
// (no category, or «أخرى») so the owner can pick a category and brand for many items at once. Anything set
// here is marked classified_by_hand, and the automatic pass never changes it again («رجوع للتلقائي» undoes that).
// Also here: the brands (a value of the old «الصنف» becomes a brand only when the owner says so) and
// «سعر الدولار» (goal_settings.usd_rate) for items bought in dollars.
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckSquare, DollarSign, Hand, Loader2, Plus, RefreshCw, Search, Sparkles, Square, Tags, Undo2, Wand2 } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { attendanceMissing, dbMessage, enNum, rpc } from "@/lib/attendance";
import { supabase } from "@/lib/supabase";

type Category = { id: string; name: string; sort: number; is_service: boolean; items: number };
type Brand = { id: string; name: string; aliases: string[] };
type Source = { value: string; items: number; brand_id: string | null };
type Stats = { total: number; unclassified: number; by_hand: number; no_brand: number; usd_rate: number; categories: Category[]; sources: Source[] };
type Item = {
    id: string; name: string; item_code: string; category: string; branch_id: string | null; quantity: number | null;
    main_category_id: string | null; brand_id: string | null; classified_by_hand: boolean;
};
type Branch = { id: string; name: string };

/** «للمراجعة» = no category or «أخرى» (the page's default), «الكل», or one category. */
const REVIEW = "review", ALL = "all", NONE = "none";
const PAGE = 1000, SHOW_STEP = 200;
// The new tables are not in the generated types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const selCls = "px-3 py-2 rounded-xl bg-background border border-border text-sm";

export default function ClassifyPage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const [stats, setStats] = useState<Stats | null>(null);
    const [brands, setBrands] = useState<Brand[]>([]);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [items, setItems] = useState<Item[]>([]);
    const [missing, setMissing] = useState(false);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    // Filters: the category view and the branch are asked from the server, the rest is filtered here.
    const [view, setView] = useState(REVIEW);
    const [branch, setBranch] = useState("");
    const [brandF, setBrandF] = useState("");
    const [source, setSource] = useState("");
    const [q, setQ] = useState("");
    const [shown, setShown] = useState(SHOW_STEP);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    // The bulk bar: category ("" = keep) and brand ("keep" | "none" | a brand id).
    const [toCat, setToCat] = useState("");
    const [toBrand, setToBrand] = useState("keep");

    const otherId = stats?.categories.find(c => c.name === "أخرى")?.id;
    const catName = useMemo(() => new Map((stats?.categories || []).map(c => [c.id, c.name])), [stats]);
    const brandName = useMemo(() => new Map(brands.map(b => [b.id, b.name])), [brands]);
    const branchName = useMemo(() => new Map(branches.map(b => [b.id, b.name])), [branches]);

    const loadStats = useCallback(async () => {
        const { data, error, status } = await rpc("inventory_classify_stats");
        if (error) {
            if (attendanceMissing(error, status)) { setMissing(true); return null; }
            showError("تعذّر التحميل", dbMessage(error)); return null;
        }
        const s = data as Stats;
        setStats(s);
        const b = await db.from("brands").select("id,name,aliases").order("name");
        setBrands(((b.data || []) as Brand[]));
        return s;
    }, []);

    const loadItems = useCallback(async (s: Stats | null) => {
        if (!s) return;
        const other = s.categories.find(c => c.name === "أخرى")?.id;
        const out: Item[] = [];
        for (let from = 0; ; from += PAGE) {
            let req = db.from("inventory")
                .select("id,name,item_code,category,branch_id,quantity,main_category_id,brand_id,classified_by_hand")
                .order("name").order("id").range(from, from + PAGE - 1);
            if (view === REVIEW) req = other ? req.or(`main_category_id.is.null,main_category_id.eq.${other}`) : req.is("main_category_id", null);
            else if (view === NONE) req = req.is("main_category_id", null);
            else if (view !== ALL) req = req.eq("main_category_id", view);
            if (branch) req = req.eq("branch_id", branch);
            const { data, error } = await req;
            if (error) { showError("تعذّر تحميل المواد", dbMessage(error)); break; }
            out.push(...((data || []) as Item[]));
            if (!data || data.length < PAGE) break;
        }
        setItems(out);
        setSelected(new Set());
        setShown(SHOW_STEP);
    }, [view, branch]);

    const reload = useCallback(async () => {
        setLoading(true);
        const s = await loadStats();
        await loadItems(s);
        setLoading(false);
    }, [loadStats, loadItems]);

    useEffect(() => {
        if (!isManager) return;
        db.from("branches").select("id,name").order("name").then(({ data }: { data: Branch[] | null }) => setBranches(data || []));
    }, [isManager]);
    useEffect(() => { if (isManager) reload(); }, [isManager, reload]);

    const filtered = useMemo(() => {
        const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
        return items.filter(i =>
            (!brandF || (brandF === NONE ? !i.brand_id : i.brand_id === brandF)) &&
            (!source || i.category === source) &&
            words.every(w => `${i.name} ${i.item_code} ${i.category}`.toLowerCase().includes(w)));
    }, [items, q, brandF, source]);
    const visible = filtered.slice(0, shown);
    const allPicked = filtered.length > 0 && filtered.every(i => selected.has(i.id));
    const toggle = (id: string) => setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    const toggleAll = () => setSelected(allPicked ? new Set() : new Set(filtered.map(i => i.id)));
    const sourceValues = useMemo(() => Array.from(new Set(items.map(i => i.category))).sort((a, b) => a.localeCompare(b, "ar")), [items]);

    const apply = async () => {
        const ids = Array.from(selected);
        if (!ids.length) return;
        if (!toCat && toBrand === "keep") { showError("اختار شي", "اختار القسم أو البراند."); return; }
        const what = [toCat && `القسم «${catName.get(toCat)}»`, toBrand === NONE ? "بدون براند" : toBrand !== "keep" && `البراند «${brandName.get(toBrand)}»`].filter(Boolean).join(" و ");
        const ok = await showConfirm("تصنيف يدوي", `${enNum(ids.length)} مادة تصير ${what}. التصنيف التلقائي ما يغيّرها بعدين.`, "تطبيق");
        if (!ok) return;
        setBusy(true);
        const { data, error } = await rpc("inventory_classify_set", {
            p_ids: ids, p_category: toCat || null,
            p_brand: toBrand !== "keep" && toBrand !== NONE ? toBrand : null,
            p_brand_mode: toBrand === "keep" ? "keep" : toBrand === NONE ? "none" : "set",
        });
        setBusy(false);
        if (error) { showError("ما انحفظ", dbMessage(error)); return; }
        showSuccess("انحفظ", `${enNum(data?.changed ?? ids.length)} مادة.`);
        reload();
    };
    const resetAuto = async () => {
        const ids = items.filter(i => selected.has(i.id) && i.classified_by_hand).map(i => i.id);
        if (!ids.length) { showError("ماكو يدوي", "المواد المختارة كلها مصنفة تلقائياً."); return; }
        const ok = await showConfirm("رجوع للتلقائي", `${enNum(ids.length)} مادة ترجع للتصنيف التلقائي من اسمها.`, "رجوع");
        if (!ok) return;
        setBusy(true);
        const { error } = await rpc("inventory_classify_reset", { p_ids: ids });
        setBusy(false);
        if (error) { showError("ما صار", dbMessage(error)); return; }
        reload();
    };
    const runAuto = async () => {
        const ok = await showConfirm("التصنيف التلقائي", "يعيد تصنيف كل المواد من أسمائها. المواد المصنفة يدوياً تبقى مثل ما هي.", "تشغيل");
        if (!ok) return;
        setBusy(true);
        const { data, error } = await rpc("inventory_classify");
        setBusy(false);
        if (error) { showError("ما صار", dbMessage(error)); return; }
        showSuccess("تم", `تغيّرت ${enNum(data?.changed ?? 0)} مادة.`);
        reload();
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;

    const review = stats ? stats.unclassified + (stats.categories.find(c => c.name === "أخرى")?.items || 0) : 0;
    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-6xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Tags size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">تصنيف المواد</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "تصنيف المواد مو مفعّل على القاعدة بعد (migration 20261247)."
                        : stats ? `${enNum(stats.total)} مادة · ${enNum(review)} للمراجعة · ${enNum(stats.by_hand)} يدوي · ${enNum(stats.no_brand)} بدون براند` : "…"}</p></div>
            </div>
            {!missing && <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={runAuto} disabled={busy} className="px-4 py-2 rounded-xl bg-muted border border-border text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                    <Wand2 size={16} /> التصنيف التلقائي</button>
                <button type="button" onClick={reload} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث"><RefreshCw size={16} /></button>
            </div>}
        </header>

        {!missing && stats && <>
            {/* Items per category; a click shows that category. */}
            <section className="flex flex-wrap gap-2">
                <Chip active={view === REVIEW} onClick={() => setView(REVIEW)} label="للمراجعة" n={review} tone="amber" />
                <Chip active={view === NONE} onClick={() => setView(NONE)} label="غير مصنف" n={stats.unclassified} tone="amber" />
                {stats.categories.map(c => <Chip key={c.id} active={view === c.id} onClick={() => setView(c.id)} label={c.name} n={c.items} />)}
                <Chip active={view === ALL} onClick={() => setView(ALL)} label="الكل" n={stats.total} />
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <UsdRate rate={stats.usd_rate} onSaved={reload} />
                <NewBrand onSaved={reload} />
            </div>

            <section className="glass-card p-4 rounded-2xl space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[200px]">
                        <Search size={16} className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground" />
                        <input value={q} onChange={e => { setQ(e.target.value); setShown(SHOW_STEP); }} placeholder="بحث بالاسم أو الرمز أو الصنف"
                            className="w-full ps-9 pe-3 py-2 rounded-xl bg-background border border-border text-sm" />
                    </div>
                    <select value={branch} onChange={e => setBranch(e.target.value)} className={selCls} aria-label="الفرع">
                        <option value="">كل الفروع</option>
                        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                    <select value={brandF} onChange={e => { setBrandF(e.target.value); setShown(SHOW_STEP); }} className={selCls} aria-label="البراند">
                        <option value="">كل البراندات</option>
                        <option value={NONE}>بدون براند</option>
                        {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                    <select value={source} onChange={e => { setSource(e.target.value); setShown(SHOW_STEP); }} className={`${selCls} max-w-[220px]`} aria-label="الصنف القديم">
                        <option value="">كل قيم «الصنف»</option>
                        {sourceValues.map(v => <option key={v} value={v}>{v}</option>)}
                    </select>
                </div>

                {/* The bulk bar: shown while something is picked. */}
                {selected.size > 0 && <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30">
                    <span className="text-sm font-bold">{enNum(selected.size)} مختارة</span>
                    <select value={toCat} onChange={e => setToCat(e.target.value)} className={selCls} aria-label="القسم الجديد">
                        <option value="">القسم: بدون تغيير</option>
                        {stats.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                    <select value={toBrand} onChange={e => setToBrand(e.target.value)} className={selCls} aria-label="البراند الجديد">
                        <option value="keep">البراند: بدون تغيير</option>
                        <option value={NONE}>بدون براند</option>
                        {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                    <button type="button" onClick={apply} disabled={busy} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                        {busy ? <Loader2 size={16} className="animate-spin" /> : <Hand size={16} />} تطبيق</button>
                    <button type="button" onClick={resetAuto} disabled={busy} className="px-3 py-2 rounded-xl bg-muted border border-border text-sm flex items-center gap-2 disabled:opacity-50">
                        <Undo2 size={16} /> رجوع للتلقائي</button>
                    <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-muted-foreground underline ms-auto">إلغاء الاختيار</button>
                </div>}

                {loading ? <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>
                    : filtered.length === 0 ? <p className="py-10 text-center text-muted-foreground text-sm">{view === REVIEW ? "كل المواد مصنفة." : "ماكو مواد بهذا الفلتر."}</p>
                    : <div className="overflow-x-auto">
                        <table className="w-full min-w-[760px] text-sm">
                            <thead><tr className="text-muted-foreground text-xs border-b border-border">
                                <th className="p-2 w-8"><button type="button" onClick={toggleAll} aria-label="اختيار الكل" className="align-middle">
                                    {allPicked ? <CheckSquare size={18} className="text-rose-500" /> : <Square size={18} />}</button></th>
                                <th className="p-2 text-start">المادة</th>
                                <th className="p-2 text-start">الفرع</th>
                                <th className="p-2 text-start">الصنف القديم</th>
                                <th className="p-2 text-start">القسم</th>
                                <th className="p-2 text-start">البراند</th>
                                <th className="p-2 text-end">الكمية</th>
                            </tr></thead>
                            <tbody>{visible.map(i => {
                                const on = selected.has(i.id);
                                const cat = i.main_category_id ? catName.get(i.main_category_id) : null;
                                return <tr key={i.id} onClick={() => toggle(i.id)} className={`border-b border-border/50 cursor-pointer ${on ? "bg-rose-500/5" : "hover:bg-muted/40"}`}>
                                    <td className="p-2">{on ? <CheckSquare size={18} className="text-rose-500" /> : <Square size={18} className="text-muted-foreground" />}</td>
                                    <td className="p-2"><div className="font-bold">{i.name}</div><div className="text-[11px] text-muted-foreground tabular-nums" dir="ltr">{i.item_code}</div></td>
                                    <td className="p-2 text-xs">{i.branch_id ? branchName.get(i.branch_id) || "—" : "—"}</td>
                                    <td className="p-2 text-xs text-muted-foreground">{i.category}</td>
                                    <td className="p-2"><span className={`whitespace-nowrap px-2 py-0.5 rounded-full text-xs font-bold border ${!cat ? "bg-amber-500/10 text-amber-500 border-amber-500/30" : i.main_category_id === otherId ? "bg-muted text-muted-foreground border-border" : "bg-emerald-500/10 text-emerald-500 border-emerald-500/30"}`}>{cat || "غير مصنف"}</span>
                                        {i.classified_by_hand && <span className="ms-1 text-[10px] text-sky-500 font-bold" title="مصنف يدوياً: التصنيف التلقائي ما يغيّره">يدوي</span>}</td>
                                    <td className="p-2 text-xs">{i.brand_id ? brandName.get(i.brand_id) || "—" : <span className="text-muted-foreground">بدون براند</span>}</td>
                                    <td className="p-2 text-end tabular-nums" dir="ltr">{i.quantity == null ? "—" : enNum(Number(i.quantity))}</td>
                                </tr>;
                            })}</tbody>
                        </table>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-xs text-muted-foreground">
                            <span>{enNum(Math.min(shown, filtered.length))} من {enNum(filtered.length)}</span>
                            {shown < filtered.length && <button type="button" onClick={() => setShown(s => s + SHOW_STEP)} className="px-3 py-1.5 rounded-lg bg-muted border border-border font-bold">عرض المزيد</button>}
                        </div>
                    </div>}
            </section>

            <Sources sources={stats.sources} brandName={brandName} onSaved={reload} />
        </>}
    </div></main>;
}

function Chip({ active, onClick, label, n, tone }: { active: boolean; onClick: () => void; label: string; n: number; tone?: "amber" }) {
    return <button type="button" onClick={onClick}
        className={`px-3 py-1.5 rounded-full text-sm font-bold border flex items-center gap-1.5 ${active ? "bg-rose-600 text-white border-rose-600"
            : tone === "amber" && n > 0 ? "bg-amber-500/10 text-amber-500 border-amber-500/30" : "bg-card border-border text-foreground"}`}>
        {label} <span className={`text-xs tabular-nums ${active ? "text-white/80" : "text-muted-foreground"}`}>{enNum(n)}</span>
    </button>;
}

// «سعر الدولار»: purchase prices in dollars × this = dinars (goal_settings.usd_rate).
function UsdRate({ rate, onSaved }: { rate: number; onSaved: () => void }) {
    const [value, setValue] = useState(String(rate));
    const [busy, setBusy] = useState(false);
    useEffect(() => { setValue(String(rate)); }, [rate]);
    const n = Number(value);
    const save = async () => {
        if (!(n > 0)) { showError("السعر غير صحيح", "اكتب سعر الدولار بالدينار."); return; }
        setBusy(true);
        const { error } = await rpc("inventory_usd_rate_set", { p_rate: n });
        setBusy(false);
        if (error) { showError("ما انحفظ", dbMessage(error)); return; }
        showSuccess("انحفظ", `الدولار = ${enNum(n)} د.ع`);
        onSaved();
    };
    return <section className="glass-card p-4 rounded-2xl flex flex-wrap items-center gap-3">
        <DollarSign size={18} className="text-rose-500" />
        <label htmlFor="usd-rate" className="text-sm font-bold">سعر الدولار</label>
        <input id="usd-rate" type="number" min={1} step={1} value={value} onChange={e => setValue(e.target.value)} dir="ltr"
            className="w-28 px-3 py-2 rounded-xl bg-background border border-border text-sm text-center tabular-nums" />
        <span className="text-sm text-muted-foreground">د.ع</span>
        <button type="button" onClick={save} disabled={busy || !(n > 0) || n === Number(rate)}
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold disabled:opacity-50">
            {busy ? <Loader2 size={16} className="animate-spin" /> : "حفظ"}</button>
        <p className="text-xs text-muted-foreground basis-full">للمواد المشتراة بالدولار: سعر الشراء × هذا السعر = قيمتها بالدينار بالملخص المخزني.</p>
    </section>;
}

// «براند جديد»: a name and its other spellings (comma separated).
function NewBrand({ onSaved }: { onSaved: () => void }) {
    const [name, setName] = useState("");
    const [aliases, setAliases] = useState("");
    const [busy, setBusy] = useState(false);
    const save = async () => {
        if (!name.trim()) return;
        setBusy(true);
        const { data, error } = await rpc("brand_upsert", { p_name: name.trim(), p_aliases: aliases.split(/[,،]/).map(s => s.trim()).filter(Boolean) });
        setBusy(false);
        if (error) { showError("ما انحفظ", dbMessage(error)); return; }
        showSuccess("انحفظ البراند", `«${data?.name}» · تغيّرت ${enNum(data?.changed ?? 0)} مادة بالتصنيف التلقائي.`);
        setName(""); setAliases("");
        onSaved();
    };
    return <section className="glass-card p-4 rounded-2xl flex flex-wrap items-center gap-2">
        <Plus size={18} className="text-rose-500" />
        <span className="text-sm font-bold">براند جديد</span>
        <input value={name} onChange={e => setName(e.target.value)} placeholder="الاسم" className="w-36 px-3 py-2 rounded-xl bg-background border border-border text-sm" />
        <input value={aliases} onChange={e => setAliases(e.target.value)} placeholder="كتابات ثانية، بفاصلة" className="flex-1 min-w-[140px] px-3 py-2 rounded-xl bg-background border border-border text-sm" />
        <button type="button" onClick={save} disabled={busy || !name.trim()} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold disabled:opacity-50">
            {busy ? <Loader2 size={16} className="animate-spin" /> : "إضافة"}</button>
    </section>;
}

// The values of the old «الصنف» column: brands and suppliers mixed. A value that is a real brand becomes
// one with «هذا براند»; the rest stay «بدون براند».
function Sources({ sources, brandName, onSaved }: { sources: Source[]; brandName: Map<string, string>; onSaved: () => void }) {
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState("");
    const makeBrand = async (value: string) => {
        const ok = await showConfirm("هذا براند", `«${value}» يصير براند، وكل مادة صنفها «${value}» تاخذه (إلا المصنفة يدوياً).`, "إضافة");
        if (!ok) return;
        setBusy(value);
        const { error } = await rpc("brand_upsert", { p_name: value, p_aliases: [] });
        setBusy("");
        if (error) { showError("ما انحفظ", dbMessage(error)); return; }
        onSaved();
    };
    const unmapped = sources.filter(s => !s.brand_id).length;
    return <section className="glass-card p-4 rounded-2xl space-y-3">
        <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between gap-2 text-start">
            <span className="flex items-center gap-2 font-bold"><Sparkles size={18} className="text-rose-500" /> قيم «الصنف» القديم</span>
            <span className="text-xs text-muted-foreground">{enNum(sources.length)} قيمة · {enNum(unmapped)} بدون براند · {open ? "إخفاء" : "عرض"}</span>
        </button>
        {open && <>
            <p className="text-xs text-muted-foreground">عمود «الصنف» بالمخزن بي براندات وموردين. القيمة اللي هي براند فعلاً اضغط «هذا براند» عليها، والباقي يبقى «بدون براند».</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {sources.map(s => <div key={s.value} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-background/40 border border-border text-sm">
                    <span className="min-w-0"><span className="font-bold truncate block">{s.value}</span>
                        <span className="text-[11px] text-muted-foreground">{enNum(s.items)} مادة{s.brand_id && <> · براند <b className="text-emerald-500">{brandName.get(s.brand_id)}</b></>}</span></span>
                    {!s.brand_id && <button type="button" onClick={() => makeBrand(s.value)} disabled={!!busy}
                        className="shrink-0 px-2.5 py-1 rounded-lg bg-muted border border-border text-xs font-bold disabled:opacity-50">
                        {busy === s.value ? <Loader2 size={14} className="animate-spin" /> : "هذا براند"}</button>}
                </div>)}
            </div>
        </>}
    </section>;
}
