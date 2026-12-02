"use client";

// «نسخة احتياطية كاملة»: every customer, car, work order, branch and employee the signed-in
// account can read, downloaded as one JSON file. (Moved here from the customers page; it now
// lives in الإعدادات.)
import { supabase } from "@/lib/supabase";

type Table = "clients" | "vehicles" | "inspection_reports" | "branches" | "employees";

async function fetchAllRows(table: Table, select: string) {
    // A single select is capped at 1000 rows: page through the whole table.
    const rows: unknown[] = [];
    const PAGE = 1000;
    for (let from = 0; from < 1000000; from += PAGE) {
        // A fixed order, so pages never overlap or skip rows while staff keep working.
        const { data, error } = await supabase.from(table).select(select).order("id").range(from, from + PAGE - 1);
        if (error) throw new Error(`فشل تحميل جدول ${table}: ${error.message}`);
        rows.push(...(data || []));
        if (!data || data.length < PAGE) break;
    }
    return rows;
}

export async function downloadFullBackup() {
    const [clients, vehicles, inspection_reports, branches, employees] = await Promise.all([
        fetchAllRows("clients", "*"),
        fetchAllRows("vehicles", "*"),
        fetchAllRows("inspection_reports", "*"),
        fetchAllRows("branches", "id, name, address, created_at"),
        fetchAllRows("employees", "id, name, username, role, branch_id, phone, created_at"),
    ]);
    const blob = new Blob([JSON.stringify({ backup_version: "1.0", backup_date: new Date().toISOString(), data: { clients, vehicles, inspection_reports, branches, employees } }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `auto_workshop_backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return { clients: clients.length, orders: inspection_reports.length };
}
