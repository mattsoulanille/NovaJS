import { Sound } from '@pixi/sound';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import {
    getDefaultTitleScreenData, TITLE_SCREEN_ID, TitlePoint, TitleScreenData,
    TitleSpriteData,
} from 'novadatainterface/title_screen_data';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { spriteGridTextures } from '../display/filmstrip_textures.js';
import { texturesFromFrames } from '../display/textures_from_frames.js';
import { isReturnPress, isTextEntryActive } from '../input_focus.js';
import {
    LOGO_TICKS, nextLogoFrame, ROLL_IN_END_SOUND, ROLL_IN_START_SOUND,
    RollInCue, SLIDE_ROWS, SlideRow, TickClock, TitleRollIn,
} from './title_rollin.js';

/** The title-screen commands: the six corner buttons, and the
 * acknowledgements, which only a key reaches. */
export type TitleAction =
    'newPilot' | 'openPilot' | 'quit' | 'enterShip' | 'setPrefs' | 'about'
    | 'acknowledgements';

/** Single-letter hotkeys, matching the original EV Nova title screen.
 * Active only while the title owns the keyboard (see `onKeyDown`). `x`
 * has no button: on the original it opens the acknowledgements, dësc
 * 32766 ("ATMOS would like to thank ..."), in the About box's frame
 * (MEASURED, reference "Remeasure: findings that had leaned on the
 * original's code", rr_title2; Return closed it). Twenty-one other letters
 * and digits did nothing. */
const HOTKEYS: { readonly [key: string]: TitleAction } = {
    n: 'newPilot',
    o: 'openPilot',
    q: 'quit',
    e: 'enterShip',
    p: 'setPrefs',
    a: 'about',
    x: 'acknowledgements',
};

/**
 * The title command a bare key press maps to, or undefined for keys that
 * aren't hotkeys. Case-insensitive. A held modifier (Cmd/Ctrl/Alt) is not
 * a hotkey, so browser shortcuts like Cmd+Q keep working. Pure (no DOM),
 * so the mapping and modifier rule are unit-testable; the enabled /
 * text-entry gating that guards it lives in `onKeyDown`.
 */
export function hotkeyActionFor(
    event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean },
): TitleAction | undefined {
    if (event.metaKey || event.ctrlKey || event.altKey) {
        return undefined;
    }
    return HOTKEYS[event.key.toLowerCase()];
}

/** One line of the bottom status readout (label + value). */
export interface TitleStatus {
    pilotName: string;
    shipName: string;
    shipClass: string;
    shipSubtitle: string;
    legalStatus: string;
    combatRating: string;
    date: string;
}

/**
 * The two "Ship Class:" lines. The original prints the shïp's name on the
 * first line and its subtitle field under it: shïp 129 (name "Heavy
 * Shuttle", subtitle "Version A") reads "Heavy Shuttle / Version A" in
 * title_screen/title_screen.png. A name's ";comment" suffix (the editor
 * note on variants like "Heavy Shuttle;Second-Hand - poor") is never shown.
 * No second line when the subtitle is empty or just repeats the name.
 */
export function shipClassLines(name: string, subtitle = ''):
    [string, string] {
    const shipClass = name.split(';')[0].trim();
    const second = subtitle.trim();
    return [shipClass, second === shipClass ? '' : second];
}

interface ButtonSpec {
    /** The button's sprite (spïn 600-605) and its cölr position (top-left,
     * background-local 1024x768 coords). */
    sprite: TitleSpriteData & { position: TitlePoint };
    /** The roll-in row (slide index) whose landing draws it. */
    row: number;
    /** Human label, used only for the scene-graph container name. */
    label: string;
    action: TitleAction;
    /** Frame index in the rollover sprite (spïn 607) for this button. */
    rollover: number;
}

/**
 * The six buttons in spïn order 600-605, which is also the cölr's
 * Button1-6 order and the rollover sprite's frame order (stock spïn names
 * and Colosseum's: "New Pilot", "Open Pilot", "Quit Nova", "Enter Ship",
 * "Set Prefs", "Info"). Each spïn's row in the roll-in is its index mod 3
 * (the stock left column 600-602 and right column 603-605, top to bottom).
 */
