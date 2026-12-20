import net from 'node:net';

/**
 * A TCP proxy to a local server that delays every byte, for measuring what
 * a real connection's round trip does (scripts/turn_lag_browser.mjs,
 * scripts/rollback_depth_two_peers.mjs). Each direction holds each chunk
 * for half of `rttMs` plus up to `jitterMs` more (uniform), and keeps the
 * chunks in order, as TCP does: a late one holds up those behind it.
 *
 * `spikes` makes the whole link stall now and then, as a busy wireless link
 * or a lost packet's retransmission does: nothing gets through either way
 * until the stall ends, and then everything held does, in order. A spike
 * `{ toMs: 400, everyS: 10 }` stalls for what makes a round trip begun as it
 * starts take 400 ms, about every 10 s (5 to 15, drawn from `seed`, so two
 * runs get the same stalls).
 *
 * @param {{ target: number, rttMs?: number, jitterMs?: number,
 *   spikes?: { toMs: number, everyS: number }[], seed?: number }} options
 *   `target` is the server's port on 127.0.0.1.
 * @returns {Promise<{ port: number, stalls: () => number, drop: () => void,
 *   close: () => void }>} Listening on a free port. `stalls`: how many
 *   there have been. `drop` cuts every connection and goes on listening, as
 *   a network that went away and came back.
 */
export async function delayProxy({ target, rttMs = 0, jitterMs = 0,
    spikes = [], seed = 1 }) {
    const sockets = new Set();
    let stalledUntil = 0;
    let stalls = 0;
    const timers = new Set();
    spikes.forEach(({ toMs, everyS }, i) => {
        // (A linear congruential generator: the schedule must repeat.)
        let state = (seed * 7919 + i * 104729 + 1) >>> 0;
        const random = () => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return state / 2 ** 32;
        };
        random();
        const next = () => {
            const timer = setTimeout(() => {
                timers.delete(timer);
                stalls++;
                stalledUntil = Math.max(stalledUntil,
                    performance.now() + toMs - rttMs);
                next();
            }, everyS * 1000 * (0.5 + random()));
            timers.add(timer);
        };
        next();
    });
    const pipe = (from, to) => {
        const queue = [];
        let lastDue = 0;
        let timer;
        const schedule = () => {
            timer ??= setTimeout(pump, Math.max(0, queue[0].due - performance.now()));
        };
        const pump = () => {
            timer = undefined;
            while (queue.length && queue[0].due <= performance.now() + 0.5) {
                const { chunk } = queue.shift();
                if (chunk === undefined) {
                    to.destroy();
                } else if (to.writable) {
                    to.write(chunk);
                }
            }
            if (queue.length) {
                schedule();
            }
        };
        const put = chunk => {
            lastDue = Math.max(lastDue,
                Math.max(performance.now(), stalledUntil) + rttMs / 2
                + Math.random() * jitterMs);
            queue.push({ due: lastDue, chunk });
            schedule();
        };
        from.on('data', put);
        from.on('close', () => put(undefined));
        from.on('error', () => { });
    };
    const server = net.createServer(client => {
        const upstream = net.connect(target, '127.0.0.1');
        for (const socket of [client, upstream]) {
            socket.setNoDelay(true);
            sockets.add(socket);
            socket.on('close', () => sockets.delete(socket));
        }
        pipe(client, upstream);
        pipe(upstream, client);
    });
    await new Promise(resolve => server.listen(0, resolve));
    return {
        port: server.address().port,
        stalls: () => stalls,
        drop: () => {
            for (const socket of sockets) {
                socket.destroy();
            }
        },
        close: () => {
            for (const timer of timers) {
                clearTimeout(timer);
            }
            server.close();
            for (const socket of sockets) {
                socket.destroy();
            }
        },
    };
}

/** `150:3,400:10`: spikes to 150 ms about every 3 s and to 400 ms about
 * every 10 s (the scripts' SPIKES). */
export function parseSpikes(text) {
    return (text ?? '').split(',').filter(Boolean).map(spike => {
        const [toMs, everyS] = spike.split(':').map(Number);
        return { toMs, everyS };
    });
}
