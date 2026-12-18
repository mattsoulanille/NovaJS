// Specs for the drive lock on the old Mac: the real novaref.mjs and the real
// remote/novaref_lock.py, with a stand-in for ssh (fake_ssh.py) and a folder
// as the old Mac. They never touch the network.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOVAREF = path.join(HERE, "..", "novaref.mjs");
const PYTHON = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).stdout?.trim();
const skip = PYTHON ? false : "needs python3";
// One after another: the timed specs assume a process gets to run.
const opts = { skip, concurrency: false };

const made = [];
const drivers = [];
after(() => {
    for (const p of drivers) p.kill("SIGKILL"); // only a failed spec leaves any
    for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, check, ms = 20_000) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await check();
        if (v) return v;
        if (Date.now() > end) assert.fail(`timed out: ${what}`);
        await sleep(20);
    }
}

/** A folder that plays the old Mac, and computers that drive it. */
function world({ silence = 60 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "novaref-seal-"));
    made.push(dir);
    const seal = path.join(dir, "seal");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(seal);
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "ssh"), `#!${PYTHON}\n` + fs.readFileSync(path.join(HERE, "fake_ssh.py"), "utf8"), { mode: 0o755 });

    const machine = (name) => {
        const home = path.join(dir, name);
        fs.mkdirSync(path.join(home, ".config", "novaref"), { recursive: true });
        fs.writeFileSync(path.join(home, ".config", "novaref", "config.json"),
            JSON.stringify({ python: PYTHON, lockSilenceS: silence, machine: name }));
        const env = { ...process.env, HOME: home, FAKE_SEAL: seal, PATH: `${bin}:${process.env.PATH}`,
            PYTHONPATH: path.join(HERE, "stubs"), PYTHONDONTWRITEBYTECODE: "1" };
        for (const k of Object.keys(env)) if (k.startsWith("NOVAREF_")) delete env[k];
        /** Starts novaref there; `done` resolves to {code, result, stderr}. */
        return (args, { owner = name, extra = {} } = {}) => {
            const p = spawn(process.execPath, [NOVAREF, ...args], { env: { ...env, NOVAREF_OWNER: owner, ...extra } });
            drivers.push(p);
            let stdout = "", stderr = "";
            p.stdout.on("data", (d) => { stdout += d; });
            p.stderr.on("data", (d) => { stderr += d; });
            const done = new Promise((resolve) => p.once("close", (code, signal) => {
                let result = null;
                try { result = JSON.parse(stdout.trim().split("\n").at(-1)); } catch { /* killed */ }
                resolve({ code, signal, result, stderr, stdout });
            }));
            return { pid: p.pid, kill: (s) => p.kill(s), done };
        };
    };
    const w = { dir, seal, machine, file: (n) => path.join(dir, n), lockDir: path.join(seal, "novaref", "lock") };
    w.watch = machine("onlooker");
    w.lock = async () => (await w.watch(["lock"]).done).result;
    return w;
}

/** A shell command that says it runs, then runs until `<name>.go` exists. */
const holdUntil = (w, name) => ["lock", "hold", "--", "/bin/bash", "-c",
    `touch '${w.file(name + ".on")}'; while [ ! -e '${w.file(name + ".go")}' ]; do sleep 0.02; done; touch '${w.file(name + ".end")}'`];
const isOn = (w, name) => until(`${name} drives`, () => fs.existsSync(w.file(name + ".on")));
const letGo = (w, name) => fs.writeFileSync(w.file(name + ".go"), "");

/** pids of `pid`'s children whose command line matches. */
function children(pid, re) {
    return spawnSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).stdout.split("\n")
        .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m && Number(m[2]) === pid && re.test(m[3])).map((m) => Number(m[1]));
}

test("seal lock: two computers never drive together, however many contend", opts, async () => {
    const w = world();
    const journal = w.file("journal");
    const crit = w.file("critical");
    // mkdir is atomic, so a second driver inside at once is always seen.
    const body = `mkdir '${crit}' || echo OVERLAP >> '${journal}'; echo in >> '${journal}'; sleep 0.05; rmdir '${crit}'`;
    const machines = [w.machine("fox"), w.machine("vixen")];
    const runs = [];
    for (let i = 0; i < 10; i++) {
        runs.push(machines[i % 2](["lock", "hold", "--lock-wait", "60", "--", "/bin/bash", "-c", body], { owner: `agent-${i}` }).done);
    }
    for (const r of await Promise.all(runs)) assert.equal(r.code, 0, r.stderr + r.stdout);
    assert.deepEqual(fs.readFileSync(journal, "utf8").trim().split("\n"), Array(10).fill("in"));
    const state = await w.lock();
    assert.equal(state.verdict, "free");
    assert.deepEqual(state.queue, []);
});

