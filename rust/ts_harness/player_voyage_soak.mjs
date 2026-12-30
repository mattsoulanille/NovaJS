// ai_soak.mjs --voyages (player track, phase 2): the pilots of --player also
// land, jump, cloak, board, hail, demand tribute and blow themselves up;
// ships arrive and leave; the server changes the room's speed, rules and
// seed. Everything is written into the scene as explicit keys, inputs,
// arrivals and records (rust/README.md "Player scenes and inputs"), drawn
// from its own stream, so --player alone is unchanged.
import fs from 'node:fs';

const STELLARS = Array.from({ length: 13 }, (_, k) => `nova:${128 + k}`);
/** The stellars of the soak's two systems (synthetic set). */
const STELLARS_OF = { 'nova:128': ['nova:128', 'nova:129', 'nova:133', 'nova:134'], 'nova:129': ['nova:130', 'nova:137'] };
const SYSTEMS = ['nova:128', 'nova:129', 'nova:130', 'nova:131'];
const TAPS = [['land', 0.8, 150], ['hyperjump', 0.35, 500], ['resetNav', 0.3, 700], ['cloak', 0.6, 250], ['nextTarget', 0.6, 90],
    ['nearestTarget', 0.6, 120], ['escortTarget', 0.3, 300], ['board', 0.7, 90], ['plunderCargo', 0.6, 70], ['plunderCredits', 0.6, 70],
    ['plunderFuel', 0.5, 90], ['plunderAmmo', 0.5, 90], ['plunderCapture', 0.5, 110], ['plunderDone', 0.5, 300],
    ['plunderOfferOnly', 0.15, 500], ['debugGiveCredits', 0.1, 700]];
const MESSAGES = ['greetings', 'assistance', 'mercy'];

