"use client";

// «رقابة المخزن»: a sub-tab of «الرقابة الإدارية» (/oversight), Owner and Admin only (owner, 2026-12-21: taken
// out of «الملخص المخزني»). Same content as before: inventory_oversight (20261257), four screens kept in the
// address (?sub=inventory&view=…&who=…), the period in ?days=. The branch is the sidebar's branch.
import { RefreshCw } from "lucide-react";
import { OversightTab } from "@/app/inventory/summary/Oversight";
import { Pills, rpcCache } from "@/app/inventory/summary/shared";
import { setUrlQuery, useUrlQuery } from "@/lib/useUrlQuery";
import { useState } from "react";

const DAYS = [30, 90, 365];

export function InventoryOversight({ branches, branch, setBranch }: { branches: { id: string; name: string }[]; branch: string; setBranch: (id: string) => void }) {
    const q = useUrlQuery();
    const daysQ = Number(q.get("days"));
    const days = DAYS.includes(daysQ) ? daysQ : 30;
    const [tick, setTick] = useState(0);
    const branchName = (id: string) => branches.find(b => b.id === id)?.name ?? "—";
    return <div className="space-y-4">
        <section className="glass-card rounded-2xl p-3 md:p-4 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-4 gap-y-2">
            <Pills size="sm" scroll label="الفرع" value={branch} onChange={setBranch}
                options={[{ v: "", label: "كل الفروع" }, ...branches.map(b => ({ v: b.id, label: b.name }))]} />
            <div className="flex items-center gap-2 sm:contents">
                <div className="flex-1 min-w-0"><Pills size="sm" scroll label="الفترة" value={days} onChange={d => setUrlQuery({ days: d === 30 ? null : d }, { replace: true })}
                    options={DAYS.map(d => ({ v: d, label: `${d} يوم` }))} /></div>
                <button type="button" onClick={() => { rpcCache.clear(); setTick(t => t + 1); }} className="sm:ms-auto p-2 rounded-xl bg-muted border border-border shrink-0" title="تحديث" aria-label="تحديث">
                    <RefreshCw size={16} /></button>
            </div>
        </section>
        <OversightTab key={tick} ctx={{ branch, days, branchName }} q={q} />
    </div>;
}
