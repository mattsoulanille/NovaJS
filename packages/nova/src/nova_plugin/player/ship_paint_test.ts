import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import {
    cleanShipPaint, paintFromModVal, setShipPaint, ShipPaintComponent,
    shipPaintTint,
} from './ship_paint.js';

/**
 * oütf ModType 43 (reference "Paint, bombs, the nonlethal bomb and the IFF
 * scrambler", wave 55): the rig's Paint A is (31, 16, 8), B (4, 28, 31).
 */
describe('ship paint', () => {
    const modVal = (r: number, g: number, b: number) => r << 10 | g << 5 | b;

    it('reads a ModVal as 0RRRRRGGGGGBBBBB, also as a negative int16', () => {
        expect(paintFromModVal(modVal(31, 16, 8)))
            .toEqual({ red: 31, green: 16, blue: 8 });
        expect(paintFromModVal(modVal(4, 28, 31)))
            .toEqual({ red: 4, green: 28, blue: 31 });
        // Extra Outfits' Light Blue: the top bit set means nothing.
        expect(paintFromModVal(-31073))
            .toEqual(paintFromModVal(-31073 & 0x7fff));
    });

    it('takes the paint off for a ModVal of 0 (GUESS: "Paint Scrap")', () => {
        expect(paintFromModVal(0)).toBeUndefined();
    });

    it('keeps whole channels within 0-32 and reads 32 / 32 / 32 as '
        + 'unpainted', () => {
            expect(cleanShipPaint(undefined)).toBeUndefined();
            expect(cleanShipPaint({ red: 32, green: 32, blue: 32 }))
                .toBeUndefined();
            expect(cleanShipPaint({ red: 99, green: -4, blue: 7.9 }))
                .toEqual({ red: 32, green: 0, blue: 7 });
            expect(cleanShipPaint({ red: NaN, green: 1, blue: 2 }))
                .toEqual({ red: 32, green: 1, blue: 2 });
        });

    it('sets the component, or removes it for an unpainted colour', () => {
        const ship = new Entity('ship');
        setShipPaint(ship, { red: 4, green: 28, blue: 31 });
        expect(ship.components.get(ShipPaintComponent))
            .toEqual({ red: 4, green: 28, blue: 31 });
        setShipPaint(ship, undefined);
        expect(ship.components.has(ShipPaintComponent)).toBeFalse();
    });

    it('tints within one 5-bit step of every colour read on the original',
        () => {
            // Per channel, what the rig's bands read (8-bit): a full 31
            // and the grey's 16 under each paint.
            const measured: [number, number, number][] = [
                // paint, full (255) ->, grey (132) ->
                [31, 247, 123], [16, 123, 66], [8, 57, 33],
                [4, 24, 16], [28, 222, 115],
            ];
            for (const [paint, full, grey] of measured) {
                const tint = shipPaintTint({ red: paint, green: 0, blue: 0 })
                    >> 16;
                expect(Math.abs(tint - full)).withContext(`${paint} full`)
                    .toBeLessThanOrEqual(8);
                expect(Math.abs(tint * 132 / 255 - grey))
                    .withContext(`${paint} grey`).toBeLessThanOrEqual(8);
            }
            expect(shipPaintTint({ red: 32, green: 32, blue: 32 }))
                .toBe(0xffffff);
            expect(shipPaintTint({ red: 31, green: 16, blue: 8 }))
                .toBe(0xf78040);
        });
});
