"use client";

// The pieces every screen of «الملخص المخزني» uses: the server calls (cached for the life of the page),
// the screen head (رجوع + the path), the one-line explanation with its (i), the choice pills, the table
// (header fixed while scrolling, sort by a column, search, a totals row, a card per row on phones) and the
// Excel export. No dropdowns and no accordions anywhere (owner, 2026-12-20): a choice is a row of pills,
// and opening something is a new screen kept in the address.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUp, ChevronLeft, Download, Info, Search, X } from "lucide-react";
import { showError } from "@/lib/alerts";
import { attendanceMissing, dbMessage, enNum, rpc } from "@/lib/attendance";
import { STICKY_HEAD } from "@/lib/salesLedger";
import { matchesWords, searchWords } from "@/lib/textMatch";

type RpcError = { code?: string; message?: string } | null;

// ── Server calls, cached for the life of the page (a refresh empties the cache) ─────────────────────────
export const rpcCache = new Map<string, Promise<{ data: unknown; error: RpcError; status: number }>>();
export function cachedRpc(fn: string, args: Record<string, unknown>) {
    const k = `${fn}|${JSON.stringify(args)}`;
    const hit = rpcCache.get(k);
    if (hit) return hit;
    const p = (rpc(fn, args) as Promise<{ data: unknown; error: RpcError; status: number }>).then(r => { if (r.error) rpcCache.delete(k); return r; });
    rpcCache.set(k, p);
    return p;
}
/** One call's result; null args: nothing to ask. `loading` holds while the answer for these args is not in. */
export function useRpc<T>(fn: string, args: Record<string, unknown> | null, onMissing?: () => void) {
    const key = args ? `${fn}|${JSON.stringify(args)}` : "";
    const [res, setRes] = useState<{ key: string; data: T | null; failed: boolean } | null>(null);
    useEffect(() => {
        if (!args) return;
        let live = true;
        cachedRpc(fn, args).then(({ data, error, status }) => {
            if (!live) return;
            if (error) {
                if (attendanceMissing(error, status)) onMissing?.();
                else showError("تعذّر التحميل", dbMessage(error));
                setRes({ key, data: null, failed: true }); return;
            }
            setRes({ key, data: data as T, failed: false });
        });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    const fresh = res?.key === key;
    return { data: fresh ? res!.data : null, stale: res?.data ?? null, loading: !!args && !fresh, failed: fresh && !!res?.failed };
}

// ── Small pieces ─────────────────────────────────────────────────────────────────────────────────────
export function Spinner() {
    return <div className="py-16 flex justify-center" role="status" aria-label="جاري التحميل">
        <span className="w-6 h-6 rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground animate-spin" /></div>;
}
export function Empty({ text }: { text: string }) {
    return <div className="glass-card rounded-2xl p-8 text-center text-sm text-muted-foreground">{text}</div>;
}

/** A row of choices; the chosen one filled (the same look as the period buttons). */
export function Pills<T extends string | number>({ options, value, onChange, label, size = "md", scroll }: {
    options: { v: T; label: ReactNode; count?: number; tone?: string }[]; value: T; onChange: (v: T) => void; label?: string; size?: "sm" | "md";
    /** One line that scrolls sideways on narrow screens (the bar on top). */
    scroll?: boolean;
}) {
    return <div className={`flex items-center gap-1.5 ${scroll ? "flex-nowrap overflow-x-auto sm:flex-wrap sm:overflow-visible -mx-1 px-1 [scrollbar-width:none]" : "flex-wrap"}`} role="group" aria-label={label}>
        {label && <span className="text-xs text-muted-foreground me-1 shrink-0">{label}</span>}
        {options.map(o => <button key={String(o.v)} type="button" onClick={() => onChange(o.v)} aria-pressed={value === o.v}
            className={`shrink-0 ${size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm"} rounded-full font-bold border whitespace-nowrap transition ${value === o.v ? "bg-rose-600 text-white border-rose-600" : `bg-card border-border hover:border-rose-500/50 ${o.tone ?? ""}`}`}>
            <bdi>{o.label}</bdi>{o.count != null && <span dir="ltr" className={`inline-block mr-1.5 tabular-nums ${value === o.v ? "text-white/80" : "text-muted-foreground"}`}>{enNum(o.count)}</span>}
        </button>)}
    </div>;
}

/** The one-line explanation on top of a sub-tab, and its (i) for the longer one. */
export function TabIntro({ line, title, children }: { line: string; title: string; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (!open) return;
        const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
        window.addEventListener("keydown", k);
        return () => window.removeEventListener("keydown", k);
    }, [open]);
    return <>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <p className="flex-1 min-w-0">{line}</p>
            <button type="button" onClick={() => setOpen(true)} className="p-1.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground shrink-0"
                aria-label={`شرح «${title}»`} title="شرح أكثر"><Info size={17} /></button>
        </div>
        {open && <div className="fixed inset-0 z-[70] bg-black/50 grid place-items-center p-4" onClick={() => setOpen(false)}>
            <div role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}
                className="glass-card bg-card rounded-2xl p-5 w-full max-w-lg max-h-[85vh] overflow-y-auto shadow-2xl">
                <div className="flex items-center gap-2 mb-3">
                    <Info size={18} className="text-rose-500" />
                    <h3 className="font-bold flex-1">{title}</h3>
                    <button type="button" onClick={() => setOpen(false)} className="p-1.5 rounded-lg hover:bg-muted" aria-label="إغلاق"><X size={16} /></button>
                </div>
                <div className="text-sm leading-7 space-y-2 [&_li]:ms-4 [&_li]:list-disc">{children}</div>
            </div>
        </div>}
    </>;
}

