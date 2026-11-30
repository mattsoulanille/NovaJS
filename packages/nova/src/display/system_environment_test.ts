import "jasmine";
import { Position } from "nova_ecs/datatypes/position";
import { Entity } from "nova_ecs/entity";
import {
    MovementState, MovementStateComponent,
} from "nova_ecs/plugins/movement_plugin";
import { World } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import { getIntegrationGameData } from "../communication/simulation_test_fixture.js";
import { SimulationGameDataResource, SystemIdResource } from "../nova_plugin/core/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { installHeadlessPixi } from "../spaceport/headless_pixi_fixture.js";
import type { AnimationGraphic } from "./animation_graphic.js";
import { AnimationGraphicComponent } from "./animation_graphic_plugin.js";
import { PixiAppResource } from "./pixi_app_resource.js";
import { DisplayRoot } from "./stage_resource.js";
import {
    applySystemBackground,
    effectiveMurk,
    FULL_MURK_VANISH_DISTANCE,
    MurkCentreResource,
    murkAlpha,
    MurkFadeSystem,
    MurkResource,
    MurkState,
    starfieldMurkAlpha,
    SystemEnvironmentPlugin,
} from "./system_environment_plugin.js";

// These assertions run against the real Nova game data (Nova_Data), so they
// pin the sÿst murk/interference/background-colour fields end to end: sÿst
// resource -> SystResource parser -> SystemParse -> SystemData.
describe("system environment data", () => {
    it("plumbs murk, interference, and background color for a murky system", async () => {
        const gameData = await getIntegrationGameData();
        // nova:155 is a reference murky system in Nova's own data.
        const system = await gameData.data.System.get("nova:155");
        expect(system.murk).toBe(50);
        expect(system.interference).toBe(50);
        expect(system.backgroundColor).toBe(0x00191900);
    });

    it("leaves a normal system with no haze, static, or tint", async () => {
        const gameData = await getIntegrationGameData();
        const system = await gameData.data.System.get("nova:130");
        expect(system.murk).toBe(0);
        expect(system.interference).toBe(0);
        expect(system.backgroundColor).toBe(0);
    });

    it("parses the radar static ppat patterns from Nova Graphics 1", async () => {
        const gameData = await getIntegrationGameData();
        const ids = (await gameData.ids).PpatImage;
        // Nova Graphics 1 ships ten sensor-static patterns, ids 128-137.
        for (let id = 128; id <= 137; id++) {
            expect(ids).toContain(`nova:${id}`);
        }
        const png = await gameData.data.PpatImage.get("nova:128");
        const bytes = new Uint8Array(png);
        // PNG magic: 137 80 78 71.
        expect([...bytes.slice(0, 4)]).toEqual([137, 80, 78, 71]);
        expect(bytes.length).toBeGreaterThan(100);
    });
});

describe("effectiveMurk", () => {
    const base = (over: Partial<MurkState> = {}): MurkState =>
        ({ systemMurk: 0, murkReduction: 0, ...over });

    it("passes the system murk through with no reduction", () => {
        expect(effectiveMurk(base({ systemMurk: 60 }))).toBe(60);
    });

    it("subtracts an outfit murk reduction", () => {
        expect(effectiveMurk(base({ systemMurk: 60, murkReduction: 25 }))).toBe(35);
    });

    it("never drops below zero", () => {
        expect(effectiveMurk(base({ systemMurk: 20, murkReduction: 100 }))).toBe(0);
    });

    it("clamps above 100", () => {
        expect(effectiveMurk(base({ systemMurk: 150 }))).toBe(100);
    });
});

