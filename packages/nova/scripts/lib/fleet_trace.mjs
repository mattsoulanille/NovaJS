/**
 * What becomes of each of a pilot's escorts: when it came into the world and when
 * and as what it left it, the client's lists of those that are not in it, the
 * credits, and what the player is told of pay. For rust_long_browser.mjs.
 */

/** In the page (by its text: it uses nothing from here). Everything that changes
 * goes into `window.fleetTrace`. */
export function traceFleet() {
    const trace = window.fleetTrace = [], flying = new Map();
    let rosters = '', credits, said = '';
    const of = entity => new Map([...entity?.components ?? []].map(([{ name }, value]) => [name, value]));
    const texts = [];
    const walk = node => {
        if (!node.visible && node !== window.app.stage) { return; }
        if (typeof node.text === 'string' && /defected/.test(node.text)) { texts.push(node.text); }
        node.children?.forEach(walk);
    };
    setInterval(() => {
        const state = window.novaClientState(), me = window.communicator?.uuid, world = window.displayWorld;
        if (!me || !world) { return; }
        const at = { tick: window.simTick(), system: window.told.findLast(m => m.system)?.system, kind: state.kind };
        const put = what => trace.push({ ...at, ...what });
        const entities = [...world.entities].map(([uuid, entity]) => [uuid, of(entity)]);
        const own = entities.find(([, c]) => c.get('ControlledBy')?.peerId === me)?.[1];
        const there = new Set();
        for (const [uuid, c] of entities) {
            if (!c.has('Ship') || c.get('MultiplayerData')?.owner !== me || c.get('ControlledBy')?.peerId === me) { continue; }
            there.add(uuid);
            const place = c.get('MovementState')?.position, mine = own?.get('MovementState')?.position;
            const now = { ship: c.get('Ship').id, cost: [...c].find(([name]) => /^ShipData/.test(name))?.[1]?.cost, fighter: c.has('BayFighter') || undefined,
                mission: c.get('MissionShipComponent')?.mission,
                shield: Math.round(c.get('Shield')?.current), armor: Math.round(c.get('Armor')?.current),
                disabled: c.has('DisabledComponent') || undefined,
                far: place && mine ? Math.round(Math.hypot(place.x - mine.x, place.y - mine.y)) : undefined };
            if (!flying.has(uuid)) { put({ came: uuid, ...now }); }
            flying.set(uuid, { ...now, seen: at.tick, system: at.system });
        }
        for (const [uuid, last] of flying) {
            if (!there.has(uuid)) {
                flying.delete(uuid);
                put({ gone: uuid, last });
            }
        }
        const docked = Object.values(state).map(value => of(value?.entity ?? value?.ship ?? value)).find(c => c.has('Credits'));
        const now = (own ?? docked)?.get('Credits')?.credits;
        if (now !== undefined && now !== credits) { put({ credits: credits = now }); }
        const lists = window.novaEscortRosters?.(), text = JSON.stringify(lists);
        if (lists && text !== rosters) {
            rosters = text;
            put({ lists: Object.fromEntries(['landed', 'jumping', 'lost'].map(list => [list, lists[list].map(row => row.uuid)])) });
        }
        if (state.kind === 'landed') {
            texts.length = 0;
            walk(window.app.stage);
            const all = [...new Set(texts)].join(' ');
            if (all !== said) { said = all; if (all) { put({ said: all }); } }
        }
    }, 20);
}

/** Tells of a trace, with the worker's events ({ event, of, tick, system }) among
 * it: each that left the world, and why; each that left a list and came nowhere. */
export function tellFleet(lines) {
    const what = new Map(), why = new Map(), out = [], count = {};
    // (By the script itself: rust_long_browser.mjs `sizeFleet`.)
    const released = new Set(lines.flatMap(line => line.released ?? []));
    for (const { event, of } of lines) {
        for (const uuid of of ?? []) { why.set(uuid, [...new Set([...why.get(uuid) ?? [], event])]); }
    }
    const short = uuid => `${uuid.slice(0, 2)}..${uuid.slice(-4)}`;
    const named = uuid => `${short(uuid)} ${what.get(uuid)?.ship ?? '?'}`;
    const say = (line, text) => out.push(`${line.system} ${line.tick} ${line.kind}: ${text}`);
    let landed = [];
    for (const line of lines) {
        if (line.came) { what.set(line.came, line); }
        if (line.gone) {
            const reasons = why.get(line.gone) ?? [];
            const reason = ['EscortLandedEvent', 'EscortJumpEvent', 'FighterDockedEvent', 'DeathEvent'].find(name => reasons.includes(name))
                ?? (released.has(line.gone) ? 'released' : undefined)
                // (A mission's ship names the player as its owner too: no escort. It goes with the player.)
                ?? (line.last?.mission ? `of mission ${line.last.mission}` : undefined)
                // (A disabled ship goes along with nobody: it stays in the system that the pilot leaves.)
                ?? (line.kind === 'transit' && line.last?.disabled ? 'left behind disabled' : 'NOT EXPLAINED');
            count[reason] = (count[reason] ?? 0) + 1;
            if (!/Landed|Jump|Docked|released|mission/.test(reason)) { say(line, `${named(line.gone)} gone: ${reason}; last seen ${JSON.stringify(line.last)}`); }
        }
        if (line.credits !== undefined) { say(line, `credits ${line.credits}`); }
        if (line.said) { say(line, `"${line.said}"`); }
        if (line.save) {
            const escorts = line.missing.filter(uuid => !what.get(uuid)?.mission);
            say(line, `the save has ${line.save.length} escorts, ${line.flying - line.missing.length + escorts.length} fly${escorts.length ? `; not in the save: ${escorts.map(named).join(', ')}` : ''}`);
        }
        if (line.lists) {
            const { landed: now, jumping, lost } = line.lists, left = landed.filter(uuid => !now.includes(uuid));
            say(line, `lists: landed ${now.length}, jumping ${jumping.length}, lost ${lost.length}${left.length && now.length ? `; off the landed: ${left.map(named).join(', ')}` : ''}`);
            landed = now;
        }
    }
    out.push(`left the world: ${JSON.stringify(count)}`);
    return out.join('\n');
}
