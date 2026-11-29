import 'jasmine';
import { getDefaultMissionData, MissionData } from 'novadatainterface/mission_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    getIntegrationGameData, getSyntheticGameData,
} from '../communication/simulation_test_fixture.js';
import {
    acceptPages, MissionOffer,
} from '../nova_plugin/missions/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, makeShip, OutfitsStateComponent,
} from '../nova_plugin/ship/index.js';
import { MissionSession } from './mission_session.js';
import { MissionUniverse } from './mission_universe.js';
import { OfferPopup, presentOffers } from './offer_popup.js';

/**
 * ============================================================================
 * WHAT AN ACCEPT SHOWS (acceptPages)
 * ============================================================================
 *
 * Matthew, 2026-11-28, of the Mission BBS's "Charter Flight" (stock
 * nova:573): "I think this part is supposed to be a pop-up when I accept
 * the mission in the bbs." The boarding text ("Under the cover of
 * darkness your passengers begin boarding ...") is that mïsn's BriefText,
 * which the EVN Bible puts in "the dialog that comes up when you accept a
 * mission"; the BBS had been writing it into its description pane. An
 * accept's dialogs are the BriefText, then the LoadCargText for cargo that
 * comes aboard at the start; the board spec is in landing_offers_test.ts.
 */
describe('acceptPages', () => {
    function mission(fields: Partial<MissionData>): MissionData {
        return { ...getDefaultMissionData(), ...fields };
    }

    it('is the briefing, then the load-cargo text for cargo loaded at the '
        + 'start', () => {
            const data = mission({
                briefText: 'Come with me.', briefPict: 'nova:5000',
                loadCargoText: 'The crates are loaded.',
                loadCargoPict: 'nova:5001', pickupMode: 0,
            });
            expect(acceptPages(data, true)).toEqual([
                { text: 'Come with me.', pict: 'nova:5000' },
                { text: 'The crates are loaded.', pict: 'nova:5001' },
            ]);
            // PickupMode -1: NovaJS loads the cargo at the accept too.
            expect(acceptPages({ ...data, pickupMode: -1 }, true).length)
                .toBe(2);
        });

    it('leaves the load-cargo text to the stop that loads the cargo',
        () => {
            const data = mission({
                briefText: 'Come with me.',
                loadCargoText: 'The crates are loaded.',
            });
            // At the travel stellar (mission_landing.ts) or on boarding.
            for (const pickupMode of [1, 2]) {
                expect(acceptPages({ ...data, pickupMode }, true)
                    .map(page => page.text))
                    .withContext(`PickupMode ${pickupMode}`)
                    .toEqual(['Come with me.']);
            }
        });

    it('shows no load page for an accept that never became active (an '
        + 'immediate auto-abort)', () => {
            const data = mission({
                briefText: 'A trap!', loadCargoText: 'Loaded.',
                pickupMode: 0,
            });
            expect(acceptPages(data, false).map(page => page.text))
                .toEqual(['A trap!']);
        });

    it('skips a blank text', () => {
        expect(acceptPages(mission({
            briefText: '  ', loadCargoText: 'Loaded.', pickupMode: 0,
        }), true).map(page => page.text)).toEqual(['Loaded.']);
        expect(acceptPages(mission({}), true)).toEqual([]);
    });
});

/**
 * The offer popups' accept (presentOffers: the bar, the main spaceport, the
 * venues): the synthetic courier (PickupMode 0, a briefing), given a
 * LoadCargText for the spec.
 */
describe('presentOffers after an accept', () => {
    it('shows the briefing, then the load-cargo text', async () => {
        const gameData = await getSyntheticGameData();
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        const PORT = SYNTHETIC.planets.port;
        const start = await gameData.data.PlayerStart.get(SYNTHETIC.playerStart);
        const entity = makeShip(await gameData.data.Ship.get(start.ship));
        entity.components.set(GameDateComponent, { ...start.date });
        entity.components.set(CreditsComponent, { credits: start.credits });
        entity.components.set(ControlBitsComponent, new Set());
        entity.components.set(MissionsComponent, new Map());
        entity.components.set(CargoComponent, new Map());
        entity.components.set(OutfitsStateComponent, new Map());
        const session = await MissionSession.create(entity, gameData,
            universe, PORT);
        const courier = universe.getMission(SYNTHETIC.missions.courier)!;
        expect(courier.pickupMode).toBe(0);
        const offer: MissionOffer = {
            data: { ...courier, loadCargoText: 'The rations are loaded.' },
            travelPlanet: SYNTHETIC.planets.moon, returnPlanet: PORT,
            cargoType: courier.cargoType, cargoQty: 10, acceptable: true,
        };
        const shown: string[] = [];
        const popup = {
            async show(text: string) {
                shown.push(text);
                return 'accept';
            },
        } as unknown as OfferPopup;

        await presentOffers(popup, session, universe, [offer]);

        expect(session.state.missions.has(courier.id)).toBeTrue();
        expect(shown).toEqual([
            jasmine.stringContaining('Survey rations'),
            jasmine.stringContaining('Take ten tons of rations'),
            'The rations are loaded.',
        ]);
    });
});

/**
 * STAYS ON THE STOCK DATA: the two missions the rule is read from.
 */
describe('acceptPages on the stock missions', () => {
    /** "Charter Flight;Sigma2c", the BBS job of Matthew's screenshot. */
    const CHARTER_FLIGHT = 'nova:573';
    /** "Take Supplies to <RST>;Auroran 001", a bar offer whose briefing
     * leads into its load-cargo text. */
    const AURORAN_SUPPLIES = 'nova:653';

    it('keeps Charter Flight\'s boarding text out of its listing and in '
        + 'its accept dialog', async () => {
            const gameData = await getIntegrationGameData();
            const data = await gameData.data.Mission.get(CHARTER_FLIGHT);
            // The listing (dësc 4000 + id - 128) is the travel agent's
            // note...
            expect(data.offerText).toContain('From: Travel Agent');
            expect(data.offerText).not.toContain('cover of darkness');
            // ...and the boarding is the briefing, the one accept page.
            const pages = acceptPages(data, true);
            expect(pages.length).toBe(1);
            expect(pages[0].text).toMatch(
                /^Under the cover of darkness your passengers begin boarding/);
        });

    it('reads the Auroran supplies briefing into its load-cargo text',
        async () => {
            const gameData = await getIntegrationGameData();
            const data = await gameData.data.Mission.get(AURORAN_SUPPLIES);
            expect(data.pickupMode).toBe(0);
            const pages = acceptPages(data, true).map(page => page.text);
            expect(pages.length).toBe(2);
            expect(pages[0]).toContain('I\'ll supervise the loading');
            expect(pages[1]).toContain('A group of huge men hastily load');
        });
});
