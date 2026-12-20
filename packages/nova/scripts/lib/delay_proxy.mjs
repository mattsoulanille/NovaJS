import net from 'node:net';

/**
 * A TCP proxy to a local server that delays every byte, for measuring what
 * a real connection's round trip does (scripts/turn_lag_browser.mjs,
 * scripts/rollback_depth_two_peers.mjs). Each direction holds each chunk
 * for half of `rttMs` plus up to `jitterMs` more (uniform), and keeps the
 * chunks in order, as TCP does: a late one holds up those behind it.
 *
 * @param {{ target: number, rttMs?: number, jitterMs?: number }} options
 *   `target` is the server's port on 127.0.0.1.
 * @returns {Promise<{ port: number, close: () => void }>} Listening on a
 *   free port.
 */
export async function delayProxy({ target, rttMs = 0, jitterMs = 0 }) {
    const sockets = new Set();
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
            lastDue = Math.max(lastDue, performance.now() + rttMs / 2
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
        close: () => {
            server.close();
            for (const socket of sockets) {
                socket.destroy();
            }
        },
    };
}
