import 'jasmine';
import { armTestHull } from '../../test_support/armed_hull_fixture.js';
import { getDefaultGovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { getDefaultSystemData } from 'novadatainterface/system_data';
import { WeaponDamage } from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import { AggressionComponent, AGGRESSION_WINDOW_MS } from '../combat/index.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import {
    EscortCommandComponent, MissionShipComponent, PlayerEscortComponent,
} from '../player/index.js';
import { DamagedEvent, ExplodingComponent } from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import { SourceComponent } from '../combat/index.js';
import { completeEntity } from '../spawn/index.js';
import { GovtComponent, SimulationGameDataResource } from '../core/index.js';
import {
    ASSIST_FUEL_RATE, fuelSaleTerms, shipBribePrice,
    LegalRecordsComponent, mercyLowerPriceCounters,
} from '../reputation/index.js';
import { getDefaultRankData } from 'novadatainterface/rank_data';
import { ActiveRanksComponent } from '../ncb/index.js';
import {
    AssistingComponent, FuelHaggleComponent, MercyHaggleComponent,
    SystemHoldComponent,
} from '../npc/index.js';
import { JumpComponent } from '../travel/index.js';
import {
    applyHail, AssistCompleteEvent, bribedShipLeaves, isOwnBayFighter,
    isSomeoneElsesEscort, SentHailComponent,
    steerToward,
} from './hail_plugin.js';
import { FormationComponent } from '../npc/index.js';
import { OwnerComponent } from '../combat/index.js';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { ArmorComponent, FuelComponent, repairedArmor, ShipDataComponent } from '../ship/index.js';
import { System } from 'nova_ecs/system';
import { UUID } from 'nova_ecs/arg_types';
import { makeShip } from '../ship/index.js';
import { makeSystem } from '../make_system.js';
import { NpcComponent } from '../npc/index.js';
import { CreditsComponent } from '../player/index.js';
import { ControlledByComponent } from '../player/index.js';
import { TargetComponent } from '../ship/index.js';

const PEER = 'test peer';

async function makeWorld() {
    const gameData = new MockGameData();
    // Armed: an unarmed warship is not hostile on sight (on_sight.ts).
    gameData.data.Ship.map.set('test:ship', armTestHull(gameData, {
        ...getDefaultShipData(),
        id: 'test:ship',
    }));
    // A class that INHERITS gövt 0x0400 from its attributes govt (the stock
    // Wraith (Adult) nova:185, InherentGovt 159).
    // A hull that cannot move (Speed / Accel 0): reference "A paid ship
    // bribe (A8), wave 37"'s anchored Kit Bribe Warship, shïp 589.
    const anchored = getDefaultShipData();
    gameData.data.Ship.map.set('test:anchored', armTestHull(gameData, {
        ...anchored,
        id: 'test:anchored',
        physics: { ...anchored.physics, speed: 0, acceleration: 0 },
    }));
    gameData.data.Ship.map.set('test:wraith', {
        ...getDefaultShipData(),
        id: 'test:wraith',
        inheritedCantBeHailed: true,
    });

    // A hostile, bribe-taking pirate govt.
    const pirate = getDefaultGovtData();
    pirate.id = 'test:pirate';
    pirate.flags.xenophobic = true;
    // 0x8000 sets the price (a flat 20,000) and 0x0200 lets its warships
    // take one at all (reference "R7 bribe price, wave 22", finding 5).
    pirate.flags.largerBribes = true;
    pirate.flags.warshipsTakeBribes = true;
    gameData.data.Govt.map.set('test:pirate', pirate);
    // 0x8000 ALONE: its ships refuse every bribe (finding 5, gövt 303).
    const proud = getDefaultGovtData();
    proud.id = 'test:proud';
    proud.flags.xenophobic = true;
    proud.flags.largerBribes = true;
    gameData.data.Govt.map.set('test:proud', proud);
    await gameData.data.Govt.get('test:proud');
    // A peaceful govt that will lend a hand: Roadside Assistance (Flags2
    // 0x0010, "always repair or refuel the player for free"). A plain
    // neutral govt helps nobody for free (reference H1 wave 16): see
    // 'test:neutral'.
    const meek = getDefaultGovtData();
    meek.id = 'test:meek';
    meek.flags2.roadsideAssistance = true;
    gameData.data.Govt.map.set('test:meek', meek);
    // A plain neutral govt: refuses a disabled pilot, sells a fuelless one
    // a jump of fuel (reference H1 wave 16).
    const neutral = getDefaultGovtData();
    neutral.id = 'test:neutral';
    gameData.data.Govt.map.set('test:neutral', neutral);
    await gameData.data.Govt.get('test:neutral');
    // A politically NEUTRAL govt whose warships take bribes — used to test
    // behavioral hostility: only "currently attacking the player" makes one of
    // its ships bargain / refuse assistance, not its (neutral) politics.
    const armed = getDefaultGovtData();
    armed.id = 'test:armed';
    armed.flags.warshipsTakeBribes = true;
    gameData.data.Govt.map.set('test:armed', armed);
    // Hostile to the player and takes no bribes (ruling #297's "refuse").
    const hater = getDefaultGovtData();
    hater.id = 'test:hater';
    hater.flags.alwaysAttacksPlayer = true;
    gameData.data.Govt.map.set('test:hater', hater);
    await gameData.data.Govt.get('test:hater');
    // Nothing to say and nothing to offer: Flags2 0x0001 + 0x0008, what the
    // stock Krypt (gövt 140, Flags2 0x002b) carries.
    const krypt = getDefaultGovtData();
    krypt.id = 'test:krypt';
    krypt.flags2.noAssistOrMercy = true;
    krypt.flags2.noDistressMessages = true;
    gameData.data.Govt.map.set('test:krypt', krypt);
    await gameData.data.Govt.get('test:krypt');
    await gameData.data.Govt.get('test:pirate');
    await gameData.data.Govt.get('test:meek');
    await gameData.data.Govt.get('test:armed');

    const world = await makeSystem('test:system', gameData);

    async function addShip(uuid: string, x: number, y: number,
        setup: (ship: ReturnType<typeof makeShip>) => void = () => { },
        shipId = 'test:ship') {
        const ship = makeShip(gameData.data.Ship.map.get(shipId)!);
        ship.components.set(MovementStateComponent, {
            accelerating: 0,
            position: new Position(x, y),
            rotation: new Angle(0),
            turnBack: false,
            turning: 0,
            velocity: new Vector(0, 0),
        });
        setup(ship);
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
    }

    await addShip('player', 0, 0, ship => {
        ship.components.set(ControlledByComponent, { peerId: PEER });
        ship.components.set(CreditsComponent, { credits: 100_000 });
    });
    world.step();
    return { world, addShip };
}

function player(world: World) {
    return world.entities.get('player')!;
}
function target(world: World) {
    return world.entities.get('target')!;
}

/** Steps until no ship is on an assistance errand any more (at most 30 s
 * of simulation). */
function stepUntilDone(world: World) {
    for (let i = 0; i < 2000; i++) {
        const busy = [...world.entities.values()].some(
            e => e.components.has(AssistingComponent));
        if (!busy) {
            return;
        }
        world.step();
    }
    throw new Error('the assistance errand never ended');
}

/** Records every AssistCompleteEvent: the ship it was emitted at, and
 * its payload. */
function watchAssistComplete(world: World) {
    const told: { to: string, helper: string, repair: boolean }[] = [];
    world.addSystem(new System({
        name: 'WatchAssistComplete',
        events: [AssistCompleteEvent],
        args: [AssistCompleteEvent, UUID] as const,
        step(done, uuid) {
            told.push({ to: uuid, ...done });
        },
    }));
    return told;
}

