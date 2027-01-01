/**
 * What is left behind on the pictures of the landed dialogs by each landing: a
 * pilot who lands and lifts off at one port, LANDINGS times, on TypeScript, with
 * made-up data. With JUMP=1 it jumps to the next system after each, with BAR=1 it
 * opens the bar on the ground. (The dialogs are made once for each arrival in a system:
 * without JUMP nothing grows.) After each the "loaded" listeners of every picture there is,
 * and at the end who registered them, with the file and the line.
 *
 *   [PORT=17850] [LANDINGS=13] [SNAP=3,13] [SEED=67120] [JUMP=1] [BAR=1] [OUT=<dir>]
 *       node scripts/landing_listeners_browser.mjs
 *   (from packages/nova, after `npm run build`)
 *
 * With OUT a snapshot of the page's heap after each landing of SNAP. The page's
 * bundle is built anew for it, with all names as in the sources.
 */
import esbuild from 'esbuild';
import fs from 'node:fs';
import { SourceMap } from 'node:module';
import path from 'node:path';
import { drivenServer, drivenSession, drivenWorker } from './lib/driven.mjs';
import { makeLongData } from './lib/more_data.mjs';
import { explorer } from './lib/wander.mjs';
import { launch, NOVA, wait, workFolder } from './lib/rust_switch.mjs';

const { PORT = '17850', LANDINGS = '13', SNAP = '3,13', SEED = '67120', JUMP, BAR, OUT } = process.env;
const snaps = SNAP.split(',').map(Number), work = workFolder('nova-listeners-');
if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }
const built = await esbuild.build({ entryPoints: [path.join(NOVA, 'src/browser.ts')], bundle: true, write: false, sourcemap: 'external', outfile: 'browser_bundle.js',
    platform: 'browser', format: 'iife', globalName: 'NovaBrowser', keepNames: true, define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'error' });
const bundle = built.outputFiles.find(file => file.path.endsWith('.js')).text;
const map = new SourceMap(JSON.parse(built.outputFiles.find(file => file.path.endsWith('.map')).text));
/** The source file and its line, and the text there, of a place in the bundle. */
function source([line, column]) {
    const { originalSource, originalLine } = map.findEntry(line - 1, column - 1), file = path.resolve(NOVA, originalSource);
    const at = `${path.relative(NOVA, file)}:${originalLine + 1}`;
    // (Of a library its built files alone are here.)
    return !fs.existsSync(file) ? at : `${at} "${fs.readFileSync(file, 'utf8').split('\n')[originalLine].trim().slice(0, 100)}"`;
}

const server = await drivenServer(work, Number(PORT), Number(SEED), { data: await makeLongData(path.join(work.dir, 'long')) });
const browser = await launch(work);
const s = await drivenSession(browser, server, { engine: '', query: '&system=nova:128&ship=nova:130&twice', worker: await drivenWorker({}),
    answers: { '/browser_bundle.js': { status: 200, contentType: 'text/javascript', body: bundle } } });
const { page } = s;
await s.enter();
await s.draws(15);
await page.evaluate(() => {
    const { once, on } = PIXI.BaseTexture.prototype, late = window.lateListeners = [];
    const noted = real => function (event, fn, context) {
        if (event === 'loaded') {
            late.push({ url: this.resource?.url ?? this.textureCacheIds[0], valid: this.valid,
                at: /:(\d+):(\d+)\)?$/.exec(new Error().stack.split('\n')[2]).slice(1).map(Number), fn: fn.name });
        }
        return real.call(this, event, fn, context);
    };
    Object.assign(PIXI.BaseTexture.prototype, { once: noted(once), on: noted(on) });
});
const client = await page.createCDPSession();
async function snapshot(name) {
    const file = fs.createWriteStream(path.join(OUT, name)), write = ({ chunk }) => file.write(chunk);
    client.on('HeapProfiler.addHeapSnapshotChunk', write);
    await client.send('HeapProfiler.collectGarbage');
    await client.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    client.off('HeapProfiler.addHeapSnapshotChunk', write);
    await new Promise(resolve => file.end(resolve));
}
/** Of each picture: how many, and what: the function, `once`, and `this` of it. */
const listeners = () => page.evaluate(() => Object.fromEntries(Object.entries(PIXI.utils.BaseTextureCache).flatMap(([url, base]) => {
    const of = base._events?.loaded, list = of === undefined ? [] : Array.isArray(of) ? of : [of];
    return list.length === 0 ? [] : [[url, { n: list.length, valid: base.valid,
        what: [...new Set(list.map(l => `${l.fn.name}${l.once ? ' once' : ''} of ${l.context?.constructor?.name}`))] }]];
})));
const until = (kind, timeout = 90000) => page.waitForFunction(kind => window.novaClientState().kind === kind, { timeout, polling: 50 }, kind);

const pilot = explorer(s, () => { }, Number(SEED));
/** (Two neighbours with a planet to land on, where nobody fights.) */
const PORTS = ['nova:128', 'nova:130'];
let first, last;
for (let i = 1; i <= Number(LANDINGS); i++) {
    // (From where one arrives it is a long way.)
    for (let n = 0; n < 4 && !await pilot.land(); n++) { await pilot.alive(); }
    await until('landed');
    await pilot.answer();
    if (BAR) {
        await s.click('Button:Bar');
        await wait(700);
        await pilot.answer();
        const [out] = (await s.stage('^Button:Leave$')).filter(button => button.on === 'Bar');
        await page.mouse.click(out.x, out.y);
        await wait(300);
        await pilot.answer();
    }
    if ((await s.stage('^Button:Recharge$')).length > 0) { await s.click('Button:Recharge'); }
    await s.click('Button:Leave');
    await until('inSpace');
    await s.settle();
    if (JUMP) { await pilot.jump(PORTS); }
    last = await listeners();
    first ??= last;
    console.log(`landing ${i}: ${Object.entries(last).map(([url, { n }]) => `${url.split('/').at(-1)} ${n}`).join(', ')}`);
    if (OUT && snaps.includes(i)) { await snapshot(`landing_${i}.heapsnapshot`); }
}
for (const [url, { n, valid, what }] of Object.entries(last)) {
    console.log(`${url}: ${n} listeners, ${((n - (first[url]?.n ?? 0)) / (Number(LANDINGS) - 1)).toFixed(2)} for each landing; valid: ${valid}; ${what.join('; ')}`);
}
const by = new Map();
for (const { url, valid, at, fn } of await page.evaluate(() => window.lateListeners)) {
    const key = `${source(at)} (${fn || 'no name'}), the picture ${valid ? 'had loaded long ago' : 'was still to load'}`;
    const entry = by.get(key) ?? by.set(key, { n: 0, urls: new Set() }).get(key);
    entry.n++;
    entry.urls.add(url?.split('/').at(-1));
}
console.log('registered for "loaded":');
for (const [key, { n, urls }] of [...by].sort(([, a], [, b]) => b.n - a.n)) { console.log(`  ${n} times by ${key}: ${[...urls].slice(0, 6).join(', ')}`); }
await browser.close();
await server.stop();
process.exit(0);
