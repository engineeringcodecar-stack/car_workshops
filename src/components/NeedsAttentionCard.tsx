"use client";

// The home page's action-oriented header: a role-aware list of what the current
// account must act on now, each item linking straight to the screen where that
// action is taken. Counts come from inspection_reports (filtered by the active
// branch when one is picked) and follow inspection_reports in realtime, so the list
// is live, not decorative. When nothing is pending the card is not shown at all.
// Owner / Admin follow the branch picked in the sidebar (all branches when none),
// as on /work-orders; everyone else stays on their own branch.
// «التبليغات» (20261242) come first, urgent ones in red on top, with «اطّلعت» and the progress of a
// sales goal; the card stays while any announcement is active. Owner / Admin get «تبليغ جديد» here
// (a slim strip with just the button when nothing else is pending).
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowLeftRight, Megaphone, Package, Receipt, TriangleAlert, Wrench } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { enNum } from "@/lib/attendance";
import { useBranchFilter } from "@/lib/useBranchFilter";
import { auditHref, awaitingAccounting, canOpenAudit } from "@/lib/awaitingAccounting";
import AnnouncementList, { useMyAnnouncements } from "@/components/announcements/AnnouncementList";
import AnnouncementDialog from "@/components/announcements/AnnouncementDialog";

type Item = { icon: React.ReactNode; title: string; count: number; href: string; tone: string; countInTitle?: boolean };

/** «أمر عمل واحد يحتاج إنهاء المحاسبة» / «لديك 3 أوامر عمل تحتاج إنهاء المحاسبة». */
export const accountingTitle = (n: number) =>
    n === 1 ? "أمر عمل واحد يحتاج إنهاء المحاسبة" : `لديك ${enNum(n)} أوامر عمل تحتاج إنهاء المحاسبة`;

