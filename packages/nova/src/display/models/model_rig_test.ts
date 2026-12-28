import "jasmine";
import {
    AnimationClip, BoxGeometry, Color, Group, Mesh, MeshBasicMaterial,
    MeshStandardMaterial, Object3D, Quaternion, QuaternionKeyframeTrack, Vector3,
    VectorKeyframeTrack,
} from "three";
import { FixedParts, ModelClips, ModelLayers } from "./model_rig.js";

const UP = new Vector3(0, 1, 0);
const turn = (angle: number) => new Quaternion().setFromAxisAngle(UP, angle);

describe("ModelClips", () => {
    function rig(...clips: AnimationClip[]) {
        const root = new Group();
        const part = new Object3D();
        part.name = "part";
        part.position.set(5, 0, 0);
        root.add(part);
        return { part, clips: new ModelClips(root, clips) };
    }
    const move = (name: string, to: number) => new AnimationClip(name, 2,
        [new VectorKeyframeTrack("part.position", [0, 2], [0, 0, 0, to, 0, 0])]);

    it("poses the exact place in a clip, its end included, in any order", () => {
        const { part, clips } = rig(move("fold", 8));
        for (const phase of [0.25, 1, 0, 0.5, 1]) {
            clips.pose("fold", phase);
            expect(part.position.x).toBeCloseTo(8 * phase, 6);
        }
        clips.pose(undefined, 0);
        expect(part.position.x).toBe(5);
    });

    it("keeps a gate open while its loop moves something else", () => {
        const { part, clips } = rig(move("open", 8), new AnimationClip("loop", 1,
            [new QuaternionKeyframeTrack("part.quaternion", [0, 1],
                [...turn(0).toArray(), ...turn(1).toArray()])]));
        clips.pose("open", 0);
        expect(part.position.x).toBe(0);
        clips.pose("loop", 0.5);
        expect(part.position.x).toBe(8);
        expect(part.quaternion.angleTo(turn(0.5))).toBeCloseTo(0, 5);
    });
});

describe("FixedParts", () => {
    it("holds a part's facing at every heading, while its place turns", () => {
        const ship = new Group();
        const arm = new Group();
        arm.rotation.set(0.3, 0.4, 0.5);
        arm.position.set(2, 0, 0);
        const wheel = new Object3D();
        wheel.userData.nova_turn = "fixed";
        wheel.rotation.z = 0.7;
        ship.add(arm.add(wheel));
        const clips = new ModelClips(ship, []);
        const fixed = new FixedParts(ship, clips);
        const upright = turn(Math.PI / 2);

        ship.quaternion.copy(upright);
        ship.updateMatrixWorld(true);
        const facing = wheel.getWorldQuaternion(new Quaternion());
        for (const heading of [1, 2.5, -2, Math.PI / 2]) {
            clips.pose(undefined, 0);
            ship.rotation.set(0.2, heading, 0, "YXZ");
            fixed.hold(ship, upright);
            ship.updateMatrixWorld(true);
            expect(wheel.getWorldQuaternion(new Quaternion()).angleTo(facing))
                .toBeCloseTo(0, 5);
            const place = wheel.getWorldPosition(new Vector3());
            expect(place.x).toBeCloseTo(2 * Math.cos(heading), 5);
        }
    });
});

describe("ModelLayers", () => {
    const glow = (color: string, layer?: string) => {
        const material = new MeshStandardMaterial(
            { emissive: new Color(color), emissiveIntensity: 3 });
        material.userData = layer ? { nova_layer: layer } : {};
        return material;
    };
    const mesh = (material: MeshStandardMaterial | MeshBasicMaterial) =>
        new Mesh(new BoxGeometry(), material);

    it("draws the hull without its glows, and each glow alone", () => {
        const [windows, nozzle, unlit] = [glow("white"), glow("red", "thrust"),
            new MeshBasicMaterial({ color: "white" })];
        const flash = new Group();
        flash.userData.nova_layer = "weapon";
        // The flash's own material is the windows'.
        const flashMesh = mesh(windows);
        flash.add(flashMesh);
        // First, so that the hull is the one to be given a copy.
        const window = mesh(windows);
        const root = new Group().add(flash, window, mesh(nozzle), mesh(unlit));
        const layers = new ModelLayers(root, []);
        const flashMaterial = flashMesh.material as MeshStandardMaterial;
        const windowMaterial = window.material as MeshStandardMaterial;
        const seen = () => [windowMaterial.emissiveIntensity, nozzle.emissiveIntensity,
            unlit.color.r, flash.visible && flashMaterial.emissiveIntensity];

        expect([...layers.present].sort()).toEqual(["thrust", "weapon"]);
        layers.show(undefined);
        expect(seen()).toEqual([3, 0, 1, false]);
        layers.show("thrust");
        expect(seen()).toEqual([0, 3, 0, false]);
        layers.show("weapon");
        expect(seen()).toEqual([0, 0, 0, 3]);
        layers.show(undefined);
        expect(seen()).toEqual([3, 0, 1, false]);
    });

    it("takes an untagged file's engines by name", () => {
        const drive = glow("blue");
        drive.name = "Drive";
        const layers = new ModelLayers(new Group().add(mesh(drive)), ["Drive"]);
        layers.show(undefined);
        expect(drive.emissiveIntensity).toBe(0);
    });
});
