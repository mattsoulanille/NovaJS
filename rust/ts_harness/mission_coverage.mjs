// What the missions did in a trace of the missions stage:
//   node mission_coverage.mjs <ts_trace.jsonl> ...
// counts late arrivals, objectives completed, failed or left with their work
// pending, satisfied steps, pay and pickups, and the mission ships that went.
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

/** Traced key (without its mission) -> what its turning true counts as. */
const TURNS = {
    'shipObjective.complete': 'complete', 'shipObjective.failed': 'failed',
    'shipObjective.shipDonePending': 'done pending', autoAbortPending: 'abort pending', cargoLoaded: 'pickup',
};

export async function missionCoverage(tracePath) {
    const counts = {};
    const add = (k) => { counts[k] = (counts[k] ?? 0) + 1; };
    let prev;
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const cur = new Map(JSON.parse(line).e.filter(e => e.k === 'ship').map(e => [e.id, e.f]));
        for (const [id, p] of prev ?? []) {
            const f = cur.get(id), mine = (p['MissionShipComponent.mission'] ?? null) !== null;
            if (!f) {
                if (mine) add(p['ShipExplodingComponent'] === null ? 'ship left' : 'ship destroyed');
                continue;
            }
            const jump = 'PendingMissionJump.remainingMs';
            if ((p[jump] ?? null) !== null && (f[jump] ?? null) === null) add('arrival');
            const back = 'MissionShipComponent.ownerDisconnected';
            if (p[back] === true && f[back] !== true) add('owner back');
            if (f['Credits.credits'] !== p['Credits.credits']) add('pay');
            for (const k of Object.keys(f)) {
                const m = /^Missions\[.*?\]\.(.*)$/.exec(k)?.[1];
                if (!m || f[k] === p[k]) continue;
                if (TURNS[m] && f[k] === true) add(TURNS[m]);
                if (m === 'shipObjective.satisfied') add('step');
            }
        }
        prev = cur;
    }
    return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    for (const p of process.argv.slice(2)) {
        const counts = await missionCoverage(p);
        console.log(`${p}\n${Object.keys(counts).sort().map(k => `  ${k}: ${counts[k]}`).join('\n')}`);
    }
}
