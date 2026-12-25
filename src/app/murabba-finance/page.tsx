"use client";

// «مالية المربع» (Owner and Admin only). Live figures from the Murabba database of each branch: the agent
// (tools/murabba-agent) mirrors every Murabba table every two minutes (migration 20261295), and these
// functions read it: sales, profit, purchases, expenses, cash, what others owe us and what we owe, stock,
// and deleted or edited invoices — for any day or period. Each currency stays apart, never added together.
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
    AlertTriangle, ArrowDownLeft, ArrowUpRight, Banknote, Boxes, Building2, CheckCircle2, Copy, Database, Link2, Loader2,
    Receipt, RefreshCw, Search, ShoppingCart, Trash2, TrendingUp, Wallet,
} from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { supabase } from "@/lib/supabase";
import { dbMessage, enNum, rpc } from "@/lib/attendance";
import { showError } from "@/lib/alerts";

type Cur = {
    cur: number; currency: string | null; sales_count: number; sales: number; sales_paid: number; sales_credit: number; sales_discount: number;
    profit: number; sales_cost: number; purchases_count: number; purchases: number; purchases_paid: number; purchases_credit: number;
    expenses: number; receipts: number; payments: number; cash_flow: number;
};
type Summary = { currencies: Cur[]; expenses_by_account: { account: string; currency_id: number; amount: number }[]; deleted_sales: number; edited_sales: number };
type Source = { id: string; branch_id: string | null; name: string; last_sync_at: string | null; last_error: string | null; last_counts: unknown; disabled: boolean };
type Balance = { source_id: string; account_id: number; name: string | null; type_id: number | null; currency_id: number; balance: number; last_move: string | null };
type Daily = { day: string; currency_id: number; sales: number; sales_paid: number; profit: number; purchases: number; expenses: number };
type StockRow = { source_id: string; item_id: number; name: string; code: string | null; qty: number; buy_price: number | null; buy_currency_id: number | null; sale_price: number | null; sale_currency_id: number | null };
type StockValue = { currency_id: number; items: number; value: number; negative_items: number };
type Change = { source_id: string; id: number; bill_no: number; op_type: number; bill_date: string; account: string | null; currency_id: number | null; amount: number; deleted: boolean; removed_at: string | null; is_edit: boolean };
type TableRow = { source_id: string; db: string; tbl: string; columns: Record<string, string> | null; has_rv: boolean; source_rows: number | null; stored_rows: number; synced_at: string };

const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400_000).toISOString().slice(0, 10);
const monthStart = (d: string) => d.slice(0, 8) + "01";
const money = (n: number | null | undefined) => (n == null ? "—" : enNum(Number(n)));
const ago = (iso: string | null) => {
    if (!iso) return "ما انسحب بعد";
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    return m < 1 ? "هسه" : m < 60 ? `قبل ${m} دقيقة` : m < 1440 ? `قبل ${Math.round(m / 60)} ساعة` : `قبل ${Math.round(m / 1440)} يوم`;
};
const OP: Record<number, string> = { 2: "بيع", 9: "شراء" };

// Murabba account types (the Iraqi unified chart of accounts, confirmed on the garage database).
const DEBT_GROUPS: { key: string; title: string; hint: string; types: number[] | null; sign: 1 | -1 }[] = [
    { key: "us", title: "الديون لنا", hint: "زبائن وحسابات عليها فلوس إلنا", types: null, sign: 1 },
    { key: "them", title: "الديون علينا", hint: "شركات وموردين نطلبهم", types: null, sign: -1 },
    { key: "branches", title: "حسابات الأفرع", hint: "بيع وشراء بين الأفرع", types: [1631], sign: 1 },
];
const CASH_TYPES = [1811, 1812, 1832];
const isExpenseType = (t: number | null) => t != null && t >= 3000 && t < 4000;
const isRevenueType = (t: number | null) => t != null && t >= 4000 && t < 5000;

