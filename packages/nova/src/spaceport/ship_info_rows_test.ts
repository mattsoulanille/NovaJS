import 'jasmine';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import {
    NO_STANDARD_WEAPONS, NO_STANDARD_WEAPONS_INDEX, STANDARD_WEAPONS,
    STANDARD_WEAPONS_INDEX, shipInfoStatRows,
} from './ship_info.js';

/**
 * The ship-info sheet's stat columns and weapons captions against the
 * captures: shipyard/shuttle_info.png (Shuttle, Crew 1, one Light
 * Blaster) and bar/hire_escort/escort_info.png (Cargo Drone, shïp 130:
 * Crew 0, no outfits at all).
 */
describe('ship info stat rows', () => {
    function ship(crew: number): ShipData {
        return { ...getDefaultShipData(), crew };
    }

    it('ends the middle column at Crew for a crewed hull', () => {
        const { mid } = shipInfoStatRows(ship(1));
        expect(mid.map(([label]) => label)).toEqual(
            ['Space:', 'Cargo:', 'Energy:', 'Length:', 'Mass:', 'Crew:']);
        expect(mid.at(-1)).toEqual(['Crew:', '1']);
    });

    it('ends it at Mass for a crewless one (escort_info.png)', () => {
        const { mid } = shipInfoStatRows(ship(0));
        expect(mid.map(([label]) => label)).toEqual(
            ['Space:', 'Cargo:', 'Energy:', 'Length:', 'Mass:']);
    });

    it('keeps all seven left-column rows either way', () => {
        for (const crew of [0, 1]) {
            expect(shipInfoStatRows(ship(crew)).left.map(([label]) => label))
                .toEqual(['Speed:', 'Accel:', 'Turn:', 'Shields:', 'Armor:',
                    'Guns:', 'Turrets:']);
        }
    });

    it('takes the weapons captions from STR# 2002 #240 / #241', () => {
        // Nova Data 5.ndat's own wording, verbatim.
        expect(STANDARD_WEAPONS_INDEX).toBe(240);
        expect(STANDARD_WEAPONS).toBe('Standard Weapons:');
        expect(NO_STANDARD_WEAPONS_INDEX).toBe(241);
        expect(NO_STANDARD_WEAPONS).toBe('No standard weapons');
    });
});
