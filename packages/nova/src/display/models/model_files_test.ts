import "jasmine";
import { Document } from "@gltf-transform/core";
import { checkModel, glbJson } from "novadatainterface/model_tags";

/** The import tool's library, which is plain JavaScript: from dist. */
type Triangles = Float64Array;
interface Geometry {
    turning: Triangles;
    fixed: Array<{ origin: number[], triangles: Triangles }>;
}
interface Fit { scale: number, center: number[], elevation: number, distance: number, bank: number, yaw: number, overlap: number }
interface ModelFiles {
    geometryOf(document: Document): Geometry;
    fitModel(geometry: Geometry, sprites: { normal: unknown[], left?: unknown[] },
        options?: { elevation?: number }): Fit;
    maskOf(triangles: Triangles, size: { w: number, h: number },
        fit: Partial<Fit>, heading: number, bank: number): Uint8Array;
    turnedTo(geometry: Geometry, heading: number, yaw: number, bank: number): Triangles;
    shrink(document: Document, options?: object): Promise<{ draws: number }>;
    writeModel(document: Document): Promise<Uint8Array>;
    withSceneTags(glb: Uint8Array, tags: object): Uint8Array;
}
const LIBRARY = "../../../../scripts/lib/model_files.mjs";
const library = () => import(LIBRARY) as Promise<ModelFiles>;

const DEG = Math.PI / 180;

/** A box from `lo` to `hi`, as a mesh. */
function box(document: Document, material: string, lo: number[], hi: number[],
    layer?: string) {
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(c =>
        [0, 1, 2].map(axis => (c >> axis) & 1 ? hi[axis]! : lo[axis]!));
    const faces = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
        2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
    const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
    const paint = document.getRoot().listMaterials().find(m => m.getName() === material)
        ?? document.createMaterial(material);
    if (material !== "Paint") {
        paint.setEmissiveFactor([1, 0.5, 0]);
    }
    if (layer) {
        paint.setExtras({ nova_layer: layer });
    }
    return document.createMesh().addPrimitive(document.createPrimitive()
        .setMaterial(paint)
        .setAttribute("POSITION", document.createAccessor().setType("VEC3")
            .setBuffer(buffer).setArray(new Float32Array(corners.flat())))
        .setIndices(document.createAccessor().setType("SCALAR")
            .setBuffer(buffer).setArray(new Uint16Array(faces))));
}

/** A long hull with a tail nozzle, a plume, a wheel that keeps facing the
 * same way, a wing that folds and two guns. */
function ship(): Document {
    const document = new Document();
    const node = (name: string, extras = {}) =>
        document.createNode(name).setExtras(extras);
    const wing = node("Wing").setTranslation([0, 0, 2])
        .addChild(node("Wing plate").setMesh(box(document, "Paint", [-1, 0, 0], [1, 0.2, 2])));
    const root = node("Ship", { Note: "for people" }).setTranslation([1, 0, 0])
        .addChild(node("Hull").setMesh(box(document, "Paint", [-4, -0.5, -1], [6, 0.5, 1])))
        .addChild(node("Tower").setMesh(box(document, "Paint", [1, 0.5, -1], [2, 1.5, 0])))
        .addChild(node("Nozzle").setMesh(box(document, "Nozzle", [-4.5, -0.3, -0.5], [-4, 0.3, 0.5], "thrust")))
        .addChild(node("Plume", { nova_layer: "thrust" })
            .addChild(node("Gas").setMesh(box(document, "Gas", [-12, -0.2, -0.2], [-4.5, 0.2, 0.2]))))
        .addChild(node("Wheel", { nova_turn: "fixed" }).setTranslation([-2, 1, 0])
            .setMesh(box(document, "Paint", [-1.5, 0, -0.3], [2.5, 0.3, 0.3])))
        .addChild(node("Left gun", { nova_mount: "gun", nova_order: 1 }).setTranslation([6, 0, -1]))
        .addChild(node("Right gun", { nova_mount: "gun", nova_order: 2 }).setTranslation([6, 0, 1]))
        .addChild(wing);
    const buffer = document.getRoot().listBuffers()[0]!;
    const sampler = document.createAnimationSampler()
        .setInput(document.createAccessor().setType("SCALAR").setBuffer(buffer)
            .setArray(new Float32Array([0, 1])))
        .setOutput(document.createAccessor().setType("VEC4").setBuffer(buffer)
            .setArray(new Float32Array([0, 0, 0, 1, Math.SQRT1_2, 0, 0, Math.SQRT1_2])));
    document.createAnimation("fold").addSampler(sampler).addChannel(
        document.createAnimationChannel().setTargetNode(wing)
            .setTargetPath("rotation").setSampler(sampler));
    document.createScene().addChild(root);
    return document;
}

