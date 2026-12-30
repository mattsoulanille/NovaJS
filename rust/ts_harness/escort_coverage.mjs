// What a trace of the escorts stage exercised:
//   node escort_coverage.mjs <ts_trace.jsonl> ...
// counts launches, orders, returns, dockings, superseded returns, orphans,
// submunitions, beams, captures and point defense shots by prey, with the first ticks of each.
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function escortCoverage(tracePath) {
    const counts = {}, first = {};
    const add = (k, tick) => {
        counts[k] = (counts[k] ?? 0) + 1;
        if ((first[k] ??= []).length < 4) first[k].push(tick);
    };
    let prev;
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const t = JSON.parse(line);
        const cur = new Map(t.e.map(e => [e.id, e]));
        for (const e of t.e) {
            const p = prev?.get(e.id)?.f, f = e.f;
            if (e.k === 'projectile' && !p && prev && f['Projectile.id'] === 'nova:132') {
                const prey = cur.get(f['TargetComponent.target']);
                add(prey?.k !== 'ship' ? 'pd at a missile' : prey.f['BayFighterComponent.bayWeaponId']
                    ? 'pd at a bay fighter' : 'pd at a ship', t.tick);
            }
            // (A submunition's Source is the shot it came from.)
            if (e.k === 'projectile' && !p && prev && /:projectile:/.test(f.Source ?? '')) add('submunition', t.tick);
            if (e.k === 'beam' && !p && prev) add('beam', t.tick);
            if (e.k === 'beam' && !p && prev && /:projectile:/.test(f['TargetComponent.target'] ?? '')) add('beam at a shot', t.tick);
            if (e.k !== 'ship') continue;
            if (!p) {
                if (prev && f['BayFighterComponent.bayWeaponId']) add('launch', t.tick);
                continue;
            }
            const turned = p['NpcComponent.aiType'] === null && f['NpcComponent.aiType'] !== null;
            if (turned) add('orphan', t.tick);
            if (f['GovtComponent.id'] !== p['GovtComponent.id']) add('capture', t.tick);
            if (p['has:ReturnComponent'] !== f['has:ReturnComponent']) {
                add(f['has:ReturnComponent'] ? 'return' : turned ? 'orphan while returning' : 'superseded', t.tick);
            }
            const [c0, c1] = [p['EscortCommand.command'], f['EscortCommand.command']];
            if (c0 !== c1 && c1 !== null) add(`order ${c1}`, t.tick);
            if (p['FormationComponent.leader'] !== null && f['FormationComponent.leader'] === null
                && !f['has:ReturnComponent'] && !turned) add('formation dropped', t.tick);
            if (!p['FormationComponent.carried'] && f['FormationComponent.carried']) add('carried', t.tick);
            if (p['NpcComponent.mode'] !== 'depart' && f['NpcComponent.mode'] === 'depart'
                && f['FormationComponent.leader'] !== null && !turned) add('follows the leader out', t.tick);
        }
        for (const [id, p] of prev ?? []) {
            if (p.k === 'ship' && !cur.has(id) && p.f['ShipExplodingComponent'] === null) {
                add(p.f['BayFighterComponent.bayWeaponId'] && !p.f['NpcComponent.aiType'] ? 'dock' : 'jumped out', t.tick);
            }
        }
        prev = cur;
    }
    return { counts, first };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    for (const p of process.argv.slice(2)) {
        const { counts, first } = await escortCoverage(p);
        console.log(`${p}\n${Object.keys(counts).sort().map(k => `  ${k}: ${counts[k]} (ticks ${first[k]})`).join('\n')}`);
    }
}
