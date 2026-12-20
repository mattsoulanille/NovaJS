import 'jasmine';
import { Angle, Vector } from 'nova_ecs/datatypes/vector';
import { Position } from 'nova_ecs/datatypes/position';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import {
    restoreWorld, snapshotWorld, SnapshotPoliciesResource,
} from 'nova_ecs/plugins/snapshot_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { DUDE_BOOTY } from 'novadatainterface/dude_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    getIntegrationGameData, getSyntheticGameData, makeSimulationBridgeHarness,
} from '../../communication/simulation_test_fixture.js';
import {
    applySimulationInputs, SimulationInput,
} from '../../communication/simulation_input.js';
import { grantedOutfitsMessage } from '../../display/status_bar_content.js';
import {
    deriveEntityComponents, GovtComponent, IdFactory, staleDerivedComponents,
} from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { NpcComponent } from '../npc/index.js';
import {
    ControlledByComponent, CreditsComponent, PlayerEscortComponent,
    ShipControlEvent, ShipControlStateComponent,
} from '../player/index.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import {
    ArmorComponent, BoardedComponent, BoardingComponent, Booty, BootyComponent,
    CargoComponent, CloakComponent, creditBooty, DisabledComponent, FuelComponent, makeShip,
    OutfitsStateComponent, ShieldComponent, ShipComponent, ShipDataComponent,
    ShipPhysicsComponent, TargetComponent,
} from '../ship/index.js';
import {
    buildPersSpawnTable, completeEntity, PersComponent, spawnListedPersons,
} from '../spawn/index.js';
import { BoardGrantEvent, BoardingBlockedEvent } from './boarding_plugin.js';

const BOARDER = 'boarder';
const TARGET = 'target';

/**
 * #305: what a boarded ship yields comes from its data. A düde ship gives
 * its düde's booty (Flags 0x0001-0x0040), a person their Credits and
 * their GrantClass items. On the synthetic scenario: two Wren Skiffs in
 * Thessaly Reach (no traffic), the hulk stamped as the spawn would stamp
 * it; and Cinder Ring's Ansel Rook for the spawn path itself.
 */
