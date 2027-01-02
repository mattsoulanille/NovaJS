import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import { BoardingState, DisabledComponent, TargetComponent } from '../nova_plugin/ship/index.js';
import { GovtComponent, SimulationGameDataResource } from '../nova_plugin/core/index.js';
import { PersComponent } from '../nova_plugin/spawn/index.js';
import { NpcComponent } from '../nova_plugin/npc/index.js';
import { PlayerShipSelector } from '../nova_plugin/player/index.js';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { showsHailQuote } from '../spaceport/ship_mission_offer.js';
import { boardingDialogPhase } from './boarding_plugin.js';
import { HailQuoteStateResource, PersHailQuoteSystem, shipOfferGates } from './ship_mission_offer_plugin.js';
import { AggressionComponent, AGGRESSION_WINDOW_MS } from '../nova_plugin/combat/index.js';
import { SimulationTimeResource } from './simulation_time.js';

/**
 * The display side of a ship-offered mission: which dialog owns the
 * screen when you board a përs, and what the world says about the four
 * encounter conditions a përs hail quote is gated on.
 *
 * Both halves are the pure ones — the PIXI widgets around them are
 * driven by the visual harness, not from here (the same split
 * boarding_dialog_test uses for plunderDialogContent).
 */

const NOTHING_TAKEN = {
    cargoTaken: false, creditsTaken: false, fuelTaken: false,
    ammoTaken: false, crimeApplied: false,
};

function boardingState(overrides: Partial<BoardingState> = {}): BoardingState {
    return {
        target: 'victim', creditsAvailable: 0, ammoAvailable: 0,
        captureOdds: 0, capture: 'none', ...NOTHING_TAKEN, ...overrides,
    };
}

describe('which dialog a boarding shows', () => {
    it('shows nothing without a session', () => {
        expect(boardingDialogPhase(undefined, false)).toEqual('none');
        // Even mid-offer: no session, no dialogs.
        expect(boardingDialogPhase(undefined, true)).toEqual('none');
    });

    it('shows the mission offer INSTEAD OF the plunder dialog', () => {
        // përs Flags 0x0200's whole point, and what the stock text needs:
        // mïsn 134's offer opens "You match velocities with the derelict
        // ship and dock with it..." — it IS the boarding, so nothing
        // comes before it and nothing comes after it.
        expect(boardingDialogPhase(boardingState(), true)).toEqual('offer');
        // Answered: the boarding is over. This is Matthew's nit — the
        // plunder dialog used to slide up behind the mission text.
        expect(boardingDialogPhase(boardingState(), false, true))
            .toEqual('offerOnly');
        expect(boardingDialogPhase(boardingState(), false))
            .toEqual('plunder');
    });

    it('holds even the capture-assignment dialog back', () => {
        // A capture and an offer cannot both own the keyboard.
        expect(boardingDialogPhase(
            boardingState({ capture: 'succeeded' }), true)).toEqual('offer');
        expect(boardingDialogPhase(
            boardingState({ capture: 'succeeded' }), false))
            .toEqual('capture');
    });

    it('suppresses the capture dialog too once an offer was made', () => {
        // Unreachable in practice (no capture attempt can happen while
        // the offer owns the keyboard), but the rule is "the offer is the
        // whole boarding", not "the offer beats the plunder table".
        expect(boardingDialogPhase(
            boardingState({ capture: 'succeeded' }), false, true))
            .toEqual('offerOnly');
    });

    it('falls through to the plunder dialog for an ordinary hulk', () => {
        // The overwhelmingly common case: no përs, no mission, so the
        // offer attempt resolves false, `offerMade` stays false, and
        // nothing changes.
        expect(boardingDialogPhase(boardingState({ capture: 'failed' }),
            false)).toEqual('plunder');
        // ...including the SECOND boarding of a derelict whose offer has
        // been spent: presentShipOffer refuses (ShipOfferSpentComponent),
        // so the hulk it handed the plunder back to is robbable now.
        expect(boardingDialogPhase(boardingState(), false, false))
            .toEqual('plunder');
    });
});

