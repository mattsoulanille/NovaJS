/**
 * Draws a finished model beside its sprites with the game's own renderer,
 * in a headless browser, and measures how they compare. Needs no game
 * server. For model_tool.mjs.
 */
import fs from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { modelDataOf } from 'novadatainterface/model_data';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUNDLE = path.join(here, '../../dist/src/display/model_renderer_bundle.js');
const HEADINGS = 8;
/** Pictures of a clip at most. */
const STEPS = 8;
/** Frames at the end of a gate's sheet that loop while it stands open
 * (gate_animation_plugin.ts). */
const GATE_WORKING_FRAMES = 5;

/** How far through `clip` the sprites' frame set `set` of `sets` is: the end
 * of a loop is its start, and is not drawn twice. */
const phaseOfSet = (clip, set, sets) => clip === 'loop' ? set / sets
    : sets > 1 ? set / (sets - 1) : 0;

function findChrome() {
    const cache = path.join(os.homedir(), '.cache/ms-playwright');
    const playwright = existsSync(cache) ? readdirSync(cache)
        .filter(name => /^chromium-\d+$/.test(name))
        .map(name => path.join(cache, name, 'chrome-linux64/chrome')) : [];
    const found = [process.env.CHROME_PATH, ...playwright,
        '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ].find(file => file && existsSync(file));
    if (!found) {
        throw new Error('no Chrome or Chromium found: set CHROME_PATH to one');
    }
    return found;
}

/** A browser page that draws previews; `close()` it afterwards. */
export async function openPreviews() {
    const files = new Map([
        ['/', ['text/html', '<!doctype html><meta charset="utf-8">'
            + '<script type="module" src="/page.js"></script>']],
        ['/page.js', ['text/javascript',
            await fs.readFile(path.join(here, 'model_preview_page.js'))]],
        ['/model_renderer_bundle.js', ['text/javascript', await fs.readFile(BUNDLE)]],
    ]);
    const server = http.createServer((request, response) => {
        const [type, body] = files.get(request.url) ?? [];
        response.writeHead(body ? 200 : 404, { 'content-type': type ?? 'text/plain' });
        response.end(body);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const browser = await puppeteer.launch({
        executablePath: findChrome(), headless: true, protocolTimeout: 300000,
        // Software drawing: the same picture on every computer.
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox'],
    });
    const page = await browser.newPage();
    const problems = [];
    page.on('pageerror', e => problems.push(String(e)));
    page.on('console', message => {
        if (message.type() === 'error' && !/favicon/.test(message.location().url ?? '')) {
            problems.push(message.text());
        }
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    try {
        await page.waitForFunction(() => window.previewReady, { timeout: 30000 });
    } catch (e) {
        await browser.close();
        server.close();
        throw new Error(problems.join('\n') || e.message);
    }
    let models = 0;
    /** Runs one of the page's functions on what is wanted of a model. */
    const run = async (name, glb, tags, stock, more) => {
        const url = `/model/${models++}.glb`;
        files.set(url, ['model/gltf-binary', glb]);
        problems.length = 0;
        try {
            return {
                ...await page.evaluate((name, job) => window[name](job), name,
                    { ...jobFor(url, tags, stock), ...more }),
                problems: [...problems],
            };
        } finally {
            files.delete(url);
        }
    };
    return {
        /** @returns the picture and the numbers (model_preview_page.js). */
        async preview({ glb, tags, stock }) {
            const result = await run('previewModel', glb, tags, stock);
            return { ...result, png: Buffer.from(result.png, 'base64') };
        },
        /** The exposure, from `least` to `most`, at which a model is as bright
         * as its sprites; undefined if the light makes no difference. */
        async exposure({ glb, tags, stock, limits: [least, most] }) {
            const { exposure } = await run('matchExposure', glb, tags, stock,
                { least, most });
            return exposure ?? undefined;
        },
        async close() {
            await browser.close();
            server.close();
        },
    };
}

const packed = ({ w, h, rgba }) => ({
    w, h, rgba: Buffer.from(rgba).toString('base64'), reach: reachOf(w, h, rgba),
});

/** How far from a sprite's centre there is anything to see, along either
 * axis: a glow's frame is often far larger than what is in it. */
function reachOf(w, h, rgba) {
    let reach = 0;
    for (let i = 0; i < w * h; i++) {
        if (rgba[4 * i + 3] > 0
            && rgba[4 * i] + rgba[4 * i + 1] + rgba[4 * i + 2] > 24) {
            const x = i % w, y = Math.floor(i / w);
            reach = Math.max(reach, w / 2 - x, x + 1 - w / 2, h / 2 - y, y + 1 - h / 2);
        }
    }
    return reach;
}

/** What to draw of a model with these tags. */
function jobFor(model, tags, stock) {
    const data = modelDataOf('preview', 'preview', tags);
    const { frames } = tags;
    const clip = ['fold', 'open', 'loop'].find(name => tags.clips.has(name));
    const turns = frames === 'headings';
    const headings = stock?.headings ?? (turns ? tags.headings : 1);
    const pose = (heading, more) => ({
        heading: 2 * Math.PI * heading / headings, bank: 0, phase: 0, clip, ...more,
    });
    const some = (count, of) => Array.from({ length: Math.min(count, of) },
        (_, i) => Math.floor(i * of / Math.min(count, of)));
    const around = some(HEADINGS, headings);
    const hull = (heading, set) => stock ? [packed(stock.hull(heading, set))] : [];
    const withGlow = (layer, heading) => {
        const glow = stock?.glow(layer, heading);
        return glow ? [...hull(heading), packed(glow)] : hull(heading);
    };

    const rows = [];
    if (turns) {
        rows.push({
            label: 'Hull', cells: around.map(h => ({ pose: pose(h), sprites: hull(h) })),
        });
        if (tags.bank || stock?.banks) {
            rows.push({
                label: 'Banking left, then right',
                cells: [[-1, 1], [1, 2]].flatMap(([bank, set]) =>
                    some(HEADINGS / 2, headings).map(h => ({
                        pose: pose(h, { bank }),
                        sprites: stock?.banks ? hull(h, set) : [],
                    }))),
            });
        }
    }
    for (const layer of tags.layers) {
        rows.push({
            label: `Hull and ${layer} glow`
                + (stock && !stock.layers.includes(layer) ? ' (the sprites have none)' : ''),
            cells: around.map(h => ({
                pose: pose(h), layer, sprites: withGlow(layer, h),
            })),
        });
    }
    if (frames === 'gate') {
        const total = stock?.sets ?? 42;
        const opening = total - GATE_WORKING_FRAMES;
        rows.push({
            label: 'Opening', cells: some(STEPS - 1, opening).concat(opening - 1).map(set => ({
                pose: pose(0, { clip: 'open', phase: phaseOfSet('open', set, opening) }),
                sprites: hull(0, set),
            })),
        }, {
            label: 'Working',
            cells: Array.from({ length: GATE_WORKING_FRAMES }, (_, set) => ({
                pose: pose(0, {
                    clip: 'loop', phase: phaseOfSet('loop', set, GATE_WORKING_FRAMES),
                }),
                sprites: hull(0, opening + set),
            })),
        });
    } else if (clip) {
        const sets = stock?.clip === clip ? stock.sets : 6;
        // Off the screen's axes, where a moving part is easiest to see.
        const heading = Math.floor(headings / 8);
        rows.push({
            label: clip === 'fold' ? 'Fold, from open to folded' : 'Loop',
            cells: some(STEPS, sets).map(set => ({
                pose: pose(heading, { phase: phaseOfSet(clip, set, sets) }),
                sprites: stock?.clip === clip ? hull(heading, set) : [],
            })),
        });
    } else if (!turns) {
        rows.push({ label: 'Picture', cells: [{ pose: pose(0), sprites: hull(0) }] });
    }

    return {
        model, data, rows, room: 2 * Math.max(0, ...rows.flatMap(row => row.cells)
            .flatMap(c => c.sprites).map(s => s.reach)),
        hull: stock ? around.map(h => ({ pose: pose(h), sprite: packed(stock.hull(h)) })) : [],
        glows: Object.fromEntries([...tags.layers]
            .filter(layer => stock?.layers.includes(layer))
            .map(layer => [layer, around.map(h =>
                ({ pose: pose(h), sprite: packed(stock.glow(layer, h)) }))])),
        loop: tags.clips.has('loop')
            ? pose(Math.floor(headings / 8), { clip: 'loop' }) : undefined,
    };
}