export function voyageSoakScene(scene, seed, n, mulberry32, mergeInto) {
    const r = mulberry32(seed * 32452843 + n);
    const odds = p => r() < p;
    const int = k => Math.floor(r() * k);
    const pick = a => a[int(a.length)];
    const wrap = v => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
    const { ticks } = scene;
    const spobs = STELLARS_OF[scene.system ?? 'nova:128'].map(id => `planet ${id}`);

    const patch = p => mergeInto(scene.patches ??= {}, p);
    for (const h of ['nova:128', 'nova:129', 'nova:130', 'nova:131']) {
        if (odds(0.3)) patch({ Ship: { [h]: { physics: { multiJump: 1 + int(3), jumpSpeedMult: pick([0.7, 1, 1.6]), jumpDistanceMod: pick([0, -400, -700]) } } } });
        if (odds(0.2)) patch({ Ship: { [h]: { physics: { canJumpWithoutSlowing: true } } } });
        if (odds(0.15)) {
            patch({ Ship: { [h]: { animation: { animationMode: { purpose: 'folding', baseSetCount: 1 + int(6), framesPer: 36,
                setsPerSecond: 0.5 + r() * 8, unfoldWhenFiring: true, stopWhenDisabled: false, hideAltWhenDisabled: false,
                hideLightsWhenDisabled: false } } } } });
        }
    }
    for (const g of ['nova:128', 'nova:129', 'nova:130']) {
        patch({ Govt: { [g]: { flags: { warshipsTakeBribes: odds(0.5), freightersTakeBribes: odds(0.5) },
            flags2: { roadsideAssistance: odds(0.3) } } } });
    }
    for (const id of ['nova:128', 'nova:133', 'nova:134']) {
        if (odds(0.5)) patch({ Planet: { [id]: { minStatus: pick([-5, 0, 5, 32767]) } } });
    }

    const target = () => pick([...scene.npcs, ...scene.ships, ...scene.players]).uuid;
    const hail = () => {
        const kind = pick(['requestAssistance', 'lowerPrice', 'lowerPrice', 'bribe', 'bribe', 'demandTribute', 'releaseTribute', 'message']);
        const stellar = kind.endsWith('Tribute') ? odds(0.9) : odds(0.4);
        return { kind: 'hail', action: { kind, target: stellar ? pick(spobs) : target(),
            ...(kind === 'lowerPrice' || kind === 'bribe' ? odds(0.6) ? { channel: int(3) } : {} : {}),
            ...(kind === 'message' ? { message: pick(MESSAGES) } : {}) } };
    };
    const voyage = (p, from) => {
        const keys = p.keys ??= [], inputs = p.inputs ??= [];
        for (const [action, chance, every] of TAPS) {
            if (!odds(chance)) continue;
            for (let t = from + int(every); t < ticks; t += 5 + int(every * 2)) keys.push([action, t, t + int(6)]);
        }
        for (let t = from + int(400); t < ticks; t += 50 + int(700)) keys.push([`selectStellar${1 + int(9)}`, t, t + 2]);
        if (odds(0.12)) { const t = from + int(ticks); keys.push(['selfDestruct', t, t + 3]); }
        const some = (chance, every, make) => {
            if (odds(chance)) for (let t = from + int(every); t < ticks; t += 1 + int(every * 2)) inputs.push([t, make()]);
        };
        some(0.7, 300, () => ({ kind: 'setJumpRoute', route: Array.from({ length: int(4) }, () => pick(SYSTEMS)) }));
        some(0.4, 400, () => ({ kind: 'autopilot', target: odds(0.15) ? null : pick(spobs) }));
        some(0.4, 200, () => ({ kind: 'setPlanetTarget', target: odds(0.15) ? null : odds(0.1) ? target() : pick(spobs) }));
        some(0.3, 500, () => ({ kind: 'jettisonCargo' }));
        some(0.8, 60, hail);
        if (scene.slice === 'player_escorts') some(0.7, 100, () => ({ kind: 'captureShip', capture: { name: '', escort: true } }));
        inputs.sort((a, b) => a[0] - b[0]);
        const mark = (name, chance, value) => { if (odds(chance)) (p.pilot ??= {})[name] ??= value(); };
        mark('Credits', 0.9, () => ({ credits: int(1e6) }));
        mark('SystemVisit', 0.4, () => 1 + int(5));
        mark('GameDate', 0.5, () => ({ day: 1 + int(28), month: 1 + int(12), year: 1177 }));
        mark('DominatedStellars', 0.2, () => [pick(STELLARS)]);
        mark('StellarBribes', 0.2, () => [[pick(spobs).slice(7), int(30000)]]);
    };

    // Hulks alongside some of the pilots, ready to be boarded.
    scene.players.forEach((p, k) => {
        if (odds(0.6)) {
            Object.assign(p, { vx: 0, vy: 0 });
            const uuid = `hulk${k}`;
            scene.npcs.push({ uuid, shipId: pick(['nova:129', 'nova:129', 'nova:130', 'nova:128']), aiType: 3, govt: pick(['nova:128', 'nova:129']),
                x: wrap(p.x + 4), y: wrap(p.y - 3), rotation: (p.rotation + 0.2) % 6, vx: 0, vy: 0, shield: 0, armor: 1,
                cargo: [[`cargo:${int(6)}`, 1 + int(9)]],
                ...(odds(0.4) ? { components: { Booty: { flags: int(128) } } } : {}) });
            (p.keys ??= []).push(['board', 8, 11], ['plunderCargo', 20 + int(30), 52]);
            (p.inputs ??= []).push([3, { kind: 'setTarget', target: uuid }]);
        }
        if (odds(0.5) && p.outfits.length < 9 && !p.outfits.some(([id]) => id === 'nova:134' || id === 'nova:140')) {
            p.outfits.push([pick(['nova:134', 'nova:140']), 1]);
        }
    });
    for (const p of scene.players) voyage(p, 0);

    const fighters = scene.npcs.filter(s => !s.uuid.startsWith('hulk'));
    if (scene.system !== 'nova:129' && fighters.length && odds(0.5)) {
        // A fleet called out before the scene began.
        const spob = pick(['nova:128', 'nova:133']);
        (scene.stellarDefense ??= {})[spob] = { dude: pick(['nova:128', 'nova:130']), count: 1 + int(9) };
        (scene.defenseFleets ??= {})[`planet ${spob}`] ??= { launched: int(2), nextLaunch: 200 + int(400), demanders: [scene.players[0].uuid] };
    }

    // Ships that come in: a third pilot, or a pilot back in another hull.
    scene.arrivals ??= [];
    scene.records ??= [];
    const server = (tick, ...inputs) => scene.records.push({ tick, peerId: 'server', seq: 900, inputs });
    for (let k = 0, count = int(3); k < count; k++) {
        const back = odds(0.5) ? pick(scene.players) : undefined;
        const tick = 50 + int(Math.max(1, ticks - 200)), near = pick(fighters.length ? fighters : scene.players);
        if (back && odds(0.6)) back.inputs.push([Math.max(1, tick - int(300)), { kind: 'removeEntity', uuid: back.uuid }]);
        if (scene.arrivals.some(a => a.tick === tick)) continue;
        const a = { tick, uuid: back?.uuid ?? `guest${k}`, peerId: back?.peerId ?? `guest${k}`, shipId: pick(['nova:128', 'nova:129', 'nova:130', 'nova:131']),
            x: Math.round(wrap(near.x + (r() - 0.5) * 900)), y: Math.round(wrap(near.y + (r() - 0.5) * 900)),
            rotation: Math.round(r() * 6283) / 1000, vx: int(100) - 50, vy: int(100) - 50,
            outfits: [['nova:128', 1 + int(4)], ...(odds(0.5) ? [['nova:129', 1], ['nova:130', int(30)]] : []), ...(odds(0.3) ? [['nova:134', 1]] : [])],
            steps: odds(0.6) ? 1 + int(150) : 0 };
        if (a.steps && odds(0.6)) a.leftAt = int(20000);
        if (odds(0.3)) (a.pilot ??= {}).SentHail = { to: target(), message: 'mercy', seq: 1 + int(5), at: int(3000) };
        // (A returning pilot's own keys go on; a guest's are new.)
        if (!back) { voyage(a, tick + 1); a.random = { fire: 0.4 + r() * 0.4, relay: r() * 0.05 }; }
        scene.arrivals.push(a);
    }
    if (odds(0.2)) server(int(ticks), { kind: 'removePeer', peerId: pick(scene.players).peerId });
    if (odds(0.3)) server(int(ticks), { kind: 'removeEntity', uuid: pick(scene.npcs).uuid });
    if (odds(0.4)) server(int(ticks / 2), { kind: 'roomSpeed', speed: 2 });
    if (odds(0.3)) server(Math.floor(ticks / 2) + int(ticks / 2), { kind: 'roomSpeed', speed: 1 });
    if (odds(0.3)) server(int(ticks), { kind: 'roomSeed', seed: int(2 ** 32) });
    scene.name += '_voyages';
    return scene;
}

/** What the voyages of a digest came to: the player components seen at a
 * checkpoint, and the uuids that came or went. */
export function voyageCoverage(digestPath) {
    const seen = new Set();
    for (const line of fs.readFileSync(digestPath, 'utf8').split('\n').filter(Boolean)) {
        for (const c of Object.keys(JSON.parse(line).comps ?? {})) seen.add(c);
    }
    const names = ['Boarding', 'BoardedComponent', 'Jump', 'Autopilot', 'Cloak', 'SentHail', 'StellarHaggle', 'StellarBribes', 'FuelHaggle',
        'MercyHaggle', 'Assistance', 'DefenseFleet', 'Fold', 'GateTransit', 'SelfDestruct'];
    return `voyages: ${[...seen].filter(c => names.some(k => c.startsWith(k))).sort().join(' ') || 'nothing seen'}`;
}
