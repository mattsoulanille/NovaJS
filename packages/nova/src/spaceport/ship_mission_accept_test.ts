import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import {
    CargoComponent, makeShip, DisabledComponent, FuelComponent, TargetComponent,
} from '../nova_plugin/ship/index.js';
import {
    GOAL_RESCUE, MissionShipComponent, ActiveMissionType, CreditsComponent, GameDateComponent,
    MissionsComponent,
} from '../nova_plugin/player/index.js';
import { buildAcceptedMissionShips, expandMissionText } from '../nova_plugin/missions/index.js';
import {
    ActiveRanksComponent, ControlBitsComponent,
} from '../nova_plugin/ncb/index.js';
import { Stat } from '../nova_plugin/core/index.js';
import { NpcComponent } from '../nova_plugin/npc/index.js';
import { CombatRatingComponent } from '../nova_plugin/reputation/index.js';
import { MissionUniverse } from './mission_universe.js';
import {
    buildShipMissionAccept, buildShipMissionOffer,
} from './ship_mission_accept.js';

/**
 * ============================================================================
 * Taking a mission off a ship, in flight, against the real stock data
 * ============================================================================
 *
 * The two halves the display plugins glue together: resolving what a përs
 * is offering right now (buildShipMissionOffer) and turning an Accept into
 * the input record the simulation applies (buildShipMissionAccept). Driven
 * end to end against the real game files so the stock content these exist
 * for — the Refuel Traders, the Drifting Derelicts, the Escort Merchant —
 * is pinned rather than described.
 *
 * The player here is a fresh default pilot in a Shuttle (chär nova:128),
 * built exactly as mission_integration_test builds one.
 */

/** A fresh default pilot, with the mission-relevant state a session reads. */
async function makePlayer(overrides: {
    combatRating?: number,
    bits?: Iterable<number>,
    /** Defaults to the chär's Shuttle (shïp InherentAI 1, "wimpy
     * freighter" — which is what the 0x1000 offer gate keeps out). */
    shipId?: string,
} = {}): Promise<Entity> {
    const gameData = await getIntegrationGameData();
    const start = await gameData.data.PlayerStart.get('nova:128');
    const shipData =
        await gameData.data.Ship.get(overrides.shipId ?? start.ship);
    const entity = makeShip(shipData);
    entity.components.set(GameDateComponent, { ...start.date });
    entity.components.set(CreditsComponent, { credits: start.credits });
    entity.components.set(ControlBitsComponent, new Set(overrides.bits ?? []));
    entity.components.set(ActiveRanksComponent, new Set());
    entity.components.set(MissionsComponent, new Map());
    entity.components.set(CargoComponent, new Map());
    entity.components.set(CombatRatingComponent,
        { kills: overrides.combatRating ?? 0 });
    return entity;
}

/** shïp nova:138 "Argosy", InherentAI 2 (a "beefy freighter"). */
const ARGOSY = 'nova:138';
/** shïp nova:164 "Raven", InherentAI 3 (a warship). */
const RAVEN = 'nova:164';
/** shïp nova:167 "Viper", InherentAI 4 (an interceptor). */
const VIPER = 'nova:167';
/** The system to stand the in-flight offer context in: sÿst nova:128
 * (Sol), whose Port Kane is the stellar stellarInSystem picks for it. */
const HERE = 'nova:128';
/** sÿst nova:284 Smada: Auroran (gövt 129, so përs 181/182/183 can drift
 * there) and without a single stellar. */
const EMPTY_SYSTEM = 'nova:284';

async function universeFor() {
    const gameData = await getIntegrationGameData();
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    return { gameData, universe };
}

