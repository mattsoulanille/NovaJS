import * as PIXI from 'pixi.js';

/**
 * The shops' denial caption ("Can't hold any of this item!", "You need a
 * launcher for this ammunition."): a wrapped text block whose LAST line
 * keeps the one measured caption row, so a longer caption grows UPWARD
 * into the pane instead of running off its bottom edge.
 *
 * The one-line row is the original's (outfitter: ink at screen y 680 in
 * every outfitter/earth_outfitter_cant_*.png, 5 px above the info box's
 * bottom rule at 694), and there is no room under it for a second line:
 * NovaJS used to hang the block from that row, and the second line of
 * "You need a launcher for this ammunition." was cut by the box's bottom
 * edge (Matthew, 2026-11-30). No reference shot shows the original
 * wrapping a caption here; bottom alignment is how its grid captions grow
 * ("a second line grows upward", reference "Outfitter long item names",
 * wave 43), and the only reading that keeps every line inside the box.
 */

/**
 * Where a caption block of `lines` lines starts (the y handed to the
 * PIXI.Text) so that its last line sits at `lastLineTop`, `pitch` apart.
 * Not raised above `ceiling`, the highest the block may start: a caption
 * longer than the room left between the ceiling and its row then runs
 * down past the row, and the owner is expected to have made room (see
 * captionFits).
 */
export function captionTop(lines: number, lastLineTop: number, pitch: number,
    ceiling = -Infinity): number {
    return Math.max(ceiling, lastLineTop - Math.max(0, lines - 1) * pitch);
}

/** Whether `lines` lines, bottom-anchored at `lastLineTop`, start at or below `ceiling`. */
export function captionFits(lines: number, lastLineTop: number, pitch: number,
    ceiling: number): boolean {
    return lastLineTop - Math.max(0, lines - 1) * pitch >= ceiling;
}

export interface PaneCaptionLayout {
    /** The caption's one-line row: where its last line's text starts. */
    lastLineTop: number;
    /** Line pitch: the style's lineHeight. */
    pitch: number;
    /** The highest the block may start (default: no limit). */
    ceiling?: () => number;
    /**
     * Called after every re-layout (a new text): the owner may give the
     * caption room, e.g. by hiding readout rows a long caption needs.
     */
    onLayout?: (lines: number) => void;
}

/**
 * A PIXI.Text that lays itself out bottom-anchored whenever its text
 * changes, so every writer of a shop's status line (selection, buy, sell,
 * refresh) gets the same placement without having to remember to ask.
 */
export class PaneCaption extends PIXI.Text {
    private layoutSpec?: PaneCaptionLayout;
    private lineCountValue = 0;

    constructor(style: Partial<PIXI.ITextStyle>, layout: PaneCaptionLayout) {
        super('', style);
        this.name = 'StatusCaption';
        this.layoutSpec = layout;
        this.relayout();
    }

    override get text(): string {
        return super.text;
    }

    override set text(text: string | number) {
        super.text = text;
        // PIXI.Text's own constructor writes the text before this class's
        // fields exist; the constructor lays out once they do.
        if (this.layoutSpec) {
            this.relayout();
        }
    }

    /** The wrapped line count of the current text (0 when empty). */
    get lineCount(): number {
        return this.lineCountValue;
    }

    /** Re-places the block (e.g. after the ceiling moved). */
    relayout() {
        const spec = this.layoutSpec!;
        this.lineCountValue = this.text === '' ? 0
            : PIXI.TextMetrics.measureText(this.text, this.style).lines.length;
        spec.onLayout?.(this.lineCountValue);
        this.y = captionTop(this.lineCountValue, spec.lastLineTop, spec.pitch,
            spec.ceiling?.());
    }
}
