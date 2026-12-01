"use client";

// Escape closes the popup on top, on every page: its «إغلاق»/X button, or else a click on its
// backdrop (the popups close on a backdrop click). A popup that already handles Escape itself
// is left alone: if it is gone a moment later, nothing more is closed.
import { useEffect } from "react";

const CLOSE_BUTTON = 'button[aria-label*="إغلاق"], button[title*="إغلاق"], button[aria-label="Close" i], button[aria-label="close" i]';

function topLayer(): HTMLElement | null {
    const layers = [...document.querySelectorAll<HTMLElement>("div.fixed.inset-0")]
        .filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("aside, header"));
    return layers[layers.length - 1] || null;
}

export default function EscapeCloser() {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            if (document.querySelector(".swal2-container")) return; // the confirm dialogs close themselves
            const layer = topLayer();
            if (!layer) return;
            setTimeout(() => {
                if (!layer.isConnected || layer.getClientRects().length === 0) return;
                const btn = layer.querySelector<HTMLButtonElement>(CLOSE_BUTTON)
                    || [...layer.querySelectorAll<HTMLButtonElement>("button")].find(b => !b.innerText.trim() && b.querySelector("svg.lucide-x"));
                if (btn) btn.click();
                else layer.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            }, 30);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    return null;
}
