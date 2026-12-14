/**
 * Smooth ship rotation on a ship whose base sets cycle (a spinning ring:
 * the Manticore's dome, a Leviathan's ring), in a real browser against
 * YOUR OWN server. Flies SHIP, waits for its in-betweens, then renders the
 * player's graphic through the game's renderer (headless Chrome, muted,
 * swiftshader):
 *
 *  - grid_g<gap>_<layer>.png: one row per base set, one column per
 *    position across the gap (the two sheet frames at the ends, the
 *    in-betweens between them);
 *  - cycle_g<gap>_<layer>.gif: the animation at a constant mid-gap
 *    heading, the sets cycling as ShipBaseSetAnimationSystem cycles them,
 *    Smooth ship rotation OFF (left) and ON (right).
 *
 * Needs magick and ffmpeg on PATH. Exit code 1 on a console error.
 *
 *   PORT=<own server port> OUT=<dir> [SHIP=nova:229] [GAPS=0,3] [SCALE=4]
 *     [LAYERS=baseImage|all] node scripts/smooth_rotation_animated_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-smooth-animated-${process.pid}`);
const SHIP = process.env.SHIP ?? 'nova:229';
const GAPS = (process.env.GAPS ?? '0').split(',').map(Number);
const SCALE = Number(process.env.SCALE ?? 4);
const LAYERS = process.env.LAYERS ?? 'baseImage';
fs.mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH
        ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--no-sandbox', '--window-size=1280,800', '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-anim-repro-${process.pid}`),
});
const errors = [];
try {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
    await page.goto(`http://localhost:${PORT}/?mute=1&enter=1&reset=1&ship=${SHIP}&system=nova:402`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld && window.communicator?.uuid, { timeout: 180000, polling: 100 });
    await wait(2000);
    await page.evaluate(() => {
        window.__g = (() => {
            for (const [, entity] of window.displayWorld.entities) {
                let controlled, graphic;
                for (const [c, v] of entity.components) {
                    if (c.name === 'ControlledBy') controlled = v;
                    if (c.name === 'AnimationGraphic') graphic = v;
                }
                if (controlled?.peerId === window.communicator.uuid && graphic) return graphic;
            }
        })();
    });
    const info = await page.evaluate(() => {
        const g = window.__g;
        const base = g.sprites.get('baseImage');
        const fp = base.frameRange.length;
        window.novaSettings.enhancements = { enhSmoothShipRotation: true };
        for (let i = 0; i < fp; i++) g.rotation = (i + 0.5) * 2 * Math.PI / fp;
        return {
            framesPer: fp,
            layers: [...g.sprites].map(([n, s]) => [n, s.frames, s.frameRange]),
        };
    });
    console.log(JSON.stringify(info));
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
        const st = await page.evaluate(() => window.novaSmoothRotation.stats());
        if (st && st.groups > 0 && st.pending === 0) { console.log('stats', JSON.stringify(st)); break; }
        await wait(250);
    }
    const fp = info.framesPer;
    const sets = Math.max(1, Math.floor(info.layers.find(l => l[0] === 'baseImage')[1] / fp));
    const steps = await page.evaluate(() => window.__g.sprites.get('baseImage').smoothLink.group().steps);
    // render(angle, set, smooth) -> png dataURL; the base-set animation is
    // reproduced by selectBaseSet, as ShipBaseSetAnimationSystem does.
    const render = (angle, set, smooth) => page.evaluate((angle, set, smooth, scale, layers, fp) => {
        const g = window.__g;
        const PIXI = window.PIXI;
        const renderer = window.app.renderer;
        window.novaSettings.enhancements = { enhSmoothShipRotation: smooth };
        g.rotation = angle;
        for (const s of g.sprites.values()) {
            if (s.setCountForFramesPer(fp) > 1) s.selectBaseSet(set, fp);
        }
        const c = g.container;
        const w = Math.ceil(g.size.x * scale), h = Math.ceil(g.size.y * scale);
        const rt = PIXI.RenderTexture.create({ width: w, height: h });
        const saved = { x: c.position.x, y: c.position.y, sx: c.scale.x, sy: c.scale.y, r: c.rotation, v: c.visible, a: c.alpha, f: c.filters };
        c.setTransform(); c.position.set(w / 2, h / 2); c.scale.set(scale, scale);
        c.visible = true; c.alpha = 1; c.filters = null;
        const restore = [];
        for (const [name, s] of g.sprites) {
            const ps = s.pixiSprite;
            restore.push([ps, ps.alpha, ps.visible]);
            if (layers === 'all') {
                if (name !== 'shieldImage' && name !== 'weapImage') { ps.alpha = 1; ps.visible = true; }
                else ps.visible = false;
            } else if (name !== layers) {
                ps.visible = false;
            } else { ps.visible = true; ps.alpha = 1; }
        }
        try { renderer.render(c, { renderTexture: rt }); } finally {
            c.position.set(saved.x, saved.y); c.scale.set(saved.sx, saved.sy); c.rotation = saved.r;
            c.visible = saved.v; c.alpha = saved.a; c.filters = saved.f;
            for (const [ps, a, v] of restore) { ps.alpha = a; ps.visible = v; }
        }
        const canvas = renderer.extract.canvas(rt);
        rt.destroy(true);
        const out = document.createElement('canvas');
        out.width = w; out.height = h;
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); ctx.drawImage(canvas, 0, 0);
        return out.toDataURL('image/png');
    }, angle, set, smooth, SCALE, LAYERS, fp);
    const save = (f, d) => fs.writeFileSync(f, Buffer.from(d.split(',')[1], 'base64'));
    const step = 2 * Math.PI / fp;
    for (const gap of GAPS) {
        const rows = [];
        for (let set = 0; set < sets; set++) {
            const cells = [];
            for (let sub = 0; sub <= steps; sub++) {
                const angle = (gap + sub / steps) * step;
                const f = path.join(OUT, `g${gap}_s${set}_p${sub}_${LAYERS}.png`);
                save(f, await render(angle, set, sub !== 0 && sub !== steps));
                cells.push(f);
            }
            const row = path.join(OUT, `row_g${gap}_s${set}_${LAYERS}.png`);
            execFileSync('magick', [...cells, '-background', '#333', '-splice', '6x0', '+append', row]);
            rows.push(row);
        }
        execFileSync('magick', [...rows, '-background', '#333', '-splice', '0x6', '-append',
            path.join(OUT, `grid_g${gap}_${LAYERS}.png`)]);
        // The animation at a constant mid-gap heading: sets cycling, smooth vs snap.
        const mid = Math.floor(steps / 2);
        const seq = path.join(OUT, `cycle_g${gap}_${LAYERS}`);
        fs.mkdirSync(seq, { recursive: true });
        let n = 0;
        for (let rep = 0; rep < 2; rep++) {
            for (let set = 0; set < sets; set++) {
                const a = path.join(seq, `a${n}.png`), b = path.join(seq, `b${n}.png`);
                save(a, await render((gap + mid / steps) * step, set, false));
                save(b, await render((gap + mid / steps) * step, set, true));
                execFileSync('magick', [a, b, '-background', '#333', '-splice', '6x0', '+append',
                    path.join(seq, `f${String(n).padStart(3, '0')}.png`)]);
                n++;
            }
        }
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '6', '-i', path.join(seq, 'f%03d.png'),
            '-vf', 'split[a][b];[a]palettegen=max_colors=255[p];[b][p]paletteuse=dither=none',
            path.join(OUT, `cycle_g${gap}_${LAYERS}.gif`)]);
    }
    console.log('wrote', OUT, 'steps', steps, 'sets', sets);
} finally {
    await browser.close();
    console.log('console errors:', JSON.stringify(errors));
}
if (errors.length > 0) {
    process.exitCode = 1;
}