describe('buildShipMissionOffer (what a përs is offering right now)', () => {
    it('offers the Refuel Trader on a hail (përs 225 -> mïsn 141)',
        async () => {
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:225');
            const player = await makePlayer();
            const offer = await buildShipMissionOffer(player, pers, 'hail',
                gameData, universe);
            expect(offer).not.toBeNull();
            expect(offer!.data.id).toEqual('nova:141');
            // ShipGoal 5, frozen into the objective the accept will carry.
            expect(offer!.shipObjective?.goal).toEqual(GOAL_RESCUE);
            expect(offer!.shipObjective?.total).toEqual(1);
            // ShipSyst -6, "whatever system the player is in": null.
            expect(offer!.shipObjective?.systemId).toBeNull();
        });

    it('makes no offer on the WRONG trigger', async () => {
        // A hail-offering përs says nothing when boarded, and vice versa
        // (përs Flags 0x0200 is the only thing that decides it).
        const { gameData, universe } = await universeFor();
        const trader = await gameData.data.Pers.get('nova:225');
        const derelict = await gameData.data.Pers.get('nova:155');
        const player = await makePlayer();
        expect(await buildShipMissionOffer(player, trader, 'board',
            gameData, universe)).toBeNull();
        expect(await buildShipMissionOffer(player, derelict, 'hail',
            gameData, universe)).toBeNull();
    });

    it('offers the derelict\'s passengers on a BOARDING '
        + '(përs 155 -> mïsn 134)', async () => {
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:155');
            const player = await makePlayer();
            const offer = await buildShipMissionOffer(player, pers, 'board',
                gameData, universe);
            expect(offer).not.toBeNull();
            expect(offer!.data.id).toEqual('nova:134');
            // CargoType 6, CargoQty -2 ("abs tons ± 50%"): the survivors.
            expect(offer!.cargoType).toEqual(6);
            expect(offer!.cargoQty).toBeGreaterThan(0);
        });

    it('offers the trap on a boarding, and it cannot be refused '
        + '(përs 156 -> mïsn 133)', async () => {
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:156');
            const player = await makePlayer();
            // ShipSyst -1, "the system the mission was offered in", so
            // the offer needs to know where that is.
            const offer = await buildShipMissionOffer(player, pers, 'board',
                gameData, universe, { systemId: HERE });
            expect(offer).not.toBeNull();
            expect(offer!.data.id).toEqual('nova:133');
            expect(offer!.shipObjective?.systemId).toEqual(HERE);
            expect(offer!.data.flags.cantRefuse).toBeTrue();
            // Four pirates, jumping in, told to attack.
            expect(offer!.shipObjective?.total).toEqual(4);
            expect(offer!.shipObjective?.shipStart).toEqual(1);
            expect(offer!.shipObjective?.behavior).toEqual(0);
        });

    it('keeps the Escort Merchant away from an untested captain '
        + '(mïsn 132 AvailRating 10)', async () => {
            // The one stock ship-offered mission with a combat-rating
            // gate. A fresh pilot is refused it; a blooded one is not.
            // (Flown in an Argosy, so the spec does not lean on përs 128's
            // 0x1000, which no longer gates the offer; see below.)
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:128');
            // AvailRandom 40, so force the roll to pass either way.
            const roll = { random: () => 0 };
            expect(await buildShipMissionOffer(
                await makePlayer({ shipId: ARGOSY }), pers,
                'hail', gameData, universe, roll)).toBeNull();
            const offer = await buildShipMissionOffer(
                await makePlayer({ combatRating: 500, shipId: ARGOSY }),
                pers, 'hail', gameData, universe, roll);
            expect(offer).not.toBeNull();
            expect(offer!.data.id).toEqual('nova:132');
        });

    it('makes the offer whatever the PLAYER flies (përs Flags 0x1000)',
        async () => {
            // "Don't offer if player is flying a wimpy freighter (aiType
            // 1)": përs 128 sets it and the chär's Shuttle is InherentAI
            // 1. GUESS by analogy with the measured board case (0x4000 on
            // the Derelict Decoy did not stop the offer from any hull).
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:128');
            expect(pers.flags.noMissionIfWimpyTrader).toBeTrue();
            const roll = { random: () => 0 };
            expect(await buildShipMissionOffer(
                await makePlayer({ combatRating: 500 }), pers, 'hail',
                gameData, universe, roll)).not.toBeNull();
        });

    it('springs the Derelict Decoy on a WARSHIP and an INTERCEPTOR '
        + '(përs Flags 0x4000; the 2026-11-28 playtest report)',
        async () => {
            // The playtest: a disabled "Drifting Derelict" boarded from a
            // combat hull opened the plunder dialog. përs 156/157/182/183
            // all set 0x4000 ("Don't offer if player is flying a warship"),
            // but on the original, boarded from AI 1, AI 3 and AI 4 hulls,
            // the decoy offered the trap every time (reference "Boarding a
            // Drifting Derelict").
            const { gameData, universe } = await universeFor();
            for (const id of ['nova:156', 'nova:157', 'nova:182',
                'nova:183']) {
                const decoy = await gameData.data.Pers.get(id);
                expect(decoy.flags.noMissionIfWarship).withContext(id)
                    .toBeTrue();
                for (const shipId of [RAVEN, VIPER, ARGOSY]) {
                    const hull = await gameData.data.Ship.get(shipId);
                    const offer = await buildShipMissionOffer(
                        await makePlayer({ shipId }), decoy, 'board',
                        gameData, universe, { systemId: HERE });
                    expect(offer?.data.id)
                        .withContext(`${id} in AI ${hull.inherentAI}`)
                        .toEqual('nova:133');
                }
            }
        });

    it('springs the Derelict Decoy in a system with NO stellar '
        + '(the 2026-12-21 playtest report)', async () => {
            // Matthew boarded a "Drifting Derelict" (a Shuttle, përs 182)
            // in an empty system and got the plunder dialog. The in-flight
            // offer borrows a stellar from the system to stand on, and a
            // stellar-less system has none, so ShipSyst -1 ("the system
            // the mission was offered in") had no system to resolve to
            // and the offer was dropped: in 28 of the 90 Auroran systems
            // përs 182/183 can appear in, and 4 of përs 157's 76. The
            // offering system is now named outright.
            const { gameData, universe } = await universeFor();
            const system = await gameData.data.System.get(EMPTY_SYSTEM);
            expect(system.planets).withContext('no stellar').toEqual([]);
            for (const id of ['nova:182', 'nova:183']) {
                const decoy = await gameData.data.Pers.get(id);
                const player = await makePlayer({ shipId: RAVEN });
                const offer = await buildShipMissionOffer(player, decoy,
                    'board', gameData, universe, { systemId: EMPTY_SYSTEM });
                expect(offer?.data.id).withContext(id).toEqual('nova:133');
                // The pirates jump into THIS system.
                expect(offer!.shipObjective?.systemId).withContext(id)
                    .toEqual(EMPTY_SYSTEM);
                const accept = await buildShipMissionAccept(player, offer!,
                    gameData, universe,
                    { offeredBy: 'npc:derelict', systemId: EMPTY_SYSTEM });
                expect(accept?.record.autoAborted).withContext(id).toBeTrue();
                const ships = await buildAcceptedMissionShips('nova:133',
                    accept!.shipSource, 'player', EMPTY_SYSTEM, gameData,
                    universe);
                expect(ships.length).withContext(id).toEqual(4);
            }
        });

    it('offers the derelict\'s passengers in a system with no stellar too '
        + '(përs 181 -> mïsn 134)', async () => {
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:181');
            const offer = await buildShipMissionOffer(await makePlayer(),
                pers, 'board', gameData, universe,
                { systemId: EMPTY_SYSTEM });
            expect(offer?.data.id).toEqual('nova:134');
        });

    it('is not offered below 100 units of fuel (mïsn Flags 0x0008)',
        async () => {
            // "(mission won't be offered if player has less than 100 units
            // of fuel)": with 30 units the trader would take the 30, pay
            // 2000 and leave the exploit open.
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:225');
            const low = await makePlayer();
            low.components.set(FuelComponent,
                new Stat({ current: 30, recharge: 0, max: 600 }));
            expect(await buildShipMissionOffer(low, pers, 'hail',
                gameData, universe)).toBeNull();
            const enough = await makePlayer();
            enough.components.set(FuelComponent,
                new Stat({ current: 100, recharge: 0, max: 600 }));
            expect(await buildShipMissionOffer(enough, pers, 'hail',
                gameData, universe)).not.toBeNull();
        });

    it('respects AvailBits: !b424 silences every one of them', async () => {
        // All 13 stock ship-offered missions gate on control bit 424
        // being CLEAR (mïsn 132's AvailBits is "!b424", and the rest
        // match); setting it takes the whole set off the table.
        const { gameData, universe } = await universeFor();
        const pers = await gameData.data.Pers.get('nova:225');
        const player = await makePlayer({ bits: [424] });
        expect(await buildShipMissionOffer(player, pers, 'hail',
            gameData, universe)).toBeNull();
    });

    it('does not offer a mission the player already has', async () => {
        const { gameData, universe } = await universeFor();
        const pers = await gameData.data.Pers.get('nova:225');
        const player = await makePlayer();
        const first = await buildShipMissionOffer(player, pers, 'hail',
            gameData, universe);
        const accept = await buildShipMissionAccept(player, first!,
            gameData, universe, { offeredBy: 'npc:trader' });
        // The accept was resolved against a DETACHED copy, so the mirror
        // is untouched — put the mission on the player the way the
        // simulation would, and the offer stops.
        player.components.get(MissionsComponent)!
            .set('nova:141', accept!.active!);
        expect(await buildShipMissionOffer(player, pers, 'hail',
            gameData, universe)).toBeNull();
    });

    it('expands <OSN> to the offering ship\'s name', async () => {
        // The wildcard that only works "when offering a mission from a
        // ship" (EVN Bible). Every stock hail quote opens with it.
        const { gameData } = await universeFor();
        const pers = await gameData.data.Pers.get('nova:155');
        expect(pers.hailQuote).toContain('Derelict vessel:');
        expect(expandMissionText('<OSN>: adrift.',
            { offeringShipName: pers.name }))
            .toEqual('Drifting Derelict: adrift.');
        // With no offering ship it degrades rather than leaving a tag.
        expect(expandMissionText('<OSN>: adrift.', {}))
            .toEqual('Unidentified ship: adrift.');
    });
});

