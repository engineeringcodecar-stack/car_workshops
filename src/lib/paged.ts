/**
 * Every row of a query, fetched 1,000 at a time. PostgREST returns at most 1,000 rows per request
 * whatever .limit() asks for, so a branch with 1,142 stock items silently lost the last 142.
 * `page(from, to)` builds the query with .range(from, to); give it a stable order (e.g. name, id).
 */
export async function fetchAllPaged<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
    const SIZE = 1000;
    const rows: T[] = [];
    for (let from = 0; from < 200000; from += SIZE) {
        const { data, error } = await page(from, from + SIZE - 1);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < SIZE) break;
    }
    return rows;
}
