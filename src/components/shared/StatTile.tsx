import type { ReactNode } from "react";

/** One number on a page's summary row, the same everywhere: what it is (with its icon) on top,
 *  the number large under it, and an optional one-line note. `tone` colours the icon chip
 *  (e.g. "text-rose-400 bg-rose-500/10"); `valueClass` colours the number when it carries meaning. */
export function StatTile({ title, value, icon, tone = "text-muted-foreground bg-muted", hint, valueClass = "text-foreground" }: {
    title: ReactNode; value: ReactNode; icon?: ReactNode; tone?: string; hint?: ReactNode; valueClass?: string;
}) {
    return (
        <div className="glass-card rounded-2xl border border-border p-4 md:p-5 min-w-0">
            <div className="flex items-center gap-2.5">
                {icon && <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${tone}`}>{icon}</span>}
                <span className="min-w-0 text-sm font-bold text-muted-foreground leading-snug">{title}</span>
            </div>
            <div className={`mt-3 text-2xl md:text-3xl font-black tabular-nums leading-tight break-words ${valueClass}`}>{value}</div>
            {hint && <p className="mt-1.5 text-xs text-muted-foreground leading-snug">{hint}</p>}
        </div>
    );
}
