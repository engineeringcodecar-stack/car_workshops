"use client";

// The practical layer of «المخزن الموحد» (page.tsx keeps the data, the table and the import):
// - StatusTiles: متوفرة / منخفضة / نافدة / راكدة, each a filter for the list.
// - CategoryChips: the main categories (product_categories) with their counts and what is out.
// - ShortageList: what to buy — out or low items that sold lately, most needed first, with a quantity
//   to order; exported to Excel for the supplier.
// - ItemCards: the list as cards on a phone, in place of the wide table.
import type { ReactNode } from "react";
import { AlertTriangle, Boxes, CheckCircle2, Download, PackageX, Pencil, ShoppingCart, Snowflake, X } from "lucide-react";

export type StockStatus = "all" | "ok" | "low" | "out" | "stagnant";
export type StockState = "service" | "out" | "low" | "ok";
export type Category = { id: string; name: string; sort: number | null; is_service: boolean | null };
/** Sales of an item from inventory_sale_lines, in stock units (as item.quantity). */
export type SaleStats = { last: string; sold30: number; sold60: number };

const en = (n: number) => Math.round(n).toLocaleString("en-US");

// ── Status tiles ────────────────────────────────────────────────────────────────────────────────

export function StatusTiles({ counts, active, onPick, extra, period = 30 }: {
    counts: { materials: number; ok: number; low: number; out: number; stagnant: number };
    active: StockStatus;
    onPick: (s: StockStatus) => void;
    extra?: ReactNode;
    period?: number;
}) {
    const tiles: { key: StockStatus; title: string; value: number; hint: string; icon: ReactNode; tone: string; ring: string }[] = [
        { key: "all", title: "كل المواد", value: counts.materials, hint: "كل المواد بدون فلتر", icon: <Boxes size={18} />, tone: "text-rose-400 bg-rose-500/10", ring: "border-rose-500/60" },
        { key: "ok", title: "متوفرة", value: counts.ok, hint: "رصيدها فوق الحد الأدنى", icon: <CheckCircle2 size={18} />, tone: "text-emerald-400 bg-emerald-500/10", ring: "border-emerald-500/60" },
        { key: "low", title: "منخفضة", value: counts.low, hint: "وصلت الحد الأدنى أو أقل", icon: <AlertTriangle size={18} />, tone: "text-amber-400 bg-amber-500/10", ring: "border-amber-500/60" },
        { key: "out", title: "نافدة", value: counts.out, hint: "رصيدها صفر", icon: <PackageX size={18} />, tone: "text-rose-400 bg-rose-500/10", ring: "border-rose-500/60" },
        { key: "stagnant", title: "راكدة", value: counts.stagnant, hint: `عندها رصيد وما انباعت ${period} يوم`, icon: <Snowflake size={18} />, tone: "text-sky-400 bg-sky-500/10", ring: "border-sky-500/60" },
    ];
    return (
        <div className={`grid grid-cols-2 sm:grid-cols-3 ${extra ? "lg:grid-cols-4 xl:grid-cols-7" : "xl:grid-cols-5"} gap-2.5`}>
            {tiles.map(t => {
                const on = active === t.key;
                return (
                    <button key={t.key} type="button" onClick={() => onPick(on ? "all" : t.key)}
                        className={`glass-card rounded-2xl border p-3 text-right transition-colors min-w-0 ${t.key === "all" ? "col-span-2 sm:col-span-1" : ""} ${on ? `${t.ring} bg-muted/50 ring-1 ring-inset ${t.ring.replace("border-", "ring-")}` : "border-border hover:border-muted-foreground/40"}`}
                        aria-pressed={on} title={on ? "إلغاء الفلتر" : `عرض ${t.title} فقط`}>
                        <div className="flex items-center gap-2.5">
                            <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${t.tone}`}>{t.icon}</span>
                            <span className="text-sm font-bold text-muted-foreground">{t.title}</span>
                        </div>
                        <div className="mt-2 text-2xl font-black tabular-nums">{en(t.value)}</div>
                        <p className="mt-0.5 text-[11px] text-muted-foreground truncate">{on && t.key !== "all" ? "اضغط مرة ثانية للإلغاء" : t.hint}</p>
                    </button>
                );
            })}
            {/* The money tile takes two places, so its figure stays on one or two lines. */}
            {extra && <div className="col-span-2 sm:col-span-1 lg:col-span-2 xl:col-span-2 flex [&>*]:flex-1 [&>*]:min-w-0">{extra}</div>}
        </div>
    );
}

// ── Category chips ──────────────────────────────────────────────────────────────────────────────

export function CategoryChips({ categories, counts, active, onPick }: {
    categories: Category[];
    counts: Map<string, { total: number; out: number }>;
    active: string;
    onPick: (id: string) => void;
}) {
    const shown = categories.filter(c => (counts.get(c.id)?.total || 0) > 0);
    if (!shown.length) return null;
    const total = [...counts.values()].reduce((s, c) => s + c.total, 0);
    const chip = (id: string, label: string, n: number, out: number) => (
        <button key={id || "all"} type="button" onClick={() => onPick(id)}
            className={`shrink-0 px-3 py-2 rounded-xl border text-sm font-bold flex items-center gap-2 transition-colors ${
                active === id ? "bg-rose-600 text-white border-rose-500" : "bg-card border-border text-foreground hover:bg-muted"}`}>
            {label}
            <span className={`text-xs tabular-nums ${active === id ? "text-white/80" : "text-muted-foreground"}`}>{en(n)}</span>
            {out > 0 && <span className={`text-[11px] px-1.5 rounded-md tabular-nums ${active === id ? "bg-white/20" : "bg-rose-500/15 text-rose-400"}`} title="نافد">{en(out)} نافد</span>}
        </button>
    );
    return (
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            {chip("", "كل الأقسام", total, 0)}
            {shown.map(c => chip(c.id, c.name, counts.get(c.id)?.total || 0, counts.get(c.id)?.out || 0))}
        </div>
    );
}

// ── Shortage list ───────────────────────────────────────────────────────────────────────────────

export type ShortageRow = {
    id: string; name: string; code: string; category: string; branch: string;
    stock: string; quantity: number; min: number; sold30: number; last: string | null; need: number; unit: string;
    /** Other branches that have it (name and stock), to move it from there before buying. */
    elsewhere?: string;
};

/** How much to order: enough for a month of sales or up to the minimum, whichever is more. */
export function orderQuantity(quantity: number, min: number, sold30: number): number {
    return Math.max(1, Math.ceil(Math.max(min, sold30) - Math.max(0, quantity)));
}

export function ShortageList({ rows, onExport, onClose }: { rows: ShortageRow[]; onExport: () => void; onClose: () => void }) {
    return (
        <div className="glass-card rounded-2xl border border-amber-500/30 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 className="font-bold text-lg flex items-center gap-2"><ShoppingCart size={20} className="text-amber-400" /> قائمة النواقص للشراء</h2>
                    <p className="text-sm text-muted-foreground mt-1">المواد النافدة أو المنخفضة اللي انباعت بالفترة المختارة، الأكثر طلباً أولاً. الكمية المقترحة تكفي مبيعات شهر (بنفس سرعة البيع) أو توصل للحد الأدنى. «موجودة بفرع ثاني» تگدر تنقلها بدل الشراء.</p>
                </div>
                <div className="flex gap-2">
                    <button type="button" onClick={onExport} disabled={!rows.length}
                        className="px-4 py-2 rounded-xl border border-emerald-500/30 text-emerald-400 font-bold flex items-center gap-1.5 disabled:opacity-40">
                        <Download size={16} /> تصدير للمورد
                    </button>
                    <button type="button" onClick={onClose} className="p-2 rounded-xl border border-border" aria-label="إغلاق القائمة"><X size={18} /></button>
                </div>
            </div>
            {rows.length === 0 ? (
                <p className="text-sm text-muted-foreground p-6 text-center">ماكو نواقص مطلوبة: كل المواد اللي تنباع رصيدها كافي.</p>
            ) : (
                <div className="overflow-auto">
                    <table className="w-full min-w-[900px] text-sm text-right">
                        <thead className="bg-muted/50 text-muted-foreground">
                            <tr>
                                <th className="p-2.5">#</th><th className="p-2.5">المادة</th><th className="p-2.5">القسم</th>
                                <th className="p-2.5">الفرع</th><th className="p-2.5">الرصيد</th><th className="p-2.5">الحد الأدنى</th><th className="p-2.5">بيع شهر</th>
                                <th className="p-2.5">آخر بيع</th><th className="p-2.5 text-amber-400">المقترح للطلب</th><th className="p-2.5 text-sky-400">موجودة بفرع ثاني</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, i) => (
                                <tr key={r.id} className="border-t border-border/70">
                                    <td className="p-2.5 text-muted-foreground tabular-nums">{i + 1}</td>
                                    <td className="p-2.5 font-bold">{r.name}{r.code && <span className="text-xs text-muted-foreground font-mono"> · {r.code}</span>}</td>
                                    <td className="p-2.5 text-muted-foreground">{r.category}</td>
                                    <td className="p-2.5 text-muted-foreground whitespace-nowrap">{r.branch}</td>
                                    <td className={`p-2.5 font-bold ${r.quantity <= 0 ? "text-rose-400" : "text-amber-400"}`}>{r.quantity <= 0 ? "نافد" : r.stock}</td>
                                    <td className="p-2.5 tabular-nums">{en(r.min)}</td>
                                    <td className="p-2.5 tabular-nums">{en(r.sold30)} {r.unit}</td>
                                    <td className="p-2.5 text-muted-foreground">{r.last ? new Date(r.last).toLocaleDateString("en-GB") : "—"}</td>
                                    <td className="p-2.5 font-black text-amber-400 tabular-nums">{en(r.need)} {r.unit}</td>
                                    <td className="p-2.5 text-xs text-sky-300">{r.elsewhere || "—"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

// ── Cards (phone) ───────────────────────────────────────────────────────────────────────────────

export type CardItem = { id: string; name: string; code: string; category: string; branch: string | null; stock: string; price: string | null; state: StockState; stagnant: boolean; negative: boolean;
    /** Sold in the period and how long the stock lasts at that pace, when there were sales. */
    sold?: string | null; cover?: string | null; perBranch?: string | null; editable?: boolean };

export function ItemCards({ items, canEdit, onEdit, onOpen }: { items: CardItem[]; canEdit: boolean; onEdit: (id: string) => void; onOpen?: (id: string) => void }) {
    return (
        <div className="space-y-2">
            {items.map(it => {
                const tone = it.state === "out" ? "text-rose-400" : it.state === "low" ? "text-amber-400" : it.state === "service" ? "text-muted-foreground" : "text-emerald-400";
                const bar = it.state === "out" ? "bg-rose-500" : it.state === "low" ? "bg-amber-500" : it.state === "service" ? "bg-muted" : "bg-emerald-500";
                return (
                    <div key={it.id} className="glass-card rounded-2xl border border-border p-3 flex gap-3 overflow-hidden relative">
                        <span className={`absolute right-0 top-0 bottom-0 w-1 ${bar}`} aria-hidden />
                        <div role="button" tabIndex={0} onClick={() => onOpen?.(it.id)} onKeyDown={e => { if (e.key === "Enter") onOpen?.(it.id); }} className="flex-1 min-w-0 pr-1.5 cursor-pointer">
                            <div className="font-bold leading-snug">{it.name}</div>
                            <div className="text-xs text-muted-foreground mt-0.5 truncate">
                                {[it.code, it.category, it.branch].filter(Boolean).join(" · ")}
                            </div>
                            {it.perBranch && <div className="text-[11px] text-sky-300/90 mt-0.5">{it.perBranch}</div>}
                            <div className="flex items-center gap-3 mt-2 text-sm">
                                <span className={`font-black ${tone}`}>
                                    {it.state === "service" ? "خدمة" : it.state === "out" ? (it.negative ? <>نافد <span dir="ltr">({it.stock})</span></> : "نافد") : it.stock}
                                </span>
                                {it.stagnant && <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-400 flex items-center gap-1"><Snowflake size={11} /> راكدة</span>}
                                {it.price && <span className="text-muted-foreground mr-auto">{it.price}</span>}
                            </div>
                            {(it.sold || it.cover) && <div className="flex gap-3 mt-1 text-[11px] text-muted-foreground">
                                {it.sold && <span>انباع {it.sold}</span>}
                                {it.cover && <span>تكفي {it.cover}</span>}
                            </div>}
                        </div>
                        {canEdit && it.editable !== false && (
                            <button type="button" onClick={() => onEdit(it.id)} aria-label={`تعديل ${it.name}`}
                                className="self-start p-2 rounded-lg border border-border text-muted-foreground hover:text-foreground"><Pencil size={15} /></button>
                        )}
                    </div>
                );
            })}
        </div>
    );
}
