/**
 * Headless-browser check that the title screen is laid out and drawn from
 * the data (TitleScreenData: the cölr's positions and menu colours, the
 * reserved spïns 600-610's sprites), and that nothing on it flickers.
 *
 * - Reports the layout in use and where each piece is drawn.
 * - Every logo frame has ink: a frame that is (nearly) empty is the flicker
 *   a logo cut to the wrong frame size gave (Colosseum's two-frame 478x147
 *   logo cut as seven stock 654x209 frames blanked it again and again).
 * - Samples the logo's screen area for 3 s and reports how much each
 *   sample differs from the first (a blank or misplaced frame shows as a
 *   large jump).
 * - Hovers each button (its rollover frame must show) and presses About
 *   (its pressed frame shows while the mouse is down, About opens on the
 *   release; Return closes it).
 * - With EXPECT=ctc (Colosseum as its readme installs it, its files as the
 *   Nova Files) it also checks Colosseum's layout: its own PICT buttons
 *   and no stock button art, at the cölr's left-column positions, its
 *   green menu colours, a two-frame logo at (321, 44). EXPECT=ctc-layered
 *   (its files as plug-ins over the stock Nova Files) expects the stock
 *   rlëD buttons at those positions instead, as the original draws them
 *   (reference "Total-conversion title screens (tctitle)").
 * - EXPECT=stock checks the stock title is where it always was.
 * - EXPECT=sfa-layered (Starfleet Adventures' files as plug-ins over the
 *   stock Nova Files) expects only Quit and About drawn, the upper rows'
 *   stock strips left on their last frames at the top left, as the
 *   original shows.
 *
 * Exits 0 when every check passed and the page logged no errors.
 *
 *   PORT=<own server port> [EXPECT=ctc|stock] node scripts/title_layout_browser.mjs <out dir> [label]
 *   (from packages/nova, with `PORT=<port> [NOVA_DATA_PATH=<data>] node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT (your own server)');
}
const OUT = process.argv[2] ?? process.env.OUT ?? os.tmpdir();
const LABEL = process.argv[3] ?? process.env.EXPECT ?? 'title';
const EXPECT = process.env.EXPECT ?? '';
fs.mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-title-layout-'));
const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1100,820',
        '--mute-audio'],
    // Larger than the 1024x768 art plus the title's margin, so it is drawn
    // 1:1 and a screenshot pixel is an art pixel.
    defaultViewport: { width: 1100, height: 820, deviceScaleFactor: 1 },
    userDataDir: profileDir,
});
const errors = [];
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}

try {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('response', r => {
        if (r.status() >= 400) {
            console.log(`HTTP ${r.status()} ${r.url()}`);
        }
    });
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'title',
        { timeout: 180000, polling: 100 });
    // Built and on screen (the client is in its title state before the
    // title's art has loaded).
    await page.waitForFunction(() => window.novaTitle?.container.visible
        && window.novaTitle.buttons.length > 0, { timeout: 180000, polling: 100 });
    // Past the roll-in and the emblem's fade.
    await wait(1500);
    await page.mouse.move(2, 2);
    await page.screenshot({ path: path.join(OUT, `${LABEL}_title.png`) });

    const report = await page.evaluate(() => {
        const title = window.novaTitle;
        const frame = title.container.getChildByName('TitleFrame');
        /** Screen top-left (CSS px) of a frame child, and its size. */
        const box = (obj) => {
            const b = obj.getBounds();
            return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
        };
        const bg = frame.getChildByName('TitleBackground');
        const bgBox = box(bg);
        const origin = frame.toGlobal({ x: -512, y: -384 });
        /** A canvas-backed texture's share of pixels with alpha and colour. */
        const ink = (texture) => {
            const source = texture?.baseTexture?.resource?.source;
            if (!source?.getContext) {
                return -1;
            }
            const data = source.getContext('2d').getImageData(0, 0,
                source.width, source.height).data;
            let lit = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i + 3] > 16 && data[i] + data[i + 1] + data[i + 2] > 24) {
                    lit++;
                }
            }
            return lit / (data.length / 4);
        };
        const logo = frame.getChildByName('TitleLogo');
        const emblem = frame.getChildByName('TitleEmblem');
        return {
            origin: [Math.round(origin.x), Math.round(origin.y)],
            background: bgBox,
            layout: {
                background: title.titleLayout.background,
                menuBright: title.titleLayout.menuBright.toString(16),
                menuDim: title.titleLayout.menuDim.toString(16),
                logo: title.titleLayout.logo,
                rollover: title.titleLayout.rollover,
                slides: title.titleLayout.slides.map(s => [s.image, s.frameWidth, s.frameHeight, s.rows]),
            },
            buttons: title.buttons.map(b => ({
                label: b.spec.label, image: b.spec.sprite.image,
                source: b.spec.sprite.source,
                at: [Math.round(b.container.x + 512), Math.round(b.container.y + 384)],
                size: [b.normal.width, b.normal.height],
                visible: b.sprite.visible,
                pressedDiffers: b.pressed !== b.normal,
            })),
            logo: {
                at: [Math.round(logo.x + 512), Math.round(logo.y + 384)],
                frames: title.titleTextures.length,
                size: [logo.texture.width, logo.texture.height],
                ink: title.titleTextures.map(t => Math.round(ink(t) * 1000) / 1000),
                screen: box(logo),
            },
            emblem: {
                at: [Math.round(emblem.x + 512), Math.round(emblem.y + 384)],
                frames: title.emblemTextures.length,
                alpha: emblem.alpha,
            },
            status: {
                // TextStyle keeps a fill as a CSS string ('#800000').
                fill: [frame.getChildByName('TitleStatusLeft').style.fill,
                    frame.getChildByName('TitleStatusLeftValues').style.fill]
                    .map(f => (typeof f === 'number' ? `#${f.toString(16).padStart(6, '0')}` : String(f)).toLowerCase()),
                font: frame.getChildByName('TitleStatusLeft').style.fontFamily,
            },
        };
    });
    console.log(JSON.stringify(report, null, 1));
    fs.writeFileSync(path.join(OUT, `${LABEL}_layout.json`), JSON.stringify(report, null, 1));

    check(report.buttons.length === 6, 'six buttons');
    if (EXPECT === 'sfa-layered') {
        // Starfleet Adventures over the stock files: the stock 11 / 10
        // frame upper strips at its Slide1/2 (0,0) / (8,0) end after its
        // zero-frame lower row landed, so they stay on their last frames
        // and only Quit and About are drawn, as on the original (reference
        // tctitle).
        const drawn = report.buttons.filter(b => b.visible).map(b => b.label);
        check(drawn.join() === 'Quit Nova,About Nova',
            `Starfleet Adventures over the stock files: only the lower row's buttons drawn (${drawn})`);
    } else {
        check(report.buttons.every(b => b.visible && b.size[0] > 0), 'every button drawn');
    }
    // Classic, Override and White Dwarf suppress the animated logo
    // with a 1x1 placeholder. A visible frame is still required otherwise.
    const placeholder = report.layout.logo.frameWidth === 1 && report.layout.logo.frameHeight === 1;
    if (placeholder) {
        check(report.logo.size.join() === '1,1', 'logo is a one-pixel placeholder');
    } else {
        await checkLogo();
    }

    async function checkLogo() {
        check(report.logo.frames > 0 && report.logo.ink.every(v => v > 0.02),
            `every logo frame has ink (${report.logo.ink.join(', ')})`);

        // The logo's screen area over 3 s: how far each sample is from the first.
        const [lx, ly, lw, lh] = report.logo.screen;
        const clip = {
            x: Math.max(0, lx), y: Math.max(0, ly),
            width: Math.max(1, Math.min(lw, 1100 - lx)), height: Math.max(1, Math.min(lh, 820 - ly)),
        };
        const samples = [];
        for (let i = 0; i < 15; i++) {
            const buf = await page.screenshot({ clip, encoding: 'base64' });
            samples.push(buf);
            await wait(200);
        }
        const lit = await page.evaluate(async (pngs) => {
            const out = [];
            for (const b64 of pngs) {
                const img = new Image();
                img.src = `data:image/png;base64,${b64}`;
                await img.decode();
                const c = document.createElement('canvas');
                c.width = img.width; c.height = img.height;
                const ctx = c.getContext('2d');
                ctx.drawImage(img, 0, 0);
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                let sum = 0;
                for (let i = 0; i < d.length; i += 4) {
                    sum += d[i] + d[i + 1] + d[i + 2];
                }
                out.push(sum / (d.length / 4) / 3);
            }
            return out;
        }, samples);
        const minLit = Math.min(...lit), maxLit = Math.max(...lit);
        console.log(`logo area mean brightness over 3 s: ${lit.map(v => v.toFixed(1)).join(' ')}`);
        check(minLit > 0.6 * maxLit,
            `the logo never blanks (darkest sample ${minLit.toFixed(1)} vs brightest ${maxLit.toFixed(1)})`);
    }

    // Hover each button: its rollover frame shows in the emblem.
    for (const b of report.buttons) {
        await page.mouse.move(report.origin[0] + b.at[0] + b.size[0] / 2,
            report.origin[1] + b.at[1] + b.size[1] / 2);
        // The old picture fades out, then the new one in: about 0.3 s.
        await wait(500);
        const hovered = await page.evaluate((label) => {
            const title = window.novaTitle;
            const button = title.buttons.find(x => x.spec.label === label);
            const frame = title.container.getChildByName('TitleFrame');
            const emblem = frame.getChildByName('TitleEmblem');
            // Classic and Override have no rollover art. Verify hit
            // testing there, and the selected texture wherever supplied.
            return title.hovered === button && (title.titleLayout.rollover.source === 'none'
                || emblem.texture === title.emblemTextures[button.spec.rollover]);
        }, b.label);
        check(hovered, `hovering ${b.label} selects the button and any rollover art`);
        if (b.label === 'Enter Ship') {
            await page.screenshot({ path: path.join(OUT, `${LABEL}_hover_enter_ship.png`) });
        }
    }

    // Press About: the pressed frame while down, About on the release.
    const about = report.buttons.find(b => b.label === 'About Nova');
    await page.mouse.move(report.origin[0] + about.at[0] + about.size[0] / 2,
        report.origin[1] + about.at[1] + about.size[1] / 2);
    await page.mouse.down();
    await wait(150);
    const pressedShown = await page.evaluate(() => {
        const b = window.novaTitle.buttons.find(x => x.spec.label === 'About Nova');
        return b.sprite.texture === b.pressed;
    });
    check(pressedShown, 'About shows its pressed frame while the mouse is down');
    await page.screenshot({ path: path.join(OUT, `${LABEL}_press_about.png`) });
    await page.mouse.up();
    await page.waitForFunction(() => window.novaClientState?.().dialog !== undefined,
        { timeout: 10000, polling: 50 }).catch(() => undefined);
    const opened = await page.evaluate(() => window.novaClientState?.().dialog);
    check(opened !== undefined, `releasing About opens it (${opened})`);
    await wait(800);
    await page.screenshot({ path: path.join(OUT, `${LABEL}_about.png`) });
    await page.keyboard.press('Enter');
    await wait(500);

    if (EXPECT === 'ctc' || EXPECT === 'ctc-layered') {
        if (EXPECT === 'ctc') {
            // As its readme installs it, in place of the Nova Files.
            check(report.buttons.every(b => b.source === 'pict'),
                'Colosseum: its PICT buttons, no rlëD button art');
            check(report.buttons.every(b => b.size.join('x') === '126x27'),
                'Colosseum: 126x27 buttons (spïn 600-605)');
        } else {
            // As plug-ins over the stock Nova Files: the original draws the
            // stock rlëD buttons at Colosseum's positions (reference tctitle).
            check(report.buttons.every(b => b.source === 'rled' && b.image.startsWith('nova:805')),
                'Colosseum over the stock files: the stock rlëD buttons, as the original');
        }
        const at = Object.fromEntries(report.buttons.map(b => [b.label, b.at.join(',')]));
        check(at['New Pilot'] === '161,324' && at['Open Pilot'] === '161,377'
            && at['Quit Nova'] === '161,536' && at['Enter Ship'] === '161,271'
            && at['Set Prefs'] === '161,430' && at['About Nova'] === '161,483',
            `Colosseum: buttons at the cölr positions (${JSON.stringify(at)})`);
        check(report.logo.frames === 2 && report.logo.size.join('x') === '478x147'
            && report.logo.at.join(',') === '321,44',
            `Colosseum: a two-frame 478x147 logo at 321,44 (${report.logo.frames} x ${report.logo.size} at ${report.logo.at})`);
        check(report.emblem.at.join(',') === '343,282' && report.emblem.frames === 7,
            // (the stock 136x98 emblem over the stock files)
            `Colosseum: the 7-frame rollover at 343,282 (${report.emblem.at}, ${report.emblem.frames})`);
        check(report.status.fill.join() === '#19831f,#1bf52d',
            `Colosseum: green menu colours, dim labels and bright values (${report.status.fill})`);
    } else if (EXPECT === 'stock') {
        const at = Object.fromEntries(report.buttons.map(b => [b.label, b.at.join(',')]));
        check(at['New Pilot'] === '349,400' && at['Enter Ship'] === '555,401'
            && at['About Nova'] === '580,528',
            `stock: buttons where they were (${JSON.stringify(at)})`);
        check(report.buttons.every(b => b.source === 'rled'), 'stock: rlëD buttons');
        check(report.logo.frames === 7 && report.logo.size.join('x') === '654x209'
            && report.logo.at.join(',') === '191,162',
            `stock: the seven-frame 654x209 logo at 191,162 (${report.logo.frames} x ${report.logo.size} at ${report.logo.at})`);
        check(report.emblem.at.join(',') === '444,465', `stock: the emblem at 444,465 (${report.emblem.at})`);
        check(report.status.fill.join() === '#800000,#ff0000',
            `stock: red menu colours (${report.status.fill})`);
    }
} finally {
    await browser.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
}

for (const e of errors) {
    console.log(`page error: ${e}`);
}
check(errors.length === 0, `no page errors (${errors.length})`);
console.log(failures.length ? `FAILED ${failures.length}` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
