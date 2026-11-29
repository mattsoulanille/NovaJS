import 'jasmine';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { Button } from './button.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { HireEscortDialog } from './hire_escort.js';
import { MenuControls } from './menu_controls.js';
import {
    compactInfoName, infoDialogName, NO_STANDARD_WEAPONS, STANDARD_WEAPONS,
} from './ship_info.js';

/**
 * The hire dialog's Info pill (Matthew 2026-11-28: "On the hire escort
 * screen, I think there's supposed to be an `info` button").
 *
 * bar/hire_escort/select_escort.png has Info left of Hire Escort / Done,
 * and bar/hire_escort/escort_info.png is what it opens: the shipyard's
 * ship-info sheet (PICT 8507) for the selected pilot's ship class, over
 * the hire frame. These drive the real dialog headlessly over the
 * synthetic data set (Port Amberline's bar; every hull there with
 * HireRandom 100 is always on offer).
 */
describe('hire escort Info', () => {
    beforeAll(() => installHeadlessPixi());

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            // No StringTable: every caption takes its stock fallback.
            data: {},
        } as unknown as DisplayAssetDataInterface;
    }

    const flush = () => new Promise(resolve => setTimeout(resolve, 0));

    /** Waits (bounded) until `ready` holds, for the async show() chains. */
    async function until(ready: () => boolean) {
        for (let i = 0; i < 200 && !ready(); i++) {
            await flush();
        }
        expect(ready()).toBeTrue();
    }

    function texts(container: PIXI.Container): string[] {
        const out: string[] = [];
        (function walk(node: PIXI.DisplayObject) {
            if (node instanceof PIXI.Text) {
                out.push(node.text);
            }
            for (const child of (node as PIXI.Container).children ?? []) {
                walk(child);
            }
        })(container);
        return out;
    }

    async function openHire() {
        const gameData = await getSyntheticGameData();
        const events = new Subject<ControlEvent>();
        const dialog = new HireEscortDialog(displayAssets(), gameData,
            events, SYNTHETIC.planets.port);
        const shown = dialog.show({ credits: 10_000_000 }, []);
        await until(() => dialog.container.visible);
        const buttons = dialog['buttons'] as Record<string, Button>;
        const press = (action: ControlEvent['action']) =>
            events.next({ action, state: 'start' });
        const close = async () => {
            if (dialog.shipInfo.container.visible) {
                dialog['shipInfo']['closed'].next();
                await flush();
            }
            dialog['closed'].next();
            await shown;
        };
        return { dialog, buttons, press, close, gameData };
    }

    it('draws Info left of Hire Escort and Done, greyed until a pilot is '
        + 'picked', async () => {
        const { dialog, buttons, press, close } = await openHire();
        try {
            expect(Object.keys(buttons)).toEqual(['info', 'hire', 'done']);
            expect(buttons.info.container.parent).toBe(dialog.container);
            expect(buttons.info.container.x)
                .toBeLessThan(buttons.hire.container.x);
            // Opens with nothing selected, as the shipyard does.
            expect(dialog['itemGrid']?.selection).toBeUndefined();
            expect(buttons.info.state).toBe('grey');
            expect(buttons.info.activate()).toBeFalse();
            expect(dialog.shipInfo.container.visible).toBeFalse();

            press('right');
            expect(dialog['itemGrid']?.selection).toBeDefined();
            expect(buttons.info.state).toBe('normal');
        } finally {
            await close();
        }
    });

    it('opens the ship-info sheet for the selected pilot\'s ship class, '
        + 'over the hire frame, and hands the keys back on Done', async () => {
        const { dialog, buttons, press, close } = await openHire();
        try {
            press('right');
            const ship = dialog['itemGrid']!.selection!;
            const hireControls = dialog['controls'] as MenuControls;
            expect(MenuControls.focused).toBe(hireControls);

            expect(buttons.info.activate()).toBeTrue();
            await until(() => dialog.shipInfo.container.visible);
            // The sheet is the hire frame's last child, so it draws (and
            // its shield catches clicks) over everything in the frame.
            expect(dialog.container.children.at(-1))
                .toBe(dialog.shipInfo.container);
            await until(() => texts(dialog.shipInfo.container)
                .includes(STANDARD_WEAPONS));
            const sheet = texts(dialog.shipInfo.container);
            // The hire dësc's picture decides the sheet (and its title).
            expect(sheet).toContain(ship.hireInfoPict
                ? infoDialogName(ship) : compactInfoName(ship));
            expect(dialog.shipInfo.container.getChildByName(
                'ShipInfoCompactSheet')?.visible).toBe(!ship.hireInfoPict);
            expect(sheet).toContain('Speed:');
            expect(MenuControls.focused).not.toBe(hireControls);

            // Return presses the sheet's Done; the hire dialog is still
            // up and has the keyboard again.
            expect(MenuControls.pressDefaultButton({ key: 'Enter' }))
                .toBeTrue();
            await until(() => !dialog.shipInfo.container.visible);
            expect(dialog.container.visible).toBeTrue();
            expect(MenuControls.focused).toBe(hireControls);
        } finally {
            await close();
        }
    });

    it('says "No standard weapons" alone, and drops Crew, for a crewless '
        + 'unarmed hull (escort_info.png\'s Cargo Drone)', async () => {
        const { dialog, gameData, close } = await openHire();
        try {
            const real = await gameData.data.Ship.get(SYNTHETIC.ships.mote);
            const drone = { ...real, outfits: {}, stockWeapons: [], crew: 0 };
            void dialog.shipInfo.show(drone);
            await until(() => texts(dialog.shipInfo.container)
                .includes(NO_STANDARD_WEAPONS));
            const sheet = texts(dialog.shipInfo.container);
            expect(sheet).not.toContain(STANDARD_WEAPONS);
            expect(sheet).not.toContain('Crew:');
            expect(sheet).toContain('Mass:');
        } finally {
            await close();
        }
    });
});
