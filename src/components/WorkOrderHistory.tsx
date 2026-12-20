"use client";

// «سجل الأمر»: every stage change of one work order, from work_order_events (written only by
// the database: wo_transition, and the compatibility trigger for older screens).
import { useEffect, useState } from "react";
import { History, Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import StageBadge from "@/components/StageBadge";

type EventRow = {
    id: string;
    from_stage: string | null;
    to_stage: string;
    note: string | null;
    created_at: string;
    actor: { name: string | null } | null;
};

const fmt = (iso: string) => {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** `refreshKey` changes whenever the order changes, so a new step shows without a reload. */
export default function WorkOrderHistory({ reportId, refreshKey }: { reportId: string; refreshKey?: unknown }) {
    const [rows, setRows] = useState<EventRow[] | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let alive = true;
        (supabase as any)
            .from("work_order_events")
            .select("id, from_stage, to_stage, note, created_at, actor:actor_id(name)")
            .eq("report_id", reportId)
            .order("created_at", { ascending: true })
            .then(({ data, error }: { data: EventRow[] | null; error: unknown }) => {
                if (!alive) return;
                if (error) { setFailed(true); return; }
                setFailed(false);
                setRows(data || []);
            });
        return () => { alive = false; };
    }, [reportId, refreshKey]);

    return (
        <div className="glass-card p-6 rounded-3xl border border-border" dir="rtl">
            <h3 className="font-bold text-foreground mb-4 flex items-center gap-2"><History size={18} className="text-rose-400" /> سجل الأمر</h3>
            {failed ? (
                <p className="text-sm text-muted-foreground">تعذّر تحميل السجل.</p>
            ) : rows === null ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={16} className="animate-spin" /> جاري التحميل…</div>
            ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">ماكو خطوات مسجلة بعد. السجل يبدأ من أول تغيير بعد تفعيل المراحل.</p>
            ) : (
                <ol className="relative border-r border-border pr-4 space-y-4">
                    {rows.map(e => (
                        <li key={e.id} className="relative">
                            <span className="absolute -right-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-rose-500" />
                            {e.from_stage && e.from_stage === e.to_stage ? (
                                // A note without a stage move (e.g. «خدمة إضافية: …», wo_log_added_service).
                                <p className="text-sm font-bold text-amber-400">{e.note}</p>
                            ) : (
                                <div className="flex flex-wrap items-center gap-2">
                                    {e.from_stage && <><StageBadge stage={e.from_stage} /><span className="text-muted-foreground text-xs">←</span></>}
                                    <StageBadge stage={e.to_stage} />
                                </div>
                            )}
                            <p className="text-xs text-muted-foreground mt-1">
                                {e.actor?.name || "النظام"} · <span className="font-mono" dir="ltr">{fmt(e.created_at)}</span>
                            </p>
                            {e.note && e.from_stage !== e.to_stage && <p className="text-sm text-foreground mt-1">{e.note}</p>}
                        </li>
                    ))}
                </ol>
            )}
        </div>
    );
}
