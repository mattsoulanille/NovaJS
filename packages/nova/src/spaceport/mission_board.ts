import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { Observable } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import {
    dateFromDayNumber, ActiveMission, PlayerNamesComponent,
} from '../nova_plugin/player/index.js';
import {
    acceptOffer, AcceptPage, acceptPages, MissionMapMark, missionMapMarks,
    MissionOffer, expandMissionText, missionDisplayName, selectedMissionMarks,
} from '../nova_plugin/missions/index.js';
import { makeDescTextContext, playerGender } from '../nova_plugin/ncb/index.js';
import { PlayerIdentitySubs, playerIdentitySubs } from './player_identity.js';
import { Button } from './button.js';
import { ButtonLabel } from './button_labels.js';
import { LandedTransaction, Savepoint } from './landed_transaction.js';
import { Menu } from './menu.js';
import { MenuControls } from './menu_controls.js';
import { expandAcceptPages, OfferPopup, showAcceptPages } from './offer_popup.js';
import {
    activeAsOffer, autoAcceptOffers, landingOffers,
    offerSubstitutions, stillOffered,
} from './mission_offers.js';
import { MissionSession } from './mission_session.js';
import { OpenStarmapOptions } from './starmap.js';
import { MissionUniverse } from './mission_universe.js';
import { formatMapDate } from './route.js';
import {
    BBS, LINE_HEIGHT, ROW_HEIGHT, ROW_TEXT_DY, SELECTION_COLOR, listRowY,
} from './dialog_layout.js';
import { wrapToSelectable } from './list_selection.js';
import {
    clampListTop, ListScrollBar, ListWheelStepper, scrollRowIntoView,
} from './list_scroll_bar.js';
import { SCROLL_BAR_GUTTER } from './scroll_text_pane.js';
import { enhancementEnabled } from '../enhancements.js';

/**
 * The original's body font: Geneva 9, whose advance widths our outline
 * Geneva matches most closely a shade above 9px (see offer_popup.ts),
 * on the bitmap font's own 12px line pitch.
 */
const LIST_FONT: Partial<PIXI.ITextStyle> = {
    fontFamily: 'Geneva', fontSize: 9.4, fill: 0xffffff,
    align: 'left', wordWrap: false, lineHeight: LINE_HEIGHT,
};
const LIST_FONT_DIM: Partial<PIXI.ITextStyle> =
    { ...LIST_FONT, fill: 0x888888 };
const LIST_FONT_HEADER: Partial<PIXI.ITextStyle> =
    { ...LIST_FONT, fill: 0xffff88 };
/** The strip captions are the original's light grey (#c0c0c0 sampled on
 * earth_mission_bbs.png), not white. */
const STRIP_FONT: Partial<PIXI.ITextStyle> =
    { ...LIST_FONT, fill: 0xc0c0c0 };
/** The date is dimmer still: #404040 on every BBS capture (we drew it
 * #808080, twice as bright as the original's). */
const DATE_FONT: Partial<PIXI.ITextStyle> =
    { ...LIST_FONT, fill: 0x404040 };
/** The selected listing's name, in the upper right pane's large type.
 * It wraps, and the pane's mask keeps only the first line — what the
 * original shows of a name too long for the pane (BBS.titleWrapWidth). */
const TITLE_FONT: Partial<PIXI.ITextStyle> = {
    fontFamily: 'Geneva', fontSize: BBS.titleFontSize, fill: 0xffffff,
    letterSpacing: BBS.titleLetterSpacing,
    align: 'left', wordWrap: true, wordWrapWidth: BBS.titleWrapWidth,
};
const DESC_FONT: Partial<PIXI.ITextStyle> = {
    ...LIST_FONT, wordWrap: true, wordWrapWidth: BBS.descWrapWidth,
};

/**
 * The board's own strings, stock Nova's wording verbatim: STR# 2002
 * ("misc strings") index 358 is the header caption and index 352 the
 * empty-board message. Read from the table at show() time; these are the
 * fallbacks for a data set whose STR# 2002 is missing or too short.
 */
