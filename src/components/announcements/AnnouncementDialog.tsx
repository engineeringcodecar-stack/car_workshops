"use client";

// «تبليغ جديد» (Owner/Admin): kind, title, text, who it is for, from/to (Baghdad time) and an optional
// sales goal (a service, or a stock item, and the quantity). Saved through announcement_create.
import { useEffect, useState } from "react";
import { Loader2, Megaphone, Search } from "lucide-react";
import { Modal } from "@/components/shared/Modal";
import { supabase } from "@/lib/supabase";
import { showError, showSuccess } from "@/lib/alerts";
import { dbMessage } from "@/lib/attendance";
import { SERVICE_NAMES } from "@/components/services/RequestedServices";
import { AUDIENCE, createAnnouncement, emptyDraft, KIND, ROLES, type AnnAudience, type AnnDraft, type AnnKind } from "@/lib/announcements";

type Opt = { id: string; name: string };
const field = "w-full px-3 py-2 rounded-xl bg-background border border-border text-base sm:text-sm focus:outline-none focus:border-rose-500";
const label = "block text-xs font-bold text-muted-foreground mb-1";

export default function AnnouncementDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved?: () => void }) {
    const [d, setD] = useState<AnnDraft>(emptyDraft);
    const [busy, setBusy] = useState(false);
    const [branches, setBranches] = useState<Opt[]>([]);
    const [employees, setEmployees] = useState<Opt[]>([]);
    const [q, setQ] = useState("");
    const [items, setItems] = useState<Opt[]>([]);
    const [itemName, setItemName] = useState("");
    const set = (p: Partial<AnnDraft>) => setD(prev => ({ ...prev, ...p }));

    useEffect(() => {
        if (!open) return;
        (supabase as any).from("branches").select("id,name").order("name").then(({ data }: { data: Opt[] | null }) => setBranches(data || []));
        (supabase as any).from("employees").select("id,name").is("archived_at", null).order("name").limit(1000)
            .then(({ data }: { data: Opt[] | null }) => setEmployees(data || []));
    }, [open]);
    useEffect(() => {
        if (!open || d.target !== "product") return;
        const term = q.trim();
        const t = setTimeout(() => {
            let s = (supabase as any).from("inventory").select("id,name").order("name").limit(20);
            if (term) s = s.ilike("name", `%${term}%`);
            s.then(({ data }: { data: Opt[] | null }) => setItems(data || []));
        }, 250);
        return () => clearTimeout(t);
    }, [open, q, d.target]);

    const close = () => { setD(emptyDraft()); setQ(""); setItemName(""); onClose(); };
    const save = async () => {
        if (!d.title.trim()) return showError("ناقص", "اكتب عنوان التبليغ.");
        if (d.audience !== "all" && !d.audience_value) return showError("ناقص", "اختار لمين التبليغ.");
        if (d.ends && d.ends <= d.starts) return showError("التاريخ", "النهاية لازم بعد البداية.");
        if (d.target === "service" && !d.service_key) return showError("ناقص", "اختار الخدمة.");
        if (d.target === "product" && !d.inventory_id) return showError("ناقص", "اختار المنتج من المخزن.");
        if (d.target && !(Number(d.qty) > 0)) return showError("ناقص", "اكتب الكمية المطلوبة.");
        setBusy(true);
        const { error } = await createAnnouncement(d);
        setBusy(false);
        if (error) return showError("ما انحفظ", dbMessage(error));
        showSuccess("انرسل", "التبليغ وصل للموظفين المعنيين.");
        close(); onSaved?.();
    };

    const services = Object.entries(SERVICE_NAMES).sort((a, b) => a[1].localeCompare(b[1], "ar"));
    return (
        <Modal isOpen={open} onClose={close} title="تبليغ جديد" size="lg" footer={
            <div className="flex gap-2 justify-end">
                <button type="button" onClick={close} className="px-4 py-2 rounded-xl bg-muted border border-border text-sm font-bold">إلغاء</button>
                <button type="button" onClick={save} disabled={busy} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50">
                    {busy ? <Loader2 size={16} className="animate-spin" /> : <Megaphone size={16} />} إرسال</button>
            </div>}>
            <div className="space-y-4" dir="rtl">
                <div>
                    <span className={label}>النوع</span>
                    <div className="flex flex-wrap gap-2">
                        {(Object.keys(KIND) as AnnKind[]).map(k => (
                            <button key={k} type="button" onClick={() => set({ kind: k })}
                                className={`px-3 py-1.5 rounded-xl text-sm font-bold border ${d.kind === k ? KIND[k].tone : "bg-card border-border text-muted-foreground"}`}>{KIND[k].label}</button>
                        ))}
                    </div>
                </div>
                <div><label className={label} htmlFor="ann-title">العنوان</label>
                    <input id="ann-title" value={d.title} maxLength={200} onChange={e => set({ title: e.target.value })} className={field} /></div>
                <div><label className={label} htmlFor="ann-body">النص</label>
                    <textarea id="ann-body" value={d.body} rows={3} onChange={e => set({ body: e.target.value })} className={field} /></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div><label className={label} htmlFor="ann-aud">لمين</label>
                        <select id="ann-aud" value={d.audience} onChange={e => set({ audience: e.target.value as AnnAudience, audience_value: "" })} className={field}>
                            {(Object.keys(AUDIENCE) as AnnAudience[]).map(k => <option key={k} value={k}>{AUDIENCE[k]}</option>)}
                        </select></div>
                    {d.audience !== "all" && <div><label className={label} htmlFor="ann-aud-v">{AUDIENCE[d.audience]}</label>
                        <select id="ann-aud-v" value={d.audience_value} onChange={e => set({ audience_value: e.target.value })} className={field}>
                            <option value="">اختار…</option>
                            {(d.audience === "branch" ? branches : d.audience === "employee" ? employees : ROLES.map(r => ({ id: r.key, name: r.label })))
                                .map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select></div>}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div><label className={label} htmlFor="ann-from">من</label>
                        <input id="ann-from" type="datetime-local" dir="ltr" value={d.starts} onChange={e => set({ starts: e.target.value })} className={field} /></div>
                    <div><label className={label} htmlFor="ann-to">إلى (اختياري)</label>
                        <input id="ann-to" type="datetime-local" dir="ltr" value={d.ends} onChange={e => set({ ends: e.target.value })} className={field} /></div>
                </div>
                <div className="p-3 rounded-xl border border-border bg-muted/20 space-y-3">
                    <span className={label}>هدف بيع (اختياري)</span>
                    <div className="flex flex-wrap gap-2">
                        {([["", "بدون"], ["service", "خدمة"], ["product", "منتج من المخزن"]] as const).map(([k, l]) => (
                            <button key={k} type="button" onClick={() => set({ target: k, service_key: "", inventory_id: "" })}
                                className={`px-3 py-1.5 rounded-xl text-sm font-bold border ${d.target === k ? "bg-rose-600 text-white border-rose-600" : "bg-card border-border text-muted-foreground"}`}>{l}</button>
                        ))}
                    </div>
                    {d.target === "service" && <select aria-label="الخدمة" value={d.service_key} onChange={e => set({ service_key: e.target.value })} className={field}>
                        <option value="">اختار الخدمة…</option>
                        {services.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                    </select>}
                    {d.target === "product" && <div className="space-y-2">
                        {d.inventory_id
                            ? <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-card border border-border text-sm"><b>{itemName}</b>
                                <button type="button" onClick={() => set({ inventory_id: "" })} className="text-xs text-rose-500 font-bold">تغيير</button></div>
                            : <>
                                <div className="relative"><Search size={15} className="absolute top-1/2 -translate-y-1/2 right-3 text-muted-foreground" />
                                    <input aria-label="بحث بالمخزن" placeholder="ابحث بالمخزن…" value={q} onChange={e => setQ(e.target.value)} className={`${field} pr-9`} /></div>
                                <div className="max-h-40 overflow-y-auto rounded-xl border border-border divide-y divide-border">
                                    {items.length === 0 ? <p className="p-2 text-xs text-muted-foreground">ماكو نتائج.</p>
                                        : items.map(i => <button key={i.id} type="button" onClick={() => { set({ inventory_id: i.id }); setItemName(i.name); }}
                                            className="w-full text-right p-2 text-sm hover:bg-muted/40">{i.name}</button>)}
                                </div>
                            </>}
                    </div>}
                    {d.target && <div><label className={label} htmlFor="ann-qty">الكمية المطلوبة</label>
                        <input id="ann-qty" inputMode="numeric" dir="ltr" value={d.qty} onChange={e => set({ qty: e.target.value.replace(/[^\d.]/g, "") })} className={field.replace("w-full", "w-32")} /></div>}
                </div>
            </div>
        </Modal>
    );
}
