import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TimePlugin } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import {
    ControlEvent, ControlsSubject, DisplayAssetDataResource, GovtComponent,
    SimulationGameDataResource, SystemIdResource,
} from '../nova_plugin/core/index.js';
import { ActiveRanksComponent, ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { PersComponent } from '../nova_plugin/spawn/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { offerRollsForSystem } from '../spaceport/mission_offers.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import { DisplayScaleResource, ScreenSize } from './screen_size_plugin.js';
import {
    presentShipOffer, ShipMissionOfferPlugin, ShipOfferPopupResource,
} from './ship_mission_offer_plugin.js';
import { Stage } from './stage_resource.js';
import { StatusLineResource } from './status_message_plugin.js';

/**
 * ============================================================================
 * "Hail me if you're interested" — and then the hail offers
 * ============================================================================
 *
 * Matthew, 2026-11-28: "Deep Rover dude said he had missions for me if I
 * hailed him. He did not (just showed regular hail)." përs 188 Deep Rover
 * broadcasts "<OSN>: <PSN>, I've got some extra cargo I need delivered ...
 * hail me if you're interested." with përs Flags 0x0400 ("Don't show quote
 * when ship's LinkMission is not available"), and its LinkMission, mïsn 135
 * "Rush Delivery", is AvailRandom 30. The advertisement checked the
 * mission with the roll forced to pass; the hail rolled afresh and missed
 * 70% of the time.
 *
 * Both now read the SYSTEM VISIT's roll (spaceport/mission_offers.ts
 * OfferRolls). Driven here through the real plugin against the stock data:
 * the PersHailQuoteSystem says the quote (or does not), then the hail's
 * presentShipOffer is asked.
 */
describe('a përs\'s hail quote and its hail agree (përs 188 Deep Rover)',
    () => {
        const SOL = 'nova:128';
        const ROVER = 'nova:188';
        const RUSH = 'nova:135';
        /** shïp nova:138 Argosy: room for mïsn 135's 5-15 t. */
        const ARGOSY = 'nova:138';
        /** gövt nova:157, the Civvies Deep Rover flies for. */
        const CIVVIES = 'nova:157';

        beforeAll(() => installHeadlessPixi());

        afterEach(() => {
            expect(MenuControls.focused).withContext('focus stack at the end')
                .toBeUndefined();
        });

        async function settle(turns = 60) {
            for (let i = 0; i < turns; i++) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }

        /** A display world in Sol with the player (in an Argosy) and Deep
         * Rover, after the quote system has had its look. */
        async function encounter() {
            const gameData = await getIntegrationGameData();
            await MissionUniverse.shared(gameData).load();
            const displayAssets = {
                data: {
                    ...gameData.data,
                    SpriteSheetFrames: { get: async () => ({ frames: {} }) },
                },
                spriteFromPict: () => new PIXI.Sprite(),
                spriteFromPictAsync: async () => new PIXI.Sprite(),
                textureFromPict: () => PIXI.Texture.EMPTY,
                textureFromPictAsync: async () => PIXI.Texture.EMPTY,
                textureFromCicn: async () => PIXI.Texture.EMPTY,
                textureFromPpat: async () => PIXI.Texture.EMPTY,
            } as unknown as DisplayAssetDataInterface;
            const said: string[] = [];
            const world = new World();
            world.resources.set(SimulationGameDataResource, gameData);
            world.resources.set(DisplayAssetDataResource, displayAssets);
            world.resources.set(ControlsSubject, new Subject<ControlEvent>());
            world.resources.set(SystemIdResource, SOL);
            world.resources.set(Stage, new PIXI.Container());
            world.resources.set(ScreenSize, { x: 1920, y: 1080 });
            world.resources.set(DisplayScaleResource, { ui: 1, global: 1 });
            world.resources.set(StatusLineResource, {
                setMessage: (message: string) => { said.push(message); },
            } as never);
            await world.addPlugin(TimePlugin);
            await world.addPlugin(ShipMissionOfferPlugin);
            world.entities.set('player', new Entity('pilot')
                .addComponent(PlayerShipSelector, undefined)
                .addComponent(ShipComponent, { id: ARGOSY })
                .addComponent(CreditsComponent, { credits: 10_000 })
                .addComponent(OutfitsStateComponent, new Map())
                .addComponent(CargoComponent, new Map())
                .addComponent(ControlBitsComponent, new Set<number>())
                .addComponent(ActiveRanksComponent, new Set<string>())
                .addComponent(MissionsComponent, new Map())
                .addComponent(GameDateComponent,
                    { day: 1, month: 1, year: 1177 }));
            world.entities.set('rover', new Entity('rover')
                .addComponent(PersComponent,
                    { id: ROVER, name: 'Deep Rover', subtitle: '' })
                .addComponent(GovtComponent, { id: CIVVIES }));
            world.step();
            await settle();
            world.step();
            await settle();
            const popup = world.resources.get(ShipOfferPopupResource)!;
            /** Hails Deep Rover; withdraws the offer if one comes up. */
            const hail = async () => {
                let finished = false;
                const result = presentShipOffer(world, 'rover', 'hail')
                    .then(answer => { finished = true; return answer; });
                for (let i = 0; i < 3000 && !finished
                    && !popup.container.visible; i++) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
                const shown = popup.container.visible;
                if (shown) {
                    popup.withdraw();
                }
                return { result: await result, shown };
            };
            return { world, said, hail };
        }

        it('a failed roll: no "hail me", and the hail is plain', async () => {
            // The visit's roll, made before the encounter: 30 misses a 30%
            // mission (rolls pass below the percentage).
            offerRollsForSystem(SOL).set(RUSH, 30);
            const { said, hail } = await encounter();
            expect(said.filter(line => line.includes('Deep Rover')))
                .toEqual([]);
            for (let i = 0; i < 3; i++) {
                expect(await hail()).withContext(`hail ${i}`)
                    .toEqual({ result: false, shown: false });
            }
        });

        it('a passed roll: "hail me", and EVERY hail offers', async () => {
            offerRollsForSystem(SOL).set(RUSH, 29);
            const { said, hail } = await encounter();
            expect(said.some(line => line.startsWith('Deep Rover:')
                && line.includes('hail me if you\'re interested')))
                .withContext(JSON.stringify(said)).toBeTrue();
            for (let i = 0; i < 3; i++) {
                // Withdrawn unanswered, so 'declined' — but SHOWN.
                expect(await hail()).withContext(`hail ${i}`)
                    .toEqual({ result: 'declined', shown: true });
            }
        });

        it('an unrolled visit: the quote draws the roll and the hail keeps it',
            async () => {
                const random = spyOn(Math, 'random');
                for (const draw of [0.05, 0.95]) {
                    const rolls = offerRollsForSystem(SOL);
                    rolls.clear();
                    random.and.returnValue(draw);
                    const { said, hail } = await encounter();
                    expect(rolls.get(RUSH)).withContext(`draw ${draw}`)
                        .toEqual(draw * 100);
                    // Every later draw would say the opposite.
                    random.and.returnValue(1 - draw - 0.001);
                    const quoted = said.some(line =>
                        line.startsWith('Deep Rover:'));
                    const hailed = await hail();
                    expect(quoted).withContext(`draw ${draw}`)
                        .toEqual(draw < 0.3);
                    expect(hailed.shown).withContext(`draw ${draw}`)
                        .toEqual(quoted);
                }
            });
    });