export const BBS_HEADER = 'The following missions are available here:';
export const BBS_NO_MISSIONS = 'There are no missions available here.';
export const BBS_STRING_TABLE = 'nova:2002';
export const BBS_HEADER_INDEX = 358;
export const BBS_NO_MISSIONS_INDEX = 352;

type Row =
    | { kind: 'offer', offer: MissionOffer }
    | { kind: 'active', active: ActiveMission }
    | { kind: 'header', label: string };


/**
 * The mission BBS (and its bar-flavored sibling): the original's
 * list/detail dialog on the 510x201 PICT 8505 frame. The left pane
 * lists the day's offers (availability evaluated against the player's
 * REAL control bits) with active missions below them; the right pane
 * shows the expanded offer text. Accept always reads "Accept": the
 * original's BBS never takes the mïsn's AcceptButton (only the offer
 * popup does; reference "Offer buttons fit their labels, 2026-11-28",
 * B1), and runs through the real NCB machinery. There
 * is no Refuse here — a listing the player doesn't want is simply not
 * accepted, and no Abort — aborting lives in the Mission Info dialog.
 *
 * The AvailRandom roll happens when the board opens (see
 * mission_offers.ts — player-local UI randomness).
 */
export class MissionBoard extends Menu<Entity> {
    /**
     * The landing's transaction (landed_transaction.ts), attached by the
     * Spaceport; a standalone show() opens one of its own. An accept edits
     * the landing's one working copy — the cargo the trade center just
     * filled, the credits the bar just spent — under this visit's
     * savepoint, released at Leave.
     */
    transaction?: LandedTransaction;
    private visit?: Savepoint;
    private ownsTransaction = false;
    private get session(): MissionSession | undefined {
        return this.transaction?.session;
    }
    private offers: MissionOffer[] = [];
    /**
     * The accept dialogs (acceptPages: the briefing, then the load-cargo
     * text) of the accept that emptied the board and closed it (see
     * accept): the Spaceport puts them up once the board is down
     * ({@link takeClosingBriefing}).
     */
    private closingBriefing: AcceptPage[] = [];
    /**
     * The accept dialogs of an accept that leaves the board open go up
     * over it, as popups: the description pane shows only a listing's own
     * text (dësc 4000 + id - 128), never a briefing (Matthew 2026-11-28:
     * Charter Flight's boarding text "is supposed to be a pop-up when I
     * accept the mission in the bbs").
     */
    private popup: OfferPopup;
    /** Holds the board's keys between two consecutive popups. */
    private popupBlocker: MenuControls;
    /** Bumped by every close (done), so a popup sequence that outlives
     * its board does not take the board's keys back. */
    private popupGeneration = 0;
    /** <PN>/<PSN>-style identity values for this docked visit. */
    private identity: PlayerIdentitySubs = {};
    private rows: Row[] = [];
    private selectedIndex = 0;
    private rowTexts: PIXI.Text[] = [];
    /** Full-width transparent click targets, one per selectable row. */
    private rowHits: PIXI.Container[] = [];
    private listContainer = new PIXI.Container();
    /** The first row the list shows (it scrolls by whole rows). */
    private listTop = 0;
    /** The list's scroll bar, drawn only while the rows overflow the pane
     * and the "Mission list scroll bar" enhancement is on. */
    private scrollBar = new ListScrollBar(BBS.list, ROW_HEIGHT);
    private listWheel = new ListWheelStepper(ROW_HEIGHT);
    private highlight = new PIXI.Graphics();
    private buttons: {
        accept: Button, done: Button,
    };

    private text = {
        /** The strip caption ("The following missions are available
         * here:"), not the dialog's own name. */
        header: new PIXI.Text('', STRIP_FONT),
        date: new PIXI.Text('', DATE_FONT),
        /** The selected listing's name, in the upper right pane. */
        title: new PIXI.Text('', TITLE_FONT),
        description: new PIXI.Text('', DESC_FONT),
        status: new PIXI.Text('', LIST_FONT),
    };
    /** The header caption / empty-board message, read from STR# 2002. */
    private strings = {
        header: BBS_HEADER,
        noMissions: BBS_NO_MISSIONS,
    };

