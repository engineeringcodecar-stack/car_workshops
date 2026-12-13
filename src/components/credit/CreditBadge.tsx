"use client";

// «عليه آجل 150,000 د.ع»: information only, it never blocks anything. Shows nothing when the
// client owes nothing, when the account may not see balances, or before credit is set up.
import { useEffect, useState } from "react";
import { HandCoins } from "lucide-react";
import { clientBalances, iqd } from "@/lib/credit";

export function CreditBadge({ clientId, className = "" }: { clientId: string | null | undefined; className?: string }) {
    // Keyed by client, so another client's figure never shows while the new one loads.
    const [got, setGot] = useState<{ id: string; owed: number } | null>(null);
    useEffect(() => {
        let live = true;
        if (clientId) clientBalances([clientId]).then(b => { if (live) setGot({ id: clientId, owed: b?.[clientId] || 0 }); });
        return () => { live = false; };
    }, [clientId]);
    const owed = got && got.id === clientId ? got.owed : 0;
    if (!clientId || owed <= 0) return null;
    return (
        <span role="status" className={`inline-flex items-center gap-1.5 text-sm font-bold px-3 py-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 ${className}`}>
            <HandCoins size={15} /> عليه آجل <span dir="ltr">{iqd(owed)}</span>
        </span>
    );
}