test("seal lock: killed, cut off and stopped drivers never overlap on the old Mac", opts, async () => {
    const w = world({ silence: 1.5 });
    const journal = w.file("journal");
    // What a driver does there: note its token, unless another one is busy.
    const work = w.file("work.py");
    fs.writeFileSync(work, `import fcntl, os, time
f = open(${JSON.stringify(w.file("busy"))}, "w")
try:
    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    note = os.environ["NOVAREF_LOCK_TOKEN"]
except (IOError, OSError):
    note = "OVERLAP"
with open(${JSON.stringify(journal)}, "a") as j:
    j.write(note + "\\n")
time.sleep(0.15)
`);
    fs.writeFileSync(journal, "");
    const machines = [w.machine("fox"), w.machine("vixen"), w.machine("tod")];
    const N = Number(process.env.NOVAREF_LOCK_DRIVERS ?? 9);
    const stopped = [];
    const pids = [];
    const runs = [];
    for (let i = 0; i < N; i++) {
        const r = machines[i % 3](["lock", "hold", "--lock-wait", "120", "--", "/bin/bash", "-c",
            `touch '${w.file(`d${i}.on`)}'; for k in 1 2 3 4; do ssh x "$NOVAREF_GUARD '${PYTHON} ${work}'" || exit 9; done`], { owner: `d${i}` });
        runs.push(r);
        // Two of three come to harm while they drive, each in its own way.
        pids.push((async () => {
            if (i % 3 === 2) return;
            await until(`d${i} drives`, () => fs.existsSync(w.file(`d${i}.on`)), 120_000);
            await sleep(Math.random() * 600);
            const [keeper] = children(r.pid, /lock_keeper/);
            const [ssh] = keeper ? children(keeper, /\/ssh /) : [];
            const [sig, ...victims] = [["SIGKILL", r.pid], ["SIGKILL", keeper], ["SIGSTOP", ssh], ["SIGSTOP", keeper, ssh],
                ["SIGKILL", ssh]][(i - Math.floor(i / 3)) % 5];
            for (const pid of victims) {
                if (!pid) return; // finished first
                try { process.kill(pid, sig); } catch { return; }
                if (sig === "SIGSTOP") stopped.push(pid);
            }
        })());
    }
    await Promise.all([...pids, ...runs.map((r) => r.done)]);
    for (const pid of stopped) try { process.kill(pid, "SIGCONT"); } catch { /* gone */ }
    for (let i = 2; i < N; i += 3) assert.equal((await runs[i].done).result.ok, true);
    const tokens = fs.readFileSync(journal, "utf8").trim().split("\n");
    assert.ok(!tokens.includes("OVERLAP"));
    // Nobody works again after someone else has.
    const turns = tokens.filter((t, i) => t !== tokens[i - 1]);
    assert.equal(new Set(turns).size, turns.length);
    assert.equal((await w.lock()).verdict, "free");
});

test("seal lock: a second computer is refused and told who drives", opts, async () => {
    const w = world();
    const a = w.machine("fox")(holdUntil(w, "a"), { owner: "agent-a" });
    await isOn(w, "a");
    const r = await w.machine("vixen")(["pilots", "backup"]).done;
    assert.equal(r.code, 1);
    assert.equal(r.result.ok, false);
    assert.equal(r.result.lock_holder.owner, "agent-a");
    assert.equal(r.result.lock_holder.machine, "fox");
    assert.match(r.result.lock_holder.cmd, /^lock hold/);
    assert.equal("token" in r.result.lock_holder, false);
    const state = await w.lock();
    assert.equal(state.verdict, "held");
    assert.equal(state.record.owner, "agent-a");
    letGo(w, "a");
    assert.equal((await a.done).result.ok, true);
    assert.equal((await w.lock()).verdict, "free");
});