describe('AvailRandom on a ship offer: one roll per system visit '
    + '(Matthew\'s 2026-11-28 "Deep Rover" report)', () => {
    // "Deep Rover dude said he had missions for me if I hailed him. He did
    // not (just showed regular hail)." përs 188 Deep Rover advertises mïsn
    // 135 (AvailRandom 30) with 0x0400 ("Don't show quote when ship's
    // LinkMission is not available"). The quote's availability check used
    // to force the roll to pass while the hail rolled afresh, so 70% of
    // hails after "hail me if you're interested" opened the plain comm
    // dialog. Both now read the visit's roll (OfferRolls).
    const ROVER = 'nova:188';
    const RUSH = 'nova:135';

    async function rover() {
        const { gameData, universe } = await universeFor();
        const pers = await gameData.data.Pers.get(ROVER);
        // An Argosy: mïsn 135 is not offered to a hold that cannot take
        // its 5-15 t (mïsn Flags2 0x0001).
        const player = await makePlayer({ shipId: ARGOSY });
        return { gameData, universe, pers, player };
    }

    it('pins the data: Deep Rover advertises a 30% mission on a hail',
        async () => {
            const { pers, universe } = await rover();
            expect(pers.name).toEqual('Deep Rover');
            expect(pers.linkMission).toEqual(RUSH);
            expect(pers.flags.offerMissionOnBoarding).toBeFalse();
            expect(pers.flags.hailOnlyWhenMissionAvailable).toBeTrue();
            expect(pers.hailQuote).toContain('hail me if you\'re interested');
            expect(universe.getMission(RUSH)!.availRandom).toEqual(30);
        });

    it('a roll that failed for the visit fails every hail of it',
        async () => {
            const { gameData, universe, pers, player } = await rover();
            const rolls = new Map([[RUSH, 30]]);
            for (let hail = 0; hail < 3; hail++) {
                // A fresh draw would pass (0 < 30); the visit's roll wins.
                expect(await buildShipMissionOffer(player, pers, 'hail',
                    gameData, universe,
                    { systemId: HERE, rolls, random: () => 0 }))
                    .withContext(`hail ${hail}`).toBeNull();
            }
        });

    it('a roll that passed for the visit offers on every hail of it',
        async () => {
            const { gameData, universe, pers, player } = await rover();
            const rolls = new Map([[RUSH, 29.9]]);
            for (let hail = 0; hail < 3; hail++) {
                // A fresh draw would fail (99 >= 30); the visit's roll wins.
                const offer = await buildShipMissionOffer(player, pers,
                    'hail', gameData, universe,
                    { systemId: HERE, rolls, random: () => 0.99 });
                expect(offer?.data.id).withContext(`hail ${hail}`)
                    .toEqual(RUSH);
            }
        });

    it('the first resolution rolls and keeps it: the advertisement and the '
        + 'hail agree', async () => {
            const { gameData, universe, pers, player } = await rover();
            for (const draw of [0.1, 0.9]) {
                const rolls = new Map<string, number>();
                // The advertisement's check (the 0x0400 gate) comes first
                // and makes the visit's draw...
                const quoted = await buildShipMissionOffer(player, pers,
                    'hail', gameData, universe,
                    { systemId: HERE, rolls, random: () => draw });
                expect(rolls.get(RUSH)).toEqual(draw * 100);
                // ...and a hail, whatever it would draw, gets its answer.
                const hailed = await buildShipMissionOffer(player, pers,
                    'hail', gameData, universe,
                    { systemId: HERE, rolls, random: () => 1 - draw });
                expect(hailed !== null).withContext(`draw ${draw}`)
                    .toEqual(quoted !== null);
                expect(quoted !== null).withContext(`draw ${draw}`)
                    .toEqual(draw * 100 < 30);
            }
        });
});

