// What a trace and digest of the player stage did to the players: disables,
// deaths, the ships that took them for their aggressor, and the player-only
// components that were seen at a digest checkpoint.
//   node player_coverage.mjs <ts_trace.jsonl> <ts_digest.jsonl> <player uuid> ...
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function playerCoverage(tracePath, digestPath, players) {
    const uuids = new Set(players.map(p => p.uuid));
    const n = { disabled: 0, died: 0, gone: 0 }, foes = new Set();
    let prev = new Map();
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const t = JSON.parse(line), cur = new Map();
        for (const { id, k, f } of t.e) {
            if (uuids.has(id)) {
                cur.set(id, f);
                const p = prev.get(id);
                if (p && !p['has:DisabledComponent'] && f['has:DisabledComponent']) n.disabled++;
                if (p && p.ShipExplodingComponent === null && f.ShipExplodingComponent !== null) n.died++;
            } else if (k === 'ship' && uuids.has(f['NpcComponent.aggressor'])) foes.add(id);
        }
        n.gone += [...prev.keys()].filter(id => !cur.has(id)).length;
        prev = cur;
    }
    const seen = new Set();
    for (const line of fs.readFileSync(digestPath, 'utf8').split('\n').filter(Boolean)) {
        for (const c of Object.keys(JSON.parse(line).comps ?? {})) seen.add(c);
    }
    const parts = ['AggressionComponent', 'ReinforcementCalls', 'Boarded', 'ContrabandScanned', 'PendingMissionNotices', 'ShipOfferSpentComponent'].filter(c => seen.has(c));
    return `players: ${Object.entries(n).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).concat(`${foes.size} foes`, parts).join(', ')}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [trace, digest, ...uuids] = process.argv.slice(2);
    console.log(await playerCoverage(trace, digest, uuids.map(uuid => ({ uuid }))));
}
