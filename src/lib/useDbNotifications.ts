"use client";

// Notifications stored in the database (public.notifications, written by wo_transition): the
// signed-in account's unread ones, live through Realtime. The bell is mounted in several places
// (phone and desktop headers), so one shared store loads and subscribes once per account and every
// bell reads from it. Row-level security limits every read and update to the account's own rows.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthProvider";
import { playNotificationSound } from "@/lib/sound";

export type DbNotification = {
    id: string;
    title: string;
    body: string | null;
    link: string | null;
    report_id: string | null;
    created_at: string;
};

type Store = { employeeId: string | null; items: DbNotification[]; channel: any; users: number; listeners: Set<() => void> };
const store: Store = { employeeId: null, items: [], channel: null, users: 0, listeners: new Set() };
const emit = () => store.listeners.forEach(l => l());

async function load(employeeId: string, chime = false) {
    const { data, error } = await (supabase as any)
        .from("notifications")
        .select("id, title, body, link, report_id, created_at")
        .eq("employee_id", employeeId)
        .is("read_at", null)
        .order("created_at", { ascending: false })
        .limit(50);
    if (error || store.employeeId !== employeeId) return;   // table missing (before the migration) or account changed
    const before = new Set(store.items.map(n => n.id));
    store.items = (data || []) as DbNotification[];
    if (chime && store.items.some(n => !before.has(n.id))) playNotificationSound();
    emit();
}

function attach(employeeId: string) {
    if (store.employeeId === employeeId && store.channel) return;
    detach();
    store.employeeId = employeeId;
    load(employeeId);
    store.channel = supabase
        .channel(`notifications_${employeeId}`)
        .on("postgres_changes" as any, { event: "*", schema: "public", table: "notifications", filter: `employee_id=eq.${employeeId}` },
            (payload: any) => load(employeeId, payload?.eventType === "INSERT"))
        .subscribe();
}

function detach() {
    if (store.channel) supabase.removeChannel(store.channel);
    store.channel = null;
    store.employeeId = null;
    store.items = [];
    emit();
}

export function useDbNotifications() {
    const { employeeId } = useAuth();
    const [, force] = useState(0);

    useEffect(() => {
        const listener = () => force(x => x + 1);
        store.listeners.add(listener);
        return () => { store.listeners.delete(listener); };
    }, []);

    useEffect(() => {
        if (!employeeId) return;
        store.users++;
        attach(employeeId);
        return () => {
            store.users--;
            if (store.users <= 0) detach();
        };
    }, [employeeId]);

    const markRead = async (id: string) => {
        store.items = store.items.filter(n => n.id !== id);
        emit();
        await (supabase as any).from("notifications").update({ read_at: new Date().toISOString() }).eq("id", id);
    };

    const markAllRead = async () => {
        const ids = store.items.map(n => n.id);
        if (ids.length === 0) return;
        store.items = [];
        emit();
        await (supabase as any).from("notifications").update({ read_at: new Date().toISOString() }).in("id", ids);
    };

    return { items: employeeId && store.employeeId === employeeId ? store.items : [], markRead, markAllRead };
}
