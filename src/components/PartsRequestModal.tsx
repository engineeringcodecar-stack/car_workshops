"use client";

// «تسجيل احتياج» / «طلب جديد»: records a part a customer wants that the branch does not have.
// Opened from the parts sale screen (customer already filled in) and from طلبات قطع الغيار.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { showError, showSuccess } from "@/lib/alerts";
import { phoneProblem, normalizeIraqiPhone } from "@/lib/validate";
import { PRIORITIES, type Priority } from "@/lib/partsRequests";
import { X, Loader2, Search, PackageCheck, Zap, BarChart3, Clock, FilePlus2 } from "lucide-react";

export type StockHit = { id: string; name: string; item_code: string | null; quantity: number };

export const cleanSearch = (s: string) => s.replace(/[%,()\\*]/g, " ").trim();

/** Stock items of a branch whose name or code contains the text (at most 8). */
export async function searchStock(branchId: string, text: string): Promise<StockHit[]> {
    const t = cleanSearch(text);
    if (t.length < 2 || !branchId) return [];
    const { data } = await supabase.from("inventory").select("id, name, item_code, quantity")
        .eq("branch_id", branchId).or(`name.ilike.%${t}%,item_code.ilike.%${t}%`).order("name").limit(8);
    return (data || []) as StockHit[];
}

const PRIORITY_STYLE: Record<Priority, { icon: React.ReactNode; on: string }> = {
    "عاجل": { icon: <Zap size={15} />, on: "bg-rose-500/15 border-rose-500/60 text-rose-400" },
    "متوسط": { icon: <BarChart3 size={15} />, on: "bg-amber-500/15 border-amber-500/60 text-amber-400" },
    "مؤجل": { icon: <Clock size={15} />, on: "bg-zinc-500/20 border-zinc-400/60 text-zinc-300" },
};

export type RequestDraft = {
    part_name?: string; part_number?: string; inventory_id?: string | null; quantity?: number;
    customer_name?: string; customer_phone?: string; car?: string; source_report_id?: string | null;
};

