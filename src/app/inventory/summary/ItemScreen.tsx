"use client";

// One item's screen (?item=…): opened from any sub-tab, a screen of its own with رجوع (not a side drawer).
// Its summary, its alerts, its sales month by month over 12 months (a smooth line), its stock in every branch,
// its prices and margin (only with the price permissions), and its last 80 stock movements
// (inventory_item_detail, migration 20261251).
import { type ReactNode, useMemo, useState } from "react";
import { fmtBaghdad, enNum } from "@/lib/attendance";
import { formatInventoryStock, type InventoryPackaging } from "@/lib/inventory";
import { iqdNum, usd } from "@/lib/salesLedger";
import { setUrlQuery } from "@/lib/useUrlQuery";
import { SmoothLineChart } from "@/components/SmoothLineChart";
import type { Ctx } from "./ctx";
import { alertsOf, ALERTS, daysSince, fixPkg, fmtQty, marginOf, wrongUnitOf } from "./model";
import { type Col, type Crumb, GridTable, Pills, ScreenHead, Spinner, useRpc } from "./shared";

type Pkg = InventoryPackaging & { base_unit: string | null };
type Detail = {
    sell: boolean; money: boolean;
    item: Pkg & {
        id: string; branch_id: string; name: string; item_code: string | null; murabba_id: string | null; unit: string | null;
        main_category_id: string | null; brand_id: string | null; supplier: string | null; store: string | null; location: string | null;
        quantity: number; min_quantity: number | null; created_at: string | null; currency: "IQD" | "USD";
        sell_price: number | null; special_price: number | null; price_wholesale: number | null;
        purchase_price: number | null; last_purchase_price: number | null; unit_cost: number | null;
    };
    branches: (Pkg & { id: string; branch_id: string; quantity: number; min_quantity: number | null; unit: string | null; last_sold: string | null })[];
    monthly: [string, number, number, number | null, number, number][];
    moves: { at: string; type: string; change: number | null; before: number | null; after: number | null; user: string | null }[];
};
type Move = Detail["moves"][number];
const AR_MONTHS = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
const stock = (p: InventoryPackaging) => { try { return formatInventoryStock(p); } catch { return String(p.quantity); } };
const baseUnit = (p: Pkg) => String(p.base_unit || p.unit1 || "قطعة").trim();

