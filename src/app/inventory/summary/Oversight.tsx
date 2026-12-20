"use client";

// «الرقابة»: the seventh sub-tab of «الملخص المخزني» (Owner and Admin). inventory_oversight(p_branch, p_days)
// (migration 20261257) reads what the audit triggers on inventory already write (who, when, each field
// old → new) and the sold lines under cost from sales_ledger. Four screens kept in the address (?view=…),
// plus who did it (?who=…). Read only: nothing here changes an item.
import { useMemo } from "react";
import { ArrowLeftRight, BadgeDollarSign, PencilLine, Trash2, TrendingDown } from "lucide-react";
import { enNum, fmtBaghdad } from "@/lib/attendance";
import { iqdNum } from "@/lib/salesLedger";
import { setUrlQuery } from "@/lib/useUrlQuery";
import type { Ctx } from "./ctx";
import { type Col, Empty, exportXlsx, ExportButton, GridTable, Pills, Spinner, TabIntro, Tile, useRpc } from "./shared";
import { openItem } from "./Tabs";

type Change = { old: unknown; new: unknown };
type EditRow = { id: number; at: string; actor_name: string | null; actor_role: string | null; branch_id: string | null; row_id: string; summary: string | null; changes: Record<string, Change> };
type DeletedRow = { id: number; at: string; actor_name: string | null; actor_role: string | null; branch_id: string | null; row_id: string; summary: string | null; via: string | null; item: Record<string, unknown> };
type LossRow = { sold_at: string; branch_id: string; source: string; invoice_no: string | null; customer: string | null; inventory_id: string | null; item_name: string;
    sale_qty: number | null; sale_unit: string | null; qty: number | null; unit: string | null; total: number; cost_iqd: number; profit_iqd: number };
type Answer = {
    days: number; period_from: string; sell: boolean; money: boolean;
    counts: { deleted: number; prices: number; items: number; loss: number };
    loss_total: { sales: number; cost: number; loss: number };
    deleted: DeletedRow[]; prices: EditRow[]; items: EditRow[]; loss: LossRow[];
};

type View = "prices" | "items" | "deleted" | "loss";
const VIEWS: { k: View; label: string; icon: typeof Trash2; tone: string; hint: string }[] = [
    { k: "prices", label: "تعديل الأسعار", icon: BadgeDollarSign, tone: "text-amber-500 bg-amber-500/10", hint: "سعر البيع والشراء وأسعار التعبئة" },
    { k: "items", label: "تعديل المواد", icon: PencilLine, tone: "text-sky-500 bg-sky-500/10", hint: "الاسم والقسم والتعبئة والمورد والموقع" },
    { k: "deleted", label: "المواد المحذوفة", icon: Trash2, tone: "text-red-500 bg-red-500/10", hint: "المادة مثل ما كانت وقت الحذف" },
    { k: "loss", label: "بيع بخسارة", icon: TrendingDown, tone: "text-rose-500 bg-rose-500/10", hint: "أسطر انباعت بأقل من كلفتها" },
];
const isView = (v: string | null): v is View => VIEWS.some(x => x.k === v);

const FIELD: Record<string, string> = {
    sell_price: "سعر البيع", special_price: "السعر الخاص", price_wholesale: "سعر الجملة", purchase_price: "سعر الشراء",
    last_purchase_price: "آخر سعر شراء", price_unit1: "سعر التعبئة 1", price_unit2: "سعر التعبئة 2", price_unit3: "سعر التعبئة 3",
    name: "الاسم", branch_id: "الفرع", category: "المجموعة", min_quantity: "الحد الأدنى", base_unit: "وحدة الرصيد",
    unit1: "التعبئة 1", unit2: "التعبئة 2", unit3: "التعبئة 3", unit1_to_unit2: "عدد تعبئة 1", unit2_to_unit3: "عدد تعبئة 2",
    supplier: "الشركة", store: "المخزن", location: "الموقع", notes: "الملاحظة",
};
const ROLE: Record<string, string> = { Owner: "المالك", Admin: "المدير", BranchManager: "مدير فرع", Supervisor: "مشرف", Receptionist: "استقبال", Technician: "فني" };
const NUM_FIELDS = new Set(["sell_price", "special_price", "price_wholesale", "purchase_price", "last_purchase_price", "price_unit1", "price_unit2", "price_unit3", "min_quantity", "unit1_to_unit2", "unit2_to_unit3"]);
const dash = <span className="text-muted-foreground">—</span>;

