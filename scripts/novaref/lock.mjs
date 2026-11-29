/**
 * The novaref drive lock: one exclusive lock file on the MacBook
 * (~/.config/novaref/lock by default) held around every command that drives
 * the old Mac, so two agents can never send it input, launch the game or
 * swap plug-ins at the same time.
 *
 * The file is created with O_EXCL and holds JSON {pid, owner, host, cmd,
 * start}. A lock whose pid is no longer a live novaref process on this host
 * is stale and is taken over (and the takeover is reported). Node builtins
 * only.
 *
 * WAITING IS A PRIORITY QUEUE (2026-11-28). Every waiter registers a file
 * in `<lock dir>/waiters/` and only the best live waiter may take a free
 * lock, so the hub can reorder the queue without the agents doing anything:
 * `novaref priority <owner> <n>` writes `<lock dir>/priority.json`
 * ({owner: n}), which waiters re-read on every poll. Higher n goes first;
 * equal n goes in enqueue order (FIFO). Owners default to 0. A waiter
 * file whose pid is gone, or is no longer novaref, is ignored and swept.
 * A novaref too old to register simply races as before.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_LOCK_PATH = path.join(os.homedir(), ".config", "novaref", "lock");

/** True if `pid` is a live process on this machine. */
export function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        // EPERM: it exists but belongs to someone else.
        return e.code === "EPERM";
    }
}

/** The command line of a live pid ("" if unknown). */
export function pidCommand(pid) {
    const r = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : "";
}

/**
 * Classifies an existing lock record: "free" (no lock), "stale" (its holder
 * is gone, or the pid was reused by something that is not novaref, or the
 * record is unreadable) or "held".
 */
export function lockVerdict(record, { isAlive = pidAlive, commandOf = pidCommand, hostname = os.hostname() } = {}) {
    if (record === null || record === undefined) return "free";
    if (typeof record !== "object" || !Number.isInteger(record.pid)) return "stale";
    // A lock taken on another machine (shared home dir) cannot be checked:
    // treat it as held.
    if (record.host && record.host !== hostname) return "held";
    if (!isAlive(record.pid)) return "stale";
    const cmd = commandOf(record.pid);
    if (cmd && !/novaref/.test(cmd)) return "stale";
    return "held";
}

/** How long an unreadable lock record is treated as held before it is stale. */
const UNREADABLE_GRACE_MS = 10_000;

function readRecord(lockPath) {
    let text;
    try {
        text = fs.readFileSync(lockPath, "utf8");
    } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
    }
    try {
        return JSON.parse(text);
    } catch {
        return { unreadable: text.slice(0, 200) };
    }
}

function waitersDirOf(lockPath) { return path.join(path.dirname(lockPath), "waiters"); }
function priorityPathOf(lockPath) { return path.join(path.dirname(lockPath), "priority.json"); }

/** The hub's priority table ({owner: n}); {} if absent or unreadable. */
export function readPriorities(lockPath = DEFAULT_LOCK_PATH) {
    try {
        const t = JSON.parse(fs.readFileSync(priorityPathOf(lockPath), "utf8"));
        return t && typeof t === "object" && !Array.isArray(t) ? t : {};
    } catch {
        return {};
    }
}