describe('shipOfferGates (what the world says about a përs)', () => {
    /** A world with a player and one other ship. */
    function makeWorld(target: Entity) {
        const world = new World();
        const player = new Entity('player');
        player.components.set(PlayerShipSelector, undefined);
        world.entities.set('player', player);
        world.entities.set('target', target);
        return world;
    }

    it('reads "disabled" off the same component the hulk carries',
        async () => {
            const gameData = await getSyntheticGameData();
            const adrift = new Entity('derelict');
            adrift.components.set(DisabledComponent,
                { repairAt: null, hulk: true });
            expect((await shipOfferGates(makeWorld(adrift), adrift,
                gameData)).disabled).toBeTrue();
            const flying = new Entity('trader');
            expect((await shipOfferGates(makeWorld(flying), flying,
                gameData)).disabled).toBeFalse();
        });

    it('calls a ship attacking the PLAYER attacking, and nothing else',
        async () => {
            const gameData = await getSyntheticGameData();
            const attacker = new Entity('pirate');
            attacker.components.set(TargetComponent, { target: 'player' });
            attacker.components.set(NpcComponent,
                { mode: 'attack', departAt: 1e15 } as never);
            const attacking = await shipOfferGates(makeWorld(attacker),
                attacker, gameData);
            expect(attacking.attackingPlayer).toBeTrue();
            // The grudge gate has no durable state to read and is
            // approximated by the same fact (see the plugin's note).
            expect(attacking.holdsGrudge).toBeTrue();

            // Attacking somebody ELSE is not attacking you.
            const busy = new Entity('pirate');
            busy.components.set(TargetComponent, { target: 'someone else' });
            busy.components.set(NpcComponent,
                { mode: 'attack', departAt: 1e15 } as never);
            expect((await shipOfferGates(makeWorld(busy), busy, gameData))
                .attackingPlayer).toBeFalse();
        });

    it('calls a RECENT AGGRESSOR attacking even after it breaks its lock',
        async () => {
            // #297: the gate quotes hostility.ts's isAttackingPlayer (tier 3
            // of the one hostility rule) instead of a narrower NPC-posture
            // copy, so a ship that shot the player inside the aggression
            // window counts, exactly as its red corners say.
            const gameData = await getSyntheticGameData();
            const runner = new Entity('pirate');
            runner.components.set(NpcComponent,
                { mode: 'flee', departAt: 1e15 } as never);
            const world = makeWorld(runner);
            world.resources.set(SimulationTimeResource, {
                time: 50_000, delta_ms: 16, delta_s: 0.016, frame: 3000,
            });
            world.entities.get('player')!.components.set(AggressionComponent,
                new Map([['target', { at: 45_000, damage: 50, hostile: true }]]));
            expect((await shipOfferGates(world, runner, gameData))
                .attackingPlayer).toBeTrue();

            // ...and stops counting when the window closes.
            world.resources.set(SimulationTimeResource, {
                time: 45_000 + AGGRESSION_WINDOW_MS, delta_ms: 16,
                delta_s: 0.016, frame: 4500,
            });
            expect((await shipOfferGates(world, runner, gameData))
                .attackingPlayer).toBeFalse();
        });

    it('says a mail runner\'s government likes a player with no government',
        async () => {
            // Old Pell flies for the Concord of Meridian, whose allies
            // list is EMPTY — it is allied with nobody at all, let alone
            // with anyone the player can join. His përs sets 0x0008
            // ("HailQuote only shown when ship likes player"), so if
            // "likes" meant ALLIED his quote would never be heard. (The
            // stock set says the same thing at scale: Civvies, gövt 157,
            // flies every Refuel Trader and Escort Merchant, and its 141
            // përs quotes are all gated this way.)
            const gameData = await getSyntheticGameData();
            const trader = new Entity('trader');
            trader.components.set(GovtComponent,
                { id: SYNTHETIC.govts.meridian });
            const gates = await shipOfferGates(makeWorld(trader), trader,
                gameData);
            expect(gates.likesPlayer).toBeTrue();

            const pers = await gameData.data.Pers.get(SYNTHETIC.persons.pell);
            expect(pers.govt).toEqual(SYNTHETIC.govts.meridian);
            expect(pers.flags.hailOnlyWhenLikesPlayer).toBeTrue();
            expect(showsHailQuote(pers, {
                ...gates, missionAvailable: true, alreadyShown: false,
            })).toBeTrue();
        });

    it('says a xenophobic government does NOT like the player',
        async () => {
            // Here that is the Verge Raiders (xenophobic AND
            // alwaysAttacksPlayer), but the point is only that a hostile
            // disposition turns the gate off, whichever govt it comes
            // from; alwaysAttacksPlayer / xenophobic are the two flags
            // shipDisposition reads without any legal record.
            const gameData = await getSyntheticGameData();
            const ids = await gameData.ids;
            let hostileGovt: string | undefined;
            for (const id of [...ids.Govt].sort()) {
                const govt = await gameData.data.Govt.get(id);
                if (govt.flags.xenophobic || govt.flags.alwaysAttacksPlayer) {
                    hostileGovt = id;
                    break;
                }
            }
            expect(hostileGovt).toBeDefined();
            const xeno = new Entity('xenophobe');
            xeno.components.set(GovtComponent, { id: hostileGovt! });
            expect((await shipOfferGates(makeWorld(xeno), xeno, gameData))
                .likesPlayer).toBeFalse();
        });
});

describe('PersHailQuoteSystem', () => {
    it('looks at every person in the system that has not been looked at', async () => {
        const asked: string[] = [];
        const world = new World();
        world.resources.set(SimulationGameDataResource, { data: { Pers: {
            get: async (id: string) => {
                asked.push(id);
                return { id, hailQuote: '' };
            },
        } } } as never);
        world.resources.set(HailQuoteStateResource, {
            said: new Set(['silent']), resolving: new Set(), pers: new Map(), missionAvailable: new Map(),
        });
        world.addSystem(PersHailQuoteSystem);
        world.entities.set('player', new Entity().addComponent(PlayerShipSelector, undefined));
        for (const [uuid, id] of [['z', 'first'], ['m', 'silent'], ['a', 'second']] as const) {
            world.entities.set(uuid, new Entity().addComponent(PersComponent, { id, name: id, subtitle: '' }));
        }
        world.step();
        await Promise.resolve();
        expect(asked).toEqual(['second', 'first']);
    });
});
