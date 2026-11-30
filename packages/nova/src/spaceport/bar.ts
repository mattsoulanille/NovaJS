import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { Observable } from 'rxjs';
import { DockedLiveStatus } from '../display/docked_ship.js';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { makeDescTextContext, playerGender, resolveConditionalBlocks }
    from '../nova_plugin/ncb/index.js';
import { LOCATION_BAR } from '../nova_plugin/missions/index.js';
import { Button } from './button.js';
import { ButtonLabel } from './button_labels.js';
import { BAR, LINE_HEIGHT } from './dialog_layout.js';
import { FleetEscortEntry } from './fleet_cargo.js';
import { canGamble, GambleDialog, notEnoughCreditsText } from './gamble.js';
import {
    escortsHeld, HireEscortDialog, MAX_ESCORTS, noShipsForHire,
} from './hire_escort.js';
import { LandedTransaction, Savepoint } from './landed_transaction.js';
import { Menu } from './menu.js';
import { MenuControls } from './menu_controls.js';
import { OfferPopup, POPUP_OKAY, presentOffers } from './offer_popup.js';
import { landingOffers } from './mission_offers.js';
import { MissionSession } from './mission_session.js';
import { MissionUniverse } from './mission_universe.js';
import { NewsDialog } from './news_dialog.js';

// The 263x185 Bar dialog (PICT 8503). Geometry lives in
// dialog_layout.ts, measured against bar/bar_earth.png and
// bar/bar_port_kane.png (1920x1080).
const DESC_FONT: Partial<PIXI.ITextStyle> = {
    fontFamily: 'Geneva', fontSize: 9.4, fill: 0xffffff,
    align: 'left', wordWrap: true, wordWrapWidth: BAR.wrapWidth,
    lineHeight: LINE_HEIGHT,
};

/** The plain bar frame (PICT 8503). */
export const BAR_PICT = 'nova:8503';
/** The taller "bar + picture" frame (PICT 8504), for a stellar whose bar
 * dësc names a Graphic. */
export const BAR_GRAPHIC_FRAME_PICT = 'nova:8504';

const FALLBACK_DESC = 'The bar is quiet tonight. A tired bartender '
    + 'polishes glasses and keeps one eye on the door.';

/**
 * The spaceport bar (spöb flag 0x40): on entry any bar mission offers
 * (availLoc 1) approach the player one at a time as popup dialogs,
 * and then the bar itself — its dësc 10000-range description and the
 * Hire Escort / Gamble / Holovid / Leave buttons. The news does NOT
 * open automatically; the Holovid button (or the 'n' key) shows it.
 *
 * All money movement (gambling, hire fees, mission Sxxx/payment
 * effects) happens in the landing's ONE working copy — the transaction
 * (landed_transaction.ts) — under this visit's savepoint, released when
 * the player leaves the bar. The gamble and hire dialogs are handed the
 * transaction's own credits object and hire list, so a fee and a bet come
 * off the same balance the outfitter next door spends from.
 *
 * The Holovid button shows the news feed. (The "Race N.mov" QuickTime
 * shorts are the Gamble dialog's race holovids: gamble.ts plays them.)
 */
export class Bar extends Menu<Entity> {
    /**
     * The landing's transaction, attached by the Spaceport; a standalone
     * show() opens one of its own and releases it at Leave.
     */
    transaction?: LandedTransaction;
    private visit?: Savepoint;
    private ownsTransaction = false;
    private get session(): MissionSession | undefined {
        return this.transaction?.session;
    }
    /**
     * The client's landed-escort roster, the display world the docked
     * ship came out of, and the docked ship's uuid, set per-landing by
     * the Spaceport (as for the trade center), so the hire dialog can
     * count the fleet against MAX_ESCORTS — escorts still flying down
     * are in the world, the ones that have touched down are on the
     * roster (escort_cap.ts's cappedEscortCount).
     */
    private landedEscorts?: () => readonly FleetEscortEntry[];
    private world?: Iterable<[string, Entity]>;
    private playerUuid?: string;
    private description = new PIXI.Text('', DESC_FONT);
    private news: NewsDialog;
    private gamble: GambleDialog;
    private hireEscort: HireEscortDialog;
    private offerPopup: OfferPopup;
    /** Holds keyboard focus while the pointer-only offer popups show. */
    private popupBlocker: MenuControls;
    private buttons: {
        hireEscort: Button, gamble: Button, holovid: Button, leave: Button,
    };
    /** Holds the "Bar + pict" frame (8504) + the bar dësc's picture,
     * shown behind the text/buttons only when the stellar's bar has a
     * graphic (a plug-in feature; the stock scenario has none). */
    private barPictLayer = new PIXI.Container();