describe("the model import tool", () => {
    it("shrinks a model without merging away what its tags are on", async () => {
        const { shrink, writeModel } = await library();
        const document = ship();
        const { draws } = await shrink(document);
        const json = glbJson(await writeModel(document));
        const { errors, tags } = checkModel(json,
            { sprites: { layers: ["thrust"], frames: "headings", clip: "fold" } });
        expect(errors).toEqual([]);
        expect(tags.mounts.map(m => m.name)).toEqual(["Left gun", "Right gun"]);
        expect([...tags.clips]).toEqual(["fold"]);
        expect(json.nodes!.filter(n => n.extras?.nova_turn === "fixed").length).toBe(1);
        expect(json.nodes!.filter(n => n.extras?.nova_layer === "thrust").length).toBe(1);
        expect(json.materials!.filter(m => m.extras?.nova_layer === "thrust").length).toBe(1);
        expect(JSON.stringify(json)).not.toContain("for people");
        // Hull and tower as one; nozzle; gas; wheel; wing.
        expect(draws).toBe(5);
    });

    it("measures the hull alone, with its fixed parts apart", async () => {
        const { geometryOf } = await library();
        const { turning, fixed } = geometryOf(ship());
        const xs = Array.from(turning).filter((_, i) => i % 3 === 0);
        expect(Math.min(...xs)).toBeCloseTo(-3.5, 5); // The nozzle, not the gas.
        expect(fixed.length).toBe(1);
        expect(fixed[0]!.origin).toEqual([-1, 1, 0]);
    });

    it("finds the scale, camera and centre its sprites were drawn with", async () => {
        const { geometryOf, fitModel, maskOf, turnedTo } = await library();
        const geometry = geometryOf(ship());
        const drawn = {
            scale: 9, elevation: 45 * DEG, distance: 26, yaw: 0, center: [0.7, 0.2, 0.1],
        };
        const size = { w: 140, h: 140 };
        const frame = (i: number, bank: number) => {
            const heading = i * 10 * DEG;
            return {
                ...size, on: maskOf(turnedTo(geometry, heading, 0, bank),
                    size, drawn, heading, bank),
            };
        };
        const frames = (bank: number) => Array.from({ length: 36 }, (_, i) => frame(i, bank));
        const fit = fitModel(geometry, { normal: frames(0), left: frames(-12 * DEG) });
        expect(fit.overlap).toBeGreaterThan(0.95);
        expect(fit.scale).toBeCloseTo(9, 0);
        expect(fit.distance / 26).toBeGreaterThan(0.7);
        expect(fit.distance / 26).toBeLessThan(1.3);
        expect(Math.abs(fit.elevation / DEG - 45)).toBeLessThan(2.1);
        expect(fit.bank).toBe(12);
        fit.center.forEach((v, i) =>
            expect(Math.abs(v - drawn.center[i]!)).toBeLessThan(0.15));

        // One heading: the camera has to be given, or is taken to be at 45.
        const one = fitModel(geometry, { normal: [frame(0, 0)] });
        expect(one.elevation).toBeCloseTo(45 * DEG, 6);
        expect(one.scale).toBeCloseTo(9, 0);
        expect(one.overlap).toBeGreaterThan(0.95);
    });

    it("labels a finished file and changes nothing else in it", async () => {
        const { writeModel, withSceneTags } = await library();
        const before = await writeModel(ship());
        const after = withSceneTags(before, { nova_scale: 3, nova_exposure: 1.25 });
        const [was, is] = [glbJson(before), glbJson(after)];
        expect(is.scenes![0]!.extras).toEqual(
            { ...was.scenes![0]!.extras, nova_scale: 3, nova_exposure: 1.25 });
        expect({ ...is, scenes: [] }).toEqual({ ...was, scenes: [] });
        const rest = (glb: Uint8Array) => {
            const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
            expect(view.getUint32(8, true)).toBe(glb.byteLength);
            return Array.from(glb.subarray(20 + view.getUint32(12, true)));
        };
        expect(rest(after)).toEqual(rest(before));
    });
});
