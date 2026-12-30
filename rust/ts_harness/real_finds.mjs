#!/usr/bin/env node
// What a session of real play needs, looked up in the game data that is installed here, by rule: so that real_sessions.mjs names nothing of it.
//   node rust/ts_harness/real_finds.mjs <stock|installed> <out.json>
// LOCAL ONLY: <out.json> holds ids of the real data and belongs into the git-ignored rust/out.
import fs from 'node:fs';
import { localGameData } from './local_data.mjs';
const { evaluateNCBTest, parseNCBTest, referencedControlBits } = await import('nova/dist/src/nova_plugin/ncb/ncb.js');
const { alliedEitherWay } = await import('nova/dist/src/nova_plugin/reputation/index.js');

const [SET, OUT] = process.argv.slice(2);
if (!OUT) { console.error('usage: real_finds.mjs <stock|installed> <out.json>'); process.exit(2); }
const log = console.log;
console.log = console.warn = console.info = () => { };
const data = await localGameData(SET), ids = await data.ids, T = {};
for (const type of ['Outfit', 'Weapon', 'Ship', 'Govt', 'Dude', 'Person', 'Pers', 'Mission', 'System', 'Planet', 'Rank']) {
    T[type] = new Map();
    for (const id of ids[type] ?? []) try { T[type].set(id, await data.data[type].get(id)); } catch { /* one that does not load is nobody's */ }
}

const passes = (expression, bits = []) => {
    if (!expression) return true;
    const has = new Set(bits);
    try { return evaluateNCBTest(expression, { bits: has, getBit: b => has.has(b), hasBit: b => has.has(b), isBitSet: b => has.has(b), outfits: new Map(), ranks: new Set(), exploredSystems: new Set(), getOutfit: () => false, hasOutfit: () => false, isRegistered: () => true, daysSinceRegistered: 0, gender: 'male' }); } catch { return false; }
};
/** The fewest control bits with which all of these hold, or undefined. */
const bitsFor = (...expressions) => {
    const all = [...new Set(expressions.filter(Boolean).flatMap(e => referencedControlBits(parseNCBTest(e))))];
    if (all.length > 14) return undefined;
    return Array.from({ length: 1 << all.length }, (_, n) => all.filter((_, i) => n >> i & 1)).sort((a, b) => a.length - b.length).find(bits => expressions.every(e => passes(e, bits)));
};
const top = (list, score, n = 1) => { const s = list.map(x => [score(x), x]).filter(([v]) => v > 0).sort((a, b) => b[0] - a[0] || (a[1].id < b[1].id ? -1 : 1)).map(([, x]) => x); return n === 1 ? s[0] : s.slice(0, n); };
const list = type => [...T[type].values()], hulls = list('Ship').filter(s => !s.untargetable && s.price > 0 && s.physics.speed > 0);
const health = s => s.physics.shield + s.physics.armor;
const enemy = govt => { const g = T.Govt.get(govt); return !!g && (g.flags.xenophobic || g.flags.alwaysAttacksPlayer); };
const derelict = govt => !!T.Govt.get(govt)?.flags.startsDisabled;

// ---------------------------------------------------------------- systems
const seen = list('System').filter(s => passes(s.visibility)), at = new Map(seen.map(s => [s.id, s]));
/** The shïps that a system's own düdes bring, each with how many of it are to be expected at once. */
const traffic = s => {
    const total = s.dudes.reduce((n, d) => n + d.weight, 0), out = [];
    for (const d of s.dudes) {
        const dude = T.Dude.get(d.id), all = dude?.ships.reduce((n, x) => n + x.weight, 0);
        for (const x of dude?.ships ?? []) if (T.Ship.get(x.id)) out.push({ ship: T.Ship.get(x.id), govt: dude.govt, ai: dude.aiType, n: s.avgShips * d.weight / total * x.weight / all });
    }
    return out;
};
const expected = (s, test) => traffic(s).filter(test).reduce((n, t) => n + t.n, 0);
const danger = s => expected(s, t => enemy(t.govt)) + (enemy(s.govt) ? 5 : 0);
/** Links that a pilot sees. */
const next = s => s.links.map(id => at.get(id)).filter(Boolean);
/** The calmest way of `n` jumps from here, through no system twice. */
const way = (s, n) => {
    let best;
    (function go(path, cost) {
        if (path.length > n) { if (!best || cost < best.cost) best = { cost, path }; return; }
        for (const t of next(path.at(-1))) if (!path.includes(t)) go([...path, t], cost + danger(t));
    })([s], 0);
    return best?.path.map(x => x.id);
};

