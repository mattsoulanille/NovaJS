import 'jasmine';
import { armTestHull } from '../../test_support/armed_hull_fixture.js';
import { getDefaultGovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { WeaponDamage } from 'novadatainterface/weapon_data';
import { Position } from 'nova_ecs/datatypes/position';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { GovtComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import {
    ControlledByComponent, MissionShipComponent,
} from '../player/index.js';
import {
    DamagedEvent, makeShip, SourceComponent, TargetComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import { CloakActiveComponent } from '../ship/index.js';
import { NpcComponent } from './npc_component.js';

/**
 * Who a warship that is hostile to the player fights while a THIRD ship is
 * fighting it.
 *
 * Playtest (Matthew, 2026-12-21): "A fed destroyer that was hostile to me
 * due to a bountyhunter mission was then attacked by an auroran cruiser. It
 * became hostile to the cruiser, but if I went closer to it than the
 * cruiser, it would focus on me instead, even though I wasn't attacking it
 * yet."
 *
 * The original does neither of those: reference "An NPC hostile to the
 * player while another ship fights it (npctarget)" (2026-12-21). An
 * anchored AI 3 hostile to the player (mïsn ShipBehav 0, or its govt's
 * "always attacks the player") never fired at the enemy pounding it while
 * the player was in the system and visible, near or far, firing or not;
 * cloaked, it fought that enemy, and it dropped it for good the moment he
 * decloaked 1,800 px off. NovaJS took the NEAREST of its hostiles, its
 * attacker and its sworn foe at every think (npc_decision.ts), so it went
 * for whichever was closer. Now a player it counts as an enemy comes
 * first (npc_targeting.ts's playerFirst).
 */

const HULL = 'test:anchored';
const US = 'test:fed';
const THEM = 'test:auroran';
const RAIDERS = 'test:raiders';

const SHOT: WeaponDamage = {
    shield: 1, armor: 1, ionization: 0, ionizationColor: 0xffffff,
    passThroughShield: 0, knockback: 0,
};

/**
 * The subject S (an AI 3 warship of `US`) at the origin, its enemy T (of
 * `THEM`, which `US` counts as an enemy and the other way round) 400 px
 * off, and the player 1,800 px off: the reference's rig. Every hull is
 * anchored (Speed 0), so the distances are the spec's. `sworn`: S is a
 * mïsn ShipBehav 0 special ship of the player's (swornFoeOf); `neutral`:
 * S is of `US`, neutral to the player; else S's govt is `RAIDERS`, which
 * always attacks the player and counts `THEM` as an enemy.
 */
async function arena({ sworn, neutral = false }:
    { sworn: boolean, neutral?: boolean }) {
    const gameData = new MockGameData();
    const base = getDefaultShipData();
    gameData.data.Ship.map.set(HULL, armTestHull(gameData, {
        ...base, id: HULL, strength: 50,
        physics: {
            ...base.physics, speed: 0, acceleration: 0,
            shield: 30000, shieldRecharge: 0, armor: 30000, armorRecharge: 0,
        },
    }));
    const govt = getDefaultGovtData();
    gameData.data.Govt.map.set(US, {
        ...govt, id: US, classes: [1], enemies: [2], maxOdds: 1000,
    });
    gameData.data.Govt.map.set(THEM, {
        ...govt, id: THEM, classes: [2], enemies: [1], maxOdds: 1000,
    });
    gameData.data.Govt.map.set(RAIDERS, {
        ...govt, id: RAIDERS, classes: [1], enemies: [2], maxOdds: 1000,
        flags: { ...govt.flags, alwaysAttacksPlayer: true },
    });
    const world = await makeSystem('test:system', gameData, undefined,
        { npcs: false });

    async function addShip(uuid: string, x: number, y: number,
        configure: (entity: Entity) => void) {
        const ship = makeShip(gameData.data.Ship.map.get(HULL)!);
        ship.components.set(MovementStateComponent, {
            ...ship.components.get(MovementStateComponent)!,
            position: new Position(x, y),
        });
        configure(ship);
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
        return ship;
    }
    await addShip('player', -1800, 0, ship => {
        ship.components.set(ControlledByComponent, { peerId: 'peer' });
        ship.components.set(LegalRecordsComponent, new Map());
    });
    await addShip('subject', 0, 0, ship => {
        ship.components.set(GovtComponent,
            { id: sworn || neutral ? US : RAIDERS });
        ship.components.set(NpcComponent, { aiType: 3 });
        if (sworn) {
            ship.components.set(MissionShipComponent, {
                mission: 'test:bounty', owner: 'player', attacksOwner: true,
                untethered: true,
            });
        }
    });
    await addShip('enemy', 0, 400, ship => {
        ship.components.set(GovtComponent, { id: THEM });
        ship.components.set(TargetComponent, { target: 'subject' });
    });
    world.entities.set('enemyShot',
        new Entity('enemyShot').addComponent(SourceComponent, 'enemy'));
    world.entities.set('playerShot',
        new Entity('playerShot').addComponent(SourceComponent, 'player'));
    world.step();
    return world;
}

function hitBy(world: World, shooter: 'enemy' | 'player') {
    world.emit(DamagedEvent, {
        damage: SHOT, damager: shooter === 'enemy' ? 'enemyShot' : 'playerShot',
    }, ['subject']);
}

/** Runs `ms` of sim time, the enemy hitting S every half second. */
function fight(world: World, ms: number,
    { playerFires = false }: { playerFires?: boolean } = {}) {
    const time = () => world.resources.get(TimeResource)!.time;
    const until = time() + ms;
    let nextHit = time();
    while (time() < until) {
        if (time() >= nextHit) {
            hitBy(world, 'enemy');
            if (playerFires) {
                hitBy(world, 'player');
            }
            nextHit += 500;
        }
        world.step();
    }
}

function movePlayer(world: World, x: number, y: number) {
    const player = world.entities.get('player')!;
    player.components.set(MovementStateComponent, {
        ...player.components.get(MovementStateComponent)!,
        position: new Position(x, y),
    });
}

function targetOf(world: World) {
    return world.entities.get('subject')!.components.get(TargetComponent)
        ?.target;
}

describe('a warship hostile to the player while a third ship fights it '
    + '(reference npctarget)', () => {
    for (const sworn of [true, false]) {
        const kind = sworn ? 'a mïsn ShipBehav 0 ship'
            : 'an always-hostile one';
        // mh / oh runs: the attacker's shield stayed at 100% for the whole
        // 4-5 minutes while the subject shot only the player.
        it(`${kind} goes for the player, not its attacker, with the player `
            + '1,800 px off', async () => {
                const world = await arena({ sworn });
                fight(world, 3000);
                expect(targetOf(world)).toBe('player');
            });

        it(`${kind} stays on the player as he comes nearer, fires and `
            + 'leaves', async () => {
                const world = await arena({ sworn });
                fight(world, 3000);
                movePlayer(world, -250, 0);
                fight(world, 5000);
                expect(targetOf(world)).toBe('player');
                fight(world, 5000, { playerFires: true });
                expect(targetOf(world)).toBe('player');
                movePlayer(world, -950, 0);
                fight(world, 5000);
                expect(targetOf(world)).toBe('player');
            });

        // mhc / ohc runs: cloaked, the subject fought the attacker (97% ->
        // 76% in 45 s); decloaked 1,800 px off, it never hit it again.
        it(`${kind} fights its attacker while the player is cloaked, and `
            + 'drops it the moment he decloaks far off', async () => {
                const world = await arena({ sworn });
                const player = world.entities.get('player')!;
                player.components.set(CloakActiveComponent, { active: true });
                fight(world, 3000);
                expect(targetOf(world)).toBe('enemy');
                player.components.set(CloakActiveComponent, { active: false });
                fight(world, 1000);
                expect(targetOf(world)).toBe('player');
            });
    }

    // nn run: the same subject NEUTRAL to the player fought the attacker
    // with the player 250 px off.
    it('a warship neutral to the player keeps fighting its attacker with '
        + 'the player nearer (the control)', async () => {
            const world = await arena({ sworn: false, neutral: true });
            fight(world, 3000);
            movePlayer(world, -250, 0);
            fight(world, 5000);
            expect(targetOf(world)).toBe('enemy');
        });
});
