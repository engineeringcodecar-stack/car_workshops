"use client";

// «قطع من فرع قطع الغيار» on a workshop order: what the parts counter added from its own stock
// (work_order_branch_lines, migration 20261312). Read-only here — the parts branch adds and removes them
// from «قطع لأوامر الورشة». This is the invoice's second part: its money belongs to the parts branch.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { PackagePlus } from "lucide-react";

type Line = { id: string; item_name: string; package_unit: string; quantity: number; unit_price: number; total_price: number; source: { name: string } | null };

const fmt = (n: number) => Math.round(Number(n || 0)).toLocaleString("en-US");

export default function WorkshopPartsLines({ reportId, refreshKey }: { reportId: string; refreshKey?: unknown }) {
    const [lines, setLines] = useState<Line[]>([]);
    useEffect(() => {
        let alive = true;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- newer than the generated types
        (supabase as any).from("work_order_branch_lines")
            .select("id, item_name, package_unit, quantity, unit_price, total_price, source:source_branch_id(name)")
            .eq("report_id", reportId).order("created_at")
            .then(({ data }: { data: Line[] | null }) => { if (alive) setLines(data || []); });
        return () => { alive = false; };
    }, [reportId, refreshKey]);

    if (!lines.length) return null;
    const total = lines.reduce((s, l) => s + Number(l.total_price || 0), 0);
    return (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4">
            <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
                    <PackagePlus className="text-emerald-500" size={20} /> قطع من {lines[0]?.source?.name || "فرع قطع الغيار"}
                </h2>
                <span className="text-sm text-muted-foreground">المجموع <b className="text-emerald-500 text-base">{fmt(total)}</b></span>
            </div>
            <ul className="divide-y divide-border/60 text-sm">
                {lines.map(l => (
                    <li key={l.id} className="py-2 flex items-center justify-between gap-3">
                        <span className="font-bold text-foreground">{l.item_name}</span>
                        <span className="text-muted-foreground shrink-0">{Number(l.quantity)} {l.package_unit} × {fmt(l.unit_price)} = <b className="text-foreground">{fmt(l.total_price)}</b></span>
                    </li>
                ))}
            </ul>
            <p className="text-xs text-muted-foreground mt-2">يضيفها ويشيلها فرع قطع الغيار. مبلغها جزء ثاني بفاتورة الزبون، ويرجع لقطع الغيار.</p>
        </div>
    );
}