const BUTTON_ROLES: readonly { label: string, action: TitleAction }[] = [
    { label: 'New Pilot', action: 'newPilot' },
    { label: 'Open Pilot', action: 'openPilot' },
    { label: 'Quit Nova', action: 'quit' },
    { label: 'Enter Ship', action: 'enterShip' },
    { label: 'Set Prefs', action: 'setPrefs' },
    { label: 'About Nova', action: 'about' },
];

/** `buttons` order (keyboard navigation's grid, column-major pairs: New
 * Pilot / Enter Ship, Open Pilot / Set Prefs, Quit / About) as spïn
 * indices. */
const BUTTON_ORDER = [0, 3, 1, 4, 2, 5];

/** The button specs a title layout gives, in `buttons` order. */
export function titleButtonSpecs(layout: TitleScreenData): ButtonSpec[] {
    return BUTTON_ORDER.flatMap(i => {
        const sprite = layout.buttons[i];
        return sprite ? [{
            sprite, row: i % 3, rollover: i, ...BUTTON_ROLES[i],
        }] : [];
    });
}

/** The roll-in rows a title layout gives (spïn 608-610 at cölr Slide1-3). */
export function titleSlideRows(layout: TitleScreenData): SlideRow[] {
    return layout.slides.map(slide => ({
        pict: slide.image,
        frames: slide.source === 'none' ? 0 : slide.columns * slide.rows,
        width: slide.frameWidth, height: slide.frameHeight,
        x: slide.position.x, y: slide.position.y,
    }));
}

/**
 * A title sprite's frames: an rlëD's own, or a PICT grid cut per frame with
 * its mask applied. None for a sprite the data lacks or a zero-size spïn
 * (Starfleet Adventures' spïn 610 is 0 x 0).
 */
export async function titleSpriteTextures(assets: DisplayAssetDataInterface,
    sprite: TitleSpriteData): Promise<PIXI.Texture[]> {
    if (sprite.source === 'rled') {
        const framesData = await assets.data.SpriteSheetFrames
            .get(sprite.image);
        return texturesFromFrames(framesData.frames);
    }
    if (sprite.source !== 'pict' || sprite.frameWidth <= 0
        || sprite.frameHeight <= 0) {
        return [];
    }
    const image = await assets.textureFromPictAsync(sprite.image);
    const mask = sprite.mask
        ? await assets.textureFromPictAsync(sprite.mask) : undefined;
    return spriteGridTextures(image, {
        columns: sprite.columns, rows: sprite.rows,
        frameWidth: sprite.frameWidth, frameHeight: sprite.frameHeight,
        mask,
    });
}

// The layout is the 1024x768 main-menu space (the cölr's positions are
// "relative to the top left corner of a 1024x768 main menu background"),
// with the origin at the frame's center (512,384).
const BG_W = 1024;
const BG_H = 768;
const BG_CX = BG_W / 2;
const BG_CY = BG_H / 2;
/** Top of the pilot block's text boxes, background-local: the first
 * label's ink starts at y 626 (screen 783 on title_screen.png). */
const STATUS_TOP = 623;
/**
 * The "<pilot> has been killed" line that stands in for the pilot block
 * after a death (no pilot loaded): one dim line centred on the frame,
 * its ink from background y 686 (reference "The player's death (death)":
 * window y 545 on the 832x604 windowed title, which shows the art 1:1
 * from (96, 141); ink x 350-480, centred on 416 = background 512).
 */
const KILLED_TOP = 683;
/** Our stand-in size for the cölr menu font, Geneva 9 (as elsewhere). */
const GENEVA_9_SIZE = 9.4;

/** One pilot-block line: a dim label, or (label '') a bright value. */
type StatusLine = [label: string, value?: string];

/**
 * Splits the pilot block into its two colour layers, line for line, so the
 * dim labels and the bright values share one line grid. Values are
 * indented two spaces under their labels, as in the original.
 */
export function statusLayers(lines: StatusLine[]): [string, string] {
    const labels = lines.map(([label, value]) =>
        value === undefined ? label : '');
    const values = lines.map(([, value]) =>
        value === undefined ? '' : `  ${value}`);
    return [labels.join('\n'), values.join('\n')];
}

/** Rollover frame shown in the center emblem when nothing is hovered. */
const IDLE_ROLLOVER_FRAME = 6;

/** Button-feedback snds (the original's title UI): 600 on press, 601 on
 * release. (602/603 belong to the roll-in: title_rollin.ts.) */