    constructor(displayAssets: DisplayAssetDataInterface,
        simulationData: SimulationGameDataInterface,
        controlEvents: Observable<ControlEvent>,
        private universe: MissionUniverse,
        private planetId: string,
        /** LOCATION_MISSION_COMPUTER or LOCATION_BAR. */
        private location: number,
        background: string,
        title: string,
        /**
         * Opens the starmap over the board (the 'm' key), marking the
         * selected listing's destinations in green
         * (mission_bbs/notes.txt). Optional: without it, 'm' does nothing.
         */
        private openStarmap?: (options?: OpenStarmapOptions)
            => Promise<unknown>) {
        super(displayAssets, simulationData, background, controlEvents,
            /* modal */ true);
        this.container.name = `MissionBoard-${title}`;

        // No Refuse on the BBS: an uninteresting listing is simply not
        // accepted. (Bar mission POPUPS keep their accept/refuse
        // choice — that's a different surface; see bar.ts.) No Abort
        // either — the original's row is just Accept / Leave, adjacent
        // and right-of-center (mission_bbs/earth_mission_bbs.png:
        // Accept pill at x975, Leave at x1078); aborting lives in the
        // Mission Info dialog ('i').
        this.buttons = {
            accept: new Button(displayAssets, ButtonLabel.Accept,
                BBS.button.width,
                { x: BBS.button.accept, y: BBS.button.y }),
            done: new Button(displayAssets, ButtonLabel.Leave, BBS.button.width,
                { x: BBS.button.leave, y: BBS.button.y }),
        };
        this.buttons.accept.click.subscribe(this.accept.bind(this));
        this.buttons.done.click.subscribe(this.done.bind(this));
        this.addButtons(this.buttons);

        this.text.header.position.set(BBS.headerText.x, BBS.headerText.y);
        this.text.date.position.set(BBS.dateLeft, BBS.headerText.y);
        this.text.title.position.set(BBS.titleText.x, BBS.titleText.y);
        this.listContainer.position.set(BBS.list.x, BBS.list.y);
        this.text.description.position.set(
            BBS.descText.x, BBS.descText.y);
        this.text.status.position.set(
            BBS.statusText.x, BBS.statusText.y);
        this.container.addChild(this.highlight, this.text.header,
            this.text.date, this.text.title, this.listContainer,
            this.scrollBar.graphics, this.text.description,
            this.text.status);
        this.popup = new OfferPopup(displayAssets, controlEvents);
        this.popupBlocker = new MenuControls(controlEvents);

        // The wheel over the list: the rows' hit targets (a list that
        // overflows fills the pane with them) bubble it to the list
        // container, which PIXI notifies only while it is interactive. An
        // interactive parent makes its children hit-testable too, so the
        // row captions are eventMode 'none' (refreshList): a caption would
        // otherwise take the click meant for its row's target. The wheel
        // scrolls the list only; the description pane never scrolls
        // (below).
        this.listContainer.eventMode = 'static';
        this.listContainer.on('wheel', (event: PIXI.FederatedWheelEvent) => {
            const native = event.nativeEvent as WheelEvent & {
                wheelDeltaY?: number };
            if (this.onListWheel({
                deltaX: event.deltaX, deltaY: event.deltaY,
                deltaMode: event.deltaMode, ctrlKey: event.ctrlKey,
                wheelDeltaY: typeof native?.wheelDeltaY === 'number'
                    ? native.wheelDeltaY : undefined,
                timeStamp: event.timeStamp,
            })) {
                event.stopPropagation();
            }
        });
        this.scrollBar.scrolled.subscribe(top => {
            this.listTop = top;
            this.refreshList();
        });

        // Clip the list, the name pane and the description to their panes.
        // The description NEVER scrolls, on purpose: the original clips an
        // overlong job text at its pane (seven lines and the top of an
        // eighth), with no arrows, and Down / PageDown / the wheel leave
        // it where it is (reference "Scrolling ... wave 12").
        const listMask = new PIXI.Graphics()
            .beginFill(0xffffff)
            .drawRect(BBS.list.x, BBS.list.y, BBS.list.width,
                BBS.list.height)
            .endFill();
        this.container.addChild(listMask);
        this.listContainer.mask = listMask;
        const titleMask = new PIXI.Graphics()
            .beginFill(0xffffff)
            .drawRect(BBS.titlePane.x, BBS.titlePane.y,
                BBS.titlePane.width, BBS.titlePane.height)
            .endFill();
        this.container.addChild(titleMask);
        this.text.title.mask = titleMask;
        const descMask = new PIXI.Graphics()
            .beginFill(0xffffff)
            .drawRect(BBS.desc.x, BBS.desc.y, BBS.desc.width,
                BBS.desc.height)
            .endFill();
        this.container.addChild(descMask);
        this.text.description.mask = descMask;
        // The accept popups render over the whole board.
        this.container.addChild(this.popup.container);

        this.controls.controls = {
            up: () => this.moveSelection(-1),
            down: () => this.moveSelection(1),
            accept: this.accept.bind(this),
            // The map over the BBS shows the selected listing's
            // destinations in green (the starmap binds its own controls
            // on top of the focus stack while open).
            map: () => void this.openMap(),
            depart: this.done.bind(this),
        };
        // Return presses Leave: the original closes the BBS on Return and
        // accepts nothing (wave-10 key notes).
        this.controls.defaultButton = this.done.bind(this);
    }

