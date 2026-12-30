// Counts, in a run's trace, the freefall bombs (wëap Guidance 5) by who dropped
// them: an npc that was there (an escort of a leader apart), a ship that was
// spawned or launched, a pilot, one who flew in, a stellar, or a shot that
// split into them; of a ship that is no pilot's also those dropped with the target
// off the nose (where a gun would hold its fire).
//   node bomb_coverage.mjs <bundle.json> <ts_trace.jsonl>
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const view = new DataView(new ArrayBuffer(8));
const num = hex => { view.setBigUint64(0, BigInt(`0x${hex}`)); return view.getFloat64(0); };
const wrap = v => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
const at = f => [num(f['MovementState.position.x']), num(f['MovementState.position.y'])];

export async function bombCoverage(bundlePath, tracePath) {
    const { gameData: { Weapon }, genesis, added = [] } = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const pilots = new Set(genesis.entities.filter(e => e.components.ControlledBy).map(e => e.uuid)), late = new Set(added.map(a => a.uuid));
    const counts = {}, seen = new Set(), leaders = new Map();
    let before = new Map(), bombs = 0;
    const note = what => { counts[what] = (counts[what] ?? 0) + 1; };
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const { e } = JSON.parse(line), ships = new Map(e.filter(x => x.k === 'ship').map(x => [x.id, x.f]));
        for (const [id, f] of ships) if (f['FormationComponent.leader']) leaders.set(id, true);
        for (const { id, k, f } of e) {
            if (k !== 'projectile' || seen.has(id)) continue;
            seen.add(id);
            if (Weapon[f['Projectile.id']]?.guidance !== 'freefallBomb') continue;
            bombs++;
            const from = f.Source, ship = before.get(from) ?? ships.get(from);
            if (seen.has(from) || /:projectile:\d+$/.test(from)) { note('submunition'); continue; } // (a parent may be gone within its first tick)
            const who = late.has(from) && !pilots.has(from) ? 'arrived pilot' : pilots.has(from) ? 'pilot' : /:npc:\d+$/.test(from) ? 'spawned' : /:bay:.+:\d+$/.test(from) ? 'launched'
                : !ship ? 'stellar' : leaders.has(from) ? 'escort' : 'npc';
            note(who);
            const target = ships.get(f['TargetComponent.target']);
            if (!ship || !target || who.includes('pilot')) continue;
            const [x, y] = at(ship), [tx, ty] = at(target), a = num(ship['MovementState.rotation.angle']);
            const [dx, dy] = [wrap(tx - x), wrap(ty - y)], turn = Math.atan2(dx, -dy) - a;
            if (Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) > 0.5) note('off the nose');
        }
        before = ships;
    }
    return bombs ? counts : {};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const c = await bombCoverage(process.argv[2], process.argv[3]);
    console.log(Object.keys(c).sort().map(k => `${c[k]} ${k}`).join(', ') || 'none');
}
