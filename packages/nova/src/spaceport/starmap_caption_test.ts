import "jasmine";
import { MockGameData } from "novadatainterface/mock_game_data";
import { getDefaultSystemData } from "novadatainterface/system_data";
import * as PIXI from "pixi.js";
import { Subject } from "rxjs";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { overrideEnhancements } from "../enhancements.js";
import { ControlAction, ControlEvent } from "../nova_plugin/core/index.js";
import {
    DISCOVERY_ENTERED, DISCOVERY_UNKNOWN,
} from "../nova_plugin/player/index.js";
import { Button } from "./button.js";
import { FindDialog } from "./find_dialog.js";
import { installHeadlessPixi } from "./headless_pixi_fixture.js";
import { RouteStateStore, Starmap } from "./starmap.js";
import { STARMAP_BUTTONS } from "./starmap_button_row.js";
import {
    CURRENT_SYSTEM_CAPTION, DESTINATION_SYSTEM_CAPTION,
    SELECTED_SYSTEM_CAPTION, starmapCaption,
} from "./starmap_properties.js";
import { SystemGraph } from "./system_graph.js";

/**
 * The star map column's first caption (reference "Star map caption and
 * gate-map nebulae (maplabel)", stock data around Tichel). The original
 * keeps a DESTINATION switch beside the shown system: a plain click on a
 * neighbour, Tab and opening on the next jump turn it on; a plain click on
 * any other system and Clear Route turn it off; a shift-click, a Find and
 * Space leave it. On, the caption is "Destination System:" whatever is
 * shown; off, "Current System:" for the current system and "Selected
 * System:" for any other.
 *
 * The rig mirrors Tichel's: the current system HOME has the neighbours
 * KANIA and UNIN; ARIA is UNIN's neighbour (two jumps out, as Aria was),
 * FAR a neighbour of KANIA's, and KON an unexplored neighbour of KANIA's
 * (a dim ring, as Kon was).
 */
