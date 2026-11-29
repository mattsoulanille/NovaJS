// Profiles and measures frame cadence during a real hyperspace jump
// (default nova:130 -> nova:162) in headless Chrome.
//
// Records every drawn requestAnimationFrame from before departure through
// arrival, measures:
//   - total departure-to-arrival time (ms)
//   - number of drawn starfield frames
//   - longest gap between drawn frames during the starfield phase
//   - every gap > 35 ms (with CDP CPU-profile attribution when PROFILE=1)
//   - single white frame verification (count === 1, alpha === 1, bar hole intact)
//
// Usage (from packages/nova, with `PORT=<port> node dist/server.js` running):
//   PORT=18991 node scripts/jump_starfield_profile.mjs
//   PORT=18991 THROTTLE=3 PROFILE=1 node scripts/jump_starfield_profile.mjs
//
// Env vars:
//   PORT      Server port (required; never 8000)
//   SYSTEM    Origin system id (default nova:130)
//   HOP       Destination system id (default nova:162, or first link if absent)
//   THROTTLE  CDP CPU throttling rate (default 1; e.g. 3 for 3x throttle)
//   PROFILE   If '1', capture CDP CPU profile and attribute every gap > 35 ms
//   JUMPS     Number of sequential jumps or fresh-pilot runs (default 1)
//   OUT       Directory for optional profile JSON dump
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const HOP = process.env.HOP ?? 'nova:162';
const THROTTLE = Number(process.env.THROTTLE ?? '1');
const PROFILE = process.env.PROFILE === '1';
const OUT = process.env.OUT ?? '';
function findChrome() {
    if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
    const candidates = [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    const cacheDir = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
    if (fs.existsSync(cacheDir)) {
        for (const ver of fs.readdirSync(cacheDir).sort().reverse()) {
            const p = path.join(cacheDir, ver, 'chrome-linux64', 'chrome');
            if (fs.existsSync(p)) return p;
        }
    }
    return candidates[0];
}
const CHROME = findChrome();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function installSampler() {
    const rec = window.__jp = { frames: [], marks: [] };
    const tick = () => {
        const stage = window.app?.stage;
        const sf = stage?.getChildByName?.('JumpStarfield');
        const overlay = stage?.getChildByName?.('JumpFadeOverlay');
        const barSnap = stage?.getChildByName?.('JumpStatusBarSnapshot');
        const state = window.novaClientState?.();
        rec.frames.push({
            t: performance.now(),
            kind: state?.kind,
            system: state?.system?.systemId,
            starfield: Boolean(sf),
            shipX: sf?.shipAt?.x ?? null,
            shipY: sf?.shipAt?.y ?? null,
            alpha: overlay ? (overlay.visible ? overlay.alpha : 0) : 0,
            barSnap: Boolean(barSnap),
            hole: overlay?.hole ? { ...overlay.hole } : undefined,
            screenW: window.app?.screen?.width,
        });
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

async function waitInSpace(page, systemId, timeout = 180000) {
    await page.waitForFunction(id => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace' && (!id || s.system?.systemId === id);
    }, { timeout, polling: 20 }, systemId);
}

async function tap(page, code, ms = 100) {
    await page.keyboard.down(code);
    await sleep(ms);
    await page.keyboard.up(code);
}

function analyzeProfileForWindow(profile, profStartPerfMs, winStartMs, winEndMs) {
    if (!profile || !profile.nodes || !profile.samples) return null;
    const nodes = new Map();
    for (const nd of profile.nodes) {
        nodes.set(nd.id, nd);
    }
    // Build parent map from children
    const parent = new Map();
    for (const nd of profile.nodes) {
        for (const c of nd.children ?? []) {
            parent.set(c, nd.id);
        }
    }
    const fmt = cf => {
        const fn = cf.functionName || '(anon)';
        const url = (cf.url || '').replace(/^.*\//, '');
        return url ? `${fn} (${url}:${cf.lineNumber + 1})` : fn;
    };

    const samples = profile.samples;
    const deltas = profile.timeDeltas ?? [];
    let curUs = 0;
    const selfMs = new Map();
    const inclMs = new Map();
    let totalMs = 0;

    for (let i = 0; i < samples.length; i++) {
        const dtUs = deltas[i] ?? 0;
        const sampleStartMs = profStartPerfMs + curUs / 1000;
        curUs += dtUs;
        const sampleEndMs = profStartPerfMs + curUs / 1000;
        if (sampleEndMs < winStartMs || sampleStartMs > winEndMs) continue;
        const weightMs = dtUs / 1000;
        totalMs += weightMs;

        const leafId = samples[i];
        const leaf = nodes.get(leafId);
        if (!leaf) continue;
        const leafKey = fmt(leaf.callFrame);
        selfMs.set(leafKey, (selfMs.get(leafKey) ?? 0) + weightMs);

        const seen = new Set();
        let id = leafId;
        while (id !== undefined) {
            const nd = nodes.get(id);
            if (!nd) break;
            const k = fmt(nd.callFrame);
            if (!seen.has(k)) {
                seen.add(k);
                inclMs.set(k, (inclMs.get(k) ?? 0) + weightMs);
            }
            id = parent.get(id);
        }
    }
    const top = (m, n = 10) => [...m.entries()]
        .filter(([k]) => !k.startsWith('(root)') && !k.startsWith('(program)') && !k.startsWith('(idle)'))
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([fn, ms]) => ({ fn, ms: Number(ms.toFixed(1)) }));

    const idleMs = selfMs.get('(idle)') ?? 0;
    const progMs = selfMs.get('(program)') ?? 0;
    const gcMs = selfMs.get('(garbage collector)') ?? 0;
    return {
        sampledMs: Number(totalMs.toFixed(1)),
        idleMs: Number(idleMs.toFixed(1)),
        programMs: Number(progMs.toFixed(1)),
        gcMs: Number(gcMs.toFixed(1)),
        topSelf: top(selfMs, 8),
        topIncl: top(inclMs, 12),
    };
}

function summarizeJump(frames, fromMs, destSystem, profile, profStartPerfMs) {
    const after = frames.filter(f => f.t >= fromMs);
    const firstSf = after.findIndex(f => f.starfield);
    if (firstSf < 0) {
        return { ok: false, error: 'JumpStarfield never appeared' };
    }
    const firstWhite = after.findIndex((f, i) => i >= firstSf && f.alpha > 0);
    if (firstWhite < 0) {
        return { ok: false, error: 'White flash frame never appeared' };
    }
    const firstClear = after.findIndex((f, i) => i > firstWhite && f.alpha === 0 && !f.starfield);
    if (firstClear < 0) {
        return { ok: false, error: 'Destination never cleared' };
    }

    // Departure moment: the frame right before starfield appeared (the last origin frame)
    // vs firstSf itself. We inspect all intervals from (firstSf - 1) through firstWhite
    // so both the departure stall AND every gap during starfield AND the gap into the white
    // frame are captured!
    const startIdx = Math.max(0, firstSf - 1);
    const starfieldFrames = after.slice(firstSf, firstWhite).filter(f => f.starfield);
    const whiteFrames = after.slice(firstWhite, firstClear);

    const intervals = [];
    for (let i = startIdx + 1; i <= firstWhite; i++) {
        const prev = after[i - 1];
        const curr = after[i];
        const dt = curr.t - prev.t;
        const phase = i === firstSf
            ? 'departure->firstStarfield'
            : (i === firstWhite ? 'lastStarfield->white' : 'starfield->starfield');
        intervals.push({
            idx: i - firstSf,
            phase,
            fromMs: prev.t,
            toMs: curr.t,
            relStartMs: Number((prev.t - after[startIdx].t).toFixed(1)),
            dtMs: Number(dt.toFixed(1)),
            prevKind: prev.kind,
            currKind: curr.kind,
            shipDist: (prev.shipX != null && curr.shipX != null)
                ? Number(Math.hypot(curr.shipX - prev.shipX, curr.shipY - prev.shipY).toFixed(1))
                : null,
        });
    }

    // Also inspect intervals within the starfield strictly (between starfield frames + into white)
    // and including departure->firstStarfield.
    const allGaps = intervals.map(x => x.dtMs);
    const longestGapMs = Math.max(...allGaps);
    const gapsOver50 = intervals.filter(x => x.dtMs > 50);
    const gapsOver35 = intervals.filter(x => x.dtMs > 35);

    const departureToWhiteMs = Number((after[firstWhite].t - after[startIdx].t).toFixed(1));
    const departureToArrivalMs = Number((after[firstClear].t - after[startIdx].t).toFixed(1));
    const starfieldSpanMs = Number((after[firstWhite].t - after[firstSf].t).toFixed(1));

    const partialWhite = whiteFrames.filter(f => f.alpha < 1).length;
    const barOk = whiteFrames.every(f => f.hole && f.hole.x + f.hole.width >= f.screenW - 0.5 && f.hole.width >= 150);

    const gapProfiles = [];
    if (profile && profStartPerfMs !== null) {
        for (const g of gapsOver35) {
            gapProfiles.push({
                phase: g.phase,
                relStartMs: g.relStartMs,
                dtMs: g.dtMs,
                profile: analyzeProfileForWindow(profile, profStartPerfMs, g.fromMs, g.toMs),
            });
        }
    }

    return {
        ok: whiteFrames.length === 1 && partialWhite === 0 && barOk && after[firstClear].system === destSystem,
        throttle: THROTTLE,
        origin: SYSTEM,
        destination: destSystem,
        starfieldFrames: starfieldFrames.length,
        whiteFrames: whiteFrames.length,
        partialWhite,
        barHoleOk: barOk,
        departureToWhiteMs,
        departureToArrivalMs,
        starfieldSpanMs,
        longestGapMs,
        gapsOver50Count: gapsOver50.length,
        gapsOver50: gapsOver50.map(g => ({ phase: g.phase, relStartMs: g.relStartMs, dtMs: g.dtMs })),
        allIntervalsMs: allGaps,
        gapProfiles,
    };
}

const tmpRoot = os.tmpdir().length > 40 && fs.existsSync('/tmp') ? '/tmp' : os.tmpdir();
const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    protocolTimeout: 180000,
    args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-sandbox',
        '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,800',
    ],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(tmpRoot, `nova-jump-prof-${process.pid}-${Date.now()}`),
    env: { ...process.env, TMPDIR: tmpRoot },
});

