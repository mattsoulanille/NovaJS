/**
 * For long work on the server's only thread, which the rooms run on as well:
 * a function to call between its pieces, that lets everything else have its
 * turn once `sliceMs` have passed since the last time, and costs nothing
 * before.
 */
export function makeBreather(sliceMs = 4): () => void | Promise<void> {
    let since = performance.now();
    return () => {
        if (performance.now() - since < sliceMs) {
            return;
        }
        return new Promise<void>(resolve => setImmediate(() => {
            since = performance.now();
            resolve();
        }));
    };
}
