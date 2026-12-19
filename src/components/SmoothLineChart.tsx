"use client";

// One series as a smooth line (the look of «نسبة الراكد شهرياً» in «الملخص المخزني»): a point per
// label, the value on hover, focus or tap, a recessive grid, and a list of the points for screen readers.
import { useState } from "react";

export type LinePoint = { label: string; long: string; value: number; sub?: string };

/** A Catmull-Rom curve through the points, as one Bézier path. */
function curve(xy: [number, number][]) {
    if (!xy.length) return "";
    const f = (n: number) => n.toFixed(2);
    let d = `M${f(xy[0][0])},${f(xy[0][1])}`;
    for (let i = 0; i < xy.length - 1; i++) {
        const p0 = xy[i - 1] ?? xy[i], p1 = xy[i], p2 = xy[i + 1], p3 = xy[i + 2] ?? p2;
        // Clamped to the plot, so a dip next to zero does not draw under the axis.
        const c1y = Math.min(300, Math.max(0, p1[1] + (p2[1] - p0[1]) / 6)), c2y = Math.min(300, Math.max(0, p2[1] - (p3[1] - p1[1]) / 6));
        d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(c1y)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(c2y)} ${f(p2[0])},${f(p2[1])}`;
    }
    return d;
}
/** A round top for the axis: 1, 2 or 5 times a power of ten. */
function niceMax(v: number) {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 2.5, 5, 10].map(m => m * p).find(m => m >= v)!;
}
const short = (n: number) => n >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}K` : `${+n.toFixed(1)}`;

export function SmoothLineChart({ points, format, height = "h-44" }: { points: LinePoint[]; format: (n: number) => string; height?: string }) {
    const [hover, setHover] = useState<number | null>(null);
    const n = points.length;
    const top = niceMax(Math.max(...points.map(p => p.value), 0));
    const X = (i: number) => (n === 1 ? 50 : 3 + (94 * i) / (n - 1));
    const Y = (v: number) => 100 - (100 * v) / top;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map(t => t * top);
    const h = hover == null ? null : points[hover];
    return <div>
        <div className="flex gap-2" dir="ltr">
            <div className={`relative w-10 shrink-0 ${height} text-[10px] text-muted-foreground tabular-nums`}>
                {ticks.map(v => <span key={v} className="absolute end-0 -translate-y-1/2" style={{ top: `${Y(v)}%` }}>{short(v)}</span>)}
            </div>
            <div className={`relative flex-1 ${height}`} onMouseLeave={() => setHover(null)}>
                {ticks.map(v => <div key={v} className={`absolute inset-x-0 border-t ${v === 0 ? "border-border" : "border-border/40"}`} style={{ top: `${Y(v)}%` }} />)}
                {hover != null && <div className="absolute top-0 bottom-0 border-s border-rose-500/40" style={{ left: `${X(hover)}%` }} />}
                <svg viewBox="0 0 1000 300" preserveAspectRatio="none" className="absolute inset-0 w-full h-full overflow-visible" aria-hidden>
                    <path d={curve(points.map((p, i) => [X(i) * 10, Y(p.value) * 3]))} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinecap="round" className="stroke-rose-500" />
                </svg>
                {points.map((p, i) => <button key={i} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => setHover(i)}
                    aria-label={`${p.long}: ${format(p.value)}`}
                    className="absolute w-7 h-7 -translate-x-1/2 -translate-y-1/2 grid place-items-center rounded-full focus:outline-none"
                    style={{ left: `${X(i)}%`, top: `${Y(p.value)}%` }}>
                    <span className={`block rounded-full border-2 border-card bg-rose-500 transition ${hover === i ? "w-3.5 h-3.5" : "w-2.5 h-2.5"}`} />
                </button>)}
                {h && hover != null && <div dir="rtl" className={`absolute z-10 pointer-events-none ${X(hover) > 60 ? "-translate-x-full" : X(hover) < 40 ? "" : "-translate-x-1/2"} px-3 py-2 rounded-xl bg-popover border border-border shadow-lg text-xs whitespace-nowrap text-right`}
                    style={{ left: `${X(hover)}%`, top: `${Math.max(0, Y(h.value) - 34)}%` }}>
                    <div className="font-bold">{h.long}</div>
                    <div className="tabular-nums"><b className="text-rose-500">{format(h.value)}</b>{h.sub && <span className="text-muted-foreground"> · {h.sub}</span>}</div>
                </div>}
                <div className="absolute inset-x-0 top-full mt-1.5 h-4 text-[10px] text-muted-foreground">
                    {points.map((p, i) => <span key={i} className={`absolute -translate-x-1/2 tabular-nums ${n > 8 && (n - 1 - i) % 2 === 1 ? "hidden sm:inline" : ""}`}
                        style={{ left: `${X(i)}%` }}>{p.label}</span>)}
                </div>
            </div>
        </div>
        <div className="h-6" />
        <ul className="sr-only">{points.map((p, i) => <li key={i}>{p.long}: {format(p.value)}{p.sub ? `، ${p.sub}` : ""}</li>)}</ul>
    </div>;
}
