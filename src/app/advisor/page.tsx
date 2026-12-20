"use client";

// «المستشار الذكي» on a page of its own: the same advisor as the home page, with more room.
import AdvisorCard from "@/components/advisor/AdvisorCard";

export default function AdvisorPage() {
    return (
        <div className="min-h-screen p-4 md:p-8 font-ibm" dir="rtl">
            <div className="max-w-7xl mx-auto animate-fade-in">
                <AdvisorCard variant="page" />
            </div>
        </div>
    );
}
