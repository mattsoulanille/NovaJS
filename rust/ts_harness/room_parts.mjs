// What is in a room, by the names load_coverage.mjs counts: `<kind>: <component>`, `<kind>: <component>.<field>=<value>` for those of FIELDS, and,
// whatever has it, `.<component>.<field>` for each field of a component's value.
// It reads an entity as a snapshot sends it, as a genesis bundle dumps it, or alive.

const has = name => c => name in c;
/** The kinds of what is no ship: the first that fits. */
const THINGS = [['asteroid field', has('AsteroidField')], ['asteroid', has('Asteroid')], ['box adrift', has('Debris')], ['NPC spawner', has('NpcSpawner')], ['reinforcements', c => 'ReinforcementCall' in c && !('Ship' in c)],
    ['room rules', has('RoomRules')], ['room speed', has('RoomSpeed')], ['stellar', has('Planet')], ['singleton', has('SingletonComponent')], ['beam', c => 'BeamData' in c || 'BeamState' in c],
    ['blast of a ship', has('ShipExplosion')], ['blast', has('BlastComponent')], ['submunition', c => ('Projectile' in c || 'ProjectileData' in c) && 'SubCount' in c], ['shot', c => 'Projectile' in c || 'ProjectileData' in c]];
const npc = c => 'NpcComponent' in c && !('PlayerEscort' in c) && !('ControlledBy' in c);
const flown = c => 'PlayerEscort' in c && !('ControlledBy' in c);
const carried = c => 'BayFighterComponent' in c;
/** The kinds of stellars: each that fits. The last two by its spöb, which a snapshot has by its id alone. */
const STELLARS = [['armed stellar', c => 'WeaponsStateComponent' in c], ['stellar with a defence fleet', has('DefenseFleet')], ['hypergate', (c, p) => p?.gate?.kind === 'hypergate'], ['wormhole', (c, p) => p?.gate?.kind === 'wormhole']];
/** The kinds of ships: each that fits. (A fleet's lead has its own uuid for a FiringGroup.) */
const SHIPS = [
    ['pilot', has('ControlledBy')],
    ['NPC', c => npc(c) && !carried(c)], ['person', c => npc(c) && 'PersComponent' in c], ["a fleet's lead", (c, uuid) => npc(c) && !carried(c) && c.FiringGroup?.group === uuid],
    ['ship in formation on an NPC', c => npc(c) && !carried(c) && 'FormationComponent' in c && !('MissionShipComponent' in c)], ["a stellar's defender", c => npc(c) && 'StellarDefender' in c],
    ['reinforcement', c => npc(c) && c.SystemHoldComponent?.reason === 'reinforcement'], ["a mission's ship", has('MissionShipComponent')], ['miner', c => npc(c) && /^(mine|scoop)$/.test(c.NpcComponent.mode)],
    ["an NPC's fighter", c => carried(c) && !('PlayerEscort' in c)], ["a player's fighter", c => flown(c) && carried(c)],
    ['hired escort', c => flown(c) && !carried(c) && c.PlayerEscort.provenance !== 'captured'], ['captured escort', c => flown(c) && c.PlayerEscort.provenance === 'captured'],
    ["a debug button's enemy", has('ChooseRandomTargetComponent')],
];
/** ... and what becomes of one. */
const STATES = [
    ['disabled ship', c => 'DisabledComponent' in c && c.DisabledComponent?.hulk !== true], ['hulk', c => c.DisabledComponent?.hulk === true], ['exploding ship', has('ShipExplodingComponent')],
];
/** Every kind there is. */
export const KINDS = [...THINGS, ...STELLARS, ...SHIPS, ...STATES].map(k => k[0]);

