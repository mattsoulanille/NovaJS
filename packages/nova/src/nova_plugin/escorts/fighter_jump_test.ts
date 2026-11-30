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
import { ControlledByComponent, PlayerEscortComponent } from '../player/index.js';
import {
    ArmorComponent, DisabledComponent, makeShip, OutfitsStateComponent,
    WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { JumpComponent } from '../travel/index.js';
import { BayFighterComponent, FighterDockedEvent } from './bay_plugin.js';
import {
    EscortJump, EscortJumpEvent, FightersDockedAtJump,
    FightersDockedAtJumpEvent,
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
 * Outfits Stand-Off Rocket Launcher) docks two frames after `j`, the bay
 * count back up, and the status line says "<hull>:  Don't leave without
 * us!" or "Wait for us!" ("me!" for one). Nothing is left behind.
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
    const lines: Array<{ data: FightersDockedAtJump, targets?: string[] }> = [];
    world.events.get(FightersDockedAtJumpEvent).subscribe(
        ({ data, entities }) => {
            lines.push({ data, targets: entities?.map(String) });
        });

    return {
        world, player, fighters, magazine, launch, beginPlayerJump, carried,
        docked, lines,
    };
}

/** Steps until the player has left (its departure), at most `max`. */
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
                expect(w.lines).toEqual([]);
                expect(w.magazine()).toBe(BAY_SIZE - 2);
            });
    }

    for (const fuel of [75, 0]) {
        it(`dock at once when the jump begins, refunding the bay, with `
            + `Fuel ${fuel}`, async () => {
            const w = await makeWorld(fuel);
            w.launch(2);
            expect(w.magazine()).toBe(BAY_SIZE - 2);
            const out = w.fighters();
            w.beginPlayerJump();
            w.world.step();
            // Gone on the jump's first tick, both rounds back in the bay.
            expect(w.fighters()).toEqual([]);
            expect(w.magazine()).toBe(BAY_SIZE);
            expect(w.docked.sort()).toEqual(out.sort());
            // One line, at the player: "<hull>:  Don't leave without us!".
            expect(w.lines).toEqual([{
                data: { shipId: FIGHTER_ID, count: 2 }, targets: [PLAYER],
            }]);
            stepThroughJump(w.world);
            // None rode the jump, none was left behind, one line only.
            expect(w.carried).toEqual([]);
            expect(w.lines.length).toBe(1);
            expect(w.magazine()).toBe(BAY_SIZE);
        });
    }

    it('says "me" for a single fighter (count 1)', async () => {
        const w = await makeWorld(0);
        w.launch(1);
        w.beginPlayerJump();
        w.world.step();
        expect(w.lines.map(line => line.data)).toEqual(
            [{ shipId: FIGHTER_ID, count: 1 }]);
        expect(w.magazine()).toBe(BAY_SIZE);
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
            expect(w.magazine()).toBe(BAY_SIZE - 1);
        });

    it('draws nothing from the PRNG', async () => {
        const w = await makeWorld(0);
        w.launch(2);
        const random = w.world.resources.get(RandomResource)!;
        const realNext = random.next.bind(random);
        let draws = 0;
        spyOn(random, 'next').and.callFake(() => {
            draws++;
            return realNext();
        });
        w.beginPlayerJump();
        w.world.step();
        expect(w.fighters()).toEqual([]);
        expect(draws).toBe(0);
    });
});
