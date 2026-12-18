import "jasmine";
import { readResourceFork, Resource, ResourceMap } from "resource_fork";
import { ShanResource } from "../../src/resource_parsers/shan_resource.js";
import { BLEND_MODES } from "novadatainterface/blend_modes";
import { NovaDataType } from "novadatainterface/nova_data_interface";
import { ShanParse, blinkPattern, shipAnimationMode } from "../../src/parsers/shan_parse.js";
import { defaultIDSpace } from "../resource_parsers/default_id_space.js";
import { resolveFixture } from "../../test/fixtures.js";

// Projection tests for the shän blink fields into the display-layer
// BlinkPattern. Pinned against real stock ships so the field mapping (and the
// square-wave errata swap) is verified against actual Nova data.
describe("ShanParse blink projection", () => {
    const idSpace = defaultIDSpace;
    let rf: ResourceMap;
    let shuttle: ShanResource;    // square (double-blink) mode
    let thunderforge: ShanResource; // no blink

    beforeEach(async () => {
        const dataPath = resolveFixture("resource_examples/shan.ndat");
        rf = await readResourceFork(dataPath, false);
        const shans = rf.shän;
        shuttle = new ShanResource(shans[128], idSpace);
        thunderforge = new ShanResource(shans[380], idSpace);
    });

    it("maps a null (steady) blink to null", () => {
        expect(thunderforge.blink).toBeNull();
        expect(blinkPattern(thunderforge.blink)).toBeNull();
    });

    it("maps square-wave fields with the on/off errata swap", () => {
        // Raw shuttle values: a=4, b=1, c=2, d=20. Per the Bible errata,
        // BlinkValA is the on-time and BlinkValB the between-blink off-time.
        expect(shuttle.blink!.mode).toEqual("square");
        expect(blinkPattern(shuttle.blink)).toEqual({
            mode: "square",
            onFrames: 4,       // BlinkValA (on-time)
            offFrames: 1,      // BlinkValB (between-blink delay)
            blinksPerGroup: 2, // BlinkValC
            groupDelayFrames: 20, // BlinkValD
        });
    });

    it("maps triangle-wave fields", () => {
        // Synthetic pattern matching the stock Arachnid pulse (10,75,32,75).
        expect(blinkPattern({
            mode: "triangle", a: 10, b: 75, c: 32, d: 75,
        })).toEqual({
            mode: "triangle",
            minIntensity: 10,
            riseRate: 75,
            maxIntensity: 32,
            fallRate: 75,
        });
    });

    it("maps random-mode fields (D ignored)", () => {
        expect(blinkPattern({
            mode: "random", a: 5, b: 30, c: 12, d: 0,
        })).toEqual({
            mode: "random",
            minIntensity: 5,
            maxIntensity: 30,
            changeDelayFrames: 12,
        });
    });

    it("maps an unknown mode to null (steady)", () => {
        expect(blinkPattern({
            mode: "unknown", a: 1, b: 2, c: 3, d: 4,
        })).toBeNull();
    });
});

// Projection tests for the shän extra-frame Flags into the display-layer
// ShipAnimationMode, pinned against real stock ships in the fixture.
describe("ShanParse animationMode projection", () => {
    const idSpace = defaultIDSpace;
    let rf: ResourceMap;
    let shuttle: ShanResource;       // banking (0x0001)
    let asteroidMiner: ShanResource; // folding + unfoldWhenFiring (0x0082)
    let thunderforge: ShanResource;  // continuous (0x0008) + alt overlay

    beforeEach(async () => {
        const dataPath = resolveFixture("resource_examples/shan.ndat");
        rf = await readResourceFork(dataPath, false);
        const shans = rf.shän;
        shuttle = new ShanResource(shans[128], idSpace);
        asteroidMiner = new ShanResource(shans[379], idSpace);
        thunderforge = new ShanResource(shans[380], idSpace);
    });

    it("returns null for a banking ship (banking rides the left/right ranges)", () => {
        expect(shuttle.flags.extraFramePurpose).toEqual("banking");
        expect(shipAnimationMode(shuttle)).toBeNull();
    });

    it("emits the folding + unfoldWhenFiring mode for the asteroid miner", () => {
        // shän 379: 6 base sets of 36 frames, AnimDelay 5, unfolds to fire.
        expect(shipAnimationMode(asteroidMiner)).toEqual({
            purpose: "folding",
            baseSetCount: 6,
            framesPer: 36,
            setsPerSecond: 6, // 30 / AnimDelay(5)
            unfoldWhenFiring: true,
            stopWhenDisabled: false,
            hideAltWhenDisabled: false,
            hideLightsWhenDisabled: true,
        });
    });

    it("emits a jump fold for ARPIA's 0x0046 hulls, not the KeyCarried seam", () => {
        // Illyana / Sylvatha (shän arpia:415 / 416): Flags 0x0046, two
        // base sets, AnimDelay 0. Built from the miner's real bytes with
        // those three fields replaced.
        const src = rf.shän[379];
        const bytes = new Uint8Array(src.data.byteLength);
        bytes.set(new Uint8Array(src.data.buffer, src.data.byteOffset, src.data.byteLength));
        const data = new DataView(bytes.buffer);
        data.setInt16(4, 2);      // BaseSetCount
        data.setUint16(46, 0x0046);
        data.setInt16(48, 0);     // AnimDelay
        const arpia = new ShanResource(
            new Resource(src.type, src.id, src.name, data), idSpace);
        expect(shipAnimationMode(arpia)).toEqual({
            purpose: "folding",
            baseSetCount: 2,
            framesPer: 36,
            setsPerSecond: 30, // AnimDelay 0 -> one set per 30th
            unfoldWhenFiring: false,
            stopWhenDisabled: false,
            hideAltWhenDisabled: false,
            hideLightsWhenDisabled: true,
        });
    });

    it("emits the continuous mode for a sequence-animated ship", () => {
        // shän 380 (Aurora Thunderforge): 0x0008 shown-in-sequence.
        const mode = shipAnimationMode(thunderforge);
        expect(mode?.purpose).toEqual("continuous");
        expect(mode?.unfoldWhenFiring).toBe(false);
        expect(mode?.setsPerSecond).toEqual(6);
    });
});

