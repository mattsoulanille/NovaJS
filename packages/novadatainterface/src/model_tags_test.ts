import "jasmine";
import { checkModel, glbJson, GltfJson, ModelSpriteNeeds } from "./model_tags.js";

/** A ship: a hull, a nozzle material and a plume object. */
function ship(): GltfJson & Required<Pick<GltfJson,
    'nodes' | 'materials' | 'meshes' | 'scenes' | 'animations'>> {
    const primitive = (material: number) =>
        ({ material, indices: 0, attributes: { POSITION: 0 } });
    return {
        asset: { version: "2.0" },
        scenes: [{ nodes: [0], extras: {} }],
        nodes: [
            { name: "Ship", children: [1, 2, 3], extras: { Note: "hello" } },
            { name: "Hull", mesh: 0 },
            { name: "Plume", mesh: 1, extras: { nova_layer: "thrust" } },
            { name: "Bow gun", extras: { nova_mount: "gun" } },
        ],
        meshes: [{ primitives: [primitive(0), primitive(1)] },
            { primitives: [primitive(2)] }],
        materials: [
            { name: "Paint" },
            { name: "Nozzle", emissiveFactor: [1, 0, 0], extras: { nova_layer: "thrust" } },
            { name: "Gas", emissiveFactor: [0, 0, 1] },
        ],
        accessors: [{ count: 30 }],
        animations: [],
    };
}
const SPRITES: ModelSpriteNeeds = { layers: ["thrust"], frames: "headings" };
const errorsOf = (json: GltfJson, sprites: ModelSpriteNeeds | undefined = SPRITES) =>
    checkModel(json, { sprites }).errors;
const clip = (name: string, path = "rotation") =>
    ({ name, channels: [{ target: { node: 1, path } }] });

