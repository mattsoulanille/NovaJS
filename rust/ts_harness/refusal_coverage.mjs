// What a run did under a room rule whose engine-limit refusals cost a reload
// (engine_limits.ts `refusalReloads`, the 'original' limits), read from the
// trace alone:
//   node refusal_coverage.mjs <bundle.json> <trace.jsonl>
// - refusal reload: a wëap's reload clock (WeaponsComponent.lastFired) moved
//   with no shot out (WeaponsStateComponent.lastFired did not). Only a cap
//   refusal does that (weapon_plugin.ts).
// - dry volley: a simultaneous-fire wëap, trigger held and reload served, on
//   a ship without ammo for one shot: the volley makes no fire call.
// - "after a refusal": a dry volley when the wëap's last fire call, by any
//   ship, was refused. The pre-#479 engine charged those a reload from the
//   flag the ships shared, so they tell the two behaviours apart.
// Prints nothing under rules without refusal reloads.
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const F64 = new Float64Array(1);
const U64 = new BigUint64Array(F64.buffer);
const f64 = hex => { U64[0] = BigInt('0x' + hex); return F64[0]; };
const FRAME_MS = 1000 / 30; // weapon_plugin.ts ORIGINAL_FRAME_MS

export async function refusalCoverage(bundlePath, tracePath) {
    const b = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    // (As the room begins.)
    const rule = b.statics.find(s => s.uuid === 'room rules')?.components.RoomRules?.limits ?? 'novajs';
    const limits = b.rules.limits[rule];
    if (!limits.shots.refusalReloads && !limits.beams.refusalReloads) return undefined;
    const weapons = b.gameData.Weapon, outfits = b.gameData.Outfit;
    const refusals = new Map(), dry = new Map();
    let dryAfter = 0;
    const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
    const hasAmmo = (w, f) => {
        const a = w.ammoType;
        if (a === 'unlimited') return true;
        if (a[0] === 'energy') return f['Fuel.current'] != null && f64(f['Fuel.current']) >= a[1];
        return Object.entries(f).some(([k, v]) => {
            const m = /^OutfitsStateComponent\[(.*)\]\.count$/.exec(k);
            return m && outfits[m[1]]?.ammoFor === a[1] && f64(v) > 0;
        });
    };
    let prev = new Map();
    const lastCallRefused = new Map(); // wëap -> its last fire call was refused
    const rl = readline.createInterface({ input: fs.createReadStream(tracePath), crlfDelay: Infinity });
    for await (const line of rl) {
        if (!line.trim()) continue;
        const t = JSON.parse(line);
        const now = f64(t.g.time), delta = f64(t.g.delta_ms);
        const ships = new Map();
        // Ships in world order, as WeaponsSystem visits them.
        for (const e of t.e) {
            if (e.k !== 'ship') continue;
            ships.set(e.id, e.f);
            const p = prev.get(e.id);
            if (!p) continue;
            for (const key of Object.keys(e.f)) {
                const m = /^WeaponsComponent\[(.*)\]\.lastFired$/.exec(key);
                if (!m) continue;
                const id = m[1], w = weapons[id], sync = `WeaponsStateComponent[${id}]`;
                if (e.f[`${sync}.lastFired`] !== p[`${sync}.lastFired`]) {
                    // A volley can end in a refused call after some shots.
                    lastCallRefused.set(id, false);
                } else if (e.f[key] !== p[key]) {
                    bump(refusals, `${e.id} ${w.name}`);
                    lastCallRefused.set(id, true);
                } else if (w.fireSimultaneously && !w.burstCount && !p['has:DisabledComponent']
                    // A puppet's trigger is this tick's input; an NPC's was
                    // set by its fire control late last tick.
                    && (p['NpcComponent.aiType'] != null ? p : e.f)[`${sync}.firing`] === true
                    && now - f64(p[key]) >= Math.max(w.reload, FRAME_MS) - delta / 2 && !hasAmmo(w, p)) {
                    bump(dry, `${e.id} ${w.name}`);
                    if (lastCallRefused.get(id)) dryAfter++;
                }
            }
        }
        prev = ships;
    }
    const sum = m => [...m.values()].reduce((a, x) => a + x, 0);
    return { refusals, dry, dryAfter, refusalTotal: sum(refusals), dryTotal: sum(dry) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const c = await refusalCoverage(process.argv[2], process.argv[3]);
    if (c) {
        const list = m => [...m].map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
        console.log(`refusal coverage: ${c.refusalTotal} refusal reloads (${list(c.refusals)}); `
            + `${c.dryTotal} dry volleys (${list(c.dry)}), ${c.dryAfter} of them after a refusal`);
    }
}