const errors = [];
try {
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));

    const cdp = await page.createCDPSession();
    await page.evaluateOnNewDocument(installSampler);
    await page.goto(
        `http://localhost:${PORT}/?reset=1&mute=1&system=${encodeURIComponent(SYSTEM)}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 },
    );
    await waitInSpace(page, SYSTEM);
    await sleep(2500);

    const hop = await page.evaluate(async (start, wanted) => {
        const sys = await window.simulationGameData.data.System.get(start);
        return sys.links.includes(wanted) ? wanted : sys.links[0];
    }, SYSTEM, HOP);

    // Pin destination on starmap
    await tap(page, 'KeyM', 80);
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 30000 });
    await sleep(600);
    await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true), hop);
    await sleep(250);
    await tap(page, 'Escape', 80);
    await sleep(600);

    // Fly out of no-jump zone
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => {
        const world = window.displayWorld;
        for (const entity of world?.entities.values() ?? []) {
            let player = false, movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ShipControl') player = true;
                else if (c.name === 'MovementState') movement = v;
            }
            if (player && movement) {
                return Math.hypot(movement.position.x, movement.position.y) > 1300;
            }
        }
        return false;
    }, { timeout: 30000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await sleep(500);

    // Apply CPU throttling right before the jump so setup isn't needlessly slow
    if (THROTTLE > 1) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
        await sleep(200);
    }

    let profStartPerfMs = null;
    if (PROFILE) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
        profStartPerfMs = await page.evaluate(() => performance.now());
        await cdp.send('Profiler.start');
    }

    const fromMs = await page.evaluate(() => performance.now());
    await tap(page, 'KeyJ', 200);

    // Wait for arrival in destination with white cleared
    await page.waitForFunction(dest => {
        const f = window.__jp.frames.at(-1);
        return f?.kind === 'inSpace' && f.system === dest && f.alpha === 0 && !f.starfield;
    }, { timeout: 120000, polling: 25 }, hop);
    await sleep(300);

    let profile = null;
    if (PROFILE) {
        const res = await cdp.send('Profiler.stop');
        profile = res.profile;
        if (OUT) {
            fs.mkdirSync(OUT, { recursive: true });
            fs.writeFileSync(
                path.join(OUT, `jump_profile_${THROTTLE}x.cpuprofile`),
                JSON.stringify(profile),
            );
        }
    }

    const frames = await page.evaluate(() => window.__jp.frames);
    const summary = summarizeJump(frames, fromMs, hop, profile, profStartPerfMs);
    console.log(JSON.stringify({ summary, consoleErrors: errors.length, errors: errors.slice(0, 10) }, null, 2));
    await page.close();
} finally {
    await browser.close();
}