describe('applyHail: bribe / beg for mercy', () => {
    it('deducts the demanded credits and pacifies a hostile pirate',
        async () => {
            const { world, addShip } = await makeWorld();
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:pirate' });
                ship.components.set(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'player' });
                ship.components.set(TargetComponent, { target: 'player' });
            });
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });

            // A 0x8000 govt's ship asks a flat 20,000 (reference "R7
            // bribe price, wave 22", finding 5).
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(80_000);
            const npc = target(world).components.get(NpcComponent)!;
            expect(npc.pacifiedFrom).toBe('player');
            expect(npc.aggressor).toBeUndefined();
            // It can move, so it leaves (reference "A paid ship bribe
            // (A8), wave 37": three of three were entering hyperspace
            // 13-23 s after the payment).
            expect(npc.mode).toBe('depart');
            // The pacified pirate drops its attack on the briber.
            expect(target(world).components.get(TargetComponent)!.target)
                .toBeUndefined();
        });

    /**
     * Matthew: "when an NPC accepts a beg-for-mercy bribe, its IFF should
     * become neutral again so PD weapons don't shoot at it and anger it
     * again."
     *
     * Dropping the pirate's own attack is not enough: hostility is a
     * two-sided reading, and the PLAYER's AggressionComponent remembers every
     * shot that pirate landed for another 30 seconds (tier 3b of
     * hostility.ts's styleForTarget). That memory kept the bribed ship red —
     * and the player's point defense shoots hostile fighters, so the truce
     * was cancelled by the briber's own turrets.
     */
    it('forgets what the bribed ship did to the player (and vice versa)',
        async () => {
            const { world, addShip } = await makeWorld();
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:pirate' });
                ship.components.set(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'player' });
                ship.components.set(TargetComponent, { target: 'player' });
            });
            // The pirate has been shooting the player, and a bystander has
            // been shooting them too.
            player(world).components.set(AggressionComponent, new Map([
                ['target', { at: 0, damage: 120, hostile: true }],
                ['bystander', { at: 0, damage: 120, hostile: true }],
            ]));

            applyHail(world, PEER, { kind: 'bribe', target: 'target' });

            const aggression =
                player(world).components.get(AggressionComponent)!;
            expect(aggression.has('target')).toBeFalse();
            // A brawl with several ships only forgives the one that was paid.
            expect(aggression.has('bystander')).toBeTrue();
        });

    it('refuses to charge twice for a reprieve the player already owns',
        async () => {
            // The comm dialog keeps Beg For Mercy in its slot after a paid
            // bribe (the reference keeps Request Assistance there too), so a
            // second Pay press reaches applyHail — and must cost nothing.
            const { world, addShip } = await makeWorld();
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:pirate' });
                ship.components.set(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'player' });
                ship.components.set(TargetComponent, { target: 'player' });
            });
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(80_000);

            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(80_000);
            expect(target(world).components.get(NpcComponent)!.pacifiedFrom)
                .toBe('player');
        });

    it('does nothing to a non-hostile ship the player is not fighting',
        async () => {
            // Neutral politics AND not attacking the player: no bribe to make.
            const { world, addShip } = await makeWorld();
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(100_000);
        });

    it('bribes a NEUTRAL-govt ship that is attacking the player', async () => {
        // Behavioral hostility: a bribe-taking neutral warship the player
        // provoked (mode 'attack' aimed at the player) bargains just like a
        // politically hostile pirate — credits deducted, attack dropped.
        const { world, addShip } = await makeWorld();
        await addShip('target', 500, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:armed' });
            ship.components.set(NpcComponent,
                { aiType: 3, mode: 'attack', aggressor: 'player' });
            ship.components.set(TargetComponent, { target: 'player' });
        });
        applyHail(world, PEER, { kind: 'bribe', target: 'target' });
        // The ship's fuel-sale ask on the plea's channel (0: no channel
        // named; armed is not a 0x8000 govt), reference "R7 ..., wave 22"
        // and "R7 a ship's Beg For Mercy haggle, wave 33".
        expect(player(world).components.get(CreditsComponent)!.credits)
            .toBe(100_000 - fuelSaleTerms('target', 0).base);
        const npc = target(world).components.get(NpcComponent)!;
        expect(npc.pacifiedFrom).toBe('player');
        expect(npc.mode).toBe('depart');
        expect(target(world).components.get(TargetComponent)!.target)
            .toBeUndefined();
    });

    it('a 0x8000 govt\'s ship WITHOUT 0x0200 refuses: nothing charged, '
        + 'nothing pacified (MEASURED, R7 wave 22, finding 5)', async () => {
            const { world, addShip } = await makeWorld();
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:proud' });
                ship.components.set(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'player' });
                ship.components.set(TargetComponent, { target: 'player' });
            });
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(100_000);
            expect(target(world).components.get(NpcComponent)!.pacifiedFrom)
                .toBeUndefined();
        });

    it('the price: capped by a third of the cash, and 1,000 even for a '
        + 'poorer pilot, who cannot pay it (R7 wave 22, finding 2)',
        async () => {
            for (const [cash, after] of [[10_000, 7_000], [300, 300],
                [1_000, 0]] as const) {
                const { world, addShip } = await makeWorld();
                player(world).components.set(CreditsComponent,
                    { credits: cash });
                await addShip('target', 500, 0, ship => {
                    ship.components.set(GovtComponent, { id: 'test:pirate' });
                    ship.components.set(NpcComponent,
                        { aiType: 3, mode: 'attack', aggressor: 'player' });
                    ship.components.set(TargetComponent, { target: 'player' });
                });
                applyHail(world, PEER, { kind: 'bribe', target: 'target' });
                expect(player(world).components.get(CreditsComponent)!
                    .credits).withContext(`${cash}`).toBe(after);
                expect(target(world).components.get(NpcComponent)!
                    .pacifiedFrom).withContext(`${cash}`)
                    .toBe(after === cash ? undefined : 'player');
            }
        });

    it('a mobile bribed ship flies out and jumps (reference "A paid ship '
        + 'bribe (A8), wave 37", finding 2)', async () => {
        const { world, addShip } = await makeWorld();
        await addShip('target', 500, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:pirate' });
            ship.components.set(NpcComponent,
                { aiType: 3, mode: 'attack', aggressor: 'player' });
            ship.components.set(TargetComponent, { target: 'player' });
        });
        applyHail(world, PEER, { kind: 'bribe', target: 'target' });
        expect(target(world).components.get(NpcComponent)!.mode)
            .toBe('depart');
        // It heads out at once and starts its jump past the no-jump zone;
        // until then it never turns back on the player.
        let jumped = false;
        for (let i = 0; i < 30 * 120 && !jumped; i++) {
            world.step();
            const ship = world.entities.get('target');
            if (!ship || ship.components.has(JumpComponent)) {
                jumped = true;
                break;
            }
            expect(ship.components.get(NpcComponent)!.mode)
                .withContext(`step ${i}`).toBe('depart');
            expect(ship.components.get(TargetComponent)?.target)
                .toBeUndefined();
        }
        expect(jumped).toBeTrue();
    });

    it('an ANCHORED bribed ship stays, bought for the visit: no lapse '
        + '(reference "A paid ship bribe (A8), wave 37", finding 3)',
        async () => {
            const { world, addShip } = await makeWorld();
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:pirate' });
                ship.components.set(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'player' });
                ship.components.set(TargetComponent, { target: 'player' });
            }, 'test:anchored');
            expect(bribedShipLeaves(target(world))).toBeFalse();
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            const npc = target(world).components.get(NpcComponent)!;
            expect(npc.mode).not.toBe('depart');
            // Five minutes of sim time (the old reprieve lapsed at two; the
            // reference watched 4.5): still bought, never back on the player.
            const time = world.resources.get(TimeResource)!;
            for (let i = 0; i < 10; i++) {
                time.time += 30_000;
                world.step();
                const now = target(world).components.get(NpcComponent)!;
                expect(now.pacifiedFrom).withContext(`${i}`).toBe('player');
                expect(target(world).components.get(TargetComponent)?.target)
                    .withContext(`${i}`).not.toBe('player');
            }
        });

    it('a HELD ship (system_hold.ts) does not leave on a bribe', async () => {
        const { world, addShip } = await makeWorld();
        await addShip('target', 500, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:pirate' });
            ship.components.set(NpcComponent,
                { aiType: 3, mode: 'attack', aggressor: 'player' });
            ship.components.set(TargetComponent, { target: 'player' });
            ship.components.set(SystemHoldComponent,
                { reason: 'missionGoal' });
        });
        expect(bribedShipLeaves(target(world))).toBeFalse();
        applyHail(world, PEER, { kind: 'bribe', target: 'target' });
        const npc = target(world).components.get(NpcComponent)!;
        expect(npc.pacifiedFrom).toBe('player');
        expect(npc.mode).not.toBe('depart');
    });

    it('the reprieve is voided when the briber shoots the ship again',
        async () => {
            // A bribe lasts only "until the player provokes them again": once
            // the briber damages the pacified ship, NpcAggressionSystem clears
            // the reprieve so the ship resumes hostility.
            const { world, addShip } = await makeWorld();
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:pirate' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            const npc = target(world).components.get(NpcComponent)!;
            expect(npc.pacifiedFrom).toBe('player');
            expect(npc.mode).toBe('depart');

            // A projectile fired by the player (its SourceComponent) hits the
            // pacified ship. NpcAggressionSystem reads the source off the
            // damager entity, so add the shot as a real entity.
            const zeroDamage: WeaponDamage = {
                shield: 0, armor: 0, ionization: 0, ionizationColor: 0,
                passThroughShield: 0, knockback: 0,
            };
            world.entities.set('playerShot',
                new Entity().addComponent(SourceComponent, 'player'));
            world.emit(DamagedEvent,
                { damage: zeroDamage, damager: 'playerShot' }, ['target']);
            world.step();

            const after = target(world).components.get(NpcComponent)!;
            expect(after.aggressor).toBe('player');
            expect(after.pacifiedFrom).toBeUndefined();
            // On its way out, it turns back to the fight (GUESS: the
            // reference provoked only an anchored ship, A8 wave 37 a8_e).
            expect(after.mode).not.toBe('depart');
        });
});

