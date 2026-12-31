/**
 * The rejection of a data source that HAS the resource and cannot read
 * it: its bytes are wrong (a plug-in's sprite cut short, a wëap with a
 * guidance there is none of). The files are in memory by then, so it is a
 * property of the data set, like NovaIDNotFoundError: another try gives
 * the same. A failure to read a file, or to reach a server, is not this.
 */
export class BrokenResourceError extends Error {
    constructor(what: string, cause: unknown) {
        const why = cause instanceof Error ? cause.message : String(cause);
        super(`${what} is broken: ${why}`);
        this.name = "BrokenResourceError";
        if (cause instanceof Error && cause.stack) {
            // Where it broke, not where that was noticed. (Not as `cause`,
            // which does not cross from the server's parse worker.)
            this.stack = `${this.name}: ${this.message}\n${cause.stack}`;
        }
    }
}

/** By name as well as class, as isNovaIDNotFoundError and for its reasons. */
export function isBrokenResourceError(e: unknown): e is BrokenResourceError {
    return e instanceof BrokenResourceError
        || (e instanceof Error && e.name === "BrokenResourceError");
}

/**
 * Whether `e` says that memory ran out: the one failure of parsing bytes
 * that are there which is not the bytes' fault. Each browser words it its
 * own way ("Array buffer allocation failed", "Out of memory").
 */
export function isOutOfMemory(e: unknown): boolean {
    return e instanceof Error && /allocat|out of memory/i.test(e.message);
}
