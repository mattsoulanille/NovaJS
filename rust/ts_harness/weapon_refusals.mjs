// Wëaps the Rust engine does not run, on every way a ship comes into a room:
// each is refused, never run and never a trap. What the scene itself brings
// (genesis ships and stellars, düdes, flëts, përs, reinforcement and defence fleets, and
// what their bays launch) is refused at load. What an input brings (a mission's
// ship, an entrant, and what their bays launch) is dropped as the input comes, with the
// reason, and the room is the one that was never sent it, in trace, digest and
// snapshot state (`nova_sim refusals`; in wasm the digest).
//   node weapon_refusals.mjs <nova_sim> <sim_wasm.wasm> <parity outDir> <stellar outDir> [--survey] [--jobs N]
// <parity outDir>: scene pilot_derelicts's, which has all those ways but an armed
// stellar, and <stellar outDir> ai2_stellar_guns's; their bundles are edited. --survey only says what <nova_sim> does with each (an older
// build). Exits 1 on any that is not refused as it should be.
import './own_checkout.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { weaponEffectiveReach, weaponReach } from 'nova/dist/src/nova_plugin/ship/weapon_range.js';
import { bundleText, plainText as text, readBundle, roomText, tablesText } from './bundle_text.mjs';
import { withoutDropped } from './dropped.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const [native, wasmPath, dir, stellarDir] = process.argv.slice(2);
const survey = process.argv.includes('--survey');
const opt = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or;
const JOBS = Number(opt('--jobs', 8)), PART = opt('--part');
if (PART === undefined) {
    // (Each job has every JOBSth case, and prints its rows as JSON last.)
    const texts = await Promise.all(Array.from({ length: JOBS }, (_, k) => new Promise(done => {
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), '--part', `${k}/${JOBS}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let text = '';
        p.stdout.on('data', d => { text += d; });
        p.on('close', code => done([code, text]));
    })));
    const broke = texts.filter(([code]) => code !== 0).length;
    const rows = broke ? [] : texts.flatMap(([, text]) => JSON.parse(text.trim().split('\n').pop()));
    const bad = rows.filter(r => r[2]).length;
    if (survey) for (const [way, kind, verdict] of rows) console.log(`${verdict.padEnd(20)} ${way}: ${kind}`);
    else {
        for (const [way, kind, verdict] of rows) if (verdict) console.log(`NOT REFUSED: ${way}, ${kind}: ${verdict}`);
        console.log(broke || bad || !rows.length ? `WEAPON REFUSALS FAILED: ${bad} of ${rows.length}, ${broke} jobs ended early` : `WEAPON REFUSALS OK: ${rows.length} ways and kinds, native and wasm`);
    }
    process.exit(broke || (!survey && (bad || !rows.length)) ? 1 : 0);
}
const [part, parts] = PART.split('/').map(Number);
const bundleOf = d => readBundle(path.join(d, 'bundle.json'));
const whole = bundleOf(dir), stellar = bundleOf(stellarDir), inputsText = fs.readFileSync(path.join(dir, 'inputs.json'), 'utf8');
const HULL = 'nova:950', BAD = 'nova:900', BAY = 'nova:901', GUN = 'nova:128', REAL_BAY = 'nova:133';

/** What is not ported (but for a beam without its animation: the data of a
 * bundle with one does not parse, whoever mounts it): makes BAD in `weapons`. */
const sub = id => ({ id, count: 1, theta: 0, limit: 0, fireAtNearest: false, subIfExpire: true });
const gun = (w, more) => { w[BAD] = { ...structuredClone(w[GUN]), id: BAD, ...more }; };
const subOf = (w, more) => { gun(w, { submunitions: [sub('nova:902')] }); w['nova:902'] = { ...structuredClone(w[GUN]), id: 'nova:902', ...more }; };
const KINDS = {
    'guidance there is none of': w => gun(w, { guidance: 'thrown' }),
    'submunition that is a bay': w => gun(w, { submunitions: [sub(REAL_BAY)] }),
    'submunition of a guidance there is none of': w => subOf(w, { guidance: 'thrown' }),
    'chain of 9 submunitions': w => {
        for (let k = 0; k < 9; k++) w[`nova:91${k}`] = { ...w[GUN], id: `nova:91${k}`, submunitions: k < 8 ? [sub(`nova:91${k + 1}`)] : [] };
        gun(w, { submunitions: [sub('nova:910')] });
    },
};

/** outfit_plugin.ts deriveWeaponsState's state of the wëap `id`. */
function weaponState(weapons, id, { count, firing }) {
    const finite = { Infinity: Infinity };
    const w = JSON.parse(JSON.stringify(weapons), (_, v) => finite[v] ?? v);
    const reach = weaponReach(w[id]), subReach = weaponEffectiveReach(w[id], x => w[x]);
    const turreted = ['turret', 'beamTurret', 'frontQuadrant', 'rearQuadrant', 'pointDefense', 'pointDefenseBeam'];
    return { count, firing, fireGroup: w[id].fireGroup, ...(Number.isFinite(reach) ? { reach } : {}),
        ...(Number.isFinite(subReach) && subReach > reach ? { subReach } : {}),
        ...(turreted.includes(w[id].guidance) ? { turreted: true } : {}),
        };
}

/** The wëap a ship's components mount first (never its bay) becomes `id`, and
 * the oütf that mounts it one of the same number. */
function mount(b, components, id) {
    const { Outfit, Weapon } = b.gameData;
    for (const c of components) {
        const old = c.WeaponsStateComponent.find(([w]) => w !== REAL_BAY)[0];
        for (const row of c.OutfitsStateComponent ?? []) {
            const { weapons, ...rest } = Outfit[row[0]];
            if (!(old in (weapons ?? {}))) continue;
            Outfit[id] = { ...rest, id, weapons: Object.fromEntries(Object.entries(weapons).map(([w, n]) => [w === old ? id : w, n])) };
            row[0] = id;
        }
        for (const [k, rows] of Object.entries(c)) {
            const row = ['WeaponsStateComponent', 'WeaponsComponent'].includes(k) && rows.find(([w]) => w === old);
            if (!row) continue;
            row[0] = id;
            if (k === 'WeaponsStateComponent') row[1] = weaponState(Weapon, id, row[1]);
        }
    }
}
/** What the room's tables name, `of` them (its ship's key among `tsShips`), gets a shïp of its own, HULL, which is sold with what that ship has (`stock`). */
const spawned = (key, of) => b => {
    const t = b.tsShips.spawnTemplates[key], entry = of(b), at = ['ship', 'leadShip', 'id'].find(k => k in entry);
    if (entry[at] !== key.split('|')[0]) throw new Error(`${key}: the room's tables name ${entry[at]} there`);
    ownHull(b, entry[at]);
    entry[at] = HULL;
    return [t.derived, t.provided];
};
/** (Shïps with several oütfs have an order for them.) */
const order = (b, id) => { if (b.outfitOrder) b.outfitOrder[id] = Object.keys(b.gameData.Ship[id].outfits); };
const ownHull = (b, was, id = HULL) => {
    b.gameData.Ship[id] = { ...structuredClone(b.gameData.Ship[was]), id };
    order(b, id);
};
const spawner = b => b.statics.find(s => s.components.NpcSpawner).components.NpcSpawner;
const flet = b => spawner(b).entries.find(e => e.fleet).fleet;
const reinforcement = b => b.encounters.reinforcements.fleet;
/** The case's log. The engine reads the ships of an input from its record; what the bundle has of them is kept alike. */
let log;
/** The components of the ship `uuid` in its record: the rows are the record's own. (Without the wëaps' state, which TS then derives: the bundle's says which there are.) */
const sent = (uuid, derived) => {
    for (const i of log.records.flatMap(r => r.inputs)) {
        const e = i.kind === 'addEntity' && i.uuid === uuid ? i.entity : (i.accepted?.ships ?? []).find(s => s.uuid === uuid)?.entity;
        if (!e) continue;
        // (One that comes with its shïp's stock does not say it: here it does, for another wëap to go there.)
        if (!e.components.some(([k]) => k === 'OutfitsStateComponent')) e.components.push(['OutfitsStateComponent', structuredClone(derived.OutfitsStateComponent)]);
        return { WeaponsStateComponent: structuredClone(derived.WeaponsStateComponent), ...Object.fromEntries(e.components) };
    }
    throw new Error(`no record brings ${uuid}`);
};
const added = uuid => b => { const a = b.tsShips.added.find(x => x.uuid === uuid); return [sent(uuid, a.derived), a.derived, a.provided]; };
const mission = uuid => b => { const c = b.tsShips.missionShips.find(s => s.uuid === uuid).components; return [sent(uuid, c), c]; };
/** The fighter of the bay `bay` gets a shïp of its own, HULL: the engine judges it by what that is sold with (`stock`). */
const itsHull = (b, bay) => {
    const { Weapon } = b.gameData, t = b.tsShips.fighterTemplates[REAL_BAY];
    ownHull(b, Weapon[bay].shipID);
    Weapon[bay] = { ...Weapon[bay], shipID: HULL };
    return [t.derived, t.provided];
};
/** HULL is sold with what the ship has that TypeScript made of the shïp it was. */
const stock = (b, [template]) => {
    const rows = template.OutfitsStateComponent.map(([id, { count }]) => [id, count]);
    b.gameData.Ship[HULL].outfits = Object.fromEntries(rows);
    if (b.outfitOrder) b.outfitOrder[HULL] = rows.map(r => r[0]);
};
/** A bay of its own, BAY, on `of`, whose fighter mounts the wëap. */
const itsBay = of => b => {
    const w = b.gameData.Weapon;
    w[BAY] = { ...structuredClone(w[REAL_BAY]), id: BAY };
    mount(b, of(b), BAY);
    return itsHull(b, BAY);
};
/** The fighter of a bay has a bay itself, BAY: that one's fighter mounts the wëap. */
const nested = b => {
    const { Outfit, Ship, Weapon } = b.gameData, was = Weapon[REAL_BAY].shipID, mid = 'nova:951';
    Weapon[BAY] = { ...structuredClone(Weapon[REAL_BAY]), id: BAY };
    Outfit[BAY] = { ...structuredClone(Outfit[GUN]), id: BAY, weapons: { [BAY]: 1 } };
    ownHull(b, was, mid);
    Ship[mid].outfits = { ...Ship[mid].outfits, [BAY]: 1 };
    order(b, mid);
    Weapon[REAL_BAY] = { ...Weapon[REAL_BAY], shipID: mid };
    return itsHull(b, BAY);
};
const genesis = b => [b.genesis.entities.find(e => e.kind === 'ship' && e.components.WeaponsStateComponent).components];
/** An oütf a boarded përs gives, which mounts BAD. */
const gift = b => {
    const { Outfit } = b.gameData;
    Outfit[BAD] = { ...Outfit[GUN], id: BAD, weapons: { [BAD]: 1 } };
    spawner(b).persEntries[1].grant = { outfits: [BAD], count: 1, chance: 100 };
    return [];
};
const LOAD = {
    'genesis ship': genesis,
    "genesis ship's fighter": itsBay(genesis),
    'spawned düde': spawned('nova:132|nova:131|1', b => spawner(b).entries[0].dude.ships[1]),
    "spawned flët's lead": spawned('nova:130|nova:131|0', flet),
    "spawned flët's escort": spawned('nova:129|nova:131|0', b => flet(b).escorts[0]),
    "reinforcement flët's lead": spawned('nova:129|nova:131|0', reinforcement),
    "reinforcement flët's escort": spawned('nova:128|nova:131|0', b => reinforcement(b).escorts[0]),
    'përs': spawned('nova:129|nova:128|3', b => spawner(b).persEntries[1]),
    'defence fleet': spawned('nova:131|nova:131|3', b => b.defenseFleets['planet nova:128'].dude.ships[0]),
    "spawned flët lead's fighter": b => itsHull(b, REAL_BAY),
    "its fighter's fighter": nested,
    "a përs' gift": gift,
    stellar: b => [b.statics.find(s => s.components.WeaponsStateComponent).components],
};
const INPUT = {
    "mission's ship": mission('ann-m0'),
    "mission ship's fighter": itsBay(mission('ann-m0')),
    entrant: added('bea'),
    "entrant's fighter": itsBay(added('bea')),
};

const wasm = fs.readFileSync(wasmPath);
const tmp = fs.mkdtempSync(path.join(dir, 'refusals-'));
let nth = 0;
const rows = [];
/** Its tables, and the room on them. */
const inTwo = (eng, b) => { eng.loadTables(tablesText(b)); eng.loadRoom(roomText(b)); };
/** One case, native and wasm: null if it is as it should be, or what is not. */
async function judge(b, how, way) {
    const f = path.join(tmp, 'bundle.json'), i = path.join(tmp, 'inputs.json'), inputsText = text(log);
    fs.writeFileSync(i, inputsText);
    fs.writeFileSync(f, bundleText(b));
    const cmd = survey ? ['run', f, i, path.join(tmp, 'trace.jsonl')] : ['refusals', f, i];
    fs.rmSync(path.join(tmp, 'trace.jsonl'), { force: true });
    const r = spawnSync(native, cmd, { encoding: 'utf8', maxBuffer: 1 << 28 });
    const said = (r.stdout + r.stderr).trim();
    if (survey) {
        if (r.status === 0) return 'RAN';
        const trap = /panicked at/.test(said), ticks = fs.existsSync(path.join(tmp, 'trace.jsonl'))
            ? fs.readFileSync(path.join(tmp, 'trace.jsonl'), 'utf8').split('\n').length - 1 : 0;
        return `${trap ? 'panic' : 'refused'} ${ticks > 0 ? 'IN THE RUN' : 'at load'}`;
    }
    const names = s => /unsupported|no such shïp|is not in the data/.test(s) && !/panicked|unreachable/.test(s);
    if (how !== 'input' ? !(r.status === 2 && names(said)) : !(r.status === 0 && /^REFUSED /m.test(said) && names(said)
        && /REFUSALS OK: 1 input/.test(said))) return `native: exit ${r.status}: ${said.slice(0, 300)}`;
    const eng = await loadWasmEngine(wasm);
    let error;
    try { eng.loadBundle(bundleText(b)); } catch (e) { error = e; }
    const words = e => e?.message.replace(/^load_\w+: /, '');
    // (In two texts it is refused in the same words.)
    let apart;
    try { inTwo(eng, b); } catch (e) { apart = e; }
    if (words(apart) !== words(error)) return `wasm: ${error ?? 'loaded'}, and in two texts ${apart ?? 'loaded'}`;
    if (how === 'load') return error && names(error.message) ? null : `wasm: ${error ?? 'loaded'}`;
    if (error) return `wasm: ${error}`;
    const n = Math.min(log.frames.length, 400);
    const play = (eng, away) => {
        const rows = [], digests = [];
        for (let t = 0; t < n; t++) {
            if (eng.exports.check_player_records(t)) throw new Error(`tick ${t}: check_player_records`);
            eng.applyRecorded(t);
            rows.push(...eng.dropped());
            digests.push(eng.exports.state_hash());
            eng.step();
            // (A digest line there is of whole ticks alone.)
            const list = away && /,"turnedAway":(\[\[.*?\]\])/.exec(eng.digestLine(t))?.[1];
            if (away && (list ?? '[]') !== (away.at(-1)?.[1] ?? '[]')) away.push([t, list ?? '[]']);
            digests.push(eng.exports.digest());
        }
        return [rows, digests];
    };
    eng.loadInputs(inputsText);
    const away = [], [rows, digests] = play(eng, away);
    if (rows.length !== 1 || !names(rows[0].why)) return `wasm dropped ${JSON.stringify(rows)}`;
    // (Each change of the list of those turned away, which native holds against what it should be: `Kept`.)
    const should = [...said.matchAll(/^TURNED AWAY \[(\d+),(\[.*\])\]$/gm)].filter(m => +m[1] < n).map(m => `${m[1]} ${m[2]}`).join('; ');
    if (away.map(a => a.join(' ')).join('; ') !== should) return `wasm counts as turned away ${JSON.stringify(away)}, native ${should}`;
    // Which ship was turned away a room keeps in mind. Two rooms that are told so by the bundle, with the input and without it, are the same
    // in every tick, their numbers for names too; and from its tick on they have the digest of the one that found it out itself.
    const { tick, peer, uuid, kind } = rows[0];
    const told = kind === 'addEntity' ? { ...b, turnedAway: [[peer, uuid]] } : b;
    const room = async log => {
        const e = await loadWasmEngine(wasm);
        inTwo(e, told);
        e.loadInputs(log);
        return play(e);
    };
    const [again, sent] = await room(inputsText), [none, wanted] = await room(text(withoutDropped({ ...log, dropped: rows })));
    if (JSON.stringify(again) !== JSON.stringify(rows) || none.length) return `wasm drops ${JSON.stringify(again)} and without it ${JSON.stringify(none)}`;
    const at = wanted.findIndex((d, k) => d !== sent[k] || k % 2 && k >> 1 >= tick && d !== digests[k]);
    return at < 0 ? null : `wasm, tick ${at >> 1}: not the room without it`;
}
for (const [how, ways] of [['load', LOAD], ['input', INPUT]]) {
    for (const [way, find] of Object.entries(ways)) {
        for (const [kind, make] of Object.entries(KINDS)) {
            if (nth++ % parts !== part) continue;
            const b = structuredClone(way === 'stellar' ? stellar : whole);
            log = JSON.parse(fs.readFileSync(path.join(way === 'stellar' ? stellarDir : dir, 'inputs.json'), 'utf8'));
            make(b.gameData.Weapon);
            const target = find(b);
            mount(b, target, BAD);
            if (b.gameData.Ship[HULL]) stock(b, target);
            if (target.length && !text(target).includes(BAD)) throw new Error(`${way}: mounts no wëap to replace`);
            const verdict = await judge(b, how, way);
            rows.push([way, kind, verdict]);
        }
    }
}
// A shïp that one of the room's tables names, or the oütf that shïp is sold with, is not in the data.
for (const [way, find] of Object.entries(LOAD)) {
    for (const [kind, lose] of [['no such shïp', b => { delete b.gameData.Ship[HULL]; }], ['shïp sold with no such oütf', b => { b.gameData.Ship[HULL].outfits['nova:999'] = 1; order(b, HULL); }]]) {
        const b = structuredClone(way === 'stellar' ? stellar : whole);
        KINDS['chain of 9 submunitions'](b.gameData.Weapon);
        find(b);
        if (!b.gameData.Ship[HULL] || nth++ % parts !== part) continue;
        lose(b);
        log = JSON.parse(inputsText);
        rows.push([way, kind, await judge(b, 'load', way)]);
    }
}
if (part === 0) {
    // An entrant's bay whose fighter is not in the data.
    const b = structuredClone(whole);
    log = JSON.parse(inputsText);
    itsBay(added('bea'))(b);
    b.gameData.Weapon[BAY].shipID = 'nova:999';
    const verdict = await judge(b, 'input');
    rows.push(['entrant', 'bay of no such shïp', verdict]);
}
fs.rmSync(tmp, { recursive: true });
console.log(JSON.stringify(rows));
