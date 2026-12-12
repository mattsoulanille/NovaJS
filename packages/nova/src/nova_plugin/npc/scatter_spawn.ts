import { Angle } from "nova_ecs/datatypes/angle";
import { BOUNDARY, Position } from "nova_ecs/datatypes/position";
import { VectorLike } from "nova_ecs/datatypes/vector";
import { Entity } from "nova_ecs/entity";
import { MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import { World } from "nova_ecs/world";
import { PlanetComponent } from "../travel/index.js";

/**
 * The debug "Add 25 Enemies" button (display/status_bar.ts): where its
 * ships go. Uniformly over the box that holds the system's stellar
 * objects, plus this margin on every side.
 *
 * Why the stellars and not the wrap boundary: NovaJS's space is a
 * 20000 px torus (±BOUNDARY), but that edge is an implementation limit,
 * not the system. Every planet, the no-jump zone (JUMP_DISTANCE, 1000 px)
 * and every arrival lie within a few thousand pixels of the center, and
 * ~90% of the torus is empty void past them: scattered over all of it,
 * 25 ships average ~7600 px apart, nearly all off the radar, and spend
 * the first half-minute flying before anyone meets. The stellars' box is
 * "the system" a player sees on the radar and map.
 *
 * The margin (1500 px, a bit over two screen widths) lets the scatter
 * reach past the outermost planet into the space ships arrive through,
 * and with the system center always in the box (systemScatterExtent) a
 * system with no stellars, or one planet at the center, still gets a
 * 3000 px square: the no-jump zone plus 500 px.
 */
export const SCATTER_SPAWN_MARGIN = 1500;

/** An axis-aligned box in world coordinates, min inclusive, max exclusive. */
export interface ScatterExtent {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

/**
 * The box SCATTER_SPAWN_MARGIN describes: the system center (0, 0) and
 * every stellar position, padded by `margin`, clamped to the wrap
 * boundary (a box past it would only fold back over itself).
 */
export function systemScatterExtent(stellarPositions: Iterable<VectorLike>,
    margin = SCATTER_SPAWN_MARGIN): ScatterExtent {
    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    for (const { x, y } of stellarPositions) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            continue;
        }
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
    }
    return {
        minX: Math.max(-BOUNDARY, minX - margin),
        maxX: Math.min(BOUNDARY, maxX + margin),
        minY: Math.max(-BOUNDARY, minY - margin),
        maxY: Math.min(BOUNDARY, maxY + margin),
    };
}

/** The positions of the stellar objects (planets, stations, gates...)
 * in `world`. */
export function stellarPositions(world: World): Position[] {
    const positions: Position[] = [];
    for (const entity of world.entities.values()) {
        const movement = entity.components.get(MovementStateComponent);
        if (movement && entity.components.has(PlanetComponent)) {
            positions.push(movement.position);
        }
    }
    return positions;
}

/**
 * Puts `ship` at a uniformly random point of `extent`, facing a uniformly
 * random heading, at rest.
 *
 * NOT for the simulation step: `random` is the caller's own (the bridge
 * passes Math.random), which is fine only because the ship then rides an
 * addEntity insertion input whose encoded state every peer applies as is.
 */
export function scatterShip(ship: Entity, extent: ScatterExtent,
    random: () => number) {
    const movement = ship.components.get(MovementStateComponent);
    if (!movement) {
        throw new Error(`Cannot scatter ${ship.name}: it has no movement state`);
    }
    ship.components.set(MovementStateComponent, {
        ...movement,
        position: new Position(
            extent.minX + random() * (extent.maxX - extent.minX),
            extent.minY + random() * (extent.maxY - extent.minY)),
        rotation: new Angle(random() * 2 * Math.PI),
    });
}