describe('booty on a boarded ship (#305)', () => {
    async function bootyWorld(booty: Booty | undefined,
        { price = 20_000, carried = [] as [string, number][] } = {}) {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        const shipData = (await gameData.data.Ship.get(SYNTHETIC.ships.skiff))!;
        const at = (x: number) => ({
            position: new Position(x, 0), velocity: new Vector(0, 0),
            rotation: new Angle(0), turning: 0, turnBack: false,
            accelerating: 0,
        });
        const boarder = makeShip(shipData);
        boarder.components.set(MovementStateComponent, at(0));
        boarder.components.set(CreditsComponent, { credits: 0 });
        boarder.components.set(LegalRecordsComponent, new Map());
        const target = makeShip(shipData);
        target.components.set(MovementStateComponent, at(5));
        target.components.set(GovtComponent, { id: SYNTHETIC.govts.meridian });
        if (booty) {
            target.components.set(BootyComponent, booty);
        }
        await completeEntity(world, boarder);
        await completeEntity(world, target);
        world.entities.set(BOARDER, boarder);
        world.entities.set(TARGET, target);
        world.step();
        boarder.components.set(ShipDataComponent,
            { ...boarder.components.get(ShipDataComponent)!, crew: 200 });
        target.components.set(ShipDataComponent,
            { ...target.components.get(ShipDataComponent)!, crew: 4, price });
        target.components.set(CargoComponent, new Map(carried));
        boarder.components.get(TargetComponent)!.target = TARGET;
        disable(target);
        world.step();
        expect(target.components.has(DisabledComponent)).toBeTrue();
        return { world, boarder, target, gameData };
    }

    function disable(ship: Entity) {
        const armor = ship.components.get(ArmorComponent)!;
        armor.current = 0.33 * armor.max;
        const shield = ship.components.get(ShieldComponent);
        if (shield) {
            shield.current = 0;
        }
    }

    function press(world: World, uuid: string, action: string) {
        world.entities.get(uuid)!.components.set(ShipControlStateComponent,
            new Map([[action, 'start']]) as any);
        world.emit(ShipControlEvent, undefined, [uuid]);
        world.step();
    }

    /** Pins the board's one seeded draw (and every later one). */
    function pinRoll(world: World, roll: number) {
        const random = new Random();
        let draws = 0;
        random.next = () => { draws++; return roll; };
        world.resources.set(RandomResource, random);
        return () => draws;
    }

    function listen<T>(world: World, event: any): T[] {
        const seen: T[] = [];
        world.addSystem(new System({
            name: `Listen${seen.length}${Math.random()}`,
            events: [event], args: [event] as const,
            step(data: T) { seen.push(data); },
        }));
        return seen;
    }

    const cargoOf = (ship: Entity) =>
        [...ship.components.get(CargoComponent) ?? []];

    describe('a düde ship', () => {
        it('of booty 0 opens the ordinary plunder session with no money '
            + 'and no cargo; it is NOT "repelled" (reference wave 24)',
            async () => {
                const { world, boarder, target } =
                    await bootyWorld({ flags: 0 }, { price: 750_000 });
                const blocked = listen(world, BoardingBlockedEvent);
                press(world, BOARDER, 'board');
                const boarding = boarder.components.get(BoardingComponent);
                expect(boarding?.target).toBe(TARGET);
                expect(boarding?.creditsAvailable).toBe(0);
                expect(boarding?.captureOdds).toBeGreaterThan(0);
                expect(cargoOf(target)).toEqual([]);
                expect(blocked).toEqual([]);
                // The takes find nothing.
                pinRoll(world, 0.99);
                press(world, BOARDER, 'plunderCredits');
                press(world, BOARDER, 'plunderCargo');
                expect(boarder.components.get(CreditsComponent)!.credits)
                    .toBe(0);
                expect(cargoOf(boarder)).toEqual([]);
            });

        it('of booty money pays by its price and carries nothing',
            async () => {
                const { world, boarder, target } = await bootyWorld(
                    { flags: DUDE_BOOTY.money }, { price: 750_000 });
                pinRoll(world, 0.999999);
                press(world, BOARDER, 'board');
                expect(boarder.components.get(BoardingComponent)
                    ?.creditsAvailable).toBe(creditBooty(750_000, 0.999999));
                expect(cargoOf(target)).toEqual([]);
            });

        it('of booty food + money holds 50-100% of its cargo space in '
            + 'food, and the Cargo take moves it', async () => {
                const { world, boarder, target } = await bootyWorld(
                    { flags: DUDE_BOOTY.food | DUDE_BOOTY.money });
                const space = target.components.get(ShipDataComponent)!
                    .physics.freeCargo;
                expect(space).toBeGreaterThan(3);
                press(world, BOARDER, 'board');
                expect(boarder.components.get(BoardingComponent)
                    ?.creditsAvailable).toBe(1_000);
                const hold = cargoOf(target);
                expect(hold.length).toBe(1);
                expect(hold[0][0]).toBe('cargo:0');
                expect(hold[0][1]).toBeGreaterThanOrEqual(Math.floor(space / 2));
                expect(hold[0][1]).toBeLessThan(space);

                const free = boarder.components.get(ShipPhysicsComponent)!
                    .freeCargo;
                pinRoll(world, 0.99);
                press(world, BOARDER, 'plunderCargo');
                const taken = Math.min(free, hold[0][1]);
                expect(cargoOf(boarder)).toEqual([['cargo:0', taken]]);
                expect(target.components.get(CargoComponent)!.get('cargo:0')
                    ?? 0).toBe(hold[0][1] - taken);
            });

        it('whose freight was left aboard is never filled past its hold by '
            + 'a later board', async () => {
                const { world, target } = await bootyWorld(
                    { flags: DUDE_BOOTY.food });
                const space = target.components.get(ShipDataComponent)!
                    .physics.freeCargo;
                for (let board = 0; board < 4; board++) {
                    press(world, BOARDER, 'board');
                    press(world, BOARDER, 'plunderDone');
                    // A new life segment (landed or jumped).
                    target.components.delete(BoardedComponent);
                    const [[, tons]] = cargoOf(target);
                    expect(tons).toBeGreaterThanOrEqual(Math.floor(space / 2));
                    expect(tons).toBeLessThanOrEqual(space);
                }
                expect(cargoOf(target)).toEqual([['cargo:0', space]]);
            });

        it('of several cargo bits holds one of its commodities', async () => {
            const { world, target } = await bootyWorld({
                flags: DUDE_BOOTY.medical | DUDE_BOOTY.equipment,
            });
            press(world, BOARDER, 'board');
            const hold = cargoOf(target);
            expect(hold.length).toBe(1);
            expect(['cargo:2', 'cargo:5']).toContain(hold[0][0]);
        });

        it('draws once from the seeded PRNG per board, whatever it carries',
            async () => {
                for (const flags of [0, DUDE_BOOTY.money, 0x7f]) {
                    const { world } = await bootyWorld({ flags });
                    const draws = pinRoll(world, 0.5);
                    press(world, BOARDER, 'board');
                    expect(draws()).withContext(`flags ${flags}`).toBe(1);
                }
            });
    });

    it('a prize taken as an escort is no longer its düde\'s ship: the '
        + 'stamp goes, and with it any trace in the pilot\'s save', async () => {
            const { world, boarder, target } = await bootyWorld(
                { flags: DUDE_BOOTY.food | DUDE_BOOTY.money });
            // 0.1: over the capture's self-destruct chance, under its odds.
            pinRoll(world, 0.1);
            press(world, BOARDER, 'board');
            press(world, BOARDER, 'plunderCapture');
            expect(boarder.components.get(BoardingComponent)?.capture)
                .toBe('succeeded');
            expect(target.components.has(BootyComponent)).toBeTrue();
            boarder.components.set(ControlledByComponent, { peerId: 'peer' });
            const input: SimulationInput =
                { kind: 'captureShip', capture: { name: '', escort: true } };
            applySimulationInputs(world, [input], 'peer');
            world.step();
            expect(target.components.get(PlayerEscortComponent)?.player)
                .toBe(BOARDER);
            expect(target.components.has(BootyComponent)).toBeFalse();
        });

    it('a ship with no düde or përs behind it keeps the price rule and '
        + 'the hold it has', async () => {
            const { world, boarder, target } = await bootyWorld(undefined,
                { price: 50_000, carried: [['cargo:3', 2]] });
            press(world, BOARDER, 'board');
            expect(boarder.components.get(BoardingComponent)?.creditsAvailable)
                .toBe(1_250);
            expect(cargoOf(target)).toEqual([['cargo:3', 2]]);
        });

    describe('a person', () => {
        const POD = SYNTHETIC.outfits.cargoPod;
        const TANK = SYNTHETIC.outfits.fuelTank;
        const donor = (chance = 100): Booty => ({
            credits: 6000,
            grant: { outfits: [POD, TANK].sort(), count: 4, chance },
        });

        it('carries their Credits +/- 25%, not a share of the hull\'s price',
            async () => {
                for (const [roll, credits] of
                    [[0, 4500], [0.5, 6000], [0.999999, 7500]]) {
                    const { world, boarder } = await bootyWorld(
                        { credits: 6000 }, { price: 750_000 });
                    pinRoll(world, roll);
                    press(world, BOARDER, 'board');
                    expect(boarder.components.get(BoardingComponent)
                        ?.creditsAvailable).withContext(`roll ${roll}`)
                        .toBe(credits);
                }
            });

        it('with no Credits carries none', async () => {
            const { world, boarder } = await bootyWorld({ credits: 0 },
                { price: 750_000 });
            press(world, BOARDER, 'board');
            expect(boarder.components.get(BoardingComponent)?.creditsAvailable)
                .toBe(0);
        });

        it('grants 2-4 of one outfit of their GrantClass as the board '
            + 'opens, and says so', async () => {
                const { world, boarder, target } = await bootyWorld(donor());
                const had = new Map([...boarder.components
                    .get(OutfitsStateComponent)!]
                    .map(([id, { count }]) => [id, count]));
                const granted =
                    listen<{ outfit: string, count: number }>(world, BoardGrantEvent);
                press(world, BOARDER, 'board');
                expect(boarder.components.has(BoardingComponent)).toBeTrue();
                expect(granted.length).toBe(1);
                const { outfit, count } = granted[0];
                expect([POD, TANK]).toContain(outfit);
                expect(count).toBeGreaterThanOrEqual(2);
                expect(count).toBeLessThanOrEqual(4);
                expect(boarder.components.get(OutfitsStateComponent)!
                    .get(outfit)?.count).toBe((had.get(outfit) ?? 0) + count);
                // The loadout's derived state is rebuilt from the new set.
                world.step();
                expect(boarder.components.has(ShipPhysicsComponent)).toBeTrue();
                // The grant is spent for the ship's life, the money is not.
                expect(target.components.get(BootyComponent))
                    .toEqual({ credits: 6000 });
            });

        it('grants the capability with the outfit, on every world alike',
            async () => {
                for (const outfit of [SYNTHETIC.outfits.cloak, TANK]) {
                    const { world, boarder, gameData } = await bootyWorld({
                        credits: 0, grant: { outfits: [outfit], count: 1, chance: 100 },
                    });
                    await gameData.data.Outfit.get(outfit);
                    press(world, BOARDER, 'board');
                    expect(boarder.components.get(OutfitsStateComponent)!
                        .has(outfit)).toBeTrue();
                    // (What a rollback onto this very tick would derive.)
                    expect(staleDerivedComponents(world)).toEqual([]);
                    expect(boarder.components.get(CloakComponent)!.canCloak)
                        .toBe(outfit === SYNTHETIC.outfits.cloak);
                }
            });

        it('grants once: a board handed back and reopened gives nothing '
            + 'more', async () => {
                const { world, boarder, target } = await bootyWorld(donor());
                const granted = listen(world, BoardGrantEvent);
                press(world, BOARDER, 'board');
                expect(granted.length).toBe(1);
                press(world, BOARDER, 'plunderDone');
                expect(boarder.components.has(BoardingComponent)).toBeFalse();
                // The hulk's plunder handed back (a declined board offer,
                // a new life segment).
                target.components.delete(BoardedComponent);
                press(world, BOARDER, 'board');
                expect(boarder.components.has(BoardingComponent)).toBeTrue();
                expect(granted.length).toBe(1);
            });

        it('grants nothing when the GrantProb roll misses, and the roll is '
            + 'still spent', async () => {
                const { world, boarder, target } = await bootyWorld(donor(0));
                const before = JSON.stringify([...boarder.components
                    .get(OutfitsStateComponent)!]);
                const granted = listen(world, BoardGrantEvent);
                press(world, BOARDER, 'board');
                expect(granted).toEqual([]);
                expect(JSON.stringify([...boarder.components
                    .get(OutfitsStateComponent)!])).toBe(before);
                expect(target.components.get(BootyComponent)?.grant)
                    .toBeUndefined();
            });

        it('replays the granting board identically after a rollback',
            async () => {
                const { world } = await bootyWorld(donor());
                world.step();
                const beforeBoard = snapshotWorld(world);
                const run = () => {
                    press(world, BOARDER, 'board');
                    const hashes = [hashWorld(world).hash];
                    for (let i = 0; i < 30; i++) {
                        world.step();
                        hashes.push(hashWorld(world).hash);
                    }
                    return {
                        hashes,
                        outfits: JSON.stringify([...world.entities.get(BOARDER)!
                            .components.get(OutfitsStateComponent)!]),
                    };
                };
                const first = run();
                restoreWorld(world, beforeBoard, deriveEntityComponents);
                expect(world.entities.get(TARGET)!.components
                    .get(BootyComponent)?.grant).toBeDefined();
                const second = run();
                expect(second.outfits).toEqual(first.outfits);
                expect(second.hashes).toEqual(first.hashes);
                const policies = world.resources.get(SnapshotPoliciesResource)!;
                expect([...policies.unhandled]).toEqual([]);
            });

        it('names the items on the status line', () => {
            expect(grantedOutfitsMessage('Cargo Pod', 1))
                .toBe('You salvaged the Cargo Pod from this ship.');
            expect(grantedOutfitsMessage('Cargo Pod', 3))
                .toBe('You salvaged 3 x Cargo Pod from this ship.');
            expect(grantedOutfitsMessage(undefined, 1))
                .toBe('You salvaged an item from this ship.');
        });
    });

    describe('the data', () => {
        it('carries the düde booty Flags, oütf ItemClass and the përs '
            + 'grant fields through the parser', async () => {
                const gameData = await getSyntheticGameData();
                const booty = async (id: string) =>
                    (await gameData.data.Dude.get(id)).booty;
                expect(await booty(SYNTHETIC.dudes.traders))
                    .toBe(DUDE_BOOTY.food | DUDE_BOOTY.money);
                expect(await booty(SYNTHETIC.dudes.patrol)).toBe(0);
                expect(await booty(SYNTHETIC.dudes.raiders))
                    .toBe(DUDE_BOOTY.money);
                const itemClass = async (id: string) =>
                    (await gameData.data.Outfit.get(id)).itemClass;
                expect(await itemClass(SYNTHETIC.outfits.cargoPod)).toBe(7);
                expect(await itemClass(SYNTHETIC.outfits.fuelTank)).toBe(7);
                expect(await itemClass(SYNTHETIC.outfits.blaster)).toBe(0);
                const donor = await gameData.data.Pers.get(
                    SYNTHETIC.persons.donor);
                expect([donor.credits, donor.grantClass, donor.grantCount,
                    donor.grantChance]).toEqual([6000, 7, 4, 100]);
            });

        // Stays on REAL data: what the stock scenario happens to hold.
        it('stock: most düdes are booty 0 (so booty 0 cannot be a refusal), '
            + 'and the one grant is Dr Ralph\'s map', async () => {
                const gameData = await getIntegrationGameData();
                const ids = await gameData.ids;
                const dudes = await Promise.all(
                    ids.Dude.map(id => gameData.data.Dude.get(id)));
                expect(dudes.length).toBe(147);
                expect(dudes.filter(dude => dude.booty === 0).length).toBe(100);
                // The Federation's own warships, boarded and captured in
                // the original every day.
                expect(dudes.find(dude => dude.name === 'Federation')?.booty)
                    .toBe(0);
                const people = await Promise.all(
                    ids.Pers.map(id => gameData.data.Pers.get(id)));
                expect(people.filter(pers => pers.grantClass > 0)
                    .map(pers => [pers.id, pers.grantClass, pers.grantCount,
                        pers.grantChance]))
                    .toEqual([['nova:162', 25, 1, 50]]);
                const outfits = await Promise.all(
                    ids.Outfit.map(id => gameData.data.Outfit.get(id)));
                expect(outfits.filter(outfit => outfit.itemClass > 0)
                    .map(outfit => [outfit.id, outfit.itemClass]))
                    .toEqual([['nova:272', 25]]);
            }, 120_000);
    });

    describe('at the spawn', () => {
        it('every düde ship of the traffic carries its düde\'s booty Flags',
            async () => {
                const gameData = await getSyntheticGameData();
                const world = await makeSystem(SYNTHETIC.systems.thessaly,
                    gameData, 'worker');
                for (let i = 0; i < 600; i++) {
                    world.step();
                }
                // Thessaly: Meridian Traders (Wren Skiffs, food + money)
                // and the Meridian Patrol (Wardens, booty 0).
                const expected = new Map([
                    [SYNTHETIC.ships.skiff, DUDE_BOOTY.food | DUDE_BOOTY.money],
                    [SYNTHETIC.ships.warden, 0],
                ]);
                let checked = 0;
                for (const entity of world.entities.values()) {
                    if (!entity.components.has(NpcComponent)
                        || entity.components.has(PersComponent)) {
                        continue;
                    }
                    const ship = entity.components.get(ShipComponent)!.id;
                    if (!expected.has(ship)) {
                        continue;
                    }
                    expect(entity.components.get(BootyComponent))
                        .withContext(ship).toEqual({ flags: expected.get(ship)! });
                    checked++;
                }
                expect(checked).toBeGreaterThan(0);
            });

        it('a person carries their Credits and their GrantClass, resolved '
            + 'to its outfits; boarding them grants', async () => {
                const harness = await makeSimulationBridgeHarness(
                    getSyntheticGameData());
                const gameData = await getSyntheticGameData();
                const cinder = await gameData.data.System.get(
                    SYNTHETIC.systems.cinder);
                const table = await buildPersSpawnTable(harness.world,
                    SYNTHETIC.systems.cinder, cinder);
                const entry = table.find(
                    e => e.id === SYNTHETIC.persons.donor)!;
                const grant = {
                    outfits: [SYNTHETIC.outfits.cargoPod,
                        SYNTHETIC.outfits.fuelTank].sort(),
                    count: 4, chance: 100,
                };
                expect(entry.credits).toBe(6000);
                expect(entry.grant).toEqual(grant);
                // Nobody else in the synthetic cast grants.
                expect(table.filter(e => e.grant).map(e => e.id))
                    .toEqual([SYNTHETIC.persons.donor]);

                spawnListedPersons(harness.world, gameData, new IdFactory(),
                    new Random(5), [{ ...entry, listed: true, chance: 100 }]);
                const person = [...harness.world.entities.values()].find(e =>
                    e.components.get(PersComponent)?.id
                        === SYNTHETIC.persons.donor)!;
                expect(person.components.get(BootyComponent))
                    .toEqual({ credits: 6000, grant });
                // The outfits are staged: the grant edits a loadout in flight.
                for (const id of grant.outfits) {
                    expect(gameData.data.Outfit.getCached(id)).toBeDefined();
                }
            });
    });
});