    constructor(displayAssets: DisplayAssetDataInterface,
        simulationData: SimulationGameDataInterface,
        controlEvents: Observable<ControlEvent>,
        private universe: MissionUniverse,
        private planetId: string) {
        super(displayAssets, simulationData, BAR_PICT, controlEvents,
            /* modal */ true);
        this.container.name = 'Bar';

        // Behind the buttons/description (added below), above the 8503
        // background: the opaque 8504 frame covers it when populated.
        this.container.addChild(this.barPictLayer);

        // The original's grid is asymmetric: the left column's pills are
        // wider than the right's (see BAR.button in dialog_layout.ts).
        const { columns, widths, rows } = BAR.button;
        this.buttons = {
            hireEscort: new Button(displayAssets, ButtonLabel.HireEscort,
                widths[0], { x: columns[0], y: rows[0] }),
            gamble: new Button(displayAssets, ButtonLabel.Gamble,
                widths[1], { x: columns[1], y: rows[0] }),
            holovid: new Button(displayAssets, ButtonLabel.Holovid,
                widths[0], { x: columns[0], y: rows[1] }),
            leave: new Button(displayAssets, ButtonLabel.Leave,
                widths[1], { x: columns[1], y: rows[1] }),
        };
        this.buttons.hireEscort.click.subscribe(
            () => void this.showHireEscort());
        this.buttons.gamble.click.subscribe(() => void this.showGamble());
        // The Holovid button opens the news feed (see class doc).
        this.buttons.holovid.click.subscribe(() => void this.showNews());
        this.buttons.leave.click.subscribe(this.done.bind(this));
        this.addButtons(this.buttons);

        this.description.position.set(BAR.text.x, BAR.text.y);
        this.container.addChild(this.description);

        this.news = new NewsDialog(displayAssets, simulationData,
            controlEvents, universe, planetId);
        this.gamble = new GambleDialog(displayAssets, controlEvents);
        this.hireEscort = new HireEscortDialog(displayAssets,
            simulationData, controlEvents, planetId);
        this.offerPopup = new OfferPopup(displayAssets, controlEvents);
        this.popupBlocker = new MenuControls(controlEvents);
        this.container.addChild(this.hireEscort.container,
            this.gamble.container, this.news.container,
            this.offerPopup.container);

        this.controls.controls = {
            hire: () => void this.showHireEscort(),
            news: () => void this.showNews(),
            gamble: () => void this.showGamble(),
            map: () => this.onMapKey?.(),
            depart: this.done.bind(this),
        };
        // Return presses Leave, as Done in the other venues.
        this.controls.defaultButton = this.done.bind(this);
    }

    /** See the landedEscorts field. */
    setLandedEscorts(roster?: () => readonly FleetEscortEntry[],
        playerUuid?: string, world?: Iterable<[string, Entity]>) {
        this.landedEscorts = roster;
        this.playerUuid = playerUuid;
        this.world = world;
    }

