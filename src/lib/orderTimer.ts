// The work-order countdown, shared by the «ساحة الورشة» cards (/work-orders) and the home page's
// «ساحة الورشة» card, so both show the same time and the same overdue colour.
// The caller owns one `now` (a single setInterval for the page) and passes it in.
// Digits are 0-9.

export type TimerOrder = {
    status: string;
    start_time?: string | null;
    elapsed_time?: number | null;       // minutes worked before the current run
    estimated_duration?: number | null; // minutes
};

/** h:mm:ss, or mm:ss under an hour. */
export const fmtHMS = (total: number) => {
    const s = Math.max(0, Math.floor(total));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const pad = (n: number) => n.toString().padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
};

export function orderTimer(order: TimerOrder, now: number) {
    let liveSeconds = (order.elapsed_time || 0) * 60;
    if (order.status === "قيد العمل" && order.start_time) {
        liveSeconds += Math.floor((now - new Date(order.start_time).getTime()) / 1000);
    }
    // An order saved without an estimated time has no countdown (it showed NaN:NaN).
    const hasEstimate = Number(order.estimated_duration) > 0;
    const totalEstimatedSeconds = hasEstimate ? Number(order.estimated_duration) * 60 : 0;
    const remainingSeconds = totalEstimatedSeconds - liveSeconds;
    const isTimerDanger = hasEstimate && remainingSeconds <= 0;
    const timeString = fmtHMS(Math.abs(remainingSeconds));
    // What the card shows: the live countdown while in progress (minus sign once over), otherwise the
    // estimate itself; «—» without an estimate.
    const display = order.status === "قيد العمل"
        ? (!hasEstimate ? "—" : remainingSeconds > 0 ? timeString : `-${timeString}`)
        : (hasEstimate ? fmtHMS(Number(order.estimated_duration) * 60) : "—");
    return { hasEstimate, remainingSeconds, isTimerDanger, timeString, display };
}

/** The timer's colour: red once the estimate is passed, green otherwise. */
export const timerTone = (danger: boolean) => (danger ? "text-rose-500" : "text-emerald-500");
