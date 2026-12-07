// «دوامي»: shared types and helpers for the attendance screens (supabase/migrations/20261235_geo_attendance.sql).
// Times are shown and typed in Baghdad time (UTC+3, no daylight saving), whatever the device's zone.
import { supabase } from "@/lib/supabase";

export type ShiftStatus = {
    exempt: boolean;
    linked: boolean;
    wage_type: "hourly" | "daily" | null;
    wage_rate: number;
    open: null | { id: string; branch_id: string | null; started_at: string; last_activity_at: string | null; wage_type: string | null; wage_rate: number | null; planned_end_at?: string | null };
    /** The last shift that ended at its planned time in the past 24 hours, if none started since (20261236). */
    last_auto_closed?: null | { id: string; ended_at: string };
    today: { hours: number; amount: number; days: number };
    month: { hours: number; amount: number; days: number };
    now: string;
};

export type Session = {
    id: string;
    employee_id: string;
    branch_id: string | null;
    started_at: string;
    ended_at: string | null;
    end_reason: "manual" | "auto_last_activity" | "admin" | "auto_scheduled" | null;
    planned_end_at?: string | null;
    start_distance_m: number | null;
    start_accuracy_m: number | null;
    last_activity_at: string | null;
    wage_type: string | null;
    wage_rate: number | null;
    voided_at: string | null;
    void_reason: string | null;
    created_by: string | null;
};

export type SessionEdit = { id: number; session_id: string; edited_at: string; action: "edit" | "add" | "void"; reason: string; old_values: any; new_values: any; editor?: { name: string | null } | null };

export const END_REASON: Record<string, string> = {
    manual: "إنهاء من الموظف",
    auto_last_activity: "إغلاق تلقائي (آخر نشاط)",
    admin: "من الإدارة",
    auto_scheduled: "انتهى الوقت المقرر",
};
/** Shifts the system closed by itself (highlighted in the lists). */
export const isAutoEnd = (r: string | null | undefined) => r === "auto_last_activity" || r === "auto_scheduled";

const AR = new Intl.NumberFormat("ar-IQ");
/** Arabic digits with grouping: 11100 → «١١٬١٠٠». */
export const arNum = (n: number) => AR.format(Math.round(n));
/** Elapsed milliseconds as «٣:٤٢» (hours:minutes). */
export function arClock(ms: number) {
    const mins = Math.max(0, Math.floor(ms / 60000));
    const h = Math.floor(mins / 60), m = mins % 60;
    return `${AR.format(h)}:${new Intl.NumberFormat("ar-IQ", { minimumIntegerDigits: 2 }).format(m)}`;
}
// The employee's own screens (the strip and «دوامي») use English digits, as the owner asked.
const EN = new Intl.NumberFormat("en-US");
const pad2 = (n: number) => String(n).padStart(2, "0");
/** 11100 → «11,100». */
export const enNum = (n: number) => EN.format(Math.round(n));
/** Elapsed milliseconds as «3:42:15» (hours:minutes:seconds). */
export function enClock(ms: number) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(secs / 3600)}:${pad2(Math.floor(secs / 60) % 60)}:${pad2(secs % 60)}`;
}
/** Hours as «3 س 42 د». */
export function enHours(hours: number) {
    const mins = Math.max(0, Math.round(hours * 60));
    const h = Math.floor(mins / 60), m = mins % 60;
    return h > 0 ? `${h} س ${m} د` : `${m} د`;
}
/** Hours as «٣ س ٤٢ د». */
export function arHours(hours: number) {
    const mins = Math.max(0, Math.round(hours * 60));
    const h = Math.floor(mins / 60), m = mins % 60;
    return h > 0 ? `${AR.format(h)} س ${AR.format(m)} د` : `${AR.format(m)} د`;
}

const BAGHDAD = "Asia/Baghdad";
const parts = (iso: string) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: BAGHDAD, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .formatToParts(new Date(iso)).map(x => [x.type, x.value]));
    return p as Record<string, string>;
};
/** «2026-12-07 08:15» in Baghdad time. */
export const fmtBaghdad = (iso: string | null | undefined) => {
    if (!iso) return "—";
    const p = parts(iso);
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
/** «١٠:٠٠ م» in Baghdad time. */
export const fmtClock12 = (iso: string | null | undefined) => {
    if (!iso) return "—";
    const p = parts(iso);
    const h = Number(p.hour), m = Number(p.minute);
    return `${AR.format(h % 12 || 12)}:${new Intl.NumberFormat("ar-IQ", { minimumIntegerDigits: 2 }).format(m)} ${h < 12 ? "ص" : "م"}`;
};
/** Set before the automatic sign-out at the planned end; the sign-in page shows the message once. */
export const AUTO_END_FLAG = "shift_auto_ended";
export const AUTO_END_MESSAGE = "تم انتهاء الوقت المقرر لدوامك. إذا ما زلت موجود اضغط بدء الدوام مرة أخرى، ولا تنسى إنهاء الدوام عند الاكتمال.";
/** «08:15» in Baghdad time. */
export const fmtTime = (iso: string | null | undefined) => { if (!iso) return "—"; const p = parts(iso); return `${p.hour}:${p.minute}`; };
/** The Baghdad day of a moment, «2026-12-07». */
export const baghdadDay = (iso: string | Date = new Date()) => { const p = parts(typeof iso === "string" ? iso : iso.toISOString()); return `${p.year}-${p.month}-${p.day}`; };
/** A datetime-local value («2026-12-07T08:15») in Baghdad time. */
export const toInput = (iso: string | null | undefined) => { if (!iso) return ""; const p = parts(iso); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
/** A datetime-local value typed in Baghdad time → ISO. */
export const fromInput = (v: string) => (v ? new Date(`${v}:00+03:00`).toISOString() : null);
/** Start of a Baghdad day as ISO (for range queries). */
export const dayStartIso = (day: string) => new Date(`${day}T00:00:00+03:00`).toISOString();
export const addDays = (day: string, n: number) => { const d = new Date(`${day}T12:00:00+03:00`); d.setUTCDate(d.getUTCDate() + n); return baghdadDay(d); };
export const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

export const durationHours = (s: Pick<Session, "started_at" | "ended_at">, now = Date.now()) =>
    Math.max(0, ((s.ended_at ? new Date(s.ended_at).getTime() : now) - new Date(s.started_at).getTime()) / 3600000);

/** The database's message, or a fallback; the error object goes to the console. */
export function dbMessage(error: { message?: string; code?: string } | null | undefined, fallback = "حدث خطأ.") {
    if (!error) return fallback;
    console.warn("attendance:", error);
    return error.message || fallback;
}

/** True when the attendance migration is not on this database yet (the function is missing). */
export const attendanceMissing = (error: { code?: string; message?: string } | null | undefined, status?: number) =>
    !!error && (error.code === "PGRST202" || error.code === "42883" || status === 404 || /schema cache|does not exist/i.test(error.message || ""));

export const rpc = (fn: string, args?: Record<string, unknown>) => (supabase as any).rpc(fn, args);