const full = v => (v instanceof Map ? v.size : Array.isArray(v) ? v.length : 0) > 0;
/** Values that make another thing of a ship: [component, field, what it is]. */
export const FIELDS = [['NpcComponent', 'mode'], ['NpcComponent', 'aiType'], ['SystemHoldComponent', 'reason'], ['JumpSequence', 'stage'], ['EscortCommand', 'command'], ['PlayerEscort', 'provenance'], ['Boarding', 'capture']];
const LISTS = ['Cargo', 'Missions', 'StoredShips', 'StellarBribes', 'StellarHaggle', 'BombFuses', 'EscortPayroll', 'ShipControlState'];

/** The kinds of the entity `uuid` with `c`, {component: value}. `spobs`: PlanetData by id, if anybody has it. */
export function kindsOf(uuid, c, spobs) {
    if (uuid === 'singleton') return ['singleton'];
    const thing = THINGS.find(([, is]) => is(c, uuid));
    // (A ship that a record brings can say it is a stellar; no ship in play does.)
    if (thing?.[0] === 'stellar' && !('Ship' in c)) return ['stellar', ...STELLARS.filter(([, is]) => is(c, spobs?.[c.Planet.id])).map(k => k[0])];
    if (thing && !('Ship' in c)) return [thing[0]];
    const all = 'Ship' in c ? SHIPS.filter(([, is]) => is(c, uuid)).map(k => k[0]) : [];
    return all.length ? [...all, ...STATES.filter(([, is]) => is(c, uuid)).map(k => k[0])] : ['?'];
}
/** Its components, and what is said of FIELDS and LISTS. */
export function partsOf(c) {
    const out = Object.keys(c);
    for (const [name, field] of FIELDS) if (['string', 'number', 'boolean'].includes(typeof c[name]?.[field])) out.push(`${name}.${field}=${c[name][field]}`);
    // (A fighter's hull can have no NpcComponent; what is measured is what is there.)
    for (const name of LISTS) if (name in c && full(c[name])) out.push(`${name}, not empty`);
    return out;
}
/** The fields its components' values have. */
export function fieldsOf(c) {
    const out = [], record = r => r !== null && typeof r === 'object' && !Array.isArray(r) && !(r instanceof Map) && !(r instanceof Set);
    for (const [name, v] of Object.entries(c)) {
        // (Of a list of records, theirs; of a Map, which crosses as a list of pairs, those of its values.)
        const all = v instanceof Map ? [...v.values()] : Array.isArray(v) ? v.map(x => Array.isArray(x) && x.length === 2 ? x[1] : x) : [v];
        for (const r of all.filter(record)) for (const [f, x] of Object.entries(r)) if (x !== undefined && !f.startsWith('$')) out.push(`.${name}.${f}`);
    }
    return [...new Set(out)];
}
/** The fields that the codec of `name` knows, as `fieldsOf` has them, and the values it knows of one of FIELDS, as `<component>.<field>=<value>`. */
export function knownTo(name, codec) {
    const out = new Set(), values = c => c.type && !c.types ? values(c.type) : c.members ?? (c.keys ? Object.keys(c.keys) : c.types ? c.types.flatMap(values) : 'value' in c ? [c.value] : []);
    const walk = c => {
        if (!c) return;
        if (c.props) for (const [f, x] of Object.entries(c.props)) {
            out.add(`.${name}.${f}`);
            if (FIELDS.some(([n, g]) => n === name && g === f)) for (const v of values(x)) if (v !== undefined && v !== null) out.add(`${name}.${f}=${v}`);
        } else if (c.types) c.types.forEach(walk); else if (c.type) walk(c.type); else if (c.codomain) walk(c.codomain);
    };
    walk(codec);
    return [...out];
}
/** Every pair of the entities of a snapshot, [{uuid, components: [[name, value], ...]}]. */
export function partsOfSnapshot(entities, spobs) {
    const out = new Set();
    for (const { uuid, components } of entities) {
        const c = Object.fromEntries(components), kinds = kindsOf(uuid, c, spobs), parts = partsOf(c);
        for (const k of kinds) for (const p of parts) out.add(`${k}: ${p}`);
        for (const f of fieldsOf(c)) out.add(f);
    }
    return out;
}
