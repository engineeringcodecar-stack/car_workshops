"use client";

// «الآجل»: every client who still owes, with the total and how old the debt is.
// Data: credit_overview (supabase/migrations/20261241_client_credit.sql). A client opens on
// their page, tab «الحساب» (statement, payments).
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { HandCoins, Loader2, Search, Clock, AlertTriangle, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { StatTile } from "@/components/shared/StatTile";
import { creditOverview, iqd, dmyBaghdad, BUCKET_AR, type Bucket, type CreditOverview } from "@/lib/credit";

const BUCKET_TONE: Record<Bucket, string> = {
    "0-30": "text-emerald-400 bg-emerald-500/10",
    "31-60": "text-amber-400 bg-amber-500/10",
    "60+": "text-rose-400 bg-rose-500/10",
};

export default function CreditPage() {
    const router = useRouter();
    const { employeeBranchId, loading: authLoading } = useAuth();
    const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
    // null = follow the sidebar's branch; "" = every branch.
    const [pick, setPick] = useState<string | null>(null);
    const branch = pick ?? (employeeBranchId || "");
    // The answer for one branch: anything for another branch counts as still loading.
    const [res, setRes] = useState<{ key: string; state: "ok" | "missing" | "error"; data: CreditOverview | null; err: string | null } | null>(null);
    const [q, setQ] = useState("");
    const [sort, setSort] = useState<"balance" | "age">("balance");
    const [bucket, setBucket] = useState<Bucket | null>(null);

    useEffect(() => {
        supabase.from("branches").select("id, name").order("name").then(({ data }) => setBranches(data || []));
    }, []);
    useEffect(() => {
        if (authLoading) return;
        let live = true;
        creditOverview(branch || null).then(r => {
            if (!live) return;
            setRes({ key: branch, state: r.missing ? "missing" : r.error ? "error" : "ok", data: r.data, err: r.error });
        });
        return () => { live = false; };
    }, [branch, authLoading]);
    const state = !res || res.key !== branch ? "loading" : res.state;
    const data = state === "ok" ? res!.data : null;
    const err = res?.err || null;

    const rows = useMemo(() => {
        const t = q.trim().toLowerCase();
        const list = (data?.rows || []).filter(r =>
            (!bucket || r.bucket === bucket) &&
            (!t || r.name?.toLowerCase().includes(t) || (r.phone || "").includes(t)));
        return [...list].sort((a, b) => sort === "balance" ? b.balance - a.balance : b.age_days - a.age_days);
    }, [data, q, sort, bucket]);

    return (
        <div className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl">
            <div className="max-w-[1300px] mx-auto space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <span className="w-11 h-11 rounded-2xl bg-rose-500/10 text-rose-400 flex items-center justify-center"><HandCoins size={22} /></span>
                        <div>
                            <h1 className="text-2xl font-bold">الآجل</h1>
                            <p className="text-xs text-muted-foreground">ديون الزبائن ودفعاتهم. الدفعة تسدّ أقدم فاتورة أولاً.</p>
                        </div>
                    </div>
                    <select value={branch} onChange={e => setPick(e.target.value)} aria-label="الفرع"
                        className="bg-card border border-border rounded-xl px-3 py-2 text-sm font-bold focus:outline-none">
                        <option value="">كل الفروع</option>
                        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                </div>

                {state === "missing" && <div className="glass-card rounded-2xl border border-border p-8 text-center text-sm text-muted-foreground">الآجل غير مفعّل بعد (تحديث قاعدة البيانات ما انطبق).</div>}
                {state === "error" && <div className="glass-card rounded-2xl border border-border p-8 text-center text-sm text-rose-400">{err}</div>}
                {state === "loading" && <div className="flex justify-center py-20"><Loader2 className="animate-spin text-muted-foreground" /></div>}

                {state === "ok" && data && (
                    <>
                        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
                            <StatTile icon={<Wallet size={18} />} tone="text-rose-400 bg-rose-500/10" title="مجموع الآجل" valueClass="text-rose-400"
                                value={<span dir="ltr">{iqd(data.total)}</span>} hint={`${data.clients} زبون`} />
                            {(["0-30", "31-60", "60+"] as Bucket[]).map(b => (
                                <button key={b} onClick={() => setBucket(bucket === b ? null : b)} className={`text-right rounded-2xl ${bucket === b ? "ring-2 ring-rose-500/50" : ""}`} aria-pressed={bucket === b}>
                                    <StatTile icon={b === "60+" ? <AlertTriangle size={18} /> : <Clock size={18} />} tone={BUCKET_TONE[b]} title={BUCKET_AR[b]}
                                        value={<span dir="ltr">{iqd(data.buckets[b])}</span>}
                                        hint={`${data.rows.filter(r => r.bucket === b).length} زبون${bucket === b ? " · مفلتر" : ""}`} />
                                </button>
                            ))}
                        </div>

                        <div className="glass-card rounded-2xl border border-border overflow-hidden">
                            <div className="p-4 border-b border-border flex flex-wrap gap-3 items-center">
                                <div className="relative flex-1 min-w-[200px]">
                                    <Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                                    <input value={q} onChange={e => setQ(e.target.value)} placeholder="بحث بالاسم أو الهاتف"
                                        className="w-full bg-muted/50 border border-border rounded-xl py-2 pr-9 pl-3 text-sm focus:outline-none" />
                                </div>
                                <div className="flex gap-1 text-sm">
                                    <span className="text-muted-foreground self-center ml-1">الترتيب:</span>
                                    {([["balance", "الرصيد"], ["age", "العمر"]] as const).map(([k, l]) => (
                                        <button key={k} onClick={() => setSort(k)} className={`px-3 py-1.5 rounded-lg font-bold border ${sort === k ? "bg-rose-600 border-rose-500 text-white" : "bg-muted/50 border-border text-muted-foreground"}`}>{l}</button>
                                    ))}
                                </div>
                            </div>
                            {rows.length === 0 ? (
                                <p className="p-10 text-center text-sm text-muted-foreground">{data.rows.length === 0 ? "ماكو آجل على أي زبون." : "ماكو نتائج."}</p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <table className="w-full text-sm text-right">
                                        <thead className="bg-muted/40 text-xs text-muted-foreground">
                                            <tr><th className="p-3">الزبون</th><th className="p-3">الهاتف</th><th className="p-3">الرصيد</th><th className="p-3">أقدم دين</th><th className="p-3">العمر</th></tr>
                                        </thead>
                                        <tbody className="divide-y divide-border">
                                            {rows.map(r => (
                                                <tr key={r.client_id} onClick={() => router.push(`/customers/${r.client_id}?tab=account`)}
                                                    className="cursor-pointer hover:bg-muted/40" tabIndex={0}
                                                    onKeyDown={e => { if (e.key === "Enter") router.push(`/customers/${r.client_id}?tab=account`); }}>
                                                    <td className="p-3 font-bold">{r.name}</td>
                                                    <td className="p-3 text-muted-foreground" dir="ltr">{r.phone || "—"}</td>
                                                    <td className="p-3 font-black text-rose-400 whitespace-nowrap" dir="ltr">{iqd(r.balance)}</td>
                                                    <td className="p-3 whitespace-nowrap" dir="ltr">{dmyBaghdad(r.oldest)}</td>
                                                    <td className="p-3 whitespace-nowrap">
                                                        <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${BUCKET_TONE[r.bucket]}`}>{r.age_days} يوم</span>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