const SOUND_DOWN = 'nova:600';
const SOUND_UP = 'nova:601';
/** UI click volume. The in-game SFX bus runs hot (~0.045); a click needs
 * to register over it without being harsh. */
const UI_SOUND_VOLUME = 0.2;

interface TitleButton {
    spec: ButtonSpec;
    container: PIXI.Container;
    sprite: PIXI.Sprite;
    normal: PIXI.Texture;
    pressed: PIXI.Texture;
}

/**
 * The game's entry screen — the EV Nova title with its six buttons, laid
 * out and drawn the way the data says (TitleScreenData: the cölr's
 * positions, menu font and colours, and the reserved spïns' sprites). The
 * stock data gives the background PICT 8000, the animated title PICT
 * 8010, the rollover emblems rlëD 8020, the slide strips PICT 8030-8032
 * and the corner buttons rlëD 8050-8055; a total conversion such as
 * Colosseum replaces every one of them, and their positions.
 *
 * Client-only: it draws directly on the Pixi stage and never touches
 * simulation or multiplayer state. A button activation (mouse or
 * keyboard) is published on `action`; the orchestrator (browser.ts)
 * decides what to do — open a dialog, or enter the game world.
 */
export class TitleScreen {
    readonly container = new PIXI.Container();
    /** Emits when a corner button is activated (click / Enter). */
    readonly action = new Subject<TitleAction>();

    /** Positioned at the background's center; everything hangs off it in
     * background-local coords minus (512,384). */
    private readonly frame = new PIXI.Container();
    private buttons: TitleButton[] = [];
    private emblem = new PIXI.Sprite();
    private emblemTextures: PIXI.Texture[] = [];
    private titleSprite = new PIXI.Sprite();
    private titleTextures: PIXI.Texture[] = [];
    /** Each status column is two Texts on the same 12 px grid: the dim
     * labels and the bright values (see statusStyle). */
    private leftStatus = new PIXI.Text('');
    private leftValues = new PIXI.Text('');
    private rightStatus = new PIXI.Text('');
    private rightValues = new PIXI.Text('');
    /** The no-pilot line ("<pilot> has been killed"), see KILLED_TOP. */
    private killedLine = new PIXI.Text('');
    private downSound?: Sound;
    private upSound?: Sound;
    private rollInStartSound?: Sound;
    private rollInEndSound?: Sound;
    /** One sprite per roll-in row, showing its slide strip's frames. */
    private slideSprites: PIXI.Sprite[] = [];
    private slideTextures: PIXI.Texture[][] = [];
    /** The data's slide rows (stock until the layout loads). */
    private slideRows: readonly SlideRow[] = SLIDE_ROWS;
    /** The data's layout (stock until it loads, and if it fails to). */
    private layoutData: TitleScreenData = getDefaultTitleScreenData();
    /** The current roll-in (a finished one between appearances). */
    private rollIn = new TitleRollIn(SLIDE_ROWS, true);
    private readonly rollInClock = new TickClock();
    private logoTicks = 0;
    /**
     * Every roll-in sound cue as it happens, and whether it was played
     * (false while the page's audio is still locked by the autoplay rule,
     * or the snd failed to load). For headless checks.
     */
    readonly rollInCues = new Subject<RollInCue & { played: boolean }>();

    private hovered?: TitleButton;
    /** Keyboard selection index into `buttons` (column-major order). */
    private selected = -1;
    private enabled = false;
    /** Activation keys whose down snd played (by code): only their
     * release plays the up snd, so the Return that closes the About box
     * is not heard again as a button release on the title under it. */
    private readonly keysDown = new Set<string>();
    private titleFrameIndex = 0;
    private screenW = 1920;
    private screenH = 1080;

    readonly buildPromise: Promise<void>;

    constructor(private displayAssets: DisplayAssetDataInterface) {
        this.container.name = 'TitleScreen';
        this.container.visible = false;
        this.frame.name = 'TitleFrame';
        this.container.addChild(this.frame);
        this.buildPromise = this.build();
        document.addEventListener('keydown', this.onKeyDown);
        document.addEventListener('keyup', this.onKeyUp);
    }

