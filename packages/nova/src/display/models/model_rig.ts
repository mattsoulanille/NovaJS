/**
 * What moves and what glows in a loaded model, by its `nova_` tags
 * (docs/model_assets.md). Part of the renderer's bundle.
 */
import {
    AnimationClip, Interpolant, Material, Matrix4, Mesh, MeshBasicMaterial,
    MeshStandardMaterial, Object3D, PropertyBinding, Quaternion, Vector3,
} from 'three';
import type { ModelLayer } from 'novadatainterface/model_tags';

interface Track {
    object: Object3D;
    property: 'position' | 'quaternion' | 'scale';
    interpolant: Interpolant;
}

/** A model's clips, posed at an exact place instead of played. */
export class ModelClips {
    private readonly tracks = new Map<string, Track[]>();
    private readonly durations = new Map<string, number>();
    private readonly rest = new Map<Object3D,
        { position: Vector3, quaternion: Quaternion, scale: Vector3 }>();

    constructor(root: Object3D, clips: AnimationClip[]) {
        for (const clip of clips) {
            const tracks: Track[] = [];
            for (const track of clip.tracks) {
                const { nodeName, propertyName } =
                    PropertyBinding.parseTrackName(track.name);
                const object = PropertyBinding.findNode(root, nodeName) as
                    Object3D | null;
                if (object && (propertyName === 'position'
                    || propertyName === 'quaternion' || propertyName === 'scale')) {
                    tracks.push({
                        object, property: propertyName,
                        // Set by the track for its kind of interpolation;
                        // the typings leave it out.
                        interpolant: (track as unknown as
                            { createInterpolant(): Interpolant }).createInterpolant(),
                    });
                    this.keepRest(object);
                }
            }
            this.tracks.set(clip.name, tracks);
            this.durations.set(clip.name, clip.duration);
        }
    }

    get names(): string[] {
        return [...this.tracks.keys()];
    }

    /**
     * Puts every moving part where `clip` has it, `phase` (0 to 1) of the
     * way through. A gate's `loop` plays with its `open` finished.
     */
    pose(clip: string | undefined, phase: number) {
        for (const [object, rest] of this.rest) {
            object.position.copy(rest.position);
            object.quaternion.copy(rest.quaternion);
            object.scale.copy(rest.scale);
        }
        if (clip === 'loop') {
            this.apply('open', 1);
        }
        if (clip !== undefined) {
            this.apply(clip, phase);
        }
    }

    private apply(clip: string, phase: number) {
        const time = phase * (this.durations.get(clip) ?? 0);
        for (const { object, property, interpolant } of this.tracks.get(clip) ?? []) {
            object[property].fromArray(
                interpolant.evaluate(time) as unknown as number[]);
        }
    }

    /** `object`'s own place, to go back to before each pose. */
    keepRest(object: Object3D) {
        if (!this.rest.has(object)) {
            this.rest.set(object, {
                position: object.position.clone(),
                quaternion: object.quaternion.clone(),
                scale: object.scale.clone(),
            });
        }
    }
}

/** The parts that keep facing the same way while the ship turns. */
export class FixedParts {
    private readonly parts: Object3D[] = [];
    private readonly turned = new Quaternion();
    private readonly straight = new Quaternion();
    private readonly between = new Quaternion();
    private readonly matrix = new Matrix4();
    private readonly position = new Vector3();
    private readonly scale = new Vector3();

    constructor(root: Object3D, clips: ModelClips) {
        const visit = (object: Object3D) => {
            if (object.userData.nova_turn === 'fixed') {
                // Whatever is under it is held with it.
                this.parts.push(object);
                clips.keepRest(object);
                return;
            }
            object.children.forEach(visit);
        };
        visit(root);
    }

    get any(): boolean {
        return this.parts.length > 0;
    }

    /**
     * Turns the parts back to how they face when the ship points up the
     * screen, about their own origins. `ship` turns the model and
     * `upright` is its rotation then.
     */
    hold(ship: Object3D, upright: Quaternion) {
        if (!this.any) {
            return;
        }
        ship.updateWorldMatrix(true, true);
        ship.matrixWorld.decompose(this.position, this.turned, this.scale);
        for (const part of this.parts) {
            // What lies between the ship and the part's parent.
            this.matrix.copy(ship.matrixWorld).invert()
                .multiply(part.parent!.matrixWorld)
                .decompose(this.position, this.between, this.scale);
            // parent⁻¹ · ship⁻¹ · upright · parent · own
            const own = part.quaternion.clone();
            part.quaternion.copy(this.between).invert()
                .multiply(this.turned.clone().invert())
                .multiply(upright).multiply(this.between).multiply(own);
        }
    }
}

/** The glows of a model, each drawn apart from the hull it is on. */
export class ModelLayers {
    /** Whole objects that only show with their glow. */
    private readonly objects: Array<{ object: Object3D, layer: ModelLayer }> = [];
    private readonly materials: Array<{
        material: Material, layer?: ModelLayer, set(shown: boolean): void,
    }> = [];
    readonly present = new Set<ModelLayer>();

    /** @param engineMaterials names, for files without tags. */
    constructor(root: Object3D, engineMaterials: readonly string[]) {
        const engines = new Set(engineMaterials);
        const seen = new Map<Material, Map<ModelLayer | undefined, Material>>();
        const visit = (object: Object3D, inLayer: ModelLayer | undefined) => {
            const own = object.userData.nova_layer as ModelLayer | undefined;
            if (own && !inLayer) {
                this.objects.push({ object, layer: own });
                this.present.add(own);
            }
            const layer = inLayer ?? own;
            if (object instanceof Mesh) {
                const split = (material: Material) => {
                    const tag = layer ?? material.userData.nova_layer as ModelLayer
                        | undefined ?? (engines.has(material.name) ? 'thrust' : undefined);
                    let uses = seen.get(material);
                    if (!uses) {
                        seen.set(material, uses = new Map());
                    }
                    // A hull part and a glowing object may share a material:
                    // each gets its own.
                    let own = uses.get(tag);
                    if (!own) {
                        own = uses.size ? material.clone() : material;
                        uses.set(tag, own);
                        this.addMaterial(own, tag);
                    }
                    return own;
                };
                object.material = Array.isArray(object.material)
                    ? object.material.map(split) : split(object.material);
            }
            object.children.forEach(child => visit(child, layer));
        };
        visit(root, undefined);
    }

    private addMaterial(material: Material, layer: ModelLayer | undefined) {
        if (layer) {
            this.present.add(layer);
        }
        if (material instanceof MeshStandardMaterial) {
            const { emissiveIntensity } = material;
            this.materials.push({
                material, layer, set: shown => {
                    material.emissiveIntensity = shown ? emissiveIntensity : 0;
                },
            });
        } else if (material instanceof MeshBasicMaterial) {
            // Unlit: its colour is all it has, and shows without a light.
            const color = material.color.clone();
            this.materials.push({
                material, layer, set: shown => {
                    material.color.copy(color);
                    if (!shown) {
                        material.color.setScalar(0);
                    }
                },
            });
        }
    }

    /**
     * Shows the hull with its glows out, or (with the lights off, which is
     * the caller's part) one glow alone, with the hull black in front of
     * and behind it.
     */
    show(layer: ModelLayer | undefined) {
        for (const glow of this.objects) {
            glow.object.visible = glow.layer === layer;
        }
        for (const material of this.materials) {
            material.set(material.layer === layer);
        }
    }
}
