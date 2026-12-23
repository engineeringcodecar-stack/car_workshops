"use client";

// «استيراد وتحديث» (0-ب): any file from المربع. Screens, each with «رجوع» and kept in the address
// (?tab=import&step=…&pt=…): the branch and the file → «ربط الأعمدة» → the preview by tabs → applied.
// An item is found by its name inside the branch (src/lib/murabbaImport.ts), never by «ت».
import { branchLabel } from "@/lib/branchLabel";
import { type ChangeEvent, useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { ArrowRight, Check, CircleHelp, ClipboardPaste, FileUp, Info, Loader2, Upload } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { NamePicker, useNameLists } from "./NamePicker";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import {
    buildLines, fileColumns, findHeaderRow, guessMapping, headersKeyOf, IMPORT_FIELDS, mappingCheck, priceChanges, rowsToApply,
    type Column, type FieldKey, type Line, type Mapping, type StockItem,
} from "@/lib/murabbaImport";

type Branch = { id: string; name: string };
type Step = "upload" | "map" | "preview" | "done";
type PreviewTab = "matched" | "new" | "duplicate" | "error" | "missing";
type ApplyMode = "quantities" | "prices" | "all";

const STOCK_FIELDS = "id,name,murabba_id,category,supplier,quantity,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,sell_price,purchase_price,purchase_currency,last_purchase_price,price_wholesale,special_price,price_unit1,price_unit2,price_unit3";
const NEW_FIELDS = ",murabba_name,murabba_code,needs_packaging"; // 20261255
const TAB_LABEL: Record<PreviewTab, string> = { matched: "طابقت", new: "جديدة", duplicate: "مكرر", error: "غير مطابقة", missing: "موجودة عدنا ومو بالملف" };
const MODE_LABEL: Record<ApplyMode, string> = { quantities: "الكميات بس", prices: "الأسعار بس", all: "الكل" };
const PAGE = 150;
const n = (v: number | null | undefined) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 3 }));

/** The address keeps the screen: «رجوع» of the browser goes back one screen. */
function readParams() {
    if (typeof window === "undefined") return { step: "upload" as Step, pt: "matched" as PreviewTab };
    const q = new URLSearchParams(window.location.search);
    return { step: (q.get("step") as Step) || "upload", pt: (q.get("pt") as PreviewTab) || "matched" };
}
function writeParams(step: Step, pt: PreviewTab, push: boolean) {
    const q = new URLSearchParams(window.location.search);
    q.set("tab", "import");
    if (step === "upload") q.delete("step"); else q.set("step", step);
    if (step === "preview") q.set("pt", pt); else q.delete("pt");
    const url = `${window.location.pathname}?${q.toString()}`;
    if (push) window.history.pushState(null, "", url); else window.history.replaceState(null, "", url);
}

