import 'jasmine';
import { getDefaultMissionData, MissionData } from 'novadatainterface/mission_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { DockedShip } from '../display/docked_ship.js';
import { DrawDockedStatus } from '../display/status_bar_docked.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { LOCATION_MAIN_SPACEPORT, MissionEvent } from '../nova_plugin/missions/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    ActiveMission, CreditsComponent, dayNumber, GameDateComponent,
    missionCargoKey, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { OfferPopup } from './offer_popup.js';
import { landingResultPopups, Spaceport } from './spaceport.js';

/**
 * ============================================================================
 * THE STATUS BAR SHOWS A LANDING'S PAY ONLY AFTER ITS DIALOG IS DISMISSED
 * ============================================================================
 *
 * Matthew, 2026-11-28: "I think nova pays the player after they dismiss the
 * dialog that shows up on mission success (so the player can see they were
 * paid)." MEASURED (reference "Mission pay timing,
 * NOVAREF_OWNER=paytiming"): with a PayVal-12,345 mission's CompText up,
 * the original's status bar still read 100,000 credits, the 7 t of
 * mission Food aboard ("Special: Food", Free 193) and none of its OnSuccess
 * outfit's +50 t; after Okay the Food went, then the pay and the outfit
 * showed, under the next AvailLoc 3 offer's dialog.
 *
 * NovaJS settles the landing at touch-down as before (the working copy is
 * paid at once); only the docked readout is held at the touch-down values
 * until the last result dialog closes (DockedShip.readoutHold).
 */