// ---------------------------------------------------------------- a port where pilots are for hire
const hired = planet => hulls.filter(s => s.hireRandom > 0 && (s.techLevel <= planet.techLevel || planet.specialTech.includes(s.techLevel)) && passes(s.availability) && BigInt(s.require ?? 0) === 0n);
const ports = seen.flatMap(s => s.planets.map(id => T.Planet.get(id)).filter(p => p?.flags.canLand && p.flags.hasBar && !p.flags.uninhabited && (p.minStatus ?? 0) <= 0 && !p.gate && !(p.landingFee > 0)).map(planet => ({ id: `${s.id} ${planet.id}`, s, planet, hires: hired(planet) })));
const port = top(ports.filter(p => danger(p.s) < 0.5 && next(p.s).length > 1), p => p.hires.reduce((n, s) => n + s.hireRandom / 100, 0) - 2 * danger(p.s));
/** Ports to visit one after the other: calm ones, one jump apart. */
const second = top(ports.filter(p => next(port.s).includes(p.s)), p => 10 - danger(p.s));

// ---------------------------------------------------------------- arms and hulls
const guns = list('Outfit').flatMap(o => Object.keys(o.weapons ?? {}).map(w => ({ id: o.id, o, w: T.Weapon.get(w) }))).filter(({ o, w }) => o.max > 0 && w?.damage && w.fireGroup === 'primary' && w.ammoType === 'unlimited' && /turret/i.test(w.guidance ?? ''));
const rate = ({ w }) => w.damage.armor * 1000 / Math.max(33, w.reload || 33), reach = w => w.beamAnimation?.length ?? (w.shotSpeed ?? 0) * (w.shotDuration ?? 0) / 1000;
/** Turrets that disable and never destroy. */
const disabler = top(guns.filter(g => g.w.damage.disableOnly && reach(g.w) > 150), g => rate(g) * Math.min(4, g.o.max));
/** Turrets that no shield stops, in small shots. (These do destroy: `gentle` is the armor below which to fire in bursts.) */
const piercer = top(guns.filter(g => g.w.damage.passThroughShield > 0 && g.w.damage.armor > 0 && reach(g.w) > 100), rate);
/** Turrets for a fight. */
const cannon = top(guns.filter(g => !g.w.damage.disableOnly && reach(g.w) > 250 && reach(g.w) < 1200), g => rate(g) * Math.min(4, g.o.max));
/** Marines: with them a small fast hull has hands enough to take another. */
const marines = top(list('Outfit').filter(o => o.max > 0), o => o.marines * o.max), CREW = 150;
const crewed = { ...top(hulls.filter(s => s.crew > 0 && s.physics.speed >= 200 && s.physics.turnRate >= 2.5 && s.physics.acceleration >= 100 && !s.stockWeapons.some(w => w.fighters)), health) };
const platoons = Math.max(0, Math.min(marines.max, Math.ceil((CREW - crewed.crew) / marines.marines)));
crewed.crew += platoons * marines.marines;
const bays = s => s.stockWeapons.filter(w => w.fighters).reduce((n, w) => n + Math.min(w.count, 4), 0);
const carrier = top(hulls.filter(s => bays(s) > 0 && s.physics.speed >= 80), health);
/** Without its own arms: those that are left out would destroy what is to be taken. */
const unarmed = ship => Object.entries(ship.outfits).filter(([id]) => !Object.keys(T.Outfit.get(id)?.weapons ?? {}).length);
const armed = (ship, gun, n = Math.min(4, gun.o.max)) => ({ ship: ship.id, outfits: [...unarmed(ship).filter(([id]) => id !== gun.id), [gun.id, n]] });
/** What it takes and what it can lay hold of: few hands aboard, weak, slow enough, and a trader. */
const prey = t => (t.ai === 1 || t.ai === 2) && !enemy(t.govt) && t.ship.crew > 0 && t.ship.crew * 6 <= crewed.crew && health(t.ship) < health(crewed) / 2 && !derelict(t.govt) && t.ship.physics.speed < crewed.physics.speed * 1.15 && !t.ship.untargetable;

