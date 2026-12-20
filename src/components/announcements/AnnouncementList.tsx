"use client";

// The employee's active announcements, for the home page's «يحتاج انتباهك» card: urgent first in red,
// the text, «اطّلعت» (announcement_mark_read), and «X من Y» with a bar when it carries a sales goal.
// Read ones stay (dimmed) while they are active. Follows the announcements table in realtime, and
// `tick` (the card's inspection_reports realtime) refreshes the sales progress.
import { useCallback, useEffect, useState } from "react";
import { CheckCheck, Loader2, Megaphone, Target } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { attendanceMissing, dbMessage, rpc } from "@/lib/attendance";
import { showError } from "@/lib/alerts";
import { KIND, periodText, progressPct, progressText, type Announcement } from "@/lib/announcements";

export function useMyAnnouncements(enabled: boolean, tick: number) {
    const [list, setList] = useState<Announcement[]>([]);
    const [own, setOwn] = useState(0);
    const load = useCallback(async () => {
        const r = await rpc("my_announcements");
        if (r.error) { if (!attendanceMissing(r.error, r.status)) console.warn(dbMessage(r.error)); setList([]); return; }
        setList((r.data || []) as Announcement[]);
    }, []);
    useEffect(() => {
        if (!enabled) return;
        let t: ReturnType<typeof setTimeout> | null = null;
        const channel = supabase.channel("announcements_realtime")
            .on("postgres_changes", { event: "*", schema: "public", table: "announcements" }, () => {
                if (t) clearTimeout(t);
                t = setTimeout(() => setOwn(n => n + 1), 300);
            })
            .subscribe();
        // An announcement's window opens or closes with the clock, not with a row change.
        const every = setInterval(() => setOwn(n => n + 1), 60_000);
        return () => { if (t) clearTimeout(t); clearInterval(every); supabase.removeChannel(channel); };
    }, [enabled]);
    useEffect(() => { if (enabled) load(); }, [enabled, load, tick, own]); // eslint-disable-line react-hooks/set-state-in-effect -- loads on change
    return { list, reload: load };
}

export default function AnnouncementList({ list, onChanged }: { list: Announcement[]; onChanged: () => void }) {
    const [busy, setBusy] = useState<string | null>(null);
    const read = async (id: string) => {
        setBusy(id);
        const { error } = await rpc("announcement_mark_read", { p_id: id });
        setBusy(null);
        if (error) return showError("ما انسجل", dbMessage(error));
        onChanged();
    };
    if (list.length === 0) return null;
    return <div className="space-y-2">
        {list.map(a => {
            const k = KIND[a.kind] || KIND.general, unread = !a.read_at, urgent = a.kind === "urgent";
            const pct = progressPct(a);
            return <div key={a.id} className={`p-3 rounded-xl border ${urgent ? "border-rose-500/50 bg-rose-500/10" : "border-border bg-muted/20"} ${unread ? "" : "opacity-70"}`}>
                <div className="flex items-start gap-3">
                    <span className={`shrink-0 mt-0.5 ${urgent ? "text-rose-500" : "text-muted-foreground"}`}><Megaphone size={18} /></span>
                    <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${k.tone}`}>{k.label}</span>
                            <b className={`text-sm ${urgent ? "text-rose-500" : "text-foreground"}`}>{a.title}</b>
                            {unread && <span className="w-2 h-2 rounded-full bg-rose-500" aria-label="جديد" />}
                        </div>
                        {a.body && <p className="text-sm text-foreground/90 whitespace-pre-line">{a.body}</p>}
                        {a.target_qty != null && <div className="space-y-1 pt-1">
                            <div className="flex justify-between gap-2 text-xs"><span className="flex items-center gap-1 font-bold"><Target size={13} />{a.target_name || "الهدف"}</span>
                                <span className="tabular-nums font-bold">{progressText(a)}</span></div>
                            <div className="h-2 rounded-full bg-background/60 overflow-hidden" dir="ltr"><div className={`h-full rounded-full ${pct >= 100 ? "bg-emerald-500" : urgent ? "bg-rose-500" : "bg-cyan-500"}`} style={{ width: `${pct}%`, transition: "width .5s ease" }} /></div>
                        </div>}
                        <p className="text-[11px] text-muted-foreground tabular-nums">{periodText(a)}</p>
                    </div>
                    {unread ? <button type="button" onClick={() => read(a.id)} disabled={busy === a.id}
                        className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold text-white flex items-center gap-1 disabled:opacity-50 ${urgent ? "bg-rose-600 hover:bg-rose-500" : "bg-cyan-600 hover:bg-cyan-500"}`}>
                        {busy === a.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCheck size={13} />}اطّلعت</button>
                        : <span className="shrink-0 text-[11px] text-emerald-500 font-bold flex items-center gap-1"><CheckCheck size={13} />اطّلعت</span>}
                </div>
            </div>;
        })}
    </div>;
}
