"use client";

// The home page's action-oriented header: a role-aware list of what the current
// account must act on now, each item linking straight to the screen where that
// action is taken. Counts come from inspection_reports (filtered by the active
// branch when one is picked), so the list is live, not decorative — and when
// nothing is pending the card says so.
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowLeftRight, Check, Package, Receipt, TriangleAlert, Wrench } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { enNum } from "@/lib/attendance";

type Item = { icon: React.ReactNode; title: string; count: number; href: string; tone: string };

export default function NeedsAttentionCard() {
    const { employeeRole, employeeBranchId } = useAuth();
    const [items, setItems] = useState<Item[] | null>(null);

    useEffect(() => {
        if (!employeeRole) return;
        let cancelled = false;

        type Row = { id: string; status: string | null; workflow_stage: string | null; is_delayed: boolean | null };
        let q = supabase.from("inspection_reports")
            .select("id, status, workflow_stage, is_delayed")
            .neq("status", "تم الانتهاء").neq("status", "ملغى").neq("status", "ملغي")
            .limit(2000);
        if (employeeBranchId) q = q.eq("branch_id", employeeBranchId);
        q.then(({ data, error }: { data: Row[] | null; error: unknown }) => {
            if (cancelled) return;
            if (error) { setItems([]); return; }
            const rows = (data || []) as Row[];
            const inStage = (s: string) => rows.filter(r => r.workflow_stage === s).length;
            const list: Item[] = [];
            const role = employeeRole;
            const isReception = role === "Receptionist";
            const isSupervisor = role === "Supervisor";
            const isManager = role === "Owner" || role === "Admin" || role === "BranchManager";

            if (isReception || isManager) {
                const toHandover = inStage("opened");
                if (toHandover > 0) list.push({
                    icon: <ArrowLeftRight size={18} />, title: "أوامر بانتظار التسليم للمشرف",
                    count: toHandover, href: "/work-orders",
                    tone: "text-amber-400 bg-amber-500/10 border-amber-500/20 hover:bg-amber-500/15",
                });
                const toInvoice = inStage("awaiting_accounting");
                if (toInvoice > 0) list.push({
                    icon: <Receipt size={18} />, title: "فواتير بانتظار المحاسبة والإغلاق",
                    count: toInvoice, href: "/audit",
                    tone: "text-indigo-400 bg-indigo-500/10 border-indigo-500/20 hover:bg-indigo-500/15",
                });
            }

            if (isSupervisor || isManager) {
                const toPickup = inStage("awaiting_supervisor");
                if (toPickup > 0) list.push({
                    icon: <Package size={18} />, title: "أوامر سلّمها الاستقبال — ابدأ الاستلام",
                    count: toPickup, href: "/work-orders",
                    tone: "text-cyan-400 bg-cyan-500/10 border-cyan-500/20 hover:bg-cyan-500/15",
                });
                const preparing = inStage("preparing");
                if (preparing > 0) list.push({
                    icon: <Wrench size={18} />, title: "أوامر استُلمت المواد — ابدأ العمل",
                    count: preparing, href: "/work-orders",
                    tone: "text-blue-400 bg-blue-500/10 border-blue-500/20 hover:bg-blue-500/15",
                });
            }

            const delayed = rows.filter(r => r.status === "متأخر" || r.is_delayed).length;
            if (delayed > 0) list.push({
                icon: <TriangleAlert size={18} />, title: "أوامر متأخرة عن الوقت المقدَّر",
                count: delayed, href: "/work-orders",
                tone: "text-rose-400 bg-rose-500/10 border-rose-500/20 hover:bg-rose-500/15",
            });

            setItems(list);
        });

        return () => { cancelled = true; };
    }, [employeeRole, employeeBranchId]);

    if (!employeeRole) return null;
    if (!items) return null;

    if (items.length === 0) {
        return (
            <div className="glass-card rounded-2xl border border-emerald-500/20 p-5 bg-emerald-500/5 flex items-center gap-3" dir="rtl">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                    <Check size={20} />
                </div>
                <div className="min-w-0">
                    <h3 className="font-bold text-foreground">كل شي تحت السيطرة</h3>
                    <p className="text-sm text-muted-foreground">ما في إجراءات معلّقة تحتاج انتباهك الآن.</p>
                </div>
            </div>
        );
    }

    const total = items.reduce((s, i) => s + i.count, 0);
    return (
        <div className="glass-card rounded-2xl border border-border p-5" dir="rtl">
            <div className="flex items-center justify-between mb-4">
                <h2 className="font-bold text-lg flex items-center gap-2">
                    <AlertCircle size={20} className="text-amber-400" />
                    يحتاج انتباهك الآن
                </h2>
                <span className="text-xs text-muted-foreground tabular-nums">
                    <bdi dir="ltr">{enNum(total)}</bdi> {total === 1 ? "إجراء" : "إجراءات"}
                </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {items.map((it, i) => (
                    <Link key={i} href={it.href} className={`flex items-center gap-3 p-3 rounded-xl border transition-colors ${it.tone}`}>
                        <span className="shrink-0">{it.icon}</span>
                        <span className="flex-1 font-bold text-sm">{it.title}</span>
                        <span className="font-bold text-xl tabular-nums shrink-0"><bdi dir="ltr">{enNum(it.count)}</bdi></span>
                        <ArrowLeft size={16} className="opacity-60 shrink-0" />
                    </Link>
                ))}
            </div>
        </div>
    );
}
