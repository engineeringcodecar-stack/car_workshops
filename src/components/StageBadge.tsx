"use client";

import { STAGE_INFO, isStage } from "@/lib/workflow";

/**
 * The work order's stage (workflow_stage) as a coloured badge. A row without a stage yet shows
 * its old status, so nothing goes blank before the migration's backfill.
 */
export default function StageBadge({ stage, status, className = "" }: { stage?: string | null; status?: string | null; className?: string }) {
    if (isStage(stage)) {
        const s = STAGE_INFO[stage];
        return (
            <span className={`px-2.5 py-1 rounded-full text-xs font-bold whitespace-nowrap border ${s.cls} ${className}`}>
                {s.label}
            </span>
        );
    }
    const cls = status === "تم الانتهاء" ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
        : status === "قيد العمل" ? "bg-blue-500/10 text-blue-400 border-blue-500/30"
        : status === "ملغى" ? "bg-rose-500/10 text-rose-400 border-rose-500/30"
        : "bg-amber-500/10 text-amber-400 border-amber-500/30";
    return (
        <span className={`px-2.5 py-1 rounded-full text-xs font-bold whitespace-nowrap border ${cls} ${className}`}>
            {status || "—"}
        </span>
    );
}
