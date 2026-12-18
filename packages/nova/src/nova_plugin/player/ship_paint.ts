import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';

/**
 * The colour a pilot's ship is painted (oütf ModType 43, "paint").
 *
 * MEASURED (reference "Paint, bombs, the nonlethal bomb and the IFF
 * scrambler", wave 55, findings 1-3): BUYING a paint is all it does. It is
 * charged and used up (no count, nothing to sell, nothing in the saved
 * outfits), and it sets the pilot's one ship colour, which the original's
 * pilot file keeps as three channels of 0-32 (32 / 32 / 32 = unpainted).
 * The last paint bought replaces the one before. The hull is then drawn
 * with each 5-bit channel = floor(sprite x paint / 32). A pilot who merely
 * HAS a paint aboard (granted, or put there by a plug-in) shows nothing.
 *
 * Per-pilot state like the stellars he dominated (dominated.ts): it lives
 * on the player's ship, rides its insertion record so every peer draws the
 * same hull, is saved with the pilot (pilot/save_game.ts `shipColor`) and
 * follows him across hull changes (missions/mission_ship_change.ts
 * PLAYER_STATE_COMPONENTS). GUESS: whether a new ship keeps the paint is
 * unmeasured; the original's field belongs to the pilot, not to a hull.
 *
 * ABSENT means unpainted: 32 / 32 / 32 is never stored. Nothing in the
 * simulation reads it. Replaced, never mutated.
 */
export const ShipPaintType = t.type({
    red: t.number, green: t.number, blue: t.number,
});
export type ShipPaint = t.TypeOf<typeof ShipPaintType>;
export const ShipPaintComponent = new Component<ShipPaint>('ShipPaint');

/** A full (unpainted) channel of the pilot file's ship colour. */
export const FULL_PAINT = 32;

/**
 * A colour fit to wear: whole channels within 0-32, or undefined for an
 * unpainted ship. A save or a pilot file is untrusted, hence the cleaning.
 * All zero reads as UNPAINTED, see {@link paintFromModVal}.
 */
export function cleanShipPaint(paint: ShipPaint | undefined):
    ShipPaint | undefined {
    if (!paint) {
        return undefined;
    }
    const channel = (value: number) => Number.isFinite(value)
        ? Math.min(FULL_PAINT, Math.max(0, Math.trunc(value))) : FULL_PAINT;
    const red = channel(paint.red);
    const green = channel(paint.green);
    const blue = channel(paint.blue);
    const sum = red + green + blue;
    return sum === 0 || sum === 3 * FULL_PAINT
        ? undefined : { red, green, blue };
}

/**
 * The colour a paint's ModVal (0RRRRRGGGGGBBBBB, possibly read as a
 * negative int16) gives the ship, or undefined when it takes the paint off.
 *
 * GUESS: a ModVal of 0 takes it off. By the measured law it would draw a
 * solid black ship, but the one paint that has it is Extra Outfits v18's
 * "Paint Scrap" (oütf 416), sold to "remove it and re-paint your ship to
 * its original look", whose author gave his "Black" (415) 3 / 2 / 0 and not
 * 0; and the Bible's other paint fields read zero as "unused ... no
 * shading" (gövt ShipColor, përs Color).
 */
export function paintFromModVal(modVal: number): ShipPaint | undefined {
    return cleanShipPaint({
        red: (modVal >> 10) & 0x1f,
        green: (modVal >> 5) & 0x1f,
        blue: modVal & 0x1f,
    });
}

/** Paints `ship`, or takes its paint off (undefined). */
export function setShipPaint(ship: Entity, paint: ShipPaint | undefined) {
    const clean = cleanShipPaint(paint);
    if (clean) {
        ship.components.set(ShipPaintComponent, clean);
    } else {
        ship.components.delete(ShipPaintComponent);
    }
}

/**
 * The PIXI multiply tint that draws `paint`: each channel x paint / 32 of
 * the sprite's own (the original floors in 5 bits, at most 1 / 31 darker).
 */
export function shipPaintTint(paint: ShipPaint): number {
    const channel = (value: number) =>
        Math.round(Math.min(FULL_PAINT, Math.max(0, value))
            / FULL_PAINT * 0xff);
    return (channel(paint.red) << 16) | (channel(paint.green) << 8)
        | channel(paint.blue);
}
