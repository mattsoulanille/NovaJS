import "jasmine";
import { getDefaultModelData } from "novadatainterface/model_data";
import * as PIXI from "pixi.js";
import { ModelLibrary, ModelSource } from "./model_library.js";
import { headingAngle, MODEL_HEADINGS } from "./model_pose.js";
import type { LoadedModel, ModelRenderer } from "./model_renderer.js";
import { ModelView } from "./model_view.js";

const SHEET = "nova:1000";

/** A library with one model, `reach` pixels from its centre to its edge,
 * whose pictures are never really drawn. */
async function makeLibrary(reach: number) {
    const data = {
        ...getDefaultModelData(), id: "ship", file: "ship", scale: 1,
        replaces: { spriteSheets: [SHEET], weapons: [] },
    };
    const renderer = {
        view: {}, resolution: 1, CONTEXT_UID: 1,
        texture: {
            bind(base: PIXI.BaseTexture) {
                base._glTextures[1] = { texture: {} } as PIXI.GLTexture;
            },
        },
    } as unknown as PIXI.Renderer;
    const drawing = {
        load: async () => ({ data, reach } as unknown as LoadedModel),
        draw: () => { },
    } as unknown as ModelRenderer;
    const library = new ModelLibrary(renderer, {
        Model: { get: async () => data },
        ModelFile: { get: async () => new ArrayBuffer(0) },
    } as unknown as ConstructorParameters<typeof ModelLibrary>[1],
        async () => drawing);
    await library.loadIndex(["ship"]);
    const source: ModelSource = library.forShip(
        { images: { baseImage: { id: SHEET } } } as
        unknown as Parameters<ModelLibrary["forShip"]>[0])!;
    library.pose(source, 0, 0, 0, true);
    while (!source.loaded) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    return { library, source };
}

describe("ModelLibrary", () => {
    const realRequest = globalThis.requestAnimationFrame;
    beforeEach(() => {
        globalThis.requestAnimationFrame ??= () => 0;
    });
    afterEach(() => {
        globalThis.requestAnimationFrame = realRequest;
    });

    it("never shows a destroyed picture, however full its memory gets", async () => {
        // About 4 MB a picture: all the headings are several times the limit.
        const { library, source } = await makeLibrary(510);
        let now = 0;
        spyOn(performance, "now").and.callFake(() => now);
        const sprite = new PIXI.Sprite();
        const other = new PIXI.Sprite();
        const view = new ModelView(library, source, () => { });
        const onDropped = jasmine.createSpy("onDropped").and.callFake(() => {
            other.texture = PIXI.Texture.EMPTY;
        });
        new ModelView(library, source, onDropped).apply(other, 0, 0, 0);

        for (let i = 1; i < MODEL_HEADINGS; i++) {
            now += 100;
            expect(view.apply(sprite, headingAngle(i), 0, 0)).toBeTrue();
            expect(sprite.texture.baseTexture).withContext(`heading ${i}`)
                .not.toBeNull();
        }
        // The one that stopped turning long ago gave its picture up, and
        // was told to show something else first.
        expect(onDropped).toHaveBeenCalledTimes(1);
        expect(source.poses.size).toBeLessThan(MODEL_HEADINGS / 2);
    });
});
