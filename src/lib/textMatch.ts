// One rule for searching names in lists held on the page (materials, stock): every word typed must
// appear somewhere in the item, in any order, with one Arabic spelling. So «لكوي رصاصي» finds
// «لكوي مولي 5w30 رصاصي», and «احمد» finds «أحمد» (Abbas, 2026-12-06). The database search of
// work orders follows the same rule (fold_ar / search_work_orders).
import { toLatinDigits } from "@/lib/format";

/** أ/إ/آ/ٱ → ا, ى → ي, ة → ه, Arabic-Indic digits → 0-9, no harakat or tatweel, lower case, single spaces. */
export function foldText(value: unknown): string {
    return toLatinDigits(String(value ?? ""))
        .toLowerCase()
        .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
        .replace(/[ً-ْـ]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

/** The words of a search box, folded. */
export function searchWords(query: string): string[] {
    return foldText(query).split(" ").filter(Boolean);
}

/** True when every word appears in one of the fields (no words: everything matches). */
export function matchesWords(words: string[], ...fields: unknown[]): boolean {
    if (words.length === 0) return true;
    const hay = foldText(fields.filter(f => f !== null && f !== undefined && f !== "").join(" "));
    return words.every(word => hay.includes(word));
}