describe('applyHail: a ship\'s Beg For Mercy haggle (reference "R7 a '
    + 'provoked freighter\'s Lower Price, wave 32")', () => {
    /** A hostile 0x8000 pirate (a flat 20,000 first ask) and a 200M pilot. */
    async function pirateAt200M() {
        const made = await makeWorld();
        player(made.world).components.set(CreditsComponent,
            { credits: 200_000_000 });
        await made.addShip('target', 500, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:pirate' });
            ship.components.set(NpcComponent,
                { aiType: 3, mode: 'attack', aggressor: 'player' });
            ship.components.set(TargetComponent, { target: 'player' });
        });
        return made.world;
    }
    const credits = (world: World) =>
        player(world).components.get(CreditsComponent)!.credits;
    /** The first channel at or after `from` whose first `n` Lower Price
     * presses (each on a fresh ask) all withdraw. */
    function withdrawingChannel(n: number, from = 0): number {
        for (let channel = from; ; channel++) {
            if ([...Array(n).keys()].every(asks =>
                !mercyLowerPriceCounters('target', 'player', channel,
                    asks))) {
                return channel;
            }
        }
    }

    it('each withdrawn ask makes the next plea on the channel 1,000 '
        + 'dearer, past the 20,000 cap, and Accept Price pays that',
        async () => {
            const world = await pirateAt200M();
            const channel = withdrawingChannel(2);
            const lower = {
                kind: 'lowerPrice' as const, target: 'target', channel,
            };
            applyHail(world, PEER, lower);
            applyHail(world, PEER, lower);
            // Lower Price neither charges nor pacifies.
            expect(credits(world)).toBe(200_000_000);
            expect(target(world).components.get(NpcComponent)!.pacifiedFrom)
                .toBeUndefined();
            expect(target(world).components.get(MercyHaggleComponent)!
                .get('player')).toEqual({ channel, asks: 2, countered: false });
            applyHail(world, PEER, { kind: 'bribe', target: 'target',
                channel });
            expect(credits(world)).toBe(200_000_000 - 22_000);
            expect(target(world).components.get(NpcComponent)!.pacifiedFrom)
                .toBe('player');
            // The haggle is over.
            expect(target(world).components.get(MercyHaggleComponent)!
                .has('player')).toBeFalse();
        });

    it('a COUNTER is 3/4 of the ask, and Accept Price pays it', async () => {
        const world = await pirateAt200M();
        let channel = 0;
        while (!mercyLowerPriceCounters('target', 'player', channel, 0)) {
            channel++;
        }
        applyHail(world, PEER, { kind: 'lowerPrice', target: 'target',
            channel });
        expect(target(world).components.get(MercyHaggleComponent)!
            .get('player')).toEqual({ channel, asks: 0, countered: true });
        applyHail(world, PEER, { kind: 'bribe', target: 'target', channel });
        expect(credits(world)).toBe(200_000_000 - 15_000);
    });

    it('Lower Price on a counter withdraws: the next ask is 1,000 more',
        async () => {
            const world = await pirateAt200M();
            let channel = 0;
            while (!mercyLowerPriceCounters('target', 'player', channel, 0)) {
                channel++;
            }
            const lower = {
                kind: 'lowerPrice' as const, target: 'target', channel,
            };
            applyHail(world, PEER, lower);
            applyHail(world, PEER, lower);
            expect(target(world).components.get(MercyHaggleComponent)!
                .get('player')).toEqual({ channel, asks: 1, countered: false });
            applyHail(world, PEER, { kind: 'bribe', target: 'target',
                channel });
            expect(credits(world)).toBe(200_000_000 - 21_000);
        });

    it('a NEW channel asks afresh (19,000 after 22,000 on the reference)',
        async () => {
            const world = await pirateAt200M();
            const channel = withdrawingChannel(2);
            const lower = {
                kind: 'lowerPrice' as const, target: 'target', channel,
            };
            applyHail(world, PEER, lower);
            applyHail(world, PEER, lower);
            applyHail(world, PEER, { kind: 'bribe', target: 'target',
                channel: channel + 1 });
            expect(credits(world)).toBe(200_000_000 - 20_000);
        });

    it('each hail draws its own first ask, and Accept Price pays the '
        + 'channel\'s (reference "R7 a ship\'s Beg For Mercy haggle, wave '
        + '33": 20,000, 20,000, 9,000, 20,000, 20,000, 3,000, 20,000)',
    async () => {
        const paid = new Set<number>();
        for (let channel = 100; channel < 116; channel++) {
            const { world, addShip } = await makeWorld();
            player(world).components.set(CreditsComponent,
                { credits: 100_000_000 });
            await addShip('target', 500, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:armed' });
                ship.components.set(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'player' });
                ship.components.set(TargetComponent, { target: 'player' });
            });
            applyHail(world, PEER, { kind: 'bribe', target: 'target',
                channel });
            const amount = 100_000_000 - credits(world);
            // The dialog's quote for this channel.
            expect(amount).toBe(shipBribePrice('target', 'player',
                100_000_000, false, channel));
            paid.add(amount);
        }
        expect(paid.size).toBeGreaterThan(1);
    });

    it('a pilot who cannot pay the ask haggles nothing', async () => {
        const world = await pirateAt200M();
        player(world).components.set(CreditsComponent, { credits: 500 });
        applyHail(world, PEER, { kind: 'lowerPrice', target: 'target',
            channel: 3 });
        expect(target(world).components.has(MercyHaggleComponent))
            .toBeFalse();
    });

    it('a record with no channel is channel 0', async () => {
        const world = await pirateAt200M();
        const channel = withdrawingChannel(1);
        expect(channel).toBe(withdrawingChannel(1));
        if (channel === 0) {
            applyHail(world, PEER, { kind: 'lowerPrice', target: 'target' });
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(credits(world)).toBe(200_000_000 - 21_000);
        } else {
            applyHail(world, PEER, { kind: 'lowerPrice', target: 'target',
                channel });
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(credits(world)).toBe(200_000_000 - 20_000);
        }
    });
});

