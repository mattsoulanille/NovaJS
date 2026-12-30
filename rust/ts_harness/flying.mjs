// The moments of a room at which a joiner finds something in flight that could go wrong (scene_room.mjs --at flying): which there are at the end of a tick, by name.
import './own_checkout.mjs';
import { engineLimitsOf } from 'nova/dist/src/nova_plugin/core/engine_limits.js';
import { DamagedEvent } from 'nova/dist/src/nova_plugin/ship/index.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';

/** Every one of them. (A shot goes out within a tick, so what "ends" is asked of the tick before.) */
export const MOMENTS = [
    'before the first shot', 'a shot launched', 'a shot split', 'a beam fired', 'a blast begun', "a ship's explosion begun",
    'a shot has just hit', 'a shot is about to hit', 'a shot has just run out', 'a shot is about to run out', 'a blast has hit somebody', "a ship's explosion has hit somebody", 'a blast that pulls', 'a blast that brakes', 'a shot was hit',
    "a shot's firer is gone", "a shot's firer was taken", "a shot's firer flies another hull", "a shot's firer lost their id to another ship", "a shot's firer lost their id to a fighter", "a shot's target is gone",
    "a beam's firer is about to go", "a beam's firer has just gone", "a beam's firer is about to explode", "a beam's firer was taken", "a shot's firer is disabled", "a beam's firer is disabled",
    // What the values can be, besides what happens.
    'a beam on a ship', 'a beam on a rock', 'a beam on a shot', "an NPC's turret beam", 'a shot jammed: flyStraight', 'a shot jammed: veerAway', 'a shot jammed: circleClockwise', 'a shot jammed: circleCounterclockwise',
    'a shot at another shot', 'a shot at a rock', 'a shot whose shield is below zero', 'a SubCount of 0', 'nothing left of the family budget', 'as many shots as a room lets in',
    "a pilot's shot", "an NPC's shot", "a stellar's shot", 'a blast in its second tick that hit nobody', 'a blast that passes over nobody', 'a blast that passes over a rock', 'a blast of no firing group',
    'a beam that pulls', 'a beam that brakes', 'a shot hit in its shield alone', 'a shot hit in its armor alone', 'a shot at its own firer',
];

/** Whether whoever fired is another's than they `were` when what they fired was first seen. */
const taken = (firer, were) => 'PlayerEscort' in firer.c && !were.escort || firer.c.MultiplayerData?.owner !== were.owner;
/** What `uuid` is, by how the room names what it makes. */
const kind = uuid => ({ asteroid: 'rock', projectile: 'shot' })[uuid.match(/:(projectile|asteroid):\d+$/)?.[1]] ?? 'ship';