    /**
     * The pilot block's face: the cölr resource's menu font (stock Geneva
     * 9; our Geneva-9 stand-in is 9.4 px, as elsewhere) on a 12 px pitch,
     * labels in its dim colour and values in its bright one (stock 0x800000
     * and 0xff0000, the colours and pitch title_screen/title_screen.png
     * shows; Colosseum's greens).
     */
    private statusStyle(value: boolean): Partial<PIXI.ITextStyle> {
        const layout = this.layoutData;
        return {
            fontFamily: layout.menuFont ? [layout.menuFont, 'Geneva'] : 'Geneva',
            fontSize: (layout.menuFontSize > 0 ? layout.menuFontSize : 9)
                * GENEVA_9_SIZE / 9,
            fill: value ? layout.menuBright : layout.menuDim,
            align: 'left', lineHeight: 12,
        };
    }

    /** The data's title layout; the stock one if the data source has none
     * (an older server, a data set without a cölr) or it fails. */
    private async loadLayout(): Promise<TitleScreenData> {
        try {
            const titleScreen = this.displayAssets.data.TitleScreen;
            if (titleScreen) {
                return await titleScreen.get(TITLE_SCREEN_ID);
            }
        } catch (e) {
            console.warn('Title layout (cölr / spïn 600-610):', e);
        }
        return getDefaultTitleScreenData();
    }

    /** A sprite's frames, or none (with a warning) if they fail to load:
     * a missing piece of title art must not take the title down. */
    private async spriteTextures(sprite: TitleSpriteData, what: string)
        : Promise<PIXI.Texture[]> {
        try {
            return await titleSpriteTextures(this.displayAssets, sprite);
        } catch (e) {
            console.warn(`Title ${what} (${sprite.image}):`, e);
            return [];
        }
    }

