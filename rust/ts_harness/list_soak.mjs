// Soak option --lists: every pilot's lists start a few entries under their inline
// sizes (crate::spill), and the inputs take them across and back by chance; pilots out of
// everybody's way do so all through the run, whatever the seed.
// What only a full room could fill (special ships, a payroll, pilots after one stellar) and what
// the data has too few of (kinds of round) is left to scenes, and to rust/tiny.sh, whose build
// spills all of it in any soak. LISTS below names each exception, with its reason.
//   node ts_harness/list_soak.mjs [--tiny] <log of ai_soak.mjs>...
// adds up what the soaks' `lists` lines counted and names what need not cross; exit 1 if anything that must never did.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const GUNS = ['128', '129', '131', '132', '133', '143', '144', '145', '146', '147', '148', '149', '175', '176', '178', '180', '138', '150'];
const ROUNDS = ['130', '139', '151', '177', '179'], OTHERS = ['141', '142', '171', '174', '140'];
/** Oütfs without a wëap, round, jammer, bomb or capability. (A mission's strings give and take any.) */
const PLAIN = ['135', '136', '137', '152', '155', '156', '170', '172', '173'];
const nova = n => `nova:${n}`;

/** The option on the finished scene (missions stage, with players). `tiny`: for the build with 2 entries inline. */
export function listSoakScene(scene, seed, mulberry32, mergeInto, tiny) {
    const r = mulberry32(seed * 86028121 + scene.npcs.length + 9);
    const odds = p => r() < p, int = (a, b) => a + Math.floor(r() * (b - a + 1));
    const some = (all, n) => { const rest = [...all]; return Array.from({ length: Math.min(n, rest.length) }, () => rest.splice(int(0, rest.length - 1), 1)[0]); };
    // A jump may be of more hops than the 63 a list of them holds inline.
    mergeInto(scene.patches ??= {}, { Ship: Object.fromEntries(['128', '129', '130', '131', '132', '133'].map(h => [nova(h), { physics: { multiJump: tiny ? int(2, 5) : int(62, 66) } }])) });
    const { system = 'nova:128' } = scene, next = system === 'nova:128' ? 'nova:129' : 'nova:128';
    // (nova:129's own stellar without a defence is a gate, of which nobody demands tribute: it gets another.)
    if (system !== 'nova:128') mergeInto(scene.patches, { System: { [system]: { planets: ['nova:130', 'nova:137', 'nova:134'] } } });
    const here = system === 'nova:128' ? [134, 129, ...(tiny ? [] : [128])] : [134, ...(tiny ? [] : [137])];
    const far = Array.from({ length: 700 }, (_, i) => nova(3000 + i * 137 % 700));
    [...scene.players, ...(scene.arrivals ?? [])].forEach((p, index) => {
        const start = p.tick ?? 0, inputs = p.inputs ??= [], keys = p.keys ??= [], pilot = p.pilot ??= {};
        // 14 to 17 kinds of wëap, 28 to 34 of oütf.
        const have = new Map(tiny ? (p.outfits ?? []).slice(0, 1) : p.outfits ?? []);
        const top = (ids, n) => { for (const id of some(ids.map(nova).filter(id => !have.has(id)), n)) have.set(id, ROUNDS.includes(id.slice(5)) ? int(2, 20) : 1); };
        const guns = () => [...have.keys()].filter(id => GUNS.includes(id.slice(5))).length;
        // (Tiny: a wëap at most for half of them, and nothing else, so that all that is taken away brings the list back inline.)
        const light = tiny && odds(0.5);
        if (light) have.clear();
        top(GUNS, (light ? int(0, 1) : tiny ? int(0, 3) : int(14, 17)) - guns());
        if (!tiny) top([...ROUNDS, ...OTHERS], 10);
        top(PLAIN, (tiny ? int(1, 4) : int(28, 34)) - have.size);
        p.outfits = [...have];
        const plain = new Set(PLAIN.map(nova).filter(id => have.has(id))), other = [...GUNS, ...ROUNDS, ...OTHERS].map(nova), others = new Set(other.filter(id => have.has(id)));
        const kinds = Array.from({ length: tiny ? 5 : 74 }, (_, i) => `mission:nova:${600 + i}`), held = new Set(kinds.slice(0, tiny ? int(0, 4) : int(60, 66)));
        p.cargo = [...(p.cargo ?? []).filter(([k]) => !k.startsWith('mission:nova:6')), ...[...held].map(k => [k, 1])];
        for (let t = start + int(10, 60); t < scene.ticks; t += int(20, 90)) {
            const none = light && odds(0.5) && plain.size > 0 && [...plain].map(k => (plain.delete(k), [k, -1]));
            const flip = (set, all, n) => some(all, tiny ? Math.min(n, 3) : n).map(k => (set.delete(k) ? [k, -1] : (set.add(k), [k, 1])));
            inputs.push([t, { kind: 'refuseMission', refused: { missionId: nova(900), ...(none ? { outfitsDelta: none } : odds(0.7) ? { outfitsDelta: flip(plain, PLAIN.map(nova), int(1, 5)) } : {}),
                ...(odds(0.7) ? { cargoDelta: flip(held, kinds, int(1, 9)) } : {}) } }]);
            if (odds(0.4)) inputs.push([t + int(0, 2), { kind: 'refuseMission', refused: { missionId: nova(901), outfitsDelta: flip(others, other, int(1, 4)) } }]);
        }
        // Stellars, and the strings they owe: 192 or so and 30 to 32. (Pilots begin with those that are
        // here, most of them, and give up and demand them in turn; nothing defends them.)
        const owed = Array.from({ length: tiny ? int(0, 2) : int(30, 32) }, (_, i) => ({ seq: i + 1, planetId: far[i], kind: odds(0.5) ? 'dominate' : 'release' }));
        const own = new Set(here.filter(() => odds(0.7)));
        Object.assign(pilot, { CombatRating: { kills: 30000 }, DominatedStellars: [...far.slice(0, tiny ? int(0, 1) : int(190, 192)), ...[...own].map(nova)],
            PendingStellarSetStrings: { next: owed.length + 1, pending: [...owed] } });
        for (let t = start + int(10, 50); t < scene.ticks; t += int(15, 50)) {
            const id = here[int(0, here.length - 1)], target = `planet ${nova(id)}`;
            if (odds(0.35) && owed.length) {
                const { seq, planetId } = owed.shift();
                inputs.push([t, { kind: 'stellarSetString', record: { seq, planetId, creditsDelta: int(-9, 9) } }]);
            } else {
                inputs.push([t, { kind: 'hail', action: { kind: own.has(id) ? 'releaseTribute' : 'demandTribute', target } }]);
                if (!own.delete(id)) own.add(id);
            }
        }
        // Routes of 126 to 131 hops there and back, and jumps along them.
        for (let t = start + int(5, 100); t < scene.ticks; t += int(60, 250)) {
            inputs.push([t, { kind: 'setJumpRoute', route: Array.from({ length: odds(0.8) ? (tiny ? int(1, 6) : int(126, 131)) : int(0, 3) }, (_, i) => (i % 2 ? system : next)) }]);
            if (odds(0.5)) keys.push(['hyperjump', t + 9, t + 12]);
        }
        // A përs beside the pilot has a wëap to give: the 17th, for some.
        const gift = GUNS.map(nova).filter(id => !have.has(id) && id !== 'nova:138' && id !== 'nova:150')[0];
        if (gift && p.tick === undefined) {
            scene.npcs.push({ uuid: `giver${index}`, shipId: 'nova:129', aiType: 3, govt: 'nova:128', x: p.x + 4, y: p.y - 3, rotation: p.rotation, vx: p.vx, vy: p.vy, shield: 0, armor: 1,
                components: { Booty: { credits: 0, grant: { outfits: [gift], count: 1, chance: 100 } }, PersComponent: { id: nova(950 + index), name: 'Oda Finch', subtitle: '' } } });
            inputs.push([3, { kind: 'setTarget', target: `giver${index}` }]);
            keys.push(['board', 5, 8], ['plunderDone', 30, 33]);
        }
    });
    // By chance alone a list may never cross in a rollback, which plays the true inputs only now and
    // then. So, whatever the seed: pilots out of everybody's way who take each list across its inline
    // size and back, all through the run.
    const N = tiny ? { outfits: 2, cargo: 2, route: 2, via: 2, dominated: 2, pending: 2 }
        : { outfits: 32, cargo: 64, route: 128, via: 63, dominated: 192, pending: 32 };
    // (`gunner`: 16 kinds of wëap, or 2, and one more by turns.)
    const pilot = (uuid, peerId, x, y, more) => ({ uuid, peerId, shipId: 'nova:130', x, y, rotation: 0, vx: 0, vy: 0, outfits: [['nova:128', 1]], keys: [], inputs: [], ...more });
    const hops = n => Array.from({ length: n }, (_, i) => (i % 2 ? system : next));
    const clerk = pilot('clerk', 'clerk', 8000, 8000, { pilot: { CombatRating: { kills: 30000 }, DominatedStellars: far.slice(0, N.dominated),
        PendingStellarSetStrings: { next: N.pending + 1, pending: far.slice(0, N.pending).map((planetId, i) => ({ seq: i + 1, planetId, kind: 'dominate' })) } },
    // (As many oütfs as fit; the last PLAIN one comes and goes.)
    outfits: (tiny ? PLAIN.slice(0, 2) : [...ROUNDS, ...OTHERS, ...PLAIN.slice(0, 8), ...GUNS.slice(0, 14)]).map(id => [nova(id), 1]),
    cargo: Array.from({ length: N.cargo }, (_, i) => [`mission:nova:${600 + i}`, 1]) });
    const owed = clerk.pilot.PendingStellarSetStrings.pending.map(e => [e.seq, e.planetId]), stellar = nova(here[0]);
    for (let t = 6 + int(0, 5), k = 0; t + 6 < scene.ticks; t += 7, k++) {
        const more = k % 2 === 0, by = more ? 1 : -1;
        owed.push([N.pending + 1 + k, stellar]);
        const [seq, planetId] = owed.shift();
        clerk.inputs.push([t, { kind: 'hail', action: { kind: more ? 'demandTribute' : 'releaseTribute', target: `planet ${stellar}` } }],
            [t + 3, { kind: 'stellarSetString', record: { seq, planetId, creditsDelta: 1 } }],
            [t + 1, { kind: 'refuseMission', refused: { missionId: nova(900), outfitsDelta: [[nova(PLAIN[8]), by]], cargoDelta: [['mission:nova:699', by]] } }],
            [t + 2, { kind: 'setJumpRoute', route: hops(N.route + (more ? 1 : 0)) }]);
    }
    scene.players.push(clerk);
    const guns = GUNS.slice(0, tiny ? 3 : 17), gunner = pilot('gunner', 'gunner', 8000, -8000, { outfits: guns.map(id => [nova(id), 1]), keys: [['firePrimary', 3, scene.ticks], ['fireSecondary', 3, scene.ticks]] });
    for (let t = 8 + int(0, 5), k = 0; t < scene.ticks; t += 7, k++) gunner.inputs.push([t, { kind: 'refuseMission', refused: { missionId: nova(901), outfitsDelta: [[nova(guns[1]), k % 2 ? 1 : -1]] } }]);
    scene.players.push(gunner);
    // One after another starts a jump of more hops than are held inline.
    mergeInto(scene.patches, { Ship: { 'nova:131': { physics: { multiJump: N.via + 3 } } } });
    for (let k = 0, t = 8 + int(0, 9); t + 20 < scene.ticks; k++, t += tiny ? 30 : 45) {
        scene.players.push(pilot(`jumper${k}`, `jumper${k}`, -7500 + 700 * k, 6500, { shipId: 'nova:131', inputs: [[t - 5, { kind: 'setJumpRoute', route: hops(N.via + 3) }]], keys: [['hyperjump', t, t + 3]] }));
    }
    // One after another boards a përs who has one more kind of wëap for him than he can hold inline.
    const bays = ['138', '150'], kinds = GUNS.filter(id => !bays.includes(id)), full = tiny ? kinds.slice(0, 2) : [...kinds.slice(0, 15), '138'], gun = kinds[tiny ? 2 : 15];
    for (let k = 0, t = 4 + int(0, 9); t + 40 < scene.ticks; k++, t += 70) {
        const x = -7500 + 900 * k, y = 4500, uuid = `heir${k}`;
        scene.npcs.push({ ...pilot(`patron${k}`, undefined, x + 4, y - 3), shipId: 'nova:129', aiType: 3, govt: 'nova:128', shield: 0, armor: 1,
            components: { Booty: { credits: 0, grant: { outfits: [nova(gun)], count: 1, chance: 100 } }, PersComponent: { id: nova(980 + k), name: 'Oda Finch', subtitle: '' } } });
        scene.players.push(pilot(uuid, uuid, x, y, { outfits: full.map(id => [nova(id), 1]), inputs: [[t, { kind: 'setTarget', target: `patron${k}` }]],
            keys: [['board', t + 2, t + 5], ['plunderDone', t + 27, t + 30]] }));
    }
    if (tiny) {
        const id = nova(system === 'nova:128' ? 128 : 137);
        mergeInto(scene.patches, { Planet: { [id]: { flags: { canLand: true, uninhabited: false } } } });
        (scene.stellarDefense ??= {})[id] ??= { dude: 'nova:130', count: 30 };
        const server = (tick, ...uuids) => (scene.records ??= []).push({ tick, peerId: 'server', seq: 7000 + tick, inputs: uuids.map(peerId => ({ kind: 'removePeer', peerId })) });
        // One after another demands tribute of a stellar that is defended, and the last but one leaves: they are three and two in turn.
        for (let k = 0, t = 8 + int(0, 8); t + 8 < scene.ticks; k++, t += 16) {
            scene.players.push(pilot(`tax${k}`, `tax${k}`, -7500 + 500 * (k % 8), -7000 + 300 * (k >> 3), { pilot: { CombatRating: { kills: 30000 } },
                inputs: [[t, { kind: 'hail', action: { kind: 'demandTribute', target: `planet ${id}` } }]] }));
            if (k > 1) server(t + 8, `tax${k - 2}`);
        }
        // Pilots who come back to three hired escorts that waited for them, and let one go: only so does a payroll grow in flight.
        for (let k = 0, t = 40 + int(0, 40); t + 30 < scene.ticks; k++, t += 80) {
            const peerId = `crew${k}`, uuid = `boss${k}`, x = -8000 + 1500 * k, y = 8000;
            const ship = (uuid, dx, more) => ({ uuid, shipId: 'nova:129', x: x + dx, y, rotation: 0, vx: 0, vy: 0, ...more });
            while (scene.arrivals?.some(a => a.tick === t)) t++;
            (scene.arrivals ??= []).push(ship(uuid, 0, { peerId, tick: t, outfits: [['nova:128', 1]], inputs: [[t + 14, { kind: 'removeEntity', uuid: `${peerId}-0` }]] }));
            scene.npcs.push(...[0, 1, 2].map(slot => ship(`${peerId}-${slot}`, 150 + 150 * slot, { aiType: 0, govt: null, hiredBy: uuid, slot, owner: peerId })));
        }
        // One after another takes a prize as an escort, which remembers the rounds it has: three kinds; or, in turn, one, of a ship that
        // is the clerk's escort and had three when he took it.
        mergeInto(scene.patches, { Outfit: { 'nova:153': { marines: 4000 } } });
        for (let k = 0, t = 4 + int(0, 9); t + 100 < scene.ticks; k++, t += 45) {
            const x = -7500 + 900 * k, y = 5500, uuid = `keeper${k}`, uuids = `prize-${k}`, three = ROUNDS.slice(0, 3).map(id => [nova(id), 2]);
            scene.npcs.push({ uuid: uuids, shipId: 'nova:130', x: x + 4, y: y - 3, rotation: 0, vx: 0, vy: 0, aiType: 3, govt: 'nova:128', shield: 0, armor: 1, outfits: three,
                ...(k % 2 ? { aiType: 0, govt: null, hiredBy: 'clerk', slot: k, owner: 'clerk', outfits: three.slice(1, 2),
                    components: { PlayerEscort: { player: 'clerk', parent: 'clerk', provenance: 'captured', deal: { kind: 'none' }, ammoStock: three } } } : {}) });
            scene.players.push(pilot(uuid, uuid, x, y, { shipId: 'nova:129', pilot: { Credits: { credits: 900 } }, outfits: [['nova:153', 1]],
                inputs: [[t, { kind: 'setTarget', target: uuids }], [t + 90, { kind: 'captureShip', capture: { name: 'Heron', escort: true } }]],
                keys: [['board', t + 2, t + 5], ...[22, 42, 62].map(k => ['plunderCapture', t + k, t + k + 3])] }));
        }
        // Pilots who accept a mission with four special ships, and give it up, again and again.
        for (let k = 0; k < 2; k++) {
            const peerId = `chief${k}`, uuid = `chief-${k}`, x = -8000 + 1500 * k, y = -8000, inputs = [];
            for (let c = 0, t = 20 + 40 * k + int(0, 20); t + 40 < scene.ticks; c++, t += 80) {
                const ships = [0, 1, 2, 3].map(slot => ({ uuid: `${uuid}-${c}-s${slot}`, shipId: 'nova:133', x: x + 150 + 150 * slot, y, rotation: 0, vx: 0, vy: 0, aiType: 3,
                    govt: 'nova:130', formation: { leader: uuid, slot }, firingGroup: uuid, hold: 'missionGoal', npcState: { departAt: 1e15 }, missionShip: { mission: 'nova:132', owner: uuid } }));
                inputs.push([t, { kind: 'acceptMission', accepted: { missionId: 'nova:132', mission: { id: 'nova:132', shipObjective: { goal: 3, total: 4, behavior: 1 } }, ships } }],
                    [t + int(12, 35), { kind: 'abortMission', aborted: { missionId: 'nova:132' } }]);
            }
            scene.players.push(pilot(uuid, peerId, x, y, { pilot: { Credits: { credits: 900 } }, missions: [{ id: 'nova:140', shipObjective: { goal: 3, total: 3, behavior: 1 } }], inputs }));
        }
    }
    mergeInto(scene.patches, { Planet: Object.fromEntries(here.map(id => [nova(id), { flags: { canLand: true, uninhabited: false },
        domination: { onDominate: 'b900', onRelease: 'b901' }, defense: null }])) });
    if (tiny || scene.npcs.length > 50) scene.overShipCap = true;
    scene.name += '_lists';
    return scene;
}