describe('buildShipMissionAccept (the input record)', () => {
    it('bakes the Refuel Trader\'s deferred auto-abort into the mission',
        async () => {
            // mïsn Flags 0x0001 with ShipGoal 5 is the DEFERRED kind: the
            // mission becomes active so its hulk can be found, and aborts
            // when the player boards it. The two numeric effects the
            // simulation applies on that boarding ride the ActiveMission.
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:225');
            const player = await makePlayer();
            const offer = await buildShipMissionOffer(player, pers, 'hail',
                gameData, universe);
            const accept = await buildShipMissionAccept(player, offer!,
                gameData, universe, {
                offeredBy: 'npc:trader', offeredByFate: 'replace',
            });
            expect(accept).not.toBeNull();
            expect(accept!.record.missionId).toEqual('nova:141');
            expect(accept!.record.autoAborted).toBeUndefined();
            expect(accept!.record.offeredBy).toEqual('npc:trader');
            expect(accept!.record.offeredByFate).toEqual('replace');
            expect(accept!.active!.autoAbortOnBoard).toBeTrue();
            // mïsn Flags2 0x0002 PayVal 2000, mïsn Flags 0x0008 100 fuel.
            expect(accept!.active!.autoAbortPay).toEqual(2000);
            expect(accept!.active!.autoAbortFuel).toEqual(100);
            // Nothing is paid at ACCEPT: the 2000 comes on the boarding.
            expect(accept!.record.creditsDelta).toBeUndefined();
            // OnAccept is "Q25057" — Qxxx is "make the player immediately
            // leave (absquatulate) whatever stellar he's landed on,
            // showing a message from STR# ID xxx" (EVN Bible). The player
            // is in flight, landed on nothing, so it changes no player
            // state and the record carries no bits at all.
            expect(accept!.record.bitsSet).toBeUndefined();
        });

    it('never writes to the display\'s mirror of the player', async () => {
        // The whole reason the accept runs against a detached copy: the
        // display world's player entity is a one-way mirror the next
        // simulation frame overwrites.
        const { gameData, universe } = await universeFor();
        const pers = await gameData.data.Pers.get('nova:155');
        const player = await makePlayer();
        const offer = await buildShipMissionOffer(player, pers, 'board',
            gameData, universe);
        await buildShipMissionAccept(player, offer!, gameData, universe,
            { offeredBy: 'npc:derelict' });
        expect(player.components.get(MissionsComponent)!.size).toEqual(0);
        expect(player.components.get(CargoComponent)!.size).toEqual(0);
    });

    it('carries the derelict\'s survivors as a cargo delta '
        + '(mïsn 134, PickupMode 0)', async () => {
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:155');
            const player = await makePlayer();
            const offer = await buildShipMissionOffer(player, pers, 'board',
                gameData, universe);
            const accept = await buildShipMissionAccept(player, offer!,
                gameData, universe, { offeredBy: 'npc:derelict' });
            expect(accept!.record.cargoDelta?.length).toEqual(1);
            const [, tons] = accept!.record.cargoDelta![0];
            expect(tons).toEqual(offer!.cargoQty);
            // No fate: a boarded derelict keeps floating there.
            expect(accept!.record.offeredByFate).toBeUndefined();
        });

    it('turns the Derelict Decoy into an auto-aborted record that still '
        + 'carries its ambush (mïsn 133)', async () => {
            // An IMMEDIATE auto-abort never becomes an active mission, so
            // the record says `autoAborted` and carries a null mission —
            // but the four pirates are the whole content and must survive
            // the trip.
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:156');
            const player = await makePlayer();
            const offer = await buildShipMissionOffer(player, pers, 'board',
                gameData, universe, { systemId: HERE });
            const accept = await buildShipMissionAccept(player, offer!,
                gameData, universe,
                { offeredBy: 'npc:derelict', systemId: HERE });
            expect(accept).not.toBeNull();
            expect(accept!.record.autoAborted).toBeTrue();
            expect(accept!.record.mission).toBeNull();
            expect(accept!.active).toBeUndefined();
            // The ship source falls back to the OFFER's frozen objective,
            // which is where the pirates live once the mission is gone.
            expect(accept!.shipSource.shipObjective?.total).toEqual(4);

            const ships = await buildAcceptedMissionShips('nova:133',
                accept!.shipSource, 'player', HERE, gameData, universe);
            expect(ships.length).toEqual(4);
            for (const ship of ships) {
                // ShipBehav 0, "always attack the player".
                expect(ship.components.get(NpcComponent)?.aggressor)
                    .toEqual('player');
                expect(ship.components.get(TargetComponent)?.target)
                    .toEqual('player');
                expect(ship.components.get(MissionShipComponent)?.mission)
                    .toEqual('nova:133');
            }
        });

    it('carries an auto-abort\'s DatePostInc and its NEGATIVE PayVal '
        + 'across the wire', async () => {
            // PLUG-IN REACHABILITY, pinned with stock data: mïsn nova:609
            // (the "Drop Bear" trap) is autoAbort + applyPayOnAutoAbort
            // with PayVal -40002 and DatePostInc 14, but AvailLoc 3, so
            // no stock përs offers it. A plug-in that pointed a përs's
            // LinkMission at a mission of this shape used to lose BOTH
            // effects on the in-flight path: the record diffed credits,
            // bits, ranks, cargo and outfits but not the calendar, and
            // acceptOffer discarded every negative PayVal outright.
            const { gameData, universe } = await universeFor();
            const player = await makePlayer();
            expect(player.components.get(CreditsComponent)!.credits)
                .toEqual(25000);
            const accept = await buildShipMissionAccept(player, {
                data: universe.getMission('nova:609')!,
                travelPlanet: null, returnPlanet: null,
                cargoType: -1, cargoQty: 0, acceptable: true,
            }, gameData, universe,
                { offeredBy: 'npc:drop-bear', systemId: HERE });
            expect(accept).not.toBeNull();
            expect(accept!.record.autoAborted).toBeTrue();
            // 2% of the chär's 25000 credits.
            expect(accept!.record.creditsDelta).toEqual(-500);
            expect(accept!.record.dateDelta).toEqual(14);
            // The display's mirror is still a mirror.
            expect(player.components.get(CreditsComponent)!.credits)
                .toEqual(25000);
            expect(player.components.get(GameDateComponent))
                .toEqual((await gameData.data.PlayerStart.get('nova:128'))
                    .date);
        });

    it('carries an immediate auto-abort\'s OnAbort ranks (nova:909 '
        + '"Eamon Boarding", `K152 L138`)', async () => {
            // The whole consequence of boarding Eamon — Sworn Enemy of the
            // Wild Geese granted, Knight of Red Branch revoked — lives in
            // OnAbort, which the immediate auto-abort used to skip.
            const { gameData, universe } = await universeFor();
            const player = await makePlayer();
            player.components.set(ActiveRanksComponent,
                new Set(['nova:138']));
            const accept = await buildShipMissionAccept(player, {
                data: universe.getMission('nova:909')!,
                travelPlanet: null, returnPlanet: null,
                cargoType: -1, cargoQty: 0, acceptable: true,
            }, gameData, universe,
                { offeredBy: 'npc:eamon', systemId: HERE });
            expect(accept).not.toBeNull();
            expect(accept!.record.autoAborted).toBeTrue();
            expect(accept!.record.bitsSet).toEqual([801]);
            // The bits the in-flight ships are built under are the ones
            // AFTER the accept (shïp AppearOn, #140), and the mirror's
            // own set is untouched.
            expect(accept!.bits.has(801)).toBeTrue();
            expect(player.components.get(ControlBitsComponent)!.has(801))
                .toBeFalse();
            expect(accept!.record.ranksGranted).toEqual(['nova:152']);
            expect(accept!.record.ranksRevoked).toEqual(['nova:138']);
        });

    it('carries the missions an OnAccept starts and ends, and the record '
        + 'change that ending one makes', async () => {
            // Stock has no AvailLoc 2 mission whose OnAccept starts another
            // (arpia's "Pro-death" cascade does), so the shape is pinned on
            // a stock mission with a doctored OnAccept: `S128` starts
            // "Delivery to Earth" and `F614` fails an active enforcement
            // squad (CompGovt 128, CompReward 2: failure costs half, -1).
            const { gameData, universe } = await universeFor();
            const player = await makePlayer();
            player.components.get(MissionsComponent)!.set('nova:614', {
                id: 'nova:614', acceptedDay: 0, acceptedAt: 'nova:128',
                travelPlanet: null, returnPlanet: null, cargoType: -1,
                cargoQty: 0, cargoLoaded: false, travelDone: false,
                deadlineDay: null,
            });
            const accept = await buildShipMissionAccept(player, {
                data: {
                    ...universe.getMission('nova:909')!,
                    onAccept: 'b801 S128 F614',
                },
                travelPlanet: null, returnPlanet: null,
                cargoType: -1, cargoQty: 0, acceptable: true,
            }, gameData, universe,
                { offeredBy: 'npc:eamon', systemId: HERE });
            expect(accept).not.toBeNull();
            const record = accept!.record;
            expect(record.missionsEnded).toEqual(['nova:614']);
            expect(record.missionsStarted?.length).toEqual(1);
            const [id, started] = record.missionsStarted![0];
            expect(id).toEqual('nova:128');
            const decoded = ActiveMissionType.decode(started);
            expect(decoded._tag).toEqual('Right');
            if (decoded._tag === 'Right') {
                expect(decoded.right.returnPlanet).toEqual('nova:128');
            }
            // The failure's -1, in every Federation system (records are
            // per system, ruling #380; the CompGovt's failure reaches all
            // of its systems), each read over its InitialRec on both
            // sides, so the delta is exactly -1.
            const geography = universe.legalGeography();
            const fedSystems = geography.systemIds.filter(
                id => geography.system(id)!.govt === 'nova:128');
            expect(fedSystems).toContain('nova:128');
            expect(record.recordsDelta!).toEqual(
                fedSystems.map(id => [id, -1] as [string, number]));
            // The mirror is untouched.
            expect(player.components.get(MissionsComponent)!.has('nova:614'))
                .toBeTrue();
        });

    it('refuses an accept the machinery itself refuses', async () => {
        // The 16-mission cap, re-checked at accept time against the
        // CURRENT state rather than the frozen offer.
        const { gameData, universe } = await universeFor();
        const pers = await gameData.data.Pers.get('nova:225');
        const player = await makePlayer();
        const offer = await buildShipMissionOffer(player, pers, 'hail',
            gameData, universe);
        const missions = player.components.get(MissionsComponent)!;
        for (let i = 0; i < 16; i++) {
            missions.set(`filler:${i}`, {
                id: `filler:${i}`, acceptedDay: 0, acceptedAt: 'nova:128',
                travelPlanet: null, returnPlanet: null, cargoType: -1,
                cargoQty: 0, cargoLoaded: false, travelDone: false,
                deadlineDay: null,
            });
        }
        expect(await buildShipMissionAccept(player, offer!, gameData,
            universe, { offeredBy: 'npc:trader', offeredByFate: 'replace' }))
            .toBeNull();
    });

    it('aborts the same rescue mission at once when the përs is NOT '
        + 'replaced (no deferral without përs 0x0040)', async () => {
            // The Bible defers a board/rescue auto-abort only "If the
            // mission is one in which a special ship replaces a përs
            // ship"; the original aborted a no-përs one immediately
            // (reference #320 item 3 wave 11).
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:225');
            const player = await makePlayer();
            const offer = await buildShipMissionOffer(player, pers, 'hail',
                gameData, universe);
            const accept = await buildShipMissionAccept(player, offer!,
                gameData, universe, { offeredBy: 'npc:trader' });
            expect(accept).not.toBeNull();
            expect(accept!.record.missionId).toEqual('nova:141');
            expect(accept!.record.autoAborted).toBeTrue();
            expect(accept!.active).toBeUndefined();
        });
});

