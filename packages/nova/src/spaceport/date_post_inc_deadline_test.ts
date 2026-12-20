import 'jasmine';
import { getDefaultMissionData } from 'novadatainterface/mission_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { acceptOffer } from '../nova_plugin/missions/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, dayNumber, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { LandedTransaction } from './landed_transaction.js';
import { landingOffers } from './mission_offers.js';
import { MissionUniverse } from './mission_universe.js';

/**
 * #438: one MissionSession serves the whole landing, so the day it hands
 * the offers must follow a DatePostInc that a completion at this very
 * landing settled onto the hull. Before the fix the session kept the day
 * it was seeded with, and a time-limited job accepted after (stock: the
 * Auroran rush deliveries at Arabus after nova:659's 185 days) got a
 * deadline already in the past, failing at the next day change.
 */
describe('a DatePostInc completed at a landing (#438)', () => {
    const HERE = 'nova:128';
    const AWAY = 'nova:129';
    const TRAINING = 'nova:900';
    const RUSH = 'nova:901';
    const DATE_POST_INC = 180;
    const TIME_LIMIT = 30;

    function setUp() {
        const data = new MockGameData();
        for (const id of [HERE, AWAY]) {
            data.data.Planet.map.set(id,
                { ...getDefaultPlanetData(), id, name: id });
        }
        data.data.Ship.map.set('nova:128',
            { ...getDefaultShipData(), id: 'nova:128' });
        // Offered AWAY, ends HERE and moves the calendar on.
        data.data.Mission.map.set(TRAINING, {
            ...getDefaultMissionData(), id: TRAINING, name: 'Training',
            availStel: 129, availStelId: AWAY, availLoc: 0, availRandom: 100,
            returnStel: 128, returnStelId: HERE,
            datePostInc: DATE_POST_INC, completionText: 'done',
        });
        // A time-limited job on HERE's mission BBS.
        data.data.Mission.map.set(RUSH, {
            ...getDefaultMissionData(), id: RUSH, name: 'Rush',
            availStel: 128, availStelId: HERE, availLoc: 0, availRandom: 100,
            travelStel: 129, travelStelId: AWAY, timeLimit: TIME_LIMIT,
            offerText: 'rush', cargoQty: 0,
        });
        const pilot = new Entity('pilot')
            .addComponent(ShipComponent, { id: 'nova:128' })
            .addComponent(CreditsComponent, { credits: 1000 })
            .addComponent(CargoComponent, new Map())
            .addComponent(OutfitsStateComponent, new Map())
            .addComponent(ControlBitsComponent, new Set<number>())
            .addComponent(MissionsComponent, new Map())
            .addComponent(GameDateComponent,
                { day: 1, month: 1, year: 1177 });
        const gameData = data as unknown as SimulationGameDataInterface;
        return { gameData, universe: new MissionUniverse(gameData), pilot };
    }

    type Setup = ReturnType<typeof setUp>;
    const hullDay = (pilot: Entity) =>
        dayNumber(pilot.components.get(GameDateComponent)!);

    /** Lands as the Spaceport does, accepting `pick` from the BBS if offered. */
    async function land({ gameData, universe, pilot }: Setup, planet: string,
        pick: string) {
        const transaction = await LandedTransaction.open(pilot, gameData,
            universe, planet);
        const events = await transaction.processLanding();
        transaction.rollOfferSets();
        const session = transaction.session;
        const dayAtOffer = session.currentDay;
        const offers = landingOffers(transaction.offerSets, session,
            universe, 0, transaction.offerRolls);
        const offer = offers.find(o => o.data.id === pick);
        expect(offer).withContext(`${pick} offered at ${planet}`).toBeDefined();
        expect(acceptOffer(session.machinery, offer!, session.outfits))
            .toEqual(jasmine.objectContaining({ accepted: true }));
        transaction.commit();
        return { events, dayAtOffer };
    }

    it('dates a job accepted afterwards from the advanced day', async () => {
        const setup = setUp();
        await land(setup, AWAY, TRAINING);
        const { events, dayAtOffer } = await land(setup, HERE, RUSH);
        expect(events.map(e => `${e.type}:${e.missionId}`))
            .toContain(`completed:${TRAINING}`);

        const day = hullDay(setup.pilot);
        expect(dayAtOffer).toBe(day);
        const rush = setup.pilot.components.get(MissionsComponent)!.get(RUSH)!;
        expect(rush.acceptedDay).toBe(day);
        expect(rush.deadlineDay).toBe(day + TIME_LIMIT);
    });

    it('keeps session.currentDay on the hull\'s day after a flushed '
        + 'dateAdvance', async () => {
            const { gameData, universe, pilot } = setUp();
            const transaction = await LandedTransaction.open(pilot, gameData,
                universe, HERE);
            await transaction.processLanding();
            const before = hullDay(pilot);
            transaction.session.state.dateAdvance = 14;
            transaction.flush();
            expect(hullDay(pilot)).toBe(before + 14);
            expect(transaction.session.currentDay).toBe(before + 14);
            transaction.commit();
        });
});
