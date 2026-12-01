// ── Retry queue ──────────────────────────────────────────────────────────────
// A send that fails (network, Google busy, wrong sheet settings) is queued in
// localStorage and retried on the next sync attempt, so the sheet doesn't miss rows.
// The sheet's script updates the order's own row, so a resend never duplicates it.
const QUEUE_KEY = 'gs_sync_retry_queue';
const MAX_ATTEMPTS = 20;

type QueueEntry = { id: string; attempts: number };

function readQueue(): QueueEntry[] {
    if (typeof window === 'undefined') return [];
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch { return []; }
}

function writeQueue(q: QueueEntry[]) {
    if (typeof window === 'undefined') return;
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch { /* storage full/blocked */ }
}

function enqueue(reportId: string) {
    const q = readQueue();
    const existing = q.find(e => e.id === reportId);
    if (existing) existing.attempts += 1;
    else q.push({ id: reportId, attempts: 1 });
    writeQueue(q.filter(e => e.attempts <= MAX_ATTEMPTS));
}

/** Public entry point: retry anything previously failed, then sync this order. */
export async function syncOrderToGoogleSheets(reportId: string) {
    // Flush queued failures first (oldest first), removing the ones that go through.
    const q = readQueue();
    for (const entry of q) {
        if (entry.id === reportId) continue; // about to send it anyway
        const ok = await doSync(entry.id);
        if (ok !== 'fail') writeQueue(readQueue().filter(e => e.id !== entry.id));
    }
    const result = await doSync(reportId);
    if (result === 'fail') enqueue(reportId);
    else writeQueue(readQueue().filter(e => e.id !== reportId));
}

/**
 * One sync attempt through the server (/api/sheets-sync), which reads the order, sends it to
 * the sheet and reports whether Google accepted it.
 * 'sent' = delivered, 'skip' = sync off or nothing to send, 'fail' = retry later.
 */
async function doSync(reportId: string): Promise<'sent' | 'skip' | 'fail'> {
    try {
        const res = await fetch('/api/sheets-sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reportId }),
        });
        const body = await res.json().catch(() => null) as { status?: string } | null;
        return body?.status === 'sent' ? 'sent' : body?.status === 'skip' ? 'skip' : 'fail';
    } catch {
        return 'fail';
    }
}