    /**
     * The green marks for the selected listing (selectedMissionMarks):
     * only a mïsn with Flags 0x0100 gets any (reference "Mission list ->
     * map (missionmap)"). Missions to systems the player hasn't explored
     * still get marks (mission_bbs/notes.txt).
     */
    private viewedMarks(): MissionMapMark[] {
        const row = this.rows[this.selectedIndex];
        const session = this.session;
        if (!row || row.kind === 'header' || !session) {
            return [];
        }
        const missionId = row.kind === 'offer'
            ? row.offer.data.id : row.active.id;
        const markable = row.kind === 'offer' ? row.offer : row.active;
        return selectedMissionMarks(missionId, markable,
            this.universe.getMission(missionId),
            planet => this.universe.systemIdOfPlanet(planet,
                session.state.bits));
    }

    private async openMap() {
        // Only while the board itself holds the keys: an accept's briefing
        // popup (showAcceptPopups) holds them until it is answered, and
        // the map must not open over it.
        if (!this.openStarmap || MenuControls.focused !== this.controls) {
            return;
        }
        // The docked entity is out of the display world, so the active
        // missions' orange marks ride along with the green viewed ones.
        //
        // LIVE (#324, Matthew's ruling 2026-11-27, "Show the live state"):
        // the map is filtered with the SAME working bits the marks were
        // resolved with — this session's, which an accept in this visit
        // has already moved — and its Legal Status and red dots read the
        // same working records. The held hull is only written when the
        // BBS closes, so it would still show the galaxy of before the
        // accept, and a mark resolved to a stacked copy the old bits
        // hide would be dropped. (The original keeps the map stale until
        // the next landing or jump, reference "#324 mission BBS after an
        // accept, wave 21"; NovaJS deliberately does not.) The plugin's
        // own docked lookup reads the same working copy when the landing
        // is attached to the docked handle; passing it here also covers
        // a board that opened a transaction of its own.
        const session = this.session;
        const active = session
            ? missionMapMarks(session.state.missions.values(),
                id => this.universe.getMission(id),
                planetId => this.universe.systemIdOfPlanet(planetId,
                    session.state.bits))
            : [];
        await this.openStarmap({
            viewedMarks: this.viewedMarks(),
            missionMarks: active,
            date: session
                ? dateFromDayNumber(session.currentDay) : undefined,
            playerBits: session?.state.bits,
            legalRecords: session?.state.records,
        });
    }

