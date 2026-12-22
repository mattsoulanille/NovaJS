/**
 * Can a random (-2) or govt-ranged TravelStel be a HYPERGATE, or a wormhole
 * that is a port (gatedest, 2026-12-21, NOVAREF_OWNER=gatedest)?
 *
 * Matthew's playtest (NovaJS): the stock "150000 Renegade Bounty" (mïsn
 * nova:278, TravelStel 20002) sent him to Korell, whose only port is the
 * working hypergate HG-V0b. NovaJS counts a working gate as a port for
 * random destinations; that was never measured.
 *
 * Run-only plug-in (experiment pilots only; installed under its variant file
 * name `yd_<variant>.json`, which sorts after "testkit"). It overrides the
 * wave-38 R13 rig (`wave38Resources` "R13": the chain sÿst 1389 Kit R13
 * Origin - 1390 N1 - 1391 N2 - 1392 N3 - 1393 N4 - 1394 N5, a 0x43 port at
 * each centre, hyperlinks only along the chain; the eight BBS jobs mïsn
 * 1011-1018 "R13 k <DST> (<DSY>)" on the Origin port 1943, bit 9251) and
 * adds, run-only, gövt 281-283 and the spöb / sÿst ids below (first free
 * ids of the kit at 2026-12-21: spöb from 518 up, sÿst from 1513 up; none
 * of them is the kit's, so a later kit wave may reuse them).
 *
 * The chain (every far candidate 3+ jumps from the Origin; R13 wave 38: the
 * Origin and its neighbour are never drawn, two jumps away is):
 *  - the chain ports of N1, N2, N4, N5 lose gövt 288 (to -1): gövt 288's
 *    stellars are only N3's port (1946, 0x43, 3 jumps) and the GATE added
 *    in N5 (5 jumps).
 *  - G  Kit GD Gate N5: a working hypergate, a clone of the kit's Kit Gate
 *       N1 (spöb 1610: stock HG art, Type 1, Flags 0x11, Flags2 0x1000),
 *       gövt 288, HyperLinks to the N4 gate below. TravelStel 10160.
 *  - O  Kit GD Gate N4 (gövt 283): the SAME kind of gate, gövt 283's only
 *       stellar: TravelStel 10155 has no candidate but a gate (offered at
 *       all? naming the gate?).
 *  - W  gövt 282: Kit GD Worm N4, a wormhole that is a PORT (Flags 0x01,
 *       inhabited, Flags2 0x2000, stock Wormhole art spöb 465, a hyperlink
 *       to the N5 gate), and Kit GD Port N5b (0x43). TravelStel 10154.
 *  - S  the control, gövt 281: Kit GD Station N3 (Flags 0x11 like a gate,
 *       landable + station, inhabited, no services, NOT a gate) and Kit GD
 *       Port N5c (0x43). TravelStel 10153: if gates are never drawn but
 *       this bare station is, the rule is the gate bit, not the services.
 *
 * The galaxy (for -2 and 20000+: they draw from the WHOLE galaxy, R13
 * finding 1, about 630-750 ports): 64 kit systems "Kit GD Gates k" in an
 * unused corner of the map (y 3200-3500), each with 8 working gates (the G
 * kind, gövt -1, HyperLinks to the N5 gate): 512 gates, about 40-45% of
 * the pool if a draw is uniform over stellars, 64 of some 400-470 systems
 * if it picks a system first.
 *
 * Variants (which mïsn 1011-1018 draw what):
 *  r   ranged: 1-3 G (10160), 4 O (10155), 5-6 W (10154), 7-8 S (10153)
 *  a   anywhere: 1-4 TravelStel -2, 5-8 TravelStel 20160 ("anybody but
 *      gövt 288", the playtest's code family)
 *  u   added during the run: 1-8 TravelStel -3 ("a random uninhabited
 *      planet"), with the 512 galaxy stellars made stock-style UNINHABITED
 *      wormholes (Flags 0x21, Flags2 0x2000, spöb 465's art) instead of
 *      gates: can -3 name a wormhole?
 *  rr  ReturnStel: as r, with TravelStel -1 and the draw in ReturnStel
 *      (the name's <DST> then names nothing; read <RST> in the name)
 */
import testkit from "./testkit.mjs";

const kit = (type, id) => {
    const r = testkit.resources.filter((x) => x.type === type && x.id === id).at(-1);
    if (!r) throw new Error(`kit ${type} ${id} not found`);
    return r;
};
const kitOver = (type, id, set, name) => {
    const r = kit(type, id);
    return { type, id, name: name ?? r.name, clone: r.clone, set: { ...r.set, ...set } };
};
const used = (type) => new Set(testkit.resources.filter((x) => x.type === type).map((x) => x.id));
const freeIds = (type, from, to) => {
    const u = used(type);
    const out = [];
    for (let i = from; i <= to; i++) if (!u.has(i)) out.push(i);
    return out;
};
const none8 = new Array(8).fill(-1);
const none16 = new Array(16).fill(-1);

const spobIds = freeIds("spöb", 518, 1399);
const systIds = freeIds("sÿst", 1513, 1999);
const take = () => spobIds.shift();
const SP = { gateN5: take(), gateN4: take(), wormN4: take(), portN5b: take(), stationN3: take(), portN5c: take() };