describe("murkAlpha", () => {
    const murk = (systemMurk: number, murkReduction = 0): MurkState =>
        ({ systemMurk, murkReduction });

    it("leaves everything fully visible with no murk", () => {
        expect(murkAlpha(0, murk(0))).toBe(1);
        expect(murkAlpha(1e6, murk(0))).toBe(1);
    });

    it("keeps the player's own ship (distance zero) fully visible", () => {
        expect(murkAlpha(0, murk(100))).toBe(1);
    });

    it("renders the nearer half of the vanishing range fully", () => {
        // At murk 100 the vanishing range is FULL_MURK_VANISH_DISTANCE.
        const vanish = FULL_MURK_VANISH_DISTANCE;
        expect(murkAlpha(vanish / 2, murk(100))).toBe(1);
    });

    it("fades linearly to zero across the outer half", () => {
        const vanish = FULL_MURK_VANISH_DISTANCE;
        expect(murkAlpha(vanish * 3 / 4, murk(100))).toBeCloseTo(0.5);
        expect(murkAlpha(vanish, murk(100))).toBe(0);
        expect(murkAlpha(vanish * 2, murk(100))).toBe(0);
    });

    it("scales the vanishing range inversely with murk", () => {
        // Murk 50 sees twice as far as murk 100.
        const vanish50 = FULL_MURK_VANISH_DISTANCE * 2;
        expect(murkAlpha(vanish50 / 2, murk(50))).toBe(1);
        expect(murkAlpha(vanish50, murk(50))).toBe(0);
        expect(murkAlpha(vanish50 * 3 / 4, murk(50))).toBeCloseTo(0.5);
    });

    it("extends visibility when an outfit reduces murk", () => {
        const distance = FULL_MURK_VANISH_DISTANCE * 1.5;
        // Invisible at murk 100, but visible with a 50-point reduction.
        expect(murkAlpha(distance, murk(100))).toBe(0);
        expect(murkAlpha(distance, murk(100, 50))).toBeGreaterThan(0);
    });
});

describe("starfieldMurkAlpha", () => {
    const murk = (systemMurk: number, murkReduction = 0): MurkState =>
        ({ systemMurk, murkReduction });

    it("leaves stars untouched with no murk", () => {
        expect(starfieldMurkAlpha(0, murk(0))).toBe(1);
        expect(starfieldMurkAlpha(0.5, murk(0))).toBe(1);
    });

    it("keeps stars visible past the murk even at full murk", () => {
        expect(starfieldMurkAlpha(0, murk(100))).toBeCloseTo(0.6);
        expect(starfieldMurkAlpha(0.35, murk(100))).toBeCloseTo(0.6);
    });

    it("dims stars with murk", () => {
        expect(starfieldMurkAlpha(0, murk(50))).toBeCloseTo(0.8);
    });

    it("dims every depth alike (measured: Holpa, murk 50)", () => {
        expect(starfieldMurkAlpha(0.35, murk(50)))
            .toBe(starfieldMurkAlpha(0, murk(50)));
    });

    it("brightens when an outfit reduces murk", () => {
        expect(starfieldMurkAlpha(0, murk(50, 25)))
            .toBeGreaterThan(starfieldMurkAlpha(0, murk(50)));
    });
});

describe("MurkFadeSystem", () => {
    // Murk 100: everything past FULL_MURK_VANISH_DISTANCE is gone.
    const FAR = FULL_MURK_VANISH_DISTANCE * 3;
    let world: World;
    let player: Entity;
    let npc: Entity;
    let graphic: { container: { alpha: number }, cloakAlpha: number };

    function at(x: number, y: number) {
        return { position: new Position(x, y) } as unknown as MovementState;
    }

    beforeEach(() => {
        world = new World("murk fade test");
        world.resources.set(MurkResource, { systemMurk: 100, murkReduction: 0 });
        world.resources.set(MurkCentreResource, {});
        world.addSystem(MurkFadeSystem);
        player = new Entity("player");
        player.components.set(MovementStateComponent, at(0, 0));
        player.components.set(PlayerShipSelector, undefined);
        graphic = { container: { alpha: 1 }, cloakAlpha: 1 };
        npc = new Entity("npc");
        npc.components.set(MovementStateComponent, at(FAR, 0));
        npc.components.set(AnimationGraphicComponent,
            graphic as unknown as AnimationGraphic);
        world.entities.set("npc", npc);
    });

    it("hides an object beyond the murk around the player's ship", () => {
        world.entities.set("player", player);
        world.step();
        expect(graphic.container.alpha).toBe(0);
    });

    // Matthew, 2026-11-29: "Murk seems to disappear when landing on a
    // hypergate." Docking at a gate takes the player's ship out of the
    // world while the gate map still shows this system's space around
    // it: the murk stays where the ship was.
    it("keeps the murk where the player's ship was once it leaves the world",
        () => {
            world.entities.set("player", player);
            world.step();
            world.entities.delete("player");
            world.step();
            expect(graphic.container.alpha).toBe(0);
            // Another object right where the ship docked stays in view.
            npc.components.set(MovementStateComponent, at(10, 0));
            world.step();
            expect(graphic.container.alpha).toBe(1);
        });

    it("follows the ship again when it comes back", () => {
        world.entities.set("player", player);
        world.step();
        world.entities.delete("player");
        world.step();
        player.components.set(MovementStateComponent, at(FAR - 10, 0));
        world.entities.set("player", player);
        world.step();
        expect(graphic.container.alpha).toBe(1);
    });

    it("multiplies in the cloak fade", () => {
        world.entities.set("player", player);
        npc.components.set(MovementStateComponent, at(10, 0));
        graphic.cloakAlpha = 0.25;
        world.step();
        expect(graphic.container.alpha).toBe(0.25);
    });

    it("draws objects unfaded before the world has ever had the ship", () => {
        graphic.cloakAlpha = 0.5;
        world.step();
        expect(graphic.container.alpha).toBe(0.5);
    });
});