    override async show(input: Entity): Promise<Entity> {
        let session: MissionSession;
        try {
            if (!this.transaction) {
                this.transaction = await LandedTransaction.open(input,
                    this.simulationData, this.universe, this.planetId);
                this.ownsTransaction = true;
            } else {
                await this.transaction.refresh();
            }
            session = this.transaction.session;
            this.identity = await playerIdentitySubs(this.universe,
                session.shipId, undefined, session.state.ranks,
                session.target.components.get(PlayerNamesComponent));
        } catch (e) {
            // Data failed to load; don't wedge the spaceport.
            console.warn('Mission board failed to load:', e);
            return input;
        }
        await this.loadStrings();
        if (!this.alive) {
            return input; // Torn down while opening; nothing edited yet.
        }
        this.visit = this.transaction.savepoint('mission board');
        // Headless-harness hook, like window.novaHailDialog: the BBS checks
        // reach the open board's rows (a long list without a port that
        // happens to roll one).
        if (typeof window !== 'undefined') {
            window.novaMissionBoard = this;
        }
        this.closingBriefing = [];
        // The system visit's rolls (mission_offers.ts OfferRolls): closing
        // and reopening the board does not reroll a 10% mission. The
        // listings are the system VISIT's, rolled at the touch-down
        // (landingOffers, #324): a reopen or a re-landing lists what is
        // left of them and never a job an accept in this visit made
        // available — that one is listed after the next system entry, as
        // in the original.
        const rolls = this.transaction.offerRolls;
        // A listing with no offer text that cannot be refused is taken on
        // as the board opens, through the same accept a click runs (#319,
        // offerAutoAccepts), and never becomes a row; a refusable one is
        // listed with an empty description (R14, wave 40: the original
        // still asks it).
        const { accepted, remaining } = autoAcceptOffers(session,
            landingOffers(this.transaction.offerSets, session, this.universe,
                this.location, rolls), rolls);
        this.offers = remaining;
        this.buildRows();
        this.selectedIndex = this.rows.findIndex(
            row => row.kind !== 'header');
        this.listTop = 0;
        this.scrollSelectionIntoView();
        this.text.status.text = '';
        this.refreshHeader();
        this.refreshList();
        this.refreshDescription();
        // ...and its briefing, if it has one, goes up over the board as
        // it opens, as a clicked accept's would.
        const pages = accepted.flatMap(offer => this.acceptPagesFor(offer));
        const result = super.show(input);
        if (pages.length > 0) {
            void this.showAcceptPopups(pages);
        }
        return result;
    }

    /**
     * An accepted offer's dialogs (acceptPages), expanded against the
     * now-active mission: the briefing is where <SN> lives (the special
     * ship name is only picked at accept), so a pre-accept table would
     * show the unresolved fallback.
     */
    private acceptPagesFor(offer: MissionOffer): AcceptPage[] {
        const active = this.session!.state.missions.get(offer.data.id);
        const subs = this.substitutionsFor(offer, active);
        const ctx = this.descContext();
        return expandAcceptPages(acceptPages(offer.data, active !== undefined),
            text => expandMissionText(text, subs, ctx));
    }

    /**
     * Puts an accept's dialogs up over the open board, one at a time, with
     * the board's keys held until the last is answered.
     */
    private async showAcceptPopups(pages: readonly AcceptPage[]) {
        const generation = this.popupGeneration;
        this.controls.unbind();
        this.popupBlocker.bind();
        try {
            await showAcceptPages(this.popup, pages);
        } finally {
            this.popupBlocker.unbind();
            if (generation === this.popupGeneration
                && this.container.visible) {
                this.controls.bind();
            }
        }
    }

