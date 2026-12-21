/**
 * Headless-browser check of a standoff hull that runs out of ammo while a
 * mission holds it in the system (npc_steering.ts standoffBand; Matthew's
 * playtest, 2026-12-21: a held Fed Patrol Boat with its Raven Rockets
 * spent stood off at the Ravens' reach, firing Medium Blasters that could
 * not reach).
 *
 * A fresh pilot in a stock Kestrel (1,500 shield, 1,500 armor, and it never
 * fires), saved, then given the stock bounty mïsn 272 ("25000 Credit
 * Bounty": düde 256, ShipGoal 0 destroy, ShipBehav 0 always attack the
 * player) as already accepted, in the system the pilot is in. Its special
 * ships are drawn from DUDE (default nova:218) and frozen
 * (ShipObjective.shipId) to BOAT, by default the stock
 * Starbridge nova:197: the Patrol Boat's shape (Flags2 0x0002 standoff +
 * 0x0080 leave when out of ammo; Medium Blasters, and a long missile
 * launcher) with only 8 Grav Missiles, so it runs dry in a minute where the
 * Patrol Boat's 60 Ravens take many. A destroy target is held in the system
 * (mission_ship_spawn.ts), so once its missiles are gone it has to keep
 * fighting with its guns.
 *
 * Samples the display world every second: the ship's distance from the
 * player, its rounds left, the longest reach of its weapons that draw no
 * ammo (synced WeaponState), and the player's shield + armor. Screenshots
 * into OUT.
 *
 * Reference ammohold (2026-12-21) measured the stock Fed Patrol Boat: with
 * mïsn ShipBehav 0 (BEHAV=0, the default) it holds still about 356-395 px
 * out while loaded, and once dry never leaves but makes blaster attack
 * passes (on-screen distance p50 157-175 px, p90 248-277, never past
 * 437-457 px); with ShipBehav -1 (BEHAV=-1) a destroy target leaves
 * (jumps out about 12 s after its last hit).
 *
 * BEHAV=0: exits 0 when the ship spent its missiles, never departed, and
 * its dry distances (from 10 s on, while attacking) look like passes: in
 * under 150 px, never past 600 px, p90 - p10 over 100 px (not a still
 * hold). Run it on STOCK data (NOVA_DATA_PATH at a folder with only
 * "Nova Files" and an empty "Plug-ins"): a plug-in in the dev data gives
 * the Raven Rocket a 100-shot burst with one round per burst, so the
 * Patrol Boat never runs dry. BEHAV=-1: exits 0 when it departs within 20 s of running dry.
 * Either way the page must log no errors.
 * The player brakes against the knockback of the hits (brakeKeys), or the
 * ship ends up chasing a drifting target.
 *
 *   PORT=<own server port> CHROME_PATH=<chrome> node scripts/standoff_ammo_browser.mjs
 *       [SYSTEM=nova:402] [BOAT=nova:197] [DUDE=nova:218] [SECONDS=240]
 *       [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:402';
const SECONDS = Number(process.env.SECONDS ?? '240');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PLAYER_SHIP = 'nova:378';
const BOAT = process.env.BOAT ?? 'nova:197';
/** The düde the special ship is drawn from: the frozen ship id is only
 * honoured when the düde can produce it (mission_ship_spawn buildShip).
 * nova:218 lists the Starbridge nova:197. */
const DUDE = process.env.DUDE ?? 'nova:218';
/** mïsn ShipBehav: 0 always attack the player, -1 none. */
const BEHAV = Number(process.env.BEHAV ?? '0');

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
            `nova-standoff-ammo-${tag}-${process.pid}`),
    });
}
async function boot(page, url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaSaveNow,
    { timeout: 120000 });
    await wait(4000);
}

// A fresh pilot, saved, read back out of the pilot store and given the
// bounty as already accepted.
let edited;
{
    const browserA = await launch('a');
    try {
        const page = await browserA.newPage();
        watch(page);
        await boot(page, `http://localhost:${PORT}/?reset=1&mute=1`
            + `&system=${SYSTEM}&enter=1&ship=${PLAYER_SHIP}`);
        edited = await page.evaluate(async (system, boat, dude, behav) => {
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
            save.data.missions = [['nova:272', {
                id: 'nova:272', acceptedDay: 0, acceptedAt: 'nova:128',
                travelPlanet: null, returnPlanet: null, cargoType: -1,
                cargoQty: 0, cargoLoaded: false, travelDone: false,
                deadlineDay: null,
                shipObjective: {
                    goal: 0, systemId: system, shipStart: 0, behavior: behav,
                    dudeId: dude, total: 1, satisfied: 0,
                    complete: false, failed: false, shipDonePending: false,
                    live: [], shipId: boat,
                },
            }]];
            return JSON.stringify(save);
        }, SYSTEM, BOAT, DUDE, BEHAV);
    } finally {
        await browserA.close();
    }
}

