"use client";

import { useUnsavedGuard } from "@/lib/useUnsavedGuard";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { discountProblem, useDiscountCap } from "@/lib/discount";
import { showSuccess, showError, showConfirm } from "@/lib/alerts";
import { digitsOnly, decimalsOnly, withCommasDecimal } from "@/lib/format";
import { useContracts } from "@/lib/contracts";
import type { Json } from "@/lib/types";
import { formatInventoryStock, hasNoStock, isServiceKind, priceForPackage, stockUnitsPerPackage, withItemKind } from "@/lib/inventory";
import { fetchAllPaged } from "@/lib/paged";
import ContractBanner from "@/components/ContractBanner";
import { ShoppingCart, ArrowRight, Plus, Minus, Trash2, Printer, Loader2, CheckCircle2, Search, Receipt, AlertTriangle } from "lucide-react";
import { matchesWords, searchWords } from "@/lib/textMatch";

// freeReason: why a line goes out at 0 (هدية / ضمان); a 0 line without one is not saved, and it is logged in الرقابة.
type Product = { name: string; qty: string; price: string; inventory_id?: string; packageUnit?: string; freeReason?: string };
type InventoryProduct = {
    id: string; item_code: string; name: string; quantity: number; branch_id: string | null;
    sell_price: number; base_unit?: string | null; unit1?: string | null; unit2?: string | null; unit3?: string | null;
    unit1_to_unit2?: number | null; unit2_to_unit3?: number | null;
    price_unit1?: number | null; price_unit2?: number | null; price_unit3?: number | null;
    item_kind?: string | null;
};

const baseUnitFor = (item: InventoryProduct) => item.base_unit?.trim() || item.unit1?.trim() || "قطعة";
const priceForUnit = (item: InventoryProduct, unit: string): number | null => priceForPackage(item, unit);
const packagingOptionsFor = (item: InventoryProduct) =>
    [...new Set([baseUnitFor(item), item.unit1, item.unit2, item.unit3].filter((unit): unit is string => !!unit?.trim()))]
        .map(unit => ({ unit, price: priceForUnit(item, unit) }));
// The packaging a new line starts in: the base one, or the first that has a price when the base has none.
const startUnitFor = (item: InventoryProduct) => {
    const base = baseUnitFor(item);
    return priceForUnit(item, base) !== null ? base : (packagingOptionsFor(item).find(o => o.price !== null)?.unit ?? base);
};
// Base stock units a quantity of this packaging takes (1 per package when the packaging is not defined).
const baseUnitsOf = (item: InventoryProduct, unit: string, qty: number) => {
    try { return qty * stockUnitsPerPackage(item, unit); } catch { return qty; }
};
const fmt = (n: number) => n.toLocaleString("en-US");

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stringField(value: unknown, fallback = ""): string {
    return typeof value === "string" || typeof value === "number" ? String(value) : fallback;
}

