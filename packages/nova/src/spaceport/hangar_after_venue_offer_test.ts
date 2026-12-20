import 'jasmine';
import { BITS, SYNTHETIC } from 'novaparse/synthetic/universe';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { ActiveRanksComponent, ControlBitsComponent }
    from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CombatRatingComponent, LegalRecordsComponent,
} from '../nova_plugin/reputation/index.js';
import { CargoComponent, makeShip, OutfitsStateComponent }
    from '../nova_plugin/ship/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { offerRollsForSystem, resetOfferRolls } from './mission_offers.js';
import { MissionUniverse } from './mission_universe.js';
import { OfferPopup } from './offer_popup.js';
import { Spaceport } from './spaceport.js';

/**
 * #439: a shipyard-entry mission offer (mïsn AvailLoc 5) is answered over
 * the shipyard, which the Spaceport then closes and reopens
 * (Spaceport.openVenue). That close used to go through the shipyard's
 * teardown, which released the hangar's keys FOR GOOD, so Your Ships
 * opened afterwards (on this visit and every later one to the same
 * stellar's reused shipyard) took no key at all: no arrows, no Return, no
 * Escape. A close is not a teardown: the hangar must take the keyboard
 * again, and only a real teardown (Spaceport.dismiss, the display world
 * going away) may release it for good.
 *
 * The real Spaceport and Shipyard, headless, on the synthetic data: a
 * Heron Warden at Port Amberline, where "Shipyard Errand" is offered.
 */
describe('Your Ships after a shipyard-entry offer (#439)', () => {
    beforeAll(() => installHeadlessPixi());
    afterEach(() => resetOfferRolls());

    const PORT = SYNTHETIC.planets.port;

    type Internals = {
        offerPopup: OfferPopup,
        venueDrawn: (container: PIXI.Container) => Promise<void>,
        shipyard: {
            container: PIXI.Container,
            controls: MenuControls,
            hangar: {
                container: PIXI.Container,
                controls: MenuControls,
                closed: Subject<void>,
            },
        },
    };

    const released = (controls: MenuControls) =>
        (controls as unknown as { released: boolean }).released;

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: {
                Sound: { get: async () => undefined },
                StringTable: { get: async () => ({ strings: [] }) },
            },
        } as unknown as DisplayAssetDataInterface;
    }

    async function waitFor(ready: () => boolean, what: string) {
        for (let i = 0; i < 3000 && !ready(); i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(ready()).withContext(what).toBe(true);
    }

    async function settle() {
        for (let i = 0; i < 30; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    async function pilot(): Promise<Entity> {
        const gameData = await getSyntheticGameData();
        const start = await gameData.data.PlayerStart.get(SYNTHETIC.playerStart);
        const entity = makeShip(
            await gameData.data.Ship.get(SYNTHETIC.ships.warden));
        entity.components.set(GameDateComponent, { ...start.date });
        entity.components.set(CreditsComponent, { credits: start.credits });
        entity.components.set(ControlBitsComponent,
            new Set([BITS.outfitterErrandOpen]));
        entity.components.set(ActiveRanksComponent, new Set());
        entity.components.set(MissionsComponent, new Map());
        entity.components.set(CargoComponent, new Map());
        entity.components.set(OutfitsStateComponent, new Map());
        entity.components.set(CombatRatingComponent, { kills: 10 });
        entity.components.set(LegalRecordsComponent,
            new Map([[SYNTHETIC.govts.meridian, 5]]));
        entity.components.set(MultiplayerData, { owner: 'me' });
        return entity;
    }

    /** Lands with every AvailRandom roll won and every offer answered. */
    async function land(answer: 'accept' | 'refuse') {
        const gameData = await getSyntheticGameData();
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        const controlEvents = new Subject<ControlEvent>();
        const spaceport = new Spaceport(displayAssets(), gameData, PORT,
            controlEvents);
        await spaceport.buildPromise;
        const internals = spaceport as unknown as Internals;
        const offers: string[] = [];
        internals.offerPopup = {
            container: internals.offerPopup.container,
            async show(text: string) {
                offers.push(text);
                return answer;
            },
            dismiss() { },
        } as unknown as OfferPopup;
        internals.venueDrawn = async () => { };
        const rolls = offerRollsForSystem(universe.systemIdOfPlanet(PORT,
            new Set([BITS.outfitterErrandOpen])));
        for (const mission of universe.missions) {
            rolls.set(mission.id, 0);
        }
        const departed = spaceport.show(await pilot());
        await waitFor(() => spaceport.onMainScreen, 'on the main screen');
        const key = (action: ControlEvent['action']) =>
            controlEvents.next({ action, state: 'start' });
        return { spaceport, internals, offers, key, departed };
    }

    /** Opens the shipyard (answering its offer), then Your Ships. */
    async function openHangar(setup: Awaited<ReturnType<typeof land>>) {
        const { internals, key } = setup;
        const { shipyard } = internals;
        key('shipyard');
        await waitFor(() => shipyard.container.visible
            && MenuControls.focused === shipyard.controls,
            'the shipyard has the keyboard');
        await settle();
        key('hail'); // `y`: Your Ships
        await waitFor(() => shipyard.hangar.container.visible,
            'the hangar is on screen');
        await settle();
    }

    async function leave(setup: Awaited<ReturnType<typeof land>>) {
        const { internals, key, departed } = setup;
        const { shipyard } = internals;
        if (shipyard.hangar.container.visible) {
            shipyard.hangar.closed.next();
            await settle();
        }
        for (let i = 0; i < 5 && MenuControls.focused; i++) {
            key('depart');
            await settle();
        }
        await departed;
    }

    for (const answer of ['accept', 'refuse'] as const) {
        it(`gives the hangar the keyboard after the offer (${answer})`,
            async () => {
                const setup = await land(answer);
                const { hangar } = setup.internals.shipyard;
                await openHangar(setup);
                expect(setup.offers.some(text =>
                    text.startsWith('The shipwright wants a hull scan')))
                    .withContext('the shipyard-entry offer was put')
                    .toBeTrue();
                expect(released(hangar.controls)).toBeFalse();
                expect(MenuControls.focused).toBe(hangar.controls);
                // The depart key (Escape) is the hangar's Done.
                setup.key('depart');
                await settle();
                expect(hangar.container.visible).toBeFalse();
                expect(MenuControls.focused)
                    .toBe(setup.internals.shipyard.controls);
                await leave(setup);
            });
    }

    it('still releases the hangar\'s keys for good at a teardown',
        async () => {
            const setup = await land('accept');
            const { hangar } = setup.internals.shipyard;
            await openHangar(setup);
            setup.spaceport.dismiss();
            await settle();
            expect(released(hangar.controls)).toBeTrue();
            expect(hangar.container.visible).toBeFalse();
            expect((MenuControls as unknown as { stack: MenuControls[] }).stack)
                .not.toContain(hangar.controls);
            setup.spaceport.container.destroy({ children: true });
        });
});