// An id space whose rlëD lookups always succeed, so ShanParse can resolve
// every image slot without a real sprite-sheet fixture.
function idSpaceWithAllSprites() {
    return {
        ...defaultIDSpace,
        rlëD: new Proxy({}, {
            get: (_t, id: string) => ({ globalID: `nova:${id}` }),
        }),
    } as typeof defaultIDSpace;
}

// The weapon-effect overlay (shän WeapImage + WeapDecay) has to reach the
// display layer through Animation, alongside the other image slots.
describe("ShanParse weapImage / weapDecay plumbing", () => {
    let rf: ResourceMap;
    const notFound = () => { };

    beforeEach(async () => {
        rf = await readResourceFork(
            resolveFixture("resource_examples/shan.ndat"), false);
    });

    function parse(shanId: number) {
        const shan = new ShanResource(
            rf.shän[shanId], idSpaceWithAllSprites());
        // Normally stamped on by IDSpaceHandler while building the id space.
        shan.globalID = `nova:${shanId}`;
        shan.prefix = "nova";
        return ShanParse(shan, notFound);
    }

    it("emits the weapImage as an ADDITIVE overlay with the base image's rotation frames", async () => {
        // shän 380 (Aurora Thunderforge): WeapImageID 1930, 64 frames per
        // rotation. The overlay shares the base image's frame structure so
        // it stays aligned with the hull's heading.
        const animation = await parse(380);
        expect(animation.images.weapImage).toEqual({
            id: "nova:1930",
            dataType: NovaDataType.SpriteSheetImage,
            blendMode: BLEND_MODES.ADD,
            frames: { normal: { start: 0, length: 64 } },
        });
        expect(animation.images.weapImage!.frames)
            .toEqual(animation.images.baseImage.frames);
    });

    it("emits the shieldImage as an ADDITIVE overlay", async () => {
        // No stock shän has one, so the Shuttle's is given rlëD 1930.
        // Additive: reference "The shän ShieldImage (wave 55)".
        const shan = new ShanResource(
            rf.shän[128], idSpaceWithAllSprites());
        shan.globalID = "nova:128";
        shan.prefix = "nova";
        shan.images.shieldImage = { ...shan.images.baseImage, ID: 1930 };
        const { images } = await ShanParse(shan, notFound);
        expect(images.shieldImage!.id).toEqual("nova:1930");
        expect(images.shieldImage!.blendMode).toEqual(BLEND_MODES.ADD);
        expect(images.baseImage.blendMode).toEqual(BLEND_MODES.NORMAL);
    });

    it("carries WeapDecay onto the Animation", async () => {
        // shän 380's WeapDecay is 50, the Bible's "good median" rate.
        expect((await parse(380)).weapDecay).toEqual(50);
    });

    it("omits the weapImage and reports decay 0 for a ship without one", async () => {
        // shän 128 (Shuttle) and 379 (Asteroid Miner) have no WeapImageID.
        const shuttle = await parse(128);
        expect(shuttle.images.weapImage).toBeUndefined();
        expect(shuttle.weapDecay).toEqual(0);
        expect((await parse(379)).images.weapImage).toBeUndefined();
    });

    it("gives a banking ship's weapImage the same left/right ranges as the hull", async () => {
        // Banking (0x0001) splits the extra sets into level/left/right, and
        // the overlay must follow the hull into the banked sets.
        const shuttle = await parse(128);
        expect(shuttle.animationMode).toBeNull();
        expect(shuttle.images.glowImage?.frames)
            .toEqual(shuttle.images.baseImage.frames);
        expect(shuttle.images.baseImage.frames.left).toBeDefined();
        expect(shuttle.images.baseImage.frames.right).toBeDefined();
    });
});