test("seal lock: highest priority first, then first come; a dead waiter blocks nobody", opts, async () => {
    const w = world();
    const fox = w.machine("fox"), vixen = w.machine("vixen");
    const a = fox(holdUntil(w, "a"));
    await isOn(w, "a");
    const wait = (m, owner) => m(["lock", "hold", "--lock-wait", "60", "--", "/bin/bash", "-c", `echo ${owner} >> '${w.file("order")}'`], { owner });
    const inQueue = (n) => until(`${n} waiting`, async () => (await w.lock()).queue.length === n);
    const ghost = wait(vixen, "ghost");
    await inQueue(1);
    const runs = [];
    for (const [m, owner] of [[fox, "early"], [vixen, "late"], [vixen, "urgent"]]) {
        runs.push(wait(m, owner));
        await inQueue(runs.length + 1);
    }
    assert.deepEqual((await w.lock()).queue.map((q) => q.owner), ["ghost", "early", "late", "urgent"]);
    // Any computer may set a priority, and it is the same table for all.
    assert.equal((await w.watch(["priority", "urgent", "5"]).done).result.priorities.urgent, 5);
    assert.equal((await vixen(["priority"]).done).result.priorities.urgent, 5);
    ghost.kill("SIGKILL");
    await inQueue(3);
    assert.deepEqual((await w.lock()).queue.map((q) => q.owner), ["urgent", "early", "late"]);
    letGo(w, "a");
    for (const r of [a, ...runs]) assert.equal((await r.done).code, 0);
    assert.deepEqual(fs.readFileSync(w.file("order"), "utf8").trim().split("\n"), ["urgent", "early", "late"]);
    assert.deepEqual((await w.watch(["priority", "urgent", "clear"]).done).result.priorities, {});
});

test("seal lock: a waiter gives up when its time is over", opts, async () => {
    const w = world();
    const a = w.machine("fox")(holdUntil(w, "a"), { owner: "agent-a" });
    await isOn(w, "a");
    const t0 = Date.now();
    const r = await w.machine("vixen")(["pilots", "backup"], { extra: { NOVAREF_LOCK_WAIT: "1" } }).done;
    assert.equal(r.result.lock_holder.owner, "agent-a");
    assert.ok(Date.now() - t0 >= 1000);
    letGo(w, "a");
    await a.done;
});

test("seal lock: a SIGKILLed driver frees the lock by itself", opts, async () => {
    const w = world();
    const a = w.machine("fox")(holdUntil(w, "a"), { owner: "agent-a" });
    await isOn(w, "a");
    a.kill("SIGKILL");
    const r = await w.machine("vixen")(["lock", "hold", "--lock-wait", "15", "--", "true"]).done;
    assert.equal(r.result.ok, true, r.stdout);
    assert.match((await w.lock()).last.ended, /released/);
    letGo(w, "a"); // the orphaned local command of the dead driver
});

test("seal lock: pings that stop lose the lock, and the old driver is refused", opts, async () => {
    const w = world({ silence: 1.5 });
    // The driver runs guarded commands for as long as it is allowed to.
    const a = w.machine("fox")(["lock", "hold", "--", "/bin/bash", "-c",
        `trap '' TERM; touch '${w.file("a.on")}'; while ssh x "$NOVAREF_GUARD true"; do sleep 0.05; done; ` +
        `ssh x "$NOVAREF_GUARD 'touch ${w.file("after-loss")}'"; echo $? > '${w.file("status")}'`], { owner: "agent-a" });
    await isOn(w, "a");
    const [keeper] = children(a.pid, /lock_keeper/);
    const [ssh] = children(keeper, /\/ssh /);
    // What a sleeping computer looks like from the old Mac: no end of file, only silence.
    for (const pid of [keeper, ssh]) process.kill(pid, "SIGSTOP");
    try {
        const b = await w.machine("vixen")(["lock", "hold", "--lock-wait", "15", "--", "true"]).done;
        assert.equal(b.result.ok, true, b.stdout);
    } finally {
        for (const pid of [keeper, ssh]) process.kill(pid, "SIGCONT");
    }
    const r = await a.done;
    assert.equal(r.result.ok, false);
    assert.equal(r.result.lock_lost, true);
    assert.equal(fs.readFileSync(w.file("status"), "utf8").trim(), "97");
    assert.equal(fs.existsSync(w.file("after-loss")), false);
});

test("seal lock: `lock hold` fails if the lock was gone when its command ended", opts, async () => {
    const w = world();
    const a = w.machine("fox")(["lock", "hold", "--", "/bin/bash", "-c", `trap '' TERM; touch '${w.file("a.on")}'; ` +
        `while [ ! -e '${w.file("a.go")}' ]; do sleep 0.02; done`]);
    await isOn(w, "a");
    process.kill((await w.lock()).record.holder_pid, "SIGTERM"); // by hand, on the old Mac
    await until("the lock is free", async () => (await w.lock()).verdict === "free");
    letGo(w, "a");
    const r = await a.done;
    assert.equal(r.code, 1);
    assert.equal(r.result.lock_lost, true);
    assert.match(r.result.error, /stopped \(signal 15\)/);
});

