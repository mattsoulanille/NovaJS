import "jasmine";
import type { DialogRect } from "novadatainterface/dialog_data";
import {
    clampScroll,
    descriptionLayout,
    heldScrollDistance,
    offerButtonBoxes,
    offerButtonWidth,
    pictPopupVisibleLines,
    POPUP_LINE_HEIGHT,
    POPUP_MIDDLE_MAX,
    POPUP_MIDDLE_MIN,
    popupKeyScroll,
    POPUP_SCROLL_CLICK,
    POPUP_SCROLL_HOLD_SPEED,
    POPUP_SCROLL_KEY_STEP,
    POPUP_SCROLL_PAGE,
    POPUP_SCROLL_X,
    releasedScrollDistance,
    tiledPopupLayout,
    wrapMissionText,
} from './popup_layout.js';

describe('tiledPopupLayout', () => {
    // The four sigma popups, measured on the original-hardware captures:
    // lines of text -> the frame's total height (top 9 + middle + bottom 40).
    it('reproduces the reference frames line for line', () => {
        // 2_sigma_1_accept.png: 7 lines, frame y=465..615.
        expect(tiledPopupLayout(7).middleHeight).toBe(102);
        expect(tiledPopupLayout(7).totalHeight).toBe(151);
        // 4_sigma_1_return.png: 10 lines, frame y=447..633.
        expect(tiledPopupLayout(10).middleHeight).toBe(138);
        expect(tiledPopupLayout(10).totalHeight).toBe(187);
        // kiniké_kont_probe_..._accept.png: 11 lines, frame y=441..639.
        expect(tiledPopupLayout(11).totalHeight).toBe(199);
    });

    it('holds a four-line floor for short text', () => {
        // 3_sigma_1_pick_up_cargo.png: two lines in a 66px strip.
        expect(tiledPopupLayout(2).middleHeight).toBe(POPUP_MIDDLE_MIN);
        expect(tiledPopupLayout(1).middleHeight).toBe(POPUP_MIDDLE_MIN);
        expect(tiledPopupLayout(4).middleHeight).toBe(POPUP_MIDDLE_MIN);
        expect(tiledPopupLayout(2).maxScroll).toBe(0);
    });

    it('stops growing at the original ceiling and scrolls instead', () => {
        const capped = tiledPopupLayout(30);
        expect(capped.middleHeight).toBe(POPUP_MIDDLE_MAX);
        // 317 px in all, the kont-probe offer's frame (rows 382..698).
        expect(capped.totalHeight).toBe(317);
        // 22 whole lines of the 267 px pane.
        expect(capped.visibleLines).toBe(22);
        expect(capped.windowHeight).toBe(22 * POPUP_LINE_HEIGHT);
        expect(capped.maxScroll).toBe(8 * POPUP_LINE_HEIGHT);
    });

    // Reference "Offer scroll arrows and the grown dialog, 2026-11-28":
    // ARPIA's "Pirate Hunt V" offer text (22 lines; the friend's bug) and
    // its 20- and 23-line variants, at Earth.
    it('grows past the ceiling while the text is shorter than the '
        + 'original\'s text pane', () => {
            // 20 lines (frame rows 147..452: 306, 1 px under the rule).
            expect(tiledPopupLayout(20).totalHeight).toBe(307);
            // 22 lines (rows 140..469: 330, likewise): every line shown,
            // no scroll arrows.
            const tallest = tiledPopupLayout(22);
            expect(tallest.totalHeight).toBe(331);
            expect(tallest.middleHeight).toBe(282);
            expect(tallest.visibleLines).toBe(22);
            expect(tallest.maxScroll).toBe(0);
            // 23 lines (276 px) reach the 267 px pane: the dialog's own
            // size (rows 144..460), the first 22 lines shown, scrolling.
            const scrolling = tiledPopupLayout(23);
            expect(scrolling.totalHeight).toBe(317);
            expect(scrolling.visibleLines).toBe(22);
            expect(scrolling.maxScroll).toBeGreaterThan(0);
        });

    it('shows every line when the text fits', () => {
        for (const lines of [1, 3, 8, 15, 21, 22]) {
            const layout = tiledPopupLayout(lines);
            expect(layout.visibleLines)
                .toBeGreaterThanOrEqual(lines);
            expect(layout.maxScroll).toBe(0);
        }
    });
});