describe('applyHail: request assistance', () => {
    it('marks a friendly ship as assisting when the player is disabled',
        async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });
        });

    it('does nothing when the player is healthy — the dialog still OFFERS '
        + 'the request, and the ship just says you need no help', async () => {
            // Matthew: "it should show request assistance even if there's no
            // reason for you to request it (they usually just tell you that
            // you don't need help)." The OFFER moved out to the dialog, so a
            // healthy player's request now reaches the sim — and must still
            // leave the hailed ship completely alone: no AssistingComponent,
            // so AssistBehaviorSystem never steers it and never heals anyone.
            const { world, addShip } = await makeWorld();
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3, mode: 'travel' });
                ship.components.set(TargetComponent, { target: undefined });
            });
            const before = { ...target(world).components
                .get(MovementStateComponent)! };

            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            world.step();

            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            // Its own errand is untouched: same mode, and no assist steering
            // was written over the top of it.
            expect(target(world).components.get(NpcComponent)!.mode)
                .toBe('travel');
            const after = target(world).components
                .get(MovementStateComponent)!;
            expect(after.position.x).toBe(before.position.x);
            expect(after.position.y).toBe(before.position.y);
        });

    it('still grants the errand to a player who DOES need help', async () => {
        // The need test moved from the offer to the answer; a real need must
        // still get a helper on its way.
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3, mode: 'travel' });
        });
        applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.get(AssistingComponent))
            .toEqual({ client: 'player' });
    });

    it('refuses a neutral-govt ship ATTACKING the disabled player', async () => {
        // The assistance exploit: a neutral warship the player provoked is
        // shooting the disabled player — it must not also be able to fly over
        // and fully repair them. Behavioral hostility bars the request.
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent,
                { aiType: 3, mode: 'attack' });
            ship.components.set(TargetComponent, { target: 'player' });
        });
        applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.has(AssistingComponent)).toBeFalse();
    });

    it('REFUSES a ship that is busy fighting someone else, and leaves its '
        + 'combat state untouched', async () => {
            // Matthew's playtest bug: a ship in the middle of a fight would
            // agree to assist — turning toward the player while still firing
            // at its opponent. It must refuse ("I'm busy") instead.
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('bystander', 900, 0);
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'bystander' });
                ship.components.set(TargetComponent, { target: 'bystander' });
            });

            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });

            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            // Its fight is undisturbed: same mode, same target.
            const npc = target(world).components.get(NpcComponent)!;
            expect(npc.mode).toBe('attack');
            expect(target(world).components.get(TargetComponent)!.target)
                .toBe('bystander');
        });

    it('assists once the fight is over and the ship is re-hailed', async () => {
        // The refusal is a state, not a grudge: the same ship helps as soon
        // as it is no longer fighting.
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('bystander', 900, 0);
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent,
                { aiType: 3, mode: 'attack' });
            ship.components.set(TargetComponent, { target: 'bystander' });
        });
        applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.has(AssistingComponent)).toBeFalse();

        // The fight ends.
        const npc = target(world).components.get(NpcComponent)!;
        npc.mode = undefined;
        target(world).components.get(TargetComponent)!.target = undefined;

        applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.get(AssistingComponent))
            .toEqual({ client: 'player' });
    });

    it('still assists a ship whose attack mode has no target', async () => {
        // "Busy" is the fire-control condition (mode AND a target); an
        // attack mode with nothing targeted is not shooting at anyone.
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3, mode: 'attack' });
            ship.components.set(TargetComponent, { target: undefined });
        });
        applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.get(AssistingComponent))
            .toEqual({ client: 'player' });
    });

    it('still assists a ship that is fleeing', async () => {
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('bystander', 900, 0);
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3, mode: 'flee' });
            ship.components.set(TargetComponent, { target: 'bystander' });
        });
        applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.get(AssistingComponent))
            .toEqual({ client: 'player' });
    });

    it('an alongside helper REPAIRS a disabled client just over the disable '
        + 'line, gives him no fuel, says so, and leaves (reference '
        + '"Request Assistance: the refuel and the repair", dis30)',
        async () => {
            const { world, addShip } = await makeWorld();
            const told = watchAssistComplete(world);
            const p = player(world);
            p.components.set(DisabledComponent, { repairAt: null });
            const armor = p.components.get(ArmorComponent)!;
            armor.current = 1;
            const fuel = p.components.get(FuelComponent)!;
            fuel.current = 30;
            // Place the helper already alongside (within ASSIST_ARRIVAL_RANGE).
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });
            world.step();
            const fraction = p.components.get(ShipDataComponent)!
                .disableArmorFraction;
            expect(armor.current).toBe(repairedArmor(armor.max, fraction));
            expect(fuel.current).toBe(30);
            expect(told).toEqual([{ to: 'player', helper: 'target',
                repair: true }]);
            // The helper releases back to normal AI once done.
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            // And the client is back online.
            world.step();
            expect(p.components.has(DisabledComponent)).toBeFalse();
        });

    it('an alongside helper fills the tank to the NEXT WHOLE JUMP at 30 '
        + 'units a second, then says so and leaves (reference "Request '
        + 'Assistance: the refuel and the repair", f30)', async () => {
            const { world, addShip } = await makeWorld();
            const told = watchAssistComplete(world);
            const fuel = player(world).components.get(FuelComponent)!;
            expect(fuel.max).toBeGreaterThanOrEqual(200);
            fuel.current = 30;
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player', fuelTo: 100 });
            const start = world.resources.get(TimeResource)!.time;
            world.step();
            const dt = world.resources.get(TimeResource)!.delta_s;
            expect(fuel.current).toBeCloseTo(30 + ASSIST_FUEL_RATE * dt, 6);
            expect(told).toEqual([]);
            stepUntilDone(world);
            expect(fuel.current).toBe(100);
            // 70 units at 30 a second: about 2.3 s (2.27 s measured).
            const took = (world.resources.get(TimeResource)!.time - start)
                / 1000;
            expect(took).toBeGreaterThan(70 / ASSIST_FUEL_RATE - 0.1);
            expect(took).toBeLessThan(70 / ASSIST_FUEL_RATE + 0.1);
            expect(told).toEqual([{ to: 'player', helper: 'target',
                repair: false }]);
            // At 100 the pilot needs nothing: a second request is no errand.
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });

    it('the transfer PAUSES while the client is out of range, and the '
        + 'helper comes back for it (GUESS)', async () => {
            const { world, addShip } = await makeWorld();
            const fuel = player(world).components.get(FuelComponent)!;
            fuel.current = 0;
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            world.step();
            const partial = fuel.current;
            expect(partial).toBeGreaterThan(0);
            // The client is suddenly 1,000 px off.
            const movement = player(world).components
                .get(MovementStateComponent)!;
            movement.position = new Position(1060, 0);
            world.step();
            expect(fuel.current).toBe(partial);
            expect(target(world).components.get(MovementStateComponent)!
                .accelerating).toBe(1);
            movement.position = new Position(60, 30);
            stepUntilDone(world);
            expect(fuel.current).toBe(100);
        });

    it('does not repair a client that was destroyed while help was on the '
        + 'way: the errand ends, the wreck stays a wreck', async () => {
            const { world, addShip } = await makeWorld();
            const p = player(world);
            p.components.set(DisabledComponent, { repairAt: null });
            const armor = p.components.get(ArmorComponent)!;
            armor.current = 1;
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            // Finished off before the helper (alongside) can act: the
            // death sequence is under way.
            armor.current = 0;
            p.components.set(ExplodingComponent,
                world.resources.get(TimeResource)!.time + 10_000);
            world.step();
            expect(armor.current).toBe(0);
            expect(p.components.has(DisabledComponent)).toBeTrue();
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });

    it('YIELDS to a jump sequence, and picks the errand back up if the ' +
        'jump is cancelled', async () => {
            // AssistBehaviorSystem writes turnTo/accelerating, so it is a
            // movement writer like FormationSystem, NpcSteeringSystem and
            // EscortCommandBehaviorSystem — all of which stand down for a
            // ship committed to a hyperspace jump, which has to hold still
            // for its spin-up and hold its heading through the burn. This
            // is the same bail, for the same reason.
            const { world, addShip } = await makeWorld();
            const p = player(world);
            p.components.set(DisabledComponent, { repairAt: null });
            const armor = p.components.get(ArmorComponent)!;
            armor.current = 1;
            // Alongside, so the ONLY thing that can stop it rendering
            // assistance this tick is the jump.
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            // A jump held in spin-up: stageStart is absent, so the stage
            // never times out and the sequence parks there.
            target(world).components.set(JumpComponent, {
                stage: 'spinup', direction: 0, to: 'test:elsewhere',
            });
            world.step();

            expect(p.components.get(ArmorComponent)!.current).toBe(1);
            // The errand is KEPT, not abandoned: a cancelled jump must put
            // the helper straight back to work rather than strand a client
            // that is still waiting.
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });

            // Cancel the jump the way JumpDisableCancelSystem does.
            target(world).components.delete(JumpComponent);
            world.step();
            expect(p.components.get(ArmorComponent)!.current)
                .toBe(repairedArmor(p.components.get(ArmorComponent)!.max,
                    p.components.get(ShipDataComponent)!
                        .disableArmorFraction));
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });
});

/**
 * #297 and its ruling: "Hostility in the hailing channel should reflect the
 * iff of that ship, not the government stance." applyHail used to read only
 * the NPC-posture half of the corners' tier 3 (target on the player AND mode
 * 'attack'); it now asks hostility.ts's isIffHostile, the predicate the
 * corners paint with. The load-bearing difference is tier 3b, RECENT
 * AGGRESSION: a ship that shot the player inside AGGRESSION_WINDOW_MS is red
 * in the corners even after it breaks its lock and runs.
 */
describe('applyHail: hostility is the ship\'s IFF (ruling #297)', () => {
    /** A neutral-govt warship that shot the player and is now FLEEING. */
    async function fleeingAggressor(govt: string, shotAgoMs: number) {
        const made = await makeWorld();
        const { world, addShip } = made;
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: govt });
            ship.components.set(NpcComponent, { aiType: 3, mode: 'flee' });
            ship.components.set(TargetComponent, { target: undefined });
        });
        const now = world.resources.get(TimeResource)!.time;
        player(world).components.set(AggressionComponent, new Map([
            ['target', { at: now - shotAgoMs, damage: 120, hostile: true }],
        ]));
        return made;
    }

    it('refuses assistance from a fleeing RECENT AGGRESSOR', async () => {
        // The corners are red (tier 3b); the channel offers Beg For Mercy,
        // not Request Assistance, so the sim must refuse the errand too —
        // otherwise the ship that just disabled the player flies over and
        // repairs them.
        const { world } = await fleeingAggressor('test:meek', 0);
        applyHail(world, PEER, { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.has(AssistingComponent)).toBeFalse();
    });

    it('takes a bribe from a fleeing recent aggressor whose govt bargains',
        async () => {
            const { world } = await fleeingAggressor('test:armed', 0);
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            // 'target' asks its channel-0 mood's price (armed is not a
            // 0x8000 govt; reference "R7 bribe price, wave 22").
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(100_000 - fuelSaleTerms('target', 0).base);
            expect(target(world).components.get(NpcComponent)!.pacifiedFrom)
                .toBe('player');
        });

    it('assists again once the aggression window has passed', async () => {
        const { world } = await fleeingAggressor('test:meek',
            AGGRESSION_WINDOW_MS);
        applyHail(world, PEER, { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.get(AssistingComponent))
            .toEqual({ client: 'player' });
    });

    it('takes no bribe once the window has passed (not IFF-hostile)',
        async () => {
            const { world } = await fleeingAggressor('test:armed',
                AGGRESSION_WINDOW_MS);
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(100_000);
        });

    it('refuses assistance from an ESCORT engaging the player', async () => {
        // An escort holding its leader's perimeter against us (command
        // 'defend', TargetComponent on us) is red in the corners before its
        // first shot lands; it is no rescuer either.
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(TargetComponent, { target: 'player' });
            ship.components.set(EscortCommandComponent,
                { command: 'defend', target: 'player' });
        });
        applyHail(world, PEER, { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.has(AssistingComponent)).toBeFalse();
    });

    it('takes no bribe from a non-bribing govt: the plea is refused',
        async () => {
            // Beg For Mercy is OFFERED to every IFF-hostile ship now, so the
            // press can reach the sim for a govt that does not bargain; it
            // must cost nothing and change nothing.
            const { world } = await fleeingAggressor('test:meek', 0);
            applyHail(world, PEER, { kind: 'bribe', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(100_000);
            expect(target(world).components.get(NpcComponent)!.pacifiedFrom)
                .toBeUndefined();
        });
});

/**
 * Ruling #297: "Some ships don't respond to hails at all (no hailing channel
 * appears), like the krypt pod and wraith." The dialog never opens for one,
 * and the sim refuses anything a tampered client sends at one.
 */
describe('applyHail: a ship that does not answer hails', () => {
    it('neither assists nor bargains (gövt 0x0001 + 0x0008, the Krypt)',
        async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:krypt' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });

    it('refuses a class that INHERITS Can\'t-hail (the gövt 159 Wraith)',
        async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            }, 'test:wraith');
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });
});