    private async build() {
        const assets = this.displayAssets;

        // Button-feedback snds. Load them up front (the first click is a
        // user gesture, so playback is allowed then), but never let a
        // missing/failed snd break the title — some plug-in scenarios may
        // not ship 600/601.
        void assets.data.Sound.get(SOUND_DOWN)
            .then(sound => { this.downSound = sound; })
            .catch(e => console.warn(`Title down sound ${SOUND_DOWN}:`, e));
        void assets.data.Sound.get(SOUND_UP)
            .then(sound => { this.upSound = sound; })
            .catch(e => console.warn(`Title up sound ${SOUND_UP}:`, e));
        void assets.data.Sound.get(ROLL_IN_START_SOUND)
            .then(sound => { this.rollInStartSound = sound; })
            .catch(e => console.warn(
                `Title roll-in sound ${ROLL_IN_START_SOUND}:`, e));
        void assets.data.Sound.get(ROLL_IN_END_SOUND)
            .then(sound => { this.rollInEndSound = sound; })
            .catch(e => console.warn(
                `Title roll-in sound ${ROLL_IN_END_SOUND}:`, e));

        const layout = this.layoutData = await this.loadLayout();
        this.slideRows = titleSlideRows(layout);
        this.rollIn = new TitleRollIn(this.slideRows, true);

        // Background frame (PICT 8000), drawn at native size, centered.
        const bgTexture = layout.background
            ? await assets.textureFromPictAsync(layout.background)
            : PIXI.Texture.EMPTY;
        const bg = new PIXI.Sprite(bgTexture);
        bg.anchor.set(0.5);
        bg.name = 'TitleBackground';
        // So clicks on the background don't fall through to the game.
        bg.interactive = true;
        // The whole 1024x768 menu space, whatever the picture's size.
        bg.hitArea = new PIXI.Rectangle(-BG_CX, -BG_CY, BG_W, BG_H);
        // A mouse-down anywhere on the title skips the roll-in, as in the
        // original (buttons skip it from their own handler).
        bg.on('pointerdown', () => this.skipRollIn());
        this.frame.addChildAt(bg, 0);

        // The roll-in's slide strips (stock PICTs 8030-8032), one sprite
        // per row over the centre panel, under the buttons and the emblem.
        // A missing strip only loses that row's slide: its buttons still
        // appear when the row lands.
        for (const [i, slide] of layout.slides.entries()) {
            const sprite = new PIXI.Sprite();
            sprite.name = `TitleSlide${i}`;
            sprite.position.set(slide.position.x - BG_CX,
                slide.position.y - BG_CY);
            sprite.visible = false;
            this.frame.addChild(sprite);
            this.slideSprites.push(sprite);
            // One texture per strip frame: a sub-texture of the strip drew
            // the NEXT frame's first row as a line along a row's bottom
            // edge whenever that edge sat on a device pixel's centre
            // (filmstrip_textures.ts). Nearest, so the frames stay sharp
            // at a fractional scale.
            this.slideTextures.push(
                await this.spriteTextures(slide, `slide strip ${i}`));
        }

        // Animated title (stock PICT 8010, seven 654x209 frames; Colosseum
        // two 478x147 ones), cut into one texture per frame like the slide
        // strips, so no edge row of the next frame can show as a seam.
        // Its frames are the spïn's, never a fixed count: cutting another
        // logo by the stock frame size left most "frames" empty, and the
        // random frame change blanked the logo again and again.
        this.titleTextures = await this.spriteTextures(layout.logo, 'logo');
        this.titleFrameIndex = 0;
        this.titleSprite.texture = this.titleTextures[0] ?? PIXI.Texture.EMPTY;
        this.titleSprite.name = 'TitleLogo';
        this.titleSprite.position.set(layout.logo.position.x - BG_CX,
            layout.logo.position.y - BG_CY);
        this.frame.addChild(this.titleSprite);

        // Center emblem (the rollover sprite): at rest its idle frame (the
        // stock ATMOS logo, Colosseum's blank one), one frame per button on
        // hover.
        this.emblemTextures = await this.spriteTextures(layout.rollover,
            'rollover');
        this.emblem.texture = this.emblemTextures[IDLE_ROLLOVER_FRAME]
            ?? this.emblemTextures[0] ?? PIXI.Texture.EMPTY;
        this.emblem.name = 'TitleEmblem';
        this.emblem.position.set(layout.rollover.position.x - BG_CX,
            layout.rollover.position.y - BG_CY);
        this.frame.addChild(this.emblem);

        // The six buttons.
        for (const spec of titleButtonSpecs(layout)) {
            const textures = await this.spriteTextures(spec.sprite,
                `button ${spec.label}`);
            const normal = textures[0] ?? PIXI.Texture.EMPTY;
            const container = new PIXI.Container();
            // Named for scene-graph queries (headless UI driving), like
            // the spaceport's buttons.
            container.name = `Button:${spec.label}`;
            container.position.set(spec.sprite.position.x - BG_CX,
                spec.sprite.position.y - BG_CY);
            const sprite = new PIXI.Sprite(normal);
            container.addChild(sprite);
            // An explicit hit area (the art's rectangle), so a button whose
            // row is still sliding in (sprite hidden) can still be pressed:
            // in the original a click there skips the roll-in and is
            // tracked as that button's press (MEASURED, remeasure
            // rr_title2: a click on About Nova before its row had started
            // landed every row and opened About).
            container.hitArea = new PIXI.Rectangle(0, 0,
                textures[0]?.width ?? spec.sprite.frameWidth,
                textures[0]?.height ?? spec.sprite.frameHeight);
            container.interactive = true;
            container.cursor = 'pointer';
            const button: TitleButton = {
                spec, container, sprite,
                normal, pressed: textures[1] ?? normal,
            };
            container.on('pointerover', () => this.setHover(button));
            container.on('pointerout', () => {
                // Leaving clears the hover (emblem) AND any in-progress
                // press frame (a press-then-drag-off must not stick). Not
                // a release, so no up sound here.
                this.setPressed(button, false);
                this.clearHover(button);
            });
            container.on('pointerdown', () => {
                this.skipRollIn();
                this.setPressed(button, true);
                this.playSound(this.downSound);
            });
            container.on('pointerup', () => {
                this.playSound(this.upSound);
                this.activate(button);
            });
            container.on('pointerupoutside', () => {
                // Released off the button (press-then-drag-off): the button
                // still went down and up, so play the up snd and revert.
                this.setPressed(button, false);
                this.playSound(this.upSound);
            });
            this.frame.addChild(container);
            this.buttons.push(button);
        }

        // Bottom status readout: two columns, each a dim label layer and a
        // bright value layer on the same line grid.
        const columns: [PIXI.Text, PIXI.Text, string, number][] = [
            [this.leftStatus, this.leftValues, 'Left', 322],
            [this.rightStatus, this.rightValues, 'Right', 632],
        ];
        for (const [labels, values, side, x] of columns) {
            labels.style = new PIXI.TextStyle(this.statusStyle(false));
            labels.name = `TitleStatus${side}`;
            values.style = new PIXI.TextStyle(this.statusStyle(true));
            values.name = `TitleStatus${side}Values`;
            for (const text of [labels, values]) {
                text.position.set(x - BG_CX, STATUS_TOP - BG_CY);
                this.frame.addChild(text);
            }
        }

        this.killedLine.style = new PIXI.TextStyle({
            ...this.statusStyle(false), align: 'center',
        });
        this.killedLine.name = 'TitleKilledLine';
        this.killedLine.anchor.set(0.5, 0);
        this.killedLine.position.set(0, KILLED_TOP - BG_CY);
        this.frame.addChild(this.killedLine);

        this.applyRollIn();
        this.layout();
    }

