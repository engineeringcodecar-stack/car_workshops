"use client";

// Picking a group (المجموعة = inventory.category) or a company (الشركة = inventory.supplier) from the names already
// in the stock (owner, 2026-12-21): type to narrow, tap a name. A name that is not there is added only after
// «تأكيد» (it becomes a name of the stock once an item is saved with it). No dropdown: the names are pills.
import { useEffect, useMemo, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { showConfirm } from "@/lib/alerts";
import { foldText, matchesWords, searchWords } from "@/lib/textMatch";
import { Combobox } from "@/components/shared/Combobox";

export type NameCount = { name: string; items: number };
export type NameLists = { groups: NameCount[]; suppliers: NameCount[] };

const count = (values: (string | null | undefined)[]): NameCount[] => {
    const m = new Map<string, number>();
    values.forEach(v => { const k = (v || "").trim(); if (k) m.set(k, (m.get(k) ?? 0) + 1); });
    return [...m.entries()].map(([name, items]) => ({ name, items })).sort((a, b) => b.items - a.items || a.name.localeCompare(b.name, "ar"));
};

/** The groups and companies of every branch (inventory_group_lists, 20261265); until that is on the database,
 *  the ones of the items the page already has. */
export function useNameLists(fallback: { category?: string | null; supplier?: string | null }[]): NameLists {
    const local = useMemo(() => ({ groups: count(fallback.map(x => x.category)), suppliers: count(fallback.map(x => x.supplier)) }), [fallback]);
    const [server, setServer] = useState<NameLists | null>(null);
    useEffect(() => {
        let live = true;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inventory_group_lists is not in the generated types
        (supabase as any).rpc("inventory_group_lists", { p_branch: null }).then(({ data, error }: { data: NameLists | null; error: unknown }) => {
            if (live && !error && data) setServer({ groups: data.groups || [], suppliers: data.suppliers || [] });
        });
        return () => { live = false; };
    }, []);
    return server ?? local;
}

export function NamePicker({ label, value, names, onChange, what, max = 14 }: {
    label: string; value: string; names: NameCount[]; onChange: (v: string) => void;
    /** «مجموعة» / «شركة», for the messages. */
    what: string; max?: number;
}) {
    const [q, setQ] = useState("");
    const [picking, setPicking] = useState(!value);
    const words = searchWords(q);
    const shown = useMemo(() => (words.length ? names.filter(n => matchesWords(words, n.name)) : names).slice(0, max), [names, words, max]);
    const exact = names.find(n => foldText(n.name) === foldText(q));
    const pick = (v: string) => { onChange(v); setQ(""); setPicking(false); };
    const addNew = async () => {
        const v = q.trim().replace(/\s+/g, " ");
        if (!v) return;
        if (exact) { pick(exact.name); return; }
        if (await showConfirm(`${what} جديدة`, `«${v}» مو موجودة بأسماء المخزن. تضيفها ${what} جديدة؟`, "تأكيد", false)) pick(v);
    };
    const known = !value || names.some(n => n.name === value);
    return <div className="space-y-1.5">
        <span className="text-xs text-muted-foreground block">{label}</span>
        {!picking && value ? <div className="flex items-center gap-2 flex-wrap">
            <span className="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-sm font-bold flex items-center gap-1.5"><Check size={14} />{value}</span>
            {!known && <span className="text-[11px] text-amber-500 font-bold">اسم جديد</span>}
            <button type="button" onClick={() => setPicking(true)} className="text-xs font-bold text-rose-400">تغيير</button>
            <button type="button" onClick={() => { onChange(""); setPicking(true); }} className="text-muted-foreground hover:text-rose-400" aria-label={`بدون ${what}`}><X size={14} /></button>
        </div> : <>
            <input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (shown.length === 1) pick(shown[0].name); else addNew(); } }}
                placeholder={`ابحث أو اختار ${what}…`} aria-label={label} className="input-field w-full text-sm" />
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto" role="group" aria-label={label}>
                {shown.map(n => <button key={n.name} type="button" onClick={() => pick(n.name)} aria-pressed={n.name === value}
                    className={`px-2.5 py-1 rounded-full border text-xs font-bold whitespace-nowrap ${n.name === value ? "bg-rose-600 text-white border-rose-600" : "bg-card border-border hover:border-rose-500/50"}`}>
                    <bdi>{n.name}</bdi><span dir="ltr" className={`inline-block mr-1 tabular-nums ${n.name === value ? "text-white/80" : "text-muted-foreground"}`}>{n.items.toLocaleString("en-US")}</span></button>)}
                {q.trim() && !exact && <button type="button" onClick={addNew} className="px-2.5 py-1 rounded-full border border-dashed border-amber-500/60 text-amber-500 text-xs font-bold flex items-center gap-1">
                    <Plus size={12} />«{q.trim()}» {what} جديدة</button>}
                {!shown.length && !q.trim() && <span className="text-xs text-muted-foreground">ماكو أسماء بعد.</span>}
            </div>
            {value && <button type="button" onClick={() => { setQ(""); setPicking(false); }} className="text-xs text-muted-foreground">إلغاء (يبقى «{value}»)</button>}
        </>}
    </div>;
}

/** Murabba's «الشركة» / «المجموعة» on the add card: a list with a search box, and «…» beside it to write a new name
 *  (kept only after «تأكيد», like NamePicker). */
export function NameSelect({ label, value, names, onChange, what }: {
    label: string; value: string; names: NameCount[]; onChange: (v: string) => void; what: string;
}) {
    const [adding, setAdding] = useState(false);
    const [text, setText] = useState("");
    const known = names.some(n => foldText(n.name) === foldText(value));
    const options = [{ value: "", label: "—" }, ...(value && !known ? [{ value, label: `${value} (جديدة)` }] : []),
        ...names.map(n => ({ value: n.name, label: n.name, count: n.items }))];
    const addNew = async () => {
        const v = text.trim().replace(/\s+/g, " ");
        if (!v) return;
        const same = names.find(n => foldText(n.name) === foldText(v));
        if (same) { onChange(same.name); setAdding(false); setText(""); return; }
        if (!(await showConfirm(`${what} جديدة`, `«${v}» مو موجودة. تنضاف كاسم جديد؟`, "تأكيد كاسم جديد"))) return;
        onChange(v); setAdding(false); setText("");
    };
    return <div className="space-y-1.5">
        <div className="flex gap-1.5">
            <Combobox hideLabel label={label} value={value} options={options} onChange={onChange} className="flex-1" />
            <button type="button" onClick={() => setAdding(a => !a)} aria-label={`${what} جديدة`} title={`${what} جديدة`}
                className="shrink-0 w-10 rounded-xl border border-border font-bold hover:bg-muted">…</button>
        </div>
        {adding && <div className="flex gap-1.5">
            <input autoFocus value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addNew(); } }}
                placeholder={`اسم ${what} الجديدة`} className="input-field w-full text-sm" />
            <button type="button" onClick={addNew} className="shrink-0 px-3 rounded-xl border border-border text-sm font-bold hover:bg-muted">إضافة</button>
        </div>}
    </div>;
}
