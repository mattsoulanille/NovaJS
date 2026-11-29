import 'jasmine';
import * as PIXI from 'pixi.js';
import { BBS, ROW_HEIGHT } from './dialog_layout.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import {
    clampListTop, ListScrollBar, ListWheelStepper, maxListTop,
    scrollRowIntoView,
} from './list_scroll_bar.js';
import { POPUP_WHEEL_NOTCH_PX } from './popup_layout.js';
import { scrollThumb, scrollTrack } from './scroll_text_pane.js';
import { DOM_DELTA_LINE, DOM_DELTA_PIXEL } from './starmap_gestures.js';

/**
 * The whole-row list scroll bar (list_scroll_bar.ts): its pure geometry,
 * the wheel's rows, and the bar's page clicks and thumb drag. The Mission
 * BBS's own use of it is in mission_board_scroll_test.ts.
 */
describe('list scroll bar', () => {
    beforeAll(() => installHeadlessPixi());

    describe('geometry', () => {
        it('scrolls only as far as the last row at the bottom', () => {
            expect(maxListTop(5, 12)).toBe(0);
            expect(maxListTop(12, 12)).toBe(0);
            expect(maxListTop(20, 12)).toBe(8);
            expect(clampListTop(-3, 20, 12)).toBe(0);
            expect(clampListTop(4.4, 20, 12)).toBe(4);
            expect(clampListTop(30, 20, 12)).toBe(8);
            expect(clampListTop(3, 5, 12)).toBe(0);
        });

        it('scrolls a row into view with the least movement', () => {
            // Already in view: unchanged.
            expect(scrollRowIntoView(4, 4, 30, 12)).toBe(4);
            expect(scrollRowIntoView(4, 15, 30, 12)).toBe(4);
            // Below: it becomes the last row shown.
            expect(scrollRowIntoView(4, 16, 30, 12)).toBe(5);
            expect(scrollRowIntoView(0, 29, 30, 12)).toBe(18);
            // Above: it becomes the first.
            expect(scrollRowIntoView(10, 3, 30, 12)).toBe(3);
            // A list that fits never scrolls.
            expect(scrollRowIntoView(0, 7, 8, 12)).toBe(0);
        });
    });

    describe('the wheel', () => {
        // A Firefox-style wheel detent, in lines: always a notch.
        const notch = (deltaY: number, timeStamp: number) => ({
            deltaX: 0, deltaY, deltaMode: DOM_DELTA_LINE, ctrlKey: false,
            timeStamp,
        });

        it('moves three rows a notch, down and up', () => {
            const wheel = new ListWheelStepper(ROW_HEIGHT);
            expect(POPUP_WHEEL_NOTCH_PX / ROW_HEIGHT).toBe(3);
            expect(wheel.rows(notch(3, 0))).toBe(3);
            expect(wheel.rows(notch(-3, 500))).toBe(-3);
        });

        it('carries a trackpad\'s small deltas into whole rows', () => {
            const wheel = new ListWheelStepper(ROW_HEIGHT);
            const pad = (deltaY: number, timeStamp: number) => ({
                deltaX: 0, deltaY, deltaMode: DOM_DELTA_PIXEL,
                ctrlKey: false, timeStamp,
            });
            let rows = 0;
            for (let i = 0; i < 10; i++) {
                rows += wheel.rows(pad(3, i * 16));
            }
            // 30 px: two rows, 6 px carried.
            expect(rows).toBe(2);
            expect(wheel.rows(pad(6, 200))).toBe(1);
            // Reversing drops the carry.
            expect(wheel.rows(pad(-5, 216))).toBe(0);
            expect(wheel.rows(pad(-7, 232))).toBe(-1);
        });

        it('ignores a pinch', () => {
            const wheel = new ListWheelStepper(ROW_HEIGHT);
            expect(wheel.rows({ ...notch(3, 0), ctrlKey: true })).toBe(0);
        });
    });

    describe('the bar', () => {
        function bar() {
            const scroll = new ListScrollBar(BBS.list, ROW_HEIGHT);
            const tops: number[] = [];
            scroll.scrolled.subscribe(top => {
                tops.push(top);
                scroll.update(top, 30, 12, true);
            });
            scroll.update(0, 30, 12, true);
            return { scroll, tops };
        }

        it('shows only when enabled and the rows overflow', () => {
            const scroll = new ListScrollBar(BBS.list, ROW_HEIGHT);
            scroll.update(0, 12, 12, true);
            expect(scroll.shown).toBeFalse();
            scroll.update(0, 13, 12, false);
            expect(scroll.shown).toBeFalse();
            expect(scroll.graphics.eventMode).toBe('none');
            scroll.update(0, 13, 12, true);
            expect(scroll.shown).toBeTrue();
            expect(scroll.graphics.eventMode).toBe('static');
        });

        it('sits inside the list pane\'s right edge', () => {
            const track = scrollTrack(BBS.list);
            expect(track.x + track.width)
                .toBeLessThanOrEqual(BBS.list.x + BBS.list.width);
            expect(track.y).toBeGreaterThanOrEqual(BBS.list.y);
            expect(track.y + track.height)
                .toBeLessThanOrEqual(BBS.list.y + BBS.list.height);
        });

        it('pages a screen less a row on a track click', () => {
            const { scroll, tops } = bar();
            const track = scrollTrack(BBS.list);
            scroll.pressAt(track.y + track.height - 1);
            expect(tops).toEqual([11]);
            scroll.pressAt(track.y + track.height - 1);
            expect(tops).toEqual([11, 18]);
            scroll.pressAt(track.y + 1);
            expect(tops).toEqual([11, 18, 7]);
        });

        it('drags the thumb through the whole list', () => {
            const { scroll, tops } = bar();
            const track = scrollTrack(BBS.list);
            const thumb = scrollThumb(0, 18 * ROW_HEIGHT,
                12 * ROW_HEIGHT, track.height);
            const grab = track.y + thumb.height / 2;
            scroll.pressAt(grab);
            expect(tops).toEqual([]);
            const travel = track.height - thumb.height;
            scroll.dragTo(grab + travel / 2);
            expect(tops).toEqual([9]);
            scroll.dragTo(grab + travel + 50);
            expect(tops).toEqual([9, 18]);
            scroll.dragTo(grab - 50);
            expect(tops).toEqual([9, 18, 0]);
            scroll.release();
            scroll.dragTo(grab + travel);
            expect(tops).toEqual([9, 18, 0]);
        });

        it('takes the press from the rows beneath it', () => {
            const { scroll } = bar();
            const parent = new PIXI.Container();
            parent.addChild(scroll.graphics);
            let stopped = false;
            const track = scrollTrack(BBS.list);
            scroll.graphics.emit('pointerdown', {
                stopPropagation: () => { stopped = true; },
                getLocalPosition: () =>
                    new PIXI.Point(track.x, track.y + track.height - 1),
            } as unknown as PIXI.FederatedPointerEvent);
            expect(stopped).toBeTrue();
        });
    });
});
