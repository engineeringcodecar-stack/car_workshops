"use client";

// «مهامي» at the top of the dashboard (Abbas, 2026-12-06): today's open tasks of the signed-in
// employee with their progress, and a link to the full page. Nothing shows without an employee record.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ListTodo } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";

type Task = { id: string; title: string; due_date: string | null; status: string; source: string | null; auto_target: number | null; auto_done: number | null; auto_unit: string | null };
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export default function MyTasksPanel() {
    const { employeeId } = useAuth();
    const [tasks, setTasks] = useState<Task[] | null>(null);

    const load = useCallback(async () => {
        if (!employeeId) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- employee_tasks / the rpc are newer than the generated types
        await Promise.resolve((supabase as any).rpc("refresh_my_sales_tasks")).catch(() => null);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data } = await (supabase as any).from("employee_tasks").select("id,title,due_date,status,source,auto_target,auto_done,auto_unit")
            .eq("employee_id", employeeId).is("deleted_at", null).neq("status", "مكتملة")
            .order("due_date", { ascending: true, nullsFirst: false }).order("created_at", { ascending: false }).limit(8);
        setTasks((data || []) as Task[]);
    }, [employeeId]);
    useEffect(() => {
        load(); // eslint-disable-line react-hooks/set-state-in-effect -- loads once the account is known
        const again = () => { load(); };
        window.addEventListener("tasks-changed", again);
        return () => window.removeEventListener("tasks-changed", again);
    }, [load]);

    if (!employeeId || tasks === null) return null;
    const today = dayOf(new Date());

    return <section className="glass-card p-5 rounded-2xl border-border bg-card/80">
        <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="font-bold text-lg flex items-center gap-2"><ListTodo size={20} className="text-cyan-400" />مهامي{tasks.length > 0 && <span className="min-w-6 h-6 px-1.5 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center">{tasks.length}</span>}</h2>
            <Link href="/my/tasks" className="text-sm text-cyan-400 hover:underline">كل المهام</Link>
        </div>
        {tasks.length === 0 ? <p className="text-sm text-muted-foreground">ممتاز، ماكو مهام مفتوحة.</p>
            : <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{tasks.map(t => {
                const late = !!t.due_date && t.due_date < today;
                const target = Number(t.auto_target || 0), done = Number(t.auto_done || 0);
                return <Link key={t.id} href="/my/tasks" className={`block rounded-xl border p-3 hover:bg-muted/30 ${late ? "border-rose-500/40" : "border-border"}`}>
                    <div className="font-bold text-sm leading-relaxed">{t.title}</div>
                    {t.source === "auto" && target > 0 ? <div className="mt-2"><div className="h-2 bg-muted rounded-full overflow-hidden"><div className="h-full bg-violet-500" style={{ width: `${Math.min(100, Math.round(done / target * 100))}%` }} /></div>
                        <div className="text-xs text-muted-foreground mt-1">{done.toLocaleString("en-US")} من {target.toLocaleString("en-US")} {t.auto_unit || ""}</div></div>
                        : <div className={`text-xs mt-1 ${late ? "text-rose-400 font-bold" : "text-muted-foreground"}`}>{t.due_date ? `${late ? "متأخرة • " : t.due_date === today ? "اليوم • " : ""}${t.due_date}` : "بدون موعد"}</div>}
                </Link>; })}</div>}
    </section>;
}
