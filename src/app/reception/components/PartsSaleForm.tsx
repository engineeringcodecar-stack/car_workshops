"use client";

// أمر عمل فرع قطع الغيار: a parts sale with the customer's details and car, picked from the
// branch stock (deducted by save_inventory_sale like any direct sale). A part that is not in
// stock is recorded as a need in طلبات قطع الغيار instead, tied to this order so reception sees
// how far it got (ordered, arrived, customer told, delivered).
import { useUnsavedGuard } from "@/lib/useUnsavedGuard";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { showError, showSuccess } from "@/lib/alerts";
import { discountProblem, useDiscountCap } from "@/lib/discount";
import { digitsOnly, withCommas } from "@/lib/format";
import { engineSizeProblem, normalizeIraqiPhone, phoneProblem } from "@/lib/validate";
import type { Json } from "@/lib/types";
import SaleInvoice from "@/components/SaleInvoice";
import PartsRequestModal, { cleanSearch, type RequestDraft } from "@/components/PartsRequestModal";
import { StatusChip } from "@/components/PartsRequestBits";
import { requestCode, type PartsRequest } from "@/lib/partsRequests";
import {
    ArrowRight, Search, Plus, Minus, Trash2, Package, FilePlus2, Receipt, Printer, Save, Loader2,
    CheckCircle2, ShoppingCart, User, Car,
} from "lucide-react";

type StockItem = { id: string; name: string; item_code: string | null; quantity: number; sell_price: number | null; base_unit: string | null; unit1: string | null };
/** key: one row of the invoice. A line of a saved sale (lockedQty set) keeps the price it was sold at and
 *  can only go down to what it sold (the database accepts no more at the old price); more of the same part
 *  is added as its own row at today's price. gone: the part was deleted from المخزن since. */
type Line = { key?: string; inventory_id: string; name: string; code: string; unitPrice: number; unit: string; qty: number; lockedQty?: number; gone?: boolean };
const keyOf = (l: Line) => l.key || l.inventory_id;
type Staff = { id: string; name: string };
type Draft = { customerName: string; customerPhone: string; carMake: string; carModel: string; engineSize: string; receptionistId: string; accountantId: string; lines: Line[]; discount: string; savedAt: string };

const baseUnitOf = (i: Pick<StockItem, "base_unit" | "unit1">) => i.base_unit?.trim() || i.unit1?.trim() || "قطعة";
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const draftKey = (branchId: string) => `parts-sale-draft:${branchId}`;
const readDraft = (branchId: string): Draft | null => {
    try { const raw = localStorage.getItem(draftKey(branchId)); return raw ? JSON.parse(raw) as Draft : null; } catch { return null; }
};
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

