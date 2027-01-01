import "jasmine";
import { Animation, getDefaultAnimation, getDefaultAnimationImage } from "novadatainterface/animation";
import { getDefaultModelData, ModelData } from "novadatainterface/model_data";
import * as PIXI from "pixi.js";
import type { DisplayAssetDataInterface } from "../../client/gamedata/display_asset_data.js";
import { AnimationGraphic } from "../animation_graphic.js";
import { copyShip } from "../jump_starfield.js";
import { ModelLibrary, ModelSource } from "./model_library.js";
import type { LoadedModel, ModelJob, ModelRenderer } from "./model_renderer.js";

const SHEET = "nova:1000";

interface Rig {
    library: ModelLibrary;
    source: ModelSource;
    /** Every picture asked of the renderer. */
    jobs: ModelJob[];
    /** From now on the renderer throws. */
    fail(): void;
}

/** A library with one model, `reach` pixels from its centre to its edge,
 * whose pictures are never really drawn. */
async function makeLibrary(reach: number, more: Partial<ModelData> = {},
    fixed = false, resolution = 1): Promise<Rig> {
    const data: ModelData = { ...getDefaultModelData(), id: SHEET, ...more };
    const jobs: ModelJob[] = [];
    let broken = false;
    const renderer = {
        view: {}, resolution, CONTEXT_UID: 1,
        texture: {
            bind(base: PIXI.BaseTexture) {
                base._glTextures[1] = { texture: {} } as PIXI.GLTexture;
            },
        },
    } as unknown as PIXI.Renderer;
    const drawing = {
        load: async () => ({
            data, reach, fixed: { any: fixed }, clips: { names: data.clips },
            layers: { present: new Set(data.layers) },
        } as unknown as LoadedModel),
        draw: (_model: LoadedModel, _scale: number, more: Iterable<ModelJob>) => {
            if (broken) {
                throw new Error("injected");
            }
            jobs.push(...more);
        },
    } as unknown as ModelRenderer;
    const library = new ModelLibrary(renderer, {
        Model: { get: async () => data },
        ModelFile: { get: async () => new ArrayBuffer(0) },
    } as unknown as ConstructorParameters<typeof ModelLibrary>[1],
        [SHEET], async () => drawing);
    const source = library.forSheet(SHEET)!;
    library.ready(source);
    while (!source.loaded) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    return { library, source, jobs, fail: () => { broken = true; } };
}

/** A graphic whose sheets are 1-pixel frames, three sets of 36. */
function makeGraphic(...layers: string[]): AnimationGraphic {
    const frames = Array.from({ length: 108 },
        () => new PIXI.Texture(new PIXI.BaseTexture()));
    const animation: Animation = { ...getDefaultAnimation(), id: "ship" };
    animation.images = {} as Animation["images"];
    for (const layer of ["baseImage", ...layers]) {
        animation.images[layer] = {
            ...getDefaultAnimationImage(), id: SHEET,
            blendMode: (/base|alt/.test(layer) ? PIXI.BLEND_MODES.NORMAL
                : PIXI.BLEND_MODES.ADD) as number,
            frames: {
                normal: { start: 0, length: 36 },
                left: { start: 36, length: 36 },
                right: { start: 72, length: 36 },
            },
        };
    }
    const names = Object.fromEntries(frames.map((texture, i) => {
        PIXI.utils.TextureCache[`model-spec-${i}`] = texture;
        return [`model-spec-${i}`, {}];
    }));
    const displayAssets = {
        data: { SpriteSheetFrames: { gotten: { [SHEET]: { frames: names } } } },
    } as unknown as DisplayAssetDataInterface;
    const graphic = new AnimationGraphic({ displayAssets, animation });
    expect(graphic.built).toBeTrue();
    return graphic;
}

const spriteOf = (graphic: AnimationGraphic, layer = "baseImage") =>
    graphic.sprites.get(layer)!.pixiSprite;
const isPicture = (sprite: PIXI.Sprite) =>
    sprite.texture instanceof PIXI.RenderTexture;

