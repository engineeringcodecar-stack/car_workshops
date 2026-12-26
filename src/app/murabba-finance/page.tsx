"use client";

// «مالية المربع» (Owner and Admin only), laid out like the «مربعي» app the owner used (his screen recording,
// 2026-12-25): a bottom bar (القائمة، الحسابات، الرئيسية، المواد، الإشعارات); the home has the weekly chart and
// a card per linked branch with eight tiles; a tile opens its list; an account opens its statement; a sale
// opens its invoice. Data: the full Murabba copy the agent (tools/murabba-agent) uploads every two minutes
// (migrations 20261295 and 20261296). Balances are Murabba's own (tAccounts); an earlier day's balance is today's
// minus the movements after it. Each currency stays apart, never added together. Read only.
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
    AlertTriangle, ArrowDownLeft, ArrowLeft, ArrowUpDown, ArrowUpRight, Banknote, Bell, BellOff, Boxes, Building2, ChartColumn,
    ChevronLeft, ChevronRight, CircleCheck, Copy, Database, Filter, Landmark, Link2, Loader2, Menu, Phone, MapPin, Receipt,
    RefreshCw, Search, Share2, ShoppingCart, TrendingUp, Users, Wallet, Package,
} from "lucide-react";
import { LineChart, Line, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { useAuth } from "@/lib/AuthProvider";
import { supabase } from "@/lib/supabase";
import { dbMessage, enNum, rpc } from "@/lib/attendance";
import { showError } from "@/lib/alerts";

// ── types ────────────────────────────────────────────────────────────────────────────────────────────
type Money = { profit: number; sales: number; expenses: number; purchases: number; cash: number; bank: number; debts_us: number; debts_them: number };
type HomeCard = { source_id: string; name: string; branch_id: string | null; last_sync_at: string | null; currencies: Record<string, Money> };
type Week = { day: string; profit: number; sales: number; expenses: number; purchases: number };
type ListRow = { ref_id: number; at: string; amount: number; currency_id: number; title: string | null; subtitle: string | null; bill_no: number | null };
type Account = { source_id: string; account_id: number; name: string | null; type_name: string | null; mobile: string | null; address: string | null; currency_id: number; balance: number };
type StatementRow = { mv_id: number; at: string; op_type: number; amount: number; balance_after: number; explanation: string | null; bill_ref: number | null };
type Bill = { id: number; bill_no: number; op_type: number; date: string; account: string | null; currency_id: number; amount: number; discount: number; paid: number; remain: number; cost: number; note: string | null; deleted: boolean; items: { name: string; qty: number; price: number; unit: string | null }[] };
type Item = { source_id: string; item_id: number; name: string; code: string | null; group_name: string | null; qty: number; unit: string | null; sale_price: number | null; buy_price: number | null; whole_price: number | null; private_price: number | null; sale_currency_id: number | null; buy_currency_id: number | null; fills?: Fill[] | null };
type Fill = { unit: string | null; per: number; price: number | null };
type Notice = { source_id: string; kind: "item" | "sale" | "purchase" | "bond" | "sale_edit" | "purchase_edit"; title: string; by_user: string | null; at: string | null; ref_id: number };
type Source = { id: string; branch_id: string | null; name: string; last_sync_at: string | null; last_error: string | null; last_counts: unknown; disabled: boolean };
type TableRow = { source_id: string; db: string; tbl: string; columns: Record<string, string> | null; has_rv: boolean; source_rows: number | null; stored_rows: number; synced_at: string };

type Kind = "profit" | "sales" | "expenses" | "purchases" | "cash" | "bank" | "us" | "them";
type Tab = "menu" | "accounts" | "home" | "items" | "notifications";
type View =
    | { t: "list"; source: string; branch: string; kind: "profit" | "sales" | "expenses" | "purchases"; date: string }
    | { t: "accounts"; source: string; branch: string; kind: "cash" | "bank" | "us" | "them"; date: string }
    | { t: "statement"; source: string; branch: string; account: number; currency: number; name: string }
    | { t: "bill"; source: string; id: number }
    | { t: "tables" } | { t: "link" };

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400_000).toISOString().slice(0, 10);
const curSign = (c: number | null | undefined) => (c === 2 ? "$" : "د.ع");
const full = (n: number | null | undefined, c?: number | null) => n == null ? "—"
    : c === 2 ? `$ ${Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `${Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 })} د.ع`;
/** «20.2 الف د.ع», «124.1 م د.ع», like the app's tiles. */
function compact(n: number, c: number) {
    const a = Math.abs(n), s = n < 0 ? "-" : "";
    const v = a >= 1e9 ? `${(a / 1e9).toFixed(1)} مليار` : a >= 1e6 ? `${(a / 1e6).toFixed(1)} م` : a >= 1e3 ? `${(a / 1e3).toFixed(1)} الف` : a.toFixed(c === 2 ? 1 : 0);
    return `\u2066${s}${v.split(' ')[0]}\u2069 ${v.split(' ').slice(1).join(' ')} ${curSign(c)}`.replace(/\s+/g, ' ').trim();
}
const ago = (iso: string | null, now: number) => {
    if (!iso) return "ما انسحب بعد";
    const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
    return m < 1 ? "هسه" : m < 60 ? `منذ ${m} دقيقة` : m < 1440 ? `منذ ${Math.round(m / 60)} ساعة` : `منذ ${Math.round(m / 1440)} يوم`;
};
const dt = (iso: string | null | undefined) => (iso ? iso.slice(0, 16).replace("T", " ") : "—");
const OP_LABEL: Record<number, string> = { 0: "قبض", 1: "دفع", 2: "بيع", 4: "تعديل ر", 5: "صرف", 9: "شراء", 13: "تحويل", 15: "جرد" };

const TILES: { kind: Kind; label: string; icon: typeof Wallet; tone: string }[] = [
    { kind: "profit", label: "الأرباح", icon: TrendingUp, tone: "text-emerald-600" },
    { kind: "sales", label: "المبيعات", icon: ChartColumn, tone: "text-sky-600" },
    { kind: "expenses", label: "المصروفات", icon: Receipt, tone: "text-rose-600" },
    { kind: "purchases", label: "المشتريات", icon: ShoppingCart, tone: "text-amber-600" },
    { kind: "cash", label: "النقد في الشركة", icon: Wallet, tone: "text-emerald-600" },
    { kind: "bank", label: "النقد في البنوك", icon: Landmark, tone: "text-emerald-600" },
    { kind: "us", label: "الديون لنا", icon: ArrowDownLeft, tone: "text-emerald-600" },
    { kind: "them", label: "الديون علينا", icon: ArrowUpRight, tone: "text-rose-600" },
];
const FIELD: Record<Kind, keyof Money> = { profit: "profit", sales: "sales", expenses: "expenses", purchases: "purchases", cash: "cash", bank: "bank", us: "debts_us", them: "debts_them" };
const LABEL: Record<Kind, string> = Object.fromEntries(TILES.map(t => [t.kind, t.label])) as Record<Kind, string>;

function useRpc<T>(fn: string, args: Record<string, unknown> | null, tick = 0) {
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

// ── page ─────────────────────────────────────────────────────────────────────────────────────────────
export default function MurabbaFinancePage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const allowed = employeeRole === "Owner" || employeeRole === "Admin";
    const [tab, setTab] = useState<Tab>("home");
    const [stack, setStack] = useState<View[]>([]);
    const [tick, setTick] = useState(0);
    const [now, setNow] = useState(0);
    const push = useCallback((v: View) => { setStack(s => [...s, v]); window.scrollTo({ top: 0 }); }, []);
    const pop = useCallback(() => setStack(s => s.slice(0, -1)), []);

    // Live: refresh every minute.
    useEffect(() => {
        if (!allowed) return;
        const first = setTimeout(() => setNow(Date.now()), 0);
        const t = setInterval(() => { setTick(x => x + 1); setNow(Date.now()); }, 60_000);
        return () => { clearTimeout(first); clearInterval(t); };
    }, [allowed]);

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!allowed) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;

    const top = stack[stack.length - 1];
    const go = (t: Tab) => { setTab(t); setStack([]); window.scrollTo({ top: 0 }); };

    return <main className="min-h-screen font-ibm bg-muted/30" dir="rtl">
        <div className="max-w-3xl lg:max-w-6xl 2xl:max-w-7xl mx-auto px-3 lg:px-6 pt-3 pb-28 lg:pb-10">
            <TopTabs tab={tab} onTab={go} />
            {top ? <>
                {top.t === "list" && <ListView v={top} tick={tick} onBack={pop} push={push} />}
                {top.t === "accounts" && <AccountsView v={top} tick={tick} onBack={pop} push={push} />}
                {top.t === "statement" && <StatementView v={top} tick={tick} onBack={pop} push={push} />}
                {top.t === "bill" && <BillView v={top} onBack={pop} />}
                {top.t === "tables" && <><Header title="كل جداول المربع" onBack={pop} /><TablesView tick={tick} now={now} /></>}
                {top.t === "link" && <><Header title="ربط فرع بالمربع" onBack={pop} /><LinkView onDone={() => setTick(x => x + 1)} /></>}
            </> : <>
                {tab === "home" && <HomeTab tick={tick} now={now} push={push} onRefresh={() => { setTick(x => x + 1); setNow(Date.now()); }} />}
                {tab === "accounts" && <AllAccountsTab tick={tick} push={push} />}
                {tab === "items" && <ItemsTab tick={tick} />}
                {tab === "notifications" && <NotificationsTab tick={tick} now={now} push={push} />}
                {tab === "menu" && <MenuTab push={push} now={now} tick={tick} />}
            </>}
        </div>
        <BottomBar tab={tab} onTab={go} />
    </main>;
}

// ── shell ────────────────────────────────────────────────────────────────────────────────────────────
function BottomBar({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
    const items: { t: Tab; label: string; icon: typeof Wallet }[] = [
        { t: "menu", label: "القائمة", icon: Menu },
        { t: "accounts", label: "الحسابات", icon: Users },
        { t: "home", label: "الرئيسية", icon: Banknote },
        { t: "items", label: "المواد", icon: Package },
        { t: "notifications", label: "الإشعارات", icon: Bell },
    ];
    return <nav className="fixed bottom-3 inset-x-0 z-30 px-3 lg:hidden">
        <div className="max-w-md mx-auto rounded-full bg-background/95 backdrop-blur border border-border shadow-lg flex items-center justify-between px-2 py-1.5">
            {items.map(i => {
                const on = tab === i.t;
                return <button key={i.t} type="button" onClick={() => onTab(i.t)}
                    className={`flex flex-col items-center gap-0.5 px-3 py-1.5 rounded-full text-[11px] font-bold ${on ? "bg-rose-500/10 text-rose-600" : "text-muted-foreground"}`}>
                    <i.icon size={20} />{i.label}</button>;
            })}
        </div>
    </nav>;
}
const TAB_ITEMS: { t: Tab; label: string; icon: typeof Wallet }[] = [
    { t: "home", label: "الرئيسية", icon: Banknote },
    { t: "accounts", label: "الحسابات", icon: Users },
    { t: "items", label: "المواد", icon: Package },
    { t: "notifications", label: "الإشعارات", icon: Bell },
    { t: "menu", label: "القائمة", icon: Menu },
];
/** On a computer the five tabs sit on top (the phone keeps the bottom bar). */
function TopTabs({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
    return <nav className="hidden lg:flex items-center gap-1.5 mb-4 p-1 rounded-2xl bg-background border border-border w-fit">
        {TAB_ITEMS.map(i => <button key={i.t} type="button" onClick={() => onTab(i.t)}
            className={`h-10 px-4 rounded-xl text-sm font-bold flex items-center gap-2 ${tab === i.t ? "bg-rose-500/10 text-rose-600" : "text-muted-foreground hover:text-foreground"}`}>
            <i.icon size={17} />{i.label}</button>)}
    </nav>;
}
function Header({ title, onBack, right }: { title: ReactNode; onBack?: () => void; right?: ReactNode }) {
    return <div className="sticky top-0 z-20 -mx-3 px-3 lg:-mx-6 lg:px-6 py-2 mb-3 bg-muted/80 backdrop-blur flex items-center gap-2">
        {onBack ? <button type="button" onClick={onBack} aria-label="رجوع" className="w-10 h-10 rounded-full bg-background border border-border grid place-items-center shrink-0"><ChevronRight size={20} /></button> : <div className="w-10" />}
        <h1 className="flex-1 text-center font-bold text-base truncate">{title}</h1>
        <div className="w-10 flex justify-end shrink-0">{right}</div>
    </div>;
}
const Spin = () => <div className="py-14 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
const Empty = ({ text }: { text: string }) => <div className="py-14 text-center text-sm text-muted-foreground">{text}</div>;
const Card = ({ children, className = "", onClick }: { children: ReactNode; className?: string; onClick?: () => void }) =>
    onClick ? <button type="button" onClick={onClick} className={`w-full text-start rounded-2xl bg-background border border-border p-3.5 shadow-sm hover:border-foreground/20 ${className}`}>{children}</button>
        : <div className={`rounded-2xl bg-background border border-border p-3.5 shadow-sm ${className}`}>{children}</div>;
function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
    return <label className="relative block mb-3 lg:max-w-xl"><Search size={16} className="absolute top-3 start-3 text-muted-foreground" />
        <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
            className="w-full h-11 ps-9 pe-3 rounded-xl bg-background border border-border text-sm" /></label>;
}
function useDebounced(v: string, ms = 350) {
    const [d, setD] = useState(v);
    useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
    return d;
}

// ── الرئيسية ─────────────────────────────────────────────────────────────────────────────────────────
function HomeTab({ tick, now, push, onRefresh }: { tick: number; now: number; push: (v: View) => void; onRefresh: () => void }) {
    const [date, setDate] = useState(today());
    const home = useRpc<HomeCard[]>("murabba_app_home", { p_date: date }, tick);
    const week = useRpc<Week[]>("murabba_app_week", { p_end: date, p_source: null }, tick);
    const isToday = date === today();
    return <>
        <div className="flex items-center gap-2 mb-3">
            <button type="button" onClick={onRefresh} aria-label="تحديث" className="w-10 h-10 rounded-full bg-background border border-border grid place-items-center">
                <RefreshCw size={16} className={home.loading ? "animate-spin" : ""} /></button>
            <h1 className="flex-1 text-center text-xl font-bold font-display">مالية المربع</h1>
            <div className="w-10" />
        </div>
        <div className="flex items-center justify-center gap-2 mb-3">
            <button type="button" onClick={() => setDate(addDays(date, -1))} className="w-9 h-9 rounded-full bg-background border border-border grid place-items-center" aria-label="اليوم السابق"><ChevronRight size={16} /></button>
            <input type="date" value={date} max={today()} onChange={e => e.target.value && setDate(e.target.value)} className="h-9 px-3 rounded-full bg-background border border-border text-sm" />
            <button type="button" disabled={isToday} onClick={() => setDate(addDays(date, 1))} className="w-9 h-9 rounded-full bg-background border border-border grid place-items-center disabled:opacity-40" aria-label="اليوم التالي"><ChevronLeft size={16} /></button>
            {!isToday && <button type="button" onClick={() => setDate(today())} className="h-9 px-3 rounded-full bg-rose-600 text-white text-xs font-bold">اليوم</button>}
        </div>

        <Card className="mb-3">
            <div className="flex items-baseline justify-between"><div className="font-bold">الأداء الأسبوعي</div><div className="text-[11px] text-muted-foreground">آخر 7 أيام لحد {date} · بالدينار</div></div>
            <div className="h-40 lg:h-60 mt-2" dir="ltr">
                {week.data ? <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={week.data.map(w => ({ ...w, d: w.day.slice(5) }))} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                        <XAxis dataKey="d" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                        <Tooltip formatter={(v) => enNum(Number(v))} />
                        <Line type="monotone" dataKey="profit" name="الأرباح" stroke="#16a34a" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="sales" name="المبيعات" stroke="#0284c7" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="expenses" name="المصروفات" stroke="#dc2626" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="purchases" name="المشتريات" stroke="#d97706" strokeWidth={2} dot={false} />
                    </LineChart></ResponsiveContainer> : <Spin />}
            </div>
            <div className="flex flex-wrap justify-center gap-4 text-xs mt-1">
                {[["الأرباح", "bg-emerald-600"], ["المبيعات", "bg-sky-600"], ["المصروفات", "bg-rose-600"], ["المشتريات", "bg-amber-600"]].map(([l, c]) =>
                    <span key={l} className="flex items-center gap-1.5"><span className={`w-2.5 h-2.5 rounded-full ${c}`} />{l}</span>)}
            </div>
        </Card>

        {home.loading && !home.data ? <Spin /> : (home.data || []).length === 0
            ? <Card><div className="text-sm flex items-center gap-2 text-amber-600"><AlertTriangle size={16} /> ماكو فرع مربوط بعد. من «القائمة» ← «ربط فرع بالمربع».</div></Card>
            : <div className={`grid gap-3 ${(home.data || []).length > 1 ? "xl:grid-cols-2" : ""}`}>{(home.data || []).map(c => <BranchCard key={c.source_id} c={c} date={date} now={now} push={push} />)}</div>}
    </>;
}

function BranchCard({ c, date, now, push }: { c: HomeCard; date: string; now: number; push: (v: View) => void }) {
    const curs = Object.keys(c.currencies).map(Number).sort();
    const stale = !c.last_sync_at || now - new Date(c.last_sync_at).getTime() > 10 * 60000;
    const open = (k: Kind) => {
        if (k === "profit" || k === "sales" || k === "expenses" || k === "purchases") push({ t: "list", source: c.source_id, branch: c.name, kind: k, date });
        else push({ t: "accounts", source: c.source_id, branch: c.name, kind: k, date });
    };
    return <Card className="mb-3 xl:mb-0 p-0 overflow-hidden">
        <div className="flex items-center gap-2 p-3.5 pb-1"><span className="w-8 h-8 rounded-xl bg-muted grid place-items-center"><Building2 size={16} /></span><div className="font-bold">{c.name}</div></div>
        <div className="grid grid-cols-4 gap-y-4 gap-x-1 p-3 lg:p-5 lg:gap-y-6">
            {TILES.map(t => {
                const vals = curs.map(cur => ({ cur, v: Number(c.currencies[String(cur)]?.[FIELD[t.kind]] || 0) })).filter((x, i) => i === 0 || x.v !== 0);
                return <button key={t.kind} type="button" onClick={() => open(t.kind)} className="flex flex-col items-center gap-1 text-center rounded-xl py-1 hover:bg-muted/60">
                    <span className="w-10 h-10 lg:w-12 lg:h-12 rounded-xl border border-border grid place-items-center text-muted-foreground"><t.icon size={18} /></span>
                    <span className="text-[11px] lg:text-sm text-muted-foreground leading-tight">{t.label}</span>
                    {vals.length === 0 ? <span className={`text-[11px] lg:text-base font-bold ${t.tone}`}>0 د.ع</span>
                        : vals.map(x => <span key={x.cur} className={`text-[11px] lg:text-base font-bold tabular-nums ${t.tone}`}>{compact(x.v, x.cur)}</span>)}
                </button>;
            })}
        </div>
        <div className="flex items-center justify-between px-3.5 py-2.5 border-t border-border text-xs">
            <span className="text-muted-foreground">آخر تحديث</span>
            <span className={`font-bold ${stale ? "text-amber-600" : "text-emerald-600"}`}>{ago(c.last_sync_at, now)}</span>
        </div>
    </Card>;
}

// ── قائمة (أرباح/مبيعات/مصروفات/مشتريات) ─────────────────────────────────────────────────────────────
function ListView({ v, tick, onBack, push }: { v: Extract<View, { t: "list" }>; tick: number; onBack: () => void; push: (v: View) => void }) {
    const [range, setRange] = useState<"day" | "week" | "month">("day");
    const [asc, setAsc] = useState(false);
    const from = range === "day" ? v.date : range === "week" ? addDays(v.date, -6) : v.date.slice(0, 8) + "01";
    const { data, loading } = useRpc<ListRow[]>("murabba_app_list", { p_source: v.source, p_kind: v.kind, p_from: from, p_to: v.date }, tick);
    const rows = useMemo(() => { const r = [...(data || [])]; if (asc) r.reverse(); return r; }, [data, asc]);
    const totals = useMemo(() => { const m = new Map<number, number>(); (data || []).forEach(r => m.set(r.currency_id, (m.get(r.currency_id) || 0) + Number(r.amount))); return [...m]; }, [data]);
    const Icon = TILES.find(t => t.kind === v.kind)!.icon;
    const tone = { profit: "text-emerald-600 border-emerald-500/40", sales: "text-sky-600 border-sky-500/40", expenses: "text-rose-600 border-rose-500/40", purchases: "text-amber-600 border-amber-500/40" }[v.kind];
    return <>
        <Header title={`${LABEL[v.kind]} | ${v.branch}`} onBack={onBack}
            right={<button type="button" onClick={() => setAsc(a => !a)} aria-label="ترتيب" className="w-10 h-10 rounded-full bg-background border border-border grid place-items-center"><ArrowUpDown size={16} /></button>} />
        <div className="flex items-center gap-1.5 mb-3">
            {([["day", "اليوم"], ["week", "7 أيام"], ["month", "الشهر"]] as const).map(([k, l]) =>
                <button key={k} type="button" onClick={() => setRange(k)} className={`h-8 px-3 rounded-full text-xs font-bold border ${range === k ? "bg-foreground text-background border-foreground" : "bg-background border-border"}`}>{l}</button>)}
            <span className="ms-auto text-xs font-bold tabular-nums" dir="ltr">{totals.map(([c, s]) => full(s, c)).join(" · ")}</span>
        </div>
        {loading && !data ? <Spin /> : rows.length === 0 ? <Empty text="ماكو شي بهذي الفترة." /> : <div className="grid gap-2.5 lg:grid-cols-2 2xl:grid-cols-3">
            {rows.map(r => <Card key={r.ref_id} onClick={v.kind !== "expenses" ? () => push({ t: "bill", source: v.source, id: r.ref_id }) : undefined}>
                <div className="flex items-start gap-3">
                    <span className={`w-10 h-10 rounded-xl border grid place-items-center shrink-0 ${tone}`}><Icon size={18} /></span>
                    <div className="flex-1 min-w-0">
                        <div className={`font-bold tabular-nums ${Number(r.amount) < 0 ? "text-rose-600" : ""}`} dir="ltr">{full(r.amount, r.currency_id)}</div>
                        <div className="text-xs text-muted-foreground truncate">{v.kind === "expenses" ? r.title : `/ ${r.title || ""}`}</div>
                        {r.subtitle && v.kind === "expenses" && <div className="text-xs text-muted-foreground truncate">{r.subtitle}</div>}
                    </div>
                    <div className="text-[11px] font-bold tabular-nums self-end" dir="ltr">{dt(r.at)}</div>
                </div>
            </Card>)}
        </div>}
    </>;
}

// ── حسابات (نقد/بنوك/ديون) ───────────────────────────────────────────────────────────────────────────
function balanceLabel(b: number, kind?: string) {
    if (kind === "cash") return { t: "نقد", c: "text-emerald-600" };
    return b > 0 ? { t: "مدين / لنا", c: "text-emerald-600" } : { t: "دائن / علينا", c: "text-amber-600" };
}
function AccountRow({ a, kind, onClick }: { a: Account; kind?: string; onClick: () => void }) {
    const lab = balanceLabel(Number(a.balance), kind);
    const shown = kind === "cash" ? -Number(a.balance) : Math.abs(Number(a.balance));
    return <Card onClick={onClick}>
        <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
                <div className="font-bold truncate">{a.name || `حساب ${a.account_id}`}</div>
                <div className="text-[11px] text-muted-foreground truncate">{a.type_name || ""}</div>
                {(a.mobile || a.address) && <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-3 mt-0.5">
                    {a.mobile && <span className="flex items-center gap-1" dir="ltr"><Phone size={11} />{a.mobile}</span>}
                    {a.address && <span className="flex items-center gap-1"><MapPin size={11} />{a.address}</span>}</div>}
            </div>
            <BellOff size={15} className="text-muted-foreground/50 shrink-0" />
        </div>
        <div className="flex items-center justify-between mt-2 pt-2 border-t border-border">
            <span className="text-xs text-muted-foreground">{lab.t}</span>
            <span className={`font-bold tabular-nums flex items-center gap-1 ${lab.c}`} dir="ltr"><ChevronLeft size={14} className="text-muted-foreground" />{full(shown, a.currency_id)}</span>
        </div>
    </Card>;
}
function AccountsView({ v, tick, onBack, push }: { v: Extract<View, { t: "accounts" }>; tick: number; onBack: () => void; push: (v: View) => void }) {
    const [q, setQ] = useState("");
    const search = useDebounced(q);
    const asOf = v.date === today() ? null : v.date;
    const { data, loading } = useRpc<Account[]>("murabba_app_accounts", { p_source: v.source, p_kind: v.kind, p_search: search || null, p_as_of: asOf }, tick);
    const title = { cash: `نقد ${v.branch}`, bank: `البنوك ${v.branch}`, us: `ديون لـ ${v.branch}`, them: `ديون على ${v.branch}` }[v.kind];
    const totals = useMemo(() => { const m = new Map<number, number>(); (data || []).forEach(a => m.set(a.currency_id, (m.get(a.currency_id) || 0) + (v.kind === "cash" ? -Number(a.balance) : Math.abs(Number(a.balance))))); return [...m]; }, [data, v.kind]);
    return <>
        <Header title={title} onBack={onBack} />
        <SearchBox value={q} onChange={setQ} placeholder="بحث بالاسم أو العنوان أو رقم الهاتف" />
        <div className="flex items-center justify-between text-xs mb-2 text-muted-foreground"><span>{asOf ? `الرصيد بنهاية ${asOf}` : "الرصيد هسه"} · {enNum((data || []).length)} حساب</span>
            <span className="font-bold text-foreground tabular-nums" dir="ltr">{totals.map(([c, s]) => full(s, c)).join(" · ")}</span></div>
        {loading && !data ? <Spin /> : (data || []).length === 0 ? <Empty text="ماكو حسابات." /> : <div className="grid gap-2.5 lg:grid-cols-2 2xl:grid-cols-3">
            {(data || []).map(a => <AccountRow key={a.account_id + "-" + a.currency_id} a={a} kind={v.kind}
                onClick={() => push({ t: "statement", source: a.source_id, branch: v.branch, account: a.account_id, currency: a.currency_id, name: a.name || `حساب ${a.account_id}` })} />)}
        </div>}
    </>;
}

// ── كشف حساب ─────────────────────────────────────────────────────────────────────────────────────────
function StatementView({ v, tick, onBack, push }: { v: Extract<View, { t: "statement" }>; tick: number; onBack: () => void; push: (v: View) => void }) {
    const { data, loading } = useRpc<StatementRow[]>("murabba_app_statement", { p_source: v.source, p_account: v.account, p_currency: v.currency }, tick);
    const share = async () => {
        const lines = [`كشف حساب: ${v.name}`, `${v.branch} · ${v.currency === 2 ? "دولار" : "دينار"}`,
            ...(data || []).slice(0, 40).map(r => `${dt(r.at)} | ${OP_LABEL[r.op_type] || "حركة"} | ${full(r.amount, v.currency)} | الرصيد ${full(r.balance_after, v.currency)}`)];
        const text = lines.join("\n");
        try { if (navigator.share) await navigator.share({ title: v.name, text }); else await navigator.clipboard.writeText(text); } catch { /* cancelled */ }
    };
    return <>
        <Header title="كشف حساب" onBack={onBack} right={<button type="button" onClick={share} aria-label="مشاركة" className="w-10 h-10 rounded-full bg-background border border-border grid place-items-center"><Share2 size={16} /></button>} />
        <div className="mb-3 pb-3 border-b border-border"><div className="text-lg font-bold">{v.name}</div><div className="text-xs text-muted-foreground">{v.branch} · {v.currency === 2 ? "دولار" : "دينار"}</div></div>
        {loading && !data ? <Spin /> : (data || []).length === 0 ? <Empty text="ماكو حركات." /> : <div className="grid gap-2.5 lg:grid-cols-2">
            {(data || []).map(r => {
                const up = Number(r.amount) > 0;
                return <Card key={r.mv_id} onClick={r.bill_ref ? () => push({ t: "bill", source: v.source, id: r.bill_ref! }) : undefined}>
                    <div className="flex items-start gap-3">
                        <span className={`w-10 h-10 rounded-xl border grid place-items-center shrink-0 ${up ? "text-emerald-600 border-emerald-500/40" : "text-amber-600 border-amber-500/40"}`}>
                            {r.op_type === 2 ? <ChartColumn size={18} /> : r.op_type === 9 ? <ShoppingCart size={18} /> : up ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}</span>
                        <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2"><span className="font-bold">{OP_LABEL[r.op_type] || "حركة"}</span>
                                <span className={`font-bold tabular-nums ${up ? "text-emerald-600" : "text-amber-600"}`} dir="ltr">{full(Math.abs(Number(r.amount)), v.currency)}</span></div>
                            <div className="text-[11px] text-muted-foreground flex items-center justify-between gap-2"><span>{up ? "مدين / لنا" : "دائن / علينا"}</span><span dir="ltr">{dt(r.at)}</span></div>
                            <div className="mt-1.5 inline-block px-2 py-0.5 rounded-full bg-muted text-[11px] font-bold tabular-nums" dir="ltr">الرصيد {full(r.balance_after, v.currency)}</div>
                            {r.explanation && <div className="text-xs text-muted-foreground mt-1.5 leading-relaxed">{r.explanation}</div>}
                            {r.bill_ref && <div className="text-[11px] text-sky-600 mt-1">اضغط لفتح الفاتورة</div>}
                        </div>
                    </div>
                </Card>;
            })}
        </div>}
    </>;
}

// ── قائمة بيع ────────────────────────────────────────────────────────────────────────────────────────
function BillView({ v, onBack }: { v: Extract<View, { t: "bill" }>; onBack: () => void }) {
    const { data, loading } = useRpc<Bill>("murabba_app_bill", { p_source: v.source, p_bill: v.id });
    const b = data;
    return <>
        <Header title={b ? `${b.op_type === 9 ? "قائمة شراء" : "قائمة بيع"} ${b.bill_no}` : "القائمة"} onBack={onBack} />
        {loading && !b ? <Spin /> : !b ? <Empty text="القائمة ما موجودة." /> : <div className="space-y-3 lg:max-w-3xl lg:mx-auto">
            <Card>
                {b.deleted && <div className="mb-2 text-xs font-bold text-rose-600">هذي القائمة محذوفة</div>}
                <div className="flex items-center justify-between"><span className="font-bold">{b.account || "—"}</span><span className="text-xs tabular-nums" dir="ltr">{dt(b.date)}</span></div>
                {b.note && <div className="text-xs text-muted-foreground mt-1">{b.note}</div>}
            </Card>
            <Card className="p-0 overflow-hidden">
                <table className="w-full text-sm"><thead className="bg-muted/60"><tr>
                    <th className="px-3 py-2 text-start text-xs">المادة</th><th className="px-3 py-2 text-end text-xs">الكمية</th><th className="px-3 py-2 text-end text-xs">السعر</th><th className="px-3 py-2 text-end text-xs">المجموع</th></tr></thead>
                    <tbody>{b.items.map((it, i) => <tr key={i} className="border-t border-border">
                        <td className="px-3 py-2">{it.name}</td>
                        <td className="px-3 py-2 text-end tabular-nums whitespace-nowrap">{Number(it.qty).toLocaleString("en-US", { maximumFractionDigits: 2 })} {it.unit || ""}</td>
                        <td className="px-3 py-2 text-end tabular-nums whitespace-nowrap">{enNum(Number(it.price))}</td>
                        <td className="px-3 py-2 text-end tabular-nums whitespace-nowrap">{enNum(Number(it.price) * Number(it.qty))}</td></tr>)}</tbody>
                </table>
            </Card>
            <Card>
                {([["المبلغ", b.amount], ["الخصم", b.discount], ["الواصل", b.paid], ["الباقي", b.remain],
                    ...(b.op_type === 2 ? [["الكلفة", b.cost], ["الربح", Number(b.amount) - Number(b.discount || 0) - Number(b.cost || 0)]] : [])] as [string, number][]).map(([l, n]) =>
                    <div key={l} className="flex items-center justify-between py-1 text-sm"><span className="text-muted-foreground">{l}</span><span className="font-bold tabular-nums" dir="ltr">{full(Number(n || 0), b.currency_id)}</span></div>)}
            </Card>
        </div>}
    </>;
}

// ── الحسابات (التبويب) ───────────────────────────────────────────────────────────────────────────────
function AllAccountsTab({ tick, push }: { tick: number; push: (v: View) => void }) {
    const sources = useRpc<Source[]>("murabba_sources", {}, tick);
    const [src, setSrc] = useState("");
    const [q, setQ] = useState("");
    const [filter, setFilter] = useState(false);
    const search = useDebounced(q);
    const source = src || sources.data?.[0]?.id || null;
    const branch = sources.data?.find(s => s.id === source)?.name || "";
    const totals = useRpc<{ currency_id: number; debit: number; credit: number }[]>("murabba_app_accounts_total", { p_source: source }, tick);
    const list = useRpc<Account[]>("murabba_app_accounts", source ? { p_source: source, p_kind: "all", p_search: search || null, p_as_of: null } : null, tick);
    return <>
        <Header title="الحسابات" right={<button type="button" onClick={() => setFilter(f => !f)} aria-label="تصفية" className={`w-10 h-10 rounded-full border grid place-items-center ${src ? "bg-rose-600 text-white border-rose-600" : "bg-background border-border"}`}><Filter size={16} /></button>} />
        {filter && <Card className="mb-3 lg:max-w-md"><label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">النشاط التجاري
            <select value={src} onChange={e => setSrc(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground text-sm">
                <option value="">{sources.data?.[0]?.name || "—"}</option>{(sources.data || []).slice(1).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label></Card>}
        <SearchBox value={q} onChange={setQ} placeholder="بحث بالاسم أو العنوان أو رقم الهاتف" />
        <div className="font-bold text-sm mb-2">إجمالي الحسابات <span className="text-muted-foreground font-normal text-xs">{branch}</span></div>
        <Card className="mb-3 lg:max-w-xl">
            <div className="grid grid-cols-2 text-center">
                <div><div className="text-xs text-muted-foreground mb-1">مدين / لنا</div>{(totals.data || []).map(t => <div key={t.currency_id} className="text-sm font-bold text-emerald-600 tabular-nums" dir="ltr">{full(t.debit, t.currency_id)}</div>)}</div>
                <div className="border-s border-border"><div className="text-xs text-muted-foreground mb-1">دائن / علينا</div>{(totals.data || []).map(t => <div key={t.currency_id} className="text-sm font-bold text-amber-600 tabular-nums" dir="ltr">{full(t.credit, t.currency_id)}</div>)}</div>
            </div>
            <div className="text-[10px] text-muted-foreground text-center mt-2">الأفراد والأفرع والمجهزين والصناديق، بدون المصاريف والإيرادات</div>
        </Card>
        {list.loading && !list.data ? <Spin /> : (list.data || []).length === 0 ? <Empty text="ماكو حسابات." /> : <div className="grid gap-2.5 lg:grid-cols-2 2xl:grid-cols-3">
            {(list.data || []).map(a => <AccountRow key={a.account_id + "-" + a.currency_id} a={a}
                onClick={() => push({ t: "statement", source: a.source_id, branch, account: a.account_id, currency: a.currency_id, name: a.name || `حساب ${a.account_id}` })} />)}
        </div>}
    </>;
}

// ── التعبئات: الكمية بالمربع بالتعبئة الأولى (الكبيرة)، per = كم من هالتعبئة بالأولى ──
type FillMode = "mixed" | "big" | "small";
const qtyFmt = (n: number) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
function fillsOf(it: Item): Fill[] {
    const f = (it.fills || []).filter(x => Number(x.per) > 0);
    return f.length ? f.map(x => ({ ...x, per: Number(x.per) })) : [{ unit: it.unit, per: 1, price: it.sale_price }];
}
/** «2 كارتون + 2 دبة + 2 لتر» */
function mixedQty(qty: number, fills: Fill[]): string {
    if (fills.length < 2) return `${qtyFmt(qty)} ${fills[0]?.unit || ""}`.trim();
    const sign = qty < 0 ? "-" : "", last = fills[fills.length - 1].per;
    let rest = Math.round(Math.abs(qty) * last * 1000) / 1000;   // بأصغر تعبئة
    const parts: string[] = [];
    fills.forEach((f, i) => {
        const size = last / f.per;                                 // كم صغيرة بوحدة وحدة من هالتعبئة
        const n = i === fills.length - 1 ? Math.round(rest / size * 100) / 100 : Math.floor(rest / size + 1e-9);
        rest = Math.round((rest - n * size) * 1000) / 1000;
        if (n) parts.push(`${qtyFmt(n)} ${f.unit || ""}`.trim());
    });
    return parts.length ? sign + parts.join(" + ") : `0 ${fills[0].unit || ""}`.trim();
}
function itemView(it: Item, mode: FillMode) {
    const fills = fillsOf(it), q = Number(it.qty), small = fills[fills.length - 1];
    if (mode === "small" && fills.length > 1)
        return { qty: `${qtyFmt(q * small.per)} ${small.unit || ""}`.trim(), sale: small.price, buy: it.buy_price == null ? null : Number(it.buy_price) / small.per };
    return { qty: mode === "mixed" ? mixedQty(q, fills) : `${qtyFmt(q)} ${fills[0].unit || ""}`.trim(), sale: it.sale_price, buy: it.buy_price };
}

// ── المواد ───────────────────────────────────────────────────────────────────────────────────────────
const SORTS: [string, string][] = [["default", "الافتراضي"], ["price_desc", "الأعلى سعراً"], ["price_asc", "الأقل سعراً"], ["newest", "الأحدث"], ["oldest", "الأقدم"], ["az", "الأبجدية"], ["za", "الأبجدية (عكسي)"]];
function ItemsTab({ tick }: { tick: number }) {
    const sources = useRpc<Source[]>("murabba_sources", {}, tick);
    const [src, setSrc] = useState("");
    const [group, setGroup] = useState("");
    const [sort, setSort] = useState("default");
    const [q, setQ] = useState("");
    const [filter, setFilter] = useState(false);
    const [limit, setLimit] = useState(60);
    const [mode, setMode] = useState<FillMode>("mixed");
    const search = useDebounced(q);
    const groups = useRpc<{ source_id: string; group_id: number; name: string }[]>("murabba_app_groups", { p_source: src || null }, tick);
    const items = useRpc<Item[]>("murabba_app_items", { p_source: src || null, p_search: search || null, p_group: group ? Number(group) : null, p_sort: sort, p_limit: limit, p_offset: 0 }, tick);
    const branchOf = (id: string) => sources.data?.find(s => s.id === id)?.name || "";
    const active = !!(src || group || sort !== "default");
    return <>
        <Header title="المواد" right={<button type="button" onClick={() => setFilter(f => !f)} aria-label="تصفية" className={`w-10 h-10 rounded-full border grid place-items-center ${active ? "bg-rose-600 text-white border-rose-600" : "bg-background border-border"}`}><Filter size={16} /></button>} />
        {filter && <Card className="mb-3 space-y-3 lg:max-w-md">
            <div className="text-center font-bold">تصفية</div>
            <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">النشاط التجاري
                <select value={src} onChange={e => { setSrc(e.target.value); setGroup(""); }} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground text-sm">
                    <option value="">الكل</option>{(sources.data || []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">المجموعة
                <select value={group} onChange={e => setGroup(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground text-sm">
                    <option value="">المجموعة</option>{(groups.data || []).map(g => <option key={g.source_id + g.group_id} value={g.group_id}>{g.name}</option>)}</select></label>
            <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">الترتيب
                <select value={sort} onChange={e => setSort(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground text-sm">
                    {SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <button type="button" onClick={() => setFilter(false)} className="w-full text-sky-600 font-bold text-sm py-1">إغلاق</button>
        </Card>}
        <SearchBox value={q} onChange={v => { setQ(v); setLimit(60); }} placeholder="بحث بالاسم أو الباركود" />
        <div className="flex items-center gap-2 mb-3 text-xs">
            <span className="text-muted-foreground font-bold">التعبئة:</span>
            <div className="inline-flex rounded-full border border-border bg-background p-0.5">
                {([["mixed", "مفصّلة"], ["big", "الكبيرة"], ["small", "الصغيرة"]] as [FillMode, string][]).map(([k, l]) =>
                    <button key={k} type="button" onClick={() => setMode(k)} className={`px-3 h-7 rounded-full font-bold ${mode === k ? "bg-rose-600 text-white" : "text-muted-foreground"}`}>{l}</button>)}
            </div>
        </div>
        {items.loading && !items.data ? <Spin /> : (items.data || []).length === 0 ? <Empty text="ماكو مواد." /> : <div className="grid gap-2.5 md:grid-cols-2 2xl:grid-cols-3">
            {(items.data || []).map(it => { const v = itemView(it, mode), fills = fillsOf(it); return <Card key={it.source_id + it.item_id}>
                <div className="flex items-start gap-3 pb-2.5 mb-2.5 border-b border-border">
                    <span className="w-14 h-14 rounded-xl bg-muted grid place-items-center text-muted-foreground shrink-0"><Boxes size={22} /></span>
                    <div className="min-w-0"><div className="font-bold leading-snug">{it.name}</div>
                        <div className="text-[11px] text-muted-foreground">{branchOf(it.source_id)}{it.group_name ? ` · ${it.group_name}` : ""}{it.code ? ` · ${it.code}` : ""}</div></div>
                </div>
                <div className="grid grid-cols-3 gap-y-2 text-center text-xs">
                    <div><div className="text-muted-foreground">سعر البيع</div><div className="font-bold text-sky-600 tabular-nums" dir="ltr">{full(v.sale, it.sale_currency_id)}</div></div>
                    <div><div className="text-muted-foreground">سعر الشراء</div><div className="font-bold text-amber-600 tabular-nums" dir="ltr">{full(v.buy, it.buy_currency_id)}</div></div>
                    <div><div className="text-muted-foreground">الكمية</div><div className={`font-bold tabular-nums ${Number(it.qty) < 0 ? "text-rose-600" : ""}`}>{v.qty}</div></div>
                    <div><div className="text-muted-foreground">سعر الجملة</div><div className="font-bold tabular-nums" dir="ltr">{full(it.whole_price, it.sale_currency_id)}</div></div>
                    <div><div className="text-muted-foreground">سعر الخاص</div><div className="font-bold tabular-nums" dir="ltr">{full(it.private_price, it.sale_currency_id)}</div></div>
                </div>
                {fills.length > 1 && <div className="mt-2.5 pt-2 border-t border-border flex flex-wrap gap-1.5 text-[11px]">
                    {fills.map((f, i) => <span key={i} className="px-2 py-0.5 rounded-full bg-muted tabular-nums">
                        {f.unit || "—"}{i > 0 ? ` (${qtyFmt(f.per / fills[i - 1].per)} بالـ${fills[i - 1].unit || ""})` : ""}: <b dir="ltr">{full(f.price, it.sale_currency_id)}</b></span>)}
                </div>}
            </Card>; })}
            {(items.data || []).length >= limit && <button type="button" onClick={() => setLimit(l => l + 60)} className="md:col-span-2 2xl:col-span-3 w-full h-11 rounded-xl bg-background border border-border text-sm font-bold">تحميل المزيد</button>}
        </div>}
    </>;
}

// ── الإشعارات ────────────────────────────────────────────────────────────────────────────────────────
const NOTICE_TAG: Record<Notice["kind"], string> = { item: "المواد المحذوفة", sale: "قوائم البيع المحذوفة", sale_edit: "قوائم البيع المعدّلة", purchase: "قوائم الشراء المحذوفة", purchase_edit: "قوائم الشراء المعدّلة", bond: "السندات المحذوفة" };
function NotificationsTab({ tick, now, push }: { tick: number; now: number; push: (v: View) => void }) {
    const sources = useRpc<Source[]>("murabba_sources", {}, tick);
    const [src, setSrc] = useState("");
    const [kind, setKind] = useState("");
    const [filter, setFilter] = useState(false);
    const { data, loading } = useRpc<Notice[]>("murabba_app_notifications", { p_source: src || null, p_limit: 300 }, tick);
    const rows = (data || []).filter(n => !kind || n.kind === kind);
    const branchOf = (id: string) => sources.data?.find(s => s.id === id)?.name || "";
    return <>
        <Header title="الإشعارات" right={<button type="button" onClick={() => setFilter(f => !f)} aria-label="تصفية" className={`w-10 h-10 rounded-full border grid place-items-center ${src || kind ? "bg-rose-600 text-white border-rose-600" : "bg-background border-border"}`}><Filter size={16} /></button>} />
        {filter && <Card className="mb-3 grid grid-cols-2 gap-2 lg:max-w-xl">
            <select value={src} onChange={e => setSrc(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-sm"><option value="">كل الأفرع</option>{(sources.data || []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <select value={kind} onChange={e => setKind(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-sm"><option value="">كل الأنواع</option>{Object.entries(NOTICE_TAG).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </Card>}
        {loading && !data ? <Spin /> : rows.length === 0 ? <Empty text="ماكو إشعارات." /> : <div className="grid gap-2.5 lg:grid-cols-2 2xl:grid-cols-3">
            {rows.map(n => <Card key={n.kind + n.source_id + n.ref_id} onClick={n.kind !== "item" && n.kind !== "bond" ? () => push({ t: "bill", source: n.source_id, id: n.ref_id }) : undefined}>
                <span className={`inline-block px-2 py-0.5 rounded-lg text-xs font-bold ${n.kind.endsWith("_edit") ? "bg-amber-500/10 text-amber-600" : "bg-rose-500/10 text-rose-600"}`}>{NOTICE_TAG[n.kind]}</span>
                <div className="text-xs text-muted-foreground mt-1.5">{branchOf(n.source_id)}</div>
                <div className="font-bold text-sm mt-0.5">{n.title}{n.by_user ? ` من قبل ${n.by_user}` : ""}</div>
                <div className="text-[11px] text-muted-foreground mt-1">{ago(n.at ? new Date(n.at + "+03:00").toISOString() : null, now)}</div>
            </Card>)}
        </div>}
    </>;
}

// ── القائمة ──────────────────────────────────────────────────────────────────────────────────────────
function MenuTab({ push, now, tick }: { push: (v: View) => void; now: number; tick: number }) {
    const sources = useRpc<Source[]>("murabba_sources", {}, tick);
    return <>
        <Header title="القائمة" />
        <div className="font-bold text-sm mb-2">الأفرع المربوطة</div>
        <div className="grid gap-2 mb-4 lg:grid-cols-2">
            {(sources.data || []).map(s => {
                const bad = !!s.last_error || !s.last_sync_at || now - new Date(s.last_sync_at).getTime() > 10 * 60000;
                return <Card key={s.id}><div className="flex items-center gap-2">
                    {bad ? <AlertTriangle size={16} className="text-amber-600" /> : <CircleCheck size={16} className="text-emerald-600" />}
                    <span className="font-bold flex-1">{s.name}</span><span className="text-xs text-muted-foreground">{ago(s.last_sync_at, now)}</span></div>
                    {s.last_error && <div className="text-[11px] text-rose-600 mt-1.5 break-words">{s.last_error}</div>}</Card>;
            })}
            {sources.data && sources.data.length === 0 && <Empty text="ماكو فرع مربوط." />}
        </div>
        <div className="grid gap-2 lg:grid-cols-2">
            <Card onClick={() => push({ t: "link" })}><div className="flex items-center gap-3"><Link2 size={18} /><span className="font-bold flex-1">ربط فرع بالمربع</span><ArrowLeft size={16} className="text-muted-foreground" /></div></Card>
            <Card onClick={() => push({ t: "tables" })}><div className="flex items-center gap-3"><Database size={18} /><span className="font-bold flex-1">كل جداول المربع</span><ArrowLeft size={16} className="text-muted-foreground" /></div></Card>
        </div>
        <p className="text-[11px] text-muted-foreground mt-4 leading-relaxed">قراءة بس من قاعدة المربع بكل فرع، تتحدث كل دقيقتين. الأرصدة نفس أرصدة المربع؛ أرصدة الأيام السابقة = الرصيد الحالي ناقص الحركات اللي بعدها.</p>
    </>;
}

function TablesView({ tick, now }: { tick: number; now: number }) {
    const { data, loading } = useRpc<TableRow[]>("murabba_tables", { p_source: null }, tick);
    const [open, setOpen] = useState<string | null>(null);
    const rows = data || [];
    if (loading && !data) return <Spin />;
    return <>
        <div className="text-xs text-muted-foreground mb-2">{enNum(rows.length)} جدول · {enNum(rows.reduce((a, r) => a + Number(r.stored_rows), 0))} صف · للتطوير: نختار منها شنو نعرض</div>
        <div className="grid gap-2 lg:grid-cols-2 2xl:grid-cols-3">{rows.map(r => {
            const k = r.source_id + r.db + r.tbl;
            const cols = Object.keys(r.columns || {});
            return <Card key={k} onClick={() => setOpen(open === k ? null : k)}>
                <div className="flex items-center gap-2"><span className="font-bold flex-1" dir="ltr">{r.tbl}</span>
                    <span className="text-xs tabular-nums">{enNum(Number(r.stored_rows))} صف</span><span className="text-[11px] text-muted-foreground">{ago(r.synced_at, now)}</span></div>
                {open === k && <div className="mt-2 text-[11px] text-muted-foreground leading-relaxed" dir="ltr">{cols.map(c => `${c} (${r.columns?.[c]})`).join(" · ")}</div>}
            </Card>;
        })}</div>
    </>;
}

function LinkView({ onDone }: { onDone: () => void }) {
    const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
    const [branch, setBranch] = useState("");
    const [name, setName] = useState("");
    const [token, setToken] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        supabase.from("branches").select("id, name").order("name").then(({ data }) => setBranches((data as { id: string; name: string }[]) || []));
    }, []);
    const create = async () => {
        if (!branch || !name.trim()) return showError("اختار الفرع واكتب اسم", "مثلاً: القطاع - حاسبة المخزن");
        setSaving(true);
        const { data, error } = await rpc("murabba_create_source", { p_branch: branch, p_name: name.trim() });
        setSaving(false);
        if (error) return showError("ما انعمل الربط", dbMessage(error));
        setToken(data as string);
        onDone();
    };
    return <Card className="space-y-3 lg:max-w-xl">
        <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">الفرع
            <select value={branch} onChange={e => { setBranch(e.target.value); if (!name) setName(branches.find(b => b.id === e.target.value)?.name || ""); }}
                className="h-10 px-3 rounded-xl bg-background border border-border text-foreground text-sm">
                <option value="">اختار</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">الاسم
            <input value={name} onChange={e => setName(e.target.value)} className="h-10 px-3 rounded-xl bg-background border border-border text-foreground text-sm" /></label>
        <button type="button" disabled={saving} onClick={create} className="h-10 px-4 rounded-xl bg-rose-600 text-white font-bold text-sm flex items-center gap-2 disabled:opacity-50">
            {saving ? <Loader2 size={15} className="animate-spin" /> : <Link2 size={15} />} اعمل رمز الربط</button>
        {token && <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-500/10 space-y-2">
            <div className="text-xs font-bold text-amber-700">الرمز يطلع هسه بس مرة وحدة. الصقه بملف config.json ببرنامج السحب (حقل token).</div>
            <div className="flex items-center gap-2"><code className="text-xs break-all flex-1" dir="ltr">{token}</code>
                <button type="button" onClick={() => navigator.clipboard?.writeText(token)} className="p-2 rounded-lg border border-border" title="نسخ" aria-label="نسخ"><Copy size={14} /></button></div>
        </div>}
        <p className="text-[11px] text-muted-foreground">برنامج السحب بمجلد tools/murabba-agent: انسخ config.example.json باسم config.json، اكتب يوزر القراءة والباسورد والرمز، وشغّل install-task.ps1 كمسؤول.</p>
    </Card>;
}