/**
 * Ruling #297 (2026-11-23): the comm channel uses the shared hostility
 * rule, its record tier included — and since ruling #376 that tier is the
 * law of the CURRENT system (reference A14): a criminal is hunted, and so
 * can only beg, where his record's government's law runs, and nowhere else.
 */
describe('applyHail: a criminal record counts by the local law (#297/A14)',
    () => {
        const LAWFUL = 'test:lawful';

        /** A lawful, bribe-taking warship; the player (disabled) is -500
         * with its govt; the system 'test:system' is owned by `owner`. */
        async function criminalWorld(owner: string | null) {
            const made = await makeWorld();
            const { world, addShip } = made;
            const gameData = world.resources.get(
                SimulationGameDataResource) as unknown as MockGameData;
            const lawful = getDefaultGovtData();
            lawful.id = LAWFUL;
            lawful.crimeTol = 10;
            lawful.flags.warshipsTakeBribes = true;
            gameData.data.Govt.map.set(LAWFUL, lawful);
            await gameData.data.Govt.get(LAWFUL);
            gameData.data.System.map.set('test:system',
                { ...getDefaultSystemData(), id: 'test:system', govt: owner });
            // Re-got, so the synchronous caches applyHail reads see it.
            await gameData.data.System.get('test:system');
            // Criminal IN this system (records are per system, #380).
            player(world).components.set(LegalRecordsComponent,
                new Map([['test:system', -500]]));
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: LAWFUL });
                ship.components.set(NpcComponent, { aiType: 3 });
                ship.components.set(TargetComponent, { target: undefined });
            });
            return made;
        }

        it('in its government\'s own space: no help, and it takes a bribe',
            async () => {
                const { world } = await criminalWorld(LAWFUL);
                applyHail(world, PEER,
                    { kind: 'requestAssistance', target: 'target' });
                expect(target(world).components.has(AssistingComponent))
                    .toBeFalse();
                applyHail(world, PEER, { kind: 'bribe', target: 'target' });
                expect(player(world).components.get(CreditsComponent)!.credits)
                    .toBe(100_000 - fuelSaleTerms('target', 0).base);
                expect(target(world).components.get(NpcComponent)!
                    .pacifiedFrom).toBe('player');
            });

        it('where its law does not run: it is NEUTRAL — takes no bribe, '
            + 'refuses a repair and sells fuel (H1 wave 16)', async () => {
                const { world } = await criminalWorld(null);
                applyHail(world, PEER, { kind: 'bribe', target: 'target' });
                expect(player(world).components.get(CreditsComponent)!.credits)
                    .toBe(100_000);
                // Disabled: a neutral ship's flat refusal.
                applyHail(world, PEER,
                    { kind: 'requestAssistance', target: 'target' });
                expect(target(world).components.has(AssistingComponent))
                    .toBeFalse();
                // Repaired but out of fuel: the neutral price, not a bribe
                // — and no dearer for the record (reference "H1 wave 19",
                // finding 2: no record term).
                player(world).components.delete(DisabledComponent);
                player(world).components.get(FuelComponent)!.current = 0;
                applyHail(world, PEER,
                    { kind: 'requestAssistance', target: 'target' });
                expect(player(world).components.get(CreditsComponent)!.credits)
                    .toBe(100_000 - fuelSaleTerms('target').base);
                expect(target(world).components.get(AssistingComponent))
                    .toEqual({ client: 'player', fuelTo: 100 });
            });
    });

/**
 * #332: applyHail resolved the hailer from the record's peer but took ANY
 * ship as the target — including another peer's own player ship, whose
 * AssistingComponent then had AssistBehaviorSystem steer the victim to the
 * requester and fully heal the requester on arrival. Matthew's ruling:
 * "For now, buttons pressed should just send the message to the bottom
 * left info text area on that player's screen. Nothing should take control
 * of their ship. Players can't repair each other yet."
 */
describe('applyHail: another player\'s ship (#332)', () => {
    const OTHER_PEER = 'other peer';

    /** The test world plus peer B's ship 'victim', within assist range. */
    async function twoPlayers() {
        const made = await makeWorld();
        await made.addShip('victim', 150, 0, ship => {
            ship.components.set(ControlledByComponent, { peerId: OTHER_PEER });
        });
        // Peer A is disabled and badly damaged: exactly the player the
        // exploit paid off for.
        const a = player(made.world);
        a.components.set(DisabledComponent, { repairAt: null });
        a.components.get(ArmorComponent)!.current = 1;
        return made;
    }

    function victim(world: World) {
        return world.entities.get('victim')!;
    }

    it('never marks another player\'s ship as assisting, and nobody is '
        + 'steered or healed', async () => {
            const { world } = await twoPlayers();
            const before = victim(world).components
                .get(MovementStateComponent)!;
            const turnTo = before.turnTo;
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'victim' });
            expect(victim(world).components.has(AssistingComponent))
                .toBeFalse();
            for (let i = 0; i < 5; i++) {
                world.step();
            }
            expect(player(world).components.get(ArmorComponent)!.current)
                .toBe(1);
            expect(victim(world).components.get(MovementStateComponent)!
                .turnTo).toEqual(turnTo);
        });

    it('takes no bribe from, and pacifies nothing on, a player ship',
        async () => {
            const { world } = await twoPlayers();
            // B shot A a moment ago: A sees B as IFF-hostile (tier 3b),
            // which is exactly when the dialog offers Beg For Mercy.
            const now = world.resources.get(TimeResource)!.time;
            player(world).components.set(AggressionComponent, new Map([
                ['victim', { at: now, damage: 50, hostile: true }],
            ]));
            applyHail(world, PEER, { kind: 'bribe', target: 'victim' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(100_000);
            expect(player(world).components.get(AggressionComponent)!
                .has('victim')).toBeTrue();
        });

    it('sends a message: recorded on the SENDER\'s ship, the target ship '
        + 'untouched', async () => {
            const { world } = await twoPlayers();
            const targetComponents = [...victim(world).components.keys()];
            applyHail(world, PEER, {
                kind: 'message', target: 'victim', message: 'greetings',
            });
            const sent = player(world).components.get(SentHailComponent);
            expect(sent).toEqual({
                to: 'victim', message: 'greetings', seq: 1,
                at: world.resources.get(TimeResource)!.time,
            });
            expect([...victim(world).components.keys()])
                .toEqual(targetComponents);
            expect(victim(world).components.has(SentHailComponent))
                .toBeFalse();

            // Every press is a new message, even of the same button.
            applyHail(world, PEER, {
                kind: 'message', target: 'victim', message: 'assistance',
            });
            expect(player(world).components.get(SentHailComponent))
                .toEqual(jasmine.objectContaining({
                    message: 'assistance', seq: 2,
                }));
        });

    it('records no message to an NPC, or to yourself', async () => {
        const { world, addShip } = await makeWorld();
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3 });
        });
        applyHail(world, PEER,
            { kind: 'message', target: 'target', message: 'greetings' });
        applyHail(world, PEER,
            { kind: 'message', target: 'player', message: 'greetings' });
        expect(player(world).components.has(SentHailComponent)).toBeFalse();
    });

    it('refuses assistance from another player\'s ESCORT', async () => {
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(PlayerEscortComponent,
                { player: 'their ship', deal: { kind: 'none' } } as never);
        });
        applyHail(world, PEER, { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.has(AssistingComponent)).toBeFalse();
    });

    it('refuses assistance from a ship another PEER inserted (a mission '
        + 'ship, a fighter), but not from a server-owned one', async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
                ship.components.set(MultiplayerData, { owner: OTHER_PEER });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();

            target(world).components.set(MultiplayerData, { owner: 'server' });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });
        });

    it('AssistBehaviorSystem never steers a player\'s ship, even given a '
        + 'stray AssistingComponent', async () => {
            const { world } = await twoPlayers();
            victim(world).components.set(AssistingComponent,
                { client: 'player' });
            const turnTo = victim(world).components
                .get(MovementStateComponent)!.turnTo;
            world.step();
            expect(victim(world).components.has(AssistingComponent))
                .toBeFalse();
            expect(victim(world).components.get(MovementStateComponent)!
                .turnTo).toEqual(turnTo);
            expect(player(world).components.get(ArmorComponent)!.current)
                .toBe(1);
        });
});

/**
 * Matthew's rulings of 2026-10-03: "The request assistance / beg for mercy
 * button should always be visible for ships that communicate ... They just
 * refuse to help you or make you pay" (#297), and someone's escort answers
 * "Sorry sir, I'm just an escort." (#332). The simulation half: what a
 * request DOES, re-derived from synced state.
 */