describe("checkModel", () => {
    it("reads the tags of a good file", () => {
        const { errors, warnings, tags } = checkModel(ship(), { sprites: SPRITES });
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
        expect([...tags.layers]).toEqual(["thrust"]);
        expect(tags.mounts).toEqual([{ kind: "gun", order: 0, name: "Bow gun" }]);
        expect(tags.triangles).toBe(30);
        expect(tags.materials).toBe(3);
        expect(tags.frames).toBe("headings");
    });

    it("catches mistyped and misplaced tags by name", () => {
        const cases: Array<[(json: ReturnType<typeof ship>) => void, RegExp]> = [
            [j => { j.nodes[1]!.extras = { nova_layr: "thrust" }; }, /"Hull": unknown tag nova_layr/],
            [j => { j.nodes[2]!.extras = { nova_layer: "engine" }; }, /"Plume": nova_layer must be .*"engine"/],
            [j => { j.nodes[1]!.extras = { nova_bank: 5 }; }, /"Hull": nova_bank does not belong/],
            [j => { j.meshes[0]!.extras = { nova_layer: "thrust" }; }, /tag the object/],
            [j => { j.nodes[1]!.extras = { nova_turn: "no" }; }, /nova_turn must be fixed/],
            [j => { j.nodes[1]!.extras = { nova_mount: "gun" }; }, /must be an empty/],
            [j => { j.nodes[3]!.extras!.nova_order = 5; }, /nova_order must be 1 to 4/],
            [j => { j.nodes.push({ name: "B", extras: { nova_mount: "gun" } }); j.nodes[0]!.children!.push(4); }, /nova_order/],
            [j => { j.materials[1]!.emissiveFactor = undefined; }, /"Nozzle".*gives no light/],
            [j => { j.materials[2]!.emissiveFactor = [0, 0, 0]; }, /"Plume".*gives no light/],
            [j => { j.materials[2]!.extras = { nova_layer: "lights" }; }, /tagged lights inside/],
            [j => { j.scenes[0]!.extras = { nova_scale: -1 }; }, /nova_scale must be above 0/],
            [j => { j.scenes[0]!.extras = { nova_frames: "spin" }; }, /nova_frames must be/],
        ];
        for (const [change, expected] of cases) {
            const json = ship();
            change(json);
            expect(errorsOf(json).join("\n")).toMatch(expected);
        }
    });

    it("refuses what the game cannot draw", () => {
        const cases: Array<[(json: ReturnType<typeof ship>) => void, RegExp]> = [
            [j => { j.images = [{ uri: "paint.png" }]; }, /paint.png/],
            [j => { j.nodes[1]!.camera = 0; }, /camera/],
            [j => { j.nodes[1]!.skin = 0; }, /skinning/],
            [j => { j.meshes[0]!.primitives[0]!.targets = [{}]; }, /morph/],
            [j => { j.extensionsRequired = ["KHR_draco_mesh_compression"]; }, /KHR_draco/],
            [j => { j.extensionsUsed = ["KHR_lights_punctual"]; j.nodes[3]!.extensions = { KHR_lights_punctual: {} }; }, /lights/],
            [j => { j.nodes[1]!.mesh = undefined; }, /no hull/],
        ];
        for (const [change, expected] of cases) {
            const json = ship();
            change(json);
            expect(errorsOf(json).join("\n")).toMatch(expected);
        }
    });

    it("knows which clips go with which frames", () => {
        const check = (clips: string[], frames: string | undefined,
            sprites: ModelSpriteNeeds) => {
            const json = ship();
            json.animations = clips.map(name => clip(name));
            json.scenes[0]!.extras = frames ? { nova_frames: frames } : {};
            return checkModel(json, { sprites });
        };
        const loop: ModelSpriteNeeds = { ...SPRITES, clip: "loop" };
        const gate: ModelSpriteNeeds = { layers: [], frames: "gate" };
        expect(check(["loop"], undefined, loop).errors).toEqual([]);
        expect(check(["open", "loop"], "gate", gate).errors).toEqual([]);
        expect(check(["loop"], "gate", gate).errors[0]).toMatch(/named open/);
        expect(check(["Scene"], undefined, loop).errors[0]).toMatch(/"Scene"/);
        expect(check(["loop", "fold"], undefined, loop).errors[0]).toMatch(/both/);
        expect(check(["open"], undefined, loop).errors[0]).toMatch(/no use/);
        expect(check([], undefined, gate).errors[0]).toMatch(/set nova_frames to gate/);
        expect(check([], undefined, loop).warnings[0]).toMatch(/no clip named loop/);
        expect(check(["loop"], undefined, SPRITES).warnings[0]).toMatch(/never/);
    });

    it("wants every glow the sprites have, unless its sprite is kept", () => {
        const sprites: ModelSpriteNeeds = { ...SPRITES, layers: ["thrust", "weapon"] };
        expect(errorsOf(ship(), sprites)).toEqual([
            "the sprites have a weapon glow, but nothing in the model is tagged weapon"]);
        expect(errorsOf(ship(), { ...sprites, keep: ["weapon"] })).toEqual([]);
        expect(checkModel(ship(), { sprites: { ...SPRITES, layers: [] } }).warnings[0])
            .toMatch(/no thrust glow/);
    });

    it("wants a scale for new art", () => {
        expect(checkModel(ship()).errors).toEqual(["new art needs nova_scale on the scene"]);
    });

    it("holds only a finished file to the limits", () => {
        const json = ship();
        json.accessors = [{ count: 900_000 }];
        expect(errorsOf(json)).toEqual([]);
        expect(checkModel(json, {
            sprites: SPRITES, finished: { bytes: 9e6, textureSide: 4096 },
        }).errors.length).toBe(3);
    });
});

describe("glbJson", () => {
    it("reads the JSON of a .glb and refuses anything else", () => {
        const text = new TextEncoder().encode('{"asset":{"version":"2.0"}} ');
        const bytes = new Uint8Array(20 + text.length);
        const view = new DataView(bytes.buffer);
        [0x46546c67, 2, bytes.length, text.length, 0x4e4f534a]
            .forEach((v, i) => view.setUint32(i * 4, v, true));
        bytes.set(text, 20);
        expect(glbJson(bytes)).toEqual({ asset: { version: "2.0" } });
        expect(() => glbJson(bytes.subarray(0, 30))).toThrowError(/damaged/);
        expect(() => glbJson(text)).toThrowError(/not a binary glTF/);
    });
});