export default function PartsRequestModal({ branchId, initial, onClose, onSaved }: {
    branchId: string;
    initial?: RequestDraft;
    onClose: () => void;
    onSaved?: () => void;
}) {
    const [partName, setPartName] = useState(initial?.part_name || "");
    const [partNumber, setPartNumber] = useState(initial?.part_number || "");
    const [inventoryId, setInventoryId] = useState<string | null>(initial?.inventory_id || null);
    const [qty, setQty] = useState(String(initial?.quantity || 1));
    const [priority, setPriority] = useState<Priority>("متوسط");
    const [customerName, setCustomerName] = useState(initial?.customer_name || "");
    const [customerPhone, setCustomerPhone] = useState(initial?.customer_phone || "");
    const [car, setCar] = useState(initial?.car || "");
    const [note, setNote] = useState("");
    const [hits, setHits] = useState<StockHit[]>([]);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    // Suggest matching stock items so a request is tied to the item (its availability then updates by itself).
    useEffect(() => {
        if (inventoryId) return;
        let cancelled = false;
        const t = setTimeout(() => { searchStock(branchId, partName).then(h => { if (!cancelled) setHits(h); }); }, 300);
        return () => { cancelled = true; clearTimeout(t); };
    }, [partName, branchId, inventoryId]);

    const save = async () => {
        if (!partName.trim()) { showError("تنبيه", "اكتب اسم القطعة المطلوبة."); return; }
        const n = Number(qty);
        if (!Number.isFinite(n) || n <= 0 || n > 10000) { showError("تنبيه", "الكمية يجب أن تكون رقماً أكبر من صفر."); return; }
        if (customerPhone.trim()) {
            const issue = phoneProblem(customerPhone);
            if (issue) { showError("رقم الهاتف غير صحيح", issue); return; }
        }
        setSaving(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parts_requests is newer than the generated types
        const { error } = await (supabase as any).from("parts_requests").insert({
            branch_id: branchId, part_name: partName.trim(), part_number: partNumber.trim() || null, inventory_id: inventoryId,
            quantity: n, priority, customer_name: customerName.trim() || null,
            customer_phone: customerPhone.trim() ? normalizeIraqiPhone(customerPhone) : null,
            car: car.trim() || null, note: note.trim() || null, source_report_id: initial?.source_report_id || null,
        });
        setSaving(false);
        if (error) { showError("تعذّر تسجيل الطلب", error.message); return; }
        showSuccess("تم تسجيل الاحتياج", "سيظهر في طلبات قطع الغيار للمتابعة.");
        onSaved?.();
        onClose();
    };

    return (
        <div className="fixed inset-0 z-[200] bg-black/70 backdrop-blur-sm flex items-center justify-center p-3" dir="rtl" onClick={onClose}>
            <div className="bg-background border border-border rounded-3xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-5 space-y-4" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between">
                    <h2 className="text-lg font-bold flex items-center gap-2"><FilePlus2 className="text-rose-500" size={20} /> تسجيل احتياج قطعة</h2>
                    <button onClick={onClose} aria-label="إغلاق" className="p-2 rounded-xl bg-muted hover:bg-rose-500 hover:text-white border border-border"><X size={18} /></button>
                </div>

                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">القطعة المطلوبة <span className="text-rose-500">*</span></label>
                    <div className="relative">
                        <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                        <input value={partName} onChange={e => { setPartName(e.target.value); setInventoryId(null); }} placeholder="مثال: ديسكات أمامية - كامري 2018" className="input-field" style={{ paddingRight: "2.25rem" }} />
                    </div>
                    {inventoryId ? (
                        <p className="text-xs text-emerald-400 flex items-center gap-1.5"><PackageCheck size={14} /> مرتبطة بالمخزن — يتحدث توفرها تلقائياً.
                            <button type="button" onClick={() => setInventoryId(null)} className="underline text-muted-foreground">فك الربط</button></p>
                    ) : hits.length > 0 && (
                        <div className="rounded-xl border border-border bg-card divide-y divide-border/60 max-h-44 overflow-y-auto">
                            {hits.map(h => (
                                <button key={h.id} type="button" onClick={() => { setInventoryId(h.id); setPartName(h.name); setPartNumber(h.item_code || ""); setHits([]); }}
                                    className="w-full text-right px-3 py-2 text-sm hover:bg-muted flex items-center justify-between gap-3">
                                    <span className="truncate">{h.name}{h.item_code ? <span className="text-xs text-muted-foreground"> — {h.item_code}</span> : null}</span>
                                    <span className={`text-xs shrink-0 ${Number(h.quantity) > 0 ? "text-emerald-400" : "text-amber-400"}`}>المتاح {Number(h.quantity || 0).toLocaleString("en-US")}</span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                        <label className="text-sm font-medium text-muted-foreground">رقم القطعة</label>
                        <input value={partNumber} onChange={e => setPartNumber(e.target.value)} dir="ltr" placeholder="SP-100245" className="input-field text-right" />
                    </div>
                    <div className="space-y-1.5">
                        <label className="text-sm font-medium text-muted-foreground">الكمية</label>
                        <input value={qty} onChange={e => setQty(e.target.value.replace(/[^\d]/g, ""))} inputMode="numeric" dir="ltr" className="input-field text-center font-bold" />
                    </div>
                </div>

                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">الأولوية</label>
                    <div className="grid grid-cols-3 gap-2">
                        {PRIORITIES.map(p => (
                            <button key={p} type="button" onClick={() => setPriority(p)}
                                className={`py-2 rounded-xl border text-sm font-bold flex items-center justify-center gap-1.5 transition-colors ${priority === p ? PRIORITY_STYLE[p].on : "bg-card border-border text-muted-foreground hover:border-rose-500/40"}`}>
                                {PRIORITY_STYLE[p].icon} {p}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                        <label className="text-sm font-medium text-muted-foreground">اسم الزبون</label>
                        <input value={customerName} onChange={e => setCustomerName(e.target.value)} className="input-field" />
                    </div>
                    <div className="space-y-1.5">
                        <label className="text-sm font-medium text-muted-foreground">رقم الهاتف</label>
                        <input value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} inputMode="tel" dir="ltr" placeholder="07XXXXXXXXX" className="input-field text-right" />
                    </div>
                </div>
                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">السيارة</label>
                    <input value={car} onChange={e => setCar(e.target.value)} placeholder="كامري 2018" className="input-field" />
                </div>
                <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">ملاحظة</label>
                    <input value={note} onChange={e => setNote(e.target.value)} placeholder="اختياري" className="input-field" />
                </div>

                <button onClick={save} disabled={saving} className="w-full py-3 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                    {saving ? <Loader2 className="animate-spin" size={18} /> : <FilePlus2 size={18} />} تسجيل الاحتياج
                </button>
            </div>
        </div>
    );
}
