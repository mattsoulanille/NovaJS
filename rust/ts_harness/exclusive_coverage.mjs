// Counts, in a run's trace, the shots of exclusive wëaps (Flags3 0x0020) by who
// fired them (a pilot's ship, one that was there, spawned or launched) and what,
// and the ticks a held trigger of a ship's other, loaded wëaps was silent for one.
//   node exclusive_coverage.mjs <bundle.json> <ts_trace.jsonl>
import fs from 'node:fs';
import { shipsFile } from './bundle_text.mjs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const num = hex => { const b = new DataView(new ArrayBuffer(8)); b.setBigUint64(0, BigInt(`0x${hex}`)); return b.getFloat64(0); };

export async function exclusiveCoverage(bundlePath, tracePath) {
    const { gameData: { Weapon }, genesis } = JSON.parse(fs.readFileSync(bundlePath, 'utf8')), { added } = JSON.parse(fs.readFileSync(shipsFile(bundlePath), 'utf8'));
    const pilots = new Set([...genesis.entities.filter(e => e.components.ControlledBy).map(e => e.uuid), ...added.map(a => a.uuid)]);
    const counts = {}, last = new Map();
    const note = what => { counts[what] = (counts[what] ?? 0) + 1; };
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const { g, e } = JSON.parse(line);
        const now = num(g.time);
        for (const { id, k, f } of e) {
            if (k !== 'ship') continue;
            const who = pilots.has(id) ? "pilots'" : /:npc:\d+$/.test(id) ? 'spawned' : /:bay:.+:\d+$/.test(id) ? 'launched' : "npcs'";
            const old = last.get(id);
            last.set(id, f);
            const mounted = Object.keys(f).map(key => /^WeaponsComponent\[(.*)\]\.lastFired$/.exec(key)?.[1]).filter(w => w && f[`WeaponsComponent[${w}].lastFired`]);
            const at = w => num(f[`WeaponsComponent[${w}].lastFired`]);
            for (const w of mounted.filter(w => Weapon[w].exclusive)) {
                const before = old?.[`WeaponsComponent[${w}].lastFired`];
                if (before && at(w) > 0 && num(before) !== at(w)) note(`${who} ${Weapon[w].type === 'BayWeaponData' ? 'bay' : Weapon[w].guidance}`);
                if (at(w) > 0 && now - at(w) < Weapon[w].reload / 2 && mounted.some(o => o !== w && !Weapon[o].exclusive
                    && f[`WeaponsStateComponent[${o}].firing`] === true && now - at(o) > 3 * Weapon[o].reload)) note(`ticks ${who} silent`);
            }
        }
    }
    return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const c = await exclusiveCoverage(process.argv[2], process.argv[3]);
    console.log(Object.keys(c).sort().map(k => `${c[k]} ${k}`).join(', ') || 'none');
}