export type Crumb = { label: string; go?: () => void };
/** The top of an opened screen: رجوع, then the path (each step but the last goes back to it). */
export function ScreenHead({ crumbs, onBack, end }: { crumbs: Crumb[]; onBack: () => void; end?: ReactNode }) {
    return <div className="glass-card rounded-2xl p-3 md:p-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="px-3.5 py-2 rounded-xl bg-rose-600 text-white font-bold text-sm flex items-center gap-1.5 shadow-sm">
            <ArrowRight size={16} /> رجوع</button>
        <nav aria-label="المسار" className="flex flex-wrap items-center gap-1 text-sm min-w-0">
            {crumbs.map((c, i) => <span key={i} className="flex items-center gap-1 min-w-0">
                {i > 0 && <span className="text-muted-foreground" aria-hidden>›</span>}
                {c.go && i < crumbs.length - 1 ? <button type="button" onClick={c.go} className="text-rose-500 hover:underline font-bold truncate max-w-[12rem]">{c.label}</button>
                    : <span className="font-bold truncate max-w-[16rem]" aria-current={i === crumbs.length - 1 ? "page" : undefined}>{c.label}</span>}
            </span>)}
        </nav>
        {end && <div className="ms-auto flex flex-wrap items-center gap-2">{end}</div>}
    </div>;
}

/** A number tile that opens something (or just shows, without onOpen). */
export function Tile({ icon, title, value, sub, tone, onOpen, active }: {
    icon: ReactNode; title: string; value: ReactNode; sub?: ReactNode; tone: string; onOpen?: () => void; active?: boolean;
}) {
    const body = <>
        <div className="flex items-center gap-2 w-full">
            <span className={`w-8 h-8 rounded-xl grid place-items-center shrink-0 ${tone}`}>{icon}</span>
            <span className="flex-1 text-sm font-bold text-muted-foreground leading-tight">{title}</span>
            {onOpen && <ChevronLeft size={16} className="text-muted-foreground group-hover:text-rose-500 transition shrink-0" aria-hidden />}
        </div>
        <div className="text-lg sm:text-2xl font-bold tabular-nums truncate w-full" dir="auto">{value}</div>
        {sub && <div className="text-[11px] text-muted-foreground w-full">{sub}</div>}
    </>;
    const cls = `group text-start glass-card rounded-2xl p-3 sm:p-4 border flex flex-col gap-1.5 sm:gap-2 min-w-0 ${active ? "border-rose-500 ring-1 ring-rose-500/40" : "border-border"}`;
    return onOpen ? <button type="button" onClick={onOpen} aria-pressed={active} className={`${cls} hover:border-rose-500/50 hover:shadow-md transition`}>{body}</button>
        : <div className={cls}>{body}</div>;
}

export function ExportButton({ onClick, label = "تصدير Excel" }: { onClick: () => void; label?: string }) {
    return <button type="button" onClick={onClick} className="px-3 py-2 rounded-xl border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 text-sm font-bold flex items-center gap-1.5 hover:bg-emerald-500/10">
        <Download size={15} /> {label}</button>;
}

