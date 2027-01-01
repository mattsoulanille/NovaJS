/**
 * The messages between a page hosting its own game data and the service
 * worker (pwa/service_worker.ts, client/byo/local_data_host.ts).
 */

/** page -> SW: "I host data with this fingerprint" (acked on the port). The
 * fingerprint here is the mount's cacheKey, which also names its 3D models. */
export const BYO_HOST = 'byo-host';
/** SW -> page: "answer this request" (answered on the port). */
export const BYO_REQUEST = 'byo-request';

export interface ByoHostMessage {
    type: typeof BYO_HOST;
    fingerprint: string;
}

export interface ByoRequestMessage {
    type: typeof BYO_REQUEST;
    method: string;
    pathname: string;
    body?: string;
}

/**
 * The query parameter a hosting page appends to its workers' script URLs
 * (the simulation worker), naming itself: the service worker sees a
 * dedicated worker's requests under the worker's own client id, and this
 * is how it finds the page whose data the worker plays on.
 */
export const BYO_HOST_PARAM = 'byoHost';