const gateBase = kit("spöb", 1610);
const gate = (id, name, x, y, govt, link) => ({
    type: "spöb", id, name, clone: gateBase.clone,
    set: { ...gateBase.set, x, y, govt, hyperlinks: [link, ...none8].slice(0, 8) },
});
const port = kit("spöb", 1949);
const plainPort = (id, name, x, y, govt) => ({ type: "spöb", id, name, clone: port.clone, set: { ...port.set, x, y, govt } });

const chain = [];
// Chain ports other than N3 leave gövt 288.
for (const id of [1944, 1945, 1948, 1949]) chain.push(kitOver("spöb", id, { govt: -1 }));
chain.push(gate(SP.gateN5, "Kit GD Gate N5", 700, 0, 288, SP.gateN4));
chain.push(gate(SP.gateN4, "Kit GD Gate N4", 700, 0, 283, SP.gateN5));
chain.push({ type: "spöb", id: SP.wormN4, name: "Kit GD Worm N4", clone: "spöb:465",
    set: { ...port.set, x: -700, y: 0, govt: 282, flags: 0x01, flags2: 0x2000, techLevel: 0, specialTech: [-1, -1, -1],
        hyperlinks: [SP.gateN5, ...none8].slice(0, 8) } });
chain.push(plainPort(SP.portN5b, "Kit GD Port N5b", -700, 0, 282));
chain.push({ type: "spöb", id: SP.stationN3, name: "Kit GD Station N3", clone: port.clone,
    set: { ...port.set, x: -700, y: 0, govt: 281, flags: 0x11, techLevel: 0, specialTech: [-1, -1, -1] } });
chain.push(plainPort(SP.portN5c, "Kit GD Port N5c", 0, 700, 281));
const sys = (id, extra) => kitOver("sÿst", id, { spobs: [...kit("sÿst", id).set.spobs.filter((s) => s >= 0), ...extra, ...none16].slice(0, 16) });
chain.push(sys(1392, [SP.stationN3]), sys(1393, [SP.gateN4, SP.wormN4]), sys(1394, [SP.gateN5, SP.portN5b, SP.portN5c]));
chain.push({ type: "gövt", id: 281, name: "Kit GD Station Govt", clone: kit("gövt", 288).clone, set: { ...kit("gövt", 288).set } },
    { type: "gövt", id: 282, name: "Kit GD Worm Govt", clone: kit("gövt", 288).clone, set: { ...kit("gövt", 288).set } },
    { type: "gövt", id: 283, name: "Kit GD Gate Govt", clone: kit("gövt", 288).clone, set: { ...kit("gövt", 288).set } });

// 64 systems x 8 gates for the whole-galaxy draws.
const galaxy = [];
// The same 512 stellars as stock-style UNINHABITED wormholes (Flags 0x21, Flags2 0x2000, like stock spöb 465), variant u.
const worms = [];
const kitPos = new Set(testkit.resources.filter((x) => x.type === "sÿst").map((x) => `${x.set.x},${x.set.y}`));
const sysBase = kit("sÿst", 1394);
for (let k = 0; k < 64; k++) {
    const sid = systIds.shift();
    const x = -1200 + 40 * (k % 16), y = 3200 + 100 * Math.floor(k / 16);
    if (kitPos.has(`${x},${y}`)) throw new Error(`gatedest: map position ${x},${y} is taken`);
    const gates = [];
    for (let j = 0; j < 8; j++) {
        const id = take();
        gates.push(id);
        galaxy.push(gate(id, `Kit GD G${k} ${j}`, 400 * j - 1400, 0, -1, SP.gateN5));
        worms.push({ type: "spöb", id, name: `Kit GD W${k} ${j}`, clone: "spöb:465", set: { ...port.set, x: 400 * j - 1400, y: 0,
            govt: -1, flags: 0x21, flags2: 0x2000, techLevel: 0, specialTech: [-1, -1, -1], hyperlinks: [SP.wormN4, ...none8].slice(0, 8) } });
    }
    const sy = { type: "sÿst", id: sid, name: `Kit GD Gates ${k}`, clone: sysBase.clone,
        set: { ...sysBase.set, x, y, links: none16, spobs: [...gates, ...none16].slice(0, 16), govt: 363 } };
    galaxy.push(sy);
    worms.push(sy);
}

const job = (k, set) => kitOver("mïsn", 1010 + k, { availStel: 1943, availLoc: 0, availBits: "b9251", returnStel: -1, payVal: 1000, ...set },
    set.returnStel !== undefined && set.returnStel !== -1 ? `R13 ${k} <RST> (<RSY>)` : `R13 ${k} <DST> (<DSY>)`);
const ranged = (field) => {
    const codes = [10160, 10160, 10160, 10155, 10154, 10154, 10153, 10153];
    return codes.map((c, i) => job(i + 1, field === "travel" ? { travelStel: c } : { travelStel: -1, returnStel: c }));
};

export const ids = { ...SP, gateSystems: galaxy.filter((r) => r.type === "sÿst").map((r) => r.id) };

export function build(variant) {
    const jobs = {
        r: ranged("travel"),
        rr: ranged("return"),
        a: [1, 2, 3, 4].map((k) => job(k, { travelStel: -2 })).concat([5, 6, 7, 8].map((k) => job(k, { travelStel: 20160 }))),
        u: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => job(k, { travelStel: -3 })),
    }[variant];
    if (!jobs) throw new Error(`unknown gatedest variant ${variant}`);
    return { name: `yd-gatedest-${variant}`, resources: [...chain, ...(variant === "u" ? worms : galaxy), ...jobs] };
}
