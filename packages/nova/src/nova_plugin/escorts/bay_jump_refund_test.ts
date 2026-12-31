import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { isLeft } from 'fp-ts/lib/Either.js';
import { getSyntheticGameData, makeSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import {
    ControlledByComponent, CreditsComponent, CronStatesComponent,
    EscortCommandComponent, GameDateComponent,
} from '../player/index.js';
import {
    makeShip, OutfitsStateComponent, ShipComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity, loadEntityGameData } from '../spawn/index.js';
import { settleDateAdvance } from '../../spaceport/mission_session.js';
import { MissionUniverse } from '../../spaceport/mission_universe.js';
import {
    BayFighterComponent, refundFighterToBay,
} from './bay_plugin.js';

/**
 * ============================================================================
 * A bay whose fighters were ALL out still takes them back after a jump
 * ============================================================================
 *
 * Matthew, 2026-11-30 (pilots_debug/Cade_Connelly_bay_escorts_lost.plt):
 * "In the Sol system, launch all 6 sigma vipers and 2 auroran lightnings,
 * jump to Alphara, and then recall them. Bays are not refilled." Only the
 * Viper bay lost its rounds: its ammo outfit was at 0 with every fighter
 * out, the Lightning bay's at 1.
 *
 * The jump rebuilds the player's ship, and its date advance commits the
 * crons' working copy of the outfits back to the ship. That commit dropped
 * every zero-count entry, so the empty bay's ammo outfit left the ship
 * altogether, and a docking fighter's refund (which bumps an existing
 * entry) found nothing to credit. Two fixes, both pinned here:
 *
 *  - the commit keeps a zero-count entry the ship already had
 *    (mission_session.ts committedOutfits);
 *  - a launched fighter records the outfit its round came out of
 *    (BayFighter.ammoOutfit), and docking puts the round back there as a
 *    new entry when the carrier has none (refundFighterToBay), so any other
 *    path that loses the entry costs nothing either.
 *
 * Synthetic data: the Heron Warden mounts a Skiff Bay fed by the Wren
 * Skiff (fighter) outfit.
 */

const WARDEN = SYNTHETIC.ships.warden;
const SKIFF = SYNTHETIC.ships.skiff;
const SKIFF_BAY = SYNTHETIC.weapons.skiffBay;
const SKIFF_BAY_OUTFIT = SYNTHETIC.outfits.skiffBay;
const SKIFF_ROUND = SYNTHETIC.outfits.skiffFighter;
const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;

type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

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

describe('a bay fighter launched with its bay\'s last round', () => {
    let gameData: GameData;
    let world: World;
    let carrier: Entity;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'node', { npcs: false });
        carrier = makeShip(await gameData.data.Ship.get(WARDEN));
        carrier.components.set(MultiplayerData, { owner: 'p' });
        carrier.components.set(ControlledByComponent, { peerId: 'p' });
        carrier.components.set(OutfitsStateComponent, new Map([
            [SKIFF_BAY_OUTFIT, { count: 1 }],
            [SKIFF_ROUND, { count: 1 }],
        ]));
        await completeEntity(world, carrier);
        park(carrier, 0, 0);
        world.entities.set('player', carrier);
    });

    function skiffs(): [string, Entity][] {
        return [...world.entities].filter(([, entity]) =>
            entity.components.get(ShipComponent)?.id === SKIFF
            && entity.components.has(BayFighterComponent));
    }

    async function launch(): Promise<[string, Entity]> {
        const bay = carrier.components.get(WeaponsStateComponent)!
            .get(SKIFF_BAY)!;
        bay.firing = true;
        let launched: [string, Entity] | undefined;
        for (let i = 0; i < 5 * TICKS_PER_S && !launched; i++) {
            world.step();
            launched = skiffs()[0];
        }
        bay.firing = false;
        expect(launched).withContext('launched').toBeDefined();
        return launched!;
    }

    /** Orders `fighter` home from 360 px out and steps until it docks. */
    function dock(fighter: Entity) {
        const bayFighter = fighter.components.get(BayFighterComponent)!;
        delete bayFighter.launchBrake;
        delete bayFighter.launchCoast;
        park(fighter, 300, 200);
        fighter.components.set(EscortCommandComponent,
            { command: 'returnToBay' });
        for (let i = 0; i < 30 * TICKS_PER_S && skiffs().length > 0; i++) {
            world.step();
        }
    }

    it('records the outfit the round came out of', async () => {
        const [, fighter] = await launch();
        expect(fighter.components.get(BayFighterComponent)?.ammoOutfit)
            .toBe(SKIFF_ROUND);
        expect(carrier.components.get(OutfitsStateComponent)!
            .get(SKIFF_ROUND)?.count).toBe(0);
    });

    it('docks its round back even after the carrier lost the empty '
        + 'outfit entry', async () => {
            const [, fighter] = await launch();
            // What the jump's outfit commit used to do to the empty bay.
            carrier.components.get(OutfitsStateComponent)!
                .delete(SKIFF_ROUND);
            dock(fighter);
            expect(skiffs().length).withContext('docked').toBe(0);
            expect(carrier.components.get(OutfitsStateComponent)!
                .get(SKIFF_ROUND)?.count).toBe(1);
        });

    it('still docks for nothing when it records no outfit (state from '
        + 'an older peer) and the entry is gone', async () => {
            const [, fighter] = await launch();
            const { ammoOutfit: _, ...older } =
                fighter.components.get(BayFighterComponent)!;
            fighter.components.set(BayFighterComponent, older);
            carrier.components.get(OutfitsStateComponent)!
                .delete(SKIFF_ROUND);
            dock(fighter);
            expect(skiffs().length).withContext('docked').toBe(0);
            expect(carrier.components.get(OutfitsStateComponent)!
                .has(SKIFF_ROUND)).toBe(false);
        });

    it('credits nothing to a carrier that no longer mounts the bay, or for '
        + 'an outfit that does not feed it', async () => {
            const outfits = carrier.components.get(OutfitsStateComponent)!;
            outfits.delete(SKIFF_ROUND);
            // Not ammo for the Skiff Bay at all.
            expect(refundFighterToBay(carrier, SKIFF_BAY, gameData,
                SKIFF_BAY_OUTFIT)).toBe(false);
            expect(outfits.has(SKIFF_BAY_OUTFIT)).toBe(true);
            expect(outfits.get(SKIFF_BAY_OUTFIT)?.count).toBe(1);
            const weapons = carrier.components.get(WeaponsStateComponent)!;
            const mounted = weapons.get(SKIFF_BAY)!;
            weapons.set(SKIFF_BAY, { ...mounted, count: 0 });
            expect(refundFighterToBay(carrier, SKIFF_BAY, gameData,
                SKIFF_ROUND)).toBe(false);
            expect(outfits.has(SKIFF_ROUND)).toBe(false);
        });

    it('keeps the recorded outfit across the serializer, and stages it '
        + 'with the fighter', async () => {
            const [, fighter] = await launch();
            const serializer = world.resources.get(SerializerResource)!;
            const decoded = serializer.decode(serializer.encode(fighter));
            if (isLeft(decoded)) {
                fail('decode failed');
                return;
            }
            expect(decoded.right.components.get(BayFighterComponent)
                ?.ammoOutfit).toBe(SKIFF_ROUND);
            // A world that never saw the carrier's outfits still resolves
            // the recorded one once the fighter is staged (data of its own:
            // the shared set has everything cached by now).
            const fresh = makeSyntheticGameData();
            const other = await makeSystem(SYNTHETIC.systems.kestrel, fresh,
                'node', { npcs: false });
            await loadEntityGameData(other, decoded.right);
            expect(fresh.data.Outfit.getCached(SKIFF_ROUND)?.ammoFor)
                .toBe(SKIFF_BAY);
            // And the bay, whose MaxAmmo is the ceiling (#497): a miss
            // reads as none, for a carrier that has lost the bay since.
            expect(fresh.data.Weapon.getCached(SKIFF_BAY)?.maxAmmo)
                .toBe((await gameData.data.Weapon.get(SKIFF_BAY)).maxAmmo);
        });
});

