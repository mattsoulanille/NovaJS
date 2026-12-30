// What the pilots who came in mid-run (`added` of the bundle) did, in the run's
// trace: each family of weapon one of them FIRED (WeaponsComponent lastFired moved while
// the ship was there), each fighter launched, submunition, bomb gone off, cloak
// raised, and missile that jammed at (or for) one of them. Being mounted counts for nothing.
//   node arrival_coverage.mjs <bundle.json> <ts_trace.jsonl>
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ZERO = '0000000000000000';
const FAMILY = { unguided: 'gun', turret: 'turret', frontQuadrant: 'quadrant turret', rearQuadrant: 'quadrant turret', rocket: 'rocket', freefallBomb: 'freefall bomb',
    guided: 'guided missile', pointDefense: 'point defense', pointDefenseBeam: 'point defense beam', beam: 'beam', beamTurret: 'beam turret' };

/** {family: how often} over all pilots that arrived. */
export async function arrivalCoverage(bundlePath, tracePath) {
    const { gameData: { Weapon, Outfit }, added = [] } = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const counts = {}, seen = new Set();
    const subs = new Set(Object.values(Weapon).flatMap(w => (w.submunitions ?? []).map(s => s.id)));
    // A pilot who was there from the start has arrived once they were gone.
    const waiting = new Set(added.map(a => a.uuid)), pilots = new Set(waiting), last = new Map();
    let first = true;
    const note = (what, once) => {
        if (once !== undefined) { if (seen.has(what + once)) return; seen.add(what + once); }
        counts[what] = (counts[what] ?? 0) + 1;
    };
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const { e } = JSON.parse(line);
        const now = new Set(e.map(x => x.id));
        for (const id of pilots) {
            if (first && now.has(id)) waiting.delete(id);
            if (!now.has(id)) { waiting.add(id); last.delete(id); }
        }
        first = false;
        const arrived = id => waiting.has(id);
        for (const { id, k, f } of e) {
            if (pilots.has(id)) {
                const old = last.get(id);
                last.set(id, f);
                if (!arrived(id) || !old) continue;
                for (const key of Object.keys(f)) {
                    const w = /^WeaponsComponent\[(.*)\]\.lastFired$/.exec(key)?.[1];
                    if (!w || !old[key] || f[key] === old[key] || f[key] === ZERO || Weapon[w].type === 'BayWeaponData') continue;
                    const family = FAMILY[Weapon[w].guidance] ?? Weapon[w].guidance;
                    note(family);
                    if (Weapon[w].exclusive) note(`exclusive ${family}`);
                }
                for (const key of Object.keys(old)) {
                    const o = /^OutfitsStateComponent\[(.*)\]\.count$/.exec(key)?.[1];
                    if (o && (Outfit[o]?.bomb || Outfit[o]?.nonlethalBomb) && old[key] && old[key] !== ZERO && (!f[key] || f[key] === ZERO)) note('bomb');
                }
                if (f['CloakActiveComponent.active'] === true) note('cloak', id);
                continue;
            }
            const by = arrived(f.Source);
            if (by && k === 'ship' && /:bay:/.test(id)) {
                note('bay fighter', id);
                if (Weapon[f['BayFighterComponent.bayWeaponId']]?.exclusive) note('exclusive bay fighter', id);
            }
            if (k !== 'projectile') continue;
            // (A submunition's Source is the shot it came from, its Owner the ship.)
            if (f.Source !== f['Owner.owner'] && arrived(f['Owner.owner']) && subs.has(f['Projectile.id'])) note('submunition', id);
            const steer = f['JamDecisionComponent.steer'];
            if (steer && steer !== 'track') {
                if (by) note('its missile jammed', id);
                if (arrived(f['TargetComponent.target'])) note('jammer', id);
            }
        }
    }
    return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const c = await arrivalCoverage(process.argv[2], process.argv[3]);
    console.log(Object.keys(c).sort().map(k => `${c[k]} ${k}`).join(', ') || 'none');
}
