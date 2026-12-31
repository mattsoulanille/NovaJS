/**
 * A slower computer for a page: DevTools' CPU throttling slows the page's main
 * thread alone, and the simulation runs in a worker. This stops the whole
 * renderer process for so much of every 8 ms that all of its threads get on
 * `times` slower; the drawing (another process, a graphics card's work) is not
 * slowed. Linux and macOS, needs python3.
 */
import { spawn } from 'node:child_process';

const PROGRAM = `
import os, signal, sys, time
pids, times, period = [int(p) for p in sys.argv[2:]], float(sys.argv[1]), 0.008
def tell(sig):
    for pid in pids:
        try: os.kill(pid, sig)
        except ProcessLookupError: sys.exit()
def go(*_):
    tell(signal.SIGCONT)
    sys.exit()
signal.signal(signal.SIGTERM, go)
due = time.monotonic()
while True:
    tell(signal.SIGCONT)
    ran = time.monotonic()
    time.sleep(period / times)
    ran = time.monotonic() - ran
    tell(signal.SIGSTOP)
    # (By what it really ran: a sleep takes longer than it was asked to.)
    time.sleep(ran * (times - 1))
`;

/** Slows the pages of `browser` that there are now; gives what ends it. */
export async function slowRenderers(browser, times) {
    if (times === 1) { return () => { }; }
    const session = await browser.target().createCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const pids = processInfo.filter(({ type }) => type === 'renderer').map(({ id }) => String(id));
    const child = spawn('python3', ['-c', PROGRAM, String(times), ...pids], { stdio: 'inherit' });
    const stop = () => child.kill();
    process.once('exit', stop);
    return () => new Promise(resolve => {
        process.off('exit', stop);
        child.once('exit', resolve);
        stop();
    });
}