/** The player and the mission's ship (BOAT), from the display world:
 * distance, rounds left in its ammo-using weapons, and the longest reach
 * among its weapons that draw no ammo. */
function sample(boatId) {
    let player, boat, playerUuid;
    // Live projectiles by weapon id: the display world's outfit counts
    // are not a reliable ammo gauge, the shots in flight are.
    const shots = {};
    const ships = new Map();
    for (const [uuid, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [c, v] of entity.components) {
            byName[c.name] = v;
        }
        if (byName.ProjectileData?.id) {
            shots[byName.ProjectileData.id] =
                (shots[byName.ProjectileData.id] ?? 0) + 1;
        }
        if (byName.ShipData) {
            ships.set(uuid, byName);
        }
        if (byName.ControlledBy?.peerId === window.communicator.uuid) {
            player = byName;
            playerUuid = uuid;
        } else if (byName.ShipData?.id === boatId
            && byName.MissionShipComponent) {
            boat = { uuid, ...byName };
        }
    }
    const pos = c => c?.MovementState?.position;
    const p = pos(player), b = pos(boat);
    let rounds = 0, gunReach = 0;
    const ammoIds = new Set();
    for (const [, state] of boat?.WeaponsStateComponent ?? []) {
        if (state.count <= 0) {
            continue;
        }
        if (state.ammoOutfits) {
            state.ammoOutfits.forEach(id => ammoIds.add(id));
        } else if (state.reach !== undefined) {
            gunReach = Math.max(gunReach, state.reach);
        }
    }
    for (const id of ammoIds) {
        rounds += boat.OutfitsStateComponent?.get?.(id)?.count ?? 0;
    }
    const targetUuid = boat?.Target?.target ?? boat?.TargetComponent?.target;
    const target = targetUuid === undefined ? undefined : ships.get(targetUuid);
    const tpos = target?.MovementState?.position;
    const all = [];
    for (const [uuid, ship] of ships) {
        const q = ship.MovementState?.position;
        if (uuid !== playerUuid && q && p) {
            all.push([ship.ShipData?.id, Math.round(Math.hypot(q.x - p.x,
                q.y - p.y)), ship.Npc?.mode ?? ship.NpcComponent?.mode,
            Boolean(ship.MissionShipComponent)]);
        }
    }
    const weapons = [...(boat?.WeaponsStateComponent ?? boat?.WeaponsState
        ?? [])].map(([id, w]) => [id, w.count, Math.round(w.reach ?? -1),
        w.firing ? 1 : 0]);
    return {
        shots, all, weapons,
        targetIsPlayer: targetUuid !== undefined && targetUuid === playerUuid,
        targetShip: target?.ShipData?.id,
        targetDistance: tpos && b ? Math.round(Math.hypot(tpos.x - b.x,
            tpos.y - b.y)) : null,
        player: player ? {
            ship: player.ShipData?.id,
            speed: Math.round(Math.hypot(
                player.MovementState?.velocity?.x ?? 0,
                player.MovementState?.velocity?.y ?? 0)),
            shield: Math.round(player.Shield?.current ?? -1),
            armor: Math.round(player.Armor?.current ?? -1),
        } : null,
        boat: boat ? {
            uuid: boat.uuid,
            distance: p && b ? Math.round(Math.hypot(b.x - p.x, b.y - p.y))
                : null,
            rounds, gunReach: Math.round(gunReach),
            mode: boat.Npc?.mode ?? boat.NpcComponent?.mode,
            target: boat.Target?.target ?? boat.TargetComponent?.target,
            speed: Math.round(Math.hypot(boat.MovementState?.velocity?.x ?? 0,
                boat.MovementState?.velocity?.y ?? 0)),
        } : null,
    };
}

/**
 * The player's brake: blaster hits knock the (unpiloted) Kestrel into a
 * drift that the ship under test then has to chase, so hold `reverse`
 * (ArrowDown: turn retrograde) while it moves and thrust once the nose is
 * on the retrograde heading. Returns what the keys should be.
 */
