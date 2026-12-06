"use client";

// «استيراد من حسابات الدخول»: one HR record for each active login account that has none yet, linked
// to it (account_id), so the two lists stop drifting apart. Name, phone, branch and the role (as the
// job title) come from the account; the wage and monthly hours are left at 0 to fill in afterwards.
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { showError, showSuccess } from "@/lib/alerts";
import { X, Loader2, UserPlus } from "lucide-react";

type Account = { id: string; name: string; phone: string | null; branch_id: string | null; role: string | null };

const ROLE_TITLE: Record<string, string> = {
    Owner: "المالك", Admin: "مدير النظام", BranchManager: "مدير فرع", Supervisor: "مشرف شفت",
    Receptionist: "موظف استقبال", Technician: "فني",
};

/** Next free code in the EMP-001 series (codes typed by hand in other shapes are left alone). */
export function nextCodes(existing: string[], count: number): string[] {
    const used = new Set(existing.map(c => c.trim().toUpperCase()));
    let n = existing.reduce((m, c) => { const x = /^EMP-(\d+)$/i.exec(c.trim()); return x ? Math.max(m, parseInt(x[1], 10)) : m; }, 0);
    const out: string[] = [];
    while (out.length < count) {
        n += 1;
        const code = `EMP-${String(n).padStart(3, "0")}`;
        if (!used.has(code)) out.push(code);
    }
    return out;
}

export default function ImportAccountsModal({ branches, ownBranchOnly = false, onClose, onSaved }: {
    /** ownBranchOnly: a branch account lists only the logins of its branch (the database refuses others). */
    branches: { id: string; name: string }[]; ownBranchOnly?: boolean; onClose: () => void; onSaved: () => void;
}) {
    const [accounts, setAccounts] = useState<Account[] | null>(null);
    const [codes, setCodes] = useState<string[]>([]);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const [{ data: acc, error: e1 }, { data: hr, error: e2 }] = await Promise.all([
                supabase.from("employees").select("id, name, phone, branch_id, role").is("archived_at", null).order("name"),
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- account_id is not in the generated types yet
                (supabase as any).rpc("hr_used_keys"), // every branch's numbers and links, nothing else
            ]);
            if (cancelled) return;
            if (e1 || e2) { showError("خطأ", "تعذّر تحميل حسابات الدخول."); setAccounts([]); return; }
            const hrRows = (hr || []) as { account_id: string | null; employee_code: string }[];
            const linked = new Set(hrRows.map(h => h.account_id).filter(Boolean));
            const free = ((acc || []) as Account[]).filter(a => !linked.has(a.id) && (a.name || "").trim()
                && (!ownBranchOnly || branches.some(b => b.id === a.branch_id)));
            setAccounts(free);
            setCodes(hrRows.map(h => h.employee_code || ""));
            // The owner is not a wage earner: left unticked, can be ticked by hand.
            setPicked(new Set(free.filter(a => a.role !== "Owner").map(a => a.id)));
        })();
        return () => { cancelled = true; };
    }, [branches, ownBranchOnly]); // the parent's state: stable while the window is open

    const branchName = (id: string | null) => branches.find(b => b.id === id)?.name || "بدون فرع";
    const chosen = useMemo(() => (accounts || []).filter(a => picked.has(a.id)), [accounts, picked]);
    const toggle = (id: string) => setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

    const save = async () => {
        if (chosen.length === 0) return;
        setSaving(true);
        const newCodes = nextCodes(codes, chosen.length);
        const rows = chosen.map((a, i) => ({
            full_name: a.name.trim(),
            employee_code: newCodes[i],
            job_title: ROLE_TITLE[a.role || ""] || null,
            branch_id: a.branch_id,
            phone: a.phone?.trim() || null,
            status: "active",
            wage_type: "hourly",
            wage_rate: 0,
            required_monthly_hours: 0,
            account_id: a.id,
        }));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- account_id is not in the generated types yet
        const { error } = await (supabase as any).from("hr_employees").insert(rows);
        setSaving(false);
        if (error) {
            showError("خطأ", error.code === "23505" ? "أحد الحسابات رُبط بموظف للتو أو الرقم الوظيفي مستخدم — أعد فتح النافذة وحاول مجدداً." : "تعذّر الاستيراد. حاول مجدداً.");
            return;
        }
        showSuccess("تم الاستيراد", `أُضيف ${rows.length} موظف مربوط بحساب دخوله. أكمل الأجر والساعات الشهرية لكل واحد.`);
        onSaved();
        onClose();
    };

    return (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" dir="rtl" onClick={onClose}>
            <div className="w-full max-w-lg bg-card border border-border rounded-2xl shadow-2xl flex flex-col max-h-[85vh]" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between p-5 border-b border-border">
                    <h2 className="font-bold text-lg flex items-center gap-2"><UserPlus size={20} className="text-rose-400" /> استيراد من حسابات الدخول</h2>
                    <button onClick={onClose} aria-label="إغلاق" className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"><X size={18} /></button>
                </div>
                <div className="p-5 space-y-3 overflow-y-auto">
                    <p className="text-xs text-muted-foreground">
                        يُنشأ سجل موظف لكل حساب دخول فعّال ليس له سجل بعد، ومربوط به. الاسم والهاتف والفرع والدور من الحساب؛
                        الأجر والساعات الشهرية تبقى صفراً لتُكمل بعدها من «تعديل».
                    </p>
                    {accounts === null ? (
                        <div className="py-8 flex justify-center text-muted-foreground"><Loader2 className="animate-spin" size={24} /></div>
                    ) : accounts.length === 0 ? (
                        <p className="py-6 text-center text-sm text-muted-foreground">كل حسابات الدخول الفعّالة لها سجل موظف.</p>
                    ) : (
                        <>
                            <div className="flex items-center justify-between text-xs">
                                <span className="text-muted-foreground">{accounts.length} حساب بدون سجل موظف</span>
                                <button type="button" className="font-bold text-rose-400 hover:underline"
                                    onClick={() => setPicked(picked.size === accounts.length ? new Set() : new Set(accounts.map(a => a.id)))}>
                                    {picked.size === accounts.length ? "إلغاء الكل" : "تحديد الكل"}
                                </button>
                            </div>
                            <ul className="divide-y divide-border rounded-xl border border-border">
                                {accounts.map(a => (
                                    <li key={a.id}>
                                        <label className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-muted/50">
                                            <input type="checkbox" checked={picked.has(a.id)} onChange={() => toggle(a.id)} className="w-4 h-4 accent-rose-600" />
                                            <span className="flex-1 min-w-0">
                                                <span className="block font-bold text-sm truncate">{a.name.trim()}</span>
                                                <span className="block text-xs text-muted-foreground truncate">
                                                    {ROLE_TITLE[a.role || ""] || a.role || "—"} • {branchName(a.branch_id)}{a.phone ? <> • <span dir="ltr">{a.phone}</span></> : null}
                                                </span>
                                            </span>
                                        </label>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                </div>
                <div className="p-4 border-t border-border flex gap-2 justify-end">
                    <button onClick={onClose} className="px-4 py-2.5 rounded-xl bg-muted border border-border font-bold text-sm">إلغاء</button>
                    <button onClick={save} disabled={saving || chosen.length === 0}
                        className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold text-sm flex items-center gap-2">
                        {saving ? <Loader2 className="animate-spin" size={16} /> : <UserPlus size={16} />} استيراد {chosen.length || ""}
                    </button>
                </div>
            </div>
        </div>
    );
}
