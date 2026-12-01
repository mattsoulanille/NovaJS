import "jasmine";
import { MockGameData } from "novadatainterface/mock_game_data";
import { getDefaultPlanetData } from "novadatainterface/planet_data";
import { getDefaultSystemData } from "novadatainterface/system_data";
import * as PIXI from "pixi.js";
import { Subject } from "rxjs";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { ControlAction, ControlEvent } from "../nova_plugin/core/index.js";
import {
    DISCOVERY_ENTERED, DISCOVERY_UNKNOWN,
} from "../nova_plugin/player/index.js";
import { Button } from "./button.js";
import { FindDialog } from "./find_dialog.js";
import {
    GATE_MAP_PROMPT, GATE_MAP_SELECTED_TITLE, GateMap, GateMapResult,
    HYPERGATE_DESTINATION_TITLE,
} from "./gate_map.js";
import { installHeadlessPixi } from "./headless_pixi_fixture.js";
import { Starmap } from "./starmap.js";
import {
    defaultMapViewState, MapViewState, STARMAP_BUTTON_Y, STARMAP_BUTTONS,
} from "./starmap_button_row.js";
import { DEFAULT_ZOOM, ZOOM_STEP } from "./starmap_viewport.js";

/**
 * The gate map's button row and keys (reference "Gate map buttons
 * (gatemapui)"), on wave 27's Kit Gate N1 rig as gatemapui ran it: N1's
 * gate links to N2 (entered here) and N3 (unexplored); Kit Gate Lane is an
 * entered hyperspace neighbour the gate does not offer. The original draws
 * the gate map in the star map's dialog with the same six buttons; Show /
 * Hide Borders, - / + and `=` / `-` act as on the star map and share its
 * zoom and borders; Clear Route stays grey; Find picks an offered system,
 * and only SHOWS any other ("Selected System:", the pick kept for Done);
 * Space shows the current system again, the pick kept; a Find of the
 * unexplored N3 does the same as Space; the date reads at the strip's
 * right.
 */