function valueText(ctx: Ctx, key: string, v: unknown): string {
    if (v == null || v === "") return "—";
    if (key === "branch_id") return ctx.branchName(String(v));
    if (NUM_FIELDS.has(key)) return iqdNum(Number(v));
    return String(v);
}
const changeText = (ctx: Ctx, r: EditRow) => Object.entries(r.changes)
    .map(([k, c]) => `${FIELD[k] ?? k}: ${valueText(ctx, k, c.old)} ← ${valueText(ctx, k, c.new)}`).join(" • ");
const actorText = (r: { actor_name: string | null; actor_role: string | null }) =>
    `${r.actor_name ?? "النظام"}${r.actor_role ? ` (${ROLE[r.actor_role] ?? r.actor_role})` : ""}`;
const nameOf = (r: { summary: string | null }) => (r.summary ?? "").split(" — ")[0] || "—";

function Changes({ ctx, r }: { ctx: Ctx; r: EditRow }) {
    return <span className="flex flex-col gap-0.5 items-end xl:items-start">
        {Object.entries(r.changes).map(([k, c]) => {
            const up = NUM_FIELDS.has(k) && c.old != null && c.new != null ? Math.sign(Number(c.new) - Number(c.old)) : 0;
            return <span key={k} className="text-xs whitespace-nowrap">
                <span className="text-muted-foreground">{FIELD[k] ?? k}: </span>
                <span className="line-through text-muted-foreground">{valueText(ctx, k, c.old)}</span>
                <span className="mx-1 text-muted-foreground" aria-hidden>←</span>
                <b className={up > 0 ? "text-emerald-600 dark:text-emerald-400" : up < 0 ? "text-red-500" : ""}>{valueText(ctx, k, c.new)}</b>
            </span>;
        })}
    </span>;
}

