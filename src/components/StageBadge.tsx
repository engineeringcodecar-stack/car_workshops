"use client";

import { STAGE_INFO, effectiveStage } from "@/lib/workflow";

/**
 * The work order's stage as a coloured badge. A NULL workflow_stage (closed orders the backfill
 * left) is read from status, order_type and the accounting state (effectiveStage); only an
 * unknown status shows as it is.
 */
export default function StageBadge({ stage, status, orderType, services, className = "" }: {
    stage?: string | null;
    status?: string | null;
    orderType?: string | null;
    services?: unknown;
    className?: string;
}) {
    const eff = effectiveStage({ workflow_stage: stage, status, order_type: orderType, selected_services: services });
    if (eff) {
        const s = STAGE_INFO[eff];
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
