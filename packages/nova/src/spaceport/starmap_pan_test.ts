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
import { FindDialog } from "./find_dialog.js";
import { GateMap } from "./gate_map.js";
import { installHeadlessPixi } from "./headless_pixi_fixture.js";
import { Starmap } from "./starmap.js";
import {
    defaultMapViewState, MAP_FOUND_SOUND, MAP_NOT_FOUND_SOUND,
    MAP_SPACE_SOUND, MapViewState,
} from "./starmap_button_row.js";
import { BASE_SCALE } from "./starmap_viewport.js";
import { SystemGraph } from "./system_graph.js";

/**
 * The maps' pan memory and their Space / Find sounds (reference "Star map
 * pan, Space and Find sounds (mappan)"). The original keeps where the
 * view was left across openings, a landing and take-off, and between the
 * star map and the gate map (gatemapui), until Space re-centres it or the
 * player arrives in another system; Space plays snd 154 whether or not
 * the view was already there; a Find plays 154 when it finds a system and
 * 153 when it finds none.
 *
 * The rig is wave 27's Kit Gate N1 (as gate_map_buttons_test.ts): N1's
 * gate offers N2 (entered) and N3 (unexplored); Kit Gate Lane is an
 * entered neighbour the gate does not offer.
 */
describe('the maps\' pan memory and sounds (mappan)', () => {
    beforeAll(() => installHeadlessPixi());

    const N1 = 'kit:1204';
    const N2 = 'kit:1205';
    const N3 = 'kit:1206';
    const LANE = 'kit:1207';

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

    /** Where `id` is drawn, in laid-out map coordinates. */
    const at = (position: [number, number]) =>
        position.map(c => c * BASE_SCALE);
    const N1_AT = at([-760, -1860]);
    const N2_AT = at([-700, -1860]);
    const LANE_AT = at([-820, -1860]);

    async function openStarmap(view: MapViewState, home = N1) {
        const controls = new Subject<ControlEvent>();
        const starmap = new Starmap(displayAssets(),
            gameData() as unknown as SimulationGameDataInterface, home,
            controls, undefined, undefined, undefined, known, undefined,
            undefined, undefined, view);
        const sounds: string[] = [];
        starmap.sound.subscribe(id => sounds.push(id));
        await starmap.buildPromise;
        const internals = starmap as unknown as {
            systemGraph: SystemGraph, findDialog: FindDialog,
        };
        let shown: Promise<string[]> | undefined;
        const show = async () => {
            shown = starmap.show([]);
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        const close = async () => {
            starmap.done();
            await shown;
        };
        const press = (action: ControlAction) =>
            controls.next({ action, state: 'start' });
        const find = async (name: string) => {
            press('attack');
            internals.findDialog.type(name);
            internals.findDialog.confirm();
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        const centre = () => internals.systemGraph.viewCentre;
        await show();
        return { starmap, show, close, press, find, centre, sounds };
    }

    async function openGateMap(view: MapViewState) {
        const controls = new Subject<ControlEvent>();
        const map = new GateMap(displayAssets(),
            gameData() as unknown as SimulationGameDataInterface, controls,
            known, view);
        const sounds: string[] = [];
        map.sound.subscribe(id => sounds.push(id));
        await map.buildPromise;
        const shown = map.show({
            gateSpob: 'kit:1610', systemId: N1, destinationSpob: null,
        });
        await new Promise(resolve => setTimeout(resolve, 0));
        const findDialog = (map as unknown as { findDialog: FindDialog })
            .findDialog;
        const press = (action: ControlAction) =>
            controls.next({ action, state: 'start' });
        const find = async (name: string) => {
            press('attack');
            findDialog.type(name);
            findDialog.confirm();
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        const centre = () => map.graph!.viewCentre;
        const close = async () => {
            map.dismiss();
            await shown;
        };
        return { map, close, press, find, centre, sounds };
    }

    function expectCentre(actual: number[], expected: number[]) {
        expect(actual[0]).toBeCloseTo(expected[0], 3);
        expect(actual[1]).toBeCloseTo(expected[1], 3);
    }

    it('keeps the star map\'s pan across openings until Space', async () => {
        const map = await openStarmap(defaultMapViewState());
        expectCentre(map.centre(), N1_AT);
        map.press('right');
        map.press('right');
        const panned = map.centre();
        expect(panned[0]).toBeGreaterThan(N1_AT[0]);
        await map.close();
        await map.show();
        expectCentre(map.centre(), panned);
        // Space: back on the current system, and kept so.
        map.press('firePrimary');
        expectCentre(map.centre(), N1_AT);
        await map.close();
        await map.show();
        expectCentre(map.centre(), N1_AT);
        await map.close();
    });

    it('shares the pan between the star map and the gate map',
        async () => {
            const view = defaultMapViewState();
            const star = await openStarmap(view);
            await star.find('Kit Gate N2');
            expectCentre(star.centre(), N2_AT);
            await star.close();

            // gatemapui: the gate map reopened where the star map's view
            // had been left, and the star map where the gate map's Find
            // left it.
            const gate = await openGateMap(view);
            expectCentre(gate.centre(), N2_AT);
            await gate.find('Kit Gate Lane');
            expectCentre(gate.centre(), LANE_AT);
            await gate.close();

            const again = await openStarmap(view);
            expectCentre(again.centre(), LANE_AT);
            await again.close();
        });

    it('opens centred on the current system after an arrival elsewhere',
        async () => {
            const view = defaultMapViewState();
            const map = await openStarmap(view);
            map.press('left');
            await map.close();
            expect(view.centre?.system).toBe(N1);
            // The same pan, but the player is now in N2 (a new display
            // world's star map).
            const there = await openStarmap(view, N2);
            expectCentre(there.centre(), N2_AT);
            expect(view.centre?.system).toBe(N2);
            await there.close();
        });

    it('plays snd 154 on Space, already centred or not', async () => {
        const map = await openStarmap(defaultMapViewState());
        map.press('firePrimary');
        map.press('right');
        map.press('firePrimary');
        expect(map.sounds).toEqual([MAP_SPACE_SOUND, MAP_SPACE_SOUND]);
        expect(MAP_SPACE_SOUND).toBe('nova:154');
        await map.close();
    });

    it('plays 154 for a Find that finds a system and 153 for one that does '
        + 'not, on the star map', async () => {
            const map = await openStarmap(defaultMapViewState());
            await map.find('Kit Gate Lane');
            await map.find('Zzzq');
            // Only an unexplored system answers to it: not found.
            await map.find('Kit Gate N3');
            expect(map.sounds).toEqual([MAP_FOUND_SOUND,
                MAP_NOT_FOUND_SOUND, MAP_NOT_FOUND_SOUND]);
            expect([MAP_FOUND_SOUND, MAP_NOT_FOUND_SOUND])
                .toEqual(['nova:154', 'nova:153']);
            await map.close();
        });

    it('plays the same sounds on the gate map', async () => {
        const gate = await openGateMap(defaultMapViewState());
        gate.press('firePrimary');
        // Offered (picked), explored but not offered (shown), the
        // unexplored offered N3 (back to the current system, but found:
        // 154 on the original), nothing.
        await gate.find('Kit Gate N2');
        await gate.find('Kit Gate Lane');
        await gate.find('Kit Gate N3');
        expect(gate.map.graph?.focusedSystem).toBe(N1);
        await gate.find('Zzzq');
        expect(gate.sounds).toEqual([MAP_SPACE_SOUND, MAP_FOUND_SOUND,
            MAP_FOUND_SOUND, MAP_FOUND_SOUND, MAP_NOT_FOUND_SOUND]);
        await gate.close();
    });
});
