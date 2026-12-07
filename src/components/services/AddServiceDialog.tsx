"use client";

// «إضافة خدمة» on the work-order page: the branch's reception services first (for example «فلتر
// الهواء»); once one is picked, the same fields as reception (the material from the branch stock,
// its packaging, the price, the count, notes), or «خدمة مخصصة» for one not on the list.
// «إضافة» updates the order at once: the service goes into selected_services exactly as reception
// saves it (so its stock is deducted on finish), marked addedDuringWork with the time; total_price and
// estimated_duration grow by it; the order's history gets a «خدمة إضافية» row. An accounted invoice
// is refused, as before.
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Loader2, Plus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Modal } from "@/components/shared/Modal";
import { showError, showSuccess } from "@/lib/alerts";
import { withCommas, digitsOnly } from "@/lib/format";
import { syncOrderToGoogleSheets } from "@/lib/googleSheetsSync";
import { useBranchStock } from "@/app/reception/components/serviceStock";
import ServiceDetailEditor from "@/components/services/ServiceDetailEditor";
import { applyServiceDetail, servicesForBranch, SERVICE_ESTIMATED_MINUTES, MULTI_PRODUCT_KEYS, type BranchService, type ServiceEntry } from "@/lib/workOrderServices";

// The checks of the old floor catalog, kept as quick picks of «خدمة مخصصة».
const CHECKS = [
    { name: "فحص كمبيوتر (OBD Scan)", price: 20000, minutes: 30 },
    { name: "فحص الفرامل (Brake Check)", price: 10000, minutes: 30 },
    { name: "فحص السوائل (Fluid Check)", price: 5000, minutes: 30 },
    { name: "فحص عام شامل (General Inspection)", price: 35000, minutes: 30 },
];

const emptyEntry = (): ServiceEntry => ({ status: "يحتاج تغيير", details: {}, price: "" });
const field = "w-full bg-card border border-border rounded-xl p-2.5 text-sm text-foreground focus:border-blue-500 focus:outline-none";

