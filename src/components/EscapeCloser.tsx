"use client";

// Escape closes the popup on top, on every page: its «إغلاق»/X button, or else a click on its
// backdrop (the popups close on a backdrop click). A popup that already handles Escape itself
// is left alone: if it is gone a moment later, nothing more is closed.
// A popup someone has typed into asks first, so a stray Escape never throws away unsaved input.
import { useEffect } from "react";
import { showConfirm } from "@/lib/alerts";

const CLOSE_BUTTON = 'button[aria-label*="إغلاق"], button[title*="إغلاق"], button[aria-label="Close" i], button[aria-label="close" i]';
const LAYER = "div.fixed.inset-0";

function topLayer(): HTMLElement | null {
    const layers = [...document.querySelectorAll<HTMLElement>(LAYER)]
        .filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("aside, header"));
    return layers[layers.length - 1] || null;
}

export default function EscapeCloser() {
    useEffect(() => {
        // Popups someone typed into (any input, select or text box inside them) since they opened.
        const edited = new WeakSet<Element>();
        const onInput = (e: Event) => {
            const layer = (e.target as HTMLElement | null)?.closest?.(LAYER);
            if (layer) edited.add(layer);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            // A confirm/alert dialog closes itself; a passing success toast does not block anything.
            if (document.querySelector(".swal2-container .swal2-popup:not(.swal2-toast)")) return;
            const layer = topLayer();
            if (!layer) return;
            setTimeout(async () => {
                if (!layer.isConnected || layer.getClientRects().length === 0) return;
                if (edited.has(layer) && !(await showConfirm("إغلاق النافذة؟", "فيها بيانات مكتوبة لم تُحفظ وستضيع إذا أُغلقت.", "إغلاق بدون حفظ", true))) return;
                if (!layer.isConnected) return;
                const btn = layer.querySelector<HTMLButtonElement>(CLOSE_BUTTON)
                    || [...layer.querySelectorAll<HTMLButtonElement>("button")].find(b => !b.innerText.trim() && b.querySelector("svg.lucide-x"));
                if (btn) btn.click();
                else layer.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            }, 30);
        };
        // A submitted form is saved: closing it afterwards loses nothing.
        const onSubmit = (e: Event) => {
            const layer = (e.target as HTMLElement | null)?.closest?.(LAYER);
            if (layer) edited.delete(layer);
        };
        document.addEventListener("submit", onSubmit, true);
        document.addEventListener("input", onInput, true);
        document.addEventListener("change", onInput, true);
        window.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("submit", onSubmit, true);
            document.removeEventListener("input", onInput, true);
            document.removeEventListener("change", onInput, true);
            window.removeEventListener("keydown", onKey);
        };
    }, []);
    return null;
}