    /**
     * Reads the board's two fixed strings out of STR# 2002, keeping the
     * constants above as the fallback (the hire dialog's pattern).
     */
    private async loadStrings() {
        try {
            const table = await this.displayAssets.data.StringTable
                .get(BBS_STRING_TABLE);
            const header = table.strings[BBS_HEADER_INDEX];
            const empty = table.strings[BBS_NO_MISSIONS_INDEX];
            if (header?.trim()) {
                this.strings.header = header;
            }
            if (empty?.trim()) {
                this.strings.noMissions = empty;
            }
        } catch {
            // Keep the built-in wording.
        }
    }

    /** Rebuilds the row list from the frozen offers + active missions. */
    private buildRows() {
        const session = this.session!;
        // An offer may have become active (accepted) meanwhile — or no
        // longer be one the player qualifies for: an accept's OnAccept
        // can falsify another listing's AvailBits (two mutually exclusive
        // jobs), and the working copy is what decides (stillOffered).
        this.offers = this.offers.filter(
            offer => stillOffered(session, offer));
        this.rows = this.offers.map(
            offer => ({ kind: 'offer', offer } as Row));
        // Active missions are NOT listed here (Matthew, 2026-08-14): the
        // original's BBS shows only what's on offer; already-accepted
        // missions live in the mission-info dialog ('i'). The 'active'
        // row kind stays supported for that dialog's shared row plumbing.
        if (this.rows.length === 0) {
            this.rows.push({ kind: 'header',
                label: this.strings.noMissions });
        }
    }

    /**
     * The header strip: a fixed caption on the left and the date on the
     * right. The original shows NO credit balance here — the strip on
     * earth_mission_bbs.png carries only "Nov. 18th, 1177 NC" — and the
     * date is in the map's galactic-calendar shape, not calendar.ts's.
     */
    private refreshHeader() {
        const session = this.session!;
        this.text.header.text = this.strings.header;
        this.text.date.text =
            formatMapDate(dateFromDayNumber(session.currentDay));
    }

    /**
     * A row's caption — the mission's name with the same <DST>-style
     * wildcards the descriptions carry. Shared by the list and the
     * upper right pane, which shows the selected row's caption verbatim.
     */
    private rowLabel(row: Row): string {
        if (row.kind === 'header') {
            return row.label;
        }
        if (row.kind === 'offer') {
            return expandMissionText(
                missionDisplayName(row.offer.data.name),
                this.substitutionsFor(row.offer), this.descContext());
        }
        const offer = activeAsOffer(this.universe, row.active);
        return offer
            ? expandMissionText(missionDisplayName(offer.data.name),
                this.substitutionsFor(offer, row.active),
                this.descContext())
            : row.active.id;
    }

    private refreshList() {
        for (const text of this.rowTexts) {
            this.listContainer.removeChild(text);
            text.destroy();
        }
        this.rowTexts = [];
        for (const hit of this.rowHits) {
            this.listContainer.removeChild(hit);
            hit.destroy();
        }
        this.rowHits = [];
        this.highlight.clear();

        // The rows from listTop: the keys scroll the selection into view
        // (moveSelection); the bar and the wheel scroll the list alone.
        const start = this.listTop = clampListTop(this.listTop,
            this.rows.length, BBS.list.rows);
        this.scrollBar.update(start, this.rows.length, BBS.list.rows,
            this.scrollBarEnabled);
        // While the bar shows, the selection bar and the rows' hit targets
        // stop short of it (a 2px gap), so a press on the bar never
        // selects the row beside it.
        const rowWidth = this.scrollBar.shown
            ? BBS.list.width - SCROLL_BAR_GUTTER : BBS.list.width;
        const visible = this.rows.slice(start, start + BBS.list.rows);
        visible.forEach((row, i) => {
            const index = start + i;
            const label = this.rowLabel(row);
            let style: Partial<PIXI.ITextStyle> = LIST_FONT;
            if (row.kind === 'offer' && !row.offer.acceptable) {
                style = LIST_FONT_DIM;
            } else if (row.kind === 'header') {
                style = LIST_FONT_HEADER;
            }
            if (index === this.selectedIndex && row.kind !== 'header') {
                // The original's full-width selection bar (short of the
                // scroll bar while that shows).
                this.highlight.beginFill(SELECTION_COLOR)
                    .drawRect(BBS.list.x, listRowY(BBS.list.y, i),
                        rowWidth, ROW_HEIGHT)
                    .endFill();
            }
            if (row.kind !== 'header') {
                // A full-width transparent hit target so the whole row —
                // everywhere the selection bar renders, not just the text —
                // is clickable. Matches the highlight's bounds in
                // listContainer-local coordinates.
                const hit = new PIXI.Container();
                hit.interactive = true;
                hit.cursor = 'pointer';
                hit.hitArea = new PIXI.Rectangle(
                    0, i * ROW_HEIGHT, rowWidth, ROW_HEIGHT);
                hit.on('pointerdown', () => {
                    this.selectedIndex = index;
                    this.refreshList();
                    this.refreshDescription();
                });
                this.listContainer.addChild(hit);
                this.rowHits.push(hit);
            }
            const text = new PIXI.Text(label, style);
            // Never a hit target: clicks go to the row's target above.
            text.eventMode = 'none';
            text.position.set(BBS.listTextX,
                i * ROW_HEIGHT + ROW_TEXT_DY);
            this.listContainer.addChild(text);
            this.rowTexts.push(text);
        });
    }