/** An Excel file: one sheet per entry (Excel's 31-character, no-[]:*?/\ sheet names). */
export async function exportXlsx(sheets: { name: string; rows: Record<string, unknown>[] }[], file: string) {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const used = new Set<string>();
    for (const s of sheets) {
        let name = s.name.replace(/[\\/?*:[\]]/g, " ").trim().slice(0, 28) || "ورقة";
        for (let n = 2; used.has(name); n++) name = `${name.slice(0, 25)} ${n}`;
        used.add(name);
        const ws = s.rows.length ? XLSX.utils.json_to_sheet(s.rows) : XLSX.utils.aoa_to_sheet([["ماكو شي"]]);
        ws["!views"] = [{ RTL: true }] as unknown as typeof ws["!views"];
        XLSX.utils.book_append_sheet(wb, ws, name);
    }
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.writeFile(wb, `${file}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// ── The table ────────────────────────────────────────────────────────────────────────────────────────
export type Col<T> = {
    key: string; label: string; num?: boolean;
    get: (r: T) => number | string | null;             // for sorting
    show: (r: T) => ReactNode;
    total?: (rows: T[]) => ReactNode;
    /** Kept out of the phone card (shown in its title line instead). */
    phoneHidden?: boolean;
};
const PAGE = 200;

export function GridTable<T>({ rows, cols, rowKey, search, searchLabel = "بحث بالمواد…", what = "مادة", onOpen, defaultSort, empty = "ماكو شي هنا.", tools }: {
    rows: T[]; cols: Col<T>[]; rowKey: (r: T) => string; search?: (r: T) => string; searchLabel?: string; what?: string;
    onOpen?: (r: T) => void; defaultSort?: { key: string; dir: 1 | -1 }; empty?: string; tools?: ReactNode;
}) {
    const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
    const [qText, setQText] = useState("");
    const [shown, setShown] = useState(PAGE);
    const active = sort ?? defaultSort ?? null;
    const list = useMemo(() => {
        const words = searchWords(qText);
        let r = words.length && search ? rows.filter(x => matchesWords(words, search(x))) : rows;
        if (active) {
            const c = cols.find(x => x.key === active.key);
            if (c) r = [...r].sort((a, b) => {
                const va = c.get(a), vb = c.get(b);
                if (va == null && vb == null) return 0;
                if (va == null) return 1;                    // empty values last, whichever way
                if (vb == null) return -1;
                const d = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "ar");
                return d * active.dir;
            });
        }
        return r;
    }, [rows, qText, active, cols, search]);
    const clickSort = (k: string) => setSort(s => {
        const cur = s ?? active;
        return cur?.key === k ? { key: k, dir: (cur.dir === 1 ? -1 : 1) as 1 | -1 } : { key: k, dir: cols.find(c => c.key === k)?.num ? -1 : 1 };
    });
    const visible = list.slice(0, shown);
    const hasTotals = cols.some(c => c.total);
    const arrow = (k: string) => active?.key === k ? (active.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : null;

    return <div className="glass-card rounded-2xl">
        <div className="p-3 border-b border-border flex flex-wrap items-center gap-2">
            {search && <div className="relative flex-1 min-w-[12rem] max-w-md">
                <Search size={15} className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground" />
                <input value={qText} onChange={e => { setQText(e.target.value); setShown(PAGE); }} placeholder={searchLabel} aria-label={searchLabel}
                    className="w-full ps-9 pe-3 py-2 rounded-xl bg-background border border-border text-sm" />
            </div>}
            <span className="text-xs text-muted-foreground ms-auto">{enNum(list.length)} {what}{list.length !== rows.length ? ` من ${enNum(rows.length)}` : ""}</span>
            {tools}
        </div>
        {/* Sort, on phones (on wider screens the table's headers sort): a row of pills. */}
        <div className="xl:hidden px-3 py-2 border-b border-border flex items-center gap-1.5 overflow-x-auto" role="group" aria-label="الترتيب">
            <span className="text-[11px] text-muted-foreground shrink-0">ترتيب:</span>
            {cols.map(c => <button key={c.key} type="button" onClick={() => clickSort(c.key)} aria-pressed={active?.key === c.key}
                className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold border inline-flex items-center gap-1 ${active?.key === c.key ? "bg-rose-600 text-white border-rose-600" : "bg-card border-border"}`}>
                {c.label}{arrow(c.key)}</button>)}
        </div>
        {!list.length ? <div className="p-8 text-center text-sm text-muted-foreground">{rows.length ? "ماكو نتائج للبحث." : empty}</div> : <>
            <div className="hidden xl:block">
                <table className="w-full text-sm">
                    <thead className={STICKY_HEAD}>
                        <tr className="border-b border-border">{cols.map(c => <th key={c.key} scope="col" aria-sort={active?.key === c.key ? (active.dir === 1 ? "ascending" : "descending") : "none"}
                            className={`px-3 py-2.5 font-bold text-xs text-muted-foreground whitespace-nowrap ${c.num ? "text-end" : "text-start"}`}>
                            <button type="button" onClick={() => clickSort(c.key)} className={`inline-flex items-center gap-1 hover:text-foreground ${active?.key === c.key ? "text-foreground" : ""}`}>
                                {c.label}{arrow(c.key)}</button></th>)}
                            {onOpen && <th className="w-6" aria-hidden />}</tr>
                    </thead>
                    <tbody>{visible.map(r => <tr key={rowKey(r)} onClick={onOpen ? () => onOpen(r) : undefined}
                        onKeyDown={onOpen ? e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(r); } } : undefined}
                        tabIndex={onOpen ? 0 : undefined} role={onOpen ? "link" : undefined}
                        className={`border-t border-border/40 even:bg-muted/25 ${onOpen ? "cursor-pointer hover:bg-rose-500/5 focus:bg-rose-500/5 focus:outline-none" : ""}`}>
                        {cols.map(c => <td key={c.key} className={`px-3 py-2 ${c.num ? "text-end tabular-nums whitespace-nowrap" : ""}`}>{c.show(r)}</td>)}
                        {onOpen && <td className="px-2 text-muted-foreground"><ChevronLeft size={14} /></td>}
                    </tr>)}</tbody>
                    {hasTotals && <tfoot className="sticky bottom-0 z-10 bg-card shadow-[0_-1px_0_var(--color-border)]">
                        <tr className="border-t-2 border-border font-bold">
                            {cols.map((c, i) => <td key={c.key} className={`px-3 py-2.5 ${c.num ? "text-end tabular-nums whitespace-nowrap" : ""}`}>
                                {i === 0 ? `المجموع (${enNum(list.length)})` : c.total ? c.total(list) : ""}</td>)}
                            {onOpen && <td />}
                        </tr>
                    </tfoot>}
                </table>
            </div>
            <div className="xl:hidden divide-y divide-border/50">
                {visible.map((r, i) => {
                    const [first, ...rest] = cols;
                    const body = <>
                        <div className="flex items-start gap-2"><div className="flex-1 min-w-0 text-sm">{first.show(r)}</div>
                            {onOpen && <ChevronLeft size={16} className="text-muted-foreground shrink-0 mt-0.5" />}</div>
                        <dl className="mt-2 grid grid-cols-1 min-[440px]:grid-cols-2 gap-x-4 gap-y-1 text-xs">
                            {rest.filter(c => !c.phoneHidden).map(c => <div key={c.key} className="flex justify-between gap-2 min-w-0">
                                <dt className="text-muted-foreground truncate">{c.label}</dt>
                                <dd className="font-bold tabular-nums text-end min-w-0">{c.show(r)}</dd>
                            </div>)}
                        </dl>
                    </>;
                    const cls = `w-full text-start p-3 block ${i % 2 ? "bg-muted/25" : ""}`;
                    return onOpen ? <button key={rowKey(r)} type="button" onClick={() => onOpen(r)} className={cls}>{body}</button> : <div key={rowKey(r)} className={cls}>{body}</div>;
                })}
                {hasTotals && <div className="p-3 bg-muted/40 text-xs font-bold space-y-1">
                    <div>المجموع ({enNum(list.length)})</div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1">{cols.filter(c => c.total).map(c => <div key={c.key} className="flex justify-between gap-2">
                        <span className="text-muted-foreground font-normal">{c.label}</span><span className="tabular-nums">{c.total!(list)}</span></div>)}</div>
                </div>}
            </div>
            {list.length > shown && <div className="p-3 border-t border-border text-center">
                <button type="button" onClick={() => setShown(n => n + PAGE)} className="text-sm font-bold text-rose-500">عرض المزيد ({enNum(list.length - shown)})</button>
            </div>}
        </>}
    </div>;
}
