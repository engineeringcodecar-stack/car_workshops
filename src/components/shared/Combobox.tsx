"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { normalizeName } from "@/lib/murabbaImport";

export type ComboOption = { value: string; label: string; count?: number };

/**
 * A filter list with a search box (owner, 2026-12-21: dropdowns are allowed for filters). The button shows
 * the chosen value; typing part of a name narrows the list (أ/ا, ة/ه and spaces do not matter).
 * The list opens in a fixed layer, so a row that scrolls sideways on a phone does not cut it off.
 */
export function Combobox({ label, value, options, onChange, searchable = true, className = "", hideLabel = false }: {
    label: string; value: string; options: ComboOption[]; onChange: (v: string) => void;
    searchable?: boolean; className?: string;
    /** The label is written beside the field by the caller (a form row), not above it. */
    hideLabel?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState("");
    const [hi, setHi] = useState(0);
    const [box, setBox] = useState<{ top: number; left: number; width: number; maxH: number } | null>(null);
    const btn = useRef<HTMLButtonElement>(null);
    const layer = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const chosen = options.find(o => o.value === value) ?? options[0];

    const shown = useMemo(() => {
        const k = normalizeName(q);
        return k ? options.filter(o => normalizeName(o.label).includes(k)) : options;
    }, [q, options]);

    const place = () => {
        const r = btn.current?.getBoundingClientRect();
        if (!r) return;
        const width = Math.min(Math.max(r.width, 256), window.innerWidth - 16);
        const right = Math.min(r.right, window.innerWidth - 8);           // RTL: line the layer up on the right edge
        const left = Math.max(8, right - width);
        const below = window.innerHeight - r.bottom - 12;
        const above = r.top - 12;
        const up = below < 240 && above > below;
        const maxH = Math.min(360, up ? above : below);
        setBox({ top: up ? r.top - maxH - 4 : r.bottom + 4, left, width, maxH });
    };
    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent | TouchEvent) => {
            const t = e.target as Node;
            if (!layer.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
        };
        const move = () => place();
        document.addEventListener("mousedown", close); document.addEventListener("touchstart", close);
        window.addEventListener("resize", move); window.addEventListener("scroll", move, true);
        if (searchable) setTimeout(() => input.current?.focus(), 0);
        return () => {
            document.removeEventListener("mousedown", close); document.removeEventListener("touchstart", close);
            window.removeEventListener("resize", move); window.removeEventListener("scroll", move, true);
        };
    }, [open, searchable]);

    const pick = (v: string) => { onChange(v); setOpen(false); setQ(""); btn.current?.focus(); };
    const key = (e: React.KeyboardEvent) => {
        if (e.key === "Escape") { setOpen(false); btn.current?.focus(); }
        else if (e.key === "ArrowDown") { e.preventDefault(); setHi(h => Math.min(h + 1, shown.length - 1)); }
        else if (e.key === "ArrowUp") { e.preventDefault(); setHi(h => Math.max(h - 1, 0)); }
        else if (e.key === "Enter" && shown[hi]) { e.preventDefault(); pick(shown[hi].value); }
    };
    const active = value !== options[0]?.value;

    return <div className={`min-w-0 ${className}`}>
        {!hideLabel && <span className="block text-[11px] md:text-xs text-muted-foreground mb-1 truncate">{label}</span>}
        <button ref={btn} type="button" onClick={() => { if (!open) place(); setOpen(o => !o); setHi(0); setQ(""); }} onKeyDown={e => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); place(); setOpen(true); } }}
            aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${chosen?.label ?? ""}`}
            className={`input-field w-full flex items-center justify-between gap-1 md:gap-2 text-xs md:text-sm text-right px-2 md:px-3 ${active ? "border-rose-500/60 text-foreground font-bold" : ""}`}>
            <span className="truncate"><bdi>{chosen?.label}</bdi></span>
            <ChevronDown size={14} className={`hidden md:block shrink-0 text-muted-foreground transition ${open ? "rotate-180" : ""}`} />
        </button>
        {open && box && <div ref={layer} dir="rtl" onKeyDown={key} style={{ position: "fixed", top: box.top, left: box.left, width: box.width, maxHeight: box.maxH }}
            className="z-[80] flex flex-col rounded-xl border border-border bg-card shadow-2xl overflow-hidden">
            {searchable && <div className="relative p-2 border-b border-border">
                <Search size={15} className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input ref={input} value={q} onChange={e => { setQ(e.target.value); setHi(0); }} placeholder={`ابحث بـ${label}…`} aria-label={`ابحث بـ${label}`}
                    className="input-field w-full pr-8 py-1.5 text-sm" />
            </div>}
            <ul role="listbox" aria-label={label} className="overflow-y-auto py-1">
                {shown.map((o, i) => <li key={o.value} role="option" aria-selected={o.value === value}>
                    <button type="button" onClick={() => pick(o.value)} onMouseEnter={() => setHi(i)}
                        className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-right ${i === hi ? "bg-muted" : ""} ${o.value === value ? "text-rose-400 font-bold" : ""}`}>
                        <Check size={14} className={`shrink-0 ${o.value === value ? "" : "invisible"}`} />
                        <span className="flex-1 min-w-0 truncate"><bdi>{o.label}</bdi></span>
                        {o.count != null && <span dir="ltr" className="shrink-0 text-xs tabular-nums text-muted-foreground">{o.count.toLocaleString("en-US")}</span>}
                    </button>
                </li>)}
                {!shown.length && <li className="px-3 py-3 text-sm text-muted-foreground">ماكو اسم يطابق «{q}».</li>}
            </ul>
        </div>}
    </div>;
}