export default function NeedsAttentionCard() {
    const auth = useAuth();
    const { employeeRole, employeeBranchId } = auth;
    // «بانتظار المحاسبة» leads to /audit; an account without /audit gets the work-orders filter.
    const canAudit = canOpenAudit(auth);
    const [loaded, setItems] = useState<Item[] | null>(null);
    const [selectedBranchId] = useBranchFilter(); // the sidebar's branch ("" = all)
    const isBranchAdmin = employeeRole === "Owner" || employeeRole === "Admin";
    const branchId = isBranchAdmin ? (selectedBranchId || null) : employeeBranchId;
    // Bumped by realtime changes to inspection_reports: the counts reload without a refresh.
    const [tick, setTick] = useState(0);
    const anns = useMyAnnouncements(!!employeeRole, tick);
    const [creating, setCreating] = useState(false);
    // «استيراد وتحديث» (20261255): a branch manager whose branch has not been updated from المربع for 7 days or more.
    const [staleStock, setStaleStock] = useState<Item | null>(null);
    useEffect(() => {
        if (employeeRole !== "BranchManager" || !employeeBranchId) return;
        let cancelled = false;
        supabase.rpc("inventory_import_status" as never).then(({ data, error }) => {
            if (cancelled || error || !Array.isArray(data)) return;
            const row = (data as { branch_id: string; last_import_at: string | null }[]).find(r => r.branch_id === employeeBranchId);
            if (!row) return;
            const days = row.last_import_at ? Math.floor((Date.now() - new Date(row.last_import_at).getTime()) / 86400000) : null;
            setStaleStock(days !== null && days < 7 ? null : {
                icon: <Package size={18} />, countInTitle: true, count: days ?? 1, href: "/inventory?tab=import",
                title: days === null ? "مخزن الفرع ما تحدّث من المربع بعد" : `مخزن الفرع ما تحدّث من المربع من ${enNum(days)} يوم`,
                tone: "text-amber-400 bg-amber-500/10 border-amber-500/20 hover:bg-amber-500/15",
            });
        });
        return () => { cancelled = true; };
    }, [employeeRole, employeeBranchId]);
    useEffect(() => {
        if (!employeeRole) return;
        let t: ReturnType<typeof setTimeout> | null = null;
        const channel = supabase.channel("needs_attention_realtime")
            .on("postgres_changes", { event: "*", schema: "public", table: "inspection_reports" }, () => {
                if (t) clearTimeout(t);
                t = setTimeout(() => setTick(n => n + 1), 500); // a burst of events → one reload
            })
            .subscribe();
        return () => { if (t) clearTimeout(t); supabase.removeChannel(channel); };
    }, [employeeRole]);

    useEffect(() => {
        if (!employeeRole) return;
        let cancelled = false;

        type Row = { id: string; status: string | null; workflow_stage: string | null; is_delayed: boolean | null };
        let q = supabase.from("inspection_reports")
            .select("id, status, workflow_stage, is_delayed")
            .neq("status", "تم الانتهاء").neq("status", "ملغى")
            .limit(2000);
        if (branchId) q = q.eq("branch_id", branchId);
        // «بانتظار المحاسبة»: counted exactly as /audit lists it (src/lib/awaitingAccounting.ts),
        // not by workflow_stage — an order removed from /audit keeps that stage.
        let acc = awaitingAccounting(supabase.from("inspection_reports").select("id", { count: "exact", head: true }));
        if (branchId) acc = acc.eq("branch_id", branchId);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- two builders of different shapes
        Promise.all([q as any, acc as any]).then(([{ data, error }, accRes]: [{ data: Row[] | null; error: unknown }, { count: number | null; error: unknown }]) => {
            if (cancelled) return;
            if (error) { setItems([]); return; }
            const rows = (data || []) as Row[];
            const accCount = accRes.error ? 0 : (accRes.count || 0);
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
                // Finished by the supervisor, waiting for reception to close the accounts.
                const toInvoice = accCount;
                if (toInvoice > 0) list.push({
                    icon: <Receipt size={18} />, title: accountingTitle(toInvoice), countInTitle: true,
                    count: toInvoice, href: canAudit ? auditHref({ branchId }) : "/work-orders?status=awaiting_accounting",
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

            const delayed = rows.filter(r => r.status !== "تم الانتهاء" && (r.status === "متأخر" || r.is_delayed)).length;
            if (delayed > 0) list.push({
                icon: <TriangleAlert size={18} />, title: "أوامر متأخرة عن الوقت المقدَّر",
                count: delayed, href: "/work-orders",
                tone: "text-rose-400 bg-rose-500/10 border-rose-500/20 hover:bg-rose-500/15",
            });

            setItems(list);
        });

        return () => { cancelled = true; };
    }, [employeeRole, branchId, tick, canAudit]);

    if (!employeeRole) return null;
    if (!loaded) return null;
    const items = staleStock && employeeRole === "BranchManager" ? [...loaded, staleStock] : loaded;

    const newButton = isBranchAdmin && (
        <button type="button" onClick={() => setCreating(true)}
            className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shrink-0">
            <Megaphone size={14} /> تبليغ جديد</button>
    );
    const dialog = isBranchAdmin && <AnnouncementDialog open={creating} onClose={() => setCreating(false)} onSaved={anns.reload} />;

    // Nothing pending and no announcement: no card. Owner / Admin keep a slim strip with the button.
    if (items.length === 0 && anns.list.length === 0) {
        if (!isBranchAdmin) return null;
        return <>
            <div className="glass-card rounded-2xl border border-border px-4 py-3 flex items-center justify-between gap-3" dir="rtl">
                <span className="text-sm text-muted-foreground flex items-center gap-2"><AlertCircle size={16} className="text-emerald-500" />ماكو شي يحتاج انتباهك</span>
                {newButton}
            </div>
            {dialog}
        </>;
    }

    const total = items.reduce((s, i) => s + i.count, 0);
    const unread = anns.list.filter(a => !a.read_at).length;
    return (
        <div className="glass-card rounded-2xl border border-border p-5 space-y-4" dir="rtl">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-lg flex items-center gap-2">
                    <AlertCircle size={20} className={anns.list.some(a => a.kind === "urgent" && !a.read_at) ? "text-rose-500" : "text-amber-400"} />
                    يحتاج انتباهك الآن
                </h2>
                <div className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground tabular-nums">
                        {total > 0 && <><bdi dir="ltr">{enNum(total)}</bdi> {total === 1 ? "إجراء" : "إجراءات"}</>}
                        {total > 0 && unread > 0 && " · "}
                        {unread > 0 && <><bdi dir="ltr">{enNum(unread)}</bdi> تبليغ ما مقروء</>}
                    </span>
                    {newButton}
                </div>
            </div>
            <AnnouncementList list={anns.list} onChanged={anns.reload} />
            {items.length > 0 && <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {items.map((it, i) => (
                    <Link key={i} href={it.href} className={`flex items-center gap-3 p-3 rounded-xl border transition-colors ${it.tone}`}>
                        <span className="shrink-0">{it.icon}</span>
                        <span className="flex-1 font-bold text-sm">{it.title}</span>
                        {!it.countInTitle && <span className="font-bold text-xl tabular-nums shrink-0"><bdi dir="ltr">{enNum(it.count)}</bdi></span>}
                        <ArrowLeft size={16} className="opacity-60 shrink-0" />
                    </Link>
                ))}
            </div>}
            {dialog}
        </div>
    );
}