describe('the Refuel Trader replacement ship (përs Flags 0x0040)', () => {
    it('spawns the WAITING rescue ship where the trader was, in the '
        + 'player\'s own system', async () => {
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:225');
            const player = await makePlayer();
            const offer = await buildShipMissionOffer(player, pers, 'hail',
                gameData, universe);
            const accept = await buildShipMissionAccept(player, offer!,
                gameData, universe, {
                offeredBy: 'npc:trader', offeredByFate: 'replace',
            });
            const { Position } = await import('nova_ecs/datatypes/position');
            const { Angle } = await import('nova_ecs/datatypes/angle');
            const { Vector } = await import('nova_ecs/datatypes/vector');
            const where = new Position(1234, -567);
            const ships = await buildAcceptedMissionShips('nova:141',
                accept!.shipSource, 'player', 'nova:128', gameData, universe,
                {
                    replace: {
                        position: where, rotation: new Angle(1),
                        velocity: new Vector(0, 0),
                        preferShipId: pers.ship,
                    },
                });
            expect(ships.length).toEqual(1);
            const { MovementStateComponent } =
                await import('nova_ecs/plugins/movement_plugin');
            const movement = ships[0].components.get(MovementStateComponent)!;
            // In the trader's berth, not scattered by ShipStart 0.
            expect(movement.position.x).toEqual(1234);
            expect(movement.position.y).toEqual(-567);
            // Not the Bible's ShipGoal-5 hulk: the original's replacement
            // reads "Waiting" from the accept on (reference "The deferred
            // (përs) auto-abort (R16), wave 43"; "The Refuel Trader rescue",
            // 2026-11-27), held in the system until it is boarded.
            expect(ships[0].components.has(DisabledComponent)).toBeFalse();
            const { waitingForRescue } =
                await import('../nova_plugin/npc/index.js');
            expect(waitingForRescue(ships[0])).toBeTrue();
        });

    it('keeps the përs\'s own ship class when the ShipDude contains it',
        async () => {
            // Bible, përs Flags 0x0040: "if the mission's SpecialShip düde
            // type contains the përs ship's ship type in it, the
            // SpecialShip that's created will be of the same type as the
            // përs ship, regardless of the probabilities in the düde
            // resource. This is to prevent a përs ship from accidentally
            // morphing into another ship type before the player's eyes."
            //
            // The stock case is mïsn 132: përs 128 "Terrapin" flies shïp
            // nova:136 (Terrapin), and the mission's ShipDude nova:259
            // ("Lone idiot in terrapin") produces exactly that hull.
            const { gameData, universe } = await universeFor();
            const pers = await gameData.data.Pers.get('nova:128');
            expect(pers.ship).toEqual('nova:136');
            const player = await makePlayer(
                { combatRating: 500, shipId: ARGOSY });
            const offer = await buildShipMissionOffer(player, pers, 'hail',
                gameData, universe, { systemId: HERE, random: () => 0 });
            const accept = await buildShipMissionAccept(player, offer!,
                gameData, universe, {
                offeredBy: 'npc:terrapin', offeredByFate: 'replace',
            });
            const { Position } = await import('nova_ecs/datatypes/position');
            const { Angle } = await import('nova_ecs/datatypes/angle');
            const { Vector } = await import('nova_ecs/datatypes/vector');
            const ships = await buildAcceptedMissionShips('nova:132',
                accept!.shipSource, 'player', 'nova:128', gameData, universe,
                {
                    replace: {
                        position: new Position(0, 0), rotation: new Angle(0),
                        velocity: new Vector(0, 0), preferShipId: pers.ship,
                    },
                });
            // One special ship — the Terrapin taking the përs's berth —
            // plus mïsn 132's three AuxShips (düde 133 "Pirate",
            // AuxShipSyst -1, "any system the player is in"), which are
            // what makes an escort mission worth escorting.
            const special = ships.filter(ship =>
                !ship.components.get(MissionShipComponent)?.aux);
            expect(special.length).toEqual(1);
            expect(ships.length - special.length).toEqual(3);
            const { ShipComponent } =
                await import('../nova_plugin/ship/index.js');
            expect(special[0].components.get(ShipComponent)?.id)
                .toEqual('nova:136');
        });
});