    private selectedRow(): Row | undefined {
        return this.rows[this.selectedIndex];
    }

    private moveSelection(delta: number) {
        if (this.rows.length === 0) {
            return;
        }
        // Wraps at either end, skipping the section headers.
        const index = wrapToSelectable(this.selectedIndex, delta,
            this.rows.length, i => this.rows[i]?.kind !== 'header');
        if (this.rows[index]?.kind !== 'header') {
            this.selectedIndex = index;
        }
        this.scrollSelectionIntoView();
        this.refreshList();
        this.refreshDescription();
    }

    /** The "Mission list scroll bar" NovaJS Enhancement: the bar and the
     * wheel over the list. Off, the list moves only with the selection. */
    private get scrollBarEnabled(): boolean {
        return enhancementEnabled('enhBbsScrollBar');
    }

    /** Scrolls the list just far enough to show the selected row. */
    private scrollSelectionIntoView() {
        if (this.selectedIndex >= 0) {
            this.listTop = scrollRowIntoView(this.listTop,
                this.selectedIndex, this.rows.length, BBS.list.rows);
        }
    }

    /**
     * One wheel event over the list: whole rows, three a notch, when the
     * rows overflow and the enhancement is on. The selection stays where
     * it is (it may scroll out of sight, as in a Mac list). True when the
     * list claims the event. Public for the specs.
     */
    onListWheel(sample: Parameters<ListWheelStepper['rows']>[0]): boolean {
        if (!this.scrollBarEnabled || this.rows.length <= BBS.list.rows) {
            return false;
        }
        const rows = this.listWheel.rows(sample);
        if (rows === 0) {
            return true;
        }
        const top = clampListTop(this.listTop + rows, this.rows.length,
            BBS.list.rows);
        if (top !== this.listTop) {
            this.listTop = top;
            this.refreshList();
        }
        return true;
    }

    private substitutionsFor(offer: MissionOffer,
        active?: ActiveMission) {
        return {
            ...offerSubstitutions(this.universe, this.session!.currentDay,
                offer, this.session!.state.bits, active),
            ...this.identity,
        };
    }

    /** The real NCB context this board's dësc text renders against. */
    private descContext() {
        return makeDescTextContext(this.session!.state.bits, playerGender());
    }

