// The stages of a work order (supabase/migrations/20261234_work_order_workflow.sql).
// workflow_stage carries the detail; status stays the general state that the stock, the audit
// and the reports read. Every stage change from the new screens goes through the database
// function wo_transition (checked, logged, and it notifies whoever holds the next step).
import { supabase } from "@/lib/supabase";

export const STAGES = [
    "opened",
    "awaiting_supervisor",
    "preparing",
    "in_progress",
    "awaiting_accounting",
    "closed",
    "cancelled",
] as const;
export type Stage = typeof STAGES[number];

export const STAGE_INFO: Record<Stage, { label: string; cls: string }> = {
    opened: { label: "مفتوح", cls: "bg-slate-500/10 text-slate-300 border-slate-500/30" },
    awaiting_supervisor: { label: "بانتظار المشرف", cls: "bg-amber-500/10 text-amber-400 border-amber-500/30" },
    preparing: { label: "تجهيز المواد", cls: "bg-cyan-500/10 text-cyan-400 border-cyan-500/30" },
    in_progress: { label: "قيد العمل", cls: "bg-blue-500/10 text-blue-400 border-blue-500/30" },
    awaiting_accounting: { label: "بانتظار المحاسبة", cls: "bg-indigo-500/10 text-indigo-400 border-indigo-500/30" },
    closed: { label: "مُحاسَبة ومغلقة", cls: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" },
    cancelled: { label: "ملغى", cls: "bg-rose-500/10 text-rose-400 border-rose-500/30" },
};

export const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as readonly string[]).includes(v);

export const stageLabel = (v: unknown) => (isStage(v) ? STAGE_INFO[v].label : "");

/** The order's stage; null when the row has none yet (callers then show the old status). */
export function stageOf(order: { workflow_stage?: string | null } | null | undefined): Stage | null {
    return isStage(order?.workflow_stage) ? order!.workflow_stage as Stage : null;
}

export type TransitionPayload = {
    supervisor_id?: string;
    technician_id?: string | null;
    bay_number?: string | null;
    estimated_duration?: number;
};

/** Move an order to the next stage. Returns the database's message on refusal. */
export async function transitionOrder(
    reportId: string,
    to: Stage,
    payload: TransitionPayload = {},
    note?: string,
): Promise<{ stage: Stage | null; error: string | null }> {
    const { data, error } = await (supabase as any).rpc("wo_transition", {
        p_report_id: reportId,
        p_to: to,
        p_note: note ?? null,
        p_payload: payload,
    });
    if (error) return { stage: null, error: error.message || "تعذّر نقل الأمر إلى المرحلة التالية." };
    return { stage: isStage(data) ? data : to, error: null };
}
