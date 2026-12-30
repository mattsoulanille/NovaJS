// What the engine refuses of an input that TS lets in: only this may be taken out for TS too, and only in a room that no client could have made
// (many_pilots.mjs --anything, --values). In a room of what a client does send nothing may be. Each reason stands in NO_PANIC.md.

/** Reasons for which TS refuses it too. (A row of kind `missionShip` is TS's own as well: `authorizeMissionShips`.) */
const OF_TS = /^the uuid is held by|^declares (controller|owner)|^names the singleton/;
export const isOfTs = d => OF_TS.test(d.why) || d.kind === 'missionShip';

const LIST = [
    ['a part of the system taken away', 'removeEntity', /^unsupported in the player stage: removeEntity of ".*", a part of the system$/],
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
        const cause = rows.find(o => o !== d && !o.because_of && o.uuid === d.because_of);
        const why = cause && (isOfTs(cause) ? 'a ship that TS refuses too' : listed(cause, rows));
        return why && `what was sent for ${why}`;
    }
    return LIST.find(([, kind, why]) => (!kind || kind === d.kind) && why.test(d.why))?.[0];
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
