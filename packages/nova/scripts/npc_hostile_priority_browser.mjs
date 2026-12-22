/**
 * Headless-browser check of an NPC that is hostile to the player while a
 * third ship fights it (npc_targeting.ts playerFirst; Matthew's playtest,
 * 2026-12-21: a Fed Destroyer, hostile through a bounty mission, attacked
 * by an Auroran cruiser, fought the cruiser and turned on the player only
 * when he came nearer than the cruiser).
 *
 * Reference npctarget (docs/reference_experiments.md, 2026-12-21): the
 * original's hostile ship takes the visible player before every NPC enemy,
 * its own attacker included, at any distance, fired on or not.
 *
 * A fresh pilot in PLAYER_SHIP (it never fires), saved, then given two
 * stock missions as already accepted, in the pilot's system:
 *  - SUBJECT: mïsn 275 frozen to the Fed Destroyer nova:141 (düde 255,
 *    gövt Federation nova:128), ShipBehav 0 ("always attack the player");
 *  - ATTACKER: mïsn 265 frozen to the Aurora Cruiser nova:154 of the AI 3
 *    düde nova:155 (gövt Auroran Empire nova:129, at war with the
 *    Federation), ShipBehav -1: it leaves the player alone and hunts the
 *    destroyer.
 * Both start in the system (ShipStart 0). Samples the display world every
 * second: whom the destroyer targets, its distance to the player and to the
 * cruiser, the cruiser's target, the player's shield + armor. Screenshots
 * into OUT.
 *
 * Exits 0 when the cruiser fought the destroyer, the destroyer attacked the
 * player, and it never attacked the cruiser while the player was up and
 * visible (whether the cruiser was nearer or not), with no page errors.
 *
 *   PORT=<own server port> CHROME_PATH=<chrome> node scripts/npc_hostile_priority_browser.mjs
 *       [SYSTEM=nova:402] [PLAYER_SHIP=nova:143] [SECONDS=120] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running;
 *   stock data: NOVA_DATA_PATH at a folder with only "Nova Files" and an
 *   empty "Plug-ins")
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:402';
const SECONDS = Number(process.env.SECONDS ?? '120');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** Tough enough to outlast the destroyer for a while: Fed Carrier. */
const PLAYER_SHIP = process.env.PLAYER_SHIP ?? 'nova:143';
const SUBJECT_SHIP = 'nova:141';
const ATTACKER_SHIP = 'nova:154';

const wait = ms => new Promise(r => setTimeout(r, ms));
const errors = [];
function watch(page) {
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
}
function launch(tag) {
    return puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(),
            `nova-hostile-priority-${tag}-${process.pid}`),
    });
}
async function boot(page, url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaSaveNow,
    { timeout: 120000 });
    await wait(4000);
}

function objective(system, dude, ship, behavior) {
    return {
        goal: 0, systemId: system, shipStart: 0, behavior,
        dudeId: dude, total: 1, satisfied: 0,
        complete: false, failed: false, shipDonePending: false,
        live: [], shipId: ship,
    };
}

// A fresh pilot, saved, read back out of the pilot store and given both
// missions as already accepted.
let edited;
{
    const browserA = await launch('a');
    try {
        const page = await browserA.newPage();
        watch(page);
        await boot(page, `http://localhost:${PORT}/?reset=1&mute=1`
            + `&system=${SYSTEM}&enter=1&ship=${PLAYER_SHIP}`);
        const missions = [
            ['nova:275', objective(SYSTEM, 'nova:255', SUBJECT_SHIP, 0)],
            ['nova:265', objective(SYSTEM, 'nova:155', ATTACKER_SHIP, -1)],
        ];
        edited = await page.evaluate(async missions => {
            window.novaSaveNow();
            await window.novaPilotStore.flush();
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('novajs');
                r.onsuccess = () => resolve(r.result);
                r.onerror = () => reject(r.error);
            });
            const records = await new Promise((resolve, reject) => {
                const r = db.transaction('pilotData').objectStore('pilotData')
                    .getAll();
                r.onsuccess = () => resolve(r.result);
                r.onerror = () => reject(r.error);
            });
            const rec = records.find(
                x => /^novajs:save(:pilot-[^:]+)?$/.test(x.key));
            const text = rec.enc === 'plain' ? rec.data
                : new TextDecoder().decode(new Uint8Array(await new Response(
                    new Blob([rec.data]).stream()
                        .pipeThrough(new DecompressionStream('gzip')))
                    .arrayBuffer()));
            const save = JSON.parse(text);
            save.data.missions = missions.map(([id, shipObjective]) => [id, {
                id, acceptedDay: 0, acceptedAt: 'nova:128',
                travelPlanet: null, returnPlanet: null, cargoType: -1,
                cargoQty: 0, cargoLoaded: false, travelDone: false,
                deadlineDay: null, shipObjective,
            }]);
            return JSON.stringify(save);
        }, missions);
    } finally {
        await browserA.close();
    }
}