describe('a jump\'s date advance', () => {
    it('keeps a zero-count outfit entry the ship had, and leaves the '
        + 'outfits alone when nothing changed', async () => {
        const gameData = await getSyntheticGameData();
        const universe = new MissionUniverse(gameData);
        await universe.load();
        const ship = makeShip(await gameData.data.Ship.get(WARDEN));
        ship.components.set(CreditsComponent, { credits: 1000 });
        ship.components.set(GameDateComponent,
            { day: 1, month: 1, year: 1177 });
        ship.components.set(CronStatesComponent, new Map());
        const outfits = new Map([
            [SKIFF_BAY_OUTFIT, { count: 1 }],
            [SKIFF_ROUND, { count: 0 }],
        ]);
        ship.components.set(OutfitsStateComponent, outfits);
        universe.crons = [];

        settleDateAdvance(ship, 1, universe, { contribute: 0n });

        // The very same component: nothing was rewritten (a rewrite also
        // re-derived the weapons and reset their reload clocks).
        expect(ship.components.get(OutfitsStateComponent)).toBe(outfits);
        expect(outfits.get(SKIFF_ROUND)?.count).toBe(0);
    });

    it('keeps it through a commit the crons did change', async () => {
        const gameData = await getSyntheticGameData();
        const universe = new MissionUniverse(gameData);
        await universe.load();
        const ship = makeShip(await gameData.data.Ship.get(WARDEN));
        ship.components.set(CreditsComponent, { credits: 1000 });
        ship.components.set(GameDateComponent,
            { day: 1, month: 1, year: 1177 });
        ship.components.set(CronStatesComponent, new Map());
        ship.components.set(OutfitsStateComponent, new Map([
            [SKIFF_BAY_OUTFIT, { count: 1 }],
            [SKIFF_ROUND, { count: 0 }],
        ]));
        const { getDefaultCronData } = await import('novadatainterface/cron_data');
        // Grants one fuel tank (G<local id>) on its first day.
        const fuelTank = Number(SYNTHETIC.outfits.fuelTank.split(':')[1]);
        universe.crons = [{
            ...getDefaultCronData(), id: 'nova:900', name: 'Grant',
            random: 100, onStart: `G${fuelTank}`,
        }];

        settleDateAdvance(ship, 1, universe, { contribute: 0n });

        const after = ship.components.get(OutfitsStateComponent)!;
        expect(after.get(SYNTHETIC.outfits.fuelTank)?.count).toBe(1);
        expect(after.get(SKIFF_ROUND)?.count).toBe(0);
        expect(after.get(SKIFF_BAY_OUTFIT)?.count).toBe(1);
    });
});