export function OversightTab({ ctx, q }: { ctx: Ctx; q: URLSearchParams }) {
    const { data, stale, loading } = useRpc<Answer>("inventory_oversight", { p_branch: ctx.branch || null, p_days: ctx.days });
    const a = data ?? stale;
    const vq = q.get("view");
    const view: View = isView(vq) ? vq : "prices";
    const who = q.get("who");

    const rows = useMemo(() => (a ? a[view] : []) as (EditRow | DeletedRow | LossRow)[], [a, view]);
    const actors = useMemo(() => {
        if (!a || view === "loss") return [];
        const m = new Map<string, number>();
        for (const r of rows as EditRow[]) { const k = r.actor_name ?? "النظام"; m.set(k, (m.get(k) ?? 0) + 1); }
        return [...m.entries()].sort((x, y) => y[1] - x[1]);
    }, [a, view, rows]);
    const list = view !== "loss" && who ? (rows as EditRow[]).filter(r => (r.actor_name ?? "النظام") === who) : rows;

    if (!a) return <Spinner />;
    const open = (id: string | null) => { if (id && ctx.byId.has(id)) openItem(id); };
    const counts = a.counts;
    const capped = (n: number) => n > rows.length ? <p className="text-xs text-amber-500 font-bold">ظاهر آخر {enNum(rows.length)} من {enNum(n)}. صغّر الفترة أو اختار فرع حتى تشوف الباقي.</p> : null;

    const when: Col<EditRow> = { key: "at", label: "الوقت", get: r => r.at, show: r => <span dir="ltr" className="whitespace-nowrap">{fmtBaghdad(r.at)}</span> };
    const item: Col<EditRow> = { key: "name", label: "المادة", get: r => nameOf(r), show: r => <span className="font-bold">{nameOf(r)}
        <span className="block text-[11px] text-muted-foreground font-normal">{(r.summary ?? "").split(" — ")[1] ? `ت ${(r.summary ?? "").split(" — ")[1]}` : ""}</span></span> };
    const branch: Col<EditRow> = { key: "branch", label: "الفرع", get: r => ctx.branchName(r.branch_id ?? ""), show: r => r.branch_id ? ctx.branchName(r.branch_id) : dash };
    const actor: Col<EditRow> = { key: "who", label: "منو", get: r => actorText(r), show: r => <span className="whitespace-nowrap">{actorText(r)}</span> };
    const editCols: Col<EditRow>[] = [when, item, { key: "change", label: "التغيير", get: r => Object.keys(r.changes).join(","), show: r => <Changes ctx={ctx} r={r} /> }, branch, actor];

    const delCols: Col<DeletedRow>[] = [
        when as unknown as Col<DeletedRow>, item as unknown as Col<DeletedRow>,
        { key: "stock", label: "الرصيد وقت الحذف", num: true, get: r => Number(r.item.quantity ?? 0),
            show: r => `${iqdNum(Number(r.item.quantity ?? 0))} ${String(r.item.base_unit ?? r.item.unit1 ?? "")}` },
        ...(a.sell ? [{ key: "sell", label: "سعر البيع", num: true, get: (r: DeletedRow) => Number(r.item.sell_price ?? 0), show: (r: DeletedRow) => r.item.sell_price != null ? iqdNum(Number(r.item.sell_price)) : dash }] : []),
        ...(a.money ? [{ key: "buy", label: "سعر الشراء", num: true, get: (r: DeletedRow) => Number(r.item.purchase_price ?? 0),
            show: (r: DeletedRow) => r.item.purchase_price != null ? (r.item.purchase_currency === "USD" ? <span className="text-sky-500">${String(r.item.purchase_price)}</span> : iqdNum(Number(r.item.purchase_price))) : dash }] : []),
        branch as unknown as Col<DeletedRow>, actor as unknown as Col<DeletedRow>,
    ];

    const lossCols: Col<LossRow>[] = [
        { key: "at", label: "التاريخ", get: r => r.sold_at, show: r => <span dir="ltr" className="whitespace-nowrap">{fmtBaghdad(r.sold_at)}</span> },
        { key: "name", label: "المادة", get: r => r.item_name, show: r => <span className="font-bold">{r.item_name}
            <span className="block text-[11px] text-muted-foreground font-normal">{r.source === "murabba" ? "المربع" : "النظام"}{r.invoice_no ? ` · فاتورة ${r.invoice_no}` : ""}</span></span> },
        { key: "qty", label: "الكمية", num: true, get: r => Number(r.sale_qty ?? r.qty ?? 0), show: r => `${iqdNum(Number(r.sale_qty ?? r.qty ?? 0))} ${r.sale_unit ?? r.unit ?? ""}` },
        { key: "total", label: "المبيع (د.ع)", num: true, get: r => Number(r.total), show: r => iqdNum(Math.round(Number(r.total))), total: rs => iqdNum(Math.round(rs.reduce((s, r) => s + Number(r.total), 0))) },
        { key: "cost", label: "الكلفة (د.ع)", num: true, get: r => Number(r.cost_iqd), show: r => iqdNum(Math.round(Number(r.cost_iqd))), total: rs => iqdNum(Math.round(rs.reduce((s, r) => s + Number(r.cost_iqd), 0))) },
        { key: "loss", label: "الخسارة (د.ع)", num: true, get: r => Number(r.profit_iqd), show: r => <b className="text-red-500" dir="ltr">{iqdNum(Math.round(Number(r.profit_iqd)))}</b>,
            total: rs => <b className="text-red-500" dir="ltr">{iqdNum(Math.round(rs.reduce((s, r) => s + Number(r.profit_iqd), 0)))}</b> },
        { key: "cust", label: "الزبون", get: r => r.customer, show: r => r.customer ?? dash },
        { key: "branch", label: "الفرع", get: r => ctx.branchName(r.branch_id), show: r => ctx.branchName(r.branch_id) },
    ];

    const exportIt = () => {
        const v = VIEWS.find(x => x.k === view)!;
        const sheet = view === "loss" ? (list as LossRow[]).map((r, n) => ({
            "#": n + 1, "التاريخ": fmtBaghdad(r.sold_at), "الفرع": ctx.branchName(r.branch_id), "المصدر": r.source === "murabba" ? "المربع" : "النظام",
            "الفاتورة": r.invoice_no ?? "", "المادة": r.item_name, "الكمية": Number(r.sale_qty ?? r.qty ?? 0), "الوحدة": r.sale_unit ?? r.unit ?? "",
            "المبيع": Math.round(Number(r.total)), "الكلفة": Math.round(Number(r.cost_iqd)), "الخسارة": Math.round(Number(r.profit_iqd)), "الزبون": r.customer ?? "",
        })) : view === "deleted" ? (list as DeletedRow[]).map((r, n) => ({
            "#": n + 1, "الوقت": fmtBaghdad(r.at), "الفرع": r.branch_id ? ctx.branchName(r.branch_id) : "", "المادة": nameOf(r),
            "ت": String(r.item.murabba_id ?? r.item.item_code ?? ""), "الرصيد": Number(r.item.quantity ?? 0), "الوحدة": String(r.item.base_unit ?? ""),
            ...(a.sell ? { "سعر البيع": r.item.sell_price ?? "" } : {}), ...(a.money ? { "سعر الشراء": r.item.purchase_price ?? "", "عملة الشراء": r.item.purchase_currency ?? "" } : {}),
            "منو": actorText(r),
        })) : (list as EditRow[]).map((r, n) => ({
            "#": n + 1, "الوقت": fmtBaghdad(r.at), "الفرع": r.branch_id ? ctx.branchName(r.branch_id) : "", "المادة": nameOf(r), "التغيير": changeText(ctx, r), "منو": actorText(r),
        }));
        exportXlsx([{ name: v.label, rows: sheet }], `الرقابة_${v.label.replace(/ /g, "_")}`);
    };

    return <div className={`space-y-4 ${loading ? "opacity-60 transition-opacity" : ""}`}>
        <TabIntro line={`منو عدّل أو حذف مادة، وإيمتى، والأسطر اللي انباعت بخسارة. آخر ${a.days} يوم.`} title="الرقابة">
            <ul>
                <li><b>تعديل الأسعار:</b> كل تغيير بسعر البيع أو الشراء أو أسعار التعبئة: القديم ← الجديد، ومنو، وإيمتى.</li>
                <li><b>تعديل المواد:</b> الاسم، والمجموعة، والتعبئة وعددها، والحد الأدنى، والشركة، والمخزن والموقع، والملاحظة. تغيير الرصيد مو هنا: هو بحركات المادة.</li>
                <li><b>المواد المحذوفة:</b> المادة مثل ما كانت وقت الحذف، ومنو حذفها.</li>
                <li><b>بيع بخسارة:</b> أسطر البيع اللي مبيعها أقل من كلفتها (الكلفة = الكمية × سعر الشراء)، بدون الخدمات وبدون البيع بين الفروع، وبس للمشتراة بالدينار.</li>
            </ul>
            <p>الاستيراد من الملف يطلع هنا باسم الموظف اللي سواه. الأرقام من سجل التعديلات بالنظام، وما تتغير من هنا.</p>
        </TabIntro>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {VIEWS.filter(v => v.k !== "loss" || a.money).map(v => <Tile key={v.k} icon={<v.icon size={18} />} tone={v.tone} title={v.label}
                value={enNum(counts[v.k])} sub={v.k === "loss" && counts.loss ? <span dir="ltr">{iqdNum(Math.round(a.loss_total.loss))} د.ع</span> : <span className="hidden sm:inline">{v.hint}</span>}
                active={view === v.k} onOpen={() => setUrlQuery({ view: v.k === "prices" ? null : v.k }, { replace: true, drop: ["who"] })} />)}
        </div>
        {actors.length > 1 && <div className="flex flex-wrap items-center gap-2">
            <Pills size="sm" label="منو" value={who ?? ""} onChange={x => setUrlQuery({ who: x || null }, { replace: true })}
                options={[{ v: "", label: "الكل", count: rows.length }, ...actors.map(([n, c]) => ({ v: n, label: n, count: c }))]} />
        </div>}
        {capped(counts[view])}
        <div className="flex items-center gap-2">
            <span className="flex items-center gap-1.5 text-sm font-bold"><ArrowLeftRight size={15} className="text-muted-foreground" />{VIEWS.find(x => x.k === view)!.label}</span>
            <span className="ms-auto" />
            {list.length > 0 && <ExportButton onClick={exportIt} />}
        </div>
        {view === "loss" && !a.money ? <Empty text="البيع بخسارة يحتاج صلاحية سعر الشراء." />
            : view === "loss" ? <GridTable rows={list as LossRow[]} cols={lossCols} rowKey={r => `${r.sold_at}|${r.invoice_no}|${r.item_name}|${r.total}`}
                search={r => `${r.item_name} ${r.invoice_no ?? ""} ${r.customer ?? ""}`} onOpen={r => open(r.inventory_id)} what="سطر"
                defaultSort={{ key: "loss", dir: 1 }} empty="ماكو بيع بخسارة بهاي الفترة." />
                : view === "deleted" ? <GridTable rows={list as DeletedRow[]} cols={delCols} rowKey={r => String(r.id)} search={r => `${nameOf(r)} ${actorText(r)}`}
                    what="مادة" defaultSort={{ key: "at", dir: -1 }} empty="ماكو مادة انحذفت بهاي الفترة." />
                    : <GridTable rows={list as EditRow[]} cols={editCols} rowKey={r => String(r.id)} search={r => `${nameOf(r)} ${actorText(r)} ${changeText(ctx, r)}`}
                        onOpen={r => open(r.row_id)} what="تعديل" defaultSort={{ key: "at", dir: -1 }}
                        empty={view === "prices" ? "ماكو تعديل أسعار بهاي الفترة." : "ماكو تعديل على المواد بهاي الفترة."} />}
    </div>;
}
