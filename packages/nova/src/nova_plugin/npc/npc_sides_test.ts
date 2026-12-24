import 'jasmine';
import { getDefaultGovtData, GovtData } from 'novadatainterface/govt_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { RunQuery } from 'nova_ecs/arg_types';
import { Component, UnknownComponent } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Random } from 'nova_ecs/plugins/random_plugin';
import {
    restoreWorld, SnapshotPolicies, SnapshotPoliciesResource, snapshotWorld,
} from 'nova_ecs/plugins/snapshot_plugin';
import { World } from 'nova_ecs/world';
import { GovtComponent } from '../core/index.js';
import {
    ControlledByComponent, EscortCommandComponent, PlayerEscortComponent,
} from '../player/index.js';
import { alliedEitherWay } from '../reputation/index.js';
import {
    DisabledComponent, FiringGroupComponent, OwnerComponent, ShipDataComponent,
} from '../ship/index.js';
import { flockPlayer, sameFlock } from './allegiance.js';
import {
    alliedDefenceDelay, alliedDefenders, DEFENDER_AI_TYPES,
} from './allied_defenders.js';
import { NpcComponent } from './npc_component.js';
import { FormationComponent } from './npc_formation.js';
import {
    npcSides, NpcSidesQuery, PlayerSidesQuery,
} from './npc_sides.js';
import { piracyWitnesses, policeDefendVictim } from './piracy_police.js';

/**
 * NpcSides keeps its answers from hit to hit: whatever happens to the world in
 * between, they must be what asking every ship anew gives.
 */

/** Four governments: 0 and 1 allied, 2 against them, 3 nosy. */
const govts = new Map<string, GovtData>([0, 1, 2, 3].map(i => {
    const govt = getDefaultGovtData();
    return [`g${i}`, {
        ...govt, id: `g${i}`, classes: [i], allies: i === 0 ? [1] : [],
        enemies: i === 2 ? [0] : [],
        flags: { ...govt.flags, attacksPlayerIfCriminal: i === 3 },
    }];
}));
const getGovt = (id: string) => govts.get(id);

/** The rules as they read, asked of every entity. */
function askEveryone(world: World, victim: string, attacker: string,
    victimGovt: GovtData | undefined, attackedFor: number) {
    const getEntity = (uuid: string) => world.entities.get(uuid);
    const attackerGovtId = getEntity(attacker)?.components
        .get(GovtComponent)?.id;
    const attackerGovt = attackerGovtId ? getGovt(attackerGovtId) : undefined;
    const defenders: string[] = [];
    const witnesses: string[] = [];
    const followers: string[] = [];
    const strengths: Array<[string, number]> = [];
    for (const [uuid, { components }] of world.entities) {
        const npc = components.get(NpcComponent);
        if (!npc) {
            continue;
        }
        const commanded = components.has(EscortCommandComponent);
        if (components.get(FormationComponent)?.leader === victim
            && !commanded) {
            followers.push(uuid);
        }
        const inPlayerFlock = flockPlayer(uuid, getEntity) !== undefined;
        const govt = components.get(GovtComponent)?.id;
        const disabled = components.has(DisabledComponent);
        const shipData = components.get(ShipDataComponent);
        if (!disabled && shipData && !inPlayerFlock && govt === 'g0') {
            strengths.push([uuid, shipData.strength]);
        }
        if (uuid === victim || uuid === attacker || commanded || disabled
            || inPlayerFlock || !components.has(MovementStateComponent)) {
            continue;
        }
        const data = govt ? getGovt(govt) : undefined;
        if (npc.aiType === 4 && getEntity(attacker)
            && policeDefendVictim(data, victimGovt, attackerGovt)) {
            witnesses.push(uuid);
        }
        if (DEFENDER_AI_TYPES.includes(npc.aiType) && victimGovt && data
            && (govt === victimGovt.id
                || attackedFor >= alliedDefenceDelay(npc.aiType))
            && alliedEitherWay(data, victimGovt)
            && !(attackerGovt && alliedEitherWay(data, attackerGovt))
            && !sameFlock(uuid, attacker, getEntity)) {
            defenders.push(uuid);
        }
    }
    const strength = strengths.sort(([a], [b]) => a < b ? -1 : 1)
        .reduce((sum, [, value]) => sum + value, 0);
    return { defenders, witnesses, followers, strength };
}

function askSides(world: World, victim: string, attacker: string,
    victimGovt: GovtData | undefined, attackedFor: number) {
    const getEntity = (uuid: string) => world.entities.get(uuid);
    const runQuery = world.resources.get(RunQuery)!;
    const sides = npcSides(runQuery(NpcSidesQuery),
        runQuery(PlayerSidesQuery), getEntity);
    const uuids = (list: readonly { uuid: string }[]) =>
        list.map(({ uuid }) => uuid);
    return {
        sides, answers: {
            defenders: uuids(alliedDefenders(victim, attacker, victimGovt,
                attackedFor, getEntity, sides, getGovt)),
            witnesses: uuids(piracyWitnesses(victim, attacker, getEntity,
                sides, getGovt, victimGovt)),
            followers: uuids(sides.followersOf(victim)),
            strength: sides.strength('g0', govt => govt === 'g0', getEntity),
        },
    };
}

