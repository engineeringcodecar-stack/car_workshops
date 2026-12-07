"use client";

// «حسابي الشخصي»: «بياناتي» (the employee's own page, as /employees/[id] shows it), «دوامي» (was
// /my/shift) and «ملخص الشهر» (was «ملخص حسابي» in «أهدافي»). The id comes from the session, never
// from the address. ?tab=shift / ?tab=summary opens a tab directly.
import { useEffect, useState } from "react";
import { BarChart3, Clock, Loader2, UserRound } from "lucide-react";
import { useAuth } from "@/lib/AuthProvider";
import EmployeeProfileView from "@/components/employees/EmployeeProfileView";
import MyShiftView from "@/components/attendance/MyShiftView";
import AccountSummaryView from "@/components/goals/AccountSummaryView";

type Tab = "info" | "shift" | "summary";
const TABS: [Tab, string, React.ReactNode][] = [
    ["info", "بياناتي", <UserRound key="i" size={16} />],
    ["shift", "دوامي", <Clock key="s" size={16} />],
    ["summary", "ملخص الشهر", <BarChart3 key="m" size={16} />],
];
const tabFromUrl = (): Tab => {
    if (typeof window === "undefined") return "info";
    const t = new URLSearchParams(window.location.search).get("tab");
    return t === "shift" || t === "summary" ? t : "info";
};

export default function MyProfilePage() {
    const { employeeId, loading } = useAuth();
    const [tab, setTab] = useState<Tab>("info");
    useEffect(() => { setTab(tabFromUrl()); }, []); // eslint-disable-line react-hooks/set-state-in-effect -- reads ?tab= once in the browser
    const choose = (t: Tab) => {
        setTab(t);
        const url = new URL(window.location.href);
        if (t === "info") url.searchParams.delete("tab"); else url.searchParams.set("tab", t);
        window.history.replaceState(null, "", url.toString());
    };

    if (loading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
    if (!employeeId) return <div className="min-h-screen flex items-center justify-center" dir="rtl"><div className="glass-card p-8 rounded-2xl text-center">لا يوجد ملف موظف مرتبط بهذا الحساب. راجع الإدارة.</div></div>;

    return <main className="min-h-screen p-5 md:p-8 font-ibm" dir="rtl"><div className={`${tab === "info" ? "max-w-6xl" : "max-w-3xl"} mx-auto space-y-5`}>
        <div className="flex flex-wrap gap-2" role="tablist">
            {TABS.map(([k, l, icon]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => choose(k)}
                    className={`px-4 py-2 rounded-xl text-sm font-bold border flex items-center gap-2 ${tab === k ? "bg-rose-600 text-white border-rose-600" : "bg-card text-foreground border-border"}`}>{icon}{l}</button>
            ))}
        </div>
        {tab === "info" && <EmployeeProfileView id={employeeId} embedded />}
        {tab === "shift" && <MyShiftView />}
        {tab === "summary" && <AccountSummaryView />}
    </div></main>;
}
