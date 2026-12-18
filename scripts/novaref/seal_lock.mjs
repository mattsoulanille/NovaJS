/**
 * The drive lock, seen from the driving computer. The lock itself lives on the
 * old Mac (remote/novaref_lock.py): one process there holds it for this
 * novaref, at the other end of an ssh connection that lock_keeper.mjs keeps
 * alive. Nothing here decides who may drive. If the old Mac can't be asked,
 * the answer is no.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Exit code and stderr mark of a guarded command that had no right to run. */
export const LOST_EXIT = 97;
const LOST_MARK = "NOVAREF-LOCK-LOST ";
/** No "hello" from the old Mac in this long: unreachable. */
const HELLO_MS = 45_000;

/** POSIX single-quote a string for a shell. */
export function shq(s) {
    return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

const scripts = new Map();

/**
 * A script of remote/ and where it lives on the old Mac: ~/novaref/lib/
 * <name>-<sha1>.py. A changed script is a new file, so no novaref, old or
 * new, can replace one that another is running. Read once, so editing this
 * checkout doesn't change a run in progress.
 */
export function remoteScript(name, remoteDir) {
    if (!scripts.has(name)) scripts.set(name, readScript(name, remoteDir));
    return scripts.get(name);
}

function readScript(name, remoteDir) {
    const local = path.join(HERE, "remote", name);
    const body = fs.readFileSync(local);
    const sha = createHash("sha1").update(body).digest("hex");
    const root = remoteDir.startsWith("/") ? shq(remoteDir) : `"$HOME"/${shq(remoteDir)}`;
    return { local, body, remote: `${root}/lib/${name.replace(/\.py$/, "")}-${sha}.py`, lib: `${root}/lib` };
}

/** Shell code that reads `size` bytes from stdin into the script's place. */
export function receiveScript({ remote, lib, body }) {
    return `mkdir -p ${lib} && head -c ${body.length} > ${remote}.$$ && ` +
        `[ $(wc -c < ${remote}.$$) -eq ${body.length} ] && mv -f ${remote}.$$ ${remote}`;
}

/** `command` as the old Mac runs it only while `token` holds the lock. */
export function guarded(command, { python, script, token, graceS }) {
    return `${guardPrefix({ python, script, token, graceS })} ${shq(command)}`;
}

export function guardPrefix({ python, script, token, graceS = 10 }) {
    // -S -E: nothing but the stdlib; a quarter off python's start, every time.
    return `${shq(python)} -S -E ${script.remote} guard ${shq(token)} ${graceS} --`;
}

/** What a guard said on stderr when it refused or stopped a command. */
export function lockLoss(stderr) {
    const line = String(stderr).split("\n").find((l) => l.startsWith(LOST_MARK));
    if (line === undefined) return null;
    let info = {};
    try { info = JSON.parse(line.slice(LOST_MARK.length)); } catch { /* the mark is enough */ }
    const now = info.holder && !info.holder.ended ? `; ${who(info.holder)} has it now` : "";
    const why = info.error ?? info.holder?.ended ?? info.last?.ended;
    return { message: `lost the drive lock on the old Mac${why ? ` (${why})` : ""}${now}. ` +
        (info.stopped ? "The running command was stopped." : "The command was not run."), holder: info.holder ?? null };
}

function who(r) {
    return `${r.owner ?? "?"} on ${r.machine ?? "?"} (${r.cmd ?? "?"}, since ${r.start ?? "?"} on its clock)`;
}

/**
 * Takes the lock, waiting up to `spec.wait` seconds in the queue on the old
 * Mac. `sshCommand` is the ssh command line up to and including the target; it
 * must not share a ControlMaster. Resolves to {token, record, after, lost,
 * release}: `lost` settles with a reason if the lock goes away before release,
 * and `release` resolves to that reason, or null if all was well.
 * Rejects with an Error that has `.holder` / `.queue` when someone else drives.
 */
export function acquireSealLock({ sshCommand, python, script, spec, pingMs, onQueued = () => { } }) {
    const silenceMs = spec.silence * 1000;
    // The spec goes through two shells as plain ASCII.
    const json = JSON.stringify(spec).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
    const remote = `[ -f ${script.remote} ] || { echo '{"event":"need"}'; ${receiveScript(script)}; } && ` +
        `exec ${shq(python)} ${script.remote} hold ${shq(json)}`;
    const keeper = spawn(process.execPath, [path.join(HERE, "lock_keeper.mjs"), JSON.stringify({
        ssh: [...sshCommand, remote], script: script.local, silenceMs, pingMs: pingMs ?? silenceMs / 6,
    })], {
        stdio: ["pipe", "pipe", "ignore"],
        // Its own session: Ctrl-C reaches novaref, which then releases.
        detached: true,
    });
    keeper.stdin.on("error", () => { /* its exit is what counts */ });

    return new Promise((resolve, reject) => {
        let state = "connecting";
        let settleLost;
        let problem = "the old Mac did not confirm the release";
        const lost = new Promise((r) => { settleLost = r; });
        const exited = new Promise((r) => { keeper.once("close", r); });
        const fail = (message, extra = {}) => {
            if (state === "failed") return;
            state = "failed";
            clearTimeout(hello);
            keeper.stdin.end();
            reject(Object.assign(new Error(message), extra));
        };
        const hello = setTimeout(() => {
            keeper.kill("SIGKILL");
            fail(`no answer from the old Mac within ${HELLO_MS / 1000} s, so the drive lock could not be taken`);
        }, HELLO_MS);

        /** Gives the lock back and waits until the old Mac has done so. */
        const release = async () => {
            if (state === "held") {
                state = "releasing";
                keeper.stdin.end("release\n");
                setTimeout(() => keeper.kill("SIGKILL"), 8000).unref();
            }
            await exited;
            return problem;
        };

        const onEnd = (reason) => {
            if (state === "held") {
                state = "lost";
                problem = reason;
                settleLost(reason);
            } else if (state === "connecting" || state === "queued") {
                fail(`could not take the drive lock on the old Mac: ${reason}`);
            }
        };
        readline.createInterface({ input: keeper.stdout }).on("line", (line) => {
            const msg = JSON.parse(line);
            if (msg.event === "hello") {
                clearTimeout(hello);
                state = "queued";
            } else if (msg.event === "queued") {
                onQueued(msg);
            } else if (msg.event === "refused") {
                const queue = msg.queue ?? [];
                fail(msg.holder ? `the old Mac is locked by ${who(msg.holder)}`
                    : `the old Mac is queued: ${queue.length} waiting in front (next: ${who(queue[0] ?? {})})`,
                { holder: msg.holder, queue, refused: true });
            } else if (msg.event === "acquired") {
                state = "held";
                resolve({ token: msg.token, record: msg.record, after: msg.after, waitedS: msg.waited_s, lost, release });
            } else if (msg.event === "released") {
                problem = null;
            } else if (msg.event === "error" || msg.event === "lost") {
                if (state === "releasing") problem = msg.error ?? msg.reason;
                onEnd(msg.error ?? msg.reason);
            } else if (msg.event === "closed") {
                onEnd([msg.stderr, msg.reason].filter(Boolean).join("; "));
            }
        });
        keeper.once("error", (e) => onEnd(e.message));
        keeper.once("close", () => onEnd("its keeper process ended"));
    });
}