const SHIPS = 14;

const movement = () => ({
    position: new Position(0, 0), velocity: new Vector(0, 0),
    rotation: new Angle(0), accelerating: 0, turning: 0, turnBack: false,
});

/** Something happens to a ship. */
function change(world: World, random: Random) {
    const uuid = `s${random.below(SHIPS)}`;
    const other = () => `s${random.below(SHIPS + 2)}`;
    const entity = world.entities.get(uuid);
    const flip = <T>(component: Component<T>, make: () => T) => {
        if (entity!.components.has(component as UnknownComponent)
            && random.next() < 0.6) {
            entity!.components.delete(component as UnknownComponent);
        } else {
            entity!.components.set(component, make());
        }
    };
    if (!entity) {
        const made = new Entity().addComponent(NpcComponent,
            { aiType: 1 + random.below(4) });
        if (random.next() < 0.9) {
            made.addComponent(GovtComponent, { id: `g${random.below(4)}` });
        }
        const data = getDefaultShipData();
        made.addComponent(ShipDataComponent,
            { ...data, strength: random.next() * 100 });
        if (random.next() < 0.8) { // Else still in hyperspace.
            made.addComponent(MovementStateComponent, movement());
        }
        world.entities.set(uuid, made);
        return;
    }
    switch (random.below(11)) {
        case 10: flip(MovementStateComponent, movement); break;
        case 0: world.entities.delete(uuid); break;
        case 1: flip(DisabledComponent, () => ({ repairAt: null })); break;
        case 2: flip(EscortCommandComponent, () =>
            ({ command: 'formation' }) as never); break;
        case 3: case 4: flip(FormationComponent, () =>
            ({ leader: other(), slot: 0 })); break;
        case 5: flip(OwnerComponent, () => ({ owner: other() })); break;
        case 6: flip(FiringGroupComponent, () => ({ group: other() })); break;
        case 7: flip(PlayerEscortComponent, () =>
            ({ player: other() }) as never); break;
        case 8: flip(ControlledByComponent, () => ({ peerId: 'p' })); break;
        case 9:
            if (random.next() < 0.3) {
                // A ship with no NPC mind: a player's, a hired escort.
                flip(NpcComponent, () => ({ aiType: 3 }));
            } else {
                flip(GovtComponent, () => ({ id: `g${random.below(4)}` }));
            }
    }
}

describe('NpcSides', () => {
    for (const seed of [1, 2, 3, 4]) {
        it(`says what asking every ship says (seed ${seed})`, () => {
            const world = new World('sides');
            const random = new Random(seed);
            const seen = { defenders: 0, witnesses: 0, followers: 0, kept: 0 };
            let last: unknown;
            for (let i = 0; i < 3000; i++) {
                if (random.next() < 0.6) {
                    change(world, random);
                }
                const victim = `s${random.below(SHIPS)}`;
                const attacker = `s${random.below(SHIPS)}`;
                const victimGovt = getGovt(`g${random.below(5)}`);
                const attackedFor = random.below(2) * 20_000;
                const wanted = askEveryone(world, victim, attacker, victimGovt,
                    attackedFor);
                const { sides, answers } = askSides(world, victim, attacker,
                    victimGovt, attackedFor);
                expect(answers).withContext(`step ${i}`).toEqual(wanted);
                seen.defenders += wanted.defenders.length;
                seen.witnesses += wanted.witnesses.length;
                seen.followers += wanted.followers.length;
                seen.kept += sides === last ? 1 : 0;
                last = sides;
            }
            for (const [what, times] of Object.entries(seen)) {
                expect(times).withContext(what).toBeGreaterThan(300);
            }
        });
    }

    it('works everything out again after a restore', () => {
        const world = new World('sides');
        const policies = new SnapshotPolicies();
        for (const component of [NpcComponent, GovtComponent, ShipDataComponent,
            DisabledComponent, EscortCommandComponent, FormationComponent,
            OwnerComponent, FiringGroupComponent, PlayerEscortComponent,
            ControlledByComponent, MovementStateComponent,
        ] as UnknownComponent[]) {
            policies.set(component, { policy: 'share' });
        }
        world.resources.set(SnapshotPoliciesResource, policies);
        const random = new Random(5);
        for (let i = 0; i < 60; i++) {
            change(world, random);
        }
        const ask = () => askSides(world, 's1', 's2', getGovt('g0'), 20_000);
        const before = ask();
        const snapshot = snapshotWorld(world);
        for (let i = 0; i < 30; i++) {
            change(world, random);
        }
        ask();
        restoreWorld(world, snapshot);
        const after = ask();
        expect(after.sides).not.toBe(before.sides);
        expect(after.answers).toEqual(before.answers);
        expect(after.answers).toEqual(askEveryone(world, 's1', 's2',
            getGovt('g0'), 20_000));
    });
});