describe("3D models on a graphic", () => {
    it("never shows a destroyed picture, however full its memory gets", async () => {
        // About 4 MB a picture: all the steps are several times the limit.
        const { library, source } = await makeLibrary(510);
        let now = 0;
        spyOn(performance, "now").and.callFake(() => now);
        const ships = Array.from({ length: 60 }, () => makeGraphic());
        ships.forEach((ship, i) => {
            now += 100;
            library.beginFrame();
            ship.setModel(library, source, false);
            // The earlier ones are out of sight.
            for (const seen of ships.slice(Math.max(0, i - 2), i + 1)) {
                seen.model!.draw(seen);
                expect(isPicture(spriteOf(seen))).toBeTrue();
                expect(spriteOf(seen).texture.baseTexture)
                    .withContext(`ship ${i}`).not.toBeNull();
            }
        });
        // One that is no longer drawn gave its picture up, and shows its sheet.
        expect(isPicture(spriteOf(ships[0]!))).toBeFalse();
        expect(library.stats().own).toBeLessThan(40);
    });

    it("shares the pictures of what does not turn", async () => {
        const { library, source, jobs } = await makeLibrary(20, { frames: "static" });
        const planets = [makeGraphic(), makeGraphic()];
        for (const planet of planets) {
            planet.setModel(library, source, false);
            planet.model!.draw(planet);
        }
        expect(jobs.length).toBe(1);
        expect(spriteOf(planets[0]!).texture).toBe(spriteOf(planets[1]!).texture);
    });

    it("draws each ship at its exact pose", async () => {
        for (const [more, fixed] of [[{ bank: 12 }, false], [{ clips: ["loop"] }, false],
            [{}, true]] as Array<[Partial<ModelData>, boolean]>) {
            const { library, source, jobs } = await makeLibrary(20, more, fixed);
            const ships = [makeGraphic(), makeGraphic()];
            ships.forEach((ship, i) => {
                ship.setModel(library, source, false);
                ship.rotation = 1.2345;
                ship.setFramesToUse("left");
                ship.clipPosition = { clip: "loop", phase: 0.1 + i / 10 };
                ship.model!.draw(ship);
                expect(spriteOf(ship).rotation).toBe(0);
                expect(jobs.at(-1)!.pose.heading).toBeCloseTo(1.2345, 9);
                expect(jobs.at(-1)!.pose.bank).toBe(more.bank ? -1 : 0);
            });
            if (more.clips) {
                expect(jobs.map(job => job.pose.phase)).toEqual([0.1, 0.2]);
            }
            expect(spriteOf(ships[0]!).texture).not.toBe(spriteOf(ships[1]!).texture);
            // Nothing has changed, so nothing is drawn.
            ships[0]!.model!.draw(ships[0]!);
            expect(jobs.length).toBe(2);
            // A graphic put away keeps no picture.
            ships.forEach(ship => ship.model!.hide());
            expect(library.stats().own).toBe(0);
            expect(library.stats().megabytes).toBe(0);
        }
    });

    it("leaves a jumping ship's copy its pictures after the ship is gone", async () => {
        const { library, source } = await makeLibrary(20, { layers: ["thrust"] });
        const ship = makeGraphic("glowImage");
        new PIXI.Container().addChild(ship.container);
        ship.setModel(library, source, false);
        ship.glowAlpha = 1;
        ship.model!.draw(ship);
        const copy = copyShip(ship.container, ship.addContainer,
            texture => library.borrow(texture))!;
        const textures = copy.children.map(child => (child as PIXI.Sprite).texture)
            .filter(texture => texture instanceof PIXI.RenderTexture);
        expect(textures.length).toBe(2);
        ship.model!.hide();
        // What PIXI needs to draw them.
        expect(textures.every(t => t.baseTexture && t._uvs)).toBeTrue();
        copy.destroy({ children: true });
        expect(textures.some(t => t.baseTexture)).toBeFalse();
        expect(library.stats().megabytes).toBe(0);
    });

    it("draws the model's own glows, but keeps a sprite glow it lacks", async () => {
        const { library, source, jobs } = await makeLibrary(20,
            { layers: ["thrust", "weapon", "lights"] });
        const ship = makeGraphic("glowImage", "weapImage", "shieldImage", "altImage");
        ship.setModel(library, source, false);
        ship.glowAlpha = 0.5;
        ship.model!.draw(ship);
        // The weapon is dark; the lights have no sheet to blink, so they
        // are on for good.
        expect(jobs.map(job => job.layer)).toEqual([undefined, "thrust"]);
        expect([...jobs[0]!.lit!]).toEqual(["lights"]);
        const glow = spriteOf(ship, "glowImage");
        expect(isPicture(glow)).toBeTrue();
        expect([glow.alpha, glow.blendMode]).toEqual([0.5, PIXI.BLEND_MODES.ADD]);
        expect(spriteOf(ship, "altImage").renderable).toBeFalse();
        expect(isPicture(spriteOf(ship, "shieldImage"))).toBeFalse();
        ship.weapAlpha = 1;
        ship.model!.draw(ship);
        expect(jobs.at(-1)!.layer).toBe("weapon");

        ship.rotation = 0.3;
        const { frame } = ship.sprites.get("baseImage")!;
        expect(isPicture(spriteOf(ship))).toBeTrue();
        ship.model!.hide();
        for (const layer of ["baseImage", "glowImage", "weapImage"]) {
            expect(isPicture(spriteOf(ship, layer))).withContext(layer).toBeFalse();
        }
        expect(spriteOf(ship, "altImage").renderable).toBeTrue();
        expect(spriteOf(ship).texture)
            .toBe(ship.sprites.get("baseImage")!.frameTextures![frame]!);
        expect(spriteOf(ship).rotation)
            .toBeCloseTo(0.3 - frame * 2 * Math.PI / 36, 9);

        const bare = await makeLibrary(20);
        const other = makeGraphic("glowImage");
        other.setModel(bare.library, bare.source, false);
        other.model!.draw(other);
        expect(isPicture(spriteOf(other))).toBeTrue();
        expect(isPicture(spriteOf(other, "glowImage"))).toBeFalse();
    });

    it("lets ships wait for a frame that has drawn its share, but not long",
        async () => {
            const { library, source, jobs } = await makeLibrary(20, { clips: ["loop"] });
            const ships = Array.from({ length: 60 }, () => makeGraphic());
            const drawAll = (rotation: number) => ships.forEach((ship, i) => {
                ship.setModel(library, source, false);
                ship.rotation = rotation;
                ship.clipPosition = { clip: "loop", phase: (i + rotation) / 100 };
                ship.model!.draw(ship);
            });
            library.beginFrame();
            drawAll(0);
            expect(jobs.length).toBe(60); // None can do without its first.
            library.beginFrame();
            drawAll(0.05);
            expect(jobs.length).toBe(92);
            // One that waits turns the picture it has.
            expect(spriteOf(ships[59]!).rotation).toBeCloseTo(0.05, 6);
            library.beginFrame();
            drawAll(1);
            expect(jobs.length).toBe(152); // Too far to turn it.
        });

    it("draws the sprites of a model that fails as it is drawn, and never throws",
        async () => {
            const warn = spyOn(console, "warn");
            const { library, source, fail } = await makeLibrary(20, { layers: ["thrust"] });
            const ships = [makeGraphic("glowImage", "altImage"), makeGraphic()];
            for (const ship of ships) {
                ship.setModel(library, source, false);
                ship.model!.draw(ship);
                expect(isPicture(spriteOf(ship))).toBeTrue();
            }
            fail();
            for (let i = 1; i < 4; i++) {
                for (const ship of ships) {
                    ship.rotation = i;
                    expect(() => ship.model!.draw(ship)).not.toThrow();
                    expect(isPicture(spriteOf(ship))).toBeFalse();
                }
            }
            expect(spriteOf(ships[0]!, "altImage").renderable).toBeTrue();
            expect(library.stats().own).toBe(0);
            expect(library.stats().megabytes).toBe(0);
            expect(warn).toHaveBeenCalledTimes(1);

            const shot = await makeLibrary(8);
            shot.fail();
            expect(shot.library.shotFrames(shot.source, false, 36)).toBeUndefined();
        });

    it("gives a shot its headings, or the steps of its spin", async () => {
        const turning = await makeLibrary(8, { layers: ["thrust"] });
        expect(turning.library.shotFrames(turning.source, false, 36)!.length).toBe(72);
        expect(turning.jobs[1]!.pose.heading).toBeCloseTo(Math.PI / 36, 9);
        expect([...turning.jobs[0]!.lit!]).toContain("thrust");
        // Its sheet's frames are not headings: the sheet is drawn.
        expect(turning.library.shotFrames(turning.source, true, 36)).toBeUndefined();

        const spinning = await makeLibrary(8, { frames: "loop", clips: ["loop"] });
        expect(spinning.library.shotFrames(spinning.source, true, 36)!.length).toBe(72);
        expect(spinning.jobs[36]!.pose).toEqual({ heading: 0, bank: 0, phase: 0.5 });
        expect(spinning.library.shotFrames(spinning.source, false, 36)).toBeUndefined();
    });

    it("cuts a shot's sheet up at any display scale", async () => {
        for (let percent = 50; percent <= 400; percent += 5) {
            for (const reach of [3, 8, 14.2, 31]) {
                const { library, source } = await makeLibrary(reach, {}, false,
                    percent / 100);
                expect(() => library.shotFrames(source, false, 36))
                    .withContext(`${percent}%, reach ${reach}`).not.toThrow();
            }
        }
    });
});