describe('applyHail: an unfriendly ship refuses or charges; an escort '
    + 'declines (rulings #297/#332)', () => {
    /** A ship of `govt` that the player has bought off: its government is
     * hostile to them, but its IFF reads neutral. */
    function boughtOff(govt: string) {
        return (ship: ReturnType<typeof makeShip>) => {
            ship.components.set(GovtComponent, { id: govt });
            ship.components.set(NpcComponent, {
                aiType: 3, pacifiedFrom: 'player',
            });
        };
    }

    it('makes the player PAY a bribe-taking unfriendly ship, then comes',
        async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 60, 0, boughtOff('test:pirate'));
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            // A 0x8000 govt's flat 20,000: the same demand a mercy plea
            // from it costs (GUESS for help).
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(80_000);
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });
            // A second Pay press while it is on its way charges nothing.
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(80_000);
        });

    it('refuses, and charges nothing, when the player cannot pay',
        async () => {
            // An empty purse is asked the 1,000 floor (shipBribePrice) and
            // cannot pay it.
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            player(world).components.set(CreditsComponent, { credits: 0 });
            await addShip('target', 60, 0, boughtOff('test:pirate'));
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(0);
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });

    it('REFUSES outright when the unfriendly govt takes no bribes',
        async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 60, 0, boughtOff('test:hater'));
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            expect(player(world).components.get(CreditsComponent)!.credits)
                .toBe(100_000);
        });

    it('lets a friendly ship help for free, as before', async () => {
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3 });
        });
        applyHail(world, PEER, { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.get(AssistingComponent))
            .toEqual({ client: 'player' });
        expect(player(world).components.get(CreditsComponent)!.credits)
            .toBe(100_000);
    });

    it('leaves an NPC flagship\'s fleet ESCORT alone — "I\'m just an escort"',
        async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('flagship', 400, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
            });
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
                ship.components.set(FormationComponent,
                    { leader: 'flagship', slot: 0 });
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            expect(target(world).components.get(FormationComponent))
                .toEqual({ leader: 'flagship', slot: 0 });
        });

    it('leaves the player\'s OWN launched bay fighter alone — "Sorry sir, I '
        + 'can\'t do that." (reference "Mission escorts and bay-fighter '
        + 'hails, missionescort")', async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            await addShip('target', 150, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 3 });
                ship.components.set(FormationComponent,
                    { leader: 'player', slot: 0 });
                ship.components.set(SourceComponent, 'player');
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });

    it('leaves a MISSION escort flying with the player alone too', async () => {
        const { world, addShip } = await makeWorld();
        player(world).components.set(DisabledComponent, { repairAt: null });
        await addShip('target', 150, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(FormationComponent,
                { leader: 'player', slot: 0 });
            ship.components.set(MissionShipComponent,
                { mission: 'nova:930', owner: 'player' });
        });
        applyHail(world, PEER, { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.has(AssistingComponent)).toBeFalse();
    });

    it('isOwnBayFighter: only a launched fighter whose escort parent is the '
        + 'hailer', () => {
            const mine = new Entity()
                .addComponent(FormationComponent, { leader: 'player', slot: 0 })
                .addComponent(SourceComponent, 'player');
            const hired = new Entity().addComponent(FormationComponent,
                { leader: 'player', slot: 0 });
            const carriers = new Entity()
                .addComponent(OwnerComponent, { owner: 'carrier' })
                .addComponent(SourceComponent, 'carrier');
            expect(isOwnBayFighter(mine, 'player')).toBeTrue();
            expect(isOwnBayFighter(hired, 'player')).toBeFalse();
            expect(isOwnBayFighter(carriers, 'player')).toBeFalse();
        });

    it('isSomeoneElsesEscort: a fleet escort, another player\'s escort and '
        + 'a bay fighter are; the hailer\'s own escort and a loner are not',
        () => {
            const fleet = new Entity().addComponent(FormationComponent,
                { leader: 'flagship', slot: 0 });
            const theirs = new Entity().addComponent(PlayerEscortComponent,
                { player: 'their ship', deal: { kind: 'none' } } as never);
            const fighter = new Entity().addComponent(OwnerComponent,
                { owner: 'carrier' });
            const mine = new Entity().addComponent(FormationComponent,
                { leader: 'player', slot: 0 });
            expect(isSomeoneElsesEscort(fleet, 'player')).toBeTrue();
            expect(isSomeoneElsesEscort(theirs, 'player')).toBeTrue();
            expect(isSomeoneElsesEscort(fighter, 'player')).toBeTrue();
            expect(isSomeoneElsesEscort(mine, 'player')).toBeFalse();
            expect(isSomeoneElsesEscort(new Entity(), 'player')).toBeFalse();
        });
});

/**
 * Reference "W1 / C1 / H1 wave 16" and "H1 wave 17", H1
 * (docs/reference_experiments.md): a NEUTRAL ship (a neutral govt, any
 * record) refuses a disabled pilot flat and SELLS a fuelless one fuel — a
 * per-ship base by mood plus 1,000 an ask, Lower Price a 3/4 counter or a
 * withdrawal (always a withdrawal on a counter), Accept Price taking the
 * price on the table at once, the ship coming over with about one jump of
 * fuel. Wave 17 overturned wave 16's guessed doubling.
 */