// ---------------------------------------------------------------- persons with a mission
const has = (m, bits) => passes(m.availBits, bits) && (m.availRandom ?? 100) >= 40 && (m.availRecord ?? 0) <= 0 && (m.availShipType === undefined || [-1, 0, 127].includes(m.availShipType)) && !(BigInt(m.require || 0) !== 0n);
const offers = list('Pers').map(p => ({ id: p.id, p, m: T.Mission.get(p.linkMission) })).filter(x => x.m);
/** Where the person is a guest of the system itself: thrown for, with the whole of the chance, at each entry into an empty system. */
const where = (p, among = seen, least = 10) => among.flatMap(s => s.persons.filter(x => x.id === p.id && x.chance >= least).map(x => ({ id: s.id, s, chance: x.chance })));
const guests = test => {
    const by = new Map();
    for (const x of offers) if (passes(x.p.activeOn) && has(x.m, []) && test(x)) for (const w of where(x.p)) {
        const e = by.get(w.id) ?? { id: w.id, system: w.id, danger: danger(w.s), none: 1, persons: [] };
        e.none *= 1 - w.chance / 100;
        e.persons.push({ name: x.p.name, person: x.id, mission: x.m.id, rating: Math.max(0, x.m.availRating ?? 0), chance: w.chance });
        by.set(w.id, e);
    }
    return top([...by.values()], e => (1 - e.none) / (1 + e.danger), 4).map(({ id, ...e }) => e);
};
const aboard = x => x.p.flags.offerMissionOnBoarding && derelict(x.p.govt);
const refusals = offers.filter(x => /\S/.test(x.m.onRefuse ?? '') && !x.m.flags.cantRefuse).flatMap(x => {
    const all = list('System').flatMap(s => {
        const bits = bitsFor(x.p.activeOn, x.m.availBits, s.visibility);
        return bits ? where(x.p, [s], 30).map(w => ({ system: s.id, chance: w.chance, bits, crowd: s.avgShips })) : [];
    });
    return all.length ? [{ person: x.id, name: x.p.name, mission: x.m.id, aboard: x.p.flags.offerMissionOnBoarding, button: `Button:${x.m.refuseButton || 'No'}`, ship: x.p.ship, systems: all.sort((a, b) => b.chance - a.chance || a.crowd - b.crowd) }] : [];
});
const quarry = refusals.length ? T.Ship.get(refusals[0].ship) : undefined;
const chaser = quarry && top(hulls.filter(s => s.physics.speed >= quarry.physics.speed * 0.9 && s.physics.acceleration >= 100), health);

