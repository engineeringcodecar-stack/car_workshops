"use client";

// «التبليغات» (Owner/Admin): every announcement with who it is for, its window, how many read it out
// of how many it is for, the sales goal's progress, «مين ما قرا» (announcement_readers) and «أرشفة».
// «تبليغ جديد» opens the same dialog as the home page's card. Everything goes through the functions.
import { useCallback, useEffect, useState } from "react";
import { Archive, ChevronDown, ChevronUp, Loader2, Megaphone, RefreshCw, Target, Users } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import { showConfirm, showError, showSuccess } from "@/lib/alerts";
import { attendanceMissing, dbMessage, enNum, rpc } from "@/lib/attendance";
import { KIND, periodText, progressPct, progressText, whenText, type Announcement, type Reader } from "@/lib/announcements";
import AnnouncementDialog from "@/components/announcements/AnnouncementDialog";

const ROLE_AR: Record<string, string> = { Owner: "المالك", Admin: "المدير", BranchManager: "مدير فرع", Receptionist: "استقبال", Supervisor: "مشرف", Technician: "فني" };

export default function AnnouncementsPage() {
    const { employeeRole, loading: authLoading } = useAuth();
    const isManager = employeeRole === "Owner" || employeeRole === "Admin";
    const [list, setList] = useState<Announcement[]>([]);
    const [archived, setArchived] = useState(false);
    const [loading, setLoading] = useState(true);
    const [missing, setMissing] = useState(false);
    const [creating, setCreating] = useState(false);
    const [open, setOpen] = useState<string | null>(null);
    const [readers, setReaders] = useState<Record<string, Reader[]>>({});

    const load = useCallback(async () => {
        setLoading(true);
        const r = await rpc("announcements_list", { p_include_archived: archived });
        setLoading(false);
        if (r.error) { if (attendanceMissing(r.error, r.status)) setMissing(true); else showError("تعذّر التحميل", dbMessage(r.error)); return; }
        setList((r.data || []) as Announcement[]);
        setReaders({});
    }, [archived]);
    useEffect(() => { if (isManager) load(); }, [isManager, load]); // eslint-disable-line react-hooks/set-state-in-effect -- loads data

    const toggle = async (id: string) => {
        if (open === id) { setOpen(null); return; }
        setOpen(id);
        if (readers[id]) return;
        const r = await rpc("announcement_readers", { p_id: id });
        if (r.error) { showError("تعذّر التحميل", dbMessage(r.error)); return; }
        setReaders(prev => ({ ...prev, [id]: (r.data || []) as Reader[] }));
    };
    const archive = async (a: Announcement) => {
        if (!(await showConfirm("أرشفة التبليغ", `«${a.title}» يختفي من عند الموظفين.`, "أرشفة"))) return;
        const { error } = await rpc("announcement_archive", { p_id: a.id });
        if (error) return showError("ما انأرشف", dbMessage(error));
        showSuccess("انأرشف", "التبليغ ما يطلع للموظفين بعد.");
        load();
    };

    if (authLoading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!isManager) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">هذي الصفحة للمالك والمدير بس.</div></div>;

    const active = list.filter(a => a.active).length;
    return <main className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl"><div className="max-w-4xl mx-auto space-y-5">
        <header className="glass-card p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center"><Megaphone size={28} /></div>
                <div><h1 className="text-2xl md:text-3xl font-bold font-display">التبليغات</h1>
                    <p className="text-muted-foreground text-sm">{missing ? "التبليغات مو مفعّلة على القاعدة بعد." : `${enNum(active)} فعّال · ${enNum(list.length)} بالقائمة`}</p></div>
            </div>
            {!missing && <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} className="w-4 h-4 accent-rose-500" />المؤرشفة</label>
                <button type="button" onClick={load} className="p-2.5 rounded-xl bg-muted border border-border" title="تحديث" aria-label="تحديث"><RefreshCw size={16} /></button>
                <button type="button" onClick={() => setCreating(true)} className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold flex items-center gap-2"><Megaphone size={16} /> تبليغ جديد</button>
            </div>}
        </header>

        {!missing && (loading ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-muted-foreground" /></div>
            : list.length === 0 ? <p className="glass-card p-6 rounded-2xl text-sm text-muted-foreground">ماكو تبليغات. اضغط «تبليغ جديد».</p>
            : <section className="space-y-3">{list.map(a => {
                const k = KIND[a.kind] || KIND.general, rs = readers[a.id], pct = progressPct(a);
                const state = a.archived_at ? { t: "مؤرشف", c: "text-muted-foreground border-border" } : a.active ? { t: "فعّال", c: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10" } : new Date(a.starts_at) > new Date() ? { t: "مجدول", c: "text-sky-500 border-sky-500/30 bg-sky-500/10" } : { t: "منتهي", c: "text-muted-foreground border-border" };
                return <article key={a.id} className={`glass-card p-4 rounded-2xl border space-y-3 ${a.kind === "urgent" && a.active ? "border-rose-500/40" : "border-border"}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${k.tone}`}>{k.label}</span>
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${state.c}`}>{state.t}</span>
                                <b className="text-foreground">{a.title}</b>
                            </div>
                            {a.body && <p className="text-sm text-foreground/90 whitespace-pre-line">{a.body}</p>}
                            <p className="text-xs text-muted-foreground tabular-nums">لـ {a.audience_label} · {periodText(a)}{a.created_by ? ` · ${a.created_by}` : ""}</p>
                        </div>
                        {!a.archived_at && <button type="button" onClick={() => archive(a)} className="px-3 py-1.5 rounded-lg text-xs font-bold border border-border bg-muted/40 flex items-center gap-1"><Archive size={13} /> أرشفة</button>}
                    </div>
                    {a.target_qty != null && <div className="space-y-1">
                        <div className="flex justify-between text-xs"><span className="flex items-center gap-1 font-bold"><Target size={13} />{a.target_name || "الهدف"}</span><span className="tabular-nums font-bold">{progressText(a)}</span></div>
                        <div className="h-2 rounded-full bg-muted overflow-hidden" dir="ltr"><div className={`h-full rounded-full ${pct >= 100 ? "bg-emerald-500" : "bg-cyan-500"}`} style={{ width: `${pct}%` }} /></div>
                    </div>}
                    <button type="button" onClick={() => toggle(a.id)} className="w-full flex items-center justify-between gap-2 p-2 rounded-xl bg-muted/30 text-sm">
                        <span className="flex items-center gap-2 font-bold"><Users size={15} />قرا <bdi dir="ltr" className="tabular-nums">{enNum(a.read_count || 0)} / {enNum(a.audience_count || 0)}</bdi></span>
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">مين ما قرا {open === a.id ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</span>
                    </button>
                    {open === a.id && (!rs ? <div className="flex justify-center py-3"><Loader2 className="animate-spin text-muted-foreground" size={18} /></div>
                        : rs.length === 0 ? <p className="text-xs text-muted-foreground">ماكو موظفين ضمن الجمهور.</p>
                        : <div className="divide-y divide-border rounded-xl border border-border">{rs.map(r => (
                            <div key={r.employee_id} className="p-2 flex items-center justify-between gap-2 text-sm">
                                <span><b>{r.name}</b> <span className="text-xs text-muted-foreground">{ROLE_AR[r.role] || r.role}{r.branch ? ` · ${r.branch}` : ""}</span></span>
                                {r.read_at ? <span className="text-xs text-emerald-500 font-bold tabular-nums">قرا {whenText(r.read_at)}</span> : <span className="text-xs text-rose-500 font-bold">ما قرا</span>}
                            </div>))}</div>)}
                </article>;
            })}</section>)}
        <AnnouncementDialog open={creating} onClose={() => setCreating(false)} onSaved={load} />
    </div></main>;
}
