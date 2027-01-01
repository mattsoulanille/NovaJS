// What the engine refuses of an input that TS lets in: only this may be taken out for TS too, and only in a room that no client could have made
// (many_pilots.mjs --anything, --values). In a room of what a client does send nothing may be. Each reason stands in NO_PANIC.md.

/** Whether TS drops it too, as the engine says (`alone`, player/input.rs). TS itself is asked by `notAsTsSays`. */
export const isOfTs = d => {
    if (typeof d.alone !== 'boolean') throw new Error(`a dropped input without \`alone\`: ${JSON.stringify(d)}`);
    return !d.alone;
};

const LIST = [
    ['something put in the place of a part of the system', 'acceptMission', /^unsupported in the player stage: acceptMission in the place of ".*", a part of the system$/],
    ['a name that is empty', undefined, /^unsupported: (addEntity of|mission ship) .* names an entity ""$/],
    ["a ship under an id that this room gives to its shots", undefined, /^unsupported: the ship \S+ has an id that this room gives to a thing of the kind \S+$/],
    ['a mark of a wing that is false, where TS has true or nothing', 'addEntity', /^unsupported in the escorts stage: \S+ Formation\.(carried|joining) is false$/],
    ['an accept without a mission (TS does nothing with it either)', 'acceptMission', /^acceptMission: .* has no mission$/],
];

/** The name of the reason why the row `d` of `nova_sim run --dropped` may be there, among all rows of its run; undefined: it is on no list. */
export function listed(d, rows) {
    // (What falls because a ship fell has that ship's reason: also TS's, for TS lets the ship's own orders pass over nobody, NO_PANIC.md "What a refusal depends on".)
    if (d.because_of) {
        const cause = rows.find(o => o !== d && (!o.because_of || o.uuid !== d.uuid) && o.uuid === d.because_of && (o.tick < d.tick || o.tick === d.tick && rows.indexOf(o) < rows.indexOf(d)));
        const why = cause && (isOfTs(cause) ? 'a ship that TS refuses too' : listed(cause, rows));
        return why && `what was sent for ${why.replace(/^what was sent for /, '')}`;
    }
    return LIST.find(([, kind, why]) => (!kind || kind === d.kind) && why.test(d.why))?.[0];
}

/**
 * Where the engine's `alone` is not what TS did. `rows`: the engine's; `said`: TS's lines (run_scene.mjs, ts_drops.jsonl) of the run that took from TS what the engine alone refuses, and asked it first. A row by a wrong `alone: true` would else
 * pass for one that is on the list, and be taken from TS as well; by a wrong `false`, TS and the engine part at the tick, but nothing would say why.
 */
export function notAsTsSays(rows, said) {
    const groups = new Map(), wrong = [];
    for (const d of rows) {
        // (Of a record that falls whole TS applies what it can.)
        if (d.kind === 'record') continue;
        const key = JSON.stringify([d.tick, d.kind, d.uuid ?? null, d.peer]);
        groups.set(key, [...groups.get(key) ?? [], d]);
    }
    for (const list of groups.values()) {
        const [{ tick, kind, uuid, peer }] = list, of = kind === 'missionShip' ? `Dropping mission ship ${uuid} ` : uuid ? `Dropping ${kind} input for ${uuid}` : `Dropping ${kind} input from ${peer}: `;
        // (`ben` is not `ben-e1`.)
        // (Where TS throws in the middle, a part of the input may be done: that is no drop. An accept in the place of the singleton does.)
        const lines = said.filter(s => s.tick === tick && s.said.startsWith(of) && (!uuid || kind === 'missionShip' || /^:? /.test(s.said.slice(of.length)))), ts = lines.filter(s => !/^Dropping \w+ input from [^:]*: \w*Error: /.test(s.said)).length, engine = list.filter(isOfTs).length;
        if (ts !== engine) wrong.push(`tick ${tick}, ${peer}: ${kind} ${uuid ?? ''}: TS drops ${ts} of these, the engine says ${engine}: ${list[0].why}`);
    }
    return wrong;
}

/** What of `rows` the engine refuses alone: {counts: by the name of the reason, wrong: [text]}. `madeWith`: the options of the room's maker (its `made_with`); none: a client's room. */
export function refusedAlone(rows, madeWith = []) {
    const counts = {}, wrong = [];
    for (const d of rows) {
        if (isOfTs(d)) continue;
        const name = listed(d, rows), said = `tick ${d.tick}, ${d.peer}: ${d.kind}: ${d.why}`;
        if (!madeWith.length) wrong.push(`refused by Rust alone, in a room of what a client sends: ${said}`);
        else if (!name) wrong.push(`refused by Rust alone, for what is on no list: ${said}`);
        counts[name ?? 'NOT LISTED'] = (counts[name ?? 'NOT LISTED'] ?? 0) + 1;
    }
    return { counts, wrong };
}
