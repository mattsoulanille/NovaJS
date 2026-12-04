import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { World } from 'nova_ecs/world';
import { getIntegrationGameData } from '../../communication/simulation_test_fixture.js';
import { GovtComponent } from '../core/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { NpcComponent } from '../npc/index.js';
import { ControlledByComponent, EscortCommandComponent } from '../player/index.js';
import {
    ArmorComponent, makeShip, OutfitsStateComponent, ShieldComponent,
    ShipComponent, TargetComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { BayFighterComponent, ReturnComponent } from './bay_plugin.js';

/**
 * ============================================================================
 * Bay fighters out of ammo fly home, dock and come back out full (real data)
 * ============================================================================
 *
 * Matthew (2026-11-29): "They should run back to the parent ship and dock to
 * refill. An easy one to see is the fed carrier's anaconda." The stock Fed
 * Anaconda (shïp nova:145, Flags2 0x0080) carries two Light Blasters AND two
 * IR Missile launchers with 6 IR missiles (oütf nova:135); the Fed Viper
 * (nova:144) carries only blasters. Reference "Bay fighters out of ammo
 * (bayammo)" in docs/reference_experiments.md.
 */

const FED_CARRIER = 'nova:143';
const ANACONDA = 'nova:145';
const VIPER = 'nova:144';
const ANACONDA_BAY = 'nova:150';
const IR_MISSILE = 'nova:135';
const FEDERATION = 'nova:128';
/** Any stock govt the Federation fights: the victim's flag. */
const PIRATES = 'nova:136';
const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;

type GameData = Awaited<ReturnType<typeof getIntegrationGameData>>;

function park(entity: Entity, x: number, y: number) {
    entity.components.set(MovementStateComponent, {
        accelerating: 0,
        position: new Position(x, y),
        rotation: new Angle(0),
        turnBack: false,
        turning: 0,
        velocity: new Vector(0, 0),
    });
}

function missiles(entity: Entity): number | undefined {
    return entity.components.get(OutfitsStateComponent)?.get(IR_MISSILE)
        ?.count;
}

describe('bay fighters out of ammo (real data)', () => {
    let gameData: GameData;
    let world: World;

    beforeEach(async () => {
        gameData = await getIntegrationGameData();
        world = await makeSystem('nova:226', gameData, undefined,
            { npcs: false });
    });

    async function addShip(uuid: string, shipId: string, x: number,
        y: number, setup: (ship: Entity) => void = () => { }) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
        setup(ship);
        await completeEntity(world, ship);
        park(ship, x, y);
        world.entities.set(uuid, ship);
        return ship;
    }

    /** One tick, the victim kept at full health (it must outlast the
     * watch: the carrier's whole wing fights it). */
    function step() {
        world.step();
        const victim = world.entities.get('victim');
        for (const stat of [victim?.components.get(ArmorComponent),
            victim?.components.get(ShieldComponent)]) {
            if (stat) {
                stat.current = stat.max;
            }
        }
    }

    function wingsOf(ship: string): [string, Entity][] {
        return [...world.entities].filter(([, entity]) =>
            entity.components.get(ShipComponent)?.id === ship
            && entity.components.has(BayFighterComponent));
    }

    function anacondaMagazine(carrier: Entity): number {
        let total = 0;
        for (const [id, outfit] of carrier.components
            .get(OutfitsStateComponent) ?? []) {
            if (gameData.data.Outfit.getCached(id)?.ammoFor
                === ANACONDA_BAY) {
                total += outfit.count;
            }
        }
        return total;
    }

    /** A parked victim of a govt the Federation fights, tough enough to
     * outlast the watch (a stock Fed Carrier hull). */
    async function addVictim() {
        return addShip('victim', FED_CARRIER, 700, 0, ship => {
            ship.components.set(GovtComponent, { id: PIRATES });
        });
    }

    it('an NPC Fed Carrier\'s Anaconda fires its 6 IR missiles, flies home, '
        + 'docks, and is relaunched with 6', async () => {
            await addVictim();
            const carrier = await addShip('carrier', FED_CARRIER, 0, 0,
                ship => {
                    ship.components.set(NpcComponent,
                        { aiType: 3, aggressor: 'victim' });
                    ship.components.set(GovtComponent, { id: FEDERATION });
                    ship.components.set(TargetComponent,
                        { target: 'victim' });
                });

            // The first Anaconda out.
            let first: [string, Entity] | undefined;
            for (let i = 0; i < 30 * TICKS_PER_S && !first; i++) {
                step();
                first = wingsOf(ANACONDA)[0];
            }
            expect(first).withContext('an Anaconda launched').toBeDefined();
            const [uuid, anaconda] = first!;
            // Stocked at launch (it may already have loosed one by now).
            expect(missiles(anaconda)).toBeGreaterThanOrEqual(5);

            // It fights (an attack order on the victim) and spends its
            // missiles; the moment the last is gone it is ordered home.
            let dryAt: number | undefined;
            let recalledAt: number | undefined;
            let dockedAt: number | undefined;
            let magazineBeforeDock = 0;
            for (let i = 0; i < 90 * TICKS_PER_S && dockedAt === undefined;
                i++) {
                step();
                if (!world.entities.has(uuid)) {
                    dockedAt = i;
                    break;
                }
                magazineBeforeDock = anacondaMagazine(carrier);
                if (dryAt === undefined && missiles(anaconda) === 0) {
                    dryAt = i;
                }
                if (recalledAt === undefined
                    && anaconda.components.has(ReturnComponent)) {
                    recalledAt = i;
                }
            }
            expect(dryAt).withContext('spent its missiles').toBeDefined();
            expect(recalledAt).withContext('ordered home').toBeDefined();
            // Home on the tick after the last missile left, not before.
            expect(recalledAt! - dryAt!).toBeLessThanOrEqual(2);
            expect(recalledAt!).toBeGreaterThanOrEqual(dryAt!);
            expect(dockedAt).withContext('docked').toBeDefined();
            // Docking refunded its round.
            expect(anacondaMagazine(carrier)).toBe(magazineBeforeDock + 1);

            // Still fighting, the carrier puts it back out with a full
            // magazine.
            const seen = new Set(wingsOf(ANACONDA).map(([other]) => other));
            let relaunched: Entity | undefined;
            for (let i = 0; i < 30 * TICKS_PER_S && !relaunched; i++) {
                step();
                relaunched = wingsOf(ANACONDA).find(([other]) =>
                    !seen.has(other) && other !== uuid)?.[1];
            }
            expect(relaunched).withContext('relaunched').toBeDefined();
            // Inserted fully formed (bay_plugin's deriveEntityComponents):
            // its stock 6, before it has had a tick to fire.
            expect(missiles(relaunched!)).toBe(6);
        }, 120_000);

    it('a Fed Viper (blasters only) is never sent home for ammo',
        async () => {
            await addVictim();
            await addShip('carrier', FED_CARRIER, 0, 0, ship => {
                ship.components.set(NpcComponent,
                    { aiType: 3, aggressor: 'victim' });
                ship.components.set(GovtComponent, { id: FEDERATION });
                ship.components.set(TargetComponent, { target: 'victim' });
            });
            // Every Viper launched over the watch, not only the ones still
            // out at its end: their attack runs take them through the
            // victim's point-defense turret (the stock Fed Carrier's Quad
            // Light Blaster Turret), which can shoot one down.
            const seen = new Set<string>();
            for (let i = 0; i < 40 * TICKS_PER_S; i++) {
                step();
                for (const [uuid, viper] of wingsOf(VIPER)) {
                    seen.add(uuid);
                    expect(viper.components.get(EscortCommandComponent)
                        ?.command).not.toBe('returnToBay');
                }
            }
            expect(seen.size).toBeGreaterThan(1);
        }, 120_000);

    it('the player\'s own Anaconda goes home when dry, and an attack order '
        + 'does not turn it back', async () => {
            await addVictim();
            const carrier = await addShip('player', FED_CARRIER, 0, 0,
                ship => {
                    ship.components.set(ControlledByComponent,
                        { peerId: 'p' });
                    ship.components.set(TargetComponent,
                        { target: 'victim' });
                });
            const bay = carrier.components.get(WeaponsStateComponent)!
                .get(ANACONDA_BAY)!;
            bay.firing = true;
            let launched: [string, Entity] | undefined;
            for (let i = 0; i < 10 * TICKS_PER_S && !launched; i++) {
                step();
                launched = wingsOf(ANACONDA)[0];
            }
            bay.firing = false;
            expect(launched).withContext('launched').toBeDefined();
            const [anacondaUuid, anaconda] = launched!;
            // Well clear of the carrier, so it cannot dock in the ticks
            // below (a dock deletes it).
            const bayFighter = anaconda.components.get(BayFighterComponent)!;
            delete bayFighter.launchBrake;
            delete bayFighter.launchCoast;
            park(anaconda, 1500, 1500);
            step();
            anaconda.components.set(EscortCommandComponent,
                { command: 'attack', target: 'victim' });
            step();
            expect(anaconda.components.has(ReturnComponent)).toBeFalse();

            // Dry: home it goes.
            anaconda.components.get(OutfitsStateComponent)!
                .get(IR_MISSILE)!.count = 0;
            step();
            expect(anaconda.components.get(EscortCommandComponent))
                .toEqual({ command: 'returnToBay' });
            step();
            expect(anaconda.components.has(ReturnComponent)).toBeTrue();

            // The player's `f` again: it stays on its way home.
            anaconda.components.set(EscortCommandComponent,
                { command: 'attack', target: 'victim' });
            step();
            expect(anaconda.components.get(EscortCommandComponent))
                .toEqual({ command: 'returnToBay' });
            expect(anaconda.components.has(ReturnComponent)).toBeTrue();
            expect(world.entities.has(anacondaUuid))
                .withContext('still on its way').toBeTrue();
        }, 120_000);
});