test("seal lock: a token stops working after a loss and after someone else took over", opts, async () => {
    const w = world();
    const script = w.file("guarded.sh");
    fs.writeFileSync(script, `ssh x "$NOVAREF_GUARD 'echo ran'"`);
    const a = w.machine("fox")(["lock", "hold", "--", "/bin/bash", "-c", `echo "$NOVAREF_LOCK_TOKEN" > '${w.file("token")}'; . '${script}'`]);
    assert.match((await a.done).stdout, /^ran$/m);
    const old = { NOVAREF_LOCK_TOKEN: fs.readFileSync(w.file("token"), "utf8").trim() };
    // Nobody holds it now.
    let r = await w.machine("fox2")(["pilots", "backup"], { extra: old }).done;
    assert.equal(r.result.lock_lost, true);
    assert.match(r.result.error, /not run/);
    // Somebody else does.
    const b = w.machine("vixen")(holdUntil(w, "b"), { owner: "agent-b" });
    await isOn(w, "b");
    r = await w.machine("fox3")(["pilots", "backup"], { extra: old }).done;
    assert.equal(r.result.lock_lost, true);
    assert.equal(r.result.lock_holder.owner, "agent-b");
    assert.equal(fs.readdirSync(path.join(w.seal, "novaref", "backups")).filter((n) => /manual/.test(n)).length, 0);
    letGo(w, "b");
    await b.done;
});

test("seal lock: novaref commands inside `lock hold` use its lock", opts, async () => {
    const w = world();
    const r = await w.machine("fox")(["lock", "hold", "--", process.execPath, NOVAREF, "app", "list"]).done;
    assert.equal(r.code, 0, r.stdout);
    assert.equal(JSON.parse(r.stdout.split("\n")[0]).cmd, "app list");
    const bad = await w.machine("fox")(["lock", "hold", "--", "/bin/bash", "-c", "exit 7"]).done;
    assert.equal(bad.code, 7);
});

test("seal lock: the next driver waits for a dead driver's running command", opts, async () => {
    const w = world();
    const a = w.machine("fox")(["lock", "hold", "--", "/bin/bash", "-c",
        `ssh x "$NOVAREF_GUARD 'touch ${w.file("a.on")}; sleep 1.5; touch ${w.file("a.end")}'"`]);
    await isOn(w, "a");
    a.kill("SIGKILL");
    const b = await w.machine("vixen")(["lock", "hold", "--lock-wait", "15", "--", "/bin/bash", "-c", `ls '${w.file("a.end")}'`]).done;
    assert.equal(b.result.ok, true, b.stdout + b.stderr);
});

test("seal lock: a key sequence that loses the lock lets go of its keys", { ...opts, skip: skip || (process.platform !== "darwin" && "needs macOS") }, async () => {
    const w = world();
    const posted = () => { try { return fs.readFileSync(path.join(w.seal, "posted.txt"), "utf8").trim().split("\n"); } catch { return []; } };
    const a = w.machine("fox")(["keys", "--any-app", "down:Up wait 60000 up:Up"]);
    await until("Up is down", () => posted().length === 1);
    a.kill("SIGKILL");
    await until("Up is up again", () => posted().length === 2, 5000);
    assert.deepEqual(posted(), ["126 down", "126 up"]);
    // A key left down for a later command: let go when its run is lost ...
    const held = path.join(w.seal, "novaref", "state", "held_keys.json");
    const keys = (seq) => `'${process.execPath}' '${NOVAREF}' keys --any-app '${seq}'`;
    const b = w.machine("vixen")(["lock", "hold", "--lock-wait", "15", "--", "/bin/bash", "-c", `${keys("down:Space")}; touch '${w.file("b.on")}'; while [ ! -e '${w.file("b.go")}' ]; do sleep 0.1; done`]);
    await isOn(w, "b");
    assert.deepEqual(JSON.parse(fs.readFileSync(held, "utf8")).keys, [49]);
    b.kill("SIGKILL");
    await until("Space is up again", () => posted().length === 4, 5000);
    assert.equal(posted().at(-1), "49 up");
    letGo(w, "b"); // the orphaned local command
    assert.equal(fs.existsSync(held), false);
    // ... but not between two commands of a run that goes on.
    const c = await w.machine("fox")(["lock", "hold", "--lock-wait", "15", "--", "/bin/bash", "-c", `${keys("down:Space")}; ${keys("up:Space")}`]).done;
    assert.equal(c.result.ok, true, c.stdout);
    assert.deepEqual(posted().slice(4), ["49 down", "49 up"]);
    assert.equal(fs.existsSync(held), false);
});

