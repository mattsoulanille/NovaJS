// Counts what a run did with gövts that prefer hypergates or start disabled:
//   node spawn_coverage.mjs <bundle.json> <ts_trace.jsonl>
// `spawned`: ships minted by the spawners (uuid `...:npc:<n>`; the rest are
// the scene's and the inputs'). Hulks: DisabledComponent on the first tick with
// full armour. How a spawned ship came, from its first tick: out of a gate
// (mode 'depart', which leaveFromGate alone gives a new ship), by jump (at
// HYPERSPACE_ARRIVAL_SPEED), else here already or launched (a room filled
// for its entrant, a defence fleet).
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const num = hex => (typeof hex === 'string' && /^[0-9a-f]{16}$/.test(hex)
    ? Buffer.from(hex, 'hex').readDoubleBE(0) : undefined);

export async function spawnCoverage(bundlePath, tracePath) {
    const { gameData: { Govt = {} } } = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const prefers = id => Govt[id]?.flags2?.prefersHypergates && !Govt[id].flags2.doesntUseHypergates;
    const counts = {};
    const add = k => { counts[k] = (counts[k] ?? 0) + 1; };
    const ships = new Map();
    let genesis = true;
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const { e } = JSON.parse(line);
        const here = new Set();
        for (const { id, k, f } of e) {
            if (k !== 'ship') continue;
            here.add(id);
            const disabled = f['has:DisabledComponent'] === true;
            let s = ships.get(id);
            if (!s) {
                const armor = num(f['Armor.current']);
                s = { hulk: disabled && armor !== undefined && armor === num(f['Armor.max']),
                    prefers: prefers(f['GovtComponent.id']) };
                ships.set(id, s);
                const spawned = /:npc:\d+$/.test(id) && !genesis;
                const kind = s.hulk ? 'hulks' : s.prefers ? 'gate ships' : undefined;
                if (kind && !spawned) add(`${kind} not spawned`);
                if (kind && spawned) {
                    const speed = Math.hypot(num(f['MovementState.velocity.x']) ?? 0, num(f['MovementState.velocity.y']) ?? 0);
                    const how = f['NpcComponent.mode'] === 'depart' ? 'out of a gate'
                        : f['FormationComponent.leader'] ? "in a flët" : speed > 1300 ? 'by jump' : 'here already';
                    add(`${kind} spawned ${how}`);
                }
            }
            if (s.hulk && s.disabled && !disabled) add('hulks revived');
            if (s.hulk && !s.shot && s.armor !== undefined && num(f['Armor.current']) < s.armor) { s.shot = true; add('hulks shot at'); }
            if (s.hulk && !s.explodes && f['ShipExplodingComponent'] != null) { s.explodes = true; add('hulks blown up'); }
            Object.assign(s, { disabled, armor: num(f['Armor.current']), mode: f['NpcComponent.mode'] });
        }
        for (const [id, s] of ships) {
            if (!here.has(id) && !s.gone) {
                s.gone = true;
                if (s.prefers && s.mode === 'gate') add('gate ships gone into a gate');
            }
        }
        genesis = false;
    }
    return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const counts = await spawnCoverage(process.argv[2], process.argv[3]);
    console.log(Object.keys(counts).sort().map(k => `${counts[k]} ${k}`).join(', ') || 'no such ships');
}