describe('pictPopupVisibleLines', () => {
    it('fits sixteen lines in the desc+pict well', () => {
        // The well is 203px tall; 5_sigma_1_mission_text_with_pict.png's
        // twelve lines sit in it with room to spare.
        expect(pictPopupVisibleLines()).toBe(16);
    });
});

/**
 * Where a scrolling offer's grown accept button meets the scroll arrows
 * (reference "Offer scroll arrows and the grown dialog, 2026-11-28"; its
 * 2026-11-30 note on arpia:974). The arrows sit at DITL 1016 items 9 / 10,
 * x 340..363 and 373..396, whatever the buttons' width, and draw over
 * the accept button; nothing moves either clear.
 */
describe('offer buttons and the scroll arrows', () => {
    /** The up arrow's left edge: DITL 1016 item 9 (centre 351). */
    const UP_ARROW_LEFT = 340;
    const acceptRight = (labelWidths: number[]) => {
        const { accept } = offerButtonBoxes(offerButtonWidth(labelWidths),
            true);
        return accept.x + accept.width;
    };

    it('keeps the arrows at the DITL columns', () => {
        expect(POPUP_SCROLL_X).toEqual({ up: 351, down: 384 });
    });

    it('clears the up arrow with the stock 100 px No / Yes', () => {
        expect(acceptRight([20, 14])).toBe(325);
        expect(acceptRight([20, 14])).toBeLessThan(UP_ARROW_LEFT);
    });

    it('runs the accept under the up arrow once the wider label passes '
        + '75 px (115 px buttons)', () => {
        expect(acceptRight([75])).toBe(UP_ARROW_LEFT);
        expect(acceptRight([76])).toBeGreaterThan(UP_ARROW_LEFT);
        // arpia:974 "See you soon!" / "I'm out, sorry.", about 80 px: a
        // 120 px pair, the accept at 225..344 under the arrow's 340..363
        // (Matthew's 2026-11-30 screenshot; the original's A5 capture has
        // the same overlap with "Yep. I'm on them.").
        expect(offerButtonBoxes(offerButtonWidth([80, 78]), true).accept)
            .toEqual({ x: 225, width: 120 });
    });
});

describe('scroll offsets', () => {
    it('clamps to the scrollable range', () => {
        expect(clampScroll(-5, 100)).toBe(0);
        expect(clampScroll(50, 100)).toBe(50);
        expect(clampScroll(150, 100)).toBe(100);
    });

    // docs/reference_experiments.md, "Scrolling ... wave 12": frame
    // counts of the original's recording.
    it('glides from the press, with no jump and no delay', () => {
        expect(heldScrollDistance(0)).toBe(0);
        // 2 px a 30 fps frame: 181 px in a 3 s hold.
        expect(POPUP_SCROLL_HOLD_SPEED).toBe(60);
        expect(heldScrollDistance(100)).toBeCloseTo(6, 6);
        expect(heldScrollDistance(3000)).toBeCloseTo(180, 6);
        // Twice as long travels twice as far.
        expect(heldScrollDistance(2000))
            .toBeCloseTo(2 * heldScrollDistance(1000), 6);
    });

    it('moves a quick click 5 px, and a hold the glide\'s distance', () => {
        expect(POPUP_SCROLL_CLICK).toBe(5);
        // The original's 60 ms click.
        expect(releasedScrollDistance(60)).toBe(5);
        expect(releasedScrollDistance(0)).toBe(5);
        expect(releasedScrollDistance(3000)).toBeCloseTo(180, 6);
    });

    it('steps the keys as the original does', () => {
        expect(POPUP_SCROLL_KEY_STEP).toBe(10);
        expect(POPUP_SCROLL_PAGE).toBe(250);
        // 60 lines of 12 px with 22 showing: 456 px of scroll.
        const max = (60 - 22) * POPUP_LINE_HEIGHT;
        expect(popupKeyScroll('PageDown', 0, max)).toBe(250);
        expect(popupKeyScroll('PageDown', 250, max)).toBe(max);
        expect(popupKeyScroll('PageUp', max, max)).toBe(max - 250);
        expect(popupKeyScroll('PageUp', 100, max)).toBe(0);
        expect(popupKeyScroll('End', 30, max)).toBe(max);
        expect(popupKeyScroll('Home', 300, max)).toBe(0);
    });
});