    /** The title layout in use (headless checks). */
    get titleLayout(): TitleScreenData {
        return this.layoutData;
    }

    /** Swaps a button between its normal (frame 0) and pressed (frame 1)
     * art. The second frame is the PRESSED state — shown only while the
     * pointer is actually down on the button, never for hover or keyboard
     * selection (those change only the center emblem). */
    private setPressed(button: TitleButton, pressed: boolean) {
        button.sprite.texture = pressed ? button.pressed : button.normal;
    }

    /** Fires a one-shot UI snd. Each play() spawns its own instance, so
     * rapid clicks overlap cleanly. No-op if the snd never loaded. */
    private playSound(sound?: Sound) {
        if (!sound) {
            return;
        }
        sound.volume = UI_SOUND_VOLUME;
        try {
            sound.play();
        } catch (e) {
            console.warn('Title sound play failed:', e);
        }
    }

    /**
     * Plays a roll-in cue's snd, but only into an audio context that is
     * already running: the title first appears before any user gesture,
     * and a sound started into a context the autoplay rule still holds
     * suspended would come out late, all at once, on the first click.
     * The original's sounds belong to the moment, so a locked context
     * drops them instead. `?mute` is honoured by the global volume.
     */
    private playRollInCue(cue: RollInCue) {
        const sound = cue.kind === 'start'
            ? this.rollInStartSound : this.rollInEndSound;
        const played = sound !== undefined && audioRunning(sound);
        if (played) {
            this.playSound(sound);
        }
        this.rollInCues.next({ ...cue, played });
    }

    /** A click during the roll-in lands every row at once (no end snd). */
    private skipRollIn() {
        if (this.rollIn.skip()) {
            this.applyRollIn();
        }
    }

    /** Draws the roll-in's current state: each row's strip frame or its
     * buttons, and the emblem's fade. */
    private applyRollIn() {
        for (const [i, sprite] of this.slideSprites.entries()) {
            const view = this.rollIn.row(i);
            const texture = view.kind === 'slide'
                ? this.slideTextures[i][view.frame] : undefined;
            sprite.visible = texture !== undefined;
            if (texture) {
                sprite.texture = texture;
            }
        }
        for (const button of this.buttons) {
            button.sprite.visible =
                this.rollIn.row(button.spec.row).kind === 'buttons';
        }
        this.emblem.alpha = this.rollIn.emblemOpacity;
    }

    private setHover(button: TitleButton) {
        this.hovered = button;
        this.selected = this.buttons.indexOf(button);
        this.updateEmblem();
    }

    private clearHover(button: TitleButton) {
        // Moving the mouse off a button returns to rest. `setHover` also
        // set `selected` (so Enter activates the hovered button), so
        // clearing only `hovered` would leave the emblem lit via the
        // keyboard-selection fallback in updateEmblem. Drop the selection
        // too. Keyboard navigation is unaffected: it leaves `hovered`
        // undefined, so this guard never fires for it.
        if (this.hovered === button) {
            this.hovered = undefined;
            this.selected = -1;
            this.updateEmblem();
        }
    }

    /** Shows the hovered/selected button's rollover emblem in the center
     * (the ATMOS logo at rest). The button ART never changes here: its
     * second frame is the PRESSED state (see setPressed), not a hover
     * highlight, so hover and keyboard selection swap only the emblem. */
    private updateEmblem() {
        const active = this.hovered
            ?? (this.selected >= 0 ? this.buttons[this.selected] : undefined);
        const frame = active?.spec.rollover ?? IDLE_ROLLOVER_FRAME;
        if (this.emblemTextures[frame]) {
            this.emblem.texture = this.emblemTextures[frame];
        }
    }