    override async show(input: Entity): Promise<Entity> {
        try {
            if (!this.transaction) {
                this.transaction = await LandedTransaction.open(input,
                    this.simulationData, this.universe, this.planetId);
                this.ownsTransaction = true;
            } else {
                await this.transaction.refresh();
            }
        } catch (e) {
            console.warn('Bar failed to load:', e);
            return input;
        }
        if (!this.alive) {
            return input; // Torn down while opening; nothing edited yet.
        }
        const session = this.transaction.session;
        this.visit = this.transaction.savepoint('bar');
        try {
            const planet = await this.simulationData.data.Planet
                .get(this.planetId);
            this.description.text = resolveConditionalBlocks(
                planet.barDesc || FALLBACK_DESC,
                makeDescTextContext(session.state.bits, playerGender()));
            this.setBarPict(planet.barPict);
        } catch {
            this.description.text = FALLBACK_DESC;
            this.setBarPict(null);
        }

        this.refreshHireButton();
        const result = super.show(input);
        // Bar mission offers approach the player on entry, then the
        // bar itself. (The news no longer auto-opens; the Holovid
        // button or the 'n' key shows it.) The blocker keeps the bar's
        // own keys — and the global map key — quiet while the
        // pointer-driven offer popups are up.
        this.controls.unbind();
        this.popupBlocker.bind();
        try {
            await this.presentBarOffers();
        } catch (e) {
            console.warn('Bar entry sequence failed:', e);
        }
        this.popupBlocker.unbind();
        // An offer's `Qxxx` (ARPIA's OnAccept Q25089, stock nova:469 /
        // 735) leaves the stellar after its dialog: the bar closes behind
        // it and the spaceport departs (landed_departure.ts).
        if (this.transaction?.mustLeave && this.container.visible) {
            this.done();
            return result;
        }
        this.rebindControls();
        return result;
    }

    /**
     * Takes the bar's keys back after the offer popups or a sub-dialog
     * (news/gamble/hire) — but only while the bar is still on screen.
     * Leave (Menu.done) hides the bar and unbinds its keys the moment it
     * fires; a sequence still running then used to rebind them
     * unconditionally on its way out, leaving a departed bar as
     * MenuControls.focused for the rest of the session — the spaceport's
     * rebindControls() guard (#28), mirrored here as the issue asked.
     */
    private rebindControls() {
        if (this.container.visible) {
            this.controls.bind();
        }
    }

    /**
     * Swaps the bar to the "Bar + pict" frame (PICT 8504) with the bar
     * dësc's picture in its upper area when the stellar defines one,
     * otherwise leaves the plain 8503 bar. The stock scenario has no bar
     * graphics, so this only lights up for plug-in content.
     */
    private setBarPict(pictId: string | null) {
        this.barPictLayer.removeChildren();
        if (!pictId) {
            this.barPictLayer.visible = false;
            return;
        }
        this.barPictLayer.visible = true;
        // The 8504 frame (266x306) is taller than the plain bar and
        // opaque, so it covers the 8503 background when centered.
        const frame = this.displayAssets.spriteFromPict(BAR_GRAPHIC_FRAME_PICT);
        frame.anchor.set(0.5);
        this.barPictLayer.addChild(frame);
        // The picture sits in the frame's upper area, above the
        // description text.
        const image = this.displayAssets.spriteFromPict(pictId);
        image.anchor.set(0.5);
        image.position.set(0, -100);
        const fit = () => {
            if (!image.texture.valid) {
                return;
            }
            const scale = Math.min(1, 250 / image.texture.width,
                104 / image.texture.height);
            image.scale.set(scale);
        };
        fit();
        image.texture.baseTexture.once('loaded', fit);
        this.barPictLayer.addChild(image);
    }

    private async showNews() {
        if (!this.input) {
            return;
        }
        this.controls.unbind();
        await this.news.show(this.input);
        this.rebindControls();
    }

    /** Bar mission offers (availLoc 1), one popup at a time. */
    private async presentBarOffers() {
        const transaction = this.transaction!;
        const session = transaction.session;
        // The system visit's rolls (mission_offers.ts OfferRolls): walking
        // out and back in does not reroll a 40% mission. The offers are the
        // visit's, rolled at the touch-down (landingOffers, #324): an
        // accept withdraws a bar offer at once but adds none until the
        // next system entry.
        const rolls = transaction.offerRolls;
        const offers = landingOffers(transaction.offerSets, session,
            this.universe, LOCATION_BAR, rolls)
            .filter(offer => offer.acceptable);
        await presentOffers(this.offerPopup, session, this.universe, offers,
            rolls);
    }

    private async showGamble() {
        const transaction = this.transaction;
        if (!transaction) {
            return;
        }
        this.controls.unbind();
        if (!canGamble(transaction.credits.credits)) {
            // No credits: the original says so instead of opening the
            // racing dialog (gamble.ts canGamble).
            await this.offerPopup.show(
                await notEnoughCreditsText(this.displayAssets),
                { accept: POPUP_OKAY }, { style: 'briefing' });
        } else {
            // Bets settle straight into the landing's ledger.
            await this.gamble.show(transaction.credits);
        }
        this.rebindControls();
    }

