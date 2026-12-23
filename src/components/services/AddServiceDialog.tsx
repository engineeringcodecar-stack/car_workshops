"use client";

// «إضافة خدمة» on the work-order page: the branch's reception services first (for example «فلتر
// الهواء»); once one is picked, the same fields as reception (the material from the branch stock,
// its packaging, the price, the count, notes), or «خدمة أو مادة من المخزن»: labour, a check or a
// material picked from the branch stock, kept as an extra stock line (a service's price can be changed).
// «إضافة» updates the order at once: the service goes into selected_services exactly as reception
// saves it (so its stock is deducted on finish), marked addedDuringWork with the time; total_price and
// estimated_duration grow by it; the order's history gets a «خدمة إضافية» row. An accounted invoice
// is refused, as before.
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Loader2, Plus, Search } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Modal } from "@/components/shared/Modal";
import { showError, showSuccess, showWarning } from "@/lib/alerts";
import { withCommas, withCommasDecimal, digitsOnly, decimalsOnly } from "@/lib/format";
import { syncOrderToGoogleSheets } from "@/lib/googleSheetsSync";
import { useBranchStock, typedMaterialProblem } from "@/app/reception/components/serviceStock";
import { ExtraLinePicker, isServiceLine, repriceServiceLine, stockLineOf, type StockLine } from "@/app/reception/components/StockMaterials";
import ServiceDetailEditor from "@/components/services/ServiceDetailEditor";
import { applyServiceDetail, servicesForBranch, SERVICE_ESTIMATED_MINUTES, MULTI_PRODUCT_KEYS, type BranchService, type ServiceEntry } from "@/lib/workOrderServices";

