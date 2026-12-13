// «التبليغات» (20261242): types, labels and calls. Owner/Admin write through announcement_create /
// announcement_archive; everyone reads what is meant for them through my_announcements.
import { enNum, fromInput, rpc, toInput } from "@/lib/attendance";

export type AnnKind = "urgent" | "package" | "product" | "general";
export type AnnAudience = "all" | "branch" | "role" | "employee";
export type Announcement = {
    id: string; kind: AnnKind; title: string; body: string | null;
    audience: AnnAudience; audience_value: string | null; audience_label: string;
    starts_at: string; ends_at: string | null; created_at: string; archived_at: string | null; active: boolean;
    target_service_key: string | null; target_inventory_id: string | null; target_name: string | null;
    target_qty: number | null; progress: number | null; created_by: string | null;
    /** my_announcements */
    read_at?: string | null;
    /** announcements_list */
    audience_count?: number; read_count?: number;
};
export type Reader = { employee_id: string; name: string; role: string; branch: string | null; read_at: string | null };

export const KIND: Record<AnnKind, { label: string; tone: string; dot: string }> = {
    urgent: { label: "عاجل", tone: "text-rose-500 bg-rose-500/10 border-rose-500/40", dot: "bg-rose-500" },
    package: { label: "باقة", tone: "text-violet-500 bg-violet-500/10 border-violet-500/30", dot: "bg-violet-500" },
    product: { label: "منتج", tone: "text-cyan-500 bg-cyan-500/10 border-cyan-500/30", dot: "bg-cyan-500" },
    general: { label: "عام", tone: "text-slate-500 bg-muted/40 border-border", dot: "bg-slate-400" },
};
export const AUDIENCE: Record<AnnAudience, string> = { all: "الكل", branch: "فرع", role: "دور", employee: "موظف" };
export const ROLES: { key: string; label: string }[] = [
    { key: "Receptionist", label: "الاستقبال" }, { key: "Supervisor", label: "المشرفين" },
    { key: "Technician", label: "الفنيين" }, { key: "BranchManager", label: "مدراء الفروع" },
];

/** «13/12 14:30» in Baghdad time. */
export const whenText = (iso: string | null | undefined) => {
    if (!iso) return "";
    const v = toInput(iso); // YYYY-MM-DDTHH:mm, Baghdad
    const [d, t] = v.split("T"); const [, m, day] = d.split("-").map(Number);
    return `${day}/${m} ${t}`;
};
export const periodText = (a: Pick<Announcement, "starts_at" | "ends_at">) =>
    a.ends_at ? `من ${whenText(a.starts_at)} إلى ${whenText(a.ends_at)}` : `من ${whenText(a.starts_at)}، بدون نهاية`;
export const progressText = (a: Pick<Announcement, "progress" | "target_qty">) => `${enNum(Number(a.progress || 0))} من ${enNum(Number(a.target_qty || 0))}`;
export const progressPct = (a: Pick<Announcement, "progress" | "target_qty">) =>
    a.target_qty ? Math.min(100, (Number(a.progress || 0) / Number(a.target_qty)) * 100) : 0;

export type AnnDraft = {
    kind: AnnKind; title: string; body: string; audience: AnnAudience; audience_value: string;
    starts: string; ends: string; target: "" | "service" | "product"; service_key: string; inventory_id: string; qty: string;
};
export const emptyDraft = (): AnnDraft => ({
    kind: "general", title: "", body: "", audience: "all", audience_value: "",
    starts: toInput(new Date().toISOString()), ends: "", target: "", service_key: "", inventory_id: "", qty: "",
});
export const createAnnouncement = (d: AnnDraft) => rpc("announcement_create", {
    p_kind: d.kind, p_title: d.title.trim(), p_body: d.body.trim() || null,
    p_audience: d.audience, p_audience_value: d.audience === "all" ? null : d.audience_value || null,
    p_starts_at: fromInput(d.starts) || new Date().toISOString(), p_ends_at: fromInput(d.ends),
    p_target_service_key: d.target === "service" ? d.service_key || null : null,
    p_target_inventory_id: d.target === "product" ? d.inventory_id || null : null,
    p_target_qty: d.target ? Number(d.qty) || null : null,
});
