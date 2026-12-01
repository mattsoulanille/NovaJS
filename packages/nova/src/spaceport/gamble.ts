import * as PIXI from 'pixi.js';
import { firstValueFrom, Observable, Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { movieUrl } from '../common/movie_paths.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { Button, ButtonClick } from './button.js';
import { ButtonLabel } from './button_labels.js';
import { GAMBLE } from './dialog_layout.js';
import { MenuControls } from './menu_controls.js';
import { makeVenueShield } from './modal_shield.js';
import { OfferPopup, POPUP_OKAY } from './offer_popup.js';
import { QuantityDialog } from './quantity_dialog.js';

// The 470x230 racing dialog (PICT 8529): the header LED strip on top,
// four 100x100 racer PICTs and the metal button strip along the bottom.
// Geometry lives in dialog_layout.ts, measured against bar/gamble/*.png.
const SLOT_CENTERS_X = GAMBLE.slotCentersX;
const SLOT_CENTER_Y = GAMBLE.slotCenterY;
const SLOT_SIZE = GAMBLE.slotSize;
const BUTTON_Y = GAMBLE.button.y;

/** How many racers run: Blue, Green, Yellow and Red, left to right. */
export const RACER_COUNT = 4;

/**
 * The racer PICT sets, one PICT per racer in each (named in the data:
 * "Racing buttons unclicked" 8530, "... clicked" 8540, "... win state"
 * 8550, "... disabled" 8560). The board shows the unclicked set; a racer
 * shows its clicked art while pressed (and while the option-click stake
 * dialog is up); after a race the winner shows its "<COLOUR> WINS" art
 * and the other three their disabled art.
 */
export type RacerArt = 'unclicked' | 'clicked' | 'win' | 'disabled';
const RACER_ART_BASE: Record<RacerArt, number> = {
    unclicked: 8530, clicked: 8540, win: 8550, disabled: 8560,
};
/** The racer PICT for one racer in one state. */
export function racerPict(racer: number, art: RacerArt): string {
    return `nova:${RACER_ART_BASE[art] + racer}`;
}
/** The gamble dialog's background (PICT 8529). */
const GAMBLE_BACKGROUND_PICT = 'nova:8529';
/** Every PICT the gamble dialog draws. */
export const GAMBLE_PICTS: readonly string[] = [GAMBLE_BACKGROUND_PICT,
    ...(Object.keys(RACER_ART_BASE) as RacerArt[]).flatMap(art =>
        [0, 1, 2, 3].map(racer => racerPict(racer, art)))];

/**
 * The race dëscs: racer i's win is dësc 32760 + i ("Race 1" .. "Race 4"),
 * whose MovieFile names the race's holovid ("Race 1.mov" ..) and whose
 * text is the commentary shown after it. Measured on the original (wave
 * "gamble", 2026-11-29): Zed Flagstaff's Race 1 always ends BLUE WINS,
 * Delores Reitz's Race 2 GREEN, Freddy Bard's Race 3 YELLOW and Olar
 * Grymswiler's Race 4 RED.
 */
export const RACE_DESC_BASE = 32760;
/** The Help button's text: dësc 32764 "Racing help text". */
export const RACING_HELP_DESC = 'nova:32764';

/** The plain click's stake: "To place a 1,000 credit bet, all you need
 * to do is click on the racing Viper of your choice" (dësc 32764). */
export const STANDARD_BET = 1000;
/**
 * The option-click stake dialog's ceiling: it opens on the lesser of this
 * and the player's credits, and an entry above that is refused (the
 * field goes back to it and the dialog stays up). Measured: 2,000 / 2,500
 * / 9,000 bet; 15,000 / 36,000 / 50,000 refused at 30,000+ credits; the
 * prefill read 10000 at 24,000-36,500 credits and 9500 at 9,500.
 */
export const MAX_CUSTOM_BET = 10000;
/** A win pays this many times the stake (bet 1,000: "Your winnings:
 * 4,000 credits."; bet 9,000: 36,000). The stake leaves at the bet. */
export const PAYOUT_MULTIPLE = 4;

/** A plain click's stake: 1,000, or everything left below that (500
 * credits bet 500 and left 0); nothing at all with no credits. */
export function standardStake(credits: number): number {
    return Math.max(0, Math.min(STANDARD_BET, Math.floor(credits)));
}

/** STR# 2002, the misc strings the dialog quotes. */
const MISC_STRINGS = 'nova:2002';
const NOT_ENOUGH_CREDITS_INDEX = 360;
const YOUR_WINNINGS_INDEX = 369;
const AMOUNT_TO_BET_INDEX = 371;
const FALLBACK_STRINGS = {
    [NOT_ENOUGH_CREDITS_INDEX]:
        'Sorry, you don\'t have enough credits to bet today.',
    [YOUR_WINNINGS_INDEX]: 'Your winnings',
    [AMOUNT_TO_BET_INDEX]: 'Amount to bet:',
} as const;
const FALLBACK_HELP = 'Welcome to the Galactic Racing Network, GRN(tm)!\n\n'
    + 'To place a 1,000 credit bet, click on the racing Viper of your '
    + 'choice. If it comes in first, 4,000 credits will be deposited in '
    + 'your account.';

/** What the race popup says: the race's commentary, and on a win the
 * "Your winnings: 4,000 credits." line under a blank one. */
export function raceResultText(commentary: string, won: boolean,
    winnings: number, winningsLabel = 'Your winnings'): string {
    const text = commentary.trim();
    return won
        ? `${text}\n\n${winningsLabel}: ${winnings.toLocaleString('en-US')} credits.`
        : text;
}

/**
 * STR# 2002 index `index`, or its built-in fallback when the data lacks
 * it.
 */
async function miscString(displayAssets: DisplayAssetDataInterface,
    index: keyof typeof FALLBACK_STRINGS): Promise<string> {
    try {
        const table = await displayAssets.data.StringTable.get(MISC_STRINGS);
        const text = table.strings[index];
        return text?.trim() ? text : FALLBACK_STRINGS[index];
    } catch {
        return FALLBACK_STRINGS[index];
    }
}

/**
 * Whether the bar's Gamble button opens the racing dialog. With no
 * credits at all it doesn't: "Sorry, you don't have enough credits to bet
 * today." (STR# 2002 index 360, {@link notEnoughCreditsText}) comes up in
 * the text popup instead (measured at 0 credits). With any credits it
 * opens, and a click bets what is left ({@link standardStake}).
 */
export function canGamble(credits: number): boolean {
    return credits > 0;
}

/** The no-credits notice, STR# 2002 index 360. */
export function notEnoughCreditsText(
    displayAssets: DisplayAssetDataInterface): Promise<string> {
    return miscString(displayAssets, NOT_ENOUGH_CREDITS_INDEX);
}

/** The option-click stake dialog's prefill and ceiling. */
export function customBetLimit(credits: number): number {
    return Math.max(0, Math.min(MAX_CUSTOM_BET, Math.floor(credits)));
}

/**
 * The bar's gambling minigame, the Galactic Racing Network, as the
 * original plays it (measured on the original, 2026-11-29):
 *
 *  - Clicking a racer bets 1,000 on it at once (the stake leaves on the
 *    release; with less than 1,000 left it bets all of it, and with
 *    nothing left the click does nothing); there are no bet buttons. The button row is Help and
 *    Cancel, and Cancel reads Done once a race has been run.
 *  - The race is the holovid of the winner's race (the race dësc's
 *    MovieFile, "Race N.mov", 768x384 at its own size, centred on the
 *    screen over the whole spaceport), which a click or a key cuts short.
 *  - Then the race's commentary comes up in the generic text popup, with
 *    "Your winnings: N credits." under it on a win; its Okay (or Return)
 *    closes it and pays the winnings (4x the stake).
 *  - The board then shows "<COLOUR> WINS" in the winner's box and greys
 *    the other three; clicking any racer resets it for the next race
 *    without betting.
 *  - Option-click asks "Amount to bet:" for a custom stake of up to
 *    10,000 (and the player's credits).
 *  - Help shows dësc 32764 in the same popup. Return presses Cancel /
 *    Done; Escape closes the dialog too.
 *  - With no credits at all the bar's Gamble button doesn't open the
 *    dialog: STR# 2002 index 360, "Sorry, you don't have enough credits
 *    to bet today." (bar.ts, {@link canGamble}).
 *
 * Bets settle into the caller's credits working copy — the landing's one
 * ledger (landed_transaction.ts), the same object the hire dialog charges
 * and the outfitter spends from — which lands on the entity when the
 * player leaves the bar. The race outcome uses plain Math.random: this is
 * landed, player-local UI (like mission offer rolls); only the resulting
 * credit balance ever reaches the simulation. Each racer won 5-7 of 24
 * measured races: an even draw.
 */
export class GambleDialog {
    container = new PIXI.Container();
    private controls: MenuControls;
    private closed = new Subject<void>();
    /** The working credits bets settle into (public for the harness). */
    credits: { credits: number } = { credits: 0 };
    private racerSprites: PIXI.Sprite[] = [];
    /** The race just run's winner while the board shows its result. */
    private result?: number;
    /** A race (movie and result popup) or a dialog is in progress. */
    private busy = false;
    private movieLayer = new PIXI.Container();
    private buttons: { help: Button, cancel: Button };
    private quantityDialog: QuantityDialog;
    private popup: OfferPopup;

    constructor(private displayAssets: DisplayAssetDataInterface,
        controlEvents: Observable<ControlEvent>) {
        this.container.name = 'GambleDialog';
        this.container.visible = false;

        // Modal over the bar: its buttons outside this frame stay dead
        // until the race is closed (modal_shield.ts).
        this.container.addChild(makeVenueShield('GambleShield'));
        const background = displayAssets.spriteFromPict(GAMBLE_BACKGROUND_PICT);
        background.anchor.set(0.5);
        background.interactive = true;
        this.container.addChild(background);

        for (let i = 0; i < RACER_COUNT; i++) {
            const sprite = displayAssets.spriteFromPict(
                racerPict(i, 'unclicked'));
            sprite.name = `Racer:${i}`;
            sprite.anchor.set(0.5);
            sprite.position.set(SLOT_CENTERS_X[i], SLOT_CENTER_Y);
            // The racer PICTs are 100x100 and the original blits them
            // 1:1 (bar/gamble/gamble.png: the first fills x738..837,
            // y513..612); only oversized plug-in art scales.
            const fit = () => sprite.scale.set(Math.min(1, SLOT_SIZE / Math.max(
                sprite.texture.width || SLOT_SIZE,
                sprite.texture.height || SLOT_SIZE, 1)));
            fit();
            sprite.texture.baseTexture.once('loaded', fit);
            sprite.interactive = true;
            sprite.cursor = 'pointer';
            sprite.on('pointerdown', () => this.pressRacer(i));
            sprite.on('pointerupoutside', () => this.releaseOutside(i));
            sprite.on('pointertap', (event: PIXI.FederatedPointerEvent) =>
                void this.racerClicked(i, { shift: event.shiftKey,
                    option: event.altKey }));
            this.container.addChild(sprite);
            this.racerSprites.push(sprite);
        }

        this.buttons = {
            help: new Button(displayAssets, ButtonLabel.Help,
                GAMBLE.button.width,
                { x: GAMBLE.button.help, y: BUTTON_Y }),
            cancel: new Button(displayAssets, ButtonLabel.Cancel,
                GAMBLE.button.width,
                { x: GAMBLE.button.cancel, y: BUTTON_Y }),
        };
        this.buttons.help.click.subscribe(() => void this.showHelp());
        this.buttons.cancel.click.subscribe(() => this.close());
        for (const button of Object.values(this.buttons)) {
            this.container.addChild(button.container);
        }

        // Over the whole screen, above the dialog: the race holovid.
        this.movieLayer.name = 'RaceMovie';
        this.container.addChild(this.movieLayer);
        this.quantityDialog = new QuantityDialog(controlEvents,
            { displayAssets });
        this.popup = new OfferPopup(displayAssets, controlEvents);
        // On top of everything, so their modal shields cover the dialog.
        this.container.addChild(this.quantityDialog.container,
            this.popup.container);

        this.controls = new MenuControls(controlEvents, {
            depart: () => this.close(),
        });
        // Return presses Cancel / Done, the dialog's default button.
        this.controls.defaultButton = () => this.close();
    }

    private close() {
        if (!this.busy) {
            this.closed.next();
        }
    }

    private setArt(racer: number, art: RacerArt) {
        this.racerSprites[racer].texture =
            this.displayAssets.textureFromPict(racerPict(racer, art));
    }

    /** The board as it stands: every racer unclicked, or the last
     * race's result (winner's WINS art, the rest disabled). */
    private drawBoard() {
        for (let i = 0; i < RACER_COUNT; i++) {
            this.setArt(i, this.result === undefined ? 'unclicked'
                : i === this.result ? 'win' : 'disabled');
        }
    }

    private pressRacer(racer: number) {
        if (!this.busy && this.result === undefined) {
            this.setArt(racer, 'clicked');
        }
    }

    private releaseOutside(racer: number) {
        if (!this.busy && this.result === undefined) {
            this.setArt(racer, 'unclicked');
        }
    }

    /**
     * A click on a racer. On a finished race's board it only resets the
     * board ("you can see a new race by clicking on any of the Viper
     * colors to reset the game", dësc 32764); otherwise it bets 1,000 on
     * the racer, or with Option held asks for the stake first.
     */
    async racerClicked(racer: number, click?: ButtonClick) {
        if (this.busy) {
            return;
        }
        if (this.result !== undefined) {
            this.result = undefined;
            this.drawBoard();
            if (!click?.option) {
                return;
            }
        }
        let amount = standardStake(this.credits.credits);
        if (click?.option) {
            this.busy = true;
            this.setArt(racer, 'clicked');
            const limit = customBetLimit(this.credits.credits);
            // At 0 credits it still asks, prefilled 0 (which bets nothing).
            const chosen = await this.quantityDialog.show({
                verb: 'Bet',
                label: await miscString(this.displayAssets,
                    AMOUNT_TO_BET_INDEX),
                initial: limit,
                max: limit,
                overMax: 'reset',
            });
            this.busy = false;
            if (!chosen) {
                this.drawBoard();
                return;
            }
            amount = chosen;
        }
        await this.bet(racer, amount);
    }

    /**
     * Stakes `amount` on `racer` and runs the race: the holovid, the
     * result popup (which pays a win as it closes) and the result board.
     * Nothing happens for a stake the credits don't cover (the original's
     * click at 0 credits does nothing).
     */
    async bet(racer: number, amount: number) {
        if (this.busy || racer < 0 || racer >= RACER_COUNT || amount <= 0) {
            return;
        }
        if (this.credits.credits < amount) {
            this.drawBoard();
            return;
        }
        this.busy = true;
        try {
            this.setArt(racer, 'clicked');
            this.credits.credits -= amount;
            // Player-local UI randomness (see class doc).
            const winner = Math.min(RACER_COUNT - 1,
                Math.floor(Math.random() * RACER_COUNT));
            const race = await this.raceDesc(winner);
            await this.runRace(winner, race.movieFile);
            // Cancel reads Done once a race has been run.
            this.buttons.cancel.setLabel('Done');
            this.result = winner;
            this.drawBoard();
            const won = winner === racer;
            const winnings = amount * PAYOUT_MULTIPLE;
            await this.popup.show(raceResultText(race.text, won, winnings,
                await miscString(this.displayAssets, YOUR_WINNINGS_INDEX)),
            { accept: POPUP_OKAY }, { style: 'briefing' });
            if (won) {
                this.credits.credits += winnings;
            }
        } finally {
            this.busy = false;
        }
    }

    private async raceDesc(winner: number):
        Promise<{ text: string, movieFile: string }> {
        try {
            const desc = await this.displayAssets.data.Description.get(
                `nova:${RACE_DESC_BASE + winner}`);
            return { text: desc.text, movieFile: desc.movieFile ?? '' };
        } catch {
            return { text: '', movieFile: '' };
        }
    }

    private async showHelp() {
        if (this.busy) {
            return;
        }
        this.busy = true;
        try {
            let text = FALLBACK_HELP;
            try {
                const desc = await this.displayAssets.data.Description.get(
                    RACING_HELP_DESC);
                text = desc.text.trim() || FALLBACK_HELP;
            } catch {
                // A data set without the help dësc: the built-in text.
            }
            await this.popup.show(text, { accept: POPUP_OKAY },
                { style: 'briefing' });
        } finally {
            this.busy = false;
        }
    }

    /**
     * The race holovid: the winner's "Race N.mov" at its own size,
     * centred on the screen over everything, until it ends or a click or
     * key cuts it short. Resolves at once when there is no movie to play
     * (no document, no file, or one the browser can't load). Resolves a
     * task after the skipping event, so the key or click that cut the
     * movie short can't also press the result popup's Okay.
     */
    runRace(_winner: number, movieFile: string): Promise<void> {
        const url = movieUrl(movieFile);
        if (!url || typeof document === 'undefined') {
            return Promise.resolve();
        }
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.src = url;
        const layer = this.movieLayer;
        const shield = makeVenueShield('RaceMovieShield');
        let texture: PIXI.Texture | undefined;
        const blocker = new MenuControls(new Observable<ControlEvent>());
        return new Promise<void>(resolve => {
            let done = false;
            const finish = () => {
                if (done) {
                    return;
                }
                done = true;
                clearTimeout(loadTimeout);
                document.removeEventListener('keydown', onKey, true);
                blocker.unbind();
                video.pause();
                layer.removeChildren();
                texture?.destroy(true);
                video.removeAttribute('src');
                video.load();
                setTimeout(resolve, 0);
            };
            const onKey = (event: KeyboardEvent) => {
                if (!['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']
                    .includes(event.key)) {
                    finish();
                }
            };
            // Holds the keyboard while the movie runs: Return must not
            // also press the dialog's Done under it.
            blocker.defaultButton = finish;
            blocker.bind();
            document.addEventListener('keydown', onKey, true);
            shield.on('pointerdown', finish);
            layer.addChild(shield);
            // A file the browser can't fetch or decode, or one that never
            // starts, skips the movie rather than hanging the race.
            const loadTimeout = setTimeout(finish, 5000);
            video.addEventListener('error', finish, { once: true });
            video.addEventListener('ended', finish, { once: true });
            video.addEventListener('canplay', () => {
                if (done) {
                    return;
                }
                clearTimeout(loadTimeout);
                texture = PIXI.Texture.from(video);
                const sprite = new PIXI.Sprite(texture);
                sprite.anchor.set(0.5);
                // Whole pixels: 768x384 halves evenly.
                sprite.position.set(0, 0);
                layer.addChild(sprite);
                video.play().catch(finish);
            }, { once: true });
        });
    }

    /**
     * Shows the dialog; bets settle into `credits` (a working copy —
     * the caller commits it). Resolves when the player leaves.
     */
    async show(credits: { credits: number }): Promise<void> {
        this.credits = credits;
        // Headless-harness hook, like window.novaMissionBoard.
        if (typeof window !== 'undefined') {
            window.novaGambleDialog = this;
        }
        this.result = undefined;
        this.busy = false;
        this.buttons.cancel.setLabel('Cancel');
        this.movieLayer.removeChildren();
        this.drawBoard();
        this.container.visible = true;
        this.controls.bind();
        await firstValueFrom(this.closed);
        this.controls.unbind();
        this.container.visible = false;
    }
}
