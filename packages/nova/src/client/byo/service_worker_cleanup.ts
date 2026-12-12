/**
 * With the byo flag off (common/client_config.ts byoFor, docs/byo_data.md
 * "The byo flag"), a service worker that an earlier build registered on
 * this origin (a dev or preview build with the flag on) must not keep
 * controlling the site's pages: the game bundle unregisters it at start
 * (browser.ts). The page doing it stays controlled until it unloads, which
 * is harmless (the worker answers a page that mounted no folder from the
 * network); the next load is not controlled. The worker's caches are left
 * alone: they are only caches, and a later flag-on build reuses or drops
 * them itself.
 *
 * Dependency-free, so the specs drive it with a fake container.
 */

/** The subset of `ServiceWorkerContainer` used here. */
export interface ServiceWorkerRegistrations {
    getRegistrations(): Promise<readonly { unregister(): Promise<boolean> }[]>;
}

/**
 * Unregisters every service worker registration of this origin; resolves
 * how many there were and how many unregistered. Never rejects.
 */
export async function unregisterServiceWorkers(
    container: ServiceWorkerRegistrations | undefined =
    typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
): Promise<{ found: number, unregistered: number }> {
    if (!container) {
        return { found: 0, unregistered: 0 };
    }
    try {
        const registrations = await container.getRegistrations();
        const results = await Promise.all(registrations.map(
            r => r.unregister().catch(() => false)));
        const unregistered = results.filter(Boolean).length;
        if (registrations.length > 0) {
            console.info(`Unregistered ${unregistered} of ${registrations.length} `
                + 'service worker(s): this server does not offer the installable app.');
        }
        return { found: registrations.length, unregistered };
    } catch (e) {
        console.warn('Could not unregister the service worker:', e);
        return { found: 0, unregistered: 0 };
    }
}