/** Sets (n a number) or clears (n null) one owner's priority. */
export function setPriority(owner, n, lockPath = DEFAULT_LOCK_PATH) {
    const table = readPriorities(lockPath);
    if (n === null || n === undefined) delete table[owner];
    else table[owner] = n;
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const tmp = `${priorityPathOf(lockPath)}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(table, null, 1) + "\n");
    fs.renameSync(tmp, priorityPathOf(lockPath));
    return table;
}

/**
 * The live waiters, best first: priority (higher first), then enqueue
 * time, then pid. Dead or non-novaref entries are swept.
 */
export function listWaiters({ lockPath = DEFAULT_LOCK_PATH, isAlive, commandOf, hostname = os.hostname(), selfPid = null } = {}) {
    const dir = waitersDirOf(lockPath);
    const prio = readPriorities(lockPath);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const name of names) {
        if (!name.endsWith(".json")) continue;
        const file = path.join(dir, name);
        let rec;
        try { rec = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
        // A caller always counts itself as live (its own command line need
        // not say "novaref", e.g. under the specs).
        const self = selfPid !== null && rec.pid === selfPid && rec.host === hostname;
        if (!self && lockVerdict(rec, { isAlive, commandOf, hostname }) !== "held") {
            try { fs.rmSync(file, { force: true }); } catch { /* raced */ }
            continue;
        }
        const p = Number(prio[rec.owner]);
        out.push({ ...rec, priority: Number.isFinite(p) ? p : 0 });
    }
    out.sort((a, b) => (b.priority - a.priority) || (a.enqueued - b.enqueued) || (a.pid - b.pid));
    return out;
}

/**
 * Takes the lock or throws an Error whose `.holder` is the current record.
 * Waits up to `waitMs` (polling) for a held lock to be released. Returns
 * {release, record, tookOverStale}.
 */
export async function acquireLock({
    lockPath = DEFAULT_LOCK_PATH, owner, cmd, waitMs = 0, pollMs = 1000,
    isAlive, commandOf, hostname = os.hostname(), pid = process.pid,
} = {}) {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const record = {
        pid, owner: owner ?? process.env.NOVAREF_OWNER ?? process.cwd(), host: hostname,
        cmd: cmd ?? null, start: new Date().toISOString(),
    };
    const deadline = Date.now() + waitMs;
    let tookOverStale = null;
    // Join the queue (see the header). Only a caller that is willing to
    // wait queues; a no-wait caller just tries once, as before.
    const waitersDir = waitersDirOf(lockPath);
    const waiterFile = path.join(waitersDir, `${hostname}-${pid}.json`);
    const queued = waitMs > 0;
    const leaveQueue = () => { try { fs.rmSync(waiterFile, { force: true }); } catch { /* gone */ } };
    if (queued) {
        fs.mkdirSync(waitersDir, { recursive: true });
        fs.writeFileSync(waiterFile, JSON.stringify({
            pid, owner: record.owner, host: hostname, cmd: record.cmd, enqueued: Date.now(),
        }) + "\n");
        process.once("exit", leaveQueue);
    }
    const myTurn = () => {
        if (!queued) return true;
        const best = listWaiters({ lockPath, isAlive, commandOf, hostname, selfPid: pid })[0];
        return !best || (best.pid === pid && best.host === hostname);
    };
    try {
    for (;;) {
        if (!myTurn()) {
            if (Date.now() >= deadline) {
                const existing = readRecord(lockPath) ?? {};
                const err = new Error(`the old Mac is queued: waited ${Math.round(waitMs / 1000)} s behind higher-priority or earlier waiters` +
                    ` (holder: pid ${existing.pid ?? "?"}, ${existing.owner ?? "?"})`);
                err.holder = existing;
                throw err;
            }
            await new Promise((r) => setTimeout(r, pollMs));
            continue;
        }
        // Write the whole record to a private temp file, then hard-link it
        // into place: link() fails with EEXIST if the lock exists, and a
        // contender can never read a half-written (empty) lock file. The
        // old open("wx")-then-write left an empty file for a moment, which
        // a contender read as an unreadable, so "stale", record and took
        // over (2026-11-28: two runs on the old Mac at once).
        const tmp = `${lockPath}.tmp-${pid}-${Date.now()}`;
        fs.writeFileSync(tmp, JSON.stringify(record) + "\n", { mode: 0o644 });
        try {
            fs.linkSync(tmp, lockPath);
            fs.rmSync(tmp, { force: true });
            break;
        } catch (e) {
            fs.rmSync(tmp, { force: true });
            if (e.code !== "EEXIST") throw e;
        }
        const existing = readRecord(lockPath);
        let verdict = lockVerdict(existing, { isAlive, commandOf, hostname });
        // An unreadable record may still be one being written by an older
        // novaref (open + write): only call it stale once it has sat
        // unreadable for a while.
        if (verdict === "stale" && existing && existing.unreadable !== undefined) {
            let ageMs = Infinity;
            try { ageMs = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { /* gone */ }
            if (ageMs < UNREADABLE_GRACE_MS) verdict = "held";
        }
        if (verdict === "free") continue; // released between open and read
        if (verdict === "stale") {
            // Rename-then-remove so two contenders can't both delete a
            // fresh lock: only one rename of the stale file succeeds.
            const grave = `${lockPath}.stale-${pid}-${Date.now()}`;
            try {
                fs.renameSync(lockPath, grave);
                fs.rmSync(grave, { force: true });
                tookOverStale = existing;
            } catch { /* someone else got there first */ }
            continue;
        }
        if (Date.now() >= deadline) {
            const err = new Error(`the old Mac is locked by pid ${existing.pid ?? "?"} (${existing.owner ?? "?"}, ` +
                `${existing.cmd ?? "?"}, since ${existing.start ?? "?"})`);
            err.holder = existing;
            throw err;
        }
        await new Promise((r) => setTimeout(r, pollMs));
    }
    } finally {
        if (queued) { leaveQueue(); process.removeListener("exit", leaveQueue); }
    }
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        const now = readRecord(lockPath);
        if (now && now.pid === pid && now.start === record.start) fs.rmSync(lockPath, { force: true });
    };
    return { release, record, tookOverStale };
}

/** The current lock record and its verdict, for `novaref lock`. */
export function lockStatus({ lockPath = DEFAULT_LOCK_PATH, isAlive, commandOf, hostname } = {}) {
    const record = readRecord(lockPath);
    return { path: lockPath, record, verdict: lockVerdict(record, { isAlive, commandOf, hostname }) };
}