/** The player, the destroyer and the cruiser from the display world. */
function sample([subjectShip, attackerShip]) {
    let player, playerUuid, subject, attacker;
    for (const [uuid, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [c, v] of entity.components) {
            byName[c.name] = v;
        }
        if (byName.ControlledBy?.peerId === window.communicator.uuid) {
            player = byName;
            playerUuid = uuid;
        } else if (byName.MissionShipComponent
            && byName.ShipData?.id === subjectShip) {
            subject = { uuid, ...byName };
        } else if (byName.MissionShipComponent
            && byName.ShipData?.id === attackerShip) {
            attacker = { uuid, ...byName };
        }
    }
    const pos = c => c?.MovementState?.position;
    const dist = (a, b) => pos(a) && pos(b) ? Math.round(Math.hypot(
        pos(a).x - pos(b).x, pos(a).y - pos(b).y)) : null;
    const target = s => s?.Target?.target ?? s?.TargetComponent?.target;
    const mode = s => s?.Npc?.mode ?? s?.NpcComponent?.mode;
    const who = uuid => uuid === undefined ? null
        : uuid === playerUuid ? 'player'
            : uuid === subject?.uuid ? 'subject'
                : uuid === attacker?.uuid ? 'attacker' : 'other';
    return {
        subject: subject ? {
            mode: mode(subject), target: who(target(subject)),
            toPlayer: dist(subject, player), toAttacker: dist(subject, attacker),
            armor: Math.round(subject.Armor?.current ?? -1),
        } : null,
        attacker: attacker ? {
            mode: mode(attacker), target: who(target(attacker)),
        } : null,
        player: player ? {
            shield: Math.round(player.Shield?.current ?? -1),
            armor: Math.round(player.Armor?.current ?? -1),
            disabled: Boolean(player.Disabled ?? player.DisabledComponent),
            cloaked: Boolean(player.CloakActive?.active
                ?? player.CloakActiveComponent?.active),
        } : null,
    };
}

const browser = await launch('b');
let ok = false;
try {
    const page = await browser.newPage();
    watch(page);
    await page.evaluateOnNewDocument(s => {
        if (!sessionStorage.getItem('hostile-priority-seeded')) {
            sessionStorage.setItem('hostile-priority-seeded', '1');
            localStorage.setItem('novajs:save', s);
        }
    }, edited);
    await boot(page, `http://localhost:${PORT}/?mute=1&enter=1`);
    const samples = [];
    let shots = 0;
    for (let s = 0; s < SECONDS; s++) {
        await wait(1000);
        const row = await page.evaluate(sample, [SUBJECT_SHIP, ATTACKER_SHIP]);
        samples.push({ t: s, ...row });
        console.log(JSON.stringify(samples[samples.length - 1]));
        const nearer = row.subject?.toAttacker !== null
            && row.subject?.toAttacker < row.subject?.toPlayer;
        if ((s === 15 || (nearer && shots < 3 && s % 10 === 0))) {
            shots++;
            await page.screenshot({
                path: path.join(OUT, `hostile_priority_${s}s.png`) });
        }
        if (!row.subject || row.player?.disabled) {
            break;
        }
    }
    await page.screenshot({ path: path.join(OUT, 'hostile_priority_end.png') });
    const up = samples.filter(x => x.subject && x.player
        && !x.player.disabled && !x.player.cloaked);
    const cruiserFought = samples.some(x => x.attacker?.mode === 'attack'
        && x.attacker?.target === 'subject');
    const attackedPlayer = up.filter(x => x.subject.mode === 'attack'
        && x.subject.target === 'player');
    const attackedCruiser = up.filter(x => x.subject.mode === 'attack'
        && x.subject.target === 'attacker');
    const cruiserNearer = up.filter(x => x.subject.toAttacker !== null
        && x.subject.toAttacker < x.subject.toPlayer);
    const nearerOnPlayer = cruiserNearer.filter(x =>
        x.subject.mode === 'attack' && x.subject.target === 'player');
    ok = cruiserFought && attackedPlayer.length > 0
        && attackedCruiser.length === 0 && errors.length === 0;
    console.log(JSON.stringify({
        seconds: samples.length, cruiserFought,
        onPlayer: attackedPlayer.length, onCruiser: attackedCruiser.length,
        cruiserNearer: cruiserNearer.length,
        onPlayerWhileCruiserNearer: nearerOnPlayer.length,
        errors,
    }));
} finally {
    await browser.close();
}
process.exit(ok ? 0 : 1);
