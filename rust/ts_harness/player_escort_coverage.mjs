// What a trace of the player_escorts stage exercised, by event, with the
// first ticks of each:
//   node player_escort_coverage.mjs <ts_trace.jsonl> ...
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function playerEscortCoverage(tracePath) {
    const counts = {}, first = {};
    const add = (k, tick) => {
        counts[k] = (counts[k] ?? 0) + 1;
        if ((first[k] ??= []).length < 4) first[k].push(tick);
    };
    let prev;
    for await (const line of readline.createInterface({ input: fs.createReadStream(tracePath) })) {
        const t = JSON.parse(line);
        const cur = new Map(t.e.filter(e => e.k === 'ship').map(e => [e.id, e.f]));
        for (const [id, f] of cur) {
            const p = prev?.get(id), mine = f['PlayerEscort.player'];
            if (!prev) { if (mine) add('escort from the start', t.tick); continue; }
            if (!p) {
                const carrier = cur.get(f.Source);
                if (f['BayFighterComponent.bayWeaponId'] && carrier) {
                    if (carrier['EscortPayroll.length'] !== null || carrier['NpcComponent.aiType'] === null) add('launch by a player', t.tick);
                    else if (carrier['PlayerEscort.player']) add('launch by an escort', t.tick);
                }
                continue;
            }
            if (!p['PlayerEscort.player'] && mine) add('marked', t.tick);
            if (p['PlayerEscort.player'] && mine && p['PlayerEscort.parent'] !== f['PlayerEscort.parent']) add('new parent', t.tick);
            if (p['PlayerEscort.detached'] !== f['PlayerEscort.detached']) add(f['PlayerEscort.detached'] ? 'detached' : 'reattached', t.tick);
            if (p['EscortLanding.planet'] && !f['EscortLanding.planet']) add('landing called off', t.tick);
            if (p['EscortOrders.restrictTurretsToTarget'] !== f['EscortOrders.restrictTurretsToTarget']) add('turrets restricted or freed', t.tick);
            if (p['EscortPayroll.length'] !== f['EscortPayroll.length']) add('payroll changed', t.tick);
            if (!mine) continue;
            const [c0, c1] = [p['EscortCommand.command'], f['EscortCommand.command']];
            if (c1 && (c0 !== c1 || p['EscortCommand.target'] !== f['EscortCommand.target'])) {
                add(`order ${c1}${f['EscortCommand.target'] ? ' a ship' : ''}`, t.tick);
            }
            if (!p['has:ReturnComponent'] && f['has:ReturnComponent']) add('return', t.tick);
            if (p['has:ReturnComponent'] && !f['has:ReturnComponent']) add('return superseded', t.tick);
            if (!p['has:DisabledComponent'] && f['has:DisabledComponent']) add('escort disabled', t.tick);
            if (!c1 && p['NpcComponent.mode'] !== f['NpcComponent.mode'] && f['NpcComponent.mode']) add(`own mind: ${f['NpcComponent.mode']}`, t.tick);
        }
        for (const [id, p] of prev ?? []) {
            if (cur.has(id) || !p['PlayerEscort.player']) continue;
            add(p['EscortLanding.planet'] ? 'landed' : p.ShipExplodingComponent !== null ? 'escort died'
                : p['has:ReturnComponent'] ? (p.Source === p['PlayerEscort.player'] ? 'docked with the player'
                    : cur.has(p.Source) ? 'docked with an escort' : 'docked with the player, its carrier gone') : 'escort gone', t.tick);
        }
        prev = cur;
    }
    return { counts, first };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    for (const p of process.argv.slice(2)) {
        const { counts, first } = await playerEscortCoverage(p);
        console.log(`${p}\n${Object.keys(counts).sort().map(k => `  ${k}: ${counts[k]} (ticks ${first[k]})`).join('\n')}`);
    }
}
