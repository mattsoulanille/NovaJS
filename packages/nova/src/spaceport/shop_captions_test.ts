import 'jasmine';
import { ShipData } from 'novadatainterface/ship_data';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import { OutfitData } from 'novadatainterface/outfit_data';
import {
    CAPTION_LINE_HEIGHT, captionLineTops, CAPTION_TOP, captionSegments,
} from './item_grid.js';
import { formatAvailableMass, formatMass } from './outfitter.js';
import { infoDialogName } from './ship_info.js';
import { shipyardRefusalCaption } from './shipyard.js';

/**
 * The shipyard/outfitter tile caption, the More Info dialog's name strip
 * and the outfitter's tonnage readout are all STRING rules read off the
 * original's own screenshots (ui_screenshots/original_macos_screenshots/
 * shipyard/ and outfitter/). They are pinned here as pure rules because
 * measuring them needs a DOM (PIXI.Text). (headless_pixi_fixture.ts can
 * stand a whole menu up under node, but only far enough to inspect WHICH
 * objects it puts on screen — its text metrics are invented, so layout
 * facts still have to be pinned against the screenshots, here.)
 */
describe('tile caption (shïp ShortName)', () => {
    it('splits on the literal backslash-n the resource stores', () => {
        // What the parser actually reads out of shïp 363 is the two
        // characters "\" and "n", not a newline byte.
        expect(captionSegments({
            name: 'Heavy Shuttle; Version A',
            shortName: 'Heavy Shuttle\\n- used -',
        })).toEqual([
            { text: 'Heavy Shuttle', grey: false },
            { text: '- used -', grey: true },
        ]);
    });

    it('greys a line that starts with a non-alphanumeric character', () => {
        // EVN Bible ~:2680 -- "lines that start with an alphanumeric
        // character are drawn in white, while lines that start with other
        // symbols are drawn in grey". The "Asteroid Miner" tile in
        // shipyard/earth_spaceport.png shows BOTH its lines in white,
        // which is the same rule with an alphanumeric second line.
        expect(captionSegments({
            name: 'Asteroid Miner', shortName: 'Asteroid\\nMiner',
        })).toEqual([
            { text: 'Asteroid', grey: false },
            { text: 'Miner', grey: false },
        ]);
        expect(captionSegments({
            name: 'Shuttle; Version A', shortName: 'Shuttle \\n- Version A -',
        })).toEqual([
            { text: 'Shuttle', grey: false },
            { text: '- Version A -', grey: true },
        ]);
    });

    it('draws nothing for an empty ShortName', () => {
        // Reference "Outfitter long item names ..., wave 43": kit outfits
        // and a kit hull with a blank ShortName showed the icon cell only,
        // no caption, in the outfitter and the shipyard alike.
        expect(captionSegments({ name: 'Viper; Fighter', shortName: '' }))
            .toEqual([]);
        expect(captionSegments({ name: 'Viper; Fighter', shortName: '   ' }))
            .toEqual([]);
    });

    it('falls back to the name only for an item with no ShortName field',
        () => {
            expect(captionSegments({ name: 'Light Blaster; dev note' }))
                .toEqual([{ text: 'Light Blaster', grey: false }]);
        });

    it('never splits a long line: only the literal "\\n" breaks one', () => {
        // Wave 43 ln_a: a 30-letter ShortName stays ONE line, running over
        // the neighbouring cells.
        expect(captionSegments({
            name: 'x', shortName: 'Kit Very Long Name For A Test',
        })).toEqual([{ text: 'Kit Very Long Name For A Test', grey: false }]);
        expect(captionSegments({
            name: 'x', shortName: 'Antidisestablishmentarianismus',
        })).toEqual([{ text: 'Antidisestablishmentarianismus', grey: false }]);
    });

    it('drops empty segments rather than draw a blank line', () => {
        expect(captionSegments({ name: 'x', shortName: 'Terrapin\\n' }))
            .toEqual([{ text: 'Terrapin', grey: false }]);
    });

    it('breaks only at the first "\\n", joining the rest with no space',
        () => {
            // Reference "Grid captions: a second "\n" ...", wave 44:
            // oütf 497 / 498 and shïp 766 in the outfitter, the shipyard
            // and the hire list alike.
            expect(captionSegments({
                name: 'x', shortName: 'Kit Three\\nLine\\nCaption',
            })).toEqual([
                { text: 'Kit Three', grey: false },
                { text: 'LineCaption', grey: false },
            ]);
            expect(captionSegments({
                name: 'x', shortName: 'Kit Gap\\n\\nLine',
            })).toEqual([
                { text: 'Kit Gap', grey: false },
                { text: 'Line', grey: false },
            ]);
            expect(captionSegments({
                name: 'x', shortName: 'Kit Three\\nLine\\nHull Name',
            })).toEqual([
                { text: 'Kit Three', grey: false },
                { text: 'LineHull Name', grey: false },
            ]);
        });

    it('keeps the measured two-layout geometry', () => {
        // One line sits 8px lower than the first of two -- not a whole
        // line (11) lower. Measured on shipyard/earth_spaceport.png; see
        // CAPTION_TOP.
        expect(CAPTION_TOP.single - CAPTION_TOP.multi).toBe(8);
        expect(CAPTION_LINE_HEIGHT).toBe(11);
        expect(captionLineTops(0)).toEqual([]);
        expect(captionLineTops(1)).toEqual([CAPTION_TOP.single]);
        expect(captionLineTops(2)).toEqual(
            [CAPTION_TOP.multi, CAPTION_TOP.multi + CAPTION_LINE_HEIGHT]);
    });

    it('grows a longer caption upward, its last line where two lines end',
        () => {
            // Bottom-aligned (wave 43): a third line pushes the block up a
            // whole pitch rather than running into the cell below.
            const three = captionLineTops(3);
            expect(three[2]).toBe(captionLineTops(2)[1]);
            expect(three[1] - three[0]).toBe(CAPTION_LINE_HEIGHT);
            expect(three[0]).toBeGreaterThan(0);
        });
});

