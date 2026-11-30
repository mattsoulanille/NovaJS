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
import { ControlledByComponent, EscortCommandComponent } from '../player/index.js';
import {
    makeShip, OutfitsStateComponent, ShipComponent, ShipDataComponent,
    TargetComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import {
    BAY_DOCK_REACH_CAP, BayFighterComponent, bayDockReach, ReturnComponent,
} from './bay_plugin.js';

/**
 * ============================================================================
 * Where a returning bay fighter docks, and how soon its bay can launch again
 * ============================================================================
 *
 * Reference "Bay fighters out of ammo (bayammo)", backlog follow-up
 * (2026-11-30), measured on the original with the player's own carrier:
 *  - a returning Fed Anaconda vanished at max(|dx|, |dy|) = the carrier's
 *    sprite frame width from its centre (last frames: 24 px frame ~23;
 *    Fed Carrier, 128: ~127; Leviathan art, 144: ~141; Aurora Carrier art,
 *    184: ~148, the cap), not on contact;
 *  - the bay launched it again no sooner than its Reload after the dock
 *    (70 frames: ~2.17 s; Reload 150: 4.87-4.95 s), however long ago the
 *    last launch was.
 */

const FED_CARRIER = 'nova:143';
const ANACONDA = 'nova:145';
const ANACONDA_BAY = 'nova:150';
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

describe('bayDockReach', () => {
    it('is the carrier\'s sprite frame width up to the cap', () => {
        expect(bayDockReach(24)).toBe(24);
        expect(bayDockReach(128)).toBe(128);
        expect(bayDockReach(184)).toBe(BAY_DOCK_REACH_CAP);
        expect(bayDockReach(144)).toBe(144);
        expect(BAY_DOCK_REACH_CAP).toBeGreaterThan(140);
        expect(BAY_DOCK_REACH_CAP).toBeLessThan(150);
    });
});

describe('a returning bay fighter docks at reach, and the bay reloads from '
    + 'the dock (real data)', () => {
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

    function anacondas(): [string, Entity][] {
        return [...world.entities].filter(([, entity]) =>
            entity.components.get(ShipComponent)?.id === ANACONDA
            && entity.components.has(BayFighterComponent));
    }

    function bayRounds(carrier: Entity): number {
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

    it('a player\'s Fed Carrier takes its Anaconda back at max(|dx|, |dy|) '
        + '= 128, off the hull, and cannot launch it again for the bay\'s '
        + 'reload', async () => {
            await addShip('victim', FED_CARRIER, 2000, 2000, ship => {
                ship.components.set(GovtComponent, { id: PIRATES });
            });
            const carrier = await addShip('player', FED_CARRIER, 0, 0,
                ship => {
                    ship.components.set(ControlledByComponent,
                        { peerId: 'p' });
                    ship.components.set(TargetComponent,
                        { target: 'victim' });
                });
            expect(carrier.components.get(ShipDataComponent)
                ?.spriteFrameWidth).toBe(128);
            const bay = carrier.components.get(WeaponsStateComponent)!
                .get(ANACONDA_BAY)!;
            bay.firing = true;
            let launched: [string, Entity] | undefined;
            for (let i = 0; i < 10 * TICKS_PER_S && !launched; i++) {
                world.step();
                launched = anacondas()[0];
            }
            bay.firing = false;
            expect(launched).withContext('launched').toBeDefined();
            const [uuid, anaconda] = launched!;
            const rounds = bayRounds(carrier);

            // Far out on a diagonal, then home.
            const bayFighter = anaconda.components.get(BayFighterComponent)!;
            delete bayFighter.launchBrake;
            delete bayFighter.launchCoast;
            park(anaconda, 400, 250);
            anaconda.components.set(EscortCommandComponent,
                { command: 'returnToBay' });
            let lastBox = Infinity;
            let dockedAt: number | undefined;
            for (let i = 0; i < 30 * TICKS_PER_S; i++) {
                world.step();
                if (!world.entities.has(uuid)) {
                    dockedAt = i;
                    break;
                }
                expect(anaconda.components.has(ReturnComponent)).toBeTrue();
                const p = anaconda.components.get(MovementStateComponent)!
                    .position;
                lastBox = Math.max(Math.abs(p.x), Math.abs(p.y));
                // Never inside the reach while still out.
                expect(lastBox).toBeGreaterThanOrEqual(128);
            }
            expect(dockedAt).withContext('docked').toBeDefined();
            // It docked the tick it crossed the reach: well off a Fed
            // Carrier's hull (contact came at 66-74 px).
            expect(lastBox).toBeLessThan(128 + 10);
            expect(bayRounds(carrier)).toBe(rounds + 1);

            // Fire held from the dock on: no launch for the reload (70
            // frames of the original's 30 fps: 2,333 ms), then one.
            bay.firing = true;
            let relaunchedAfter: number | undefined;
            for (let i = 1; i <= 5 * TICKS_PER_S; i++) {
                world.step();
                if (anacondas().length > 0) {
                    relaunchedAfter = i;
                    break;
                }
            }
            expect(relaunchedAfter).withContext('relaunched').toBeDefined();
            const ms = relaunchedAfter! * SIMULATION_STEP_MS;
            expect(ms).toBeGreaterThanOrEqual(2333 - SIMULATION_STEP_MS);
            expect(ms).toBeLessThanOrEqual(2333 + 2 * SIMULATION_STEP_MS);
        }, 120_000);
});
