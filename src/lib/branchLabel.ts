/** A branch name as shown (owner, 2026-12-21): without the word «فرع» in front («فرع قطع الغيار» → «قطع الغيار»).
 *  For display only: the stored name, and every check made on it, stay as they are. */
export function branchLabel(name: string | null | undefined): string {
    return String(name ?? "").replace(/^\s*فرع\s+/, "").trim();
}
