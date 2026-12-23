// «أهدافي»: types and helpers for the goals screens (supabase/migrations/20261237_goals_bonus.sql).
import { SERVICE_NAMES } from "@/components/services/RequestedServices";
import { baghdadDay } from "@/lib/attendance";

export type MyGoal = {
    id: string; service_key: string; title: string;
    target: number; achieved: number; pct: number; reached: boolean;
    /** Only when the owner chose to show it; otherwise null and hidden = true. */
    bonus: number | null; hidden: boolean;
    /** 20261242: the daily figure, where the employee should be by today, and the quarter marks. */
    daily_target?: number | null; expected?: number; actual?: number; quarter_marks?: QuarterMark[];
    /** 20261243: 'branch' = the whole branch's sales count, and every employee of the branch has the same target. */
    scope?: GoalScope;
};
/** 20261243 */
export type GoalScope = "employee" | "branch";
export const isBranchGoal = (x: { scope?: GoalScope | string | null }) => x.scope === "branch";
/** 25/50/75/100% of the month's target and the day each is due (end of the 7th, 15th, 23rd, last day). */
export type QuarterMark = { pct: number; date: string; value: number };
export type MonthTotal = { target: number; expected: number; actual: number; quarter_marks: QuarterMark[] };
/** discount_from: the first Baghdad day (YYYY-MM-DD) whose orders count in the discount share. */
export type MyGoals = {
    month: string; discount_pct: number; discount_limit: number; discount_from?: string | null; bonus_cancelled: boolean; goals: MyGoal[];
    /** 20261242 */
    total?: MonthTotal; workdays?: number; workdays_elapsed?: number;
};

/** «مهامي»: one service's day (my_daily_tasks). smart_target makes up for short days. */
export type DailyTask = {
    id: string; service_key: string; title: string;
    daily_target: number; smart_target: number; done_today: number;
    done_month: number; target_month: number; pct: number;
    scope?: GoalScope;
};
/** friday: always false since 20261244 (every day is a working day). */
export type MyDaily = { day: string; month: string; friday?: boolean; workdays_left: number; tasks: DailyTask[] };

export type AccountSummary = {
    month: string; orders: number; services: number; sales: number | null;
    discount_pct: number; discount_limit: number; discount_from?: string | null; bonus_cancelled: boolean;
    attendance_hours: number; attendance_amount: number; attendance_days: number;
    goals_total: number; goals_reached: number;
    bonus_hidden: boolean; bonus: number | null;
};

export type AdminGoal = {
    id: string; service_key: string; title: string; status: "draft" | "published";
    base_avg: number | null; growth_pct: number | null; target: number; achieved: number; pct: number; reached: boolean;
    bonus_amount: number | null; bonus_visible: boolean; bonus_earned: number;
    /** 20261238: the colleagues' average with no growth (growth_pct 0), and the share of the month for a mid-month joiner. */
    new_staff?: boolean; month_share?: number | null;
    /** 20261242 */
    daily_target?: number | null; expected?: number; actual?: number;
    /** 20261243 */
    scope?: GoalScope;
};
export type OverviewRow = {
    employee_id: string; name: string; role: string; branch_id: string | null; branch: string | null;
    month: string; orders: number; discount: number; grand_total: number; net_total: number;
    discount_pct: number; discount_limit: number; discount_from?: string | null; bonus_cancelled: boolean;
    goals: AdminGoal[]; bonus_due: number;
    /** 20261242 */
    total?: MonthTotal; workdays?: number; workdays_elapsed?: number;
};

/** The Arabic name of a service, as reception shows it. */
export const serviceName = (key: string, fallback?: string) => SERVICE_NAMES[key] || fallback || key;

/** «2026-12-01» for the current Baghdad month. */
export const thisMonth = () => `${baghdadDay().slice(0, 7)}-01`;
/** «2026-12» (an <input type="month"> value) ↔ «2026-12-01». */
export const monthInput = (m: string) => m.slice(0, 7);
export const fromMonthInput = (v: string) => (v ? `${v}-01` : thisMonth());
export const monthLabel = (m: string) => new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m.slice(0, 7)}-01T00:00:00Z`));
/** The last n months, newest first, for a month picker. */
export function recentMonths(n = 12) {
    const out: string[] = [];
    const [y, m] = thisMonth().split("-").map(Number);
    for (let i = 0; i < n; i++) {
        const d = new Date(Date.UTC(y, m - 1 - i, 1));
        out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`);
    }
    return out;
}
export const pctText = (n: number) => `${(Math.round(Number(n || 0) * 10) / 10).toFixed(1)}%`;
/** «8/12/2026» from «2026-12-08». */
export const dmy = (d: string) => { const [y, m, day] = d.slice(0, 10).split("-").map(Number); return `${day}/${m}/${y}`; };
/** The discount start, when it falls inside the given month («2026-12-01»). */
export const fromInMonth = (from: string | null | undefined, month: string) => (from && from.slice(0, 7) === month.slice(0, 7) ? from : null);

/** One decimal at most, 0-9 digits: 2.6, 3, 0.5. */
export const dec1 = (n: number | null | undefined) => (Math.round(Number(n || 0) * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 });
/** «13/12» from «2026-12-13». */
export const dm = (d: string) => { const [, m, day] = d.slice(0, 10).split("-").map(Number); return `${day}/${m}`; };
/** Red under 50%, amber up to 99%, green at 100%. */
/** «مهام اليوم» (home, «مهامي»): the plain daily figure, not the catch-up one (smart_target stays in «أهدافي»).
 *  The number shown is rounded up (0.5 → 1); the share is done today ÷ daily_target. 0 = no task today. */
export const dailyNeed = (t: Pick<DailyTask, "daily_target">) => Math.ceil(Number(t.daily_target) || 0);
export const dailyPct = (t: Pick<DailyTask, "daily_target" | "done_today">) => {
    const d = Number(t.daily_target) || 0;
    return d > 0 ? (Number(t.done_today) / d) * 100 : 0;
};
/** green when done, red under a third, amber between (from the counts: exactly a third is amber). */
export const dailyTone = (t: Pick<DailyTask, "daily_target" | "done_today">) => {
    const d = Number(t.daily_target) || 0, done = Number(t.done_today) || 0;
    return (done >= d ? "green" : done * 3 < d ? "red" : "amber") as "green" | "amber" | "red";
};
export const dailyDone = (t: Pick<DailyTask, "daily_target" | "done_today">) => Number(t.done_today) >= (Number(t.daily_target) || 0);
/** The main services first, in this order; then the rest by name; the done ones last. */
export const CORE_SERVICES = ["engineOil", "oilFilter", "engineFlash", "airFilter", "acFilter", "engineCeramic", "tires"];
export const sortDaily = <T extends DailyTask>(tasks: T[]) => tasks
    .filter(t => (Number(t.daily_target) || 0) > 0)
    .map(t => ({ t, core: CORE_SERVICES.indexOf(t.service_key), done: dailyDone(t) }))
    .sort((a, b) => Number(a.done) - Number(b.done)
        || (a.core < 0 ? 99 : a.core) - (b.core < 0 ? 99 : b.core)
        || serviceName(a.t.service_key, a.t.title).localeCompare(serviceName(b.t.service_key, b.t.title), "ar"))
    .map(x => x.t);

export const toneOf = (pct: number) => (pct >= 100 ? "green" : pct >= 50 ? "amber" : "red") as "green" | "amber" | "red";
