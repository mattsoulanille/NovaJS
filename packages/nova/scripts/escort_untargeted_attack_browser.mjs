/**
 * Headless-browser check of `f` with nothing targeted (reference
 * "Untargeted attack order (fnotarget)"; escort_command_plugin.ts's
 * UNTARGETED ATTACK): the player's escorts go after the ships hostile to
 * the player, and with none they keep formation.
 *
 * Twice, a fresh pilot enters space in SYSTEM (Sol by default) with
 * ESCORTS hired escorts (window.novaSpawnEscorts): first with a clean
 * record (nothing hostile: the escorts must keep formation after `f`),
 * then with the pilot's record in SYSTEM set to RECORD (the system's
 * warships hunt a criminal: hostile on sight). Each time nothing is
 * targeted, `f` is pressed, and the escorts' orders, engagements
 * (TargetComponent) and distances from the player are sampled from the
 * display world for WATCH_S seconds; the status line is read after the
 * press. Screenshots go to OUT.
 *
 * Exits 0 when the line read "New escort orders assigned:  All ships will
 * attack." both times, with the clean record no escort engaged anything,
 * with the criminal record some escort engaged a ship and flew out to it,
 * every escort kept the order Attack (its engagement riding in the order's
 * target), and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/escort_untargeted_attack_browser.mjs
 *       [SYSTEM=nova:130] [RECORD=-100000] [ESCORTS=nova:133,nova:133]
 *       [WATCH_S=20] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const RECORD = Number(process.env.RECORD ?? -100000);
const ESCORTS = (process.env.ESCORTS ?? 'nova:133,nova:133').split(',');
const WATCH_S = Number(process.env.WATCH_S ?? 20);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));
const LINE = 'New escort orders assigned:  All ships will attack.';

async function run(label, record) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(),
            `nova-untargeted-attack-${process.pid}-${label}`),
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
    if (record !== undefined) {
        const edited = await page.evaluate((system, value) => {
            window.novaSaveNow();
            const save = JSON.parse(localStorage.getItem('novajs:save'));
            save.data.legalRecords = [
                ...save.data.legalRecords.filter(([s]) => s !== system),
                [system, value]];
            return JSON.stringify(save);
        }, SYSTEM, record);
        await page.evaluateOnNewDocument(
            s => localStorage.setItem('novajs:save', s), edited);
        await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
        await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
    }

    /** The player (its target) and each escort's order, engagement and
     * distance from the player. */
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
                player = { uuid, position: byName.MovementState?.position,
                    target: (byName.TargetComponent ?? byName.Target)?.target };
            }
        }
        const escorts = [];
        for (const [uuid, byName] of all) {
            const owned = byName.PlayerEscortComponent ?? byName.PlayerEscort;
            if (owned?.player === player?.uuid && byName.MovementState) {
                const p = byName.MovementState.position;
                const command = byName.EscortCommandComponent
                    ?? byName.EscortCommand;
                escorts.push({ uuid, command: command?.command,
                    commandTarget: command?.target,
                    engaged: (byName.TargetComponent ?? byName.Target)?.target,
                    distance: player?.position
                        ? Math.hypot(p.x - player.position.x,
                            p.y - player.position.y) : undefined });
            }
        }
        // Every ship an escort is engaging: hull, govt and what its own
        // brain is doing (an attacker of the player, or a hunter on sight).
        const victims = {};
        for (const e of escorts) {
            const victim = e.engaged === undefined ? undefined
                : all.find(([uuid]) => uuid === e.engaged)?.[1];
            if (victim) {
                const npc = victim.NpcComponent ?? victim.Npc;
                victims[e.engaged] = { ship: (victim.ShipComponent ?? victim.Ship)?.id,
                    govt: (victim.GovtComponent ?? victim.Govt)?.id,
                    mode: npc?.mode, aggressor: npc?.aggressor === player?.uuid,
                    targetsPlayer: (victim.TargetComponent ?? victim.Target)?.target
                        === player?.uuid };
            }
        }
        return { player, escorts, victims };
    });
    const statusLine = () => page.evaluate(() => {
        let found;
        (function walk(c) {
            if (found) {
                return;
            }
            if (c.name === 'StatusLine') {
                found = c;
                return;
            }
            for (const k of c.children ?? []) {
                walk(k);
            }
        })(window.app.stage);
        return found ? { text: found.children[0]?.text ?? '',
            shown: found.worldVisible && found.alpha > 0 } : undefined;
    });

    await page.evaluate(ids => window.novaSpawnEscorts(ids), ESCORTS);
    await wait(8000);
    // Nothing targeted.
    for (let i = 0; i < 12 && (await sample()).player?.target !== undefined; i++) {
        await page.keyboard.press('Tab');
        await wait(300);
    }
    const before = await sample();
    await page.keyboard.press('KeyF');
    await wait(200);
    const line = await statusLine();
    await page.screenshot({ path: path.join(OUT, `untargeted_attack_${label}_f.png`) });
    const engagedUuids = new Set();
    let maxDistance = 0;
    const commands = new Set();
    const escortUuids = new Set(before.escorts.map(e => e.uuid));
    const victims = {};
    let shot = false;
    const t0 = Date.now();
    while (Date.now() - t0 < WATCH_S * 1000) {
        const s = await sample();
        for (const e of s.escorts) {
            commands.add(`${e.command}${e.commandTarget ? ':' + e.commandTarget : ''}`);
            if (e.engaged !== undefined && !escortUuids.has(e.engaged)) {
                engagedUuids.add(e.engaged);
            }
            maxDistance = Math.max(maxDistance, e.distance ?? 0);
        }
        Object.assign(victims, s.victims);
        if (!shot && engagedUuids.size > 0 && Date.now() - t0 > 4000) {
            await page.screenshot({ path: path.join(OUT, `untargeted_attack_${label}_engaged.png`) });
            shot = true;
        }
        await wait(250);
    }
    await page.screenshot({ path: path.join(OUT, `untargeted_attack_${label}_end.png`) });
    await browser.close();
    const result = { label, record, escorts: before.escorts.length,
        playerTarget: before.player?.target ?? null, line: line?.text,
        commands: [...commands], engaged: engagedUuids.size,
        maxDistance: Math.round(maxDistance), victims, errors };
    console.log(JSON.stringify(result));
    return result;
}

const clean = await run('clean', undefined);
const criminal = await run('criminal', RECORD);
const ok = [clean, criminal].every(r => r.escorts > 0 && r.line === LINE
    && r.playerTarget === null && r.errors.length === 0
    && r.commands.every(c => c.split(':')[0] === 'attack'))
    && clean.engaged === 0 && clean.maxDistance < 400
    && criminal.engaged > 0 && criminal.maxDistance > 250;
console.log(ok ? 'OK' : 'FAIL');
process.exit(ok ? 0 : 1);
