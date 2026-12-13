"use client";

// «دوامي» is off (shifts come from the fingerprint device); old links land on «حسابي الشخصي».
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

export default function MyShiftRedirect() {
    const router = useRouter();
    useEffect(() => { router.replace("/my/profile"); }, [router]);
    return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>;
}
