/**
 * Headless-browser check of the 3D models (docs/model_assets.md): draws a
 * ship class (or a weapon's shot, `weapon-nova:134`) from its model and from its sprites, at the same headings and
 * at both banks, side by side in one picture, and checks that toggling the
 * enhancement switches between them and that the page logs no errors.
 *
 *   PORT=<own server port> CHROME_PATH=... node scripts/models_browser.mjs
 *       [SHIPS=nova:133,nova:128] [OUT=<dir>] [SCALE=2] [GL=swiftshader|gpu]
 *       [ENGINE=rust|both]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running and
 *   a pack that has the ships' models)
 *
 * Writes `models_<ship>.png`: sprites on the top row, the model under them.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SHIPS = (process.env.SHIPS ?? 'nova:133,nova:128').split(',');
const OUT = process.env.OUT ?? os.tmpdir();
const ENGINE = process.env.ENGINE ? `&engine=${process.env.ENGINE}` : '';
const SCALE = Number(process.env.SCALE ?? 2);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: [...(process.env.GL === 'gpu' ? ['--use-angle=gl-egl', '--ignore-gpu-blocklist']
        : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    '--no-sandbox', '--window-size=1400,800', '--mute-audio'],
    defaultViewport: { width: 1400, height: 800, deviceScaleFactor: SCALE },
    userDataDir: path.join(os.tmpdir(), `nova-models-${process.pid}`),
});
let failed = false;
const check = (label, ok, detail = '') => {
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail && `: ${detail}`}`);
};
try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 400)));
    page.on('console', m => {
        // three.js remarks on this one wherever the GPU lacks it.
        if (/KHR_parallel_shader_compile/.test(m.text())) {
            return;
        }
        if (m.type() === 'error' || /WebGL|GL_INVALID|model/i.test(m.text())) {
            errors.push(m.text().slice(0, 400));
        }
    });
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&enter=1${ENGINE}`,
        { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.novaModels?.()
        && [...window.displayWorld.entities].some(([, entity]) =>
            [...entity.components].some(([c]) => c.name === 'AnimationGraphic')),
    { timeout: 60000, polling: 200 });

    for (const ship of SHIPS) {
        const result = await page.evaluate(async ship => {
            const { PIXI, app, displayWorld } = window;
            const models = window.novaModels();
            const weapon = /^weapon-(.*)$/.exec(ship)?.[1];
            const { animation } = weapon
                ? await window.simulationGameData.data.Weapon.get(weapon)
                : await window.simulationGameData.data.Ship.get(ship);
            const source = models.forSheet(animation.images.baseImage.id);
            if (!source) {
                return { error: 'no model replaces its sprites' };
            }
            // The game's own graphic class, off a live ship.
            let Graphic;
            for (const [, entity] of displayWorld.entities) {
                for (const [component, value] of entity.components) {
                    if (component.name === 'AnimationGraphic') {
                        Graphic ??= value.constructor;
                    }
                }
            }
            const graphic = new Graphic({
                displayAssets: window.displayAssetData, animation,
            });
            await graphic.buildPromise;
            graphic.shipRotation = true;
            graphic.setModel(models, source, Boolean(weapon));
            const headings = [0, 45, 90, 135, 180, 225, 270, 315];
            const sets = ['left', 'right'].filter(s => animation.images.baseImage.frames[s]);
            const poses = [...headings.map(h => [h, 'normal']), ...sets.map(s => [90, s])];
            const cell = Math.ceil(Math.max(graphic.baseSize.x, graphic.baseSize.y) * 1.15);
            const sheet = PIXI.RenderTexture.create({
                width: cell * poses.length, height: cell * 2, resolution: app.renderer.resolution,
            });
            const drawRow = row => poses.forEach(([degrees, set], i) => {
                graphic.setFramesToUse(set);
                graphic.rotation = degrees * Math.PI / 180;
                graphic.model.draw(graphic);
                graphic.container.position.set(cell * (i + 0.5), cell * (row + 0.5));
                app.renderer.render(graphic.container, { renderTexture: sheet, clear: false });
            });
            const usesModel = () => graphic.sprites.get('baseImage').pixiSprite.texture
                instanceof PIXI.RenderTexture;
            for (let i = 0; i < 400 && !source.loaded; i++) {
                graphic.model.draw(graphic);
                await new Promise(r => setTimeout(r, 50));
            }
            const t0 = performance.now();
            drawRow(1);
            app.renderer.gl.finish();
            const ms = performance.now() - t0;
            const withModel = usesModel();
            window.novaSettings.enhancements = { enh3dModels: false };
            drawRow(0);
            const withoutModel = usesModel();
            window.novaSettings.enhancements = { enh3dModels: true };
            const canvas = app.renderer.extract.canvas(sheet);
            const out = document.createElement('canvas');
            out.width = canvas.width; out.height = canvas.height;
            const context = out.getContext('2d');
            context.fillStyle = '#000';
            context.fillRect(0, 0, out.width, out.height);
            context.drawImage(canvas, 0, 0);
            return { png: out.toDataURL('image/png'), withModel, withoutModel, ms };
        }, ship);
        if (result.error) {
            check(ship, false, result.error);
            continue;
        }
        check(`${ship} is drawn from its model`, result.withModel,
            `${result.ms.toFixed(0)} ms for a row`);
        check(`${ship} is drawn from sprites when switched off`, !result.withoutModel);
        const { writeFile } = await import('node:fs/promises');
        await writeFile(path.join(OUT, `models_${ship.replace(':', '_')}.png`),
            Buffer.from(result.png.split(',')[1], 'base64'));
    }
    await new Promise(r => setTimeout(r, 1500));
    await page.screenshot({ path: path.join(OUT, 'models_game.png') });
    console.log(JSON.stringify(await page.evaluate(() => window.novaModels().stats())));
    check('no errors', errors.length === 0, errors.slice(0, 6).join('\n     '));
} finally {
    await browser.close();
}
process.exit(failed ? 1 : 0);