export class Moments {
    /** What is said of a tick once the next one is known goes to `say(tick, moment)` as well. */
    constructor(world, say) {
        Object.assign(this, { world, say, shots: new Map(), beams: new Map(), blasts: new Set(), hit: new Set(), fired: false });
        world.events.get(DamagedEvent).subscribe(({ data }) => this.hit.add(data.damager));
    }
    look(t) {
        const { world, say, hit } = this, now = world.resources.get(TimeResource).time, all = new Map();
        const parts = e => { const c = {}; for (const [k, v] of e.components) c[k.name] = v; return c; };
        const at = u => { if (!all.has(u)) { const e = world.entities.get(u); all.set(u, e && { e, c: parts(e) }); } return all.get(u); };
        const shots = new Map(), beams = new Map(), blasts = new Set();
        for (const [uuid, e] of world.entities) {
            const names = new Set([...e.components.keys()].map(k => k.name)), of = ['ProjectileData', 'BeamData', 'BlastComponent'].find(n => names.has(n));
            if (!of) continue;
            const { c } = at(uuid), born = !this.shots.has(uuid) && !this.beams.has(uuid), firer = c.Source === undefined ? undefined : at(c.Source);
            if (of === 'BlastComponent') {
                const [what, starts] = names.has('ShipExplosion') ? ["a ship's explosion has hit somebody", "a ship's explosion begun"] : ['a blast has hit somebody', 'a blast begun'];
                if (!names.has('BlastDone')) say(t, starts);
                if (hit.has(uuid)) { say(t, what); blasts.add(uuid); }
                else if (this.blasts.has(uuid)) blasts.add(uuid);
                else if (names.has('BlastDone')) say(t, 'a blast in its second tick that hit nobody');
                if (c.BlastIgnoreComponent && ![...c.BlastIgnoreComponent].length) say(t, 'a blast that passes over nobody');
                if ([...c.BlastIgnoreComponent ?? []].some(u => kind(u) === 'rock')) say(t, 'a blast that passes over a rock');
                if (of === 'BlastComponent' && !names.has('ShipExplosion') && !names.has('FiringGroup')) say(t, 'a blast of no firing group');
                if (names.has('TractorShot')) say(t, `a blast that ${c.TractorShot}s`);
                continue;
            }
            if (of === 'BeamData') {
                if (born) say(t, 'a beam fired');
                if (c.BeamState?.targetHit) say(t, `a beam on a ${kind(c.BeamState.targetHit)}`);
                if (c.BeamState?.countRate) say(t, "an NPC's turret beam");
                if (names.has('TractorShot')) say(t, `a beam that ${c.TractorShot}s`);
                if (firer) {
                    const was = this.beams.get(uuid) ?? { owner: firer.c.MultiplayerData?.owner, escort: 'PlayerEscort' in firer.c };
                    beams.set(uuid, { ...was, source: c.Source, dying: 'ShipExplodingComponent' in firer.c });
                    if ('DisabledComponent' in firer.c) say(t, "a beam's firer is disabled");
                    if (taken(firer, was)) say(t, "a beam's firer was taken");
                }
                continue;
            }
            // (What its firer was when it was first seen: `e` itself, for another ship can come to have the same uuid.)
            const was = this.shots.get(uuid) ?? { firer: firer?.e, hull: firer?.c.Ship?.id, owner: firer?.c.MultiplayerData?.owner, escort: 'PlayerEscort' in (firer?.c ?? {}) };
            shots.set(uuid, { ...was, left: 'ProjectileFireTime' in c ? c.ProjectileData.shotDuration - (now - c.ProjectileFireTime) : Infinity });
            if (born) say(t, 'SubCount' in c ? 'a shot split' : 'a shot launched');
            if (['Shield', 'Armor'].some(k => k in c && c[k].current < c[k].max)) say(t, 'a shot was hit');
            if (c.TargetComponent?.target && !world.entities.has(c.TargetComponent.target)) say(t, "a shot's target is gone");
            if (c.JamDecisionComponent && c.JamDecisionComponent.steer !== 'track') say(t, `a shot jammed: ${c.JamDecisionComponent.steer}`);
            const target = c.TargetComponent?.target && kind(c.TargetComponent.target);
            if (c.TargetComponent?.target && c.TargetComponent.target === c.Owner?.owner) say(t, 'a shot at its own firer');
            const lost = ['Shield', 'Armor'].filter(k => k in c && c[k].current !== c[k].max);
            // (Only what is not whole crosses: snapshot_policies.ts.)
            if (lost.length === 1) say(t, lost[0] === 'Shield' ? 'a shot hit in its shield alone' : 'a shot hit in its armor alone');
            if (firer && 'DisabledComponent' in firer.c) say(t, "a shot's firer is disabled");
            if (target === 'shot') say(t, 'a shot at another shot');
            if (target === 'rock') say(t, 'a shot at a rock');
            if (c.Shield?.current < 0) say(t, 'a shot whose shield is below zero');
            if (c.SubCount && [...c.SubCount.values()].includes(0)) say(t, 'a SubCount of 0');
            if (c.ShotFamilyBudget === 0) say(t, 'nothing left of the family budget');
            if (firer) say(t, 'PlanetData' in firer.c ? "a stellar's shot" : 'ControlledBy' in firer.c ? "a pilot's shot" : "an NPC's shot");
            if (!was.firer) continue;
            if (!firer) say(t, "a shot's firer is gone");
            else if (firer.e !== was.firer && firer.c.Ship && !('ControlledBy' in firer.c && was.owner === firer.c.MultiplayerData?.owner)) {
                say(t, 'BayFighterComponent' in firer.c ? "a shot's firer lost their id to a fighter" : "a shot's firer lost their id to another ship");
            } else {
                if (firer.c.Ship?.id !== was.hull) say(t, "a shot's firer flies another hull");
                if (taken(firer, was)) say(t, "a shot's firer was taken");
            }
        }
        for (const [uuid, s] of this.shots) {
            if (shots.has(uuid)) continue;
            const how = hit.has(uuid) ? ['a shot has just hit', 'a shot is about to hit'] : s.left < 20 ? ['a shot has just run out', 'a shot is about to run out'] : undefined;
            if (how) { say(t, how[0]); say(t - 1, how[1]); }
        }
        for (const [, b] of this.beams) {
            const firer = at(b.source);
            if (!firer) { say(t, "a beam's firer has just gone"); say(t - 1, "a beam's firer is about to go"); }
            else if (!b.dying && 'ShipExplodingComponent' in firer.c) say(t - 1, "a beam's firer is about to explode");
        }
        if (shots.size >= engineLimitsOf(world.entities).shots.soft) say(t, 'as many shots as a room lets in');
        if (!this.fired && (shots.size || beams.size)) { this.fired = true; if (t > 1) say(t - 1, 'before the first shot'); }
        Object.assign(this, { shots, beams, blasts });
        hit.clear();
    }
}
