import { Resource } from "nova_ecs/resource";
import * as PIXI from "pixi.js";
import { ZIndex } from "./z_index.js";

export const Space = new Resource<PIXI.Container>('SpaceContainer');

/**
 * Fixed, pre-ordered layer containers under `Space`, replacing PIXI's
 * per-frame `sortableChildren` sort with O(1) static draw order.
 *
 * Child order inside `Space`:
 *   planet (-10) -> backdrop (0) -> debris (6) -> asteroid (7)
 *   -> shipBase (8) -> shipAdd (9) -> playerShipBase (10) -> playerShipAdd (11)
 *   -> projectile (20) -> beam (25) -> overlay (1000)
 *
 * Splitting ship NORMAL layers (`baseImage`, `altImage`) from ADD layers
 * (`glowImage`, `lightImage`, `weapImage`) lets PIXI batch all 50 ships' hulls
 * together and then all 50 ships' additive glows/lights/flashes together
 * instead of breaking the WebGL batch twice per ship.
 */
export interface SpaceLayers {
    readonly planet: PIXI.Container;
    readonly backdrop: PIXI.Container;
    readonly debris: PIXI.Container;
    readonly asteroid: PIXI.Container;
    readonly shipBase: PIXI.Container;
    readonly shipAdd: PIXI.Container;
    readonly playerShipBase: PIXI.Container;
    readonly playerShipAdd: PIXI.Container;
    readonly projectile: PIXI.Container;
    readonly beam: PIXI.Container;
    readonly overlay: PIXI.Container;
}

export const SpaceLayersResource = new Resource<SpaceLayers>('SpaceLayers');

/** Associates a `Space` container with its fixed layer children so helpers
 * that only receive `Space` can resolve the right layer in O(1). */
const spaceLayersByContainer = new WeakMap<PIXI.Container, SpaceLayers>();

function makeLayer(name: string): PIXI.Container {
    const c = new PIXI.Container();
    c.name = name;
    return c;
}

/**
 * Creates the pre-ordered static layer containers inside `space` and registers
 * them so {@link layerForZIndex} routes every display object straight to its
 * fixed layer with zero `sortChildren()` work.
 */
export function createSpaceLayers(space: PIXI.Container): SpaceLayers {
    const layers: SpaceLayers = {
        planet: makeLayer('PlanetLayer'),
        backdrop: makeLayer('BackdropLayer'),
        debris: makeLayer('DebrisLayer'),
        asteroid: makeLayer('AsteroidLayer'),
        shipBase: makeLayer('ShipBaseLayer'),
        shipAdd: makeLayer('ShipAddLayer'),
        playerShipBase: makeLayer('PlayerShipBaseLayer'),
        playerShipAdd: makeLayer('PlayerShipAddLayer'),
        projectile: makeLayer('ProjectileLayer'),
        beam: makeLayer('BeamLayer'),
        overlay: makeLayer('OverlayLayer'),
    };
    space.addChild(
        layers.planet,
        layers.backdrop,
        layers.debris,
        layers.asteroid,
        layers.shipBase,
        layers.shipAdd,
        layers.playerShipBase,
        layers.playerShipAdd,
        layers.projectile,
        layers.beam,
        layers.overlay,
    );
    spaceLayersByContainer.set(space, layers);
    return layers;
}

/**
 * Destroys the fixed layer containers owned by `space` (without destroying
 * their children — plugins tear down their own objects and pooled graphics
 * stay alive).
 */
export function destroySpaceLayers(space: PIXI.Container): void {
    const layers = spaceLayersByContainer.get(space);
    if (!layers) {
        return;
    }
    spaceLayersByContainer.delete(space);
    for (const layer of [
        layers.planet, layers.backdrop, layers.debris, layers.asteroid,
        layers.shipBase, layers.shipAdd, layers.playerShipBase,
        layers.playerShipAdd, layers.projectile, layers.beam, layers.overlay,
    ]) {
        layer.removeChildren();
        layer.destroy();
    }
}

/**
 * Resolves the fixed layer container inside `space` for a given `ZIndex`.
 * Falls back to `space` itself when `space` was constructed bare (e.g. in
 * isolated headless unit tests without `Display.build`).
 */
export function layerForZIndex(
    space: PIXI.Container,
    zIndex: number,
    layers?: SpaceLayers,
): PIXI.Container {
    const resolved = layers ?? spaceLayersByContainer.get(space);
    if (!resolved) {
        return space;
    }
    if (zIndex <= ZIndex.PLANET) {
        return resolved.planet;
    }
    if (zIndex <= ZIndex.BACKDROP) {
        return resolved.backdrop;
    }
    if (zIndex <= ZIndex.DEBRIS) {
        return resolved.debris;
    }
    if (zIndex <= ZIndex.ASTEROID) {
        return resolved.asteroid;
    }
    if (zIndex <= ZIndex.SHIP) {
        return resolved.shipBase;
    }
    if (zIndex < ZIndex.PLAYER_SHIP) {
        return resolved.shipAdd;
    }
    if (zIndex <= ZIndex.PLAYER_SHIP) {
        return resolved.playerShipBase;
    }
    if (zIndex < ZIndex.PROJECTILE) {
        return resolved.playerShipAdd;
    }
    if (zIndex <= ZIndex.PROJECTILE) {
        return resolved.projectile;
    }
    if (zIndex <= ZIndex.BEAM) {
        return resolved.beam;
    }
    return resolved.overlay;
}

/**
 * Resolves the additive-blend companion layer for a graphic at `zIndex`
 * (e.g. `shipAdd` for `ZIndex.SHIP`, `playerShipAdd` for `ZIndex.PLAYER_SHIP`),
 * or falls back to the same layer as the base container for non-ship layers.
 */
export function addLayerForZIndex(
    space: PIXI.Container,
    zIndex: number,
    layers?: SpaceLayers,
): PIXI.Container {
    const resolved = layers ?? spaceLayersByContainer.get(space);
    if (!resolved) {
        return space;
    }
    if (zIndex === ZIndex.SHIP) {
        return resolved.shipAdd;
    }
    if (zIndex === ZIndex.PLAYER_SHIP) {
        return resolved.playerShipAdd;
    }
    return layerForZIndex(space, zIndex, resolved);
}

/**
 * The camera's focus in world coordinates (the player ship's position),
 * updated each frame by CenterShipSystem. Entities are drawn at the toroidal
 * copy of their position nearest this focus so objects stay visible across
 * the loop-boundary seam. Display-only; never reflects into the simulation.
 */
export const CameraFocus = new Resource<{ x: number, y: number }>('CameraFocus');