    /**
     * The right side: the selected listing's NAME in the upper pane's
     * large type (the original repeats the list caption there — see
     * mission_bbs/un_shipping_mission.png) and its expanded text below.
     * There is no pay/deadline line: the original's offer text carries
     * both in prose.
     */
    private refreshDescription() {
        const row = this.selectedRow();
        if (!row || row.kind === 'header') {
            this.text.title.text = '';
            this.text.description.text = '';
            this.buttons.accept.state = 'grey';
            return;
        }
        this.text.title.text = this.rowLabel(row);
        if (row.kind === 'offer') {
            const { offer } = row;
            const subs = this.substitutionsFor(offer);
            const text = expandMissionText(offer.data.offerText, subs,
                this.descContext());
            const extra = offer.acceptable ? '' : `\n\n[${offer.reason}]`;
            this.text.description.text = text + extra;
            this.buttons.accept.state =
                offer.acceptable ? 'normal' : 'grey';
        } else {
            const offer = activeAsOffer(this.universe, row.active);
            if (!offer) {
                this.text.description.text = row.active.id;
                return;
            }
            const mission = offer.data;
            const brief = mission.quickBrief || mission.briefText
                || mission.offerText;
            this.text.description.text = expandMissionText(brief,
                this.substitutionsFor(offer, row.active), this.descContext())
                + (mission.canAbort ? '' : '\n\n[This mission cannot be aborted.]');
            this.buttons.accept.state = 'grey';
        }
    }

    private accept() {
        const row = this.selectedRow();
        if (!row || row.kind !== 'offer' || !this.session) {
            return;
        }
        if (!row.offer.acceptable) {
            this.text.status.text = row.offer.reason ?? 'Cannot accept.';
            return;
        }
        // The offer's acceptable flag was frozen at board-open; the accept
        // re-checks cargo fit + the mission cap against current state and
        // may still refuse (e.g. another accepted mission filled the hold).
        const result = acceptOffer(this.session.machinery, row.offer,
            this.session.outfits);
        if (!result.accepted) {
            this.text.status.text = result.reason;
            return;
        }
        // Built AFTER the accept, against the now-active mission.
        const pages = this.acceptPagesFor(row.offer);
        const subs = this.substitutionsFor(row.offer,
            this.session.state.missions.get(row.offer.data.id));
        const ctx = this.descContext();
        // Mission names carry the same <DST>-style wildcards as the
        // descriptions; expand them in the status line too.
        this.text.status.text = `Accepted: ${expandMissionText(
            missionDisplayName(row.offer.data.name), subs, ctx)}.`;
        this.buildRows();
        // So does an accept whose OnAccept ran a `Qxxx`: the player leaves
        // the stellar after the briefing (landed_departure.ts; ARPIA's
        // OnAccept Q25089 missions, stock nova:469 / 735).
        if (this.offers.length === 0 || this.session.departure.leave) {
            // An accept that leaves nothing listed closes the board at once
            // (reference "#324 mission BBS after an accept, wave 21",
            // finding 3, and wave 10's one-job board); one that leaves a
            // listing keeps it open on the rest. The briefing goes up as a
            // popup after the board (takeClosingBriefing).
            this.closingBriefing = pages;
            this.done();
            return;
        }
        this.selectedIndex = Math.min(this.selectedIndex,
            this.rows.length - 1);
        this.scrollSelectionIntoView();
        this.refreshHeader();
        this.refreshList();
        this.refreshDescription();
        // One that leaves the board open puts them up over it; the pane
        // goes on showing the next listing's own text.
        if (pages.length > 0) {
            void this.showAcceptPopups(pages);
        }
    }

    /**
     * The accept dialogs of the accept that closed the board (an accept
     * that emptied it), once: the Spaceport shows them as popups after
     * the board's show() resolves. Empty when the board was left.
     */
    takeClosingBriefing(): AcceptPage[] {
        const briefing = this.closingBriefing;
        this.closingBriefing = [];
        return briefing;
    }

    /** Leave: the visit's accepts become the landing's (the release
     * writes the entity when this was the outermost visit). */
    protected override done() {
        // A popup still up over a board closed from outside (dismiss):
        // its sequence ends, and does not take the keys back.
        this.popupGeneration++;
        this.popup.withdraw();
        if (this.transaction && this.visit) {
            this.transaction.release(this.visit);
        }
        if (this.transaction) {
            // Done hands back the hull the player is in NOW: an accepted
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