    private activate(button: TitleButton) {
        if (!this.enabled) {
            return;
        }
        this.setPressed(button, false);
        this.action.next(button.spec.action);
    }

    /** Keys that "press" a title command: Enter/Space activate the current
     * selection, and the six letter hotkeys. These get the button-down /
     * button-up snds, mirroring a mouse press. */
    private isActivationKey(event: KeyboardEvent): boolean {
        return isReturnPress(event) || event.key === ' '
            || hotkeyActionFor(event) !== undefined;
    }

    private onKeyDown = (event: KeyboardEvent) => {
        // Ignore keys while the title is disabled (a dialog is open, or the
        // game is running) or while any text field owns the keyboard (e.g.
        // typing a pilot name into the New Pilot dialog): the letter
        // hotkeys below must never fire mid-typing.
        if (!this.enabled || isTextEntryActive()) {
            return;
        }
        // Button-down snd on the initial press of an activation key (not on
        // auto-repeat). The matching up snd fires from onKeyUp.
        if (!event.repeat && this.isActivationKey(event)) {
            this.keysDown.add(event.code || event.key);
            this.playSound(this.downSound);
        }
        // Letter hotkeys for the six commands (n/o/q/e/p/a), and `x`.
        const action = hotkeyActionFor(event);
        if (action) {
            const button = this.buttons.find(b => b.spec.action === action);
            if (button) {
                this.selected = this.buttons.indexOf(button);
                this.hovered = undefined;
                this.updateEmblem();
                this.activate(button);
                event.preventDefault();
                return;
            }
            // A command with no button (the acknowledgements).
            this.action.next(action);
            event.preventDefault();
            return;
        }
        // Column-major grid: indices 0/1 top row, 2/3 middle, 4/5 bottom.
        // Even indices are the left column, odd the right.
        switch (event.key) {
            case 'ArrowUp':
                this.moveSelection(-2);
                event.preventDefault();
                break;
            case 'ArrowDown':
                this.moveSelection(2);
                event.preventDefault();
                break;
            case 'ArrowLeft':
                this.moveSelection(-1);
                event.preventDefault();
                break;
            case 'ArrowRight':
                this.moveSelection(1);
                event.preventDefault();
                break;
            case 'Enter':
            case ' ':
                if (this.selected >= 0 && !event.altKey) {
                    this.activate(this.buttons[this.selected]);
                    event.preventDefault();
                }
                break;
            default:
                break;
        }
    };

    private onKeyUp = (event: KeyboardEvent) => {
        // Button-up snd on release of an activation key, mirroring a mouse
        // release. Gated like onKeyDown so a release into a text field (or
        // once the title stops owning the keyboard) stays silent.
        const pressedHere = this.keysDown.delete(event.code || event.key);
        if (!this.enabled || isTextEntryActive()) {
            return;
        }
        if (pressedHere && this.isActivationKey(event)) {
            this.playSound(this.upSound);
        }
    };

    private moveSelection(delta: number) {
        const count = this.buttons.length;
        if (this.selected < 0) {
            this.selected = delta > 0 ? 0 : count - 1;
        } else {
            this.selected = (this.selected + delta + count) % count;
        }
        this.hovered = undefined;
        this.updateEmblem();
    }

    /** Fills the bottom status columns from the current pilot/save. */
    setStatus(status: TitleStatus) {
        const [leftLabels, leftValues] = statusLayers([
            ['Pilot Name:'], ['', status.pilotName], [''],
            ['Ship Name:'], ['', status.shipName], [''],
            ['Ship Class:'], ['', status.shipClass],
            ...(status.shipSubtitle
                ? [['', status.shipSubtitle] as StatusLine] : []),
        ]);
        this.leftStatus.text = leftLabels;
        this.leftValues.text = leftValues;
        const [rightLabels, rightValues] = statusLayers([
            ['Legal status in'], [' current system:'],
            ['', status.legalStatus], [''],
            ['Combat Rating:'], ['', status.combatRating], [''],
            ['Current Date:'], ['', status.date],
        ]);
        this.rightStatus.text = rightLabels;
        this.rightValues.text = rightValues;
        this.killedLine.text = '';
    }

    /**
     * No pilot is loaded (after a death with "Respawn after death" off):
     * the pilot block is empty, labels and all, and `line` ("<pilot> has
     * been killed", or '' after a reload) takes its place, as the
     * original's title shows (reference "The player's death (death)").
     */
    setNoPilot(line: string) {
        this.leftStatus.text = '';
        this.leftValues.text = '';
        this.rightStatus.text = '';
        this.rightValues.text = '';
        this.killedLine.text = line;
    }