describe('the docked status bar under a mission completion dialog', () => {
    beforeAll(() => installHeadlessPixi());

    const PLANET = 'nova:128';
    const SHIP = 'nova:128';
    const JOB = 'nova:500';
    const OFFER = 'nova:501';
    const DATE = { day: 1, month: 1, year: 1177 };
    const CREDITS = 100_000;
    const PAY = 12_345;
    const FOOD = 7;

    function gameData(missions: Partial<MissionData>[]): MockGameData {
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET, {
            ...getDefaultPlanetData(), id: PLANET, name: 'Kit FF Port',
            landingPict: '', landingDesc: '',
            flags: {
                ...getDefaultPlanetData().flags,
                hasShipyard: false, hasOutfitter: false, hasBar: false,
                hasCommodityExchange: false,
            },
        });
        const ship = getDefaultShipData();
        data.data.Ship.map.set(SHIP, {
            ...ship, id: SHIP, pict: '',
            physics: { ...ship.physics, freeCargo: 200 },
        });
        for (const mission of missions) {
            data.data.Mission.map.set(mission.id!, {
                ...getDefaultMissionData(), ...mission,
            } as MissionData);
        }
        return data;
    }

    /** The paytiming rig's landing job: 7 t of Food, PayVal 12,345. */
    const job: Partial<MissionData> = {
        id: JOB, name: 'PT landing job', returnStel: 128, returnStelId: PLANET,
        cargoType: 0, cargoQty: FOOD, pickupMode: 0, dropOffMode: 1,
        payVal: PAY, completionText: 'PT landing job: COMPLETE.',
    };
    /** A main-spaceport offer, always on: the dialog after the completion. */
    const offer: Partial<MissionData> = {
        id: OFFER, availLoc: LOCATION_MAIN_SPACEPORT, availRandom: 100,
        offerText: 'PT flight job.', acceptButton: 'Yes', refuseButton: 'No',
    };

    function pilot(): Entity {
        const active: ActiveMission = {
            id: JOB, acceptedDay: dayNumber(DATE), acceptedAt: PLANET,
            travelPlanet: null, returnPlanet: PLANET, cargoType: 0,
            cargoQty: FOOD, cargoLoaded: true, travelDone: false,
            deadlineDay: null,
        };
        return new Entity('pilot')
            .addComponent(ShipComponent, { id: SHIP })
            .addComponent(CreditsComponent, { credits: CREDITS })
            .addComponent(OutfitsStateComponent, new Map())
            .addComponent(CargoComponent,
                new Map([[missionCargoKey(JOB), FOOD]]))
            .addComponent(MissionsComponent, new Map([[JOB, active]]))
            .addComponent(ControlBitsComponent, new Set<number>())
            .addComponent(GameDateComponent, { ...DATE });
    }

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: { Sound: { get: async () => undefined } },
        } as unknown as DisplayAssetDataInterface;
    }

    async function waitFor(ready: () => boolean) {
        for (let i = 0; i < 2000 && !ready(); i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(ready()).toBe(true);
    }

    interface Readout { free: number, credits: number, special: string | null }

    /** One DrawDockedStatus step against `docked`: what the bar draws. */
    function readout(docked: DockedShip, data: MockGameData): Readout {
        let drawn: Readout | undefined;
        const statusBar = {
            gauges: { drawStats: () => undefined },
            cargo: {
                drawCargo: (free: number, credits: number, _lines: unknown,
                    special: string | null) => {
                    drawn = { free, credits, special };
                },
            },
        };
        (DrawDockedStatus.step as unknown as (...args: unknown[]) => void)(
            statusBar, { current: docked }, data, undefined);
        expect(drawn).toBeDefined();
        return drawn!;
    }

    async function land(data: MockGameData) {
        const spaceport = new Spaceport(displayAssets(),
            data as unknown as SimulationGameDataInterface, PLANET,
            new Subject<ControlEvent>());
        await spaceport.buildPromise;
        const entity = pilot();
        const docked = new DockedShip(entity);
        spaceport.setDockedShip(docked);
        const departed = spaceport.show(entity);
        const popup = (spaceport as unknown as { offerPopup: OfferPopup })
            .offerPopup;
        const answer = (choice: 'accept' | 'refuse') => (popup as unknown as {
            choice: Subject<'accept' | 'refuse'>,
        }).choice.next(choice);
        return { spaceport, docked, departed, popup, answer };
    }

    afterEach(() => {
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    it('reads the touch-down credits and cargo while the completion text '
        + 'is up, and the pay once it is dismissed', async () => {
            const data = gameData([job]);
            const { spaceport, docked, departed, popup, answer } =
                await land(data);
            await waitFor(() => popup.container.visible);
            // Already paid and unloaded in the landing's working copy...
            expect(docked.component(CreditsComponent)!.credits)
                .toBe(CREDITS + PAY);
            expect(docked.component(CargoComponent)!.size).toBe(0);
            // ...but the bar still shows what the ship landed with.
            expect(readout(docked, data)).toEqual(
                { free: 200 - FOOD, credits: CREDITS, special: 'Food' });

            answer('accept');
            await waitFor(() => spaceport.onMainScreen);
            expect(docked.readoutHold).toBeUndefined();
            expect(readout(docked, data)).toEqual(
                { free: 200, credits: CREDITS + PAY, special: null });

            (spaceport as unknown as { leave: () => Promise<void> }).leave();
            await departed;
        });

    it('shows the pay under the next offer\'s dialog (the hold ends with '
        + 'the last result dialog)', async () => {
            const data = gameData([job, offer]);
            const { spaceport, docked, departed, popup, answer } =
                await land(data);
            await waitFor(() => popup.container.visible);
            expect(readout(docked, data).credits).toBe(CREDITS);
            answer('accept');
            // The offer goes up next, over the paid readout.
            await waitFor(() => popup.container.visible
                && docked.readoutHold === undefined);
            expect(readout(docked, data)).toEqual(
                { free: 200, credits: CREDITS + PAY, special: null });
            answer('refuse');
            await waitFor(() => spaceport.onMainScreen);
            (spaceport as unknown as { leave: () => Promise<void> }).leave();
            await departed;
        });

    it('holds nothing when the landing raises no result dialog', async () => {
        const data = gameData([{ ...job, completionText: '' }]);
        const { spaceport, docked, departed } = await land(data);
        await waitFor(() => spaceport.onMainScreen);
        expect(docked.readoutHold).toBeUndefined();
        // A completion without a CompText is silent, and its pay shows.
        expect(readout(docked, data).credits).toBe(CREDITS + PAY);
        (spaceport as unknown as { leave: () => Promise<void> }).leave();
        await departed;
    });
});

describe('landingResultPopups', () => {
    const event = (type: MissionEvent['type'], text: string): MissionEvent =>
        ({ missionId: 'nova:500', missionName: 'm', type, text });

    it('keeps the result events with text, in order', () => {
        const events = [
            event('cargoDropped', 'Unloaded.'), event('completed', 'Done.'),
            event('completed', ''), event('accepted', 'Accepted.'),
            event('failed', 'Failed.'),
        ];
        expect(landingResultPopups(events)).toEqual(
            [events[0], events[1], events[4]]);
    });
});