type Tab = "daily" | "debts" | "cash" | "expenses" | "stock" | "changes" | "tables" | "link";
const TABS: { key: Tab; label: string; icon: typeof Wallet }[] = [
    { key: "daily", label: "يومي", icon: TrendingUp },
    { key: "debts", label: "الديون", icon: ArrowDownLeft },
    { key: "cash", label: "الصناديق", icon: Wallet },
    { key: "expenses", label: "المصروفات", icon: Receipt },
    { key: "stock", label: "المخزن", icon: Boxes },
    { key: "changes", label: "المحذوف والمعدّل", icon: Trash2 },
    { key: "tables", label: "كل الجداول", icon: Database },
    { key: "link", label: "الربط", icon: Link2 },
];

export default function MurabbaFinancePage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const allowed = employeeRole === "Owner" || employeeRole === "Admin";

    const [from, setFrom] = useState(today());
    const [to, setTo] = useState(today());
    const [source, setSource] = useState<string>("");
    const [tab, setTab] = useState<Tab>("daily");
    const [tick, setTick] = useState(0);
    const [missing, setMissing] = useState(false);

    const [sources, setSources] = useState<Source[] | null>(null);
    const [summary, setSummary] = useState<Summary | null>(null);
    const [busy, setBusy] = useState(false);
    const [now, setNow] = useState(0);

    const src = source || null;
    const live = to === today();

    const loadHead = useCallback(async () => {
        setBusy(true);
        const [s, m] = await Promise.all([rpc("murabba_sources"), rpc("murabba_summary", { p_from: from, p_to: to, p_source: src })]);
        setBusy(false);
        setNow(Date.now());
        if (s.error && /does not exist|PGRST202|schema cache/i.test(s.error.message + (s.error.code || ""))) { setMissing(true); return; }
        if (s.error) return showError("ما انقرت القواعد المربوطة", dbMessage(s.error));
        setSources(s.data || []);
        if (m.error) return showError("ما انقرا الملخص", dbMessage(m.error));
        setSummary(m.data as Summary);
    }, [from, to, src]);

    useEffect(() => {
        if (!allowed) return;
        const t = setTimeout(loadHead, 0);
        return () => clearTimeout(t);
    }, [allowed, loadHead, tick]);
    // Live: refresh every minute while the period ends today.
    useEffect(() => {
        if (!allowed || !live) return;
        const t = setInterval(() => setTick(x => x + 1), 60_000);
        return () => clearInterval(t);
    }, [allowed, live]);

    const curName = useMemo(() => {
        const m = new Map<number, string>();
        summary?.currencies.forEach(c => { if (c.currency) m.set(c.cur, c.currency); });
        return (id: number | null | undefined) => (id == null ? "" : m.get(id) || (id === 1 ? "دينار" : id === 2 ? "دولار" : `عملة ${id}`));
    }, [summary]);

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!allowed) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;

    const preset = (f: string, t: string) => { setFrom(f); setTo(t); };
    const t0 = today();
    const presets: { label: string; f: string; t: string }[] = [
        { label: "اليوم", f: t0, t: t0 },
        { label: "أمس", f: addDays(t0, -1), t: addDays(t0, -1) },
        { label: "آخر 7 أيام", f: addDays(t0, -6), t: t0 },
        { label: "هذا الشهر", f: monthStart(t0), t: t0 },
    ];

    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-7xl mx-auto space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-teal-500/10 text-teal-500 grid place-items-center"><Banknote size={24} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">مالية المربع</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "مو مفعّلة على القاعدة بعد (migration 20261295)." : "لايف من قاعدة المربع بكل فرع، كل دقيقتين."}</p></div>
            </div>
            <button type="button" onClick={() => setTick(x => x + 1)} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث" aria-label="تحديث">
                <RefreshCw size={16} className={busy ? "animate-spin" : ""} /></button>
        </header>

        {!missing && <>
            <section className="glass-card rounded-2xl p-3 flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">من
                    <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground" /></label>
                <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">إلى
                    <input type="date" value={to} min={from} max={t0} onChange={e => setTo(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground" /></label>
                <div className="flex flex-wrap gap-1">
                    {presets.map(p => <button key={p.label} type="button" onClick={() => preset(p.f, p.t)}
                        className={`h-10 px-3 rounded-xl text-sm font-bold border ${from === p.f && to === p.t ? "bg-teal-600 text-white border-teal-600" : "bg-background border-border"}`}>{p.label}</button>)}
                </div>
                <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground ms-auto">الفرع
                    <select value={source} onChange={e => setSource(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground min-w-44">
                        <option value="">كل الأفرع المربوطة</option>
                        {(sources || []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select></label>
            </section>

            <SyncStrip sources={sources} now={now} />

            <SummaryCards summary={summary} curName={curName} loading={busy && !summary} live={live} />

            <nav className="flex flex-wrap gap-1.5">
                {TABS.map(t => <button key={t.key} type="button" onClick={() => setTab(t.key)}
                    className={`h-10 px-3.5 rounded-xl text-sm font-bold flex items-center gap-1.5 border ${tab === t.key ? "bg-foreground text-background border-foreground" : "bg-background border-border"}`}>
                    <t.icon size={15} /> {t.label}</button>)}
            </nav>

            {tab === "daily" && <DailyTab from={from} to={to} src={src} tick={tick} curName={curName} />}
            {tab === "debts" && <DebtsTab asOf={to} src={src} tick={tick} curName={curName} />}
            {tab === "cash" && <CashTab asOf={to} src={src} tick={tick} curName={curName} />}
            {tab === "expenses" && <ExpensesTab summary={summary} curName={curName} />}
            {tab === "stock" && <StockTab src={src} tick={tick} curName={curName} />}
            {tab === "changes" && <ChangesTab from={from} to={to} src={src} tick={tick} curName={curName} />}
            {tab === "tables" && <TablesTab src={src} tick={tick} />}
            {tab === "link" && <LinkTab sources={sources} onDone={() => setTick(x => x + 1)} />}
        </>}
    </div></main>;
}

// ── pieces ───────────────────────────────────────────────────────────────────────────────────────────
function Card({ icon: Icon, tone, title, children, sub }: { icon: typeof Wallet; tone: string; title: string; children: ReactNode; sub?: ReactNode }) {
    return <div className="glass-card rounded-2xl p-3.5 flex flex-col gap-2 min-w-0">
        <div className="flex items-center gap-2"><span className={`w-8 h-8 rounded-xl grid place-items-center shrink-0 ${tone}`}><Icon size={16} /></span>
            <span className="text-xs font-bold text-muted-foreground leading-tight">{title}</span></div>
        <div className="text-xl font-bold tabular-nums truncate" dir="ltr">{children}</div>
        {sub && <div className="text-[11px] text-muted-foreground leading-relaxed">{sub}</div>}
    </div>;
}
const Panel = ({ title, right, children }: { title: ReactNode; right?: ReactNode; children: ReactNode }) =>
    <section className="glass-card rounded-2xl overflow-hidden">
        <div className="p-3 flex flex-wrap items-center gap-2 border-b border-border"><h2 className="font-bold text-sm">{title}</h2>{right && <div className="ms-auto flex items-center gap-2">{right}</div>}</div>
        {children}
    </section>;
const Empty = ({ text }: { text: string }) => <div className="py-12 text-center text-sm text-muted-foreground">{text}</div>;
const Spin = () => <div className="py-12 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
const TH = "px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap text-start";
const TD = "px-3 py-2 text-sm whitespace-nowrap";
const NUMC = "px-3 py-2 text-sm text-end tabular-nums whitespace-nowrap";

function useRpc<T>(fn: string, args: Record<string, unknown> | null, tick: number) {
    const [data, setData] = useState<T | null>(null);
    const [loading, setLoading] = useState(false);
    const key = JSON.stringify(args);
    useEffect(() => {
        if (!args) return;
        let alive = true;
        Promise.resolve().then(() => { if (alive) setLoading(true); });
        rpc(fn, args).then(({ data, error }: { data: T; error: { message?: string } | null }) => {
            if (!alive) return;
            setLoading(false);
            if (error) { showError("ما انقرت البيانات", dbMessage(error)); return; }
            setData(data);
        });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fn, key, tick]);
    return { data, loading };
}

function SyncStrip({ sources, now }: { sources: Source[] | null; now: number }) {
    if (!sources) return null;
    if (sources.length === 0) return <div className="glass-card rounded-2xl p-4 text-sm flex items-center gap-2 text-amber-600">
        <AlertTriangle size={16} /> ماكو فرع مربوط بعد. من تبويب «الربط» اعمل رمز للفرع وحطه ببرنامج السحب على حاسبة المربع.</div>;
    return <div className="flex flex-wrap gap-2">
        {sources.map(s => {
            const stale = !s.last_sync_at || now - new Date(s.last_sync_at).getTime() > 10 * 60000;
            const bad = !!s.last_error || stale;
            return <div key={s.id} title={s.last_error || ""} className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 ${bad ? "border-amber-500/40 bg-amber-500/10 text-amber-600" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"}`}>
                {bad ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />} {s.name}: <span className="font-normal">{ago(s.last_sync_at)}{s.last_error ? " · بيه خطأ" : ""}</span></div>;
        })}
    </div>;
}

function SummaryCards({ summary, curName, loading, live }: { summary: Summary | null; curName: (id: number) => string; loading: boolean; live: boolean }) {
    if (loading) return <Spin />;
    if (!summary) return null;
    if (summary.currencies.length === 0) return <div className="glass-card rounded-2xl"><Empty text="ماكو حركة بهذي الفترة." /></div>;
    return <div className="space-y-3">
        {summary.currencies.map(c => <div key={c.cur} className="space-y-2">
            {summary.currencies.length > 1 && <div className="text-xs font-bold text-muted-foreground">بـ{curName(c.cur)}</div>}
            <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
                <Card icon={TrendingUp} tone="bg-sky-500/10 text-sky-500" title={live ? "المبيعات (لايف)" : "المبيعات"}
                    sub={<>{enNum(c.sales_count)} فاتورة · نقدي {money(c.sales_paid)} · آجل {money(c.sales_credit)}{Number(c.sales_discount) > 0 && <> · خصم {money(c.sales_discount)}</>}</>}>{money(c.sales)}</Card>
                <Card icon={Banknote} tone="bg-emerald-500/10 text-emerald-500" title="الأرباح"
                    sub={<>كلفة المباع {money(c.sales_cost)}{Number(c.sales) > 0 && <> · {Math.round(Number(c.profit) / Number(c.sales) * 100)}%</>}</>}>
                    <span className={Number(c.profit) < 0 ? "text-red-500" : "text-emerald-500"}>{money(c.profit)}</span></Card>
                <Card icon={ShoppingCart} tone="bg-violet-500/10 text-violet-500" title="المشتريات"
                    sub={<>{enNum(c.purchases_count)} فاتورة · نقدي {money(c.purchases_paid)} · آجل {money(c.purchases_credit)}</>}>{money(c.purchases)}</Card>
                <Card icon={Receipt} tone="bg-rose-500/10 text-rose-500" title="المصروفات" sub="سندات الصرف">{money(c.expenses)}</Card>
                <Card icon={ArrowDownLeft} tone="bg-teal-500/10 text-teal-500" title="سندات القبض" sub="فلوس استلمناها">{money(c.receipts)}</Card>
                <Card icon={ArrowUpRight} tone="bg-orange-500/10 text-orange-500" title="سندات الدفع" sub="فلوس انطيناها">{money(c.payments)}</Card>
                <Card icon={Wallet} tone="bg-amber-500/10 text-amber-500" title="حركة النقد" sub="نقدي البيع − نقدي الشراء + الداخل للصناديق − الطالع منها">
                    <span className={Number(c.cash_flow) < 0 ? "text-red-500" : ""}>{money(c.cash_flow)}</span></Card>
            </div>
        </div>)}
        {(summary.deleted_sales > 0 || summary.edited_sales > 0) && <div className="text-xs text-amber-600 flex items-center gap-1.5"><AlertTriangle size={13} />
            بهذي الفترة: {enNum(summary.deleted_sales)} فاتورة بيع محذوفة{summary.edited_sales > 0 && <> و{enNum(summary.edited_sales)} معدّلة</>} (تبويب «المحذوف والمعدّل»).</div>}
    </div>;
}

function DailyTab({ from, to, src, tick, curName }: { from: string; to: string; src: string | null; tick: number; curName: (id: number) => string }) {
    const { data, loading } = useRpc<Daily[]>("murabba_daily", { p_from: from, p_to: to, p_source: src }, tick);
    const rows = data || [];
    const multi = new Set(rows.map(r => r.currency_id)).size > 1;
    return <Panel title="كل يوم">
        {loading && !data ? <Spin /> : rows.length === 0 ? <Empty text="ماكو حركة." /> :
            <div className="overflow-x-auto"><table className="w-full">
                <thead className="bg-muted/50"><tr><th className={TH}>اليوم</th>{multi && <th className={TH}>العملة</th>}<th className={TH + " text-end"}>المبيعات</th><th className={TH + " text-end"}>النقدي</th>
                    <th className={TH + " text-end"}>الربح</th><th className={TH + " text-end"}>المشتريات</th><th className={TH + " text-end"}>المصروفات</th></tr></thead>
                <tbody>{[...rows].reverse().map(r => <tr key={r.day + r.currency_id} className="border-t border-border">
                    <td className={TD} dir="ltr">{r.day}</td>{multi && <td className={TD}>{curName(r.currency_id)}</td>}
                    <td className={NUMC}>{money(r.sales)}</td><td className={NUMC}>{money(r.sales_paid)}</td>
                    <td className={NUMC + (Number(r.profit) < 0 ? " text-red-500" : " text-emerald-600")}>{money(r.profit)}</td>
                    <td className={NUMC}>{money(r.purchases)}</td><td className={NUMC}>{money(r.expenses)}</td></tr>)}</tbody>
            </table></div>}
    </Panel>;
}

function DebtsTab({ asOf, src, tick, curName }: { asOf: string; src: string | null; tick: number; curName: (id: number) => string }) {
    const { data, loading } = useRpc<Balance[]>("murabba_balances", { p_as_of: asOf, p_source: src }, tick);
    const [q, setQ] = useState("");
    const rows = (data || []).filter(b => !CASH_TYPES.includes(b.type_id ?? -1) && !isExpenseType(b.type_id) && !isRevenueType(b.type_id));
    const filt = rows.filter(b => !q.trim() || (b.name || "").includes(q.trim()));
    const groups = DEBT_GROUPS.map(g => {
        const list = filt.filter(b => g.types ? g.types.includes(b.type_id ?? -1)
            : !(b.type_id === 1631) && (g.sign > 0 ? Number(b.balance) > 0 : Number(b.balance) < 0));
        const totals = new Map<number, number>();
        list.forEach(b => totals.set(b.currency_id, (totals.get(b.currency_id) || 0) + Number(b.balance) * g.sign));
        return { ...g, list, totals };
    });
    return <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">الأرصدة لحد نهاية <span dir="ltr" className="font-bold text-foreground">{asOf}</span>
            <label className="ms-auto relative"><Search size={14} className="absolute top-3 start-3 text-muted-foreground" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث بالاسم" className="h-10 ps-8 pe-3 rounded-xl bg-background border border-border text-sm text-foreground" /></label></div>
        {loading && !data ? <Spin /> : <div className="grid lg:grid-cols-3 gap-3">
            {groups.map(g => <Panel key={g.key} title={<>{g.title} <span className="text-muted-foreground font-normal text-xs">{g.hint}</span></>}
                right={<span className="text-sm font-bold tabular-nums" dir="ltr">{[...g.totals].map(([c, v]) => `${money(v)} ${curName(c)}`).join(" · ") || "0"}</span>}>
                {g.list.length === 0 ? <Empty text="ماكو." /> : <div className="max-h-[480px] overflow-y-auto"><table className="w-full"><tbody>
                    {g.list.map(b => <tr key={b.source_id + b.account_id + "-" + b.currency_id} className="border-t border-border first:border-t-0">
                        <td className={TD + " whitespace-normal"}>{b.name || `حساب ${b.account_id}`}</td>
                        <td className={NUMC + (g.key === "branches" ? (Number(b.balance) < 0 ? " text-red-500" : " text-emerald-600") : "")}>
                            {money(Number(b.balance) * (g.key === "branches" ? 1 : g.sign))} <span className="text-[10px] text-muted-foreground">{curName(b.currency_id)}</span></td>
                    </tr>)}</tbody></table></div>}
            </Panel>)}
        </div>}
        <p className="text-[11px] text-muted-foreground">بحسابات الأفرع: الموجب على الفرع إلنا، والسالب إله علينا. الأرصدة محسوبة من الفواتير والسندات من أول ما تبدي قاعدة المربع الحالية.</p>
    </div>;
}

function CashTab({ asOf, src, tick, curName }: { asOf: string; src: string | null; tick: number; curName: (id: number) => string }) {
    const { data, loading } = useRpc<Balance[]>("murabba_balances", { p_as_of: asOf, p_source: src }, tick);
    const boxes = (data || []).filter(b => CASH_TYPES.includes(b.type_id ?? -1));
    return <Panel title={<>الصناديق لحد نهاية <span dir="ltr">{asOf}</span> <span className="text-muted-foreground font-normal text-xs">من السندات (الداخل − الطالع)</span></>}>
        {loading && !data ? <Spin /> : boxes.length === 0 ? <Empty text="ماكو حركة صناديق." /> : <table className="w-full"><tbody>
            {boxes.map(b => <tr key={b.source_id + b.account_id + "-" + b.currency_id} className="border-t border-border first:border-t-0">
                <td className={TD}>{b.name || `حساب ${b.account_id}`}</td>
                <td className={NUMC + (Number(b.balance) < 0 ? " text-red-500" : "")}>{money(b.balance)} <span className="text-[10px] text-muted-foreground">{curName(b.currency_id)}</span></td>
                <td className={TD + " text-xs text-muted-foreground"}>آخر حركة <span dir="ltr">{b.last_move?.slice(0, 16).replace("T", " ") || "—"}</span></td></tr>)}
        </tbody></table>}
        <p className="p-3 text-[11px] text-muted-foreground border-t border-border">ملاحظة: النقدي من فواتير البيع والشراء ما يبين بأي صندوق انحط؛ مجموعه يطلع بكارت «حركة النقد» فوك. الرصيد الافتتاحي قبل بداية قاعدة المربع الحالية مو محسوب.</p>
    </Panel>;
}

function ExpensesTab({ summary, curName }: { summary: Summary | null; curName: (id: number) => string }) {
    const rows = summary?.expenses_by_account || [];
    return <Panel title="المصروفات حسب الحساب">
        {rows.length === 0 ? <Empty text="ماكو مصروفات بهذي الفترة." /> : <table className="w-full"><tbody>
            {rows.map(r => <tr key={r.account + r.currency_id} className="border-t border-border first:border-t-0">
                <td className={TD}>{r.account}</td><td className={NUMC}>{money(r.amount)} <span className="text-[10px] text-muted-foreground">{curName(r.currency_id)}</span></td></tr>)}
        </tbody></table>}
    </Panel>;
}

function StockTab({ src, tick, curName }: { src: string | null; tick: number; curName: (id: number) => string }) {
    const [q, setQ] = useState("");
    const [search, setSearch] = useState("");
    useEffect(() => { const t = setTimeout(() => setSearch(q), 400); return () => clearTimeout(t); }, [q]);
    const value = useRpc<StockValue[]>("murabba_stock_value", { p_source: src }, tick);
    const list = useRpc<StockRow[]>("murabba_stock", { p_source: src, p_search: search || null, p_limit: 500 }, tick);
    return <div className="space-y-3">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {(value.data || []).map(v => <Card key={v.currency_id} icon={Boxes} tone="bg-indigo-500/10 text-indigo-500" title={`قيمة المخزن بسعر الشراء (${curName(v.currency_id)})`}
                sub={<>{enNum(v.items)} مادة موجودة{v.negative_items > 0 && <> · {enNum(v.negative_items)} بالسالب</>}</>}>{money(v.value)}</Card>)}
        </div>
        <Panel title="المواد" right={<label className="relative"><Search size={14} className="absolute top-3 start-3 text-muted-foreground" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث بالاسم أو الكود" className="h-10 ps-8 pe-3 rounded-xl bg-background border border-border text-sm" /></label>}>
            {list.loading && !list.data ? <Spin /> : (list.data || []).length === 0 ? <Empty text="ماكو مواد." /> :
                <div className="overflow-x-auto max-h-[560px] overflow-y-auto"><table className="w-full">
                    <thead className="bg-muted/50 sticky top-0"><tr><th className={TH}>المادة</th><th className={TH}>الكود</th><th className={TH + " text-end"}>الرصيد</th>
                        <th className={TH + " text-end"}>سعر الشراء</th><th className={TH + " text-end"}>سعر البيع</th></tr></thead>
                    <tbody>{(list.data || []).map(r => <tr key={r.source_id + r.item_id} className="border-t border-border">
                        <td className={TD + " whitespace-normal font-bold"}>{r.name}</td><td className={TD + " text-xs text-muted-foreground"} dir="ltr">{r.code || "—"}</td>
                        <td className={NUMC + (Number(r.qty) < 0 ? " text-red-500" : "")}>{Number(r.qty).toLocaleString("en-US", { maximumFractionDigits: 2 })}</td>
                        <td className={NUMC}>{money(r.buy_price)} <span className="text-[10px] text-muted-foreground">{curName(r.buy_currency_id ?? 0)}</span></td>
                        <td className={NUMC}>{money(r.sale_price)} <span className="text-[10px] text-muted-foreground">{curName(r.sale_currency_id ?? 0)}</span></td></tr>)}</tbody>
                </table></div>}
        </Panel>
    </div>;
}

function ChangesTab({ from, to, src, tick, curName }: { from: string; to: string; src: string | null; tick: number; curName: (id: number) => string }) {
    const { data, loading } = useRpc<Change[]>("murabba_bill_changes", { p_from: from, p_to: to, p_source: src }, tick);
    const rows = data || [];
    return <Panel title="الفواتير المحذوفة والمعدّلة">
        {loading && !data ? <Spin /> : rows.length === 0 ? <Empty text="ماكو فواتير محذوفة أو معدّلة بهذي الفترة." /> :
            <div className="overflow-x-auto"><table className="w-full">
                <thead className="bg-muted/50"><tr><th className={TH}>التاريخ</th><th className={TH}>النوع</th><th className={TH}>رقم الفاتورة</th><th className={TH}>الحساب</th>
                    <th className={TH + " text-end"}>المبلغ</th><th className={TH}>الحالة</th></tr></thead>
                <tbody>{rows.map(r => <tr key={r.source_id + r.id} className="border-t border-border">
                    <td className={TD} dir="ltr">{r.bill_date?.slice(0, 16).replace("T", " ")}</td><td className={TD}>{OP[r.op_type] || r.op_type}</td>
                    <td className={TD + " tabular-nums"}>{r.bill_no}</td><td className={TD + " whitespace-normal"}>{r.account || "—"}</td>
                    <td className={NUMC}>{money(r.amount)} <span className="text-[10px] text-muted-foreground">{curName(r.currency_id ?? 0)}</span></td>
                    <td className={TD}>{r.deleted ? <span className="text-red-500 font-bold">محذوفة{r.removed_at ? ` ${r.removed_at.slice(0, 10)}` : ""}</span> : <span className="text-amber-600 font-bold">معدّلة</span>}</td></tr>)}</tbody>
            </table></div>}
    </Panel>;
}

function TablesTab({ src, tick }: { src: string | null; tick: number }) {
    const { data, loading } = useRpc<TableRow[]>("murabba_tables", { p_source: src }, tick);
    const [open, setOpen] = useState<string | null>(null);
    const rows = data || [];
    return <Panel title={<>كل جداول المربع المنسحبة <span className="text-muted-foreground font-normal text-xs">للتطوير: نختار منها شنو نعرض</span></>}
        right={<span className="text-xs text-muted-foreground tabular-nums">{enNum(rows.length)} جدول · {enNum(rows.reduce((a, r) => a + Number(r.stored_rows), 0))} صف</span>}>
        {loading && !data ? <Spin /> : rows.length === 0 ? <Empty text="ما انسحب شي بعد." /> :
            <div className="overflow-x-auto"><table className="w-full">
                <thead className="bg-muted/50"><tr><th className={TH}>القاعدة</th><th className={TH}>الجدول</th><th className={TH + " text-end"}>بالمربع</th><th className={TH + " text-end"}>منسحب</th>
                    <th className={TH}>الأعمدة</th><th className={TH}>آخر سحب</th></tr></thead>
                <tbody>{rows.map(r => {
                    const k = r.source_id + r.db + r.tbl;
                    const cols = Object.keys(r.columns || {});
                    const behind = r.source_rows != null && Number(r.stored_rows) < Number(r.source_rows) * 0.98;
                    return <tr key={k} className="border-t border-border align-top">
                        <td className={TD + " text-xs text-muted-foreground"} dir="ltr">{r.db}</td><td className={TD + " font-bold"} dir="ltr">{r.tbl}</td>
                        <td className={NUMC}>{r.source_rows == null ? "—" : enNum(r.source_rows)}</td>
                        <td className={NUMC + (behind ? " text-amber-600" : "")}>{enNum(r.stored_rows)}</td>
                        <td className={TD + " whitespace-normal text-xs"} dir="ltr">
                            <button type="button" onClick={() => setOpen(open === k ? null : k)} className="text-teal-600 font-bold">{cols.length} عمود</button>
                            {open === k && <div className="mt-1 text-muted-foreground leading-relaxed">{cols.map(c => `${c} (${r.columns?.[c]})`).join(" · ")}</div>}</td>
                        <td className={TD + " text-xs text-muted-foreground"}>{ago(r.synced_at)}</td></tr>;
                })}</tbody>
            </table></div>}
    </Panel>;
}

function LinkTab({ sources, onDone }: { sources: Source[] | null; onDone: () => void }) {
    const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
    const [branch, setBranch] = useState("");
    const [name, setName] = useState("");
    const [token, setToken] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        supabase.from("branches").select("id, name").order("name").then(({ data }) => setBranches((data as { id: string; name: string }[]) || []));
    }, []);
    const create = async () => {
        if (!branch || !name.trim()) return showError("اختار الفرع واكتب اسم", "مثلاً: الكراج - حاسبة المخزن");
        setSaving(true);
        const { data, error } = await rpc("murabba_create_source", { p_branch: branch, p_name: name.trim() });
        setSaving(false);
        if (error) return showError("ما انعمل الربط", dbMessage(error));
        setToken(data as string);
        onDone();
    };
    return <div className="grid lg:grid-cols-2 gap-3">
        <Panel title="ربط قاعدة مربع جديدة">
            <div className="p-4 space-y-3">
                <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">الفرع
                    <select value={branch} onChange={e => { setBranch(e.target.value); if (!name) setName(branches.find(b => b.id === e.target.value)?.name || ""); }}
                        className="h-10 px-3 rounded-xl bg-background border border-border text-foreground">
                        <option value="">اختار</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
                <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">الاسم
                    <input value={name} onChange={e => setName(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground" /></label>
                <button type="button" disabled={saving} onClick={create} className="h-10 px-4 rounded-xl bg-teal-600 text-white font-bold text-sm flex items-center gap-2 disabled:opacity-50">
                    {saving ? <Loader2 size={15} className="animate-spin" /> : <Link2 size={15} />} اعمل رمز الربط</button>
                {token && <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-500/10 space-y-2">
                    <div className="text-xs font-bold text-amber-700">الرمز يطلع هسه بس مرة وحدة. الصقه بملف config.json ببرنامج السحب (حقل token).</div>
                    <div className="flex items-center gap-2"><code className="text-xs break-all flex-1" dir="ltr">{token}</code>
                        <button type="button" onClick={() => navigator.clipboard?.writeText(token)} className="p-2 rounded-lg border border-border" title="نسخ" aria-label="نسخ"><Copy size={14} /></button></div>
                </div>}
            </div>
        </Panel>
        <Panel title="المربوط">
            {!sources || sources.length === 0 ? <Empty text="ماكو." /> : <table className="w-full"><tbody>
                {sources.map(s => <tr key={s.id} className="border-t border-border first:border-t-0">
                    <td className={TD}><Building2 size={14} className="inline me-1 text-muted-foreground" />{s.name}</td>
                    <td className={TD + " text-xs text-muted-foreground"}>{ago(s.last_sync_at)}</td>
                    <td className={TD + " text-xs text-red-500 whitespace-normal"}>{s.last_error || ""}</td></tr>)}
            </tbody></table>}
            <p className="p-3 text-[11px] text-muted-foreground border-t border-border">برنامج السحب بمجلد tools/murabba-agent بالمستودع: انسخ config.example.json باسم config.json، اكتب يوزر القراءة والباسورد والرمز، وشغّل install-task.ps1 كمسؤول.</p>
        </Panel>
    </div>;
}
