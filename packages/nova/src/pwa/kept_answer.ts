/** Of the body as it came over the network; a kept one is unpacked. */
const OF_THE_TRANSFER = ['content-encoding', 'content-length', 'transfer-encoding'];

/**
 * A kept answer for whoever asks now. The shell cache has one answer per path,
 * with the URL it was asked for by then; a worker started from it would take
 * that for its own location, and the parse worker's bundle is started as two
 * kinds of worker, told apart by the query (client/byo/sheet_pool.ts). One that
 * is made here has no URL, so the location is what was asked for. That it
 * followed a redirect is gone too, which a page's own load does not take.
 */
export function keptAnswer(kept: Response): Response {
    const headers = new Headers(kept.headers);
    for (const name of OF_THE_TRANSFER) {
        headers.delete(name);
    }
    return new Response(kept.body, { status: kept.status, statusText: kept.statusText, headers });
}
