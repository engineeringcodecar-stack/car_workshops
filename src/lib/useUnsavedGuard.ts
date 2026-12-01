"use client";

// Warns before leaving a form that has unsaved input: closing or reloading the tab (the browser's
// own prompt) and clicking a link inside the app (our confirm, then the navigation goes on).
import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { showConfirm } from "@/lib/alerts";

export const confirmLeave = () =>
    showConfirm("بيانات غير محفوظة", "إذا خرجت الآن ستضيع البيانات اللي كتبتها في هذا النموذج.", "نعم، اخرج بدون حفظ", true);

export function useUnsavedGuard(dirty: boolean) {
    const router = useRouter();
    const dirtyRef = useRef(dirty);
    useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

    useEffect(() => {
        if (!dirty) return;
        const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
        const onClick = (e: MouseEvent) => {
            if (!dirtyRef.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
            if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
            const url = new URL(a.href, window.location.href);
            if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
            e.preventDefault(); e.stopPropagation();
            confirmLeave().then(ok => { if (ok) { dirtyRef.current = false; router.push(url.pathname + url.search + url.hash); } });
        };
        window.addEventListener("beforeunload", onUnload);
        document.addEventListener("click", onClick, true);
        return () => { window.removeEventListener("beforeunload", onUnload); document.removeEventListener("click", onClick, true); };
    }, [dirty, router]);

    /** For the form's own «رجوع» button: true when it is fine to leave. */
    return useCallback(async () => !dirtyRef.current || (await confirmLeave()), []);
}

/** Scrolls the window to the top whenever `key` changes (a form moving to its next step). */
export function useScrollTopOn(key: unknown) {
    const first = useRef(true);
    useEffect(() => {
        if (first.current) { first.current = false; return; }
        window.scrollTo({ top: 0, behavior: "smooth" });
    }, [key]);
}