export function ItemScreen({ id, ctx, root, onMissing }: { id: string; ctx: Ctx | null; root: Crumb[]; onMissing: () => void }) {
    const r = useRpc<Detail>("inventory_item_detail", { p_id: id }, onMissing);
    const [metric, setMetric] = useState<"qty" | "sales" | "profit">("qty");
    const d = r.data;
    const back = () => setUrlQuery({ item: null });
    const fromList = ctx?.byId.get(id) ?? null;
    const alerts = useMemo(() => (fromList && ctx ? alertsOf(fromList, { sell: ctx.ins.sell, money: ctx.ins.money, otherCat: ctx.otherCat, dup: ctx.dup }) : []), [fromList, ctx]);
    const branchName = (b: string) => ctx?.branchName(b) ?? "—";

    if (r.failed) return <section className="space-y-3"><ScreenHead crumbs={[...root, { label: "المادة" }]} onBack={back} />
        <div className="glass-card rounded-2xl p-8 text-center text-sm text-red-500">ما انجلبت المادة. جرّب «تحديث».</div></section>;
    if (!d) return <section className="space-y-3"><ScreenHead crumbs={[...root, { label: fromList?.name ?? "…" }]} onBack={back} /><Spinner /></section>;

    // A tyre recorded in «لتر» counts in «قطعة» here too (see wrongUnitOf); the record is listed in «تنبيهات المواد».
    const catOf = ctx?.catName(d.item.main_category_id) ?? null;
    const fix = <P extends Pkg>(p: P): P => ({ ...p, ...fixPkg(p, wrongUnitOf(p, d.item.name, catOf)) });
    const it = fix(d.item), unit = baseUnit(it);
    const wrong = wrongUnitOf(d.item, d.item.name, catOf);
    const months = d.monthly.map(([m, q, t, p, n, bad]) => {
        const [y, mo] = m.slice(0, 7).split("-").map(Number);
        return { label: `${mo}/${String(y).slice(2)}`, long: `${AR_MONTHS[mo - 1]} ${y}`, q: Number(q), t: Number(t), p: p == null ? null : Number(p), n, bad };
    });
    const pts = months.map(m => ({
        label: m.label, long: m.long,
        value: metric === "qty" ? m.q : metric === "sales" ? m.t : m.p ?? 0,
        sub: `${enNum(m.n)} سطر بيع${m.bad ? ` · ${enNum(m.bad)} بوحدة غير معروفة` : ""}`,
    }));
    const fmt = metric === "qty" ? (n: number) => `${fmtQty(n)} ${unit}` : (n: number) => `${iqdNum(Math.round(n))} د.ع`;
    const y = months.reduce((a, m) => ({ q: a.q + m.q, t: a.t + m.t, p: a.p + (m.p ?? 0) }), { q: 0, t: 0, p: 0 });
    const margin = fromList ? marginOf(fromList) : null;
    const lastSold = d.branches.find(b => b.id === it.id)?.last_sold ?? null;

    const moveCols: Col<Move>[] = [
        { key: "at", label: "الوقت", get: m => m.at, show: m => <span dir="ltr" className="whitespace-nowrap">{fmtBaghdad(m.at)}</span> },
        { key: "type", label: "الحركة", get: m => m.type, show: m => <b>{m.type}</b> },
        { key: "change", label: "التغيير", num: true, get: m => m.change, show: m => m.change == null ? "—" : <span className={Number(m.change) < 0 ? "text-red-500" : "text-emerald-600 dark:text-emerald-400"} dir="ltr">{Number(m.change) > 0 ? "+" : ""}{fmtQty(Number(m.change))}</span> },
        { key: "before", label: "قبل", num: true, get: m => m.before, show: m => m.before == null ? "—" : fmtQty(Number(m.before)) },
        { key: "after", label: "بعد", num: true, get: m => m.after, show: m => m.after == null ? "—" : fmtQty(Number(m.after)) },
        { key: "user", label: "بواسطة", get: m => m.user, show: m => m.user ?? "—" },
    ];

    return <section className="space-y-4">
        <ScreenHead crumbs={[...root, { label: it.name }]} onBack={back} />
        <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-start gap-3">
                <div className="flex-1 min-w-[14rem]">
                    <h2 className="text-lg font-bold" dir="auto">{it.name}</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">{[(it.murabba_id || it.item_code) && `ت ${it.murabba_id || it.item_code}`, branchName(it.branch_id),
                        ctx?.catName(it.main_category_id), ctx?.brandName(it.brand_id)].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="text-end">
                    <div className={`text-xl font-bold ${Number(it.quantity) < 0 ? "text-red-500" : ""}`}>{Number(it.quantity) === 0 ? "نافد" : stock({ ...it, quantity: Number(it.quantity) })}</div>
                    <div className="text-[11px] text-muted-foreground">الرصيد{it.min_quantity ? ` · الحد الأدنى ${fmtQty(Number(it.min_quantity))} ${unit}` : ""}</div>
                </div>
            </div>
            <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2 text-sm">
                <Fact k="الوحدة" v={<>{unit}{wrong && <span className="block text-[11px] text-sky-500 font-normal">مسجلة «{wrong}»: تحتاج تصليح</span>}</>} />
                <Fact k="المورد" v={it.supplier ?? <span className="text-amber-500">بدون مورد</span>} />
                <Fact k="المخزن / الموقع" v={[it.store, it.location].filter(Boolean).join(" · ") || "—"} />
                <Fact k="آخر بيع" v={lastSold ? <><span dir="ltr">{lastSold}</span> <span className="text-[11px] text-muted-foreground">(قبل {enNum(daysSince(lastSold) ?? 0)} يوم)</span></> : <span className="text-amber-500">ما انباعت</span>} />
                {fromList && <Fact k={`بالفترة (${ctx?.days} يوم)`} v={<>{fmtQty(fromList.pq)} {unit} · <span dir="ltr">{iqdNum(Math.round(fromList.ps))}</span> د.ع</>} />}
                <Fact k="مبيعات 12 شهر" v={<>{fmtQty(y.q)} {unit} · <span dir="ltr">{iqdNum(Math.round(y.t))}</span> د.ع</>} />
                {fromList?.counted && <Fact k="آخر جرد" v={<span dir="ltr">{fromList.counted}</span>} />}
                {fromList?.stagnant && <Fact k="الحالة" v={<span className="text-amber-500 font-bold">راكدة ({ctx?.days} يوم)</span>} />}
            </dl>
            {alerts.length > 0 && <div className="flex flex-wrap gap-1.5 pt-1">{alerts.map(k => <span key={k} title={ALERTS[k].hint}
                className={`px-2 py-0.5 rounded-md border text-xs font-bold ${ALERTS[k].tone}`}>{ALERTS[k].label}</span>)}</div>}
        </div>

        <section className="glass-card rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-2 mb-4">
                <h3 className="font-bold text-sm flex-1">المبيعات آخر 12 شهر <span className="text-xs text-muted-foreground font-normal">(بدون البيع بين الفروع)</span></h3>
                <Pills size="sm" value={metric} onChange={setMetric} options={[{ v: "qty", label: `الكمية (${unit})` }, { v: "sales", label: "المبيعات" }, ...(d.money ? [{ v: "profit" as const, label: "الربح" }] : [])]} />
            </div>
            <SmoothLineChart points={pts} format={fmt} />
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="glass-card rounded-2xl p-4">
                <h3 className="font-bold text-sm mb-3">الرصيد بكل فرع</h3>
                <ul className="divide-y divide-border/50 text-sm">{d.branches.map(fix).map(b => {
                    const self = b.id === it.id;
                    const body = <>
                        <span className="flex-1 font-bold">{branchName(b.branch_id)}{self && <span className="ms-1.5 text-[10px] text-rose-500">(هاي المادة)</span>}</span>
                        <span className={`tabular-nums ${Number(b.quantity) < 0 ? "text-red-500" : ""}`}>{Number(b.quantity) === 0 ? "نافد" : stock({ ...b, quantity: Number(b.quantity) })}</span>
                        <span className="w-28 text-end text-[11px] text-muted-foreground">{b.last_sold ? <>آخر بيع <span dir="ltr">{b.last_sold}</span></> : "ما انباعت"}</span>
                    </>;
                    return <li key={b.id}>{self ? <div className="flex items-center gap-3 py-2">{body}</div>
                        : <button type="button" onClick={() => setUrlQuery({ item: b.id })} className="w-full flex items-center gap-3 py-2 text-start hover:bg-rose-500/5 rounded-lg">{body}</button>}</li>;
                })}</ul>
            </section>
            {(d.sell || d.money) && <section className="glass-card rounded-2xl p-4">
                <h3 className="font-bold text-sm mb-3">الأسعار والهامش</h3>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    {d.sell && <><Fact k={`سعر البيع (لكل ${unit})`} v={price(it.sell_price)} /><Fact k="السعر الخاص" v={price(it.special_price)} /><Fact k="سعر الجملة" v={price(it.price_wholesale)} /></>}
                    {d.money && <><Fact k="سعر الشراء" v={price(it.purchase_price, it.currency)} /><Fact k="آخر شراء" v={price(it.last_purchase_price, it.currency)} />
                        <Fact k="كلفة الوحدة" v={price(it.unit_cost, it.currency)} /></>}
                    {d.sell && d.money && <Fact k="هامش الربح" v={margin == null ? <span className="text-muted-foreground text-xs">{it.currency === "USD" ? "الشراء بالدولار: ما ينحسب" : "—"}</span>
                        : <b className={margin < 0.1 ? "text-amber-500" : margin > 0.75 ? "text-violet-500" : "text-emerald-600 dark:text-emerald-400"}>{Math.round(margin * 100)}%</b>} />}
                </dl>
            </section>}
        </div>

        <section className="space-y-2">
            <h3 className="font-bold text-sm px-1">آخر الحركات <span className="text-xs text-muted-foreground font-normal">(آخر 80، بوحدة {unit})</span></h3>
            <GridTable rows={d.moves} cols={moveCols} rowKey={m => `${m.at}|${m.type}|${m.after}`} what="حركة" empty="ماكو حركات مسجلة." />
        </section>
    </section>;
}

function Fact({ k, v }: { k: string; v: ReactNode }) {
    return <div className="min-w-0"><dt className="text-[11px] text-muted-foreground">{k}</dt><dd className="font-bold truncate">{v}</dd></div>;
}
function price(n: number | null, currency: "IQD" | "USD" = "IQD") {
    if (n == null || !Number(n)) return <span className="text-muted-foreground">—</span>;
    return currency === "USD" ? <span className="text-sky-500" dir="ltr">{usd(n)}</span> : <span dir="ltr">{iqdNum(n)} <span className="text-[10px] text-muted-foreground">د.ع</span></span>;
}