describe('applyHail: a NEUTRAL ship (reference H1 waves 16 and 17)', () => {
    async function neutralWorld(aiType = 1) {
        const made = await makeWorld();
        await made.addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:neutral' });
            ship.components.set(NpcComponent, { aiType, mode: 'travel' });
        });
        return made;
    }
    function fuelless(world: World) {
        player(world).components.get(FuelComponent)!.current = 0;
    }
    function credits(world: World) {
        return player(world).components.get(CreditsComponent)!.credits;
    }
    function haggle(world: World) {
        return target(world).components.get(FuelHaggleComponent)
            ?.get('player');
    }
    const assist = { kind: 'requestAssistance', target: 'target' } as const;
    const lower = { kind: 'lowerPrice', target: 'target' } as const;

    // The ship 'target' is in a good mood (base 1,000), and its first
    // Lower Price draws for 'player' go withdraw, counter, counter, withdraw
    // (hail_test pins both).
    it('the fixture ship\'s terms', () => {
        expect(fuelSaleTerms('target')).toEqual({ mood: 'good', base: 1000 });
    });

    it('refuses a disabled pilot: no errand, no charge (trader and warship)',
        async () => {
            for (const aiType of [1, 3]) {
                const { world } = await neutralWorld(aiType);
                player(world).components.set(DisabledComponent,
                    { repairAt: null });
                applyHail(world, PEER, assist);
                expect(target(world).components.has(AssistingComponent))
                    .withContext(`AI ${aiType}`).toBeFalse();
                expect(credits(world)).toBe(100_000);
            }
        });

    it('refuses a disabled pilot even when he is out of fuel too (GUESS)',
        async () => {
            const { world } = await neutralWorld();
            player(world).components.set(DisabledComponent, { repairAt: null });
            fuelless(world);
            applyHail(world, PEER, assist);
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            expect(credits(world)).toBe(100_000);
        });

    it('sells a fuelless pilot one jump of fuel for 1,000 credits, '
        + 'charged on Accept', async () => {
            const { world } = await neutralWorld();
            fuelless(world);
            const armor = player(world).components.get(ArmorComponent)!;
            armor.current = 1;
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000 - 1000);
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player', fuelTo: 100 });
            // A second Accept while it is on its way charges nothing.
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000 - 1000);
            // Alongside (60 px): the fuel flows up to one jump, and NO
            // repair.
            stepUntilDone(world);
            expect(player(world).components.get(FuelComponent)!.current)
                .toBe(100);
            expect(armor.current).toBe(1);
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
        });

    it('a warship sells fuel like the trader (reference H1 wave 17, '
        + 'finding 4)', async () => {
            const { world } = await neutralWorld(3);
            fuelless(world);
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000 - 1000);
        });

    it('Lower Price withdraws or counters with 3/4, a second press always '
        + 'withdraws, every withdrawn ask adds 1,000, and Accept takes the '
        + 'counter (reference H1 wave 17, findings 1, 3 and 4)', async () => {
            const { world } = await neutralWorld();
            fuelless(world);
            // 'target' draws counter, withdraw, counter (hail_test).
            // Ask 1, 1,000: countered with 700, then withdrawn. Nothing
            // moves but the haggle.
            applyHail(world, PEER, lower);
            expect(haggle(world)).toEqual({ asks: 0, countered: true });
            applyHail(world, PEER, lower);
            expect(credits(world)).toBe(100_000);
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            expect(haggle(world)).toEqual({ asks: 1, countered: false });
            // Ask 2, 2,000: withdrawn at once.
            applyHail(world, PEER, lower);
            expect(haggle(world)).toEqual({ asks: 2, countered: false });
            expect(credits(world)).toBe(100_000);
            // Ask 3, 3,000: countered with 2,200, and accepted at that.
            applyHail(world, PEER, lower);
            expect(haggle(world)).toEqual({ asks: 2, countered: true });
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000 - 2200);
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player', fuelTo: 100 });
            // The ask is over (GUESS: an accepted one counts like a
            // withdrawn one).
            expect(haggle(world)).toEqual({ asks: 3, countered: false });
        });

    it('the price of an uncountered later ask: base + 1,000 an ask',
        async () => {
            const { world } = await neutralWorld();
            fuelless(world);
            applyHail(world, PEER, lower);
            applyHail(world, PEER, lower);
            applyHail(world, PEER, lower);
            // Ask 3 now on the table, uncountered: 1,000 + 2 x 1,000.
            expect(haggle(world)).toEqual({ asks: 2, countered: false });
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000 - 3000);
        });

    it('two pilots haggle with one ship separately', async () => {
        const { world } = await neutralWorld();
        fuelless(world);
        // Countered, then withdrawn: the second ask, 2,000.
        applyHail(world, PEER, lower);
        applyHail(world, PEER, lower);
        target(world).components.get(FuelHaggleComponent)!
            .set('someone else', { asks: 7, countered: false });
        applyHail(world, PEER, assist);
        expect(credits(world)).toBe(100_000 - 2000);
    });

    it('Lower Price changes nothing where no fuel is on offer', async () => {
        // A healthy pilot, a disabled one, a free (roadside) helper, a ship
        // already on its way: no offer to withdraw.
        const healthy = await neutralWorld();
        applyHail(healthy.world, PEER, lower);
        expect(target(healthy.world).components.has(FuelHaggleComponent))
            .toBeFalse();

        const disabled = await neutralWorld();
        player(disabled.world).components.set(DisabledComponent,
            { repairAt: null });
        fuelless(disabled.world);
        applyHail(disabled.world, PEER, lower);
        expect(target(disabled.world).components.has(FuelHaggleComponent))
            .toBeFalse();

        const { world, addShip } = await makeWorld();
        fuelless(world);
        await addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 1 });
        });
        applyHail(world, PEER, lower);
        expect(target(world).components.has(FuelHaggleComponent)).toBeFalse();

        const coming = await neutralWorld();
        fuelless(coming.world);
        applyHail(coming.world, PEER, assist);
        // The accepted ask is over; a Lower Price after it changes nothing.
        expect(haggle(coming.world)).toEqual({ asks: 1, countered: false });
        applyHail(coming.world, PEER, lower);
        expect(haggle(coming.world)).toEqual({ asks: 1, countered: false });
    });

    it('sells nothing to a pilot who cannot pay', async () => {
        const { world } = await neutralWorld();
        fuelless(world);
        player(world).components.set(CreditsComponent, { credits: 999 });
        applyHail(world, PEER, assist);
        expect(credits(world)).toBe(999);
        expect(target(world).components.has(AssistingComponent)).toBeFalse();
    });

    it('a pilot who cannot pay: Accept Price and Lower Price change '
        + 'nothing and are not an ask (reference P1 / H1 wave 18: "You '
        + 'can\'t fool me - you can\'t afford it.")', async () => {
            const { world } = await neutralWorld(3);
            fuelless(world);
            player(world).components.set(CreditsComponent, { credits: 300 });
            applyHail(world, PEER, assist);
            applyHail(world, PEER, lower);
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(300);
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            // No ask counted: the next one still names 1,000.
            expect(haggle(world)).toBeUndefined();
            player(world).components.set(CreditsComponent, { credits: 1000 });
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(0);
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player', fuelTo: 100 });
        });

    /** A neutral ship whose own ask is `base` (4,000: a bad mood). */
    async function dearWorld(credits: number, record = 0, base = 4000) {
        const made = await makeWorld();
        const uuid = Array.from({ length: 100 }, (_, i) => `seller-${i}`)
            .find(id => fuelSaleTerms(id).base === base)!;
        await made.addShip(uuid, 150, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:neutral' });
            ship.components.set(NpcComponent, { aiType: 3, mode: 'travel' });
        });
        fuelless(made.world);
        player(made.world).components.set(CreditsComponent, { credits });
        player(made.world).components.set(LegalRecordsComponent,
            new Map([['test:system', record]]));
        return { ...made, uuid };
    }

    it('the pilot\'s CASH caps the first ask at a third, to a 1,000, never '
        + 'below 1,000 (reference H1 wave 19, finding 1; the divisor a '
        + 'GUESS inside the measured bounds)', async () => {
            // A bad-mood 4,000 ship: 10,000 -> 3,000, 7,000 -> 2,000,
            // 5,000 -> 1,000, 1,000,000 -> its own 4,000.
            for (const [cash, price] of [[10_000, 3000], [7000, 2000],
                [5000, 1000], [1_000_000, 4000]] as const) {
                const { world, uuid } = await dearWorld(cash);
                applyHail(world, PEER, { kind: 'requestAssistance', target: uuid });
                expect(credits(world)).withContext(`${cash}`)
                    .toBe(cash - price);
            }
            // The cap is on the FIRST ask: the next one adds its 1,000 on
            // top (reference P1 / H1 wave 18: 5,000 credits, 1,000 then
            // 2,000 after a withdrawal).
            const poor = await dearWorld(5000);
            const lowerIt = { kind: 'lowerPrice', target: poor.uuid } as const;
            const poorHaggle = () => poor.world.entities.get(poor.uuid)!
                .components.get(FuelHaggleComponent)?.get('player');
            // A withdrawal within two presses (a counter's second press
            // always withdraws).
            for (let i = 0; i < 2 && !poorHaggle()?.asks; i++) {
                applyHail(poor.world, PEER, lowerIt);
            }
            expect(poorHaggle()).toEqual({ asks: 1, countered: false });
            applyHail(poor.world, PEER,
                { kind: 'requestAssistance', target: poor.uuid });
            expect(credits(poor.world)).toBe(5000 - 2000);
        });

    it('NO record term: the record here moves neither the price nor the '
        + 'counter (reference H1 wave 19, findings 2 and 3: records -1 and '
        + '-9 asked a clean pilot\'s prices and got counters)', async () => {
            for (const record of [-1, -5, -9, -500, 2000]) {
                const bad = await dearWorld(1_000_000, record);
                applyHail(bad.world, PEER,
                    { kind: 'requestAssistance', target: bad.uuid });
                expect(credits(bad.world)).withContext(`${record}`)
                    .toBe(1_000_000 - 4000);
                const { world } = await neutralWorld();
                fuelless(world);
                player(world).components.set(LegalRecordsComponent,
                    new Map([['test:system', record]]));
                // 'target' counters its first ask (hail_test): a counter
                // at a negative record as at a clean one.
                applyHail(world, PEER, lower);
                expect(haggle(world)).withContext(`${record}`)
                    .toEqual({ asks: 0, countered: true });
                // 1,000 -> 700, accepted.
                applyHail(world, PEER, assist);
                expect(credits(world)).withContext(`${record}`)
                    .toBe(100_000 - 700);
            }
        });

    it('a Roadside Assistance govt refuels to the next jump, or repairs a '
        + 'disabled pilot, for free (reference "Request Assistance: the '
        + 'refuel and the repair")', async () => {
            const { world, addShip } = await makeWorld();
            player(world).components.get(FuelComponent)!.current = 30;
            await addShip('target', 60, 0, ship => {
                ship.components.set(GovtComponent, { id: 'test:meek' });
                ship.components.set(NpcComponent, { aiType: 1 });
            });
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000);
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player', fuelTo: 100 });
            // Disabled with 30 fuel: the errand is the repair alone.
            target(world).components.delete(AssistingComponent);
            player(world).components.set(DisabledComponent, { repairAt: null });
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000);
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });
        });

    it('a +2000 record changes neither the refusal nor the price '
        + '(reference H1 wave 17, findings 5 and 6)', async () => {
            const { world } = await neutralWorld(3);
            player(world).components.set(LegalRecordsComponent,
                new Map([['test:system', 2000]]));
            player(world).components.set(DisabledComponent, { repairAt: null });
            applyHail(world, PEER, assist);
            expect(target(world).components.has(AssistingComponent))
                .toBeFalse();
            player(world).components.delete(DisabledComponent);
            fuelless(world);
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000 - 1000);
        });

    /** The player's hull is of `test:friend`, an ALLY of the hailed ship's
     * `test:host` (the wave-17 Kit Fragile Ally of 317, beside 343). */
    async function alliedWorld(aiType: number) {
        const made = await makeWorld();
        const gameData = made.world.resources.get(
            SimulationGameDataResource) as unknown as MockGameData;
        const friend = getDefaultGovtData();
        friend.id = 'test:friend';
        friend.classes = [17];
        gameData.data.Govt.map.set('test:friend', friend);
        await gameData.data.Govt.get('test:friend');
        const host = getDefaultGovtData();
        host.id = 'test:host';
        host.allies = [17];
        gameData.data.Govt.map.set('test:host', host);
        await gameData.data.Govt.get('test:host');
        player(made.world).components.set(GovtComponent, { id: 'test:friend' });
        await made.addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:host' });
            ship.components.set(NpcComponent, { aiType, mode: 'travel' });
        });
        return made;
    }

    it('an ALLIED ship refuses a disabled pilot too (reference H1 wave 17, '
        + 'finding 6: "In your dreams, pal.", "Yeah, right!")', async () => {
            for (const aiType of [1, 3]) {
                const { world } = await alliedWorld(aiType);
                player(world).components.set(DisabledComponent,
                    { repairAt: null });
                applyHail(world, PEER, assist);
                expect(target(world).components.has(AssistingComponent))
                    .withContext(`AI ${aiType}`).toBeFalse();
                expect(credits(world)).toBe(100_000);
            }
        });

    it('and sells an allied pilot fuel like a neutral one (GUESS)',
        async () => {
            const { world } = await alliedWorld(1);
            fuelless(world);
            applyHail(world, PEER, assist);
            expect(credits(world)).toBe(100_000 - 1000);
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player', fuelTo: 100 });
        });

    /** The player holds a ränk 0x0400 for `test:neutral`. */
    async function rankWorld(aiType: number) {
        const made = await neutralWorld(aiType);
        const gameData = made.world.resources.get(
            SimulationGameDataResource) as unknown as MockGameData;
        const base = getDefaultRankData();
        gameData.data.Rank.map.set('test:rank', {
            ...base, id: 'test:rank', affilGovt: 'test:neutral',
            rankFlags: { ...base.rankFlags, canRequestBattleAssistance: true },
        });
        await gameData.data.Rank.get('test:rank');
        player(made.world).components.set(ActiveRanksComponent,
            new Set(['test:rank']));
        return made;
    }

    it('a ränk 0x0400 does not make a TRADER of its govt help (reference H1 '
        + 'wave 17, finding 7); its WARSHIP still comes (GUESS)', async () => {
            for (const aiType of [1, 2]) {
                const { world } = await rankWorld(aiType);
                player(world).components.set(DisabledComponent,
                    { repairAt: null });
                applyHail(world, PEER, assist);
                expect(target(world).components.has(AssistingComponent))
                    .withContext(`AI ${aiType}`).toBeFalse();
            }
            const trader = await rankWorld(1);
            fuelless(trader.world);
            applyHail(trader.world, PEER, assist);
            expect(credits(trader.world)).toBe(100_000 - 1000);

            const warship = await rankWorld(3);
            player(warship.world).components.set(DisabledComponent,
                { repairAt: null });
            applyHail(warship.world, PEER, assist);
            expect(target(warship.world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });
            expect(credits(warship.world)).toBe(100_000);
        });

    /** The player holds a ränk 0x0800 for `test:neutral`. */
    async function freeRankWorld(aiType: number) {
        const made = await neutralWorld(aiType);
        const gameData = made.world.resources.get(
            SimulationGameDataResource) as unknown as MockGameData;
        const base = getDefaultRankData();
        gameData.data.Rank.map.set('test:free', {
            ...base, id: 'test:free', affilGovt: 'test:neutral',
            rankFlags: { ...base.rankFlags, freeRefuelAndRepair: true },
        });
        await gameData.data.Rank.get('test:free');
        player(made.world).components.set(ActiveRanksComponent,
            new Set(['test:free']));
        return made;
    }

    it('a ränk 0x0800 REFUELS for free and does NOT repair (reference P1 / '
        + 'H1 wave 18, finding 4)', async () => {
            for (const aiType of [1, 3]) {
                const fuel = await freeRankWorld(aiType);
                fuelless(fuel.world);
                applyHail(fuel.world, PEER, assist);
                expect(credits(fuel.world)).withContext(`AI ${aiType}`)
                    .toBe(100_000);
                expect(target(fuel.world).components.get(AssistingComponent))
                    .withContext(`AI ${aiType}`).toEqual({ client: 'player', fuelTo: 100 });

                const disabled = await freeRankWorld(aiType);
                player(disabled.world).components.set(DisabledComponent,
                    { repairAt: null });
                applyHail(disabled.world, PEER, assist);
                expect(target(disabled.world).components
                    .has(AssistingComponent)).withContext(`AI ${aiType}`)
                    .toBeFalse();
                expect(credits(disabled.world)).toBe(100_000);
            }
        });

    it('a ränk 0x0800 makes the affiliated govt\'s ALLIES refuel for free '
        + 'too, and still nobody repairs (reference H1 wave 19, finding 5)',
        async () => {
            /** The ränk is affiliated with `test:friend`; the hailed ship
             * flies for `test:host`, its ally (alliedWorld). */
            async function allyRankWorld(aiType: number) {
                const made = await alliedWorld(aiType);
                const gameData = made.world.resources.get(
                    SimulationGameDataResource) as unknown as MockGameData;
                const base = getDefaultRankData();
                gameData.data.Rank.map.set('test:free', {
                    ...base, id: 'test:free', affilGovt: 'test:friend',
                    rankFlags: { ...base.rankFlags, freeRefuelAndRepair: true },
                });
                await gameData.data.Rank.get('test:free');
                player(made.world).components.set(ActiveRanksComponent,
                    new Set(['test:free']));
                return made;
            }
            for (const aiType of [1, 3]) {
                const fuel = await allyRankWorld(aiType);
                fuelless(fuel.world);
                applyHail(fuel.world, PEER, assist);
                expect(credits(fuel.world)).withContext(`AI ${aiType}`)
                    .toBe(100_000);
                expect(target(fuel.world).components.get(AssistingComponent))
                    .withContext(`AI ${aiType}`).toEqual({ client: 'player', fuelTo: 100 });

                const disabled = await allyRankWorld(aiType);
                player(disabled.world).components.set(DisabledComponent,
                    { repairAt: null });
                applyHail(disabled.world, PEER, assist);
                expect(target(disabled.world).components
                    .has(AssistingComponent)).withContext(`AI ${aiType}`)
                    .toBeFalse();
            }
            // A ship of a govt that is NOT allied with the affiliated one
            // still sells.
            const stranger = await neutralWorld(1);
            const gameData = stranger.world.resources.get(
                SimulationGameDataResource) as unknown as MockGameData;
            const base = getDefaultRankData();
            gameData.data.Rank.map.set('test:free', {
                ...base, id: 'test:free', affilGovt: 'test:friend',
                rankFlags: { ...base.rankFlags, freeRefuelAndRepair: true },
            });
            await gameData.data.Rank.get('test:free');
            player(stranger.world).components.set(ActiveRanksComponent,
                new Set(['test:free']));
            fuelless(stranger.world);
            applyHail(stranger.world, PEER, assist);
            expect(credits(stranger.world)).toBe(100_000 - 1000);
        });
});