// ---------------------------------------------------------------- gates and wormholes
const stellars = s => s.planets.map(id => T.Planet.get(id)).filter(Boolean), permit = p => BigInt(T.Govt.get(p.govt)?.require ?? 0) === 0n;
const through = (kind, open) => seen.flatMap(s => stellars(s).filter(p => p.gate?.kind === kind && p.flags.canLand && !p.destruction?.startsDestroyed && permit(p) && open(p)).map(p => ({ id: `${s.id} ${p.id}`, s, p })));
const leads = (from, all) => all.filter(x => from.p.gate.destinations.includes(x.p.id)), free = p => p.flags.uninhabited || (p.minStatus ?? 0) <= 0;
/** Gates that nobody may use but who has a rank with their owner, or an ally of it: the rank that opens the most. */
const opens = r => p => free(p) || (r.rankFlags.canAlwaysLandOnGovtStellars && !!r.affilGovt && !!p.govt && (r.affilGovt === p.govt || alliedEitherWay(T.Govt.get(r.affilGovt), T.Govt.get(p.govt))));
const rank = top(list('Rank').filter(r => r.affilGovt && T.Govt.has(r.affilGovt)), r => through('hypergate', opens(r)).length);
const gates = through('hypergate', rank ? opens(rank) : free), holes = through('wormhole', free);
/** By where one goes in: the stellars of a kind in each system, so that one finds the way back from wherever one came out. */
const mapOf = all => Object.fromEntries([...new Set(all.map(x => x.s.id))].map(id => [id, all.filter(x => x.s.id === id).map(x => x.p.id)]));
const passages = {
    rank: rank?.id,
    gates: mapOf(gates), holes: mapOf(holes),
    fromGates: top(gates.filter(x => leads(x, gates).length), x => 100 - 10 * danger(x.s) - 5 * leads(x, gates).reduce((n, y) => n + danger(y.s), 0) / leads(x, gates).length, 4).map(x => ({ system: x.s.id, planet: x.p.id })),
    fromHoles: top(holes, x => 100 - 10 * danger(x.s) - (leads(x, holes).length ? 5 * leads(x, holes).reduce((n, y) => n + danger(y.s), 0) / leads(x, holes).length : 0), 4).map(x => ({ system: x.s.id, planet: x.p.id })),
};

// ---------------------------------------------------------------- who wants to be paid, and who pays
const settled = seen.flatMap(s => stellars(s).filter(p => p.flags.canLand && !p.flags.uninhabited && !p.flags.landOnlyIfDestroyed && !p.gate).map(p => ({ id: `${s.id} ${p.id}`, s, p })));
const strength = p => p.defense ? p.defense.count * Math.max(1, ...(T.Dude.get(p.defense.dude)?.ships ?? []).map(x => T.Ship.get(x.id)).filter(Boolean).map(health)) : 0;
const calm = top(settled.filter(x => danger(x.s) < 2 && !x.p.weapon), x => 100 - 10 * danger(x.s) - x.s.avgShips, 200);
const place = x => ({ system: x.s.id, planet: x.p.id });
/** Asked for tribute: some that give in at once, some whose fleet has to be beaten, the weakest first. */
const tributes = { meek: calm.filter(x => !x.p.defense).slice(0, 3).map(place), guarded: calm.filter(x => x.p.defense && strength(x.p) > 0).sort((a, b) => strength(a.p) - strength(b.p)).slice(0, 3).map(place) };
/** Ports that let nobody in with a bad record, and take money. (`record`: a record as bad as that.) */
const bribed = top(calm.filter(x => { const g = T.Govt.get(x.p.govt); return x.p.minStatus > -32767 && (!x.p.govt || g?.flags.planetsTakeBribes || g?.flags.largerBribes) && BigInt(g?.require ?? 0) === 0n; }), x => 100 - Math.abs(x.p.minStatus === 32767 ? 0 : x.p.minStatus) / 100, 5)
    .map(x => ({ ...place(x), record: x.p.minStatus === 32767 ? 0 : Math.min(0, x.p.minStatus - 1) }));
/** Where somebody attacks who can be bought off. */
const buyable = t => { const g = T.Govt.get(t.govt); return enemy(t.govt) && !g.flags.cantBeHailed && !g.flags2?.noAssistOrMercy && !t.ship.inheritedCantBeHailed && (t.ai <= 2 ? g.flags.freightersTakeBribes : g.flags.warshipsTakeBribes); };
const mercies = top(seen, s => { const n = expected(s, buyable); return n - (expected(s, t => enemy(t.govt) && !buyable(t)) + expected(s, t => enemy(t.govt) && health(t.ship) > 3 * health(crewed))) / 4; }, 5).map(s => ({ system: s.id, govts: [...new Set(traffic(s).filter(buyable).map(t => t.govt))] }));
/** Pilots for hire whose ship can become a better one: ports with the best chances. */
const betters = s => s.escortUpgradeShip && T.Ship.has(s.escortUpgradeShip) && passes(T.Ship.get(s.escortUpgradeShip).availability);
const upgrades = top(ports.filter(p => danger(p.s) < 1), p => p.hires.filter(betters).reduce((n, s) => n + s.hireRandom / 100, 0) - danger(p.s), 3).map(p => ({ system: p.s.id, planet: p.planet.id, better: p.hires.filter(betters).map(s => s.id) }));