describe("SystemEnvironmentPlugin background ownership", () => {
    beforeAll(() => installHeadlessPixi());

    function fakeGameData(colors: Record<string, number>) {
        return {
            data: {
                System: {
                    get: async (id: string) => ({
                        murk: 0,
                        backgroundColor: colors[id] ?? 0x000000,
                    }),
                },
            },
        };
    }

    function fakeApp() {
        return {
            stage: new PIXI.Container(),
            renderer: { background: { color: 0x000000 } },
        } as unknown as PIXI.Application;
    }

    async function makeEnvWorld(
        app: PIXI.Application,
        gameData: ReturnType<typeof fakeGameData>,
        systemId: string,
    ) {
        const world = new World(`${systemId} env`);
        const root = new PIXI.Container();
        root.name = "DisplayRoot";
        world.resources.set(DisplayRoot, root);
        world.resources.set(PixiAppResource, app);
        world.resources.set(SimulationGameDataResource, gameData as never);
        world.resources.set(SystemIdResource, systemId);
        await world.addPlugin(SystemEnvironmentPlugin);
        return { world, root };
    }

    it("defers the destination background while origin stays visible and "
        + "preserves it when origin tears down after swap", async () => {
        const app = fakeApp();
        const gameData = fakeGameData({
            origin: 0x112233,
            destination: 0x191900,
        });

        const origin = await makeEnvWorld(app, gameData, "origin");
        app.stage.addChild(origin.root);
        expect(app.renderer.background.color).toBe(0x112233);

        // Destination builds while origin's DisplayRoot is still visible:
        // origin's background stays intact.
        const dest = await makeEnvWorld(app, gameData, "destination");
        dest.root.visible = false;
        app.stage.addChild(dest.root);
        expect(app.renderer.background.color).toBe(0x112233);

        // Swap: destination claims the background, then origin tears down
        // without resetting it to black.
        app.stage.removeChild(origin.root);
        applySystemBackground(dest.world);
        dest.root.visible = true;
        expect(app.renderer.background.color).toBe(0x191900);

        await origin.world.removePlugin(SystemEnvironmentPlugin);
        expect(app.renderer.background.color).toBe(0x191900);

        // Exit to title: removing the current owner resets to black.
        await dest.world.removePlugin(SystemEnvironmentPlugin);
        expect(app.renderer.background.color).toBe(0x000000);
    });

    it("does not clobber origin's background if a deferred destination fails "
        + "before swapping", async () => {
        const app = fakeApp();
        const gameData = fakeGameData({
            origin: 0x112233,
            destination: 0x191900,
        });

        const origin = await makeEnvWorld(app, gameData, "origin");
        app.stage.addChild(origin.root);
        const dest = await makeEnvWorld(app, gameData, "destination");

        // Destination fails and is discarded while origin still owns the stage.
        await dest.world.removePlugin(SystemEnvironmentPlugin);
        expect(app.renderer.background.color).toBe(0x112233);

        // Origin is then discarded too (exit-to-title / recovery): resets.
        await origin.world.removePlugin(SystemEnvironmentPlugin);
        expect(app.renderer.background.color).toBe(0x000000);
    });
});