describe('steerToward (assist rendezvous)', () => {
    it('heads across the system\'s wrap seam the short way', () => {
        // A helper just inside the +x edge, its client just over the seam
        // at the -x edge: 300 px ahead along +x, not 19,700 px back.
        const movement = {
            position: new Position(9850, 0),
            velocity: new Vector(0, 0),
            rotation: new Angle(0),
            accelerating: 0,
            turning: 0,
            turnBack: false,
            turnTo: null,
        } as unknown as Parameters<typeof steerToward>[0];
        steerToward(movement, { x: -9850, y: 0 });
        const heading = movement.turnTo as Angle;
        expect(heading.getUnitVector().x).toBeCloseTo(1, 9);
        expect(movement.accelerating).toBe(1);
    });
});

/**
 * Matthew (2026-11-29): "NPCs can be hailed after they jump out of the
 * system". The original refuses a hail at a ship that is jumping out
 * ("Unable to send hail - target ship is entering hyperspace.", reference
 * "Request Assistance, H1"), and the display now opens no channel to one
 * and closes a channel already open. A press already on its way when the
 * ship started to leave must do nothing either, on every peer.
 */
describe('applyHail: a ship that is leaving the system', () => {
    const LEAVING_STAGES = ['stopping', 'aligning', 'spinup', 'accelerating'] as const;

    async function disabledPlayerAndHelper() {
        const made = await makeWorld();
        player(made.world).components.set(DisabledComponent,
            { repairAt: null });
        await made.addShip('target', 60, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:meek' });
            ship.components.set(NpcComponent, { aiType: 3 });
        });
        return made;
    }

    for (const stage of LEAVING_STAGES) {
        it(`sends no help from a ship in its jump out (stage ${stage})`,
            async () => {
                const { world } = await disabledPlayerAndHelper();
                target(world).components.set(JumpComponent, {
                    stage, direction: 0, to: '', vanish: true,
                });
                applyHail(world, PEER,
                    { kind: 'requestAssistance', target: 'target' });
                expect(target(world).components.has(AssistingComponent))
                    .toBeFalse();
            });
    }

    it('still answers a ship ARRIVING in the system (not leaving)',
        async () => {
            const { world } = await disabledPlayerAndHelper();
            target(world).components.set(JumpComponent, {
                stage: 'arriving', direction: 0, to: 'test:system',
            });
            applyHail(world, PEER,
                { kind: 'requestAssistance', target: 'target' });
            expect(target(world).components.get(AssistingComponent))
                .toEqual({ client: 'player' });
        });

    it('takes no bribe from a hostile ship that is jumping out', async () => {
        const { world, addShip } = await makeWorld();
        await addShip('target', 500, 0, ship => {
            ship.components.set(GovtComponent, { id: 'test:pirate' });
            ship.components.set(NpcComponent,
                { aiType: 3, mode: 'attack', aggressor: 'player' });
            ship.components.set(TargetComponent, { target: 'player' });
            ship.components.set(JumpComponent, {
                stage: 'accelerating', direction: 0, to: '', vanish: true,
            });
        });
        applyHail(world, PEER, { kind: 'bribe', target: 'target' });
        expect(player(world).components.get(CreditsComponent)!.credits)
            .toBe(100_000);
        expect(target(world).components.get(NpcComponent)!.pacifiedFrom)
            .toBeUndefined();
    });

    it('sends no help from a ship in its death sequence', async () => {
        const { world } = await disabledPlayerAndHelper();
        target(world).components.set(ExplodingComponent,
            world.resources.get(TimeResource)!.time + 10_000);
        applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' });
        expect(target(world).components.has(AssistingComponent))
            .toBeFalse();
    });

    it('does nothing for a ship that is gone', async () => {
        const { world } = await disabledPlayerAndHelper();
        world.entities.delete('target');
        expect(() => applyHail(world, PEER,
            { kind: 'requestAssistance', target: 'target' })).not.toThrow();
        expect(player(world).components.get(CreditsComponent)!.credits)
            .toBe(100_000);
    });
});