/** The database's own words: message, code, details and the HTTP status (0 = network or timeout). */
const errText = (e: { message?: string; code?: string; details?: string | null; hint?: string | null } | null, status?: number) =>
    [e?.message || "خطأ غير معروف", e?.code && `[${e.code}]`, e?.details, e?.hint, `HTTP ${status ?? "?"}`].filter(Boolean).join(" — ");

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
    const [custom, setCustom] = useState({ name: "", minutes: "30", notes: "" });
    const [line, setLine] = useState<StockLine | null>(null);
    const [saving, setSaving] = useState(false);
    const [query, setQuery] = useState("");

    useEffect(() => { if (open) { setPicked(null); setLine(null); setEntry(emptyEntry()); setCustom({ name: "", minutes: "30", notes: "" }); setQuery(""); } }, [open]);

    const pick = (svc: BranchService | "custom") => { setPicked(svc); setLine(null); setEntry(emptyEntry()); };

    const add = async () => {
        if (!picked) return;
        const isCustom = picked === "custom";
        if (isCustom && !line) { showError("اختر من المخزن", "اختر الخدمة أو المادة من القائمة. إذا ما تطلع، لازم تنضاف لمخزن الفرع أول (الأجور تنضاف كمادة خدمية)."); return; }
        if (isCustom && !(parseFloat(line!.qty) > 0)) { showError("تنبيه", "اكتب الكمية."); return; }
        if (isCustom && !(Number(line!.price) > 0)) { showError("تنبيه", "اكتب السعر."); return; }
        if (!isCustom && !(Number(entry.price) > 0) && !Object.values(entry.details).some(v => String(v ?? "").trim())) {
            showError("تنبيه", "اكتب المادة أو السعر قبل الإضافة."); return;
        }
        // Materials come from the branch stock only.
        const typed = isCustom ? null : typedMaterialProblem({ [picked.key]: entry }, []);
        if (typed) { showError("اختر المادة من المخزن", typed); return; }
        setSaving(true);
        // The freshest row, so a stale page (or another device's edit) never loses a service.
        // maybeSingle, so «no row» (deleted, or hidden from this account) is told apart from an error.
        // A network failure or the 10s client timeout (status 0) is retried once.
        const readFresh = () => supabase.from("inspection_reports")
            .select("selected_services, estimated_duration, total_price").eq("id", reportId).maybeSingle();
        let read = await readFresh();
        if (read.error && read.status === 0) read = await readFresh();
        const { data: fresh, error: freshErr, status: freshStatus } = read;
        if (freshErr || !fresh) {
            setSaving(false);
            const why = freshErr ? errText(freshErr, freshStatus) : `الأمر غير موجود أو مو ظاهر لحسابك (HTTP ${freshStatus}، 0 صفوف)`;
            console.error("AddServiceDialog: reading the order failed", { reportId, status: freshStatus, error: freshErr, data: fresh });
            showError("تعذّر قراءة الأمر — لم تُضف الخدمة", why);
            return;
        }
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
            // An extra line of the order itself (customServices), so the database links it to the stock.
            const first = { ...(base[0] || { is_paper_v2_format: true, services: {} }) };
            first.customServices = [...(Array.isArray(first.customServices) ? first.customServices : []), { ...line!, notes: custom.notes.trim(), addedDuringWork: true, addedAt }];
            if (base.length > 0) base[0] = first; else base.push(first);
            price = parseFloat(line!.price) || 0;
            minutes = parseInt(custom.minutes) || 0;
            ref = label = line!.label;
        } else {
            const svc = picked;
            const first = { ...(base[0] || { is_paper_v2_format: true, services: {} }) };
            const services = { ...(first.services || {}) };
            const prev = services[svc.key];
            // One line per service, as reception keeps it: a service already on the order is not overwritten.
            if (prev && (prev.status === "يحتاج تغيير" || (parseFloat(prev.price) || 0) > 0)) {
                setSaving(false);
                showError("الخدمة موجودة مسبقاً", `«${svc.label}» مسجلة على الأمر. أضف الزيادة من «خدمة أو مادة من المخزن».`);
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
        // .select("id"): an update the database silently skipped (0 rows) is reported, not taken as saved.
        const { data: updated, error, status } = await supabase.from("inspection_reports").update({
            selected_services: base,
            estimated_duration: (Number(fresh.estimated_duration) || 0) + minutes,
            total_price: (Number(fresh.total_price) || 0) + price,
        } as any).eq("id", reportId).select("id");
        if (error || !updated?.length) {
            setSaving(false);
            const why = error ? errText(error, status) : `ما تحدّث أي صف (HTTP ${status}، 0 صفوف): حسابك ما يكدر يعدّل هذا الأمر`;
            console.error("AddServiceDialog: saving the service failed", { reportId, status, error, updated });
            showError("تعذّر إضافة الخدمة", why);
            return;
        }
        // The history row is a bonus: the service is already saved, so a failure here only warns
        // (for example before 20261234_work_order_workflow_fix2_service_event.sql is applied).
        const { error: logErr, status: logStatus } = await (supabase as any).rpc("wo_log_added_service", { p_report_id: reportId, p_ref: ref, p_label: label });
        setSaving(false);
        onClose();
        if (logErr) {
            console.warn("AddServiceDialog: wo_log_added_service failed", { reportId, ref, status: logStatus, error: logErr });
            showWarning("انضافت الخدمة، بس ما انسجلت بسجل الأمر", errText(logErr, logStatus));
        } else {
            showSuccess("تمت الإضافة", `«${label}» انضافت للأمر.`);
        }
        syncOrderToGoogleSheets(reportId);
        onAdded?.();
    };

    const q = query.trim();
    const shown = q ? list.filter(s => s.label.includes(q) || (s.section || "").includes(q)) : list;
    const sections = Array.from(new Set(shown.map(s => s.section || "")));
    const svc = picked && picked !== "custom" ? picked : null;

    return (
        <Modal isOpen={open} onClose={() => !saving && onClose()} title="إضافة خدمة" size="lg"
            footer={picked && (
                <button type="button" onClick={add} disabled={saving} className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                    {saving ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />} إضافة
                </button>
            )}>
            <div className="space-y-4 text-right" dir="rtl">
                {!picked ? (
                    <>
                        <div className="relative">
                            <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="ابحث عن خدمة..." className={`${field} pr-9`} />
                        </div>
                        {shown.length === 0 && <p className="text-sm text-muted-foreground text-center py-2">ماكو خدمة بهذا الاسم. دوّرها بـ«خدمة أو مادة من المخزن».</p>}
                        {sections.map(sec => (
                            <div key={sec} className="space-y-2">
                                {sec && <h4 className="text-xs font-bold text-rose-400">{sec}</h4>}
                                <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
                                    {shown.filter(s => (s.section || "") === sec).map(s => (
                                        <button key={s.key} type="button" onClick={() => pick(s)}
                                            className="min-h-[3rem] p-2.5 rounded-xl border border-border bg-muted/40 hover:border-blue-500/60 hover:bg-blue-500/10 text-sm font-bold text-foreground transition-colors text-right leading-snug">
                                            {s.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ))}
                        <button type="button" onClick={() => pick("custom")}
                            className="w-full p-2.5 rounded-xl border border-dashed border-border hover:border-blue-500/60 text-sm font-bold text-blue-400 flex items-center justify-center gap-2">
                            <Plus size={16} /> خدمة أو مادة من المخزن
                        </button>
                    </>
                ) : (
                    <>
                        <div className="flex items-center justify-between gap-2">
                            <h4 className="font-bold text-foreground">{svc ? svc.label : "خدمة أو مادة من المخزن"}</h4>
                            <button type="button" onClick={() => setPicked(null)} className="text-xs font-bold text-muted-foreground hover:text-foreground flex items-center gap-1">
                                <ArrowRight size={14} /> كل الخدمات
                            </button>
                        </div>
                        {svc ? (
                            <>
                                <div className="grid grid-cols-1 gap-3">
                                    <ServiceDetailEditor stacked svc={svc} entry={entry} branchStock={branchStock} multi={svc.multi}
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
                                {!line ? (
                                    <ExtraLinePicker text={custom.name} items={branchStock.items} onType={name => setCustom(c => ({ ...c, name }))}
                                        onPick={item => { const l = stockLineOf(item); if (l) { setLine(l); setCustom(c => ({ ...c, name: "", minutes: isServiceLine(l) ? "30" : "0" })); } }} />
                                ) : (
                                    <>
                                        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3">
                                            <span className="text-sm font-bold text-foreground">{line.label}</span>
                                            <button type="button" onClick={() => setLine(null)} className="text-xs font-bold text-muted-foreground hover:text-foreground">تغيير</button>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                            <label className="block text-sm font-bold text-muted-foreground">الكمية
                                                <input type="text" inputMode="decimal" dir="ltr" value={withCommasDecimal(line.qty)} onChange={e => { const qty = decimalsOnly(e.target.value); setLine(l => l && repriceServiceLine(l, { qty })); }} className={`${field} mt-2 text-left`} />
                                            </label>
                                            <label className="block text-sm font-bold text-muted-foreground">سعر الوحدة (د.ع)
                                                <input type="text" inputMode="numeric" dir="ltr" readOnly={!isServiceLine(line)} value={withCommas(line.stock.unitPrice)} onChange={e => { const unitPrice = digitsOnly(e.target.value); setLine(l => l && repriceServiceLine(l, { unitPrice })); }} className={`${field} mt-2 text-left`} placeholder="0" />
                                            </label>
                                            <label className="block text-sm font-bold text-muted-foreground">الوقت (دقيقة)
                                                <input type="text" inputMode="numeric" dir="ltr" value={custom.minutes} onChange={e => setCustom(c => ({ ...c, minutes: e.target.value.replace(/[^\d]/g, "") }))} className={`${field} mt-2 text-left`} />
                                            </label>
                                        </div>
                                        <p className="text-sm font-bold text-foreground">المجموع: {Number(line.price || 0).toLocaleString("en-US")} د.ع</p>
                                    </>
                                )}
                                <label className="block text-sm font-bold text-muted-foreground">ملاحظات
                                    <input value={custom.notes} onChange={e => setCustom(c => ({ ...c, notes: e.target.value }))} className={`${field} mt-2`} />
                                </label>
                            </div>
                        )}
                    </>
                )}
            </div>
        </Modal>
    );
}