export default function PartsSaleForm({ branches, selectedBranchId, onClose }: {
    branches: { id: string; name: string }[];
    selectedBranchId: string;
    onClose: () => void;
}) {
    const { employeeId, employeeBranchId } = useAuth();
    const router = useRouter();
    const editId = useSearchParams().get("edit");
    const branchId = selectedBranchId || employeeBranchId || "";
    const branch = branches.find(b => b.id === branchId);

    const [customerName, setCustomerName] = useState("");
    const [customerPhone, setCustomerPhone] = useState("");
    const [carMake, setCarMake] = useState("");
    const [carModel, setCarModel] = useState("");
    const [engineSize, setEngineSize] = useState("");
    const [receptionistId, setReceptionistId] = useState(employeeId || "");
    const [accountantId, setAccountantId] = useState("");
    const [lines, setLines] = useState<Line[]>([]);
    const [discount, setDiscount] = useState("");
    const [staff, setStaff] = useState<Staff[]>([]);
    const [stock, setStock] = useState<Record<string, number>>({}); // what may be sold, per item
    const [search, setSearch] = useState("");
    const [hits, setHits] = useState<StockItem[]>([]);
    const [searching, setSearching] = useState(false);
    const [need, setNeed] = useState<RequestDraft | null>(null);
    const [linked, setLinked] = useState<PartsRequest[]>([]); // requests of this order (or made while filling it)
    const [saving, setSaving] = useState(false);
    const [editReport, setEditReport] = useState<{ id: string; accountedAt: string | null } | null>(null);
    const [done, setDone] = useState<{ id: string; number: number | null; at: string } | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const discountCap = useDiscountCap();
    const mayLeave = useUnsavedGuard(!done && (lines.length > 0 || !!customerName.trim()));

    // A draft saved on this device (browser storage is only readable after the page is on screen).
    useEffect(() => {
        if (editId || !branchId) return;
        let cancelled = false;
        Promise.resolve().then(() => { if (!cancelled) setDraft(readDraft(branchId)); });
        return () => { cancelled = true; };
    }, [editId, branchId]);

    // The branch's people, for «موظف الاستقبال» and «المحاسب».
    useEffect(() => {
        if (!branchId) return;
        supabase.from("employees").select("id, name").is("archived_at", null).eq("branch_id", branchId).order("name")
            .then(({ data }) => setStaff(((data || []) as Staff[]).filter(s => s.name?.trim())));
    }, [branchId]);
    const staffOptions = useMemo(() => {
        const list = [...staff];
        for (const id of [receptionistId, accountantId]) if (id && !list.some(s => s.id === id)) list.push({ id, name: id === employeeId ? "أنا" : "موظف آخر" });
        return list;
    }, [staff, receptionistId, accountantId, employeeId]);

    // Editing a saved parts sale: what it sold goes back to the stock it may use.
    useEffect(() => {
        if (!editId) return;
        let cancelled = false;
        (async () => {
            const { data } = await supabase.from("inspection_reports").select("id, receptionist_id, selected_services").eq("id", editId).single();
            if (!data || cancelled) return;
            const p = asRecord(Array.isArray(data.selected_services) ? data.selected_services[0] : data.selected_services);
            setCustomerName(str(p.customerName)); setCustomerPhone(str(p.customerPhone));
            setCarMake(str(p.carMake)); setCarModel(str(p.carModel)); setEngineSize(str(p.engineSize));
            setReceptionistId(data.receptionist_id || ""); setAccountantId(str(p.accountantId));
            const pricing = asRecord(p.pricing);
            setDiscount(Number(pricing.discount) > 0 ? str(pricing.discount) : "");
            setEditReport({ id: data.id, accountedAt: str(pricing.accountedAt) || null });
            const saved = (Array.isArray(p.products) ? p.products : []).map(asRecord).filter(x => x.inventory_id);
            const ids = saved.map(x => str(x.inventory_id));
            const { data: inv } = ids.length ? await supabase.from("inventory").select("id, item_code, quantity, sell_price").in("id", ids) : { data: [] };
            if (cancelled) return;
            const byId = Object.fromEntries((inv || []).map((i: { id: string; item_code: string | null; quantity: number | null; sell_price: number | null }) => [i.id, i]));
            // Usable now = what is on the shelf + what this sale already took.
            const s: Record<string, number> = {};
            const loaded = saved.map(x => {
                const id = str(x.inventory_id), qty = Number(x.qty) || 1;
                s[id] = (s[id] ?? (Number(byId[id]?.quantity) || 0)) + qty;
                const price = Number(x.price) || 0;
                return { key: `old:${id}:${str(x.packageUnit)}:${price}`, inventory_id: id, name: str(x.name), code: byId[id]?.item_code || "", unitPrice: price,
                    unit: str(x.packageUnit) || "قطعة", qty, lockedQty: qty, gone: !byId[id] };
            });
            setLines(loaded);
            setStock(s);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parts_requests is newer than the generated types
            const { data: reqs } = await (supabase as any).from("parts_requests").select("*").eq("source_report_id", data.id).is("deleted_at", null).order("created_at");
            if (!cancelled) setLinked((reqs || []) as PartsRequest[]);
        })();
        return () => { cancelled = true; };
    }, [editId]);

    // Search the branch stock by name or code (out-of-stock items too, to offer «تسجيل احتياج»).
    useEffect(() => {
        const t = cleanSearch(search);
        if (t.length < 2 || !branchId) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            setSearching(true);
            const { data } = await supabase.from("inventory").select("id, name, item_code, quantity, sell_price, base_unit, unit1")
                .eq("branch_id", branchId).or(`name.ilike.%${t}%,item_code.ilike.%${t}%`).order("name").limit(10);
            if (!cancelled) { setHits((data || []) as StockItem[]); setSearching(false); }
        }, 250);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [search, branchId]);
    const showHits = cleanSearch(search).length >= 2;

    const addItem = (item: StockItem) => {
        const have = Number(item.quantity) || 0;
        if (have <= 0) { openNeed(item.name, item.item_code || "", item.id); return; }
        // A part is never sold at 0 (a «فلتر زيت» went out at 0 د.ع): its sell price must be set in المخزن.
        if (!(Number(item.sell_price) > 0)) { showError("السعر غير محدد", `سعر بيع القطعة «${item.name}» غير محدد أو صفر. حدّده من المخزن أولاً.`); return; }
        setStock(prev => ({ ...prev, [item.id]: Math.max(prev[item.id] ?? 0, have) }));
        // One more goes on the part's today's-price row (a saved sale's own row keeps its old price and quantity).
        setLines(prev => prev.some(l => l.inventory_id === item.id && l.lockedQty === undefined)
            ? prev.map(l => l.inventory_id === item.id && l.lockedQty === undefined ? { ...l, qty: l.qty + 1 } : l)
            : [...prev, { key: item.id, inventory_id: item.id, name: item.name, code: item.item_code || "", unitPrice: Number(item.sell_price) || 0, unit: baseUnitOf(item), qty: 1 }]);
        setSearch(""); setHits([]);
    };
    const setQty = (key: string, qty: number) => setLines(prev => prev.map(l => keyOf(l) === key ? { ...l, qty: Math.max(1, Math.min(l.lockedQty ?? 9999, qty)) } : l));
    const removeLine = (key: string) => setLines(prev => prev.filter(l => keyOf(l) !== key));

    const car = [carMake, carModel].map(s => s.trim()).filter(Boolean).join(" ");
    const openNeed = (partName = search.trim(), partNumber = "", inventoryId: string | null = null) =>
        setNeed({ part_name: partName, part_number: partNumber, inventory_id: inventoryId, customer_name: customerName, customer_phone: customerPhone, car, source_report_id: editReport?.id || done?.id || null });

    const subtotal = lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
    const discountNum = Number(discount) || 0;
    const discountError = discountProblem(discountNum, subtotal, discountCap);
    const total = Math.max(0, subtotal - discountNum);
    // Every row of the same part counts against its stock together.
    const usedOf = (id: string) => lines.reduce((t, l) => t + (l.inventory_id === id ? l.qty : 0), 0);
    const shortages = lines.filter((l, i) => lines.findIndex(x => x.inventory_id === l.inventory_id) === i && usedOf(l.inventory_id) > (stock[l.inventory_id] ?? 0));

    const problem = (): string | null => {
        if (!branchId) return "اختر الفرع أولاً.";
        if (!customerName.trim()) return "اكتب اسم الزبون.";
        const ph = phoneProblem(customerPhone);
        if (ph) return ph;
        const eng = engineSizeProblem(engineSize);
        if (eng) return eng;
        if (lines.length === 0) return "أضف قطعة واحدة على الأقل.";
        const free = lines.filter(l => !(l.unitPrice > 0));
        if (free.length) return `لا يُباع بسعر صفر: ${free.map(l => l.name).join("، ")}. حدّد سعر البيع من المخزن.`;
        if (shortages.length) return `الكمية أكبر من المتوفر: ${shortages.map(l => `${l.name} (المتاح ${fmt(stock[l.inventory_id] ?? 0)})`).join("، ")}.`;
        if (discountError) return discountError;
        return null;
    };

    const saveDraft = () => {
        if (!branchId) return;
        const d: Draft = { customerName, customerPhone, carMake, carModel, engineSize, receptionistId, accountantId, lines, discount, savedAt: new Date().toISOString() };
        try { localStorage.setItem(draftKey(branchId), JSON.stringify(d)); showSuccess("تم حفظ المسودة", "تبقى على هذا الجهاز حتى تأكيد البيع."); }
        catch { showError("تعذّر حفظ المسودة", "المتصفح لا يسمح بالحفظ المحلي."); }
    };
    const restoreDraft = (d: Draft) => {
        setCustomerName(d.customerName); setCustomerPhone(d.customerPhone); setCarMake(d.carMake); setCarModel(d.carModel);
        setEngineSize(d.engineSize); setReceptionistId(d.receptionistId || employeeId || ""); setAccountantId(d.accountantId);
        setLines((d.lines || []).map(l => ({ ...l, key: keyOf(l) }))); setDiscount(d.discount || ""); setDraft(null);
        // Availability of the restored parts, read fresh.
        const ids = (d.lines || []).map(l => l.inventory_id);
        if (ids.length) supabase.from("inventory").select("id, quantity").in("id", ids).then(({ data }) =>
            setStock(Object.fromEntries((data || []).map((i: { id: string; quantity: number | null }) => [i.id, Number(i.quantity) || 0]))));
    };
    const dropDraft = () => { try { localStorage.removeItem(draftKey(branchId)); } catch { /* ignore */ } setDraft(null); };

    const confirmSale = async () => {
        const issue = problem();
        if (issue) { showError("لا يمكن تأكيد البيع", issue); return; }
        setSaving(true);
        try {
            const nameOf = (id: string) => staffOptions.find(s => s.id === id)?.name || "";
            const accountedAt = editReport?.accountedAt || new Date().toISOString();
            const payload = [{
                is_sale: true, is_parts: true,
                customerName: customerName.trim(), customerPhone: normalizeIraqiPhone(customerPhone),
                carMake: carMake.trim(), carModel: carModel.trim(), engineSize: engineSize.trim(),
                receptionistName: nameOf(receptionistId), accountantId: accountantId || null, accountantName: nameOf(accountantId),
                products: lines.map(l => ({ name: l.name, qty: l.qty, price: l.unitPrice, inventory_id: l.inventory_id, packageUnit: l.unit })),
                pricing: { grandTotal: String(subtotal), discount: String(discountNum), amountReceived: String(total), accounted: true, accountedAt },
            }];
            const { data, error } = await supabase.rpc("save_inventory_sale", {
                p_report_id: editReport?.id || null,
                p_branch_id: branchId,
                p_receptionist_id: receptionistId || employeeId,
                p_contract_id: null,
                p_total_price: total,
                p_selected_services: payload as Json,
                p_lines: lines.map(l => ({ inventory_id: l.inventory_id, package_unit: l.unit, quantity: l.qty })),
            });
            if (error) throw error;
            const saved = Array.isArray(data) ? data[0] : data;
            if (!saved?.id) throw new Error("لم يرجع النظام رقم الفاتورة.");
            if (!editReport) dropDraft();
            const loose = linked.filter(r => !r.source_report_id).map(r => r.id);
            if (loose.length) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parts_requests is newer than the generated types
                const { error: linkError } = await (supabase as any).from("parts_requests").update({ source_report_id: saved.id }).in("id", loose);
                if (!linkError) setLinked(prev => prev.map(r => loose.includes(r.id) ? { ...r, source_report_id: saved.id } : r));
            }
            setDone({ id: saved.id, number: saved.report_number ?? null, at: accountedAt });
            showSuccess("تم تأكيد البيع", `فاتورة #${saved.report_number ?? ""}`);
            setTimeout(() => window.print(), 300);
        } catch (err: unknown) {
            showError("فشل تأكيد البيع", err instanceof Error ? err.message : String(err));
        } finally {
            setSaving(false);
        }
    };

    const resetForNew = () => {
        setDone(null); setEditReport(null); setLinked([]); setCustomerName(""); setCustomerPhone(""); setCarMake(""); setCarModel("");
        setEngineSize(""); setReceptionistId(employeeId || ""); setAccountantId(""); setLines([]); setDiscount(""); setStock({});
        router.replace("/reception?sale=1");
    };

    const invoiceReport = done && {
        report_number: done.number, created_at: done.at, total_price: total, branches: branch ? { name: branch.name } : null,
        selected_services: [{ is_parts: true,
            customerName: customerName.trim(), customerPhone: normalizeIraqiPhone(customerPhone), carMake, carModel, engineSize,
            receptionistName: staffOptions.find(s => s.id === receptionistId)?.name || "", accountantName: staffOptions.find(s => s.id === accountantId)?.name || "",
            products: lines.map(l => ({ name: l.name, qty: l.qty, price: l.unitPrice })),
            pricing: { grandTotal: subtotal, discount: discountNum, amountReceived: total },
        }],
    };

    if (done) {
        return (
            <>
                <div className="p-6 md:p-8 font-ibm print:hidden" dir="rtl">
                    <div className="max-w-xl mx-auto text-center space-y-6 animate-fade-in">
                        <div className="w-20 h-20 rounded-full bg-emerald-500/10 text-emerald-400 flex items-center justify-center mx-auto"><CheckCircle2 size={48} /></div>
                        <div>
                            <h2 className="text-3xl font-bold mb-2">تم تأكيد البيع</h2>
                            <p className="text-muted-foreground">فاتورة <span className="font-bold text-rose-400" dir="ltr">#{done.number}</span> • الإجمالي <span className="font-bold text-emerald-400">{fmt(total)} د.ع</span></p>
                        </div>
                        {linked.length > 0 && <LinkedRequests rows={linked} />}
                        <div className="flex flex-wrap justify-center gap-3">
                            <button onClick={() => window.print()} className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-2"><Printer size={18} /> طباعة الفاتورة</button>
                            <button onClick={resetForNew} className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-2"><ShoppingCart size={18} /> بيع جديد</button>
                            <button onClick={onClose} className="px-5 py-2.5 rounded-xl bg-muted border border-border font-bold">رجوع للسجل</button>
                        </div>
                    </div>
                </div>
                <div className="hidden print:block">{invoiceReport && <SaleInvoice report={invoiceReport} />}</div>
            </>
        );
    }

    const field = "input-field h-12";
    const label = "text-sm font-medium text-muted-foreground";

    return (
        <div className="p-5 md:p-8 space-y-6 font-ibm animate-fade-in" dir="rtl">
            <div className="flex items-center gap-4">
                <button onClick={async () => { if (await mayLeave()) onClose(); }} className="p-2 bg-muted hover:bg-rose-500 hover:text-white rounded-xl border border-border transition-colors" title="رجوع إلى السجل"><ArrowRight size={24} /></button>
                <div>
                    <h1 className="text-2xl md:text-3xl font-bold flex items-center gap-3"><Package className="text-rose-500" size={30} /> {editReport ? "تعديل فاتورة قطع غيار" : "بيع قطع غيار"}</h1>
                    <p className="text-muted-foreground text-sm mt-1">{branch?.name || ""} — القطع تُخصم من مخزن الفرع عند تأكيد البيع.</p>
                </div>
            </div>

            {draft && (
                <div className="rounded-2xl border border-sky-500/40 bg-sky-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm">عندك مسودة محفوظة على هذا الجهاز ({draft.customerName || "بدون اسم"} — {draft.lines?.length || 0} قطعة).</p>
                    <div className="flex gap-2">
                        <button onClick={() => restoreDraft(draft)} className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold">استرجاع</button>
                        <button onClick={dropDraft} className="px-4 py-2 rounded-xl bg-muted border border-border text-sm font-bold">حذف</button>
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-[1fr_22rem] gap-6 items-start">
                <div className="space-y-6 min-w-0">
                    {/* Customer */}
                    <section className="glass-card rounded-2xl border border-border p-5 md:p-6 space-y-4">
                        <h2 className="text-lg font-bold flex items-center gap-2"><User className="text-rose-500" size={20} /> معلومات الزبون</h2>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                            <div className="space-y-1.5"><label className={label}>اسم الزبون <span className="text-rose-500">*</span></label>
                                <input value={customerName} onChange={e => setCustomerName(e.target.value)} className={field} /></div>
                            <div className="space-y-1.5"><label className={label}>رقم الهاتف <span className="text-rose-500">*</span></label>
                                <input value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} inputMode="tel" dir="ltr" placeholder="07XXXXXXXXX" className={`${field} text-right`} /></div>
                            <div className="space-y-1.5"><label className={label}><Car size={14} className="inline ml-1" />نوع السيارة</label>
                                <input value={carMake} onChange={e => setCarMake(e.target.value)} placeholder="تويوتا" className={field} /></div>
                            <div className="space-y-1.5"><label className={label}>الموديل</label>
                                <input value={carModel} onChange={e => setCarModel(e.target.value)} placeholder="كامري 2018" className={field} /></div>
                            <div className="space-y-1.5"><label className={label}>حجم المحرك <span className="text-rose-500">*</span></label>
                                <div className="flex gap-2">
                                    <input value={engineSize} onChange={e => setEngineSize(e.target.value)} placeholder="2.5L" className={`${field} flex-1 min-w-0`} />
                                </div></div>
                            <div className="space-y-1.5"><label className={label}>موظف الاستقبال</label>
                                <select value={receptionistId} onChange={e => setReceptionistId(e.target.value)} className={field}>
                                    <option value="">—</option>{staffOptions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                                </select></div>
                            <div className="space-y-1.5"><label className={label}>المحاسب</label>
                                <select value={accountantId} onChange={e => setAccountantId(e.target.value)} className={field}>
                                    <option value="">—</option>{staffOptions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                                </select></div>
                        </div>
                    </section>

                    {/* Parts */}
                    <section className="glass-card rounded-2xl border border-border p-5 md:p-6 space-y-5">
                        <div className="flex flex-col sm:flex-row gap-3 relative">
                            <div className="relative flex-1">
                                <Search size={20} className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                                <input ref={searchRef} value={search} onChange={e => setSearch(e.target.value)} placeholder="ابحث باسم القطعة أو رقمها..."
                                    onKeyDown={e => { if (e.key === "Enter" && hits[0]) { e.preventDefault(); addItem(hits[0]); } }}
                                    className="input-field w-full h-14 text-base" style={{ paddingRight: "3rem" }} />
                                {showHits && (
                                    <div className="absolute z-30 top-full mt-2 inset-x-0 rounded-2xl border border-border bg-background shadow-2xl overflow-hidden">
                                        {searching && hits.length === 0 ? <p className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 size={16} className="animate-spin" /> جاري البحث...</p>
                                        : hits.length === 0 ? (
                                            <div className="p-4 text-sm flex items-center justify-between gap-3">
                                                <span className="text-muted-foreground">لا توجد قطعة بهذا الاسم في المخزن.</span>
                                                <button onClick={() => openNeed()} className="text-amber-400 font-bold flex items-center gap-1.5 shrink-0"><FilePlus2 size={16} /> تسجيل احتياج</button>
                                            </div>
                                        ) : hits.map(h => {
                                            const have = Number(h.quantity) || 0;
                                            return (
                                                <button key={h.id} onClick={() => addItem(h)} className="w-full text-right px-4 py-3 hover:bg-muted flex items-center justify-between gap-3 border-b border-border/50 last:border-0">
                                                    <span className="min-w-0"><span className="font-bold block truncate">{h.name}</span><span className="text-xs text-muted-foreground" dir="ltr">{h.item_code || ""}</span></span>
                                                    <span className="flex items-center gap-3 shrink-0">
                                                        <span className="text-sm font-bold">{h.sell_price !== null ? `${fmt(Number(h.sell_price))} د.ع` : "—"}</span>
                                                        {have > 0
                                                            ? <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">متوفرة ({fmt(have)})</span>
                                                            : <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/10 text-amber-400 border border-amber-500/30">غير متوفرة — سجّل احتياج</span>}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                            <button onClick={() => (hits[0] && showHits ? addItem(hits[0]) : searchRef.current?.focus())}
                                className="h-14 px-8 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-lg flex items-center justify-center gap-2 shadow-lg shadow-rose-600/25 shrink-0">
                                <Plus size={22} /> إضافة قطعة
                            </button>
                        </div>

                        <div className="rounded-2xl border border-border overflow-x-auto">
                            <table className="w-full text-sm min-w-[40rem]">
                                <thead className="bg-muted/30 text-muted-foreground whitespace-nowrap">
                                    <tr>
                                        <th className="p-4 text-right font-bold">القطعة</th>
                                        <th className="p-4" />
                                        <th className="p-4 text-center font-bold">الكمية</th>
                                        <th className="p-4 text-center font-bold">سعر الوحدة</th>
                                        <th className="p-4 text-center font-bold">المجموع</th>
                                        <th className="p-4" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {lines.length === 0 && <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">ابحث عن قطعة وأضفها للفاتورة.</td></tr>}
                                    {lines.map(l => {
                                        const have = stock[l.inventory_id] ?? 0;
                                        const ok = usedOf(l.inventory_id) <= have;
                                        const k = keyOf(l);
                                        const atLock = l.lockedQty !== undefined && l.qty >= l.lockedQty;
                                        return (
                                            <tr key={k} className="border-t border-border/70">
                                                <td className="p-4"><p className="font-bold text-base">{l.name}</p>{l.code && <p className="text-xs text-muted-foreground mt-1">رقم القطعة: <span dir="ltr">{l.code}</span></p>}
                                                    {l.gone ? <p className="text-[11px] text-amber-400 mt-1">حُذفت من المخزن: تبقى في الفاتورة كما بيعت أو احذفها.</p>
                                                        : l.lockedQty !== undefined && <p className="text-[11px] text-muted-foreground mt-1">من الفاتورة الأصلية بسعرها. للزيادة ابحث عن القطعة وأضفها: تُضاف سطراً بسعر اليوم.</p>}</td>
                                                <td className="p-4 text-center">
                                                    <span className={`px-3 py-1 rounded-full text-xs font-bold border whitespace-nowrap ${ok ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : "bg-amber-500/10 text-amber-400 border-amber-500/30"}`}>{ok ? "متوفرة" : `المتاح ${fmt(have)} فقط`}</span>
                                                </td>
                                                <td className="p-4">
                                                    <div className="flex items-center justify-center" dir="ltr">
                                                        <button onClick={() => setQty(k, l.qty - 1)} className="w-9 h-9 rounded-r-none rounded-l-lg border border-border bg-card hover:bg-muted flex items-center justify-center" aria-label="إنقاص"><Minus size={16} /></button>
                                                        <input value={l.qty} onChange={e => setQty(k, Number(digitsOnly(e.target.value)) || 1)} inputMode="numeric" className="w-12 h-9 border-y border-border bg-background text-center font-bold outline-none" />
                                                        <button onClick={() => setQty(k, l.qty + 1)} disabled={atLock} title={atLock ? "الزيادة تُضاف سطراً بسعر اليوم: ابحث عن القطعة وأضفها" : undefined} className="disabled:opacity-40 w-9 h-9 rounded-l-none rounded-r-lg border border-border bg-card hover:bg-muted flex items-center justify-center" aria-label="زيادة"><Plus size={16} /></button>
                                                    </div>
                                                </td>
                                                <td className="p-4 text-center font-bold text-base whitespace-nowrap">{fmt(l.unitPrice)} <span className="text-xs font-normal">د.ع</span></td>
                                                <td className="p-4 text-center font-bold text-base whitespace-nowrap">{fmt(l.qty * l.unitPrice)} <span className="text-xs font-normal">د.ع</span></td>
                                                <td className="p-4 text-center">
                                                    <button onClick={() => removeLine(k)} className="w-9 h-9 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-400 hover:bg-rose-600 hover:text-white flex items-center justify-center" aria-label="حذف القطعة"><Trash2 size={17} /></button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        <div className="rounded-2xl border border-amber-500/60 bg-amber-500/5 p-4 md:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="flex items-start gap-3">
                                <Package className="text-amber-400 mt-0.5 shrink-0" size={22} />
                                <div><p className="font-bold text-amber-400 text-base">القطعة غير متوفرة؟</p><p className="text-sm text-muted-foreground mt-1">سجّل احتياجك ليتم طلبها وإشعارك عند توفرها.</p></div>
                            </div>
                            <button onClick={() => openNeed()} className="px-6 py-3 rounded-xl border border-border bg-card hover:border-amber-500/60 font-bold flex items-center justify-center gap-2 shrink-0"><FilePlus2 size={20} /> تسجيل احتياج</button>
                        </div>
                        {linked.length > 0 && <LinkedRequests rows={linked} />}
                    </section>
                </div>

                {/* Summary */}
                <aside className="glass-card rounded-2xl border border-border p-5 md:p-6 space-y-5 xl:sticky xl:top-6">
                    <h2 className="text-lg font-bold flex items-center gap-2"><Receipt className="text-rose-500" size={22} /> ملخص الفاتورة</h2>
                    <div className="rounded-2xl border border-border bg-muted/20 p-5 space-y-4">
                        <div className="flex items-center justify-between"><span className="text-muted-foreground">المجموع الفرعي</span><span className="font-bold text-lg">{fmt(subtotal)} <span className="text-sm font-normal">د.ع</span></span></div>
                        <div className="flex items-center justify-between gap-3"><span className="text-muted-foreground">الخصم</span>
                            <input value={withCommas(discount)} onChange={e => setDiscount(digitsOnly(e.target.value))} inputMode="numeric" dir="ltr" placeholder="0" className="input-field w-32 h-10 text-center font-bold" /></div>
                        {discountError && <p role="alert" className="text-xs font-bold text-rose-400">{discountError}</p>}
                        <div className="border-t border-border pt-4 flex items-center justify-between"><span className="text-lg font-bold">الإجمالي</span><span className="text-2xl font-black text-rose-500">{fmt(total)} <span className="text-base">د.ع</span></span></div>
                    </div>
                    <button onClick={confirmSale} disabled={saving || lines.length === 0 || !!discountError}
                        className="w-full py-4 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-lg flex items-center justify-center gap-2 shadow-lg shadow-rose-600/25 disabled:opacity-50">
                        {saving ? <Loader2 className="animate-spin" size={22} /> : <Printer size={22} />} {editReport ? "حفظ التعديل والطباعة" : "تأكيد البيع والطباعة"}
                    </button>
                    {!editReport && (
                        <button onClick={saveDraft} className="w-full py-4 rounded-2xl border border-border bg-transparent hover:bg-muted font-bold text-lg flex items-center justify-center gap-2"><Save size={22} /> حفظ مسودة</button>
                    )}
                </aside>
            </div>

            {need && branchId && <PartsRequestModal branchId={branchId} initial={need} onClose={() => setNeed(null)} onSaved={row => row && setLinked(prev => [...prev, row])} />}
        </div>
    );
}

/** The parts this order is waiting for, with how far each request got. */
function LinkedRequests({ rows }: { rows: PartsRequest[] }) {
    return (
        <div className="rounded-2xl border border-border bg-muted/10 p-4 space-y-2 text-right">
            <p className="text-sm font-bold flex items-center gap-2"><FilePlus2 size={16} className="text-amber-400" /> قطع مطلوبة لهذا الأمر ({rows.length})</p>
            {rows.map(r => (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm border-t border-border/50 pt-2">
                    <span className="min-w-0"><span className="text-xs text-muted-foreground me-2" dir="ltr">{requestCode(r.request_number)}</span><b>{r.part_name}</b> × {fmt(Number(r.quantity) || 0)}</span>
                    <StatusChip status={r.status} />
                </div>
            ))}
            <p className="text-xs text-muted-foreground">تُتابع من «طلبات قطع الغيار».</p>
        </div>
    );
}
