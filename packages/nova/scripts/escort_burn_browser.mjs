/**
 * Headless-browser check of the player's escorts burning the AI afterburner
 * on an attack order (reference "Escorts and a fast leader (fastlead)";
 * npc/npc_afterburner.ts): a shïp Flags 0x0020 escort engaging on `f`
 * burns when ITS player's combat rating is advanced (1,332 or more), and
 * not at rating 0; none burns in formation.
 *
 * Twice, a fresh pilot (its save given combat rating RATING, then 0)
 * enters space in SYSTEM, spawns ESCORTS escorts of its own hull (the
 * stock Shuttle sets 0x0020; window.novaSpawnEscorts), lets them settle,
 * Tabs to a ship and presses `f`. Each escort's speed and its own hull's
 * top speed are sampled from the display world every 250 ms for WATCH_S
 * seconds; screenshots go to OUT.
 *
 * Exits 0 when, with the advanced rating, some escort flew faster than
 * 1.2x its top speed while attacking, none did at rating 0 or in
 * formation, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/escort_burn_browser.mjs
 *       [SYSTEM=nova:185] [RATING=2000] [ESCORTS=3] [WATCH_S=15] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:185';
const RATING = Number(process.env.RATING ?? 2000);
const ESCORTS = Number(process.env.ESCORTS ?? 3);
const WATCH_S = Number(process.env.WATCH_S ?? 15);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

async function run(rating) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(),
            `nova-escort-burn-${process.pid}-${rating}`),
    });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    const boot = async url => {
        await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
        await page.waitForFunction(() => window.displayWorld && window.app
            && window.communicator?.uuid && window.novaSpawnEscorts,
        { timeout: 90000 });
        await wait(4000);
    };
    await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
    const edited = await page.evaluate(kills => {
        window.novaSaveNow();
        const save = JSON.parse(localStorage.getItem('novajs:save'));
        save.data.combatRatings = [
            ...save.data.combatRatings.filter(([c]) => c !== 'kills'),
            ['kills', kills]];
        return JSON.stringify(save);
    }, rating);
    await page.evaluateOnNewDocument(
        s => localStorage.setItem('novajs:save', s), edited);
    await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
    await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));

    /** The player's ship (its hull, target) and its escorts' speeds,
     * top speeds and commands. */
    const sample = () => page.evaluate(() => {
        const peerId = window.communicator?.uuid;
        const all = [];
        let player;
        for (const [uuid, entity] of window.displayWorld.entities) {
            const byName = {};
            for (const [component, value] of entity.components) {
                byName[component.name] = value;
            }
            all.push([uuid, byName]);
            if (byName.ControlledBy?.peerId === peerId) {
                player = { uuid, hull: (byName.ShipComponent ?? byName.Ship)?.id,
                    target: (byName.TargetComponent ?? byName.Target)?.target };
            }
        }
        const escorts = [];
        for (const [, byName] of all) {
            const owned = byName.PlayerEscortComponent ?? byName.PlayerEscort;
            if (owned?.player === player?.uuid && byName.MovementState) {
                const v = byName.MovementState.velocity;
                const physics = byName.ShipPhysicsComponent ?? byName.ShipPhysics;
                const command = byName.EscortCommandComponent
                    ?? byName.EscortCommand;
                escorts.push({ speed: Math.hypot(v.x, v.y), top: physics?.speed,
                    command: command?.command });
            }
        }
        return { player, escorts };
    });

    const hull = (await sample()).player?.hull;
    await page.evaluate((id, n) => window.novaSpawnEscorts(Array(n).fill(id)),
        hull, ESCORTS);
    await wait(8000);
    let formationMax = 0;
    for (let i = 0; i < 8; i++) {
        const s = await sample();
        for (const e of s.escorts) {
            formationMax = Math.max(formationMax, e.speed / e.top);
        }
        await wait(250);
    }
    let target;
    for (let i = 0; i < 12 && !target; i++) {
        await page.keyboard.press('Tab');
        await wait(400);
        target = (await sample()).player?.target;
    }
    await page.keyboard.press('KeyF');
    await wait(300);
    await page.screenshot({ path: path.join(OUT, `escort_burn_${rating}_f.png`) });
    let attackMax = 0;
    const commands = new Set();
    const t0 = Date.now();
    while (Date.now() - t0 < WATCH_S * 1000) {
        const s = await sample();
        for (const e of s.escorts) {
            commands.add(e.command);
            if (e.command === 'attack') {
                attackMax = Math.max(attackMax, e.speed / e.top);
            }
        }
        await wait(250);
    }
    await page.screenshot({ path: path.join(OUT, `escort_burn_${rating}_end.png`) });
    await browser.close();
    const result = { rating, hull, target: target !== undefined,
        commands: [...commands], formationMax: +formationMax.toFixed(2),
        attackMax: +attackMax.toFixed(2), errors };
    console.log(JSON.stringify(result));
    return result;
}

const advanced = await run(RATING);
const plain = await run(0);
const ok = advanced.target && plain.target
    && advanced.attackMax > 1.2 && plain.attackMax <= 1.05
    && advanced.formationMax <= 1.05 && plain.formationMax <= 1.05
    && advanced.errors.length === 0 && plain.errors.length === 0;
console.log(ok ? 'OK' : 'FAIL');
process.exit(ok ? 0 : 1);
