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

/** Count one more failed try and move the order to the back, so one order that keeps failing never
 *  holds up the ones queued after it. */
function enqueue(reportId: string) {
    const q = readQueue();
    const existing = q.find(e => e.id === reportId);
    const entry = { id: reportId, attempts: (existing?.attempts || 0) + 1 };
    writeQueue([...q.filter(e => e.id !== reportId), entry].filter(e => e.attempts <= MAX_ATTEMPTS));
}

/** At most this many queued sends are retried per save, so a long outage never turns one save into hundreds of calls. */
const RETRIES_PER_SAVE = 5;
let flushing = false;

/** Public entry point: send this order, then retry a few earlier failures if the sheet is reachable again. */
export async function syncOrderToGoogleSheets(reportId: string) {
    const result = await doSync(reportId);
    if (result === 'fail') {
        // The sheet is not taking sends right now: queue this one and leave the backlog for a later save.
        enqueue(reportId);
        return;
    }
    writeQueue(readQueue().filter(e => e.id !== reportId));
    if (flushing) return; // another save in this tab is already working through the queue
    flushing = true;
    try {
        // Oldest first. Every try counts toward MAX_ATTEMPTS, and the first failure stops the round.
        for (const entry of readQueue().slice(0, RETRIES_PER_SAVE)) {
            const ok = await doSync(entry.id);
            if (ok === 'fail') { enqueue(entry.id); break; }
            writeQueue(readQueue().filter(e => e.id !== entry.id));
        }
    } finally {
        flushing = false;
    }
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