/** Adds the counts of a run of `nova_sim lists` (`where` 'run') or of run_wasm's rollbacks to `all`. */
export function addCrossings(all, where, said) {
    const add = (name, out, back) => {
        const c = ((all[where] ??= {})[name] ??= [0, 0]);
        c[0] += +out; c[1] += +back;
    };
    for (const m of said.matchAll(/^ {2}(\w+): .*into a pool (\d+) times, back inline (\d+) times$/gm)) add(m[1], m[2], m[3]);
    for (const l of said.matchAll(/^lists that crossed .*?: (.*)$/gm)) for (const m of l[1].matchAll(/(\w+) (\d+)\/(\d+)/g)) add(m[1], m[2], m[3]);
}

/** What must have crossed, in the run and in what was rolled back: [into a pool, back inline], each true, or why it need not. */
const HOPS = "never: a jump's hops are written once, as it starts (TS jump_plugin.ts, `via`), and go with it, all at once";
const ROUNDS_16 = 'the data has five kinds of round and 16 fit inline: the scene caps_magazine takes it both ways';
const full = scene => `only a full room has so many: the scene ${scene}`;
const LISTS = {
    outfits: [true, true], cargo: [true, true], weapons_state: [true, true], weapons_local: [true, true], route: [true, true],
    jump_via: [true, HOPS], dominated: [true, true], pending: [true, true], ammo_stock: [ROUNDS_16, ROUNDS_16],
    live: [full('caps_live'), full('caps_live')], payroll: [full('caps_payroll'), full('caps_payroll')],
    demanders: [full('caps_player'), full('caps_leave')],
};
/** With 2 entries inline there are no more exceptions than those that TS or the engine makes. */
const LISTS_TINY = { ...LISTS, ammo_stock: [true, true], live: [true, true], payroll: [true, true], demanders: [true, true] };