/** canPrices: the account sees sell and purchase prices; without it only «الكميات بس» (no prices shown). */
export default function MurabbaImport({ branches, defaultBranch, onApplied, canPrices = true }: { branches: Branch[]; defaultBranch: string; onApplied: () => void; canPrices?: boolean }) {
    const [branchId, setBranchId] = useState(defaultBranch || branches[0]?.id || "");
    const branchName = branchLabel(branches.find(b => b.id === branchId)?.name);
    const [step, setStepState] = useState<Step>("upload");
    const [tab, setTabState] = useState<PreviewTab>("matched");
    const [fileName, setFileName] = useState("");
    const [book, setBook] = useState<XLSX.WorkBook | null>(null);
    const [sheet, setSheet] = useState("");
    const [matrix, setMatrix] = useState<unknown[][]>([]);
    const [headerRow, setHeaderRow] = useState(0);
    const [mapping, setMapping] = useState<Mapping>({});
    const [presetUsed, setPresetUsed] = useState<string | null>(null);
    const [editMap, setEditMap] = useState(true);
    const [items, setItems] = useState<StockItem[] | null>(null);
    const [schemaReady, setSchemaReady] = useState(true);
    const [choices, setChoices] = useState<Record<number, string>>({});
    const [paste, setPaste] = useState("");
    const [shown, setShown] = useState(PAGE);
    const [busy, setBusy] = useState(false);
    const [lastImport, setLastImport] = useState<string | null | undefined>(undefined);
    const [result, setResult] = useState<{ mode: ApplyMode; counts: Record<string, number> } | null>(null);
    // New items' group and company (owner, 2026-12-21): a name of the file that is not a name of the stock is
    // picked from the stock's names, or kept as a new name after «تأكيد». Key «g:name» / «s:name» → the name used.
    const [nameMap, setNameMap] = useState<Record<string, string>>({});

    // The screen follows the address (the browser's back button), and comes back to the start without a file.
    useEffect(() => {
        const sync = () => { const p = readParams(); setStepState(p.step); setTabState(p.pt); };
        sync();
        window.addEventListener("popstate", sync);
        return () => window.removeEventListener("popstate", sync);
    }, []);
    const go = (s: Step, push = true) => { setStepState(s); writeParams(s, tab, push); };
    const goTab = (t: PreviewTab) => { setTabState(t); setShown(PAGE); writeParams("preview", t, false); };
    const effectiveStep: Step = !matrix.length && step !== "done" ? "upload" : step;

    // The branch's items (all of them: the match is by name) and its last import.
    const loadItems = useCallback(async () => {
        if (!branchId) return;
        setItems(null);
        const all: StockItem[] = [];
        let extra = NEW_FIELDS;
        type Page = { data: StockItem[] | null; error: { code?: string; message: string } | null };
        const page = async (fields: string, from: number) =>
            (await supabase.from("inventory").select(fields).eq("branch_id", branchId).order("name").range(from, from + 999)) as unknown as Page;
        for (let from = 0; from < 20000; from += 1000) {
            let { data, error } = await page(STOCK_FIELDS + extra, from);
            if (error && error.code === "42703" && extra) { extra = ""; setSchemaReady(false); ({ data, error } = await page(STOCK_FIELDS, from)); }
            if (error) { showError("تعذر تحميل مواد الفرع", error.message); return; }
            all.push(...(data || []).map(i => ({ ...i, murabba_name: i.murabba_name ?? null, murabba_code: i.murabba_code ?? null, needs_packaging: !!i.needs_packaging })));
            if (!data || data.length < 1000) break;
        }
        setItems(all);
        const { data } = await supabase.rpc("inventory_import_status" as never);
        const row = Array.isArray(data) ? (data as { branch_id: string; last_import_at: string | null }[]).find(r => r.branch_id === branchId) : undefined;
        setLastImport(row ? row.last_import_at : undefined);
    }, [branchId]);
    useEffect(() => { loadItems(); }, [loadItems]);

    const columns: Column[] = useMemo(() => (matrix.length ? fileColumns(matrix, headerRow) : []), [matrix, headerRow]);
    const check = useMemo(() => mappingCheck(mapping), [mapping]);

    // A new file (or sheet, or header row): the saved mapping of this branch for the same headers, else a guess.
    const prepare = useCallback(async (m: unknown[][], row: number) => {
        const cols = fileColumns(m, row);
        const key = headersKeyOf(cols);
        const { data } = await supabase.from("import_column_presets" as never).select("mapping,updated_by,updated_at").eq("branch_id", branchId).eq("headers_key", key).maybeSingle();
        const preset = data as { mapping: Mapping; updated_by: string | null; updated_at: string } | null;
        if (preset?.mapping) {
            setMapping(Object.fromEntries(cols.map(c => [c.index, (preset.mapping as Record<string, FieldKey>)[c.index] || "ignore"])));
            setPresetUsed(`${preset.updated_by || ""} ${new Date(preset.updated_at).toLocaleDateString("en-GB")}`.trim());
            setEditMap(false);
        } else {
            setMapping(guessMapping(cols));
            setPresetUsed(null);
            setEditMap(true);
        }
    }, [branchId]);

    const openMatrix = async (m: unknown[][], name: string) => {
        if (m.length < 2) { showError("الملف فارغ", "ماكو أسطر بالملف."); return; }
        const row = Math.max(0, findHeaderRow(m));
        setMatrix(m); setHeaderRow(row); setFileName(name); setChoices({}); setResult(null);
        await prepare(m, row);
        go("map");
    };
    const sheetMatrix = (wb: XLSX.WorkBook, s: string) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[s], { header: 1, defval: "", raw: true, blankrows: false });

    const chooseFile = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        try {
            const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
            // The sheet whose header row has most known names.
            const scored = wb.SheetNames.map(s => { const m = sheetMatrix(wb, s); const r = findHeaderRow(m); return { s, m, score: r < 0 ? 0 : (m[r] || []).length }; });
            const best = scored.sort((a, b) => b.score - a.score)[0];
            setBook(wb); setSheet(best.s);
            await openMatrix(best.m, file.name);
        } catch {
            showError("ملف غير صالح", "تعذر قراءة الملف. اختر ملف Excel (xlsx أو xls) من المربع.");
        }
    };
    const usePaste = async () => {
        const rows = paste.split(/\r?\n/).map(l => l.split("\t"));
        setBook(null); setSheet("");
        await openMatrix(rows.filter(r => r.some(c => c.trim())), "جدول ملصوق");
    };
    const pickSheet = async (s: string) => { if (!book) return; const m = sheetMatrix(book, s); setSheet(s); const r = Math.max(0, findHeaderRow(m)); setMatrix(m); setHeaderRow(r); await prepare(m, r); };
    const moveHeader = async (d: number) => { const r = Math.min(Math.max(0, headerRow + d), matrix.length - 2); setHeaderRow(r); await prepare(matrix, r); };

    const confirmMapping = async () => {
        if (check.errors.length) return;
        const { error } = await supabase.rpc("save_import_preset" as never, { p_branch: branchId, p_key: headersKeyOf(columns), p_headers: columns.map(c => c.header), p_mapping: mapping } as never);
        if (error && !/save_import_preset|schema cache|does not exist/i.test(error.message)) showError("ما انحفظ الربط", error.message);
        go("preview");
    };

    const built = useMemo(() => (items && matrix.length ? buildLines(matrix, headerRow, mapping, items, branchName, choices) : null), [items, matrix, headerRow, mapping, branchName, choices]);
    const byTab = useMemo(() => {
        const g: Record<PreviewTab, Line[]> = { matched: [], new: [], duplicate: [], error: [], missing: [] };
        built?.lines.forEach(l => g[l.status].push(l));
        return g;
    }, [built]);
    const names = useNameLists(items ?? NO_ITEMS);
    const unknownNames = useMemo(() => {
        const g = new Set(names.groups.map(x => x.name)), sp = new Set(names.suppliers.map(x => x.name));
        const out: { key: string; kind: "g" | "s"; name: string; lines: number }[] = [];
        const add = (kind: "g" | "s", name: string) => {
            if (!name || (kind === "g" ? g : sp).has(name)) return;
            const key = `${kind}:${name}`, hit = out.find(x => x.key === key);
            if (hit) hit.lines++; else out.push({ key, kind, name, lines: 1 });
        };
        byTab.new.forEach(l => { if (l.fresh) { add("g", l.fresh.category.trim()); add("s", l.fresh.supplier.trim()); } });
        return out;
    }, [byTab.new, names]);
    const unresolved = unknownNames.filter(x => !nameMap[x.key]);
    const mapped = (kind: "g" | "s", v: string) => nameMap[`${kind}:${v.trim()}`] ?? v.trim();
    const changed = byTab.matched.filter(l => l.newQty !== null && l.newQty !== undefined && Number(l.oldQty ?? 0) !== l.newQty).length;

    const apply = async (mode: ApplyMode) => {
        if (!built) return;
        if (mode === "all" && unresolved.length) {
            showError("أسماء جديدة تحتاج تأكيد", `${unresolved.length.toLocaleString("en-US")} اسم مجموعة أو شركة بالملف مو موجود بالمخزن: اختار اسم موجود أو أكّده كاسم جديد (تبويب «جديدة»).`);
            goTab("new"); return;
        }
        const lines = built.lines.map(l => (l.fresh ? { ...l, fresh: { ...l.fresh, category: mapped("g", l.fresh.category), supplier: mapped("s", l.fresh.supplier) } } : l));
        const rows = rowsToApply(lines, mode);
        if (!rows.length) { showError("ماكو شي ينطبق", "ولا سطر يتطبق بهذا الوضع."); return; }
        const parts = [
            mode !== "prices" && `${changed.toLocaleString("en-US")} رصيد يتغيّر (كل تغيير ينكتب حركة «استيراد من المربع» باسمك)`,
            mode !== "quantities" && `أسعار ${byTab.matched.length.toLocaleString("en-US")} مادة مطابقة`,
            mode === "all" && `${byTab.new.length.toLocaleString("en-US")} مادة جديدة`,
        ].filter(Boolean);
        const ok = await showConfirm(`تطبيق «${MODE_LABEL[mode]}» على ${branchName}`,
            `${parts.join("، ")}. المكرر وغير المطابق ما ينطبق، والمواد اللي مو بالملف ما تنمسح.`, "تطبيق", false);
        if (!ok) return;
        setBusy(true);
        try {
            const preview = built.lines.map(l => ({ r: l.row, n: l.name, s: l.status, id: l.item?.id ?? null, o: l.oldQty ?? null, q: l.newQty ?? null, why: l.reason ?? null }));
            const { data, error } = await supabase.rpc("apply_murabba_import" as never, { p_branch: branchId, p_mode: mode, p_file: fileName, p_rows: rows, p_preview: { file: fileName, header_row: headerRow + 1, mapping, lines: preview } } as never);
            if (error) throw error;
            setResult({ mode, counts: (data || {}) as Record<string, number> });
            showSuccess("انطبق الاستيراد", `${MODE_LABEL[mode]}: ${branchName}`);
            go("done");
            onApplied();
            loadItems();
        } catch (e: unknown) {
            showError("ما انطبق الاستيراد", e instanceof Error ? e.message : (e as { message?: string })?.message || "ما انحفظ ولا سطر.");
        } finally { setBusy(false); }
    };

    const back = (to: Step) => <button onClick={() => go(to)} className="px-4 py-2 rounded-xl border border-border font-bold flex items-center gap-1.5"><ArrowRight size={16} />رجوع</button>;
    const days = lastImport ? Math.floor((Date.now() - new Date(lastImport).getTime()) / 86400000) : null;

    return <div className="max-w-6xl space-y-5">
        {/* The branch, always on top. */}
        <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold ml-1">الفرع:</span>
                {branches.map(b => <button key={b.id} disabled={effectiveStep !== "upload" && b.id !== branchId}
                    onClick={() => { setBranchId(b.id); setMatrix([]); go("upload", false); }}
                    className={`px-3 py-1.5 rounded-xl border text-sm font-bold disabled:opacity-40 ${b.id === branchId ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-muted-foreground"}`}>{branchLabel(b.name)}</button>)}
            </div>
            {!branchId && <p className="text-xs text-amber-400">اختار الفرع أول، بعدها ارفع الملف.</p>}
            {branchId && lastImport !== undefined && <p className={`text-xs ${days === null || days >= 7 ? "text-amber-400" : "text-muted-foreground"}`}>
                {lastImport ? `آخر تحديث لمخزن ${branchName}: قبل ${days} يوم (${new Date(lastImport).toLocaleDateString("en-GB")})` : `مخزن ${branchName} ما تحدّث من المربع بعد.`}
            </p>}
            {!schemaReady && <p className="text-xs text-amber-400">قاعدة البيانات ما بيها migration 20261255 بعد: المعاينة تشتغل، والتطبيق وحفظ الربط ما يشتغلن لحد ما ينطبق.</p>}
        </div>

        {effectiveStep === "upload" && <>
            <div className="glass-card rounded-2xl p-5 space-y-3">
                <h2 className="font-bold text-lg flex items-center gap-2"><Info size={18} className="text-sky-400" />شلون تحدّث المخزن من المربع</h2>
                <ol className="text-sm space-y-1.5 list-decimal pr-5 text-muted-foreground">
                    <li>بالمربع: <b className="text-foreground">عرض المواد</b> ← انسخ الجدول للإكسل واحفظه (أو زر <b className="text-foreground">تصدير</b>).</li>
                    <li>هنا: اختار الفرع فوك، وارفع الملف (أو الصق الجدول).</li>
                    <li>أكّد الأعمدة: كل عمود شنو هو. الربط ينحفظ للفرع، والمرة الجاية ينطبق وحده.</li>
                    <li>شوف المعاينة: اللي طابقت (القديم ← الجديد)، والجديدة، والمكرر، وغير المطابقة.</li>
                    <li>طبّق: الكميات بس، أو الأسعار بس، أو الكل. المواد اللي مو بالملف ما تنمسح.</li>
                </ol>
                <p className="text-xs text-muted-foreground">المطابقة بالاسم ضمن الفرع حرفياً مثل المربع (الأقواس والهمزة والتاء المربوطة كلها تفرق؛ بس الفراغات الزايدة وحالة الأحرف ما تفرق)، مو بـ«ت»: رقم «ت» بالمربع يتغيّر ويا الفلتر والحذف.</p>
            </div>
            <div className="grid md:grid-cols-2 gap-4">
                <label className="glass-card rounded-2xl p-5 space-y-3 cursor-pointer block">
                    <span className="font-bold flex items-center gap-2"><FileUp size={18} />ملف من المربع</span>
                    <span className="block text-xs text-muted-foreground">جدول «عرض المواد» المنسوخ، أو تقرير «تصدير» (.xls). سطر العناوين ينلكه وحده، والعناوين والمجاميع تنترك.</span>
                    <input type="file" accept=".xlsx,.xls,.csv,.html,.htm" onChange={chooseFile} disabled={!branchId || !items} className="block w-full text-sm file:ml-3 file:rounded-lg file:border-0 file:bg-rose-600 file:px-3 file:py-2 file:text-white" />
                    {!items && branchId && <span className="text-xs text-muted-foreground"><Loader2 size={12} className="inline animate-spin ml-1" />جارٍ تحميل مواد الفرع…</span>}
                </label>
                <div className="glass-card rounded-2xl p-5 space-y-3">
                    <span className="font-bold flex items-center gap-2"><ClipboardPaste size={18} />أو الصق الجدول</span>
                    <textarea value={paste} onChange={e => setPaste(e.target.value)} rows={4} className="input-field w-full text-xs font-mono" placeholder="انسخ الجدول من المربع والصقه هنا" dir="rtl" />
                    <button onClick={usePaste} disabled={!paste.trim() || !items} className="px-4 py-2 rounded-xl bg-rose-600 disabled:opacity-50 text-white font-bold text-sm"><Upload size={15} className="inline ml-1.5" />قراءة الجدول</button>
                </div>
            </div>
        </>}

        {effectiveStep === "map" && <div className="glass-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 className="font-bold text-lg">ربط الأعمدة</h2>
                    <p className="text-sm text-muted-foreground">{fileName} • سطر العناوين بالملف: {headerRow + 1}
                        <button onClick={() => moveHeader(-1)} className="mx-1.5 px-2 rounded border border-border">▲</button>
                        <button onClick={() => moveHeader(1)} className="px-2 rounded border border-border">▼</button></p>
                </div>
                {back("upload")}
            </div>
            {book && book.SheetNames.length > 1 && <div className="flex flex-wrap gap-2">{book.SheetNames.map(s =>
                <button key={s} onClick={() => pickSheet(s)} className={`px-3 py-1.5 rounded-xl border text-sm font-bold ${s === sheet ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-muted-foreground"}`}>{s}</button>)}</div>}
            {presetUsed && <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm flex flex-wrap items-center justify-between gap-2">
                <span><Check size={15} className="inline ml-1 text-emerald-400" />نفس عناوين المرة الماضية: انطبق الربط المحفوظ لـ{branchName} ({presetUsed}).</span>
                {!editMap && <button onClick={() => setEditMap(true)} className="px-3 py-1.5 rounded-lg border border-border font-bold text-xs">تعديل الربط</button>}
            </div>}
            {/* Laid out like the sheet itself (owner, 2026-12-21): one column per column of the file, its title on top,
                «هذا العمود هو…» under it, then its first values; the row of columns scrolls sideways. */}
            <div className="overflow-x-auto rounded-xl border border-border">
                <table className="text-sm text-right border-collapse">
                    <tbody>
                        <tr className="bg-muted/60">
                            <th className="sticky right-0 z-10 bg-muted p-2.5 text-xs text-muted-foreground whitespace-nowrap border-l border-border">العمود بالملف</th>
                            {columns.map(c => {
                                const known = (mapping[c.index] || "ignore") !== "ignore";
                                return <th key={c.index} className="p-2.5 min-w-[11rem] font-bold whitespace-nowrap border-l border-border/60">
                                    <span className="flex items-center justify-between gap-2">{c.header}
                                        {known ? <Check size={15} className="text-emerald-400 shrink-0" /> : <CircleHelp size={15} className="text-muted-foreground shrink-0" />}</span></th>;
                            })}
                        </tr>
                        <tr className="border-t border-border/70 align-top">
                            <th className="sticky right-0 z-10 bg-background p-2.5 text-xs text-muted-foreground font-normal whitespace-nowrap border-l border-border">هذا العمود هو…</th>
                            {columns.map(c => {
                                const f = mapping[c.index] || "ignore";
                                const hint = IMPORT_FIELDS.find(x => x.key === f)?.hint;
                                return <td key={c.index} className="p-2 border-l border-border/60">
                                    <select value={f} disabled={!editMap} onChange={e => setMapping(m => ({ ...m, [c.index]: e.target.value as FieldKey }))} className="input-field w-full py-1.5 text-sm" aria-label={`هذا العمود هو… (${c.header})`}>
                                        {IMPORT_FIELDS.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}
                                    </select>
                                    {hint && <div className="text-[11px] text-muted-foreground mt-1 max-w-[11rem]">{hint}</div>}
                                </td>;
                            })}
                        </tr>
                        {[0, 1, 2].map(r => <tr key={r} className="border-t border-border/40">
                            <th className="sticky right-0 z-10 bg-background p-2.5 text-xs text-muted-foreground font-normal whitespace-nowrap border-l border-border">{r === 0 ? "أول 3 قيم" : ""}</th>
                            {columns.map(c => <td key={c.index} className="p-2.5 text-xs text-muted-foreground border-l border-border/60 max-w-[14rem] truncate">{c.samples[r] ?? ""}</td>)}
                        </tr>)}
                    </tbody>
                </table>
            </div>
            {check.errors.length > 0 && <ul className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm list-disc pr-6 space-y-1">{check.errors.map(e => <li key={e}>{e}</li>)}</ul>}
            <div className="flex flex-wrap items-center gap-3">
                <button onClick={confirmMapping} disabled={check.errors.length > 0 || !items} className="px-5 py-2.5 rounded-xl bg-rose-600 disabled:opacity-50 text-white font-bold">تأكيد الأعمدة والمعاينة</button>
                <span className="text-xs text-muted-foreground">{check.canQty ? "يصير تحديث الكميات" : "ماكو عمود رصيد"} • {check.canPrice ? "يصير تحديث الأسعار" : "ماكو عمود سعر"}</span>
            </div>
        </div>}

        {effectiveStep === "preview" && built && <div className="space-y-4">
            <div className="glass-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 sticky top-2 z-10">
                <div><h2 className="font-bold text-lg">المعاينة: {branchName}</h2><p className="text-xs text-muted-foreground">{fileName} • {built.lines.length.toLocaleString("en-US")} سطر • {changed.toLocaleString("en-US")} رصيد يتغيّر</p></div>
                <div className="flex flex-wrap gap-2">
                    {back("map")}
                    <button onClick={() => apply("quantities")} disabled={busy || !check.canQty || !schemaReady} className="px-4 py-2 rounded-xl border border-sky-500/40 bg-sky-500/10 text-sky-300 font-bold disabled:opacity-40">الكميات بس</button>
                    {canPrices && <button onClick={() => apply("prices")} disabled={busy || !check.canPrice || !schemaReady} className="px-4 py-2 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-300 font-bold disabled:opacity-40">الأسعار بس</button>}
                    {canPrices && <button onClick={() => apply("all")} disabled={busy || !schemaReady} className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-40">{busy ? <Loader2 size={16} className="inline animate-spin" /> : "الكل"}</button>}
                </div>
            </div>
            {tab === "new" && unknownNames.length > 0 && <div className={`glass-card rounded-2xl p-4 space-y-3 border ${unresolved.length ? "border-amber-500/40" : "border-emerald-500/30"}`}>
                <div className="text-sm font-bold">{unresolved.length ? `أسماء بالملف مو موجودة بالمخزن (${unresolved.length.toLocaleString("en-US")} تحتاج قرار)` : "كل الأسماء الجديدة انحسمت"}</div>
                <p className="text-xs text-muted-foreground">لكل اسم: اختار اسم موجود من المخزن، أو «تأكيد كاسم جديد». المواد الجديدة ما تنضاف («الكل») لحد ما تنحسم كلها.</p>
                <div className="grid md:grid-cols-2 gap-3">{unknownNames.map(x => <div key={x.key} className="rounded-xl border border-border p-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-xs text-muted-foreground">{x.kind === "g" ? "مجموعة" : "شركة"} بالملف:</span><b>{x.name}</b>
                        <span className="text-xs text-muted-foreground">({x.lines.toLocaleString("en-US")} مادة)</span>
                        {nameMap[x.key] === x.name ? <span className="text-xs text-emerald-500 font-bold">انضافت كاسم جديد</span>
                            : !nameMap[x.key] && <button type="button" onClick={async () => { if (await showConfirm("اسم جديد", `تضيف «${x.name}» ${x.kind === "g" ? "مجموعة" : "شركة"} جديدة؟`, "تأكيد", false)) setNameMap(m => ({ ...m, [x.key]: x.name })); }}
                                className="ms-auto px-2.5 py-1 rounded-lg border border-amber-500/50 text-amber-500 text-xs font-bold">تأكيد كاسم جديد</button>}
                    </div>
                    <NamePicker label={x.kind === "g" ? "أو اختار مجموعة موجودة" : "أو اختار شركة موجودة"} what={x.kind === "g" ? "مجموعة" : "شركة"}
                        value={nameMap[x.key] && nameMap[x.key] !== x.name ? nameMap[x.key] : ""} names={x.kind === "g" ? names.groups : names.suppliers}
                        onChange={v => setNameMap(m => { const n = { ...m }; if (v) n[x.key] = v; else delete n[x.key]; return n; })} />
                </div>)}</div>
            </div>}
            <div className="flex flex-wrap gap-2">{(Object.keys(TAB_LABEL) as PreviewTab[]).map(t => {
                const count = t === "missing" ? built.missing.length : byTab[t].length;
                return <button key={t} onClick={() => goTab(t)} className={`px-4 py-2 rounded-xl border text-sm font-bold ${tab === t ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-muted-foreground"}`}>{TAB_LABEL[t]} ({count.toLocaleString("en-US")})</button>;
            })}</div>
            <div className="glass-card rounded-2xl border border-border overflow-auto max-h-[70vh]">
                <PreviewTable prices={canPrices} tab={tab} lines={byTab[tab]} missing={built.missing} shown={shown} choose={(row, id) => setChoices(c => ({ ...c, [row]: id }))}
                    nameOf={mapped} isNewName={(kind, v) => unknownNames.some(x => x.kind === kind && x.name === v.trim())} />
            </div>
            {(tab === "missing" ? built.missing.length : byTab[tab].length) > shown && <div className="text-center"><button onClick={() => setShown(s => s + PAGE * 2)} className="px-4 py-2 rounded-xl border border-border font-bold">عرض المزيد</button></div>}
        </div>}
        {effectiveStep === "preview" && !built && <div className="glass-card rounded-2xl p-10 text-center text-muted-foreground"><Loader2 className="inline animate-spin ml-2" />جارٍ المطابقة…</div>}

        {effectiveStep === "done" && result && <div className="glass-card rounded-2xl p-6 space-y-3">
            <h2 className="font-bold text-lg"><Check className="inline ml-1 text-emerald-400" />انطبق «{MODE_LABEL[result.mode]}» على {branchName}</h2>
            <ul className="text-sm space-y-1">
                {result.mode !== "prices" && <li>رصيد تغيّر: <b>{n(result.counts.quantities_changed)}</b> (بدون تغيير: {n(result.counts.quantities_same)})</li>}
                {result.mode !== "quantities" && <li>أسعار تحدّثت: <b>{n(result.counts.prices)}</b></li>}
                {result.mode === "all" && <li>مواد جديدة: <b>{n(result.counts.new)}</b>، منها تحتاج إكمال التعبئة: <b>{n(result.counts.needs_packaging)}</b></li>}
            </ul>
            <p className="text-xs text-muted-foreground">المعاينة انحفظت بسجل الاستيراد.</p>
            <button onClick={() => { setMatrix([]); go("upload"); }} className="px-4 py-2 rounded-xl border border-border font-bold">ملف ثاني</button>
        </div>}
    </div>;
}

const NO_ITEMS: StockItem[] = [];

function PreviewTable({ prices, tab, lines, missing, shown, choose, nameOf, isNewName }: { tab: PreviewTab; lines: Line[]; missing: StockItem[]; shown: number; choose: (row: number, id: string) => void;
    nameOf: (kind: "g" | "s", v: string) => string; isNewName: (kind: "g" | "s", v: string) => boolean; prices: boolean }) {
    const nameCell = (kind: "g" | "s", v: string | undefined) => {
        const raw = (v || "").trim(); if (!raw) return <span className="text-muted-foreground">—</span>;
        const to = nameOf(kind, raw);
        return <>{to}{isNewName(kind, raw) && (to === raw ? <span className="ms-1 text-[10px] text-amber-500 font-bold">جديد</span> : <span className="block text-[10px] text-muted-foreground">بالملف: {raw}</span>)}</>;
    };
    const head = (cols: string[]) => <thead className="bg-muted/60 text-muted-foreground sticky top-0 z-[1]"><tr>{cols.map(c => <th key={c} className="p-2.5 whitespace-nowrap">{c}</th>)}</tr></thead>;
    const empty = (cols: number) => <tr><td colSpan={cols} className="p-10 text-center text-muted-foreground">ماكو أسطر بهذا التبويب.</td></tr>;
    if (tab === "missing") return <table className="w-full text-sm text-right">{head(["المادة عدنا", "الرصيد", "ت القديم"])}
        <tbody>{missing.length === 0 ? empty(3) : missing.slice(0, shown).map(i => <tr key={i.id} className="border-t border-border/60"><td className="p-2.5">{i.name}</td><td className="p-2.5 tabular-nums">{n(i.quantity)} {i.base_unit || i.unit1}</td><td className="p-2.5 font-mono text-xs">{i.murabba_id || "—"}</td></tr>)}</tbody></table>;
    if (tab === "matched") return <table className="w-full text-sm text-right">{head(["السطر", "بالملف", "عدنا", "الرصيد: القديم ← الجديد", "الفرق", ...(prices ? ["الأسعار"] : [])])}
        <tbody>{lines.length === 0 ? empty(6) : lines.slice(0, shown).map(l => {
            const d = l.newQty === null || l.newQty === undefined ? null : l.newQty - Number(l.oldQty ?? 0);
            const changes = prices ? priceChanges(l) : [];
            return <tr key={l.row} className="border-t border-border/60">
                <td className="p-2.5 text-xs text-muted-foreground tabular-nums">{l.row}</td>
                <td className="p-2.5">{l.name}{l.stockText && <div className="text-xs text-muted-foreground">{l.stockText}</div>}</td>
                <td className="p-2.5 text-muted-foreground">{l.item?.name !== l.name ? l.item?.name : "نفس الاسم"}</td>
                <td className="p-2.5 tabular-nums whitespace-nowrap" dir="ltr">{n(l.oldQty)} → {n(l.newQty)} <span className="text-xs text-muted-foreground">{l.item?.base_unit || l.item?.unit1}</span></td>
                <td className={`p-2.5 tabular-nums font-bold ${d === null || Math.abs(d) < 1e-9 ? "text-muted-foreground" : d > 0 ? "text-emerald-400" : "text-rose-400"}`} dir="ltr">{d === null ? "—" : Math.abs(d) < 1e-9 ? "0" : `${d > 0 ? "+" : ""}${n(d)}`}</td>
                {prices && <td className="p-2.5 text-xs">{changes.length ? changes.map(p => <div key={p} dir="rtl">{p}</div>) : <span className="text-muted-foreground">بدون تغيير</span>}</td>}
            </tr>;
        })}</tbody></table>;
    if (tab === "new") return <table className="w-full text-sm text-right">{head(["السطر", "المادة", "المجموعة", "الشركة", "التعبئة", "الرصيد", ...(prices ? ["سعر العام"] : [])])}
        <tbody>{lines.length === 0 ? empty(7) : lines.slice(0, shown).map(l => <tr key={l.row} className="border-t border-border/60">
            <td className="p-2.5 text-xs text-muted-foreground tabular-nums">{l.row}</td><td className="p-2.5">{l.name}</td>
            <td className="p-2.5">{nameCell("g", l.fresh?.category)}</td><td className="p-2.5">{nameCell("s", l.fresh?.supplier)}</td>
            <td className="p-2.5">{l.fresh?.unit1 ? [l.fresh.unit1, l.fresh.unit2, l.fresh.unit3].filter(Boolean).join(" / ") : <span className="text-amber-400 font-bold">تحتاج إكمال التعبئة</span>}</td>
            <td className="p-2.5 tabular-nums">{l.fresh?.unit1 ? n(l.fresh.quantity) : <span className="text-xs text-muted-foreground">ما ينكتب لحد ما تنكمل{l.stockText ? ` (${l.stockText})` : ""}</span>}</td>
            {prices && <td className="p-2.5 tabular-nums">{n(l.prices.sell_price)}</td>}</tr>)}</tbody></table>;
    if (tab === "duplicate") return <table className="w-full text-sm text-right">{head(["السطر", "بالملف", "السبب", "اختار المادة"])}
        <tbody>{lines.length === 0 ? empty(4) : lines.slice(0, shown).map(l => <tr key={l.row} className="border-t border-border/60 align-top">
            <td className="p-2.5 text-xs text-muted-foreground tabular-nums">{l.row}</td><td className="p-2.5">{l.name}</td><td className="p-2.5 text-xs text-amber-300">{l.reason}</td>
            <td className="p-2.5"><div className="flex flex-wrap gap-1.5">{(l.candidates || []).map(c => <button key={c.id} onClick={() => choose(l.row, c.id)} className="px-2.5 py-1 rounded-lg border border-border text-xs hover:bg-muted text-right">{c.name}<span className="text-muted-foreground"> • {n(c.quantity)} • ت {c.murabba_id || "—"}</span></button>)}
                <button onClick={() => choose(l.row, "skip")} className="px-2.5 py-1 rounded-lg border border-rose-500/40 text-xs text-rose-300">اتركه</button></div></td></tr>)}</tbody></table>;
    return <table className="w-full text-sm text-right">{head(["السطر", "بالملف", "عدنا", "السبب"])}
        <tbody>{lines.length === 0 ? empty(4) : lines.slice(0, shown).map(l => <tr key={l.row} className="border-t border-border/60">
            <td className="p-2.5 text-xs text-muted-foreground tabular-nums">{l.row}</td><td className="p-2.5">{l.name}{l.stockText && <div className="text-xs text-muted-foreground">{l.stockText}</div>}</td>
            <td className="p-2.5 text-muted-foreground">{l.item?.name || "—"}</td><td className="p-2.5 text-xs text-rose-300">{l.reason}</td></tr>)}</tbody></table>;
}