describe('the star map column\'s caption (maplabel)', () => {
    beforeAll(() => installHeadlessPixi());
    afterEach(() => overrideEnhancements({}));

    const HOME = 'nova:129';
    const KANIA = 'nova:128';
    const UNIN = 'nova:327';
    const ARIA = 'nova:310';
    const FAR = 'nova:202';
    const KON = 'nova:152';
    const PRESS = { option: false, shift: false };

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: {},
        } as unknown as DisplayAssetDataInterface;
    }

    function gameData(): MockGameData {
        const data = new MockGameData();
        const sys = (id: string, name: string, position: [number, number],
            links: string[]) => {
            data.data.System.map.set(id, {
                ...getDefaultSystemData(), id, name, position, links,
            });
        };
        sys(HOME, 'Tichel', [110, 40], [KANIA, UNIN]);
        sys(KANIA, 'Kania', [160, -20], [HOME, FAR, KON]);
        sys(UNIN, 'Unin', [143, 71], [HOME, ARIA]);
        sys(ARIA, 'Aria', [179, 84], [UNIN]);
        sys(FAR, 'NGC-1743', [208, 11], [KANIA]);
        sys(KON, 'Kon', [170, -60], [KANIA]);
        return data;
    }

    const known = (id: string) => id === KON
        ? DISCOVERY_UNKNOWN : DISCOVERY_ENTERED;

    interface Internals {
        systemGraph: SystemGraph;
        propContainer: PIXI.Container;
        buttons: Record<keyof typeof STARMAP_BUTTONS, Button>;
        findDialog: FindDialog;
    }

    async function open() {
        const controls = new Subject<ControlEvent>();
        const store: RouteStateStore = { state: { pinned: [] } };
        const starmap = new Starmap(displayAssets(),
            gameData() as unknown as SimulationGameDataInterface, HOME,
            controls, () => new Set(), () => [], store, known);
        await starmap.buildPromise;
        const internals = starmap as unknown as Internals;
        let shown: Promise<string[]> | undefined;
        const show = async (route: string[] = []) => {
            shown = starmap.show(route);
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        const close = async () => {
            starmap.done();
            return await shown!;
        };
        /** The column's first caption and the system's name under it. */
        const column = () => {
            const texts = internals.propContainer.children
                .filter((c): c is PIXI.Text => c instanceof PIXI.Text)
                .map(t => t.text);
            return texts.slice(0, 2).join(' ');
        };
        const click = (id: string, shift = false) =>
            internals.systemGraph.clickSystem(id, shift);
        const press = (action: ControlAction) =>
            controls.next({ action, state: 'start' });
        const find = async (name: string) => {
            press('attack');
            internals.findDialog.type(name);
            internals.findDialog.confirm();
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        await show();
        return {
            starmap, internals, show, close, column, click, press, find,
            store,
        };
    }

    it('names the three captions', () => {
        expect(starmapCaption(true, false)).toBe(CURRENT_SYSTEM_CAPTION);
        expect(starmapCaption(false, false)).toBe(SELECTED_SYSTEM_CAPTION);
        expect(starmapCaption(false, true)).toBe(DESTINATION_SYSTEM_CAPTION);
        expect(starmapCaption(true, true)).toBe(DESTINATION_SYSTEM_CAPTION);
    });

    it('opens on the current system with nothing plotted', async () => {
        const { column, close } = await open();
        expect(column()).toBe('Current System: Tichel');
        await close();
    });

    it('reads "Destination" for a clicked neighbour and "Selected" for a '
        + 'system further out or unexplored', async () => {
            const { column, click, close } = await open();
            click(KANIA);
            expect(column()).toBe('Destination System: Kania');
            click(ARIA);
            expect(column()).toBe('Selected System: Aria');
            click(KON);
            expect(column()).toBe('Selected System: <Unknown>');
            click(HOME);
            expect(column()).toBe('Current System: Tichel');
            await close();
        });

    it('keeps the caption through shift-clicks: "Selected" from a fresh '
        + 'map, "Destination" after a plain click on the first hop',
        async () => {
            const fresh = await open();
            fresh.click(UNIN, true);
            expect(fresh.column()).toBe('Selected System: Unin');
            fresh.click(ARIA, true);
            expect(fresh.column()).toBe('Selected System: Aria');
            expect(fresh.internals.systemGraph.getEffectiveRoute())
                .toEqual([UNIN, ARIA]);
            await fresh.close();

            const plain = await open();
            plain.click(KANIA);
            plain.click(UNIN, true);
            expect(plain.column()).toBe('Destination System: Unin');
            plain.click(ARIA, true);
            expect(plain.column()).toBe('Destination System: Aria');
            await plain.close();
        });

    it('leaves the column alone on a shift-click the route cannot take',
        async () => {
            overrideEnhancements({ enhMapAutoRoute: false });
            const { column, click, close } = await open();
            click(KANIA);
            click(ARIA, true);
            expect(column()).toBe('Destination System: Kania');
            await close();
        });

    it('turns "Destination" to "Selected" on Clear Route', async () => {
        const { column, click, internals, close } = await open();
        click(KANIA);
        click(UNIN, true);
        expect(column()).toBe('Destination System: Unin');
        internals.buttons.clear.click.next(PRESS);
        expect(column()).toBe('Selected System: Unin');
        click(HOME);
        internals.buttons.clear.click.next(PRESS);
        expect(column()).toBe('Current System: Tichel');
        await close();
    });

    it('reads "Destination" after Tab, and keeps the caption through Find '
        + 'and Space', async () => {
            const { column, click, press, find, close } = await open();
            press('nextTarget');
            expect(column()).toBe('Destination System: Kania');
            await find('Aria');
            expect(column()).toBe('Destination System: Aria');
            press('firePrimary');
            expect(column()).toBe('Destination System: Tichel');
            click(FAR);
            expect(column()).toBe('Selected System: NGC-1743');
            await find('Unin');
            expect(column()).toBe('Selected System: Unin');
            press('firePrimary');
            expect(column()).toBe('Current System: Tichel');
            await close();
        });

    it('keeps the picked neighbour picked on a second click (row 3)',
        async () => {
            const { column, click, internals, close } = await open();
            click(KANIA);
            click(KANIA);
            expect(column()).toBe('Destination System: Kania');
            expect(internals.systemGraph.getRouteState().single)
                .toBe(KANIA);
            expect(await close()).toEqual([KANIA]);
        });

    it('drops the single jump on a plain click on any non-neighbour, the '
        + 'multi-jump route kept (rows 4, 16, 22)', async () => {
            const map = await open();
            map.click(KANIA);
            map.click(ARIA);
            expect(map.column()).toBe('Selected System: Aria');
            expect(map.internals.systemGraph.getRouteState().single)
                .toBeUndefined();
            // Back on the neighbour: the jump again, "Destination" (the
            // sequence NovaJS used to read "Selected" for, un-picking it).
            map.click(KANIA);
            expect(map.column()).toBe('Destination System: Kania');
            expect(map.internals.systemGraph.getRouteState().single)
                .toBe(KANIA);
            map.click(HOME);
            expect(map.column()).toBe('Current System: Tichel');
            expect(map.internals.systemGraph.getRouteState().single)
                .toBeUndefined();
            // A route to Aria and a jump to Kania; a click on the route's
            // end drops the jump only.
            map.click(UNIN, true);
            map.click(ARIA, true);
            map.click(KANIA);
            expect(map.internals.systemGraph.getRouteState())
                .toEqual({ pinned: [UNIN, ARIA], single: KANIA });
            map.click(ARIA);
            expect(map.column()).toBe('Selected System: Aria');
            expect(map.internals.systemGraph.getRouteState())
                .toEqual({ pinned: [UNIN, ARIA], single: undefined });
            expect(await map.close()).toEqual([UNIN, ARIA]);
        });

    it('greys Clear Route with only a single jump plotted (rows 2, 20)',
        async () => {
            const { click, internals, show, close } = await open();
            const clear = () => internals.buttons.clear.state;
            expect(clear()).toBe('grey');
            click(KANIA);
            expect(clear()).toBe('grey');
            click(UNIN, true);
            expect(clear()).toBe('normal');
            internals.buttons.clear.click.next(PRESS);
            expect(clear()).toBe('grey');
            click(KANIA);
            await show(await close());
            expect(clear()).toBe('grey');
            await close();
        });

    it('reopens on the next jump as "Destination"', async () => {
        const map = await open();
        map.click(UNIN, true);
        map.click(ARIA, true);
        const route = await map.close();
        expect(route).toEqual([UNIN, ARIA]);
        await map.show(route);
        expect(map.column()).toBe('Destination System: Unin');
        map.internals.buttons.clear.click.next(PRESS);
        const cleared = await map.close();
        await map.show(cleared);
        expect(map.column()).toBe('Current System: Tichel');
        map.click(KANIA);
        await map.show(await map.close());
        expect(map.column()).toBe('Destination System: Kania');
        await map.close();
    });
});
