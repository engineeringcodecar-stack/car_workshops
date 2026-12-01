// Small pieces shared by طلبات قطع الغيار and the parts work order: the status and priority
// badges and the step bar, so a request looks the same wherever reception meets it.
import { FLOW, type Priority, type RequestStatus } from "@/lib/partsRequests";
import { Zap, ChartBar, Minus, ClipboardList, Truck, PackageCheck, PhoneCall, CircleCheck, CirclePause, CircleX } from "lucide-react";

export const STATUS_STYLE: Record<RequestStatus, { cls: string; icon: React.ReactNode }> = {
    "تحتاج طلب": { cls: "bg-amber-500/10 text-amber-400 border-amber-500/40", icon: <ClipboardList size={15} /> },
    "انطلبت من المورد": { cls: "bg-sky-500/10 text-sky-400 border-sky-500/40", icon: <Truck size={15} /> },
    "وصلت": { cls: "bg-emerald-500/10 text-emerald-400 border-emerald-500/40", icon: <PackageCheck size={15} /> },
    "تم التبليغ": { cls: "bg-violet-500/10 text-violet-400 border-violet-500/40", icon: <PhoneCall size={15} /> },
    "مكتمل": { cls: "bg-zinc-500/10 text-zinc-300 border-zinc-500/40", icon: <CircleCheck size={15} /> },
    "مؤجل": { cls: "bg-zinc-500/10 text-zinc-400 border-zinc-500/40", icon: <CirclePause size={15} /> },
    "ملغى": { cls: "bg-zinc-500/10 text-zinc-500 border-zinc-600/40", icon: <CircleX size={15} /> },
};

export const PRIORITY_STYLE: Record<Priority, { cls: string; on: string; icon: React.ReactNode }> = {
    "عاجل": { cls: "bg-rose-500/15 text-rose-400 border-rose-500/40", on: "bg-rose-500/15 border-rose-500/60 text-rose-400", icon: <Zap size={14} /> },
    "متوسط": { cls: "bg-amber-500/15 text-amber-400 border-amber-500/40", on: "bg-amber-500/15 border-amber-500/60 text-amber-400", icon: <ChartBar size={14} /> },
    "عادي": { cls: "bg-zinc-500/15 text-zinc-300 border-zinc-500/40", on: "bg-zinc-500/20 border-zinc-400/60 text-zinc-200", icon: <Minus size={14} /> },
};

export function StatusChip({ status, className = "" }: { status: string; className?: string }) {
    const st = STATUS_STYLE[status as RequestStatus] || STATUS_STYLE["تحتاج طلب"];
    return <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold whitespace-nowrap ${st.cls} ${className}`}>{st.icon}{status}</span>;
}

export function PriorityBadge({ priority }: { priority: string }) {
    const p = PRIORITY_STYLE[priority as Priority] || PRIORITY_STYLE["متوسط"];
    return <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-bold ${p.cls}`}>{p.icon}{priority}</span>;
}

/** Four dots for طلب ← وصلت ← تبليغ ← مكتمل; a postponed or cancelled request shows none lit. */
export function StepBar({ status }: { status: string }) {
    const at = FLOW.indexOf(status as (typeof FLOW)[number]);
    const labels = ["طلب", "وصلت", "تبليغ", "تسليم"];
    return (
        <div className="flex items-center gap-1" aria-label={`المرحلة: ${status}`}>
            {labels.map((l, i) => {
                const lit = at >= i + 1;
                return <div key={l} className="flex-1 min-w-0">
                    <div className={`h-1.5 rounded-full ${lit ? "bg-emerald-500" : "bg-muted"}`} />
                    <p className={`text-[10px] mt-1 text-center ${lit ? "text-emerald-400" : "text-muted-foreground"}`}>{l}</p>
                </div>;
            })}
        </div>
    );
}
