import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { CreditsComponent } from '../nova_plugin/player/index.js';
import { ShipComponent } from '../nova_plugin/ship/index.js';
import { GateMap } from './gate_map.js';
import { HailCallbacks, HailContext, HailDialog } from './hail_dialog.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { HireEscortDialog } from './hire_escort.js';
import { MenuControls } from './menu_controls.js';
import { OfferPopup } from './offer_popup.js';
import { PlayerInfoDialog } from './player_info.js';
import { ShipInfoDialog } from './ship_info.js';
import { Starmap } from './starmap.js';

/**
 * A dialog that builds its texts anew each time it opens must destroy the
 * last ones. Every PIXI.Text owns a canvas that PIXI's process-wide texture
 * caches hold until the Text is destroyed, so one that is only removed from
 * its container is never freed: the star map left ten behind per opening,
 * the player info dialog some thirty per General page.
 *
 * Each spec opens the real dialog again and again and counts those caches.
 */
describe('a dialog opened many times', () => {
    beforeAll(() => installHeadlessPixi());

    afterEach(() => {
        expect(MenuControls.focused).toBeUndefined();
    });

    /** One texture for every picture, as the asset cache shares them. */
    let shared: PIXI.Texture;
    beforeEach(() => {
        shared = new PIXI.Texture(new PIXI.BaseTexture());
    });
    afterEach(() => {
        expect(shared.baseTexture.destroyed)
            .withContext('a texture of the asset cache').toBeFalse();
        // PIXI drops a destroyed texture's own fields.
        expect(shared.orig).withContext('a texture of the asset cache')
            .toBeTruthy();
    });

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(shared),
            spriteFromPictAsync: async () => new PIXI.Sprite(shared),
            textureFromPict: () => shared,
            textureFromPictAsync: async () => shared,
            textureFromCicn: async () => shared,
            textureFromPpat: async () => shared,
            // Every caption takes its stock fallback.
            data: {
                StringTable: {
                    get: async () => { throw new Error('no strings'); },
                    getCached: () => undefined,
                },
            },
        } as unknown as DisplayAssetDataInterface;
    }

    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    async function until(ready: () => boolean) {
        for (let i = 0; i < 200 && !ready(); i++) {
            await flush();
        }
        expect(ready()).toBeTrue();
    }

    const cached = () => [PIXI.utils.BaseTextureCache, PIXI.utils.TextureCache]
        .map(cache => Object.keys(cache).length);

    const ROUNDS = 6;
    /** `round` opens the dialog and closes it. The first two rounds may
     * leave what the dialog keeps; the later ones must leave nothing. */
    async function expectNothingLeft(round: () => Promise<void>) {
        await round();
        await round();
        const before = cached();
        for (let i = 0; i < ROUNDS; i++) {
            await round();
        }
        expect(cached()).withContext(`cached textures after ${ROUNDS} more `
            + 'openings').toEqual(before);
    }

    it('leaves no texts behind: the star map', async () => {
        const map = new Starmap(displayAssets(), await getSyntheticGameData(),
            SYNTHETIC.systems.thessaly, new Subject<ControlEvent>());
        await map.buildPromise;
        await expectNothingLeft(async () => {
            const shown = map.show([]);
            await until(() => map.container.visible);
            map.refreshProperties();
            map.dismiss();
            await shown;
        });
    });

    it('leaves no texts behind: the gate map', async () => {
        const map = new GateMap(displayAssets(), await getSyntheticGameData(),
            new Subject<ControlEvent>());
        await map.buildPromise;
        await expectNothingLeft(async () => {
            const shown = map.show({
                gateSpob: SYNTHETIC.planets.kestrelGate,
                systemId: SYNTHETIC.systems.kestrel, destinationSpob: null,
            });
            await until(() => map.container.visible);
            map.pickSystem(SYNTHETIC.systems.vael);
            map.dismiss();
            await shown;
        });
    });

    it('leaves no texts behind: the player info, page by page', async () => {
        const gameData = await getSyntheticGameData();
        const dialog = new PlayerInfoDialog(displayAssets(), gameData,
            new Subject<ControlEvent>());
        const player = new Entity()
            .addComponent(ShipComponent, { id: SYNTHETIC.ships.skiff })
            .addComponent(CreditsComponent, { credits: 1000 });
        await expectNothingLeft(async () => {
            const shown = dialog.show(player);
            await until(() => dialog.container.visible);
            for (const page of ['cargo', 'extras', 'honors', 'general'] as
                const) {
                dialog['showPage'](page);
            }
            dialog['closed'].next();
            await shown;
        });
    });

    it('leaves no texts behind: the ship info, with a picture and without',
        async () => {
            const gameData = await getSyntheticGameData();
            const ship = await gameData.data.Ship.get(SYNTHETIC.ships.corsair);
            const dialog = new ShipInfoDialog(displayAssets(), gameData,
                new Subject<ControlEvent>());
            await expectNothingLeft(async () => {
                for (const picture of ['nova:20000', null]) {
                    const shown = dialog.show(ship, picture);
                    await until(() => dialog.container.visible);
                    dialog['closed'].next();
                    await shown;
                }
            });
        });

    it('leaves no texts behind: the hire escort dialog', async () => {
        const dialog = new HireEscortDialog(displayAssets(),
            await getSyntheticGameData(), new Subject<ControlEvent>(),
            SYNTHETIC.planets.port);
        await expectNothingLeft(async () => {
            const shown = dialog.show({ credits: 10_000_000 }, []);
            await until(() => dialog.container.visible);
            dialog['itemGrid']!.right();
            dialog['closed'].next();
            await shown;
        });
    });

    it('leaves no texts behind: the offer popup, which keeps its shield',
        async () => {
            const popup = new OfferPopup(displayAssets());
            const long = 'A long offer. '.repeat(300);
            await expectNothingLeft(async () => {
                for (const pict of [null, 'nova:5000']) {
                    const shown = popup.show(long,
                        { accept: 'Yes', refuse: 'No' }, { pict });
                    expect(popup['shield'].parent).toBe(popup.container);
                    expect(popup['shield'].destroyed).toBeFalse();
                    popup.withdraw();
                    await shown;
                }
            });
        });

    it('does not trip over a popup\'s picture that loads after it closed',
        async () => {
            const popup = new OfferPopup(displayAssets());
            const shown = popup.show('An offer.', { accept: 'Yes' },
                { pict: 'nova:5000' });
            popup.withdraw();
            await shown;
            expect(() => shared.baseTexture.emit('loaded',
                shared.baseTexture)).not.toThrow();
        });

    it('leaves no texts behind: the hail dialog, its buttons included',
        async () => {
            const callbacks = jasmine.createSpyObj<HailCallbacks>('callbacks',
                ['requestAssistance', 'bribe', 'messagePlayer',
                    'escortAction', 'playSound']);
            const dialog = new HailDialog(displayAssets(),
                new Subject<ControlEvent>(), callbacks);
            const hostile: HailContext = {
                variant: 'ship', heading: 'Class: Wren\nStatus: Hostile',
                image: null, body: 'What is it?',
                bribe: { amount: 3000, canAfford: true, purpose: 'mercy' },
            };
            await expectNothingLeft(async () => {
                const shown = dialog.show(hostile);
                await until(() => dialog.container.visible);
                dialog['pressBeg']();
                await flush();
                dialog.withdraw();
                await shown;
            });
        });
});
