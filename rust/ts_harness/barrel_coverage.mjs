// Counts, in a run's trace, the new ships' guns that went from barrel to
// barrel (WeaponsComponent exitIndex): ships the spawners minted (uuid
// `...:npc:<n>`) and fighters bays launched (`...:bay:<peer>:<n>`), by the wëap's
// guidance and exit type.
//   node barrel_coverage.mjs <bundle.json> <ts_trace.jsonl>
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ZERO = '0000000000000000';

export async function barrelCoverage(bundlePath, tracePath) {
    const { gameData: { Weapon } } = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const seen = new Set(), counts = {};
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        for (const { id, k, f } of JSON.parse(line).e) {
            const kind = k === 'ship' && (/:npc:\d+$/.test(id) ? 'spawned' : /:bay:.+:\d+$/.test(id) ? 'launched' : undefined);
            if (!kind) continue;
            for (const key of Object.keys(f)) {
                const w = /^WeaponsComponent\[(.*)\]\.exitIndex$/.exec(key)?.[1];
                if (!w || f[key] === ZERO || seen.has(id + key)) continue;
                seen.add(id + key);
                const { guidance, exitType } = Weapon[w];
                const what = `${kind} ${/^pointDefense/.test(guidance) ? 'point defense' : exitType === 'turret' ? 'turrets' : 'guns'} (${exitType} exits)`;
                counts[what] = (counts[what] ?? 0) + 1;
            }
        }
    }
    return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const c = await barrelCoverage(process.argv[2], process.argv[3]);
    console.log(Object.keys(c).sort().map(k => `${c[k]} ${k}`).join(', ') || 'none');
}