    /**
     * Whether the player is at the escort cap, counted exactly as the hire
     * dialog counts it (hire_escort.ts escortsHeld: the display world, the
     * landed roster and this landing's hires; hired and captured escorts,
     * not bay fighters or mission ships).
     */
    private atEscortCap(): boolean {
        const transaction = this.transaction;
        if (!transaction) {
            return false;
        }
        return escortsHeld({
            entity: transaction.ship, world: this.world,
            landedEscorts: this.landedEscorts, playerUuid: this.playerUuid,
        }, transaction.hired) >= MAX_ESCORTS;
    }

    /**
     * GREYS Hire Escort at the escort cap (reference "Escort cap, wave
     * 23": the original greys the bar's button after the sixth hire and on
     * arrival with six hired or captured escorts, with no message; nine bay
     * fighters leave it enabled). Re-read on every entry and whenever a
     * sub-dialog closes: only a hire changes the count while the bar is
     * open (escorts still flying down move from the world to the roster
     * and are counted in either).
     */
    private refreshHireButton() {
        this.buttons.hireEscort.state =
            this.atEscortCap() ? 'grey' : 'normal';
    }

    private async showHireEscort() {
        const transaction = this.transaction;
        if (!transaction) {
            return;
        }
        // A greyed button takes no click; the hotkey is dead with it.
        if (this.atEscortCap()) {
            this.refreshHireButton();
            return;
        }
        this.controls.unbind();
        const result =
            await this.hireEscort.show(transaction.credits,
                transaction.hired,
                // The landing's working control bits (a mission accepted
                // this visit already counts) plus the landed entity, which
                // is where the hire pool reads the player's outfits, ranks
                // and the game date from (the transaction's hull: a bar
                // mission may have changed ships) — and the world and
                // landed roster, for the escort cap (HirePlayer's doc).
                {
                    entity: transaction.ship, bits: transaction.state.bits,
                    world: this.world,
                    landedEscorts: this.landedEscorts,
                    playerUuid: this.playerUuid,
                });
        this.refreshHireButton();
        if (result === 'empty') {
            // No pilots today: the original says so in a plain popup rather
            // than opening an empty shipyard grid (STR# 2002 index 223 —
            // see NO_SHIPS_FOR_HIRE).
            await this.offerPopup.show(
                await noShipsForHire(this.displayAssets),
                { accept: POPUP_OKAY }, { style: 'briefing' });
        }
        this.rebindControls();
    }

    /**
     * Money moved from outside the bar while it is open (see
     * Outfitter.creditsChanged): the hire dialog's "You Have:" line and
     * Hire gate follow it (the gamble dialog checks a bet against the
     * balance when it is placed).
     */
    creditsChanged() {
        this.hireEscort.creditsChanged();
    }

    /**
     * The live working credit balance for the docked status bar: gambling and
     * hire fees settle into the landing's working credits, so the Credits
     * readout follows them before Leave releases the visit.
     */
    dockedStatus(): DockedLiveStatus {
        return { credits: this.transaction?.credits.credits };
    }

    /**
     * Leave: the visit's edits become the landing's. The release writes
     * the entity (the outermost visit's does) — the session's state, the
     * credits as a delta, and this landing's hires moved onto
     * PendingEscortsComponent in the one step that empties the list, so
     * the escort cap (which counts both) can never see a hire twice
     * (pending_escorts.ts).
     */
    protected override done() {
        if (this.transaction && this.visit) {
            this.transaction.release(this.visit);
        }
        if (this.transaction) {
            // Done hands back the hull the player is in NOW: a bar
            // mission's `Cxxx`/`Exxx`/`Hxxx` swaps it through the
            // transaction (LandedTransaction.changeShip).
            this.input = this.transaction.ship;
        }
        this.visit = undefined;
        if (this.ownsTransaction) {
            this.transaction = undefined;
            this.ownsTransaction = false;
        }
        super.done();
    }
}
