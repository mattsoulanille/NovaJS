import * as PIXI from "pixi.js";
import type { AnimationGraphic } from "./animation_graphic.js";
import type { SpaceLayers } from "./space_resource.js";

/**
 * Keeps another ship's engine glow from being drawn over a hull it
 * should be under.
 *
 * Every NPC ship's hull is in the `shipBase` layer and its additive
 * sprites (engine glow, running lights, weapon flash:
 * AnimationGraphic.addContainer) in `shipAdd`, above every hull, so all
 * hulls batch together and all glows batch together. Where two ships
 * overlap that is wrong: main draws each ship whole, hull then its glow,
 * in ship order, so the later ship's hull covers the earlier one's glow
 * (a Fed Carrier pair). Matthew (2026-12-10): avoid it, keeping the
 * batching for ships that overlap nothing. So, each frame:
 *
 *  - every visible hull in `shipBase` gets a world-space box (its position
 *    +- the largest frame of any of its layers, x |scale|, x the rotated
 *    diagonal) and a sort-and-sweep along x finds the boxes that overlap
 *    another (O(n log n), no allocation once warm);
 *  - a ship whose box overlaps another hull's has its addContainer moved
 *    into `shipBase` right after its own hull: drawn hull then glow, in
 *    ship order, exactly as main;
 *  - every other ship's addContainer goes back to (or stays in) the
 *    batched `shipAdd` layer, where its glow cannot touch another hull.
 *
 * Only a change of state re-parents anything. Both layers share Space's
 * coordinate frame (identity transforms), so the addContainer keeps the
 * position, scale, alpha and filters the other systems give it.
 */
export class ShipGlowOrder {
    private hulls: PIXI.Container[] = [];
    private graphics: (AnimationGraphic | undefined)[] = [];
    private minX = new Float64Array(64);
    private maxX = new Float64Array(64);
    private minY = new Float64Array(64);
    private maxY = new Float64Array(64);
    private order = new Uint32Array(64);
    private overlapping = new Uint8Array(64);
    /** Ships drawn in per-ship order on the last frame (for the specs and
     * the bench). */
    orderedCount = 0;

    private ensureCapacity(n: number) {
        if (n <= this.minX.length) {
            return;
        }
        let size = this.minX.length;
        while (size < n) {
            size *= 2;
        }
        this.minX = new Float64Array(size);
        this.maxX = new Float64Array(size);
        this.minY = new Float64Array(size);
        this.maxY = new Float64Array(size);
        this.order = new Uint32Array(size);
        this.overlapping = new Uint8Array(size);
    }

    update(layers: SpaceLayers) {
        const shipBase = layers.shipBase;
        const children = shipBase.children;
        const hulls = this.hulls;
        const graphics = this.graphics;
        hulls.length = 0;
        graphics.length = 0;
        for (let i = 0; i < children.length; i++) {
            const child = children[i] as PIXI.Container;
            const graphic = graphicOfContainer.get(child);
            if (!graphic || !child.visible) {
                continue;
            }
            hulls.push(child);
            graphics.push(graphic);
        }
        const n = hulls.length;
        this.ensureCapacity(n);
        const { minX, maxX, minY, maxY, order, overlapping } = this;
        for (let i = 0; i < n; i++) {
            const hull = hulls[i]!;
            const size = graphics[i]!.size;
            const scale = Math.max(Math.abs(hull.scale.x),
                Math.abs(hull.scale.y));
            // Half the frame's diagonal: covers any residual rotation.
            const half = Math.max(size.x, size.y) * scale * Math.SQRT1_2;
            minX[i] = hull.position.x - half;
            maxX[i] = hull.position.x + half;
            minY[i] = hull.position.y - half;
            maxY[i] = hull.position.y + half;
            order[i] = i;
            overlapping[i] = 0;
        }
        // Sort and sweep along x (insertion sort: the order barely changes
        // from frame to frame, so it is close to linear).
        for (let i = 1; i < n; i++) {
            const index = order[i]!;
            const key = minX[index]!;
            let j = i - 1;
            while (j >= 0 && minX[order[j]!]! > key) {
                order[j + 1] = order[j]!;
                j--;
            }
            order[j + 1] = index;
        }
        for (let a = 0; a < n; a++) {
            const i = order[a]!;
            for (let b = a + 1; b < n; b++) {
                const j = order[b]!;
                if (minX[j]! > maxX[i]!) {
                    break;
                }
                if (minY[j]! <= maxY[i]! && maxY[j]! >= minY[i]!) {
                    overlapping[i] = 1;
                    overlapping[j] = 1;
                }
            }
        }
        let ordered = 0;
        for (let i = 0; i < n; i++) {
            const add = graphics[i]!.addContainer;
            if (!add) {
                continue;
            }
            if (overlapping[i]) {
                ordered++;
                placeAfterHull(shipBase, hulls[i]!, add);
            } else if (add.parent !== layers.shipAdd) {
                layers.shipAdd.addChild(add);
            }
        }
        this.orderedCount = ordered;
        hulls.length = 0;
        graphics.length = 0;
    }
}

/** Puts `add` in `layer` directly after `hull`, unless it is there. */
function placeAfterHull(layer: PIXI.Container, hull: PIXI.Container,
    add: PIXI.Container) {
    const children = layer.children;
    if (add.parent === layer) {
        const at = children.indexOf(hull);
        if (children[at + 1] === add) {
            return;
        }
        layer.removeChild(add);
    } else {
        add.parent?.removeChild(add);
    }
    layer.addChildAt(add, children.indexOf(hull) + 1);
}

/** Each AnimationGraphic by its (hull) container, for ShipGlowOrder. */
export const graphicOfContainer = new WeakMap<PIXI.Container, AnimationGraphic>();

const shipGlowOrders = new WeakMap<SpaceLayers, ShipGlowOrder>();

/** The ShipGlowOrder kept for `layers` (one per display world). */
export function shipGlowOrderFor(layers: SpaceLayers): ShipGlowOrder {
    let order = shipGlowOrders.get(layers);
    if (!order) {
        order = new ShipGlowOrder();
        shipGlowOrders.set(layers, order);
    }
    return order;
}
