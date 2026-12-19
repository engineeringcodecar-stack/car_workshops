"use client";

// The page's query string as state: read with useUrlQuery(), changed with setUrlQuery(). Changes go
// through history.pushState / replaceState (no Next navigation, no refetch of the page), and the
// browser's back and forward buttons, and a reload, bring the same state back.
import { useSyncExternalStore } from "react";

const EVENT = "urlquerychange";

function subscribe(cb: () => void) {
    window.addEventListener("popstate", cb);
    window.addEventListener(EVENT, cb);
    return () => { window.removeEventListener("popstate", cb); window.removeEventListener(EVENT, cb); };
}

/** The current query string, without the «?» ("" on the server). */
export function useUrlQuery(): URLSearchParams {
    const search = useSyncExternalStore(subscribe, () => window.location.search, () => "");
    return new URLSearchParams(search);
}

/**
 * Sets (or, with null / "", removes) some query parameters and keeps the rest.
 * replace: change the current history entry instead of adding one (filters, not screens).
 */
export function setUrlQuery(changes: Record<string, string | number | null | undefined>, opts: { replace?: boolean; drop?: string[] } = {}) {
    const p = new URLSearchParams(window.location.search);
    for (const k of opts.drop ?? []) p.delete(k);
    for (const [k, v] of Object.entries(changes)) {
        if (v == null || v === "") p.delete(k); else p.set(k, String(v));
    }
    const qs = p.toString();
    const url = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    if (url === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
    const state = { ...(window.history.state ?? {}), urlQueryPrev: window.location.search };
    if (opts.replace) window.history.replaceState(window.history.state, "", url);
    else window.history.pushState(state, "", url);
    window.dispatchEvent(new Event(EVENT));
}

/**
 * Goes to the query string `target` (one level up, say). When the entry before this one is exactly
 * that, it steps back through history, so the browser's own back button stays in step; otherwise it
 * adds an entry.
 */
export function goToUrlQuery(target: URLSearchParams) {
    const want = target.toString();
    const prev = (window.history.state?.urlQueryPrev as string | undefined)?.replace(/^\?/, "");
    if (prev !== undefined && prev === want) { window.history.back(); return; }
    const url = `${window.location.pathname}${want ? `?${want}` : ""}${window.location.hash}`;
    window.history.pushState({ ...(window.history.state ?? {}), urlQueryPrev: window.location.search }, "", url);
    window.dispatchEvent(new Event(EVENT));
}
