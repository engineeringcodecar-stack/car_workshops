"use client";

// «دوامي» moved into «حسابي الشخصي» (tab «دوامي»); this address stays so old links still work.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

export default function MyShiftRedirect() {
    const router = useRouter();
    useEffect(() => { router.replace("/my/profile?tab=shift"); }, [router]);
    return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
}