describe('wrapMissionText', () => {
    // A stand-in metric: every character is 1 wide, so a wrap width is a
    // character count and the expectations read as the original's do.
    const measure = (s: string) => s.length;

    it('greedily fills each line', () => {
        expect(wrapMissionText('aaa bbb ccc ddd', 7, measure))
            .toEqual(['aaa bbb', 'ccc ddd']);
    });

    it('keeps blank lines between paragraphs', () => {
        expect(wrapMissionText('one\n\ntwo', 10, measure))
            .toEqual(['one', '', 'two']);
    });

    it('lets trailing spaces hang past the wrap width', () => {
        // "aaa bbb" is exactly 7 wide; the double space after it must not
        // push "ccc" onto the line, nor count against the line's width.
        expect(wrapMissionText('aaa bbb  ccc', 7, measure))
            .toEqual(['aaa bbb', 'ccc']);
    });

    it('breaks after a hyphen inside a word', () => {
        // 4_sigma_1_return.png breaks "non-Sigma" after the hyphen.
        expect(wrapMissionText('all non-Sigma personnel', 9, measure))
            .toEqual(['all non-', 'Sigma', 'personnel']);
    });

    it('keeps a hyphenated word whole when it fits', () => {
        expect(wrapMissionText('all non-Sigma staff', 13, measure))
            .toEqual(['all non-Sigma', 'staff']);
    });

    it('leaves an over-long word on its own line', () => {
        expect(wrapMissionText('a supercalifragilistic b', 5, measure))
            .toEqual(['a', 'supercalifragilistic', 'b']);
    });

    it('drops the whitespace a line wrapped on', () => {
        for (const line of wrapMissionText('aaa bbb ccc', 3, measure)) {
            expect(line).toBe(line.trim());
        }
    });
});

describe('descriptionLayout (a data set\'s own DLOG / DITL 3003)', () => {
    const items = (...rects: DialogRect[]) => rects.map(rect => ({ type: 0, rect }));
    // EV Classic's and EV Override's; the second and fourth items are parked
    // below the window.
    const classic = items([258, 221, 357, 246], [221, 329, 289, 359],
        [8, 7, 358, 211], [70, 345, 148, 370], [153, 221, 180, 246],
        [184, 221, 211, 246]);

    it('places EV Classic\'s Okay at the right and its arrows in the middle', () => {
        expect(descriptionLayout({ size: [364, 254], items: classic })).toEqual({
            width: 364, height: 254, textX: 8, textY: 7, wrapWidth: 350,
            visibleLines: 17, okayX: 258, buttonY: 221,
            // Whole pixels: a half-pixel centre blurs the arrow's art.
            arrows: { up: 166, down: 197 },
        });
    });

    it('is undefined without a window, a part, or with a part outside it', () => {
        expect(descriptionLayout({ size: [0, 0], items: classic })).toBeUndefined();
        expect(descriptionLayout({ size: [364, 254], items: classic.slice(0, 5) }))
            .toBeUndefined();
        expect(descriptionLayout({ size: [300, 254], items: classic }))
            .toBeUndefined();
    });
});