describe('the gate map\'s buttons (gatemapui)', () => {
    beforeAll(() => installHeadlessPixi());

    const N1 = 'kit:1204';
    const N2 = 'kit:1205';
    const N3 = 'kit:1206';
    const LANE = 'kit:1207';
    /** A plain button press (no modifier). */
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
        const gate = (id: string, name: string, destinations: string[]) => {
            const base = getDefaultPlanetData();
            data.data.Planet.map.set(id, {
                ...base, id, name,
                flags: { ...base.flags, canLand: true, uninhabited: false },
                gate: { kind: 'hypergate', destinations, emergenceAngle: null },
            });
        };
        gate('kit:1610', 'Kit Gate N1 Gate', ['kit:1611', 'kit:1612']);
        gate('kit:1611', 'Kit Gate N2 Gate', ['kit:1610']);
        gate('kit:1612', 'Kit Gate N3 Gate', ['kit:1610']);
        const sys = (id: string, name: string, position: [number, number],
            planets: string[], links: string[]) => {
            data.data.System.map.set(id, {
                ...getDefaultSystemData(), id, name, position, planets, links,
            });
        };
        sys(N1, 'Kit Gate N1', [-760, -1860], ['kit:1610'], [N2, LANE]);
        sys(N2, 'Kit Gate N2', [-700, -1860], ['kit:1611'], [N1]);
        sys(N3, 'Kit Gate N3', [-760, -1920], ['kit:1612'], []);
        sys(LANE, 'Kit Gate Lane', [-820, -1860], [], [N1]);
        return data;
    }

    const known = (id: string) => id === N3
        ? DISCOVERY_UNKNOWN : DISCOVERY_ENTERED;

    interface Internals {
        buttons: Record<keyof typeof STARMAP_BUTTONS, Button>;
        findDialog: FindDialog;
        dateText: PIXI.Text;
    }

    async function open(view: MapViewState = defaultMapViewState(),
        input: Partial<GateMapResult> = {}) {
        const controls = new Subject<ControlEvent>();
        const map = new GateMap(displayAssets(),
            gameData() as unknown as SimulationGameDataInterface, controls,
            known, view);
        await map.buildPromise;
        const shown = map.show({
            gateSpob: 'kit:1610', systemId: N1, destinationSpob: null,
            ...input,
        });
        await new Promise(resolve => setTimeout(resolve, 0));
        const internals = map as unknown as Internals;
        const press = (action: ControlAction) =>
            controls.next({ action, state: 'start' });
        const find = async (name: string) => {
            press('attack');
            expect(internals.findDialog.shown).toBeTrue();
            internals.findDialog.type(name);
            internals.findDialog.confirm();
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        return { map, shown, internals, press, find };
    }

    async function openStarmap(view: MapViewState) {
        const starmap = new Starmap(displayAssets(),
            gameData() as unknown as SimulationGameDataInterface, N1,
            new Subject<ControlEvent>(), undefined, undefined, undefined,
            known, undefined, undefined, undefined, view);
        await starmap.buildPromise;
        const shown = starmap.show([]);
        await new Promise(resolve => setTimeout(resolve, 0));
        const internals = starmap as unknown as {
            buttons: Internals['buttons'],
            systemGraph: { zoom: number, bordersShown: boolean },
        };
        return { starmap, shown, internals };
    }

    it('has the star map\'s six buttons, where the star map has them',
        async () => {
            const { map, shown, internals } = await open();
            for (const [name, { x }] of Object.entries(STARMAP_BUTTONS)) {
                const button = internals.buttons[
                    name as keyof typeof STARMAP_BUTTONS];
                expect(button.container.parent).withContext(name)
                    .toBe(map.container);
                expect(button.container.x).withContext(name).toBe(x);
                expect(button.container.y).withContext(name)
                    .toBe(STARMAP_BUTTON_Y);
            }
            map.dismiss();
            await shown;
        });

    it('keeps Clear Route grey, before and after a pick', async () => {
        const { map, shown, internals } = await open();
        expect(internals.buttons.clear.state).toBe('grey');
        map.pickSystem(N2);
        expect(internals.buttons.clear.state).toBe('grey');
        // A press reaches nothing: the pick stands.
        internals.buttons.clear.click.next(PRESS);
        expect(map.graph?.selectedSystem).toBe(N2);
        map.done();
        expect((await shown).destinationSpob).toBe('kit:1611');
    });

    it('shows and hides the borders, sharing the switch with the star map',
        async () => {
            const view = defaultMapViewState();
            const { map, shown, internals } = await open(view);
            expect(map.graph?.bordersShown).toBeFalse();
            internals.buttons.borders.click.next(PRESS);
            expect(map.graph?.bordersShown).toBeTrue();
            expect(view.bordersShown).toBeTrue();
            map.dismiss();
            await shown;

            const star = await openStarmap(view);
            expect(star.internals.systemGraph.bordersShown).toBeTrue();
            // The label reads Hide Borders on the star map too.
            star.internals.buttons.borders.click.next(PRESS);
            expect(view.bordersShown).toBeFalse();
            star.starmap.dismiss();
            await star.shown;

            const again = await open(view);
            expect(again.map.graph?.bordersShown).toBeFalse();
            again.map.dismiss();
            await again.shown;
        });

    it('zooms on - / + and `=` / `-`, one star map step each, and the two '
        + 'maps share the zoom', async () => {
            const view = defaultMapViewState();
            const { map, shown, internals, press } = await open(view);
            const zoom = () => map.graph?.zoom ?? NaN;
            expect(zoom()).toBeCloseTo(DEFAULT_ZOOM, 6);
            internals.buttons.zoomIn.click.next(PRESS);
            expect(zoom()).toBeCloseTo(DEFAULT_ZOOM * ZOOM_STEP ** 2, 6);
            press('globalScaleDown');
            press('globalScaleDown');
            expect(zoom()).toBeCloseTo(DEFAULT_ZOOM / ZOOM_STEP ** 2, 6);
            map.dismiss();
            await shown;

            // The star map opens at the gate map's zoom (gatemapui
            // `28-regmap_after_transit.png`) ...
            const star = await openStarmap(view);
            expect(star.internals.systemGraph.zoom)
                .toBeCloseTo(DEFAULT_ZOOM / ZOOM_STEP ** 2, 6);
            star.internals.buttons.zoomIn.click.next(PRESS);
            star.starmap.dismiss();
            await star.shown;
            // ... and the gate map at the star map's (`06-gatemap_open.png`).
            const again = await open(view);
            expect(again.map.graph?.zoom).toBeCloseTo(DEFAULT_ZOOM, 6);
            again.map.dismiss();
            await again.shown;
        });

    it('picks an offered system Find names, as a click does', async () => {
        const { map, shown, find } = await open();
        await find('Kit Gate N2');
        expect(map.graph?.selectedSystem).toBe(N2);
        expect(map.graph?.focusedSystem).toBe(N2);
        expect(map.propertiesText.slice(0, 2))
            .toEqual([HYPERGATE_DESTINATION_TITLE, 'Kit Gate N2']);
        map.done();
        expect((await shown).destinationSpob).toBe('kit:1611');
    });

    it('shows any other system Find names as "Selected System:", the pick '
        + 'kept for Done', async () => {
            const { map, shown, find } = await open();
            map.pickSystem(N3);
            await find('Kit Gate Lane');
            expect(map.graph?.focusedSystem).toBe(LANE);
            expect(map.graph?.selectedSystem).toBe(N3);
            expect(map.propertiesText).toEqual([
                GATE_MAP_SELECTED_TITLE, 'Kit Gate Lane',
                'Uninhabited System', 'Ports: None',
                'Navigation Hazards: None',
            ]);
            // gatemapui run 2: "Exiting hypergate in the Kit Gate N3
            // system" after exactly this.
            map.done();
            expect((await shown).destinationSpob).toBe('kit:1612');
        });

    it('lifts off from a Find of another system with nothing picked',
        async () => {
            const { map, shown, find } = await open();
            await find('Kit Gate Lane');
            expect(map.graph?.focusedSystem).toBe(LANE);
            map.done();
            expect((await shown).destinationSpob).toBeNull();
        });

    it('shows the current system again on Space, the pick kept', async () => {
        const { map, shown, press } = await open();
        map.pickSystem(N2);
        press('firePrimary');
        expect(map.graph?.focusedSystem).toBe(N1);
        expect(map.propertiesText).toEqual([
            'Current System:', 'Kit Gate N1', 'Uninhabited System',
            GATE_MAP_PROMPT,
        ]);
        map.done();
        expect((await shown).destinationSpob).toBe('kit:1611');
    });

    it('shows the current system for a Find of an unexplored one, and '
        + 'changes nothing for a name nothing answers to', async () => {
            const { map, shown, find } = await open();
            await find('Kit Gate Lane');
            await find('Kit Gate N3');
            expect(map.graph?.focusedSystem).toBe(N1);
            expect(map.graph?.selectedSystem).toBeUndefined();
            expect(map.propertiesText[0]).toBe('Current System:');
            map.pickSystem(N2);
            await find('Zzzq');
            expect(map.graph?.focusedSystem).toBe(N2);
            expect(map.propertiesText[0]).toBe(HYPERGATE_DESTINATION_TITLE);
            map.dismiss();
            await shown;
        });

    it('reads the docked ship\'s date at the strip\'s right', async () => {
        const { map, shown, internals } = await open(defaultMapViewState(),
            { date: { day: 23, month: 6, year: 1177 } });
        expect(internals.dateText.text).toBe('June 23rd, 1177 NC');
        map.dismiss();
        await shown;
    });
});
