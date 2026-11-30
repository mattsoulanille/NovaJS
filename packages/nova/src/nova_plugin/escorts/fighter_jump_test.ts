import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { getDefaultBayWeaponData } from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { makeSystem } from '../make_system.js';
import {
    ControlledByComponent, EscortCommandComponent, PlayerEscortComponent,
} from '../player/index.js';
import {
    ArmorComponent, DisabledComponent, makeShip, OutfitsStateComponent,
    WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { JumpComponent } from '../travel/index.js';
import { BayFighterComponent, FighterDockedEvent } from './bay_plugin.js';
import {
    EscortJump, EscortJumpEvent, FightersAbandoned, FightersAbandonedEvent,
    FightersRecalledAtJump, FightersRecalledAtJumpEvent,
} from './player_escort_plugin.js';

/**
 * ============================================================================
 * The player's launched bay fighters across a hyperjump
 * ============================================================================
 *
 * Reference "Fighters across a jump (fighterjump)": launched fighters whose
 * hull holds at least one jump's fuel (shïp Fuel 300 and 100) follow the
 * carrier through the jump and stay launched (the bay count unchanged); a
 * hull with less (Fuel 75, the Star Wars TIE fighter; Fuel 0, the Extra
 * Outfits Stand-Off Rocket Launcher) is called home at `j` ("<hull>:  Don't
 * leave without us!" or "Wait for us!", "me!" for one) and docks, the bay
 * count back up; one too far to make it before the carrier leaves is
 * abandoned, uncredited ("(Two fighters abandoned)" on the arrival line).
 *
 * The player's jump is SET rather than keyed, as in escort_warp_out_test:
 * that is exactly what beginJump writes, and the only way to run it in a
 * one-system MockGameData world.
 */

const PEER = 'test peer';
const PLAYER = 'player';
const CARRIER_ID = 'test:carrier';
const FIGHTER_ID = 'test:fighter';
const BAY_ID = 'test:bay';
const BAY_OUTFIT_ID = 'test:bayOutfit';
const AMMO_ID = 'test:ammo';
const BAY_SIZE = 4;

async function makeWorld(fighterFuel: number) {
    const gameData = new MockGameData();
    const base = getDefaultShipData();
    gameData.data.Ship.map.set(FIGHTER_ID, {
        ...base, id: FIGHTER_ID, name: 'Test Fighter',
        physics: { ...base.physics, energy: fighterFuel },
    });
    gameData.data.Ship.map.set(CARRIER_ID, {
        ...base, id: CARRIER_ID,
        outfits: { [BAY_OUTFIT_ID]: 1, [AMMO_ID]: BAY_SIZE },
    });
    gameData.data.Weapon.map.set(BAY_ID, {
        ...getDefaultBayWeaponData(), id: BAY_ID, shipID: FIGHTER_ID,
        maxAmmo: BAY_SIZE, reload: 1, ammoType: ['weapon', BAY_ID],
    });
    gameData.data.Outfit.map.set(BAY_OUTFIT_ID, {
        ...getDefaultOutfitData(), id: BAY_OUTFIT_ID,
        weapons: { [BAY_ID]: 1 },
    });
    gameData.data.Outfit.map.set(AMMO_ID, {
        ...getDefaultOutfitData(), id: AMMO_ID, ammoFor: BAY_ID,
    });

    const world = await makeSystem('test:system', gameData, undefined,
        { npcs: false });
    const player = makeShip(gameData.data.Ship.map.get(CARRIER_ID)!);
    player.components.set(MovementStateComponent, {
        accelerating: 0, position: new Position(0, 0),
        rotation: new Angle(0), turnBack: false, turning: 0,
        velocity: new Vector(0, 0),
    });
    player.components.set(ControlledByComponent, { peerId: PEER });
    await completeEntity(world, player);
    world.entities.set(PLAYER, player);
    world.step();

    const fighters = () => [...world.entities].filter(([, entity]) =>
        entity.components.has(BayFighterComponent)).map(([uuid]) => uuid);
    const magazine = () =>
        player.components.get(OutfitsStateComponent)?.get(AMMO_ID)?.count;

    /** Fires the bay until `count` fighters are out. */
    function launch(count: number) {
        const weapon = player.components.get(WeaponsStateComponent)
            ?.get(BAY_ID);
        expect(weapon).withContext('the bay is mounted').toBeDefined();
        for (let i = 0; i < 600 && fighters().length < count; i++) {
            weapon!.firing = true;
            world.step();
        }
        weapon!.firing = false;
        expect(fighters().length).withContext('fighters out').toBe(count);
        // Let them settle and be marked as the player's escorts.
        for (let i = 0; i < 30; i++) {
            world.step();
        }
    }

    /** Holds every fighter (`v`) `distance` px off the player (well inside
     * the system: positions wrap). */
    function holdFar(distance: number) {
        for (const uuid of fighters()) {
            const fighter = world.entities.get(uuid)!;
            fighter.components.set(EscortCommandComponent,
                { command: 'holdPosition' });
            const movement = fighter.components.get(MovementStateComponent)!;
            fighter.components.set(MovementStateComponent, {
                ...movement, position: new Position(-distance, 0),
                velocity: new Vector(0, 0),
            });
        }
        world.step();
    }

    function beginPlayerJump() {
        player.components.set(JumpComponent, {
            to: 'test:destination', stage: 'stopping', direction: 0,
        });
    }

    const carried: EscortJump[] = [];
    world.events.get(EscortJumpEvent).subscribe(({ data }) => {
        carried.push(data);
    });
    const docked: string[] = [];
    world.events.get(FighterDockedEvent).subscribe(({ entities }) => {
        docked.push(...(entities ?? []).map(String));
    });
    const recalled: Array<{ data: FightersRecalledAtJump,
        targets?: string[] }> = [];
    world.events.get(FightersRecalledAtJumpEvent).subscribe(
        ({ data, entities }) => {
            recalled.push({ data, targets: entities?.map(String) });
        });
    const abandoned: Array<{ data: FightersAbandoned,
        targets?: string[] }> = [];
    world.events.get(FightersAbandonedEvent).subscribe(
        ({ data, entities }) => {
            abandoned.push({ data, targets: entities?.map(String) });
        });

    return {
        world, player, fighters, magazine, launch, holdFar, beginPlayerJump,
        carried, docked, recalled, abandoned,
    };
}

/** Steps until the player has left (its departure). */
function stepThroughJump(world: Awaited<ReturnType<typeof makeWorld>>['world']) {
    for (let i = 0; i < 2000 && world.entities.has(PLAYER); i++) {
        world.step();
    }
    expect(world.entities.has(PLAYER)).withContext('the player left')
        .toBeFalse();
}

describe('bay fighters across a jump', () => {
    for (const fuel of [300, 100]) {
        it(`follow the carrier, still launched, with Fuel ${fuel}`,
            async () => {
                const w = await makeWorld(fuel);
                w.launch(2);
                expect(w.magazine()).toBe(BAY_SIZE - 2);
                const out = w.fighters();
                w.beginPlayerJump();
                stepThroughJump(w.world);
                // Both rode the jump; nothing docked, no round came back.
                expect(w.carried.map(c => c.uuid).sort()).toEqual(out.sort());
                expect(w.docked).toEqual([]);
                expect(w.recalled).toEqual([]);
                expect(w.abandoned).toEqual([]);
                expect(w.magazine()).toBe(BAY_SIZE - 2);
            });
    }

    for (const fuel of [75, 0]) {
        it(`are called home at the jump and dock, refunding the bay, with `
            + `Fuel ${fuel}`, async () => {
            const w = await makeWorld(fuel);
            w.launch(2);
            expect(w.magazine()).toBe(BAY_SIZE - 2);
            const out = w.fighters();
            w.beginPlayerJump();
            w.world.step();
            // Called home on the jump's first tick, with one line at the
            // player: "<hull>:  Don't leave without us!".
            expect(w.recalled).toEqual([{
                data: { shipId: FIGHTER_ID, count: 2 }, targets: [PLAYER],
            }]);
            for (const uuid of out) {
                expect(w.world.entities.get(uuid)?.components
                    .get(EscortCommandComponent)?.command)
                    .toBe('returnToBay');
            }
            stepThroughJump(w.world);
            // Both docked before the player left; both rounds are back.
            expect(w.docked.sort()).toEqual(out.sort());
            expect(w.magazine()).toBe(BAY_SIZE);
            // None rode the jump, none was abandoned, one line only.
            expect(w.carried).toEqual([]);
            expect(w.abandoned).toEqual([]);
            expect(w.recalled.length).toBe(1);
        });
    }

    it('says "me" for a single fighter (count 1)', async () => {
        const w = await makeWorld(0);
        w.launch(1);
        w.beginPlayerJump();
        w.world.step();
        expect(w.recalled.map(line => line.data)).toEqual(
            [{ shipId: FIGHTER_ID, count: 1 }]);
    });

    it('abandons, uncredited, fighters too far to make it home in time',
        async () => {
            const w = await makeWorld(0);
            w.launch(2);
            const out = w.fighters();
            w.holdFar(3_000);
            w.beginPlayerJump();
            stepThroughJump(w.world);
            // Called home, never got there: deleted at the departure with
            // no credit, and the arrival line's count.
            expect(w.recalled.map(line => line.data.count)).toEqual([2]);
            expect(w.abandoned).toEqual([{
                data: { player: PLAYER, count: 2 }, targets: out.sort(),
            }]);
            for (const uuid of out) {
                expect(w.world.entities.has(uuid)).toBeFalse();
            }
            expect(w.docked).toEqual([]);
            expect(w.carried).toEqual([]);
            expect(w.magazine()).toBe(BAY_SIZE - 2);
        });

    it('does not abandon fighters that can jump, however far they are',
        async () => {
            const w = await makeWorld(300);
            w.launch(2);
            const out = w.fighters();
            w.holdFar(3_000);
            w.beginPlayerJump();
            stepThroughJump(w.world);
            expect(w.carried.map(c => c.uuid).sort()).toEqual(out.sort());
            expect(w.abandoned).toEqual([]);
            expect(w.magazine()).toBe(BAY_SIZE - 2);
        });

    it('leaves a DISABLED fighter that cannot jump where it is, still owned',
        async () => {
            const w = await makeWorld(0);
            w.launch(1);
            const [uuid] = w.fighters();
            const fighter = w.world.entities.get(uuid)!;
            const armor = fighter.components.get(ArmorComponent)!;
            armor.current = 0.05 * armor.max;
            armor.recharge = 0;
            fighter.components.set(DisabledComponent, { repairAt: null });
            w.beginPlayerJump();
            stepThroughJump(w.world);
            expect(w.world.entities.has(uuid)).toBeTrue();
            expect(fighter.components.get(PlayerEscortComponent)?.player)
                .toEqual(PLAYER);
            expect(w.carried).toEqual([]);
            expect(w.docked).toEqual([]);
            expect(w.recalled).toEqual([]);
            expect(w.abandoned).toEqual([]);
            expect(w.magazine()).toBe(BAY_SIZE - 1);
        });

    it('draws nothing from the PRNG', async () => {
        const w = await makeWorld(0);
        w.launch(2);
        w.holdFar(3_000);
        const random = w.world.resources.get(RandomResource)!;
        const realNext = random.next.bind(random);
        let draws = 0;
        spyOn(random, 'next').and.callFake(() => {
            draws++;
            return realNext();
        });
        w.beginPlayerJump();
        stepThroughJump(w.world);
        expect(w.abandoned.length).toBe(1);
        expect(draws).toBe(0);
    });
});