// ---------------------------------------------------------------- the rest
const jumper = top(list('Outfit').filter(o => o.max > 0), o => o.physics?.multiJump ?? 0), courier = top(hulls.filter(s => s.physics.energy >= 400 && s.physics.speed >= 150), s => s.physics.energy);
const starts = [port.s, ...top(seen.filter(s => s !== port.s && danger(s) < 0.5 && next(s).length > 1), s => next(s).length, 6)];
const out = {
    set: SET,
    port: { system: port.s.id, planet: port.planet.id, hires: port.hires.map(s => s.id), next: next(port.s).map(s => s.id).sort((a, b) => danger(at.get(a)) - danger(at.get(b))) },
    second: second && { system: second.s.id, planet: second.planet.id },
    hunter: { ship: crewed.id, outfits: [...armed(crewed, disabler).outfits, ...(platoons ? [[marines.id, platoons]] : [])], crew: crewed.crew },
    /** What it may take. */
    prey: [...new Set(seen.flatMap(s => traffic(s).filter(prey).map(t => t.ship.id)))],
    fighter: armed(top(hulls.filter(s => s.crew >= 40 && s.physics.speed >= 110 && s.physics.turnRate >= 2 && !s.stockWeapons.some(w => w.fighters)), health), cannon),
    /** Strong, with all its own arms and some turrets more: against a stellar's fleet. */
    bulwark: (hull => ({ ship: hull.id, outfits: [...Object.entries(hull.outfits).filter(([id]) => id !== cannon.id), [cannon.id, Math.min(4, cannon.o.max)]] }))(top(hulls.filter(s => s.physics.speed >= 70 && s.physics.turnRate >= 1), health)),
    carrier: { ship: carrier.id, outfits: [], bays: carrier.stockWeapons.filter(w => w.fighters).map(w => w.weapon) },
    /** Weak ones with few aboard, and nobody near who minds. */
    preserves: top(seen.filter(s => !enemy(s.govt)), s => expected(s, prey) - expected(s, t => t.ai >= 3), 8).map(s => ({ system: s.id, prey: Number(expected(s, prey).toFixed(2)), ports: s.planets.filter(id => ports.some(p => p.planet.id === id)), next: next(s).map(x => x.id) })),
    /** Where somebody attacks by himself, and is no great ship. */
    frays: top(seen, s => { const foes = expected(s, t => enemy(t.govt) && health(t.ship) < health(crewed)); return foes > 5 ? 0 : foes - 2 * expected(s, t => enemy(t.govt) && health(t.ship) >= health(crewed)); }, 6).map(s => ({ system: s.id, next: next(s).map(x => x.id) })),
    jump: { outfit: jumper.id, systems: jumper.physics.multiJump, ship: courier.id, outfits: [...Object.entries(courier.outfits).filter(([id]) => id !== jumper.id), [jumper.id, 1]], ways: starts.map(s => way(s, 3)).filter(w => w?.length === 4) },
    aboard: guests(x => aboard(x) && !x.m.flags.cantRefuse && !x.m.flags.autoAbort),
    decoys: guests(x => aboard(x) && x.m.flags.autoAbort && x.m.shipCount > 0),
    hailed: guests(x => !x.p.flags.offerMissionOnBoarding && !derelict(x.p.govt) && x.m.shipCount > 0),
    passages, tributes, bribed, mercies, upgrades,
    refusals: refusals.map(r => ({ ...r, hull: chaser && piercer && armed(chaser, piercer, Math.min(3, piercer.o.max)), gentle: Math.round(quarry.physics.armor * (quarry.disableArmorFraction + 0.2)) })),
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
log(`${OUT}: ${Object.entries(out).map(([k, v]) => `${k} ${Array.isArray(v) ? v.length : typeof v === 'object' ? Object.keys(v ?? {}).length : v}`).join(', ')}`);
process.exit(0);
