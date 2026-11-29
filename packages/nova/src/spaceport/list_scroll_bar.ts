import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { TextWheelScroller } from './grid_wheel.js';
import {
    drawScrollBar, offsetForThumb, PaneRect, scrollThumb, scrollTrack,
} from './scroll_text_pane.js';
import { WheelSample } from './starmap_gestures.js';

/**
 * ============================================================================
 * A scroll bar for a list pane of whole rows (the Mission BBS)
 * ============================================================================
 *
 * The Mission BBS lists its jobs in twelve 12px rows (dialog_layout.ts
 * BBS.list); a port with more listings than that used to show only the
 * twelve around the selection, reachable by the arrow keys alone. Under the
 * "Mission list scroll bar" NovaJS Enhancement (`enhBbsScrollBar`) a list
 * that overflows gets the text panes' slim bar down its right edge
 * (scroll_text_pane.ts: the same well, thumb and colours), and the wheel
 * scrolls it:
 *
 * - drag the thumb, or click the track above or below it to page;
 * - the wheel or a two-finger scroll over the list (three rows a notch, the
 *   fingers' distance on a trackpad, as over a text pane);
 * - the selection moved by the keys is always scrolled into view.
 *
 * The list scrolls by whole rows: `top` is the index of the first row shown.
 */

/** The largest first-row index: 0 when every row fits. */
export function maxListTop(total: number, visible: number): number {
    return Math.max(0, total - visible);
}

/** Clamps a first-row index into [0, maxListTop]. */
export function clampListTop(top: number, total: number,
    visible: number): number {
    return Math.max(0, Math.min(maxListTop(total, visible), Math.round(top)));
}

/**
 * The first-row index that shows row `index` with the least movement from
 * `top`: unchanged when it is already in view, else just far enough that it
 * is the first or the last row shown.
 */
export function scrollRowIntoView(top: number, index: number, total: number,
    visible: number): number {
    let next = top;
    if (index < top) {
        next = index;
    } else if (index >= top + visible) {
        next = index - visible + 1;
    }
    return clampListTop(next, total, visible);
}

/**
 * Wheel events to whole rows (positive = down the list): the text panes'
 * px mapping (grid_wheel.ts TextWheelScroller: three 12px lines a notch, a
 * trackpad's own distance) cut into `rowHeight` steps, carrying the
 * remainder so a slow two-finger scroll still moves. Reversing direction
 * drops the carry.
 */
export class ListWheelStepper {
    private readonly scroller = new TextWheelScroller();
    private carry = 0;

    constructor(private readonly rowHeight: number) { }

    rows(sample: WheelSample): number {
        const px = this.scroller.pixels(sample);
        if (px === 0) {
            return 0;
        }
        if (this.carry !== 0 && Math.sign(px) !== Math.sign(this.carry)) {
            this.carry = 0;
        }
        this.carry += px;
        const rows = Math.trunc(this.carry / this.rowHeight);
        this.carry -= rows * this.rowHeight;
        return rows;
    }
}

/**
 * The bar itself, drawn in its owner's coordinates (the same ones as the
 * pane's `frame`). The owner keeps the scroll position: it calls
 * {@link update} after every change, and the bar reports a new first row
 * through {@link scrolled} when the player drags the thumb or clicks the
 * track.
 */
export class ListScrollBar {
    readonly graphics = new PIXI.Graphics();
    /** A new first-row index chosen on the bar (a drag or a page click). */
    readonly scrolled = new Subject<number>();
    private top = 0;
    private total = 0;
    private visible = 1;
    private drag?: { startY: number, startTop: number };

    constructor(private readonly frame: PaneRect,
        private readonly rowHeight: number) {
        this.graphics.name = 'ListScrollBar';
        this.graphics.cursor = 'pointer';
        this.graphics.visible = false;
        this.graphics.eventMode = 'none';
        this.graphics.on('pointerdown',
            (event: PIXI.FederatedPointerEvent) => this.onDown(event));
        this.graphics.on('globalpointermove',
            (event: PIXI.FederatedPointerEvent) => this.onMove(event));
        this.graphics.on('pointerup', () => { this.drag = undefined; });
        this.graphics.on('pointerupoutside',
            () => { this.drag = undefined; });
    }

    /** Whether the bar is drawn (and takes the pointer). */
    get shown(): boolean {
        return this.graphics.visible;
    }

    /**
     * Redraws for `total` rows, `visible` of them shown from `top`. The bar
     * shows only when `enabled` and the rows overflow the pane.
     */
    update(top: number, total: number, visible: number, enabled: boolean) {
        this.top = top;
        this.total = total;
        this.visible = visible;
        const shown = enabled && total > visible;
        this.graphics.clear();
        this.graphics.visible = shown;
        this.graphics.eventMode = shown ? 'static' : 'none';
        if (!shown) {
            this.drag = undefined;
            return;
        }
        const track = scrollTrack(this.frame);
        drawScrollBar(this.graphics, track, this.thumb(top, track));
    }

    /** px of rows hidden below the pane at the top. */
    private get maxPx(): number {
        return maxListTop(this.total, this.visible) * this.rowHeight;
    }

    private get viewPx(): number {
        return this.visible * this.rowHeight;
    }

    private thumb(top: number, track = scrollTrack(this.frame)) {
        return scrollThumb(top * this.rowHeight, this.maxPx, this.viewPx,
            track.height);
    }

    /** A press on the bar: page above / below the thumb, or grab it.
     * Public for the specs (`y` in the owner's coordinates). */
    pressAt(y: number) {
        if (!this.shown) {
            return;
        }
        const track = scrollTrack(this.frame);
        const thumb = this.thumb(this.top, track);
        const thumbTop = track.y + thumb.y;
        const page = Math.max(1, this.visible - 1);
        if (y < thumbTop) {
            this.emit(this.top - page);
        } else if (y > thumbTop + thumb.height) {
            this.emit(this.top + page);
        } else {
            this.drag = { startY: y, startTop: this.top };
        }
    }

    /** The pointer moved to `y` (owner's coordinates) with the thumb
     * held. Public for the specs. */
    dragTo(y: number) {
        const drag = this.drag;
        if (!drag) {
            return;
        }
        const track = scrollTrack(this.frame);
        const start = this.thumb(drag.startTop, track).y;
        const px = offsetForThumb(start + y - drag.startY, this.maxPx,
            this.viewPx, track.height);
        this.emit(px / this.rowHeight);
    }

    /** Lets go of the thumb. */
    release() {
        this.drag = undefined;
    }

    private emit(top: number) {
        const next = clampListTop(top, this.total, this.visible);
        if (next !== this.top) {
            this.scrolled.next(next);
        }
    }

    private onDown(event: PIXI.FederatedPointerEvent) {
        if (!this.shown) {
            return;
        }
        // The rows under the bar must not take the press as a selection.
        event.stopPropagation();
        this.pressAt(event.getLocalPosition(this.graphics).y);
    }

    private onMove(event: PIXI.FederatedPointerEvent) {
        if (!this.drag) {
            return;
        }
        if (event.buttons === 0 && event.pointerType === 'mouse') {
            // Released outside the window: no pointerup reached us.
            this.drag = undefined;
            return;
        }
        this.dragTo(event.getLocalPosition(this.graphics).y);
    }
}