test("seal lock: the helper posts no input without the lock", opts, async () => {
    const w = world();
    const env = { ...process.env, HOME: w.seal, PYTHONPATH: path.join(HERE, "stubs"), PYTHONDONTWRITEBYTECODE: "1" };
    delete env.NOVAREF_LOCK_TOKEN;
    const r = spawnSync(PYTHON, [path.join(HERE, "..", "remote", "novaref_helper.py"), "keys", '[{"k":"a"}]'], { env, encoding: "utf8" });
    if (process.platform === "darwin") assert.match(JSON.parse(r.stdout).error, /drive lock/);
    assert.equal(fs.existsSync(path.join(w.seal, "posted.txt")), false);
});

test("seal lock: unreachable, or no lock script: nothing is sent", opts, async () => {
    const w = world();
    fs.writeFileSync(path.join(w.seal, "unreachable"), "");
    const fox = w.machine("fox");
    let r = await fox(["pilots", "backup"], { extra: { NOVAREF_LOCK_WAIT: "5" } }).done;
    assert.equal(r.code, 1);
    assert.match(r.result.error, /could not take the drive lock.*timed out/);
    fs.rmSync(path.join(w.seal, "unreachable"));
    // A lock folder that can't be used is a failure too, not a free lock.
    fs.mkdirSync(path.join(w.seal, "novaref"));
    fs.writeFileSync(w.lockDir, "");
    r = await fox(["pilots", "backup"]).done;
    assert.equal(r.code, 1);
    assert.match(r.result.error, /could not take the drive lock/);
    assert.equal(fs.existsSync(path.join(w.seal, "novaref", "backups")), false);
});

test("seal lock: the old local lock file is respected, and taken while driving", opts, async () => {
    const w = world();
    const fox = w.machine("fox");
    const local = path.join(w.dir, "fox", ".config", "novaref", "lock");
    const a = fox(holdUntil(w, "a"), { owner: "agent-a" });
    await isOn(w, "a");
    assert.equal(JSON.parse(fs.readFileSync(local, "utf8")).pid, a.pid);
    letGo(w, "a");
    await a.done;
    assert.equal(fs.existsSync(local), false);
    // An old novaref on this computer is driving (the "novaref" in its command line is what counts).
    const old = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "novaref"]);
    fs.writeFileSync(local, JSON.stringify({ pid: old.pid, owner: "old", host: os.hostname(), cmd: "run", start: "x" }));
    const r = await fox(["pilots", "backup"]).done;
    old.kill();
    assert.match(r.result.error, /before the lock moved/);
    assert.equal(r.result.lock_holder.owner, "old");
    assert.equal((await w.lock()).verdict, "free");
});

test("seal lock: a novaref from before the lock moved can't drive, or replace the helper", opts, async () => {
    const w = world();
    const root = path.join(w.seal, "novaref");
    fs.mkdirSync(root);
    const helper = path.join(root, "novaref_helper.py");
    const sha1 = path.join(root, "novaref_helper.sha1");
    fs.writeFileSync(helper, "print('old')\n");
    fs.writeFileSync(sha1, "cafe\n");
    assert.equal((await w.machine("fox")(["lock", "hold", "--", "true"]).done).result.ok, true);
    // The old ensureHelper(): no copy finds its own sha1, and the upload fails.
    const recorded = fs.readFileSync(sha1, "utf8");
    assert.match(recorded, /too old/);
    const upload = spawnSync("/bin/bash", ["-c", `cat > '${helper}' && echo x > '${sha1}'`], { input: "old helper", encoding: "utf8" });
    assert.notEqual(upload.status, 0);
    assert.equal(fs.readFileSync(sha1, "utf8"), recorded);
    // A run that was past that check already.
    const run = spawnSync(PYTHON, [helper, "info"], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    assert.match(JSON.parse(run.stdout).error, /too old/);
    assert.equal(fs.readdirSync(path.join(root, "backups", "old-helpers")).length, 1);
});