describe('ship info name strip (shïp Long Name)', () => {
    it('prefers the long name the reference captures show', () => {
        expect(infoDialogName({
            name: 'Shuttle; Version A',
            longName: 'Sigma Shipyards Alpha class Shuttle',
        })).toBe('Sigma Shipyards Alpha class Shuttle');
    });

    it('falls back to the resource name when Long Name is blank', () => {
        expect(infoDialogName({ name: 'Shuttle; Version A', longName: '' }))
            .toBe('Shuttle');
        expect(infoDialogName({ name: 'Shuttle; Version A' })).toBe('Shuttle');
    });
});

describe('outfitter tonnage readout', () => {
    it('is singular for exactly one ton', () => {
        // outfitter/earth_outfitter_carbon_fiber_cant_hold_any_more.png
        // reads "Item Mass:  1 ton" over "Available:  0 tons".
        expect(formatMass(1)).toBe('1 ton');
        expect(formatMass(0)).toBe('0 tons');
        expect(formatMass(3)).toBe('3 tons');
    });

    it('groups thousands', () => {
        expect(formatMass(1500)).toBe('1,500 tons');
    });

    it('floors an over-full hull\'s "Available:" at 0 tons, as the '
        + 'original does after a purchase carries heavy persistent outfits',
    () => {
        // reference_experiments "Persistent heavy outfits across a ship
        // purchase": a 15 t cloak on an 8 t Shuttle read "Available: 0
        // tons", and still 0 after selling a 3 t blaster.
        expect(formatAvailableMass(-7)).toBe('0 tons');
        expect(formatAvailableMass(-4)).toBe('0 tons');
        expect(formatAvailableMass(0)).toBe('0 tons');
        expect(formatAvailableMass(51)).toBe('51 tons');
    });
});

describe('caption strings against the real Nova data', () => {
    async function ship(id: string): Promise<ShipData> {
        const gameData = await getIntegrationGameData();
        return await gameData.data.Ship.get(id);
    }

    it('renders the stock "- used -" hulls the reference shipyard shows',
        async () => {
            // shïp 361-372 are the second-hand hulls; four of them are on
            // screen in shipyard/earth_spaceport.png.
            for (const [id, first] of [
                ['nova:363', 'Heavy Shuttle'],
                ['nova:369', 'Terrapin'],
                ['nova:371', 'Valkyrie'],
                ['nova:367', 'Starbridge'],
            ] as const) {
                expect(captionSegments(await ship(id))).withContext(id)
                    .toEqual([
                        { text: first, grey: false },
                        { text: '- used -', grey: true },
                    ]);
            }
        });

    it('captions stock outfits with their hand-abbreviated ShortName',
        async () => {
            // The raw oütf ShortNames the wave-43 reference read: Matthew's
            // report was "Pirate Thunderhead Bay" wrapped to three lines.
            const gameData = await getIntegrationGameData();
            const outfit = (id: string): Promise<OutfitData> =>
                gameData.data.Outfit.get(id);
            expect(captionSegments(await outfit('nova:284'))).toEqual([
                { text: 'Pirate Th-head', grey: false },
                { text: 'Bay', grey: false },
            ]);
            expect(captionSegments(await outfit('nova:138'))).toEqual([
                { text: 'Grav Missile', grey: false },
                { text: 'Launcher', grey: false },
            ]);
            expect(captionSegments(await outfit('nova:323'))).toEqual([
                { text: 'Qd Lt Turret', grey: false },
                { text: '- illegal -', grey: true },
            ]);
            expect(captionSegments(await outfit('nova:165')))
                .toEqual([{ text: 'Thunderhead Bay', grey: false }]);
        });

    it('carries the Long Name the info dialog prints', async () => {
        expect(infoDialogName(await ship('nova:128')))
            .toBe('Sigma Shipyards Alpha class Shuttle');
    });
});

describe('shipyard refusal caption', () => {
    const refused = (reason: string, message = `refused: ${reason}`) =>
        ({ allowed: false as const, reason, message });

    it('says nothing for an unaffordable hull or an unmet Require, as the '
        + 'original (reference ryllprices: Viper and IDA Frigate at Ryll)',
        () => {
            expect(shipyardRefusalCaption(refused('credits'))).toBe('');
            expect(shipyardRefusalCaption(refused('require'))).toBe('');
            expect(shipyardRefusalCaption({ allowed: true })).toBe('');
        });

    it('keeps the other refusals and the buy-and-keep shortfall', () => {
        expect(shipyardRefusalCaption(refused('fightersDeployed')))
            .toBe('refused: fightersDeployed');
        expect(shipyardRefusalCaption(refused('notAvailableToday')))
            .toBe('refused: notAvailableToday');
        // Ship storage's Option-click (a NovaJS enhancement) still says why.
        expect(shipyardRefusalCaption(refused('credits'), true))
            .toBe('refused: credits');
    });
});