export default function AddServiceDialog({ open, onClose, reportId, branchId, branchName, onAdded }: {
    open: boolean;
    onClose: () => void;
    reportId: string;
    branchId: string | null | undefined;
    branchName: string | null | undefined;
    onAdded?: () => void;
}) {
    const list = useMemo(() => servicesForBranch(branchName), [branchName]);
    const branchStock = useBranchStock(open ? branchId || "" : "");
    const [picked, setPicked] = useState<BranchService | "custom" | null>(null);
    const [entry, setEntry] = useState<ServiceEntry>(emptyEntry());
    const [custom, setCustom] = useState({ name: "", price: "", minutes: "30", notes: "" });
    const [saving, setSaving] = useState(false);

    useEffect(() => { if (open) { setPicked(null); setEntry(emptyEntry()); setCustom({ name: "", price: "", minutes: "30", notes: "" }); } }, [open]);

    const pick = (svc: BranchService | "custom") => { setPicked(svc); setEntry(emptyEntry()); };

    const add = async () => {
        if (!picked) return;
        const isCustom = picked === "custom";
        if (isCustom && !custom.name.trim()) { showError("تنبيه", "اكتب اسم الخدمة."); return; }
        if (!isCustom && !(Number(entry.price) > 0) && !Object.values(entry.details).some(v => String(v ?? "").trim())) {
            showError("تنبيه", "اكتب المادة أو السعر قبل الإضافة."); return;
        }
        setSaving(true);
        // The freshest row, so a stale page (or another device's edit) never loses a service.
        const { data: fresh, error: freshErr } = await supabase.from("inspection_reports")
            .select("selected_services, estimated_duration, total_price").eq("id", reportId).single();
        if (freshErr || !fresh) { setSaving(false); showError("خطأ", "تعذّر قراءة بيانات الفاتورة الحالية — لم تُضف الخدمة. حاول مجدداً."); return; }
        const base: any[] = Array.isArray(fresh.selected_services) ? [...(fresh.selected_services as any[])] : [];
        // Money freeze: an accounted invoice is never changed from here («إرجاع للعمل» reopens it).
        if (base[0]?.pricing?.accounted === true) {
            setSaving(false);
            showError("الفاتورة محاسَبة ومغلقة", "لا يمكن إضافة خدمة لفاتورة تمت محاسبتها. اضغط «إرجاع للعمل» أولاً ثم أضف الخدمة.");
            return;
        }
        const addedAt = new Date().toISOString();
        let price = 0, minutes = 30, ref = "", label = "";
        if (isCustom) {
            price = parseInt(digitsOnly(custom.price)) || 0;
            minutes = parseInt(custom.minutes) || 30;
            ref = label = custom.name.trim();
            base.push({ name: ref, category: "خدمة مخصصة", estimatedMinutes: minutes, price, details: custom.notes.trim(), addedDuringWork: true, addedAt });
        } else {
            const svc = picked;
            const first = { ...(base[0] || { is_paper_v2_format: true, services: {} }) };
            const services = { ...(first.services || {}) };
            const prev = services[svc.key];
            // One line per service, as reception keeps it: a service already on the order is not overwritten.
            if (prev && (prev.status === "يحتاج تغيير" || (parseFloat(prev.price) || 0) > 0)) {
                setSaving(false);
                showError("الخدمة موجودة مسبقاً", `«${svc.label}» مسجلة على الأمر. أضفها كـ«خدمة مخصصة» لتظهر كسطر مستقل.`);
                return;
            }
            services[svc.key] = { ...entry, status: "يحتاج تغيير", addedDuringWork: true, addedAt };
            first.services = services;
            if (base.length > 0) base[0] = first; else base.push(first);
            price = parseFloat(entry.price) || 0;
            minutes = SERVICE_ESTIMATED_MINUTES[svc.key] || 30;
            ref = svc.key;
            label = svc.label;
        }
        const { error } = await supabase.from("inspection_reports").update({
            selected_services: base,
            estimated_duration: (Number(fresh.estimated_duration) || 0) + minutes,
            total_price: (Number(fresh.total_price) || 0) + price,
        } as any).eq("id", reportId);
        if (error) { setSaving(false); showError("تعذّر إضافة الخدمة", error.message || "حدث خطأ."); return; }
        const { error: logErr } = await (supabase as any).rpc("wo_log_added_service", { p_report_id: reportId, p_ref: ref, p_label: label });
        if (logErr) console.warn("wo_log_added_service:", logErr.message);
        setSaving(false);
        onClose();
        showSuccess("تمت الإضافة", `«${label}» انضافت للأمر.`);
        syncOrderToGoogleSheets(reportId);
        onAdded?.();
    };

    const sections = Array.from(new Set(list.map(s => s.section || "")));
    const svc = picked && picked !== "custom" ? picked : null;

    return (
        <Modal isOpen={open} onClose={() => !saving && onClose()} title="إضافة خدمة" size="lg">
            <div className="space-y-4 text-right" dir="rtl">
                {!picked ? (
                    <>
                        {sections.map(sec => (
                            <div key={sec} className="space-y-2">
                                {sec && <h4 className="text-xs font-bold text-rose-400">{sec}</h4>}
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                                    {list.filter(s => (s.section || "") === sec).map(s => (
                                        <button key={s.key} type="button" onClick={() => pick(s)}
                                            className="p-2.5 rounded-xl border border-border bg-muted/40 hover:border-blue-500/60 hover:bg-blue-500/10 text-sm font-bold text-foreground transition-colors text-right">
                                            {s.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ))}
                        <button type="button" onClick={() => pick("custom")}
                            className="w-full p-2.5 rounded-xl border border-dashed border-border hover:border-blue-500/60 text-sm font-bold text-blue-400 flex items-center justify-center gap-2">
                            <Plus size={16} /> خدمة مخصصة (مو بالقائمة)
                        </button>
                    </>
                ) : (
                    <>
                        <div className="flex items-center justify-between gap-2">
                            <h4 className="font-bold text-foreground">{svc ? svc.label : "خدمة مخصصة"}</h4>
                            <button type="button" onClick={() => setPicked(null)} className="text-xs font-bold text-muted-foreground hover:text-foreground flex items-center gap-1">
                                <ArrowRight size={14} /> كل الخدمات
                            </button>
                        </div>
                        {svc ? (
                            <>
                                <div className="flex flex-wrap gap-2 p-3 rounded-xl border border-border bg-background/40">
                                    <ServiceDetailEditor svc={svc} entry={entry} branchStock={branchStock} multi={svc.multi}
                                        rowLabel={svc.key === "tires" ? "اسم الإطار" : "اسم المادة"}
                                        onDetail={(f, v) => setEntry(prev => applyServiceDetail(prev, f, v, MULTI_PRODUCT_KEYS.includes(svc.key)))}
                                        onEntry={update => setEntry(prev => update(prev))} />
                                </div>
                                {!branchStock.loaded && <p className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> جاري تحميل مخزن الفرع…</p>}
                                <label className="block text-sm font-bold text-muted-foreground">سعر الخدمة (د.ع)
                                    <input type="text" inputMode="numeric" dir="ltr" value={withCommas(entry.price)} onChange={e => setEntry(prev => ({ ...prev, price: digitsOnly(e.target.value) }))} className={`${field} mt-2 text-left`} placeholder="0" />
                                </label>
                            </>
                        ) : (
                            <div className="space-y-3">
                                <div className="flex flex-wrap gap-2">
                                    {CHECKS.map(c => (
                                        <button key={c.name} type="button" onClick={() => setCustom({ name: c.name, price: String(c.price), minutes: String(c.minutes), notes: "" })}
                                            className="px-3 py-1.5 rounded-lg border border-border text-xs font-bold text-muted-foreground hover:border-blue-500/60 hover:text-blue-400">
                                            {c.name}
                                        </button>
                                    ))}
                                </div>
                                <label className="block text-sm font-bold text-muted-foreground">اسم الخدمة
                                    <input value={custom.name} onChange={e => setCustom(c => ({ ...c, name: e.target.value }))} className={`${field} mt-2`} placeholder="اكتب اسم الخدمة..." />
                                </label>
                                <div className="grid grid-cols-2 gap-3">
                                    <label className="block text-sm font-bold text-muted-foreground">السعر (د.ع)
                                        <input type="text" inputMode="numeric" dir="ltr" value={withCommas(custom.price)} onChange={e => setCustom(c => ({ ...c, price: digitsOnly(e.target.value) }))} className={`${field} mt-2 text-left`} placeholder="0" />
                                    </label>
                                    <label className="block text-sm font-bold text-muted-foreground">الوقت (دقيقة)
                                        <input type="text" inputMode="numeric" dir="ltr" value={custom.minutes} onChange={e => setCustom(c => ({ ...c, minutes: e.target.value.replace(/[^\d]/g, "") }))} className={`${field} mt-2 text-left`} />
                                    </label>
                                </div>
                                <label className="block text-sm font-bold text-muted-foreground">ملاحظات
                                    <input value={custom.notes} onChange={e => setCustom(c => ({ ...c, notes: e.target.value }))} className={`${field} mt-2`} />
                                </label>
                            </div>
                        )}
                        <button type="button" onClick={add} disabled={saving} className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                            {saving ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />} إضافة
                        </button>
                    </>
                )}
            </div>
        </Modal>
    );
}