    /** The no-pilot line on show ('' when none), for headless checks. */
    get noPilotLine(): string {
        return this.killedLine.text;
    }

    /**
     * Shows the title and accepts input, starting the button roll-in (the
     * original plays it on every appearance: first open and every return
     * from the game). Input is live throughout, as in the original. A
     * page already in the background gets no roll-in (GUESS: the
     * original's background case was not measured).
     *
     * Input means the mouse too: the buttons' hit-testing is switched
     * back on here, not only the keyboard. A dialog that enters the game
     * (New Pilot, Open Pilot, a failed entry's Load Anyway) leaves the
     * title through `hide()` without the `setEnabled(true)` its closing
     * would otherwise give, so the title came back with live hotkeys but
     * buttons that ignored clicks until a hotkey's dialog re-enabled them.
     */
    show() {
        this.container.visible = true;
        this.setEnabled(true);
        this.rollIn = new TitleRollIn(this.slideRows, document.hidden);
        this.rollInClock.reset();
        this.applyRollIn();
        this.updateEmblem();
    }

    /** Hides the title (e.g. once the game world is entered). */
    hide() {
        this.container.visible = false;
        this.enabled = false;
    }

    /** Enables/disables input without hiding — used while a modal dialog
     * (About, New Pilot, ...) is open over the title. */
    setEnabled(enabled: boolean) {
        this.enabled = enabled;
        for (const button of this.buttons) {
            button.container.interactive = enabled;
        }
        if (!enabled) {
            this.hovered = undefined;
            this.selected = -1;
            // Clear the emblem and drop any stuck pressed frame.
            for (const button of this.buttons) {
                this.setPressed(button, false);
            }
            this.updateEmblem();
        }
    }

    /**
     * Advances the title's animations on the original's 60 Hz tick: the
     * logo's flames (a random other frame every 5 ticks) and the button
     * roll-in. Call each frame. Both stand still while a title dialog is
     * up (the original's modal dialogs run their own loop: About opened
     * mid roll-in froze the rows and the logo, and closing it resumed
     * them where they stood).
     */
    tick(deltaMs: number) {
        if (!this.container.visible) {
            return;
        }
        const ticks = this.rollInClock.advance(deltaMs);
        if (!this.enabled) {
            return;
        }
        for (let t = 0; t < ticks; t++) {
            this.logoTick();
            if (!this.rollIn.finished) {
                for (const cue of this.rollIn.tick()) {
                    this.playRollInCue(cue);
                }
                this.applyRollIn();
            }
        }
    }

    private logoTick() {
        if (this.titleTextures.length === 0
            || ++this.logoTicks < LOGO_TICKS) {
            return;
        }
        this.logoTicks = 0;
        this.titleFrameIndex = nextLogoFrame(this.titleFrameIndex,
            this.titleTextures.length);
        this.titleSprite.texture = this.titleTextures[this.titleFrameIndex];
    }

    /** Re-centers and scales the title to the current screen size. */
    resize(width: number, height: number) {
        this.screenW = width;
        this.screenH = height;
        this.layout();
    }

    private layout() {
        // Center the frame; scale down to fit small screens, never up
        // (the reference shows the 1024x768 art at native size on a
        // 1920x1080 display).
        const scale = Math.min(1,
            this.screenW / (BG_W + 16), this.screenH / (BG_H + 16));
        this.frame.scale.set(scale);
        this.frame.position.set(this.screenW / 2, this.screenH / 2);
    }

    destroy() {
        this.rollInCues.complete();
        document.removeEventListener('keydown', this.onKeyDown);
        document.removeEventListener('keyup', this.onKeyUp);
        this.container.destroy({ children: true });
    }
}

/**
 * Whether a snd can be heard right now: its context is not auto-paused
 * (window blurred) and, for Web Audio, already running (the autoplay rule
 * keeps it suspended until the first user gesture).
 */
function audioRunning(sound: Sound): boolean {
    const context = sound.context as {
        paused?: boolean, audioContext?: { state?: string },
    } | undefined;
    if (!context || context.paused) {
        return false;
    }
    const state = context.audioContext?.state;
    return state === undefined || state === 'running';
}
