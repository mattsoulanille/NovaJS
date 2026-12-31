/**
 * What `make` promises, made at the first asking and then kept for good. A
 * failure is not kept: who asks after it has it made anew.
 */
export function keptPromise<T>(make: () => Promise<T>): () => Promise<T> {
    let kept: Promise<T> | undefined;
    return () => {
        if (!kept) {
            const made = make();
            kept = made;
            made.catch(() => {
                if (kept === made) {
                    kept = undefined;
                }
            });
        }
        return kept;
    };
}
