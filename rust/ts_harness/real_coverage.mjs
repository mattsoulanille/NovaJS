// What a trace of a real-fight scene exercised (the escorts stage's
// inertialess followers, lost leaders, follower cloaks, jamming, submunitions
// at the nearest target and tractors):
//   node ts_harness/real_coverage.mjs <ts_trace.jsonl>
// Counts, over the run: ships (or shots) that ever were in each state.
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function realCoverage(file) {
    const seen = {};
    const note = (what, id) => (seen[what] ??= new Set()).add(id);
    for await (const line of readline.createInterface({ input: fs.createReadStream(file) })) {
        const { e } = JSON.parse(line);
        const rocks = new Set((e ?? []).filter(x => x.k === 'asteroid').map(x => x.id));
        for (const { id, k, f } of e ?? []) {
            if (f['JamDecisionComponent.steer']) note(`steer:${f['JamDecisionComponent.steer']}`, id);
            if (k === 'projectile' && rocks.has(f['TargetComponent.target'])) note('missileAtRock', id);
            if (k === 'projectile' && f['TargetComponent.target'] && f['TargetComponent.target'] === f['Source']) note('missileAtParent', id);
            if (f['TractorShot']) note(`tractor:${k}:${f['TractorShot']}`, id);
            if (k !== 'ship') continue;
            if (f['CloakActiveComponent.held']) note('heldCloak', id);
            if (f['NpcComponent.areaCloak']) note('shimmer', id);
            if (f['CloakActiveComponent.active'] && f['CloakComponent.canCloak'] === false) note('areaCloaked', id);
            if (f['NpcComponent.leaderCloakedAt']) note('leaderCloaked', id);
            if (f['NpcComponent.lostGoalX']) note(f['NpcComponent.leaderCloakedAt'] ? 'chasing' : 'holdingPoint', id);
            if (f['NpcComponent.leaderBackAt']) note('leaderBack', id);
            // MovementType INERTIALESS = 1
            if (f['FormationComponent.leader'] && f['MovementPhysics.movementType'] === '3ff0000000000000') note('inertialessFollower', id);
            if (f['has:ReturnComponent'] && f['MovementPhysics.movementType'] === '3ff0000000000000') note('inertialessReturning', id);
        }
    }
    return Object.fromEntries(Object.entries(seen).sort().map(([k, v]) => [k, v.size]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    console.log(JSON.stringify(await realCoverage(process.argv[2])));
}