export default function SaleForm({
    branches,
    selectedBranchId,
    setSelectedBranchId,
    onClose,
}: {
    branches: { id: string; name: string }[];
    selectedBranchId: string;
    setSelectedBranchId: (id: string) => void;
    onClose: () => void;
}) {
    const { employeeId, employeeBranchId, employeeRole } = useAuth();
    const searchParams = useSearchParams();
    const router = useRouter();
    const editId = searchParams.get("edit");

    const [editReportId, setEditReportId] = useState<string | null>(null);
    const [hasLegacyManualSale, setHasLegacyManualSale] = useState(false);
    // The stock search above the lines, and whether the branch stock has been read.
    const [search, setSearch] = useState("");
    const [showHits, setShowHits] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null);
    const [stockLoadedFor, setStockLoadedFor] = useState<string | null>(null);
    const stockLoaded = !!stockLoadedFor && stockLoadedFor === (selectedBranchId || employeeBranchId);
    // Saved sale: quantity sold per item, packaging and price. The old price is kept for no more than that
    // (the database refuses more at it); more of the item is a new row at today's price.
    const [soldAt, setSoldAt] = useState<Record<string, number>>({});
    // The moment the sale was originally settled. Editing a sale must NOT re-stamp it —
    // rewriting accountedAt with "now" silently moved the sale's income to a different
    // day in the daily closing report.
    const [originalAccountedAt, setOriginalAccountedAt] = useState<string | null>(null);
    const [customerName, setCustomerName] = useState("");
    const [customerPhone, setCustomerPhone] = useState("");
    // جهة التعاقد: a sale billed to a contract is on credit — nothing is collected
    // at the counter, the amount goes onto the contract's balance instead. Only set
    // when opened from the contracts tab (?contract=<id>) or when editing such a sale.
    const contractFromUrl = searchParams.get("contract") || "";
    const [contractId, setContractId] = useState(contractFromUrl);
    const contracts = useContracts();
    const [products, setProducts] = useState<Product[]>([]);
    const [inventoryProducts, setInventoryProducts] = useState<InventoryProduct[]>([]);
    const [discount, setDiscount] = useState("");
    const [loading, setLoading] = useState(false);
    const [done, setDone] = useState<{ id: string; number: number | null } | null>(null);
    const mayLeave = useUnsavedGuard(!done && (!!customerName.trim() || products.some(p => p.name.trim() || p.price)));

    const branchName = branches.find((b) => b.id === (selectedBranchId || employeeBranchId))?.name || "";

    useEffect(() => {
        const activeBranchId = selectedBranchId || employeeBranchId;
        if (!activeBranchId) { setInventoryProducts([]); return; }
        let cancelled = false;
        (async () => {
            // Every item, including ones at 0 (they are sold and their balance reads negative), paged past
            // the 1,000-row cap: a branch holds more than that.
            try {
                const rows = await withItemKind(extra => fetchAllPaged<InventoryProduct>((from, to) => supabase.from("inventory")
                    .select("id,item_code,name,quantity,branch_id,sell_price,base_unit,unit1,unit2,unit3,unit1_to_unit2,unit2_to_unit3,price_unit1,price_unit2,price_unit3" + extra)
                    .eq("branch_id", activeBranchId)
                    .order("name").order("id").range(from, to) as unknown as PromiseLike<{ data: InventoryProduct[] | null; error: unknown }>));
                if (!cancelled) { setInventoryProducts(rows); setStockLoadedFor(activeBranchId); }
            } catch (error) {
                console.error("Failed to load warehouse products:", error);
                if (!cancelled) { setInventoryProducts([]); setStockLoadedFor(activeBranchId); }
            }
        })();
        return () => { cancelled = true; };
    }, [selectedBranchId, employeeBranchId]);

    // Load an existing sale when editing.
    useEffect(() => {
        if (!editId) return;
        (async () => {
            const { data } = await supabase.from("inspection_reports").select("id, branch_id, contract_id, selected_services").eq("id", editId).single();
            if (!data) return;
            setEditReportId(data.id);
            if (data.branch_id) setSelectedBranchId(data.branch_id);
            setContractId(data.contract_id || "");
            const selected = data.selected_services;
            const payload = asRecord(Array.isArray(selected) ? selected[0] : selected);
            if (payload) {
                setCustomerName(stringField(payload.customerName));
                setCustomerPhone(stringField(payload.customerPhone));
                const savedProducts = payload.products;
                if (Array.isArray(savedProducts) && savedProducts.length > 0) {
                    const normalizedProducts = savedProducts.map(value => {
                        const product = asRecord(value) || {};
                        return {
                            name: stringField(product.name),
                            qty: stringField(product.qty, "1"),
                            price: stringField(product.price),
                            inventory_id: stringField(product.inventory_id) || undefined,
                            packageUnit: stringField(product.packageUnit) || undefined,
                            freeReason: stringField(product.freeReason) || undefined,
                        };
                    });
                    setProducts(normalizedProducts);
                    const sold: Record<string, number> = {};
                    for (const p of normalizedProducts) if (p.inventory_id) {
                        const k = `${p.inventory_id}|${p.packageUnit || ""}|${parseFloat(p.price) || 0}`;
                        sold[k] = (sold[k] || 0) + (parseFloat(p.qty) || 0);
                    }
                    setSoldAt(sold);
                    setHasLegacyManualSale(normalizedProducts.every(product => !product.inventory_id));
                }
                const pricing = asRecord(payload.pricing) || {};
                const savedDiscount = parseFloat(stringField(pricing.discount, "0")) || 0;
                setDiscount(savedDiscount > 0 ? String(savedDiscount) : "");
                setOriginalAccountedAt(stringField(pricing.accountedAt) || null);
            }
        })();
    }, [editId, setSelectedBranchId]);

    // Only rows with a name are saved as products, so only they may count toward the total.
    const total = useMemo(
        () => products.filter((p) => p.name.trim()).reduce((s, p) => s + (parseFloat(p.qty) || 0) * (parseFloat(p.price) || 0), 0),
        [products]
    );
    // A sale is settled on the spot, so the net (after discount) is both what the
    // customer pays and what the accounting page counts as income for the day.
    const discountValue = Math.min(parseFloat(discount) || 0, total);
    const discountCap = useDiscountCap();
    const discountError = discountProblem(parseFloat(discount) || 0, total, discountCap);
    const netTotal = total - discountValue;

    const updateProduct = (i: number, field: keyof Product, val: string) =>
        setProducts((prev) => prev.map((p, idx) => (idx === i ? { ...p, [field]: val } : p)));
    const removeProduct = (i: number) => setProducts((prev) => prev.filter((_, idx) => idx !== i));
    const itemOf = (id?: string) => (id ? inventoryProducts.find(item => item.id === id) : undefined);

    // Adds the item at today's price; picking it again raises the quantity of that same line.
    // A line kept at a saved sale's old price is never merged into.
    const addItem = (item: InventoryProduct) => {
        const unit = startUnitFor(item);
        const price = priceForUnit(item, unit);
        setProducts(prev => {
            const at = prev.findIndex(p => p.inventory_id === item.id && (p.packageUnit || baseUnitFor(item)) === unit && (parseFloat(p.price) || 0) === (price ?? 0));
            if (at >= 0) return prev.map((p, i) => (i === at ? { ...p, qty: String((parseFloat(p.qty) || 0) + 1) } : p));
            return [...prev, { name: item.name, qty: "1", price: price === null ? "" : String(price), inventory_id: item.id, packageUnit: unit }];
        });
        setSearch("");
        setShowHits(false);
        searchRef.current?.focus();
    };
    const stepQty = (i: number, d: number) => setProducts(prev => prev.map((p, idx) => {
        if (idx !== i) return p;
        const q = parseFloat(p.qty) || 0;
        return { ...p, qty: String(Math.max(Math.min(q, 1), q + d)) };
    }));

    // Items matching what was typed (name or code), in stock first; ones at 0 or below are sold too (balance goes negative).
    const stockMatches = (text: string) => {
        // Every word anywhere in the name or code, in any order («لكوي رصاصي»), one Arabic spelling.
        const words = searchWords(text);
        const hit = inventoryProducts.filter(item => matchesWords(words, item.name, item.item_code, (item as { murabba_id?: string | null }).murabba_id));
        // Labour and services have no balance: listed after the materials in stock, before the ones that ran out.
        const rank = (item: InventoryProduct) => hasNoStock(item) ? 1 : Number(item.quantity) > 0 ? 0 : 2;
        return [0, 1, 2].flatMap(r => hit.filter(item => rank(item) === r)).slice(0, 10);
    };
    const hits = stockMatches(search);

    // What the branch holds of an item for this sale: its balance plus what this sale (when edited) already took.
    const availableOf = (item: InventoryProduct) => Number(item.quantity) + Object.entries(soldAt).reduce((sum, [key, qty]) => {
        const [id, unit] = key.split("|");
        return id === item.id ? sum + baseUnitsOf(item, unit || baseUnitFor(item), qty) : sum;
    }, 0);
    const usedOf = (item: InventoryProduct) => products.reduce((sum, p) =>
        p.inventory_id === item.id ? sum + baseUnitsOf(item, p.packageUnit || baseUnitFor(item), parseFloat(p.qty) || 0) : sum, 0);

    const selectPackageUnit = (index: number, inventoryId: string, unit: string) => {
        const item = inventoryProducts.find(product => product.id === inventoryId);
        if (!item) return;
        setProducts(prev => prev.map((product, i) => i === index
            ? { ...product, packageUnit: unit, price: String(priceForUnit(item, unit) ?? "") }
            : product));
    };

    // Lines come from the branch's own stock, so another branch starts the sale over.
    const changeBranch = async (id: string) => {
        if (id === selectedBranchId) return;
        if (products.length > 0 && !(await showConfirm("تغيير الفرع", "المنتجات المختارة من مخزن الفرع الحالي ستُحذف من الفاتورة.", "تغيير الفرع"))) return;
        setProducts([]);
        setSearch("");
        setSelectedBranchId(id);
    };

    const handleSave = async () => {
        if (discountError) { showError("الخصم غير مسموح", discountError); return; }
        const valid = products.filter((p) => p.name.trim());
        if (valid.length === 0) {
            showError("تنبيه", "أضف منتجاً واحداً على الأقل قبل الحفظ.");
            return;
        }
        const isFree = (p: Product) => !(parseFloat(p.price) > 0);
        const freeNoReason = valid.find(p => isFree(p) && !p.freeReason);
        if (freeNoReason) {
            showError("سعر صفر", `«${freeNoReason.name.trim()}» بسعر صفر. اكتب السعر، أو اختر السبب (هدية / ضمان) تحت السطر.`);
            return;
        }
        const branchId = selectedBranchId || employeeBranchId || branches[0]?.id;
        if (!branchId) {
            showError("تنبيه", "اختر الفرع أولاً.");
            return;
        }
        const hasUnlinkedProducts = valid.some(p => !p.inventory_id);
        if (hasUnlinkedProducts && !(editReportId && hasLegacyManualSale)) {
            showError("اربط المواد بالمخزن", "اختر المادة من المخزن لكل سطر حتى يُخصم رصيدها حسب التعبئة المختارة.");
            return;
        }
        // A row still at the sale's old price may not hold more than the sale sold at it.
        const used: Record<string, number> = {};
        for (const p of valid) {
            if (!p.inventory_id) continue;
            const item = inventoryProducts.find(x => x.id === p.inventory_id);
            if (item && isServiceKind(item)) continue; // a service's price is set on the sale (20261294)
            const price = parseFloat(p.price) || 0;
            if (item && priceForUnit(item, p.packageUnit || baseUnitFor(item)) === price) continue; // today's price
            const k = `${p.inventory_id}|${p.packageUnit || ""}|${price}`;
            used[k] = (used[k] || 0) + (parseFloat(p.qty) || 0);
            if (used[k] > (soldAt[k] || 0)) {
                showError("سعر قديم", soldAt[k]
                    ? `«${p.name.trim()}» بسعر الفاتورة القديم لكمية ${soldAt[k]} فقط. الكمية الزائدة أضفها سطراً جديداً واختر المادة ليأخذ سعر اليوم.`
                    : `سعر «${p.name.trim()}» لا يطابق سعر اليوم. اختر المادة من جديد ليأخذ سعرها الحالي.`);
                return;
            }
        }
        setLoading(true);
        try {
            const payload = [{
                is_sale: true,
                customerName: customerName.trim(),
                customerPhone: customerPhone.trim(),
                products: valid.map((p) => ({ name: p.name.trim(), qty: parseFloat(p.qty) || 1, price: parseFloat(p.price) || 0, inventory_id: p.inventory_id || null, packageUnit: p.packageUnit || null, ...(parseFloat(p.price) > 0 ? {} : { freeReason: p.freeReason }) })),
                pricing: {
                    grandTotal: String(total),
                    discount: String(discountValue),
                    // On a contract (آجل) nothing is collected at the counter.
                    amountReceived: String(contractId ? 0 : netTotal),
                    accounted: true,
                    // Keep the original settlement moment on edit; stamp "now" only for a new sale.
                    accountedAt: (editReportId && originalAccountedAt) || new Date().toISOString(),
                }
            }];

            const inventoryLines = valid.filter((p) => p.inventory_id).map((p) => ({
                inventory_id: p.inventory_id,
                package_unit: p.packageUnit,
                quantity: parseFloat(p.qty) || 1,
            }));
            if (hasUnlinkedProducts && editReportId && hasLegacyManualSale) {
                const { error } = await supabase.from("inspection_reports").update({
                    branch_id: branchId, contract_id: contractId || null, total_price: netTotal, selected_services: payload,
                }).eq("id", editReportId);
                if (error) throw error;
                const { data } = await supabase.from("inspection_reports").select("report_number").eq("id", editReportId).single();
                setDone({ id: editReportId, number: data?.report_number ?? null });
            } else {
                const { data, error } = await supabase.rpc("save_inventory_sale", {
                    p_report_id: editReportId,
                    p_branch_id: branchId,
                    p_receptionist_id: employeeId,
                    p_contract_id: contractId || null,
                    p_total_price: netTotal,
                    p_selected_services: payload as Json,
                    p_lines: inventoryLines,
                });
                if (error) throw error;
                const saved = Array.isArray(data) ? data[0] : data;
                if (!saved?.id) throw new Error("لم يرجع النظام رقم الفاتورة بعد الحفظ.");
                setDone({ id: saved.id, number: saved.report_number ?? null });
            }
            showSuccess("تم الحفظ", "تم تسجيل البيع بنجاح.");
        } catch (err: unknown) {
            console.error(err);
            showError("خطأ", "فشل حفظ البيع: " + (err instanceof Error ? err.message : String(err)));
        } finally {
            setLoading(false);
        }
    };

    const resetForNew = () => {
        setDone(null);
        setEditReportId(null);
        setHasLegacyManualSale(false);
        setOriginalAccountedAt(null);
        setCustomerName("");
        setCustomerPhone("");
        setContractId(contractFromUrl);
        setProducts([]);
        setSearch("");
        setDiscount("");
        router.replace(contractFromUrl ? `/reception?sale=1&contract=${contractFromUrl}` : "/reception?sale=1");
    };

    // ---------- Success screen ----------
    if (done) {
        const validProducts = products.filter((p) => p.name.trim());
        return (
            <div className="p-6 md:p-8 font-ibm" dir="rtl">
                <div className="max-w-xl mx-auto text-center space-y-6 animate-fade-in print:hidden">
                    <div className="w-20 h-20 rounded-full bg-emerald-500/10 text-emerald-400 flex items-center justify-center mx-auto">
                        <CheckCircle2 size={48} />
                    </div>
                    <div>
                        <h2 className="text-3xl font-display font-bold text-foreground mb-2">تم تسجيل البيع!</h2>
                        <p className="text-muted-foreground">
                            رقم الفاتورة: <span className="font-mono font-bold text-rose-400">#{done.number}</span>
                            {discountValue > 0 && <> • الخصم: <span className="font-bold text-amber-400">{discountValue.toLocaleString()}</span></>}
                            {" "}• الصافي: <span className="font-bold text-emerald-400">{netTotal.toLocaleString()}</span>
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-3">
                        <button onClick={() => window.print()} className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl transition-all shadow-lg shadow-emerald-500/20">
                            <Printer size={18} /> طباعة الفاتورة
                        </button>
                        <button onClick={resetForNew} className="flex items-center gap-2 px-5 py-2.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-xl transition-all">
                            <ShoppingCart size={18} /> بيع جديد
                        </button>
                        <button onClick={onClose} className="px-5 py-2.5 bg-muted hover:bg-muted/80 text-foreground font-bold rounded-xl transition-all border border-border">
                            رجوع للسجل
                        </button>
                    </div>
                </div>

                {/* Printable invoice */}
                <div className="hidden print:block text-black bg-white p-8" dir="rtl" style={{ fontFamily: "'IBM Plex Sans Arabic', sans-serif" }}>
                    <div className="flex items-center justify-between border-b-2 border-black pb-4 mb-6">
                        <div>
                            <h1 className="text-2xl font-black">هندسة السيارات</h1>
                            <p className="text-sm">فاتورة بيع منتج — {branchName}</p>
                        </div>
                        <div className="text-left text-sm">
                            <p>رقم الفاتورة: #{done.number}</p>
                            <p>التاريخ: {new Date().toLocaleDateString("en-GB")}</p>
                        </div>
                    </div>
                    {(customerName || customerPhone) && (
                        <p className="mb-4 text-sm font-bold">العميل: {customerName || "—"}{customerPhone ? ` • ${customerPhone}` : ""}</p>
                    )}
                    <table className="w-full text-right border-collapse text-sm">
                        <thead>
                            <tr className="border-b-2 border-black">
                                <th className="p-2 border border-gray-400">المنتج</th>
                                <th className="p-2 border border-gray-400">الكمية</th>
                                <th className="p-2 border border-gray-400">السعر</th>
                                <th className="p-2 border border-gray-400">الإجمالي</th>
                            </tr>
                        </thead>
                        <tbody>
                            {validProducts.map((p, i) => {
                                const q = parseFloat(p.qty) || 0;
                                const pr = parseFloat(p.price) || 0;
                                return (
                                    <tr key={i}>
                                <td className="p-2 border border-gray-400">{p.name}{p.packageUnit ? ` — ${p.packageUnit}` : ""}</td>
                                        <td className="p-2 border border-gray-400 text-center">{q.toLocaleString()}</td>
                                        <td className="p-2 border border-gray-400 text-center">{pr.toLocaleString()}</td>
                                        <td className="p-2 border border-gray-400 text-center">{(q * pr).toLocaleString()}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                        <tfoot>
                            {discountValue > 0 && (
                                <>
                                    <tr className="border-t-2 border-black font-bold">
                                        <td className="p-2 border border-gray-400" colSpan={3}>الإجمالي قبل الخصم</td>
                                        <td className="p-2 border border-gray-400 text-center">{total.toLocaleString()}</td>
                                    </tr>
                                    <tr className="font-bold">
                                        <td className="p-2 border border-gray-400" colSpan={3}>الخصم</td>
                                        <td className="p-2 border border-gray-400 text-center">- {discountValue.toLocaleString()}</td>
                                    </tr>
                                </>
                            )}
                            <tr className="border-t-2 border-black font-black">
                                <td className="p-2 border border-gray-400" colSpan={3}>{discountValue > 0 ? "الصافي المطلوب" : "الإجمالي الكلي"}</td>
                                <td className="p-2 border border-gray-400 text-center">{netTotal.toLocaleString()}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>
        );
    }

    // ---------- Form ----------
    const canPickBranch = !editId && branches.length > 1 && (employeeRole === "Owner" || employeeRole === "Admin" || !employeeBranchId);
    const netShown = discountError || netTotal < 0 ? "—" : fmt(netTotal);
    const saveLabel = editReportId ? "حفظ التعديلات" : "تسجيل البيع";
    const legacyEdit = !!(editReportId && hasLegacyManualSale);
    return (
        <div className="p-4 md:p-8 pb-28 md:pb-8 animate-fade-in font-ibm" dir="rtl">
            <div className="max-w-7xl mx-auto space-y-6">
                {/* Header: back, title and the branch on one line */}
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-4 min-w-0">
                        <button onClick={async () => { if (await mayLeave()) onClose(); }} className="p-2 bg-muted hover:bg-rose-500 hover:text-white rounded-xl transition-colors border border-border shrink-0" title="رجوع إلى السجل">
                            <ArrowRight size={22} />
                        </button>
                        <div className="min-w-0">
                            <h1 className="text-2xl md:text-3xl font-display font-bold text-foreground flex items-center gap-3">
                                <ShoppingCart className="text-emerald-500 shrink-0" size={30} />
                                {editReportId ? "تعديل بيع منتج" : "بيع منتج"}
                            </h1>
                            <p className="text-muted-foreground text-sm mt-1">بيع مباشر من مخزن {branchName || "الفرع"}، بدون فحص أو فني.</p>
                        </div>
                    </div>
                    {/* A saved sale stays in its branch (the database refuses moving it), so no picker while editing. */}
                    {canPickBranch && (
                        <label className="flex items-center gap-2 text-sm text-muted-foreground">
                            الفرع
                            <select aria-label="فرع البيع" value={selectedBranchId} onChange={(e) => changeBranch(e.target.value)} className="bg-card border border-border rounded-xl px-4 py-2.5 min-w-[10rem] text-sm font-bold text-foreground focus:outline-none focus:border-emerald-500/50 cursor-pointer">
                                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                            </select>
                        </label>
                    )}
                </div>

                <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_22rem] gap-6 items-start">
                    {/* Search and lines */}
                    <section className="glass-card rounded-2xl border border-border p-4 md:p-6 space-y-5 min-w-0">
                        {stockLoaded && inventoryProducts.length === 0 ? (
                            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
                                لا توجد مواد في مخزن {branchName || "هذا الفرع"} بعد. تُضاف من «المخزن الموحد» ← «استيراد وتحديث»، ثم تظهر هنا للبيع.
                            </p>
                        ) : (
                            <div className="flex gap-3">
                                <div className="relative flex-1 min-w-0">
                                    <Search size={20} className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                                    <input ref={searchRef} value={search} aria-label="بحث في المخزن" placeholder="ابحث بالاسم أو الرقم..."
                                        onChange={(e) => { setSearch(e.target.value); setShowHits(true); }}
                                        onFocus={() => setShowHits(true)} onBlur={() => setTimeout(() => setShowHits(false), 200)}
                                        onKeyDown={(e) => { if (e.key === "Enter" && search.trim() && hits[0]) { e.preventDefault(); addItem(hits[0]); } else if (e.key === "Escape" && showHits) { e.stopPropagation(); setShowHits(false); } }}
                                        className="input-field w-full h-14 text-base" style={{ paddingRight: "3rem" }} />
                                    {showHits && stockLoaded && (
                                        <div className="suggestion-dropdown scrollbar-thin">
                                            {hits.length === 0 ? <div className="p-4 text-sm text-muted-foreground">لا توجد مادة بهذا الاسم أو الرقم في مخزن الفرع.</div>
                                                : hits.map(item => {
                                                    const unit = startUnitFor(item);
                                                    const price = priceForUnit(item, unit);
                                                    return (
                                                        <button key={item.id} type="button" className="suggestion-item" onMouseDown={(e) => { e.preventDefault(); addItem(item); }}>
                                                            <span className="flex-1 min-w-0 text-right">
                                                                <span className="block font-bold truncate">{item.name}</span>
                                                                <span className="block text-xs text-muted-foreground mt-0.5">
                                                                    {item.item_code && <span dir="ltr" className="font-mono">{item.item_code}</span>}
                                                                    {item.item_code && " · "}{price === null ? "السعر غير محدد" : `${fmt(price)} د.ع / ${unit}`}
                                                                </span>
                                                            </span>
                                                            {isServiceKind(item)
                                                                ? <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-xs font-bold text-muted-foreground">خدمة</span>
                                                                : Number(item.quantity) > 0
                                                                ? <span className="suggestion-price shrink-0">{formatInventoryStock(item)}</span>
                                                                : <span className="shrink-0 rounded-full bg-amber-500/10 px-2.5 py-1 text-xs font-bold text-amber-400">نافد{Number(item.quantity) < 0 ? ` (${formatInventoryStock(item)})` : ""} — يُباع بالسالب</span>}
                                                        </button>
                                                    );
                                                })}
                                        </div>
                                    )}
                                </div>
                                <button type="button" onClick={() => hits[0] && search.trim() && addItem(hits[0])} disabled={!search.trim() || hits.length === 0}
                                    className="h-14 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-2 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed">
                                    <Plus size={20} /> <span className="hidden sm:inline">إضافة</span>
                                </button>
                            </div>
                        )}

                        {/* Lines */}
                        <div className="@container rounded-2xl border border-border overflow-hidden">
                            <div className="hidden @min-[52rem]:grid @min-[52rem]:grid-cols-[minmax(0,1fr)_8.5rem_8rem_7rem_7.5rem_2.5rem] gap-3 items-center px-4 py-3 bg-muted/30 text-sm font-bold text-muted-foreground">
                                <span>المادة</span><span className="text-center">التعبئة</span><span className="text-center">الكمية</span>
                                <span className="text-center">السعر</span><span className="text-center">المجموع</span><span />
                            </div>
                            {products.length === 0 && (
                                <p className="p-10 text-center text-muted-foreground">ابحث عن مادة وأضفها للفاتورة.</p>
                            )}
                            {products.map((p, i) => {
                                const item = itemOf(p.inventory_id);
                                const options = item ? packagingOptionsFor(item) : [];
                                const qty = parseFloat(p.qty) || 0;
                                const price = parseFloat(p.price) || 0;
                                const available = item ? availableOf(item) : 0;
                                const goesNegative = !!item && !isServiceKind(item) && usedOf(item) > available;
                                const needsReason = (!!p.inventory_id || legacyEdit) && !!p.name.trim() && !(price > 0);
                                const del = (
                                    <button type="button" onClick={() => removeProduct(i)} aria-label="حذف المادة" title="حذف"
                                        className="w-9 h-9 rounded-lg flex items-center justify-center text-rose-400 bg-rose-500/10 border border-rose-500/20 hover:bg-rose-600 hover:text-white transition-colors shrink-0">
                                        <Trash2 size={16} />
                                    </button>
                                );
                                return (
                                    <div key={i} data-sale-line className="grid grid-cols-3 @min-[34rem]:grid-cols-4 @min-[52rem]:grid-cols-[minmax(0,1fr)_8.5rem_8rem_7rem_7.5rem_2.5rem] gap-3 items-end @min-[52rem]:items-center px-4 py-4 border-t border-border first:border-t-0 @min-[52rem]:first:border-t">
                                        {/* item */}
                                        <div className="col-span-3 @min-[34rem]:col-span-4 @min-[52rem]:col-span-1 self-center flex items-start justify-between gap-3 min-w-0">
                                            <div className="min-w-0 flex-1">
                                                {p.inventory_id ? (
                                                    <>
                                                        <p className="font-bold text-foreground leading-snug">{p.name}</p>
                                                        {item?.item_code && <p className="text-xs text-muted-foreground font-mono mt-0.5 text-right" dir="ltr">{item.item_code}</p>}
                                                    </>
                                                ) : (
                                                    <input type="text" value={p.name} onChange={(e) => updateProduct(i, "name", e.target.value)} aria-label="اسم المنتج" className="input-field w-full h-10" />
                                                )}
                                            </div>
                                            <div className="@min-[52rem]:hidden">{del}</div>
                                        </div>
                                        {/* packaging */}
                                        <div className="text-center">
                                            <span className="@min-[52rem]:hidden block text-xs text-muted-foreground mb-1">التعبئة</span>
                                            {p.inventory_id && item && options.length > 1 ? (
                                                <select aria-label="التعبئة" value={p.packageUnit || ""} onChange={(e) => selectPackageUnit(i, item.id, e.target.value)} className="input-field w-full h-10 text-sm cursor-pointer">
                                                    {options.map(option => (
                                                        <option key={option.unit} value={option.unit} disabled={option.price === null}>
                                                            {option.unit}{option.price === null ? " (بلا سعر)" : ""}
                                                        </option>
                                                    ))}
                                                </select>
                                            ) : <span className="h-10 flex items-center justify-center text-sm font-bold text-foreground">{p.packageUnit || "—"}</span>}
                                        </div>
                                        {/* quantity */}
                                        <div className="text-center">
                                            <span className="@min-[52rem]:hidden block text-xs text-muted-foreground mb-1">الكمية</span>
                                            <div className="flex items-center h-10 rounded-xl border border-border overflow-hidden bg-background/40">
                                                <button type="button" onClick={() => stepQty(i, 1)} aria-label="زيادة الكمية" className="w-9 h-full flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground"><Plus size={15} /></button>
                                                <input type="text" inputMode="decimal" aria-label="الكمية" value={withCommasDecimal(p.qty)} onChange={(e) => updateProduct(i, "qty", decimalsOnly(e.target.value))}
                                                    className="flex-1 min-w-0 h-full bg-transparent text-center font-bold outline-none border-x border-border" />
                                                <button type="button" onClick={() => stepQty(i, -1)} aria-label="إنقاص الكمية" className="w-9 h-full flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground"><Minus size={15} /></button>
                                            </div>
                                        </div>
                                        {/* price */}
                                        <div className="text-center">
                                            <span className="@min-[52rem]:hidden block text-xs text-muted-foreground mb-1">السعر</span>
                                            {p.inventory_id && !(item && isServiceKind(item)) ? <span className="h-10 flex items-center justify-center font-bold text-foreground">{fmt(price)}</span>
                                                : <input type="text" inputMode="decimal" aria-label={`سعر ${p.name || "المنتج"}`} value={withCommasDecimal(p.price)} onChange={(e) => updateProduct(i, "price", decimalsOnly(e.target.value))} placeholder="0" className="input-field w-full h-10 text-center" />}
                                        </div>
                                        {/* line total */}
                                        <div className="hidden @min-[34rem]:block text-center">
                                            <span className="@min-[52rem]:hidden block text-xs text-muted-foreground mb-1">المجموع</span>
                                            <span className="h-10 flex items-center justify-center font-black text-foreground">{fmt(qty * price)}</span>
                                        </div>
                                        <div className="hidden @min-[52rem]:flex justify-center">{del}</div>
                                        {/* notes under the line */}
                                        {(goesNegative || needsReason) && (
                                            <div className="col-span-3 @min-[34rem]:col-span-4 @min-[52rem]:col-span-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                                                {goesNegative && item && (
                                                    <span className="flex items-center gap-1.5 font-bold text-amber-400">
                                                        <AlertTriangle size={14} /> الرصيد {formatInventoryStock({ ...item, quantity: available })} — يصبح بالسالب
                                                    </span>
                                                )}
                                                {needsReason && (
                                                    <span className="flex items-center gap-2">
                                                        <span className="font-bold text-rose-400">السعر صفر، السبب:</span>
                                                        <select aria-label="سبب السعر صفر" value={p.freeReason || ""} onChange={(e) => updateProduct(i, "freeReason", e.target.value)}
                                                            className={`input-field h-8 py-0 text-xs w-28 ${p.freeReason ? "" : "border-rose-500/60"}`}>
                                                            <option value="">اختر</option>
                                                            <option value="هدية">هدية</option>
                                                            <option value="ضمان">ضمان</option>
                                                        </select>
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                        <div className="@min-[34rem]:hidden col-span-3 flex items-center justify-between text-sm border-t border-border/50 pt-3">
                                            <span className="text-muted-foreground">المجموع</span><span className="font-black text-foreground">{fmt(qty * price)} د.ع</span>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </section>

                    {/* Summary */}
                    <aside className="glass-card rounded-2xl border border-border p-5 md:p-6 space-y-5 xl:sticky xl:top-6">
                        <h2 className="text-lg font-bold flex items-center gap-2"><Receipt className="text-emerald-500" size={22} /> ملخص البيع</h2>
                        <div className="space-y-3">
                            <div className="space-y-1.5">
                                <label htmlFor="sale-customer" className="text-xs font-bold text-muted-foreground">اسم العميل (اختياري)</label>
                                <input id="sale-customer" type="text" value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="عميل نقدي" className="input-field w-full h-11" />
                            </div>
                            <div className="space-y-1.5">
                                <label htmlFor="sale-phone" className="text-xs font-bold text-muted-foreground">رقم الهاتف (اختياري)</label>
                                <input id="sale-phone" type="text" inputMode="numeric" dir="ltr" value={customerPhone} onChange={(e) => setCustomerPhone(digitsOnly(e.target.value))} placeholder="07XXXXXXXXX" className="input-field w-full h-11 text-right" />
                            </div>
                            <ContractBanner label="بيع مواد" contracts={contracts} contractId={contractId} />
                        </div>
                        <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-3">
                            <div className="flex items-center justify-between"><span className="text-muted-foreground">المجموع</span><span className="font-bold text-lg">{fmt(total)} <span className="text-xs font-normal">د.ع</span></span></div>
                            <div className="flex items-center justify-between gap-3">
                                <label htmlFor="sale-discount" className="text-muted-foreground">الخصم</label>
                                <input id="sale-discount" type="text" inputMode="numeric" dir="ltr" value={withCommasDecimal(discount)} onChange={(e) => setDiscount(decimalsOnly(e.target.value))} placeholder="0" className="input-field w-32 h-10 text-center font-bold" />
                            </div>
                            {discountError && <p role="alert" className="text-xs font-bold text-rose-400">{discountError}</p>}
                            <div className="border-t border-border pt-3 flex items-center justify-between">
                                <span className="text-lg font-bold">الصافي</span>
                                <span className="text-2xl font-black text-emerald-400">{netShown} <span className="text-sm">د.ع</span></span>
                            </div>
                        </div>
                        <button onClick={handleSave} disabled={loading || products.length === 0} className="hidden md:flex w-full py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-lg items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 disabled:opacity-50 disabled:cursor-not-allowed">
                            {loading ? <><Loader2 className="animate-spin" size={22} /> جاري الحفظ...</> : <><ShoppingCart size={22} /> {saveLabel}</>}
                        </button>
                        <button onClick={async () => { if (await mayLeave()) onClose(); }} className="hidden md:block w-full py-3 rounded-2xl border border-border hover:bg-muted font-bold text-muted-foreground">إلغاء</button>
                    </aside>
                </div>
            </div>

            {/* Phones: the net and the save button stay at the bottom of the screen */}
            <div className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-border bg-background/95 backdrop-blur-xl p-3 flex items-center gap-3">
                <div className="shrink-0">
                    <p className="text-xs text-muted-foreground">الصافي</p>
                    <p className="text-lg font-black text-emerald-400 leading-tight">{netShown}</p>
                </div>
                <button onClick={handleSave} disabled={loading || products.length === 0} className="flex-1 h-12 rounded-xl bg-emerald-600 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                    {loading ? <Loader2 className="animate-spin" size={20} /> : <ShoppingCart size={20} />} {saveLabel}
                </button>
            </div>
        </div>
    );
}
