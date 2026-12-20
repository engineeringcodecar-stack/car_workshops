"use client";

// A from/to date filter with quick presets. Dates are plain YYYY-MM-DD strings
// (what <input type="date"> gives), so pages can turn them into Baghdad-local
// day boundaries when they query. onChange fires only when the pair actually
// changes, so a page won't refetch itself into a loop.
import { CalendarRange, X } from "lucide-react";

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

type Preset = "today" | "week" | "month";

function presetRange(p: Preset): { from: string; to: string } {
    const now = new Date();
    const to = dayOf(now);
    const from = new Date(now);
    if (p === "today") { /* same day */ }
    else if (p === "week") from.setDate(from.getDate() - 6);
    else if (p === "month") from.setDate(from.getDate() - 29);
    return { from: dayOf(from), to };
}

export function DateRangeFilter({ from, to, onChange, label = "التاريخ" }: {
    from: string;
    to: string;
    onChange: (from: string, to: string) => void;
    label?: string;
}) {
    const active = !!from || !!to;
    const matches = (p: Preset) => {
        const r = presetRange(p);
        return from === r.from && to === r.to;
    };
    const presetBtn = (p: Preset, text: string) => (
        <button
            type="button"
            onClick={() => { const r = presetRange(p); onChange(r.from, r.to); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border ${
                matches(p)
                    ? "bg-rose-500/15 text-rose-400 border-rose-500/30"
                    : "bg-card text-muted-foreground border-border hover:border-rose-500/30 hover:text-rose-400"
            }`}
        >{text}</button>
    );
    return (
        <div className="glass-card rounded-xl border border-border p-3 flex flex-wrap items-center gap-2" dir="rtl">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-muted-foreground shrink-0">
                <CalendarRange size={14} className="text-rose-400" />
                {label}
            </span>
            <div className="flex items-center gap-1.5">
                <label className="text-xs text-muted-foreground">من</label>
                <input
                    type="date"
                    value={from}
                    max={to || undefined}
                    onChange={(e) => onChange(e.target.value, to)}
                    className="bg-card border border-border rounded-lg px-2 py-1 text-xs text-foreground focus:outline-none focus:border-rose-500/50"
                    style={{ colorScheme: "dark", direction: "ltr" }}
                />
            </div>
            <div className="flex items-center gap-1.5">
                <label className="text-xs text-muted-foreground">إلى</label>
                <input
                    type="date"
                    value={to}
                    min={from || undefined}
                    onChange={(e) => onChange(from, e.target.value)}
                    className="bg-card border border-border rounded-lg px-2 py-1 text-xs text-foreground focus:outline-none focus:border-rose-500/50"
                    style={{ colorScheme: "dark", direction: "ltr" }}
                />
            </div>
            <div className="flex items-center gap-1 mr-auto">
                {presetBtn("today", "اليوم")}
                {presetBtn("week", "7 أيام")}
                {presetBtn("month", "30 يوم")}
                {active && (
                    <button
                        type="button"
                        onClick={() => onChange("", "")}
                        className="px-2 py-1.5 rounded-lg text-xs text-muted-foreground border border-border hover:text-rose-400 hover:border-rose-500/30 flex items-center gap-1"
                        title="مسح الفلتر"
                    >
                        <X size={12} /> مسح
                    </button>
                )}
            </div>
        </div>
    );
}

/** YYYY-MM-DD in the device's local calendar → ISO timestamps for a Baghdad day's start/end.
 *  The reception and work-orders tables store created_at in UTC, so pages pair this helper's
 *  bounds with `.gte` / `.lt` to filter by Baghdad day the user picks. */
export function dayBoundsBaghdad(from: string, to: string): { fromIso: string | null; toIso: string | null } {
    const fromIso = from ? new Date(`${from}T00:00:00+03:00`).toISOString() : null;
    // end of the "to" day = start of the next day, used with .lt to keep the whole day inclusive
    let toIso: string | null = null;
    if (to) {
        const d = new Date(`${to}T00:00:00+03:00`);
        d.setDate(d.getDate() + 1);
        toIso = d.toISOString();
    }
    return { fromIso, toIso };
}