function brakeKeys() {
    for (const [, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [c, v] of entity.components) {
            byName[c.name] = v;
        }
        if (byName.ControlledBy?.peerId !== window.communicator.uuid) {
            continue;
        }
        const m = byName.MovementState;
        const vx = m?.velocity?.x ?? 0, vy = m?.velocity?.y ?? 0;
        const speed = Math.hypot(vx, vy);
        if (speed < 8) {
            return { reverse: false, thrust: false };
        }
        // Rotation 0 points along -y (screen up), clockwise positive.
        const angle = m.rotation?.angle ?? m.rotation ?? 0;
        const nose = [Math.sin(angle), -Math.cos(angle)];
        const along = (nose[0] * -vx + nose[1] * -vy) / speed;
        return { reverse: true, thrust: along > 0.95 };
    }
    return { reverse: false, thrust: false };
}
const held = { ArrowDown: false, ArrowUp: false };
async function setKey(page, code, down) {
    if (held[code] !== down) {
        held[code] = down;
        await (down ? page.keyboard.down(code) : page.keyboard.up(code));
    }
}

const browser = await launch('b');
let ok = false;
try {
    const page = await browser.newPage();
    watch(page);
    // The edited save in the legacy slot: the pilot store adopts it as the
    // first pilot at load.
    await page.evaluateOnNewDocument(s => {
        if (!sessionStorage.getItem('standoff-ammo-seeded')) {
            sessionStorage.setItem('standoff-ammo-seeded', '1');
            localStorage.setItem('novajs:save', s);
        }
    }, edited);
    await boot(page, `http://localhost:${PORT}/?mute=1&enter=1`);
    const samples = [];
    let dryAt;
    let shotDry = false;
    for (let s = 0; s < SECONDS; s++) {
        for (let k = 0; k < 10; k++) {
            await wait(100);
            const keys = await page.evaluate(brakeKeys);
            await setKey(page, 'ArrowDown', keys.reverse);
            await setKey(page, 'ArrowUp', keys.thrust);
        }
        const row = await page.evaluate(sample, BOAT);
        samples.push({ t: s, ...row });
        console.log(JSON.stringify(samples[samples.length - 1]));
        if (s === 20) {
            await page.screenshot({
                path: path.join(OUT, `standoff_ammo_b${BEHAV}_loaded.png`) });
        }
        if (row.boat && row.boat.rounds === 0 && dryAt === undefined) {
            dryAt = s;
        }
        if (dryAt !== undefined && !shotDry && s >= dryAt + 12) {
            shotDry = true;
            await page.screenshot({
                path: path.join(OUT, `standoff_ammo_b${BEHAV}_dry.png`) });
        }
        if (dryAt !== undefined && s >= dryAt + (BEHAV === 0 ? 60 : 25)) {
            break;
        }
    }
    const pct = (xs, q) => {
        const sorted = [...xs].sort((a, b) => a - b);
        return sorted.length ? sorted[Math.min(sorted.length - 1,
            Math.floor(q * sorted.length))] : null;
    };
    // Loaded: until it ran dry, while attacking and (nearly) still.
    const loaded = samples.filter(x => x.boat?.speed < 20
        && (dryAt === undefined || x.t < dryAt)
        && x.boat?.mode === 'attack').map(x => x.boat.distance);
    // Dry: 10 s on, while it is still attacking (it drops a player it has
    // disabled).
    const after = samples.filter(x => dryAt !== undefined
        && x.t >= dryAt + 10 && x.boat?.mode === 'attack')
        .map(x => x.boat.distance);
    const departed = samples.find(x => dryAt !== undefined && x.t >= dryAt
        && (x.boat?.mode === 'depart' || x.boat === null));
    const stats = xs => ({ n: xs.length, p10: pct(xs, 0.1),
        p50: pct(xs, 0.5), p90: pct(xs, 0.9), max: xs.length
            ? Math.max(...xs) : null });
    const dry = stats(after);
    // Passes, not a still hold: right in (under 150 px) and back out, never
    // far (the reference's p50 157-175, p90 248-277, max 437-457 px).
    const passes = after.length >= 10 && Math.min(...after) < 150
        && dry.max < 600 && dry.p90 - dry.p10 > 100;
    ok = dryAt !== undefined && errors.length === 0 && (BEHAV === 0
        ? passes && departed === undefined
        : departed !== undefined && departed.t - dryAt <= 20);
    console.log(JSON.stringify({
        behav: BEHAV, dryAt, loaded: stats(loaded), dry,
        departedAt: departed?.t, passes, errors,
    }));
} finally {
    await browser.close();
}
process.exit(ok ? 0 : 1);
