/**
 * The process that keeps one novaref's drive lock alive (seal_lock.mjs starts
 * it). It owns the ssh connection to `novaref_lock.py hold` on the old Mac and
 * pings it: novaref itself can't, because spawnSync blocks its event loop for
 * as long as a remote command runs.
 *
 * It dies with novaref. stdin is a pipe from novaref, so when novaref goes
 * away, however it went, stdin ends, the ssh connection is closed, and the
 * old Mac frees the lock. If this computer sleeps or loses the network, the
 * pings stop and the old Mac frees the lock by itself after `silenceMs`.
 *
 * argv[2] is JSON {ssh: [command, ...args], script, pingMs, silenceMs}. Every
 * JSON line from the old Mac is passed on to stdout; {"event":"closed"} is
 * this process's own last word.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const { ssh: [command, ...args], script, pingMs, silenceMs } = JSON.parse(process.argv[2]);
const ssh = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
let stderr = "";
let heard = Date.now();
let pinger = null;

const say = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const close = (reason) => {
    clearInterval(pinger);
    say({ event: "closed", reason, stderr: stderr.trim().slice(-1000) });
    process.stdin.destroy();
};

process.stdout.on("error", () => { /* novaref is gone; stdin says so too */ });
ssh.stdin.on("error", () => { /* "close" reports it */ });
ssh.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
ssh.on("error", (e) => close(e.message));
ssh.on("close", (code) => close(`ssh ended (exit ${code})`));

readline.createInterface({ input: ssh.stdout }).on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    heard = Date.now();
    if (msg.event === "need") {
        // First contact with this version of the script: send it. Nothing
        // else may go down the pipe until it runs ("hello").
        ssh.stdin.write(fs.readFileSync(script));
        return;
    }
    if (msg.event === "hello") {
        pinger = setInterval(() => {
            if (Date.now() - heard > silenceMs) {
                say({ event: "lost", reason: `no answer from the old Mac for ${Math.round((Date.now() - heard) / 1000)} s` });
                ssh.kill("SIGKILL");
                return;
            }
            ssh.stdin.write("ping\n");
        }, pingMs);
    }
    if (msg.event !== "pong") say(msg);
});

// novaref's side: "release" is passed on; the end of the pipe ends everything.
process.stdin.on("data", (d) => ssh.stdin.write(d));
process.stdin.on("end", () => {
    ssh.stdin.end();
    setTimeout(() => ssh.kill("SIGKILL"), 3000).unref();
});