/** The counts, a line each for the run and for what was rolled back. */
export const crossingLines = all => ['run', 'rolled back'].map(w =>
    `lists, ${w} (into a pool / back inline): ${Object.keys(all[w] ?? {}).sort().map(k => `${k} ${all[w][k].join('/')}`).join(', ')}`);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const all = {}, args = process.argv.slice(2), one = args.indexOf('--both-ways');
    // --both-ways <list>[,<list>]: the files are what nova_sim lists and run_wasm.mjs say of one scene, and those lists must cross.
    const lists = one >= 0 ? Object.fromEntries(args.splice(one, 2)[1].split(',').map(l => [l, [true, true]])) : args.includes('--tiny') ? LISTS_TINY : LISTS;
    for (const log of args.filter(a => a !== '--tiny')) {
        const said = fs.readFileSync(log, 'utf8');
        if (one >= 0) { addCrossings(all, said.includes('LISTS OK') ? 'run' : 'rolled back', said); continue; }
        for (const l of said.matchAll(/^lists, (run|rolled back) .*?: (.*)$/gm)) {
            for (const [, name, out, back] of l[2].matchAll(/(\w+) (\d+)\/(\d+)/g)) {
                const c = ((all[l[1]] ??= {})[name] ??= [0, 0]);
                c[0] += +out; c[1] += +back;
            }
        }
    }
    if (one >= 0) for (const w in all) all[w] = Object.fromEntries(Object.entries(all[w]).filter(([k]) => lists[k]));
    for (const l of crossingLines(all)) console.log(l);
    const never = [], but = new Map();
    for (const w of ['run', 'rolled back']) {
        for (const k of Object.keys(all[w] ?? {})) if (!lists[k]) never.push(`${k}, which this script does not know (${w})`);
        for (const [k, ways] of Object.entries(lists)) ways.forEach((must, way) => {
            const n = all[w]?.[k]?.[way] ?? 0, what = `${k} ${['into a pool', 'back inline'][way]}`;
            if (must !== true) but.set(what, { why: must, n: { ...but.get(what)?.n, [w]: n } });
            else if (!n) never.push(`${what} (${w})`);
        });
    }
    if (never.length) console.log(`NEVER CROSSED: ${never.join(', ')}`);
    else console.log(`CROSSINGS OK: ${Object.keys(lists).length} lists, each into a pool and back inline, in the run and in what was rolled back${but.size ? ', but for' : ''}`);
    for (const [what, { why, n }] of but) console.log(`  ${what}, ${n.run} in the run, ${n['rolled back']} rolled back: ${why}`);
    process.exit(never.length ? 1 : 0);
}
