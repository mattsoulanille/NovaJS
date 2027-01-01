import { AnimationImage } from 'novadatainterface/animation';
import * as PIXI from 'pixi.js';
import { firstValueFrom, Observable, Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SpriteSheetSprite } from '../display/sprite_sheet_sprite.js';
import { enhancementEnabled } from '../enhancements.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { EscortDeal } from '../nova_plugin/player/index.js';
import {
    CANT_AFFORD_FALLBACK, STELLAR_BRIBE_DECLINED_FALLBACK,
} from '../nova_plugin/reputation/index.js';
import type { PlayerHailMessage } from '../nova_plugin/encounters/index.js';
import { Button } from './button.js';
import { ButtonLabel, ButtonLabelIndex } from './button_labels.js';
import { destroyChildren } from './destroy_children.js';
import {
    buttonRowY, commButtonSlots, COMM_BUTTON_FONT, COMM_ESCORT, COMM_HAGGLE,
    COMM_LINE_HEIGHT,
    COMM_PLANET, COMM_SHIP, CommFrameLayout, commWrapWidth,
    escortButtonSlots, fitImage,
    frameOrigin, Rect, stellarSpriteOrigin,
} from './hail_layout.js';
import { CaptionButton, MenuControls } from './menu_controls.js';

/**
 * ============================================================================
 * The communications (hail) dialog — client-side rendering
 * ============================================================================
 *
 * A modal overlay opened by the 'hail' key while in flight, on the same
 * MenuControls focus stack as the starmap / mission-info dialogs. It renders
 * one of the comms backgrounds (PICT 8511 ships, 8512 planets, 8513 escorts,
 * 8514 haggle/beg-for-mercy) with the target's image and greeting/response
 * text, plus context-appropriate buttons.
 *
 * This class is presentation only: what to show and which buttons to offer is
 * decided by hail_dialog_plugin (from the pure logic in nova_plugin/reputation/hail.ts),
 * and every button that has a SIMULATION effect calls back into the plugin,
 * which routes it through the deterministic input path (bridge.hail /
 * escort-command control events). The dialog never mutates the sim directly.
 *
 * The ESCORT comm dialog (PICT 8513) MANAGES one of the player's own escorts
 * — it does NOT issue fleet commands (Attack / Defend / Formation / ...);
 * commanding escorts is the keyboard escort-controls' job. Per the reference
 * screenshots (hail/hail_escort.png, hail/hail_captured_escort.png) the button
 * column is four fixed rows, top to bottom: Upgrade Escort, Sell Escort,
 * Release, Close Channel — with the ones that do not apply GREYED in place
 * (Sell Escort for a HIRED escort, whose ship the player never owned). All
 * three functions are live: they price themselves off the escort's current
 * ship class (spaceport/escort_fees.ts) and dispatch through the deterministic
 * input path (nova_plugin/escorts/escort_action.ts).
 *
 * UPGRADE AND SELL ARE TOGGLES, not deals struck on the spot: they QUEUE the
 * deal — settled as the player next LEAVES a spaceport (ruling #249;
 * spaceport/escort_deals.ts) — the channel stays open, and the pressed
 * button becomes its "Cancel ..." twin (hail/hail_escort_upgrading.png,
 * hail/sell_captured_escort.png). The two are MUTUALLY EXCLUSIVE: queueing
 * one un-queues the other, so at most one deal stands per escort. The
 * readout's price line for the queued side is replaced by the original's
 * own dim status line — "Will be upgraded at next shipyard" / "Will be sold
 * off at next shipyard" (STR# 2002 291/294, the game's own wording, kept
 * although the settlement no longer waits for a shipyard). Only Release
 * happens over the channel, and only Release closes it.
 *
 * Its keys (Matthew 2026-11-28, from the original): `u` presses the top row
 * (Upgrade Escort / Cancel Upgrade), `r` Release, Return Close Channel;
 * Sell Escort's key is unmeasured, so it has none.
 */

/** Comms-dialog background PICT ids (see novajs-spaceport-ui memory map). */
export const HAIL_PICT_SHIP = 'nova:8511';
export const HAIL_PICT_PLANET = 'nova:8512';
export const HAIL_PICT_ESCORT = 'nova:8513';
export const HAIL_PICT_HAGGLE = 'nova:8514';

/** Interface beeps (snd resources) for the comm dialog: open, close, and a
 * generic button press. Local client UI sounds — routed through the display
 * audio path via the playSound callback, never the simulation. */
export const HAIL_SND_OPEN = 'nova:154';
export const HAIL_SND_CLOSE = 'nova:152';
export const HAIL_SND_BUTTON = 'nova:151';

/** What the plugin tells the dialog to display. Pure data, no world refs. */
export interface HailContext {
    /** Which comms background / layout to use. */
    variant: 'ship' | 'planet' | 'escort';
    /** Header line: govt comm name, person name, or planet name. */
    heading: string;
    /** A fully-qualified PICT global id for the target image (e.g. a ship's
     * 'nova:3001' pict, a pers hailPict which the parser already emits as
     * 'nova:4001', or a planet pict), or null for no image. Already prefixed —
     * the caller must NOT add another 'nova:'. */
    image: string | null;
    /**
     * A hailed STELLAR's own sprite (its PlanetData animation's base
     * image), drawn in place of {@link image}: frame 0, 1:1, centred on the
     * planet comm's starfield (hail_layout's stellarSpriteOrigin) — what
     * hail/hail_planet.png shows for Earth. Planet variant only.
     */
    stellarSprite?: AnimationImage;
    /**
     * Body: what the hailed party says as the channel OPENS — the
     * channel-open line for a ship or planet, the hostile group's line for a
     * hostile ship, or the escort status text. NOT the greeting: that is
     * {@link greeting}, which the Greetings button produces.
     */
    body: string;
    /**
     * What the Greetings button answers with (hail/greetings.png), when the
     * hailed party has a greeting to give. Absent for a hostile ship or a
     * non-talkative government, whose Greetings press simply restores the
     * line the channel opened with.
     */
    greeting?: string;
    /** Request-assistance offer (fuel/repair), when eligible. */
    assist?: { free: boolean };
    /**
     * A bribe offer. Against a hostile SHIP this is the beg-for-mercy price
     * (they let you go); at a STELLAR that is refusing you landing clearance
     * it is the price of being let in (`purpose: 'landing'`); from a ship of
     * an UNFRIENDLY GOVERNMENT that takes bribes it is the price of its help
     * (`purpose: 'assist'`, ruling #297: "They just refuse to help you or
     * make you pay"), reached through Request Assistance rather than Beg For
     * Mercy. The purpose is the only thing that changes about the haggle
     * page ({@link haggleText}).
     */
    bribe?: {
        amount: number, canAfford: boolean,
        /**
         * 'fuel': a NEUTRAL ship selling a fuelless pilot one jump of fuel
         * (reference H1 wave 16), reached through Request Assistance like
         * 'assist', and haggled with Lower Price / Accept Price.
         */
        purpose?: 'mercy' | 'landing' | 'assist' | 'fuel',
        /**
         * What the hailed SHIP says once the demand is paid (STR# 3000
         * 135-139, "Okay, I'll leave you alone."; 145-149, "Okay, I'm on my
         * way." for help). Present on a SHIP's offer only: paying a PORT
         * closes the channel instead, since the clearance it just sold has
         * to be re-derived by a fresh hail.
         */
        accepted?: string,
        /**
         * What the ship says as it names its price (STR# 3000 140-144, "All
         * right, I'll give you some help, but it'll cost you."), shown in
         * the comm's well behind the haggle popup (hail/beg_mercy.png).
         * Help offers, and a ship's mercy price, where it is the ship's
         * mood line (reference "R7 bribe price, wave 22"); a planet's
         * bribe, where it is the port's STR# 3002 40-44 line ("We'll let
         * you slip by the security barrier if you pay us.", K5, wave 39).
         */
        offer?: string,
        /**
         * The popup's demand line as the ship words it ("Pay me 1,000
         * credits.", STR# 2002 186 + 32; a planet's "Pay us", 187). Fuel
         * offers, and a ship's or planet's bribe.
         */
        demand?: string,
        /**
         * What the ship says when Lower Price withdraws its offer ("If
         * that's the way you feel, then you can sit here forever.", STR#
         * 3000 155-159; a hostile ship's mercy price, "Ha ha ha! This will
         * be your last mistake!", 150-154, one per hail, reference "R7 a
         * provoked freighter's Lower Price, wave 32"), or a planet ("No deal,
         * cheapskate.", STR# 3002 30-34; reference "R7 planet bribe, wave
         * 28"). Fuel offers, a ship's mercy price and a planet's bribe.
         */
        withdrawn?: string,
        /**
         * What a PLANET answers every later Offer Bribe with once Lower
         * Price has made it withdraw ("You wish." / ... / "Stop being an
         * insulting little ferret.", STR# 3002 45-49; reference "R7 planet
         * bribe, wave 28"). A planet's bribe only.
         */
        refused?: string,
        /**
         * What the ship says to Accept Price or Lower Price on a price the
         * pilot cannot pay ("You can't fool me - you can't afford it.",
         * STR# 3000 60-64; reference "P1 / H1 wave 18"). Fuel offers only.
         */
        cantAfford?: string,
    };
    /**
     * Beg For Mercy offered to an IFF-hostile ship that will NOT be bought
     * (its govt takes no bribes): the line it answers the plea with (STR#
     * 3000 95-99, "In your dreams, pal."). The plea stays on the main page
     * and dispatches nothing — there is no deal to strike. Never set beside
     * `bribe`, which is the plea a ship answers with a price. A PLANET's
     * Offer Bribe uses it the same way when the port turns the bribe down
     * flat (hail.ts's planetBribeRefused: "Yeah, right.", STR# 3002 45-49,
     * reference "R7 bribe price above 1M, wave 27"), for the rest of
     * the system visit once Lower Price has made it withdraw (reference
     * "R7 planet bribe withdrawal, wave 29"), and ALWAYS at a refusing port
     * whose govt takes no bribes ("We don't take kindly to insults.":
     * reference "Refusing stellar hails, hostilehail").
     */
    mercyRefused?: string;
    /**
     * The hailed ship is ANOTHER PLAYER's own ship (ruling #332). The column
     * is the ordinary ship comm's — Greetings, then Request Assistance, or
     * Beg For Mercy when that ship is IFF-hostile — but a press does nothing
     * to their ship: it sends the button to the bottom-left status line on
     * their screen ({@link HailCallbacks.messagePlayer}) and the well says
     * it went.
     */
    playerChannel?: { hostile: boolean };
    /** Escort-management dialog (escort variant only): what this escort
     * costs, what it is worth, and which functions are on offer. */
    escort?: EscortManagement;
    /**
     * A STELLAR's tribute row (#353; planet variant only): 'demand' draws
     * a live Demand Tribute in the middle row, 'release' (a stellar the
     * pilot has dominated) draws Release there. Absent: Demand Tribute
     * greyed.
     */
    tribute?: { kind: 'demand' | 'release' };
}

/**
 * What the comm dialog can do with one of the player's OWN escorts, and
 * what the readout says about it — everything the escort box needs, already
 * priced. Computed by hail_dialog_plugin from the escort's CURRENT ship
 * class through spaceport/escort_fees.ts, so the numbers shown here are
 * exactly the ones the simulation charges (nova_plugin/escorts/escort_action.ts
 * re-derives them from the same class).
 */
export interface EscortManagement {
    /**
     * How the escort came to be the player's (player_escort.ts). Picks the
     * readout's label — "Hired Escort:" on hail/hail_escort.png,
     * "Captured Escort:" on hail/hail_captured_escort.png — and decides
     * whether Sell Escort is live and whether a wage is shown.
     */
    provenance: 'hired' | 'captured';
    /**
     * The upgrade ON OFFER, absent when there is none — either the class
     * has no shïp UpgradeTo at all, or the target class's own Availability
     * test fails for the player (hail_dialog_plugin's escortUpgradeOffer;
     * Require is NOT a gate there, measured). Both cases read as
     * {@link CANNOT_UPGRADE_TEXT} in the readout, and grey the button.
     *
     * `toShip` is the target class's global id, carried so the press can
     * name it; the simulation verifies it against the escort's own class
     * before recording anything.
     */
    upgrade?: { toShip: string, cost: number, canAfford: boolean };
    /** What selling the hull pays. CAPTURED escorts only. */
    sell?: { value: number };
    /** The daily wage. HIRED escorts only — a captured hull draws none. */
    dailyFee?: number;
    /**
     * The deal QUEUED for the next departure — the kind of the escort's
     * PlayerEscort `deal` (player_escort.ts's EscortDeal), absent when
     * nothing is queued. ONE field rather than one flag per deal because
     * the two are exclusive (ruling #249): there is no "both" to draw.
     *
     *   'upgrade'  the upgrade row's price line becomes
     *              {@link UPGRADE_QUEUED_TEXT} and its button Cancel Upgrade;
     *   'sale'     the resale row's becomes {@link SALE_QUEUED_TEXT} and its
     *              button Cancel Sale.
     *
     * The WAGE is unaffected by an upgrade, deliberately: the escort is
     * still flying its old hull until the deal settles, so it still draws
     * its old hull's pay (escort_fees.ts prices everything off the CURRENT
     * class).
     */
    queuedDeal?: QueuedDealKind;
}

/** A queued deal as the comm box shows it: EscortDeal's kind, minus 'none'. */
export type QueuedDealKind = Exclude<EscortDeal['kind'], 'none'>;

/** The comm box's reading of an escort's queued deal. */
export function queuedDealKind(deal: EscortDeal): QueuedDealKind | undefined {
    return deal.kind === 'none' ? undefined : deal.kind;
}

/**
 * `escort` with its queued deal replaced — the box's mirror of
 * player_escort.ts's withEscortDeal. Queueing one deal replaces the other
 * (ruling #249); cancelling leaves the field ABSENT, the shape of a box
 * that never had a deal queued.
 */
function withQueuedDeal(escort: EscortManagement,
    deal: QueuedDealKind | undefined): EscortManagement {
    const { queuedDeal: _previous, ...rest } = escort;
    return deal === undefined ? rest : { ...rest, queuedDeal: deal };
}

/**
 * The original's own status lines for the escort box's readout, verbatim
 * from STR# 2002 ("misc strings") — verified against the real Nova data,
 * and each pinned by a spec against it:
 *
 *   291  "Will be upgraded at next shipyard"
 *   292  "Upgrade Cost:"
 *   293  "This ship class cannot be upgraded."
 *   294  "Will be sold off at next shipyard"
 *   295  "Sell Price:"
 *   296  "Pay:"
 *
 * (The table keeps them in exactly the readout's row order, which is one
 * more confirmation of the three-slot layout below.)
 */
export const UPGRADE_QUEUED_TEXT = 'Will be upgraded at next shipyard';
export const SALE_QUEUED_TEXT = 'Will be sold off at next shipyard';
export const CANNOT_UPGRADE_TEXT = 'This ship class cannot be upgraded.';

/**
 * The readout lines that are STATUS rather than label-and-figure, and are
 * drawn dim. See {@link COMM_DEFERRED_COLOR}.
 */
const DIM_READOUT_LINES: ReadonlySet<string> = new Set([
    UPGRADE_QUEUED_TEXT, SALE_QUEUED_TEXT, CANNOT_UPGRADE_TEXT,
]);

/**
 * The escort box's UPPER well: a fixed three-slot block, exactly as the
 * references lay it out —
 *
 *   1. the upgrade line    "Upgrade Cost: 50,000 credits"
 *   2. the resale line     "Sell Price:   11,000 credits"  (captured only)
 *   3. the daily wage      "Pay:  1,100 credits per day"   (hired only)
 *
 * That fixed order is what explains the BLANK LINE on hail/hail_escort.png:
 * the hired Terrapin's "Upgrade Cost" and "Pay" lines sit 30px apart (two
 * 15px rows) because slot 2, the resale line, is empty for a hire — while
 * hail/hail_captured_escort.png's "Upgrade Cost" and "Sell Price" are
 * adjacent because for a capture it is slot 3 that is empty. One layout,
 * two fillings; hail/hail_escort_upgrading.png and
 * hail/sell_captured_escort.png are the same two fillings again with one
 * price line replaced by its queued-deal status line.
 *
 * EACH OF THE FIRST TWO SLOTS HAS THREE STATES, in this order:
 *
 *   QUEUED   the deal is waiting for a shipyard: the original's own dim
 *            status line (UPGRADE_QUEUED_TEXT / SALE_QUEUED_TEXT) replaces
 *            the price, because the price is no longer the news.
 *   PRICED   the ordinary "Upgrade Cost:" / "Sell Price:" figure.
 *   NEITHER  slot 1 says CANNOT_UPGRADE_TEXT (the class is a dead end, or
 *            the player is not allowed the target hull); slot 2 is simply
 *            blank, since a HIRED escort has no sale to talk about.
 *
 * So slot 1 is never empty and slot 2 never carries a "cannot": the
 * original has a sentence for an unupgradeable class and nothing at all to
 * say about a hire it was never going to sell.
 *
 * Empty slots at the ENDS are trimmed; an empty slot BETWEEN two filled
 * ones is kept, because that gap is the thing the reference shows.
 *
 * Pure, so the wording is pinned by specs rather than by a screenshot.
 */
export function escortReadout(escort: EscortManagement): string {
    const rows = [
        escort.queuedDeal === 'upgrade' ? UPGRADE_QUEUED_TEXT
            : escort.upgrade
                ? `Upgrade Cost: ${escort.upgrade.cost.toLocaleString()}`
                + ` credits`
                : CANNOT_UPGRADE_TEXT,
        escort.queuedDeal === 'sale' ? SALE_QUEUED_TEXT
            : escort.sell
                ? `Sell Price: ${escort.sell.value.toLocaleString()} credits`
                : '',
        escort.dailyFee !== undefined
            ? `Pay: ${escort.dailyFee.toLocaleString()} credits per day`
            : '',
    ];
    while (rows.length > 0 && rows[0] === '') {
        rows.shift();
    }
    while (rows.length > 0 && rows[rows.length - 1] === '') {
        rows.pop();
    }
    return rows.join('\n');
}

/**
 * What a Request Assistance press got: the line the ship said, and whether
 * it is naming a PRICE — an unfriendly ship that takes bribes (ruling #297)
 * — in which case the press moves onto the haggle page instead of only
 * answering in the well. Nothing has been dispatched for a priced answer;
 * the haggle page's Pay does that.
 */
export interface AssistPressAnswer {
    answer: string;
    haggle: boolean;
    /**
     * The price named at the press, when it is only known then: a neutral
     * ship's fuel (reference H1 wave 16), which rises with every Lower
     * Price. Replaces the context's `bribe` on the haggle page.
     */
    offer?: HailContext['bribe'];
}

/** Callbacks the dialog fires. `requestAssistance`/`bribe` route to the
 * deterministic input path; `playSound` plays a local client UI beep through
 * the display audio path (no simulation involvement). */
export interface HailCallbacks {
    /**
     * Asks the hailed ship for aid, and returns WHAT IT SAID — an acceptance
     * ("All right, I'll help you."), a busy refusal ("I'm busy.") or a
     * pointless-request refusal ("You're not in any trouble."), all real lines
     * from the stock comm table. The simulation effect, if any, has already
     * been dispatched by the time this returns.
     *
     * The answer comes back from the one call rather than from a separate
     * "may I?" probe on purpose: probe-then-send would evaluate the ship's
     * state twice, and could dispatch a request the probe had just cleared.
     */
    requestAssistance(): AssistPressAnswer;
    bribe(): void;
    /**
     * Lower Price on a ship's fuel price (reference H1 wave 17), a planet's
     * bribe ("R7 planet bribe, wave 28") or a hostile ship's Beg For Mercy
     * price ("R7 a provoked freighter's Lower Price, wave 32"): routes to
     * the deterministic input path, and returns the COUNTER-offer (3/4 of
     * the price) when one is made, or nothing when the offer is withdrawn;
     * for a mercy price that is withdrawn, the offer the next plea on this
     * channel names (`next`, 1,000 more).
     */
    lowerPrice(): LowerPriceAnswer;
    /**
     * A press in a channel to another PLAYER's ship (#332): sends `message`
     * to their screen through the deterministic input path, and returns the
     * line this dialog shows for it having gone.
     */
    messagePlayer(message: PlayerHailMessage): string;
    /**
     * An escort-management press, already resolved to WHICH of the five
     * escort actions it is (see {@link escortPressAction} — the two deal
     * rows are toggles, so the same physical button queues or cancels
     * depending on what is pending). Routes to the deterministic input
     * path exactly as `bribe` does; the plugin turns it into an
     * `escortAction` SimulationInput and the simulation re-checks the
     * eligibility. Nothing comes back — a queue or a cancel is reflected
     * by the dialog's own page machine, and a release closes the channel.
     */
    escortAction(action: EscortPressAction): void;
    /**
     * Demand Tribute (`kind` 'demand') or Release ('release') at a stellar
     * (#353): routes to the deterministic input path, and returns what the
     * stellar answers and how the channel reads after it (see
     * {@link TributePressAnswer}). Optional so a dialog for ships alone
     * need not supply it; without it the row does nothing.
     */
    tribute?(kind: 'demand' | 'release'): TributePressAnswer;
    playSound(id: string): void;
}

/**
 * What a Demand Tribute or Release press got: the stellar's line (a laugh,
 * the fleet, its surrender, the release; STR# 3002), the identity block
 * after it (its "Status: Hostile" / "Status: Dominated" line) and which
 * the tribute row reads next ('release' once the stellar gave in).
 */
export interface TributePressAnswer {
    answer: string;
    heading: string;
    next: 'demand' | 'release';
}

/**
 * The escort actions a press can resolve to — the wire-side vocabulary of
 * nova_plugin/escorts/escort_action.ts, minus the record's target/toShip fields
 * (which the plugin fills in).
 */
export type EscortPressAction =
    'queueUpgrade' | 'cancelUpgrade' | 'queueSale' | 'cancelSale' | 'release';

/**
 * WHICH action a press on one of the escort column's three live rows means,
 * or undefined when that row is not offering anything.
 *
 * The upgrade and sale rows are TOGGLES — one button per deal, reading
 * "Upgrade Escort" or "Cancel Upgrade" depending on what is queued — so
 * this is the one place that decides queue-versus-cancel, shared by the
 * button captions, the dispatch, and {@link hailPress}. Splitting them
 * would let the caption say Cancel while the press queued.
 *
 * A row with nothing to offer (no upgrade on offer or an unaffordable one,
 * a hired escort's sale) yields undefined and dispatches nothing: the same
 * rule the assist and bribe slots follow, and the reason the dialog greys
 * those buttons rather than hiding them.
 */
export function escortPressAction(escort: EscortManagement,
    row: 'upgrade' | 'sell' | 'release'): EscortPressAction | undefined {
    switch (row) {
        case 'release':
            return 'release';
        case 'upgrade':
            if (escort.queuedDeal === 'upgrade') {
                return 'cancelUpgrade';
            }
            return escort.upgrade?.canAfford ? 'queueUpgrade' : undefined;
        case 'sell':
            if (escort.queuedDeal === 'sale') {
                return 'cancelSale';
            }
            return escort.sell ? 'queueSale' : undefined;
    }
}

/**
 * The comm dialogs' identity-block colours, sampled from the original-hardware
 * captures (1920x1080, frames blitted 1:1 — these are the game's own pixels):
 * on hail/hail_hostile.png the lower well's "Class:" / "Status:" labels are
 * 0x808080 grey, "Fed Destroyer" and "(Federation)" are white, and "Hostile"
 * is 0xdd0806 red. hail/hail.png and hail/hail_escort.png agree (a bare label
 * line such as "Hired Escort:" is grey, the name under it white).
 */
export const COMM_LABEL_COLOR = 0x808080;
export const COMM_VALUE_COLOR = 0xffffff;
export const COMM_HOSTILE_COLOR = 0xdd0806;
/**
 * A DOMINATED stellar's status value (#353; reference "Tribute (R18), wave
 * 38": "Status: Dominated (green)"). GUESS: the classic Mac palette's
 * green; the capture's exact pixel was not sampled.
 */
export const COMM_DOMINATED_COLOR = 0x1fb714;
/** STR# 2002 index 171, "Dominated" (the stellar status word). */
export const STELLAR_STATUS_DOMINATED_WORD = 'Dominated';
/**
 * A mission escort's status value: "Escort" (STR# 2002 index 167) in pure
 * green, 0x00ff00, sampled off the original's comm for a ShipBehav-1 /
 * ShipGoal-3 mission ship (reference "Reviving a disabled ally, wave 11",
 * `07-hail.png`: every "Escort" glyph pixel is 0,255,0).
 */
export const ESCORT_STATUS_WORD = 'Escort';
export const COMM_ESCORT_COLOR = 0x00ff00;
/**
 * A refusing stellar's "Forbidden" (STR# 2002 index 172) is ORANGE, not the
 * hostile red: 0xff6600, sampled off the original's P'ar Aed and Spacedock
 * VI comms beside a "Hostile" at 0xdd0806 (reference "Refusing stellar
 * hails, hostilehail"; K5, wave 39's Kit Port).
 */
export const COMM_FORBIDDEN_COLOR = 0xff6600;
/** STR# 2002 index 172, "Forbidden" (the stellar status word). */
export const STELLAR_STATUS_FORBIDDEN_WORD = 'Forbidden';

/**
 * The escort readout's QUEUED-DEAL lines are their own shade — 0xc0c0c0,
 * dimmer than a white value but lighter than a 0x808080 label. Measured
 * off the original-hardware captures the same way the three colours above
 * were: on hail/hail_escort_upgrading.png the "Will be upgraded at next
 * shipyard" glyphs are exactly 192,192,192 while the "Pay:" label beneath
 * them is 128,128,128 and its figure is 255,255,255;
 * hail/sell_captured_escort.png agrees for "Will be sold off at next
 * shipyard" against its live "Upgrade Cost:" line.
 *
 * {@link CANNOT_UPGRADE_TEXT} is drawn in it too. That one has no
 * reference capture — it is the same KIND of line (a whole-sentence
 * status where a price would be), and painting it white would make an
 * escort with no upgrade path shout louder than one with a price.
 */
export const COMM_DEFERRED_COLOR = 0xc0c0c0;

/**
 * Whether an identity line is a stellar's class caption: every STR# 1100
 * entry is one bracketed phrase ("[Earth/Luna System]", "[CC Station]").
 */
function isStellarTypeCaption(line: string): boolean {
    return line.length >= 2 && line.startsWith('[') && line.endsWith(']');
}

/** A stretch of identity text drawn in one colour. */
export interface CommTextRun {
    text: string;
    color: number;
}

/**
 * Splits an identity block (hail_dialog_plugin's shipIdentityBlock) into the
 * coloured runs the original draws, one array of runs per line:
 *
 *   "Class: Fed Destroyer" -> grey "Class: " + white "Fed Destroyer"
 *   "Status: Hostile"      -> grey "Status: " + RED "Hostile"
 *   "(Federation)"         -> white, whole
 *   "Hired Escort:"        -> grey, whole (a label with nothing after it)
 *   "[Earth/Luna System]"  -> grey, whole (a stellar's class caption)
 *   "Will be upgraded at
 *    next shipyard"        -> 0xc0c0c0, whole (a queued-deal status line)
 *
 * Pure and total, and it never alters the text: concatenating the runs back
 * together reproduces the block exactly. Only the Status line is coloured:
 * red, green for a dominated stellar's "Status: Dominated" (#353), pure
 * green for a mission escort's "Status: Escort".
 */
export function identityRuns(block: string): CommTextRun[][] {
    return block.split('\n').map(line => {
        // The escort readout's whole-sentence status lines are checked
        // FIRST: "This ship class cannot be upgraded." would otherwise be
        // split on nothing (it has no colon) and drawn white, and a
        // plug-in's wording could in principle contain one.
        if (DIM_READOUT_LINES.has(line)) {
            return [{ text: line, color: COMM_DEFERRED_COLOR }];
        }
        // A stellar's bracketed class caption (STR# 1100, PlanetData's
        // typeDescription) is grey WHOLE, colon or not:
        // hail/hail_planet.png's "[Earth/Luna System]" is 0x808080 under a
        // white "Earth".
        if (isStellarTypeCaption(line)) {
            return [{ text: line, color: COMM_LABEL_COLOR }];
        }
        const colon = line.indexOf(':');
        if (colon < 0) {
            return [{ text: line, color: COMM_VALUE_COLOR }];
        }
        // Keep the separating space with the LABEL, so the value run starts
        // at the first inked pixel of the value.
        const valueStart = /\S/.exec(line.slice(colon + 1));
        if (!valueStart) {
            // A bare label ("Hired Escort:", "Fighter:") — all dim.
            return [{ text: line, color: COMM_LABEL_COLOR }];
        }
        const split = colon + 1 + valueStart.index;
        const label = line.slice(0, split);
        const value = line.slice(split);
        const status = label.trimEnd() === 'Status:';
        return [
            { text: label, color: COMM_LABEL_COLOR },
            {
                text: value,
                color: !status ? COMM_VALUE_COLOR
                    : value === ESCORT_STATUS_WORD ? COMM_ESCORT_COLOR
                    : value === STELLAR_STATUS_DOMINATED_WORD
                        ? COMM_DOMINATED_COLOR
                        : value === STELLAR_STATUS_FORBIDDEN_WORD
                            ? COMM_FORBIDDEN_COLOR : COMM_HOSTILE_COLOR,
            },
        ];
    });
}

/**
 * The comm dialogs' body font. Geneva 9.4px with an explicit 15px leading:
 * the same bitmap face and size the mission popups use (popup_layout's
 * POPUP_FONT), set to the looser line pitch these frames show — see
 * COMM_LINE_HEIGHT. NOT bold and not two different sizes: the references'
 * response and identity text are the same face, and the only variation is
 * colour (dim grey labels, white values).
 */
const HEADING_FONT: Partial<PIXI.ITextStyle> = {
    fontFamily: 'Geneva', fontSize: 9.4, fill: 0xffffff, align: 'left',
    wordWrap: false, lineHeight: COMM_LINE_HEIGHT,
};
const BODY_FONT: Partial<PIXI.ITextStyle> = {
    fontFamily: 'Geneva', fontSize: 9.4, fill: 0xffffff, align: 'left',
    wordWrap: true, wordWrapWidth: 240, lineHeight: COMM_LINE_HEIGHT,
};

/** The frame layout for a context/phase (see hail_layout.ts). */
export function frameFor(phase: 'main' | 'haggle',
    variant: 'ship' | 'planet' | 'escort'): CommFrameLayout {
    if (phase === 'haggle') {
        return COMM_HAGGLE;
    }
    switch (variant) {
        case 'planet': return COMM_PLANET;
        case 'escort': return COMM_ESCORT;
        default: return COMM_SHIP;
    }
}

/**
 * WHICH MESSAGE a press in a channel to another player's ship sends (#332),
 * or undefined when the channel is not to a player. Greetings sends a
 * greeting; the offer slot sends what its caption says — Beg For Mercy to
 * an IFF-hostile player, Request Assistance otherwise.
 */
export function playerChannelMessage(context: HailContext | undefined,
    button: 'greetings' | 'offer'): PlayerHailMessage | undefined {
    const channel = context?.playerChannel;
    if (!channel) {
        return undefined;
    }
    if (button === 'greetings') {
        return 'greetings';
    }
    return channel.hostile ? 'mercy' : 'assistance';
}

/**
 * The haggle page's text (PICT 8514's response well): the demand ("Pay me
 * N credits.", or NovaJS's wording where the caller has none), and nothing
 * else. Pure, so it is pinned by specs rather than by a canvas.
 *
 * The ship's own words as it names the price — its mood line (STR# 3000
 * 115-124), its terms for help (140-144) — are NOT on the popup: they go in
 * the comm's well behind it (hailPress), as on hail/beg_mercy.png ("I'm in
 * a bad mood today, so it's going to cost extra." in the well, the popup
 * only "Pay me 20,000 credits."). The popup's well holds two lines above
 * Lower Price (hail_layout's responseLinesAboveButtons); a two-line mood
 * line above the demand pushed the price under the button.
 */
export function haggleText(bribe: HailContext['bribe']): string {
    if (!bribe) {
        return 'They refuse to negotiate.';
    }
    if (bribe.purpose === 'fuel') {
        // The original's own popup line (reference H1 wave 16).
        return bribe.demand
            ?? `Pay me ${bribe.amount.toLocaleString('en-US')} credits.`;
    }
    const what = bribe.purpose === 'landing' ? 'let you land'
        : bribe.purpose === 'assist' ? 'help you' : 'let you go';
    // A bribe's own words where the caller has them (reference "R7 bribe
    // price, wave 22": a ship's "Pay me N credits.", a planet's "Pay us N
    // credits."); the shortfall note is NovaJS's (no Pay button then).
    return (bribe.demand
        ?? `They demand ${bribe.amount.toLocaleString()} credits to `
        + `${what}.`) + (bribe.canAfford ? '' : ' You cannot afford it.');
}

/** What a Lower Price press came to (HailCallbacks.lowerPrice). */
export interface LowerPriceAnswer {
    /** The counter-offer now on the popup. */
    counter?: HailContext['bribe'];
    /** A withdrawn MERCY price: the offer Beg For Mercy names next. */
    next?: HailContext['bribe'];
}

/** The identity block's hostility line (hail_dialog_plugin's
 * shipIdentityBlock, hail/hail_hostile.png). */
export const HOSTILE_STATUS_LINE = 'Status: Hostile';

/**
 * The ship comm right after its Beg For Mercy price is PAID: reference "A
 * paid ship bribe (A8), wave 37" — "Thank you very much." in the well, the
 * identity block loses its "Status: Hostile" line and Beg For Mercy becomes
 * Request Assistance, in the open channel, at once. So: the ship's answer
 * in the well, the Status line dropped, the mercy offer (and any refusal)
 * gone, and the offer slot Request Assistance. The plugin then re-derives
 * the whole channel from the simulation once the bribe has reached it
 * (HailDialog.replaceContext), which brings the ship's own assistance
 * answers; until then a press is answered from the live state as always.
 */
export function boughtOffContext(context: HailContext,
    accepted: string): HailContext {
    const { bribe: _bribe, mercyRefused: _refused, ...rest } = context;
    return {
        ...rest,
        heading: context.heading.split('\n')
            .filter(line => line !== HOSTILE_STATUS_LINE).join('\n'),
        body: accepted,
        assist: context.assist ?? { free: false },
    };
}

/** Which page of the comm dialog is showing, and with what contents. */
export interface HailPage {
    phase: 'main' | 'haggle';
    context: HailContext;
}

/** A button press the page state machine understands. */
export type HailPress =
    /** The top button: ask for a hello. */
    | { kind: 'greetings' }
    /**
     * The offer slot for a non-hostile ship, carrying WHAT IT ANSWERED, and
     * whether that answer was a price (onto the haggle page).
     */
    | {
        kind: 'assist', answer: string, haggle?: boolean,
        offer?: HailContext['bribe'],
    }
    /** A message to another player went (#332): the well says so. */
    | { kind: 'sent', answer: string }
    /** The offer slot for a hostile ship / a shut port: onto the haggle page. */
    | { kind: 'beg' }
    /** Pay the demand (the haggle page). */
    | { kind: 'pay' }
    /** Back out of the haggle page. */
    | { kind: 'cancel' }
    /**
     * Lower Price on a fuel offer, a planet's bribe or a mercy price: the
     * party COUNTERS (`counter`, the new offer, the popup stays) or
     * withdraws it and says so in the well of the main page; a withdrawn
     * mercy price leaves `next` (1,000 more) for the next plea.
     */
    | {
        kind: 'lowerPrice', counter?: HailContext['bribe'],
        next?: HailContext['bribe'],
    }
    /**
     * Accept Price or Lower Price on a fuel price the pilot cannot pay:
     * the popup closes with "You can't fool me - you can't afford it." in
     * the well, nothing is dispatched, and it is not an ask.
     */
    | { kind: 'cantAfford' }
    /**
     * The escort box's three management rows. The first two TOGGLE a
     * queued deal and leave the channel open; only Release ends the
     * conversation (see the state machine below).
     */
    | { kind: 'upgradeEscort' }
    | { kind: 'sellEscort' }
    | { kind: 'releaseEscort' }
    /**
     * Demand Tribute / Release at a stellar (#353), carrying what the
     * stellar answered (TributePressAnswer).
     */
    | { kind: 'tribute', answer: TributePressAnswer };

/**
 * The escort context after a toggle press, with the readout re-rendered
 * from it — the two must move together, since the body IS the readout.
 */
function withEscort(context: HailContext,
    escort: EscortManagement): HailContext {
    return { ...context, escort, body: escortReadout(escort) };
}

/**
 * THE COMM DIALOG'S PAGE STATE MACHINE — pure, so the behaviour the
 * reference screenshots pin can be tested without a canvas (the same reason
 * button.ts's pressTransition is pure). {@link HailDialog} is then only the
 * drawing of whatever this returns; `'close'` means the channel shuts.
 *
 * `opening` is the context the channel opened with, which is what a Greetings
 * press restores for a party that has no greeting of its own.
 *
 * The rule the two nits come down to: A PRESS NEVER REMOVES ITS OWN BUTTON.
 * The offer slot is drawn from the context (hail_layout's commButtonSlots),
 * and no transition here clears `assist` or `bribe` — hail/hail.png,
 * hail/greetings.png and hail/request_assistance.png are the same three-row
 * column in every state, including after the ship has answered.
 */
export function hailPress(state: HailPage, press: HailPress,
    opening?: HailContext): HailPage | 'close' {
    const { phase, context } = state;
    switch (press.kind) {
        case 'greetings': {
            // The greeting the Greetings button exists for; a party with
            // none (a hostile ship, a silent govt) restores what the channel
            // opened with, which is what the button is good for after a
            // refusal has replaced the response text.
            const body = context.greeting ?? opening?.body ?? context.body;
            return body === context.body
                ? state : { phase, context: { ...context, body } };
        }
        case 'assist':
            if (!context.assist) {
                return state;
            }
            // A PRICE for help (an unfriendly ship that takes bribes): its
            // terms go in the well behind the haggle page, which offers to
            // pay or back out — the same page a priced mercy plea opens.
            if (press.haggle && context.bribe?.purpose === 'assist') {
                return { phase: 'haggle',
                    context: { ...context, body: press.answer } };
            }
            // A price named at the press (a neutral ship's fuel): the mood
            // line in the well, the price on the popup.
            if (press.haggle && press.offer) {
                return { phase: 'haggle',
                    context: { ...context, body: press.answer,
                        bribe: press.offer } };
            }
            // The answer goes in the well and THE OFFER STAYS — asking again
            // re-asks, and the answer is recomputed from live state.
            return { phase, context: { ...context, body: press.answer } };
        case 'beg':
            // A price for HELP is reached through Request Assistance only.
            // The ship's words as it names its price (its mood line) go in
            // the well behind the popup, which says only the demand
            // (hail/beg_mercy.png; see haggleText). A planet's Offer Bribe
            // puts its STR# 3002 40-44 line there the same way ("We'll let
            // you slip by the security barrier if you pay us.": K5, wave 39;
            // "R7 bribe price, wave 22").
            if (context.bribe && context.bribe.purpose !== 'assist') {
                const offer = context.bribe.offer;
                return { phase: 'haggle', context: offer === undefined
                    ? context : { ...context, body: offer } };
            }
            // A ship that will not be bought refuses the plea in the well
            // and THE BUTTON STAYS, like every other answer on this page.
            if (context.mercyRefused !== undefined) {
                return context.body === context.mercyRefused ? state
                    : { phase, context: { ...context,
                        body: context.mercyRefused } };
            }
            return state;
        case 'sent':
            return context.playerChannel
                ? { phase, context: { ...context, body: press.answer } }
                : state;
        case 'cancel':
            return { phase: 'main', context };
        case 'lowerPrice': {
            const purpose = context.bribe?.purpose;
            if (phase !== 'haggle' || !context.bribe
                || (purpose !== 'fuel' && purpose !== 'landing'
                    && purpose !== 'mercy')) {
                return state;
            }
            // A COUNTER (reference H1 wave 17: 4,000 -> 3,000; a planet's
            // 10,000 -> 7,500, "R7 bribe price, wave 22"; a mercy price's
            // 22,000 -> 16,500, "R7 a provoked freighter's Lower Price,
            // wave 32"): the popup stays with the new price on it, the
            // mood line in the well. GUESS: the well keeps the mood line
            // (the captures read the popup).
            if (press.counter && press.counter.purpose === purpose) {
                return { phase: 'haggle',
                    context: { ...context, bribe: press.counter } };
            }
            // A hostile ship's MERCY price withdrawn ("Ha ha ha! This will
            // be your last mistake!", reference "R7 a provoked freighter's
            // Lower Price, wave 32"): back to the main page with the line
            // in the well; Beg For Mercy stays, and the next plea on this
            // channel names 1,000 more (`next`).
            if (purpose === 'mercy') {
                const next = press.next?.purpose === 'mercy'
                    ? press.next : context.bribe;
                return { phase: 'main', context: {
                    ...context, bribe: next,
                    body: context.bribe.withdrawn ?? context.body,
                } };
            }
            // A PLANET that withdraws ("No deal, cheapskate.", reference
            // "R7 planet bribe, wave 28") refuses every later offer: Offer
            // Bribe stays in its slot and answers with its refusal.
            if (purpose === 'landing') {
                const { bribe: _withdrawn, ...rest } = context;
                return { phase: 'main', context: {
                    ...rest,
                    body: context.bribe.withdrawn ?? context.body,
                    mercyRefused: context.bribe.refused
                        ?? STELLAR_BRIBE_DECLINED_FALLBACK,
                } };
            }
            // "If that's the way you feel, then you can sit here forever."
            // (reference H1 wave 16): the offer is gone, Request Assistance
            // stays, and asking again gets a new (dearer) price.
            return { phase: 'main', context: {
                ...context, body: context.bribe.withdrawn ?? context.body,
            } };
        }
        case 'cantAfford':
            if (phase !== 'haggle' || context.bribe?.purpose !== 'fuel') {
                return state;
            }
            // Reference "P1 / H1 wave 18" (300 credits, a 1,000 price):
            // the popup gone, the line in the well, Request Assistance
            // still there, and the next ask named the same price.
            return { phase: 'main', context: {
                ...context,
                body: context.bribe.cantAfford ?? CANT_AFFORD_FALLBACK,
            } };
        case 'pay': {
            const accepted = context.bribe?.accepted;
            if (accepted === undefined) {
                // A PORT's clearance has to be re-derived (the landing gate
                // reads the bribe the sim just recorded), so the channel
                // closes and a fresh hail reports the new verdict.
                return 'close';
            }
            // A SHIP takes the money and says so ("Okay, I'll leave you
            // alone." — STR# 3000 135-139): back to the main page with its
            // answer. A bought-off MERCY price makes the ship non-hostile
            // there and then (boughtOffContext); a price for help or fuel
            // leaves the column as it was.
            if (context.bribe?.purpose === 'mercy') {
                return { phase: 'main',
                    context: boughtOffContext(context, accepted) };
            }
            return { phase: 'main', context: { ...context, body: accepted } };
        }
        // THE TWO DEAL ROWS TOGGLE AND THE CHANNEL STAYS OPEN. That is the
        // original's behaviour, and the reference captures are the whole
        // specification: hail/hail_escort_upgrading.png is
        // hail/hail_escort.png after one press of Upgrade Escort — same
        // channel, same identity block, the readout's price line replaced
        // by "Will be upgraded at next shipyard" and the button now reading
        // "Cancel Upgrade". Pressing again un-queues it, as many times as
        // the player likes; nothing is charged either way, because the deal
        // is settled as the player next leaves a spaceport
        // (spaceport/escort_deals.ts).
        //
        // QUEUEING ONE CANCELS THE OTHER (Matthew's ruling, #249). An
        // escort cannot be both sold off and refitted, and the original
        // does not grey the other button to say so —
        // hail/sell_captured_escort.png keeps "Upgrade Escort" live beside
        // a queued sale — so pressing it must mean something, and what it
        // means is "that one instead": at most one deal per escort.
        //
        // Each row is ignored unless the context actually offers it, the
        // same rule the assist and bribe slots follow: a press cannot
        // conjure a function the box did not draw a live button for.
        case 'upgradeEscort':
        case 'sellEscort': {
            const escort = context.escort;
            const row = press.kind === 'upgradeEscort' ? 'upgrade' : 'sell';
            const action = escort && escortPressAction(escort, row);
            if (!escort || !action) {
                return state;
            }
            switch (action) {
                case 'queueUpgrade':
                    return { phase, context: withEscort(context,
                        withQueuedDeal(escort, 'upgrade')) };
                case 'queueSale':
                    return { phase, context: withEscort(context,
                        withQueuedDeal(escort, 'sale')) };
                case 'cancelUpgrade':
                case 'cancelSale':
                    return { phase, context: withEscort(context,
                        withQueuedDeal(escort, undefined)) };
                default:
                    return state;
            }
        }
        case 'releaseEscort':
            // Release is the one escort function that happens over the
            // channel, so it is the one that CLOSES it: the ship is not
            // the player's any more and there is nothing left to manage.
            // It needs nothing but an escort — live on both reference
            // captures, hired and captured alike, queued deal or not.
            return context.escort ? 'close' : state;
        case 'tribute':
            // The stellar's answer in the well and its new Status in the
            // identity block, the CHANNEL STAYING OPEN (reference "Tribute
            // (R18), wave 38": the reply, then Close Channel); a stellar
            // that gave in reads Release in the same row, and a released
            // one Demand Tribute again.
            if (phase !== 'main' || !context.tribute) {
                return state;
            }
            return { phase, context: {
                ...context, body: press.answer.answer,
                heading: press.answer.heading,
                tribute: { kind: press.answer.next },
            } };
    }
}

export class HailDialog {
    container = new PIXI.Container();
    private content = new PIXI.Container();
    private controls: MenuControls;
    private closed = new Subject<void>();
    /** Set by {@link dismiss}: torn down with its world, never shown again. */
    private dismissed = false;
    private phase: 'main' | 'haggle' = 'main';
    private context?: HailContext;
    /** The context the channel opened with, so Greetings can restore it. */
    private opening?: HailContext;
    /**
     * The buttons the letter keys press, as the current page drew them:
     * 'g' the Greetings row, 'r' the offer slot under it (Request
     * Assistance / Beg For Mercy on a ship, Offer Bribe / Demand Tribute
     * at a stellar). Empty on the haggle page, which has neither row, so
     * the keys do nothing there.
     *
     * The escort box has `escortUpgrade` (its top row, Upgrade Escort or
     * Cancel Upgrade as drawn: 'u') and `escortRelease` (Release: 'r')
     * instead — Matthew 2026-11-28, from the original: "When hailing an
     * escort, `u` upgrades, and `r` releases." Sell Escort has no key: the
     * original's key for it (if any) is unmeasured.
     *
     * `bribe` is the offer slot again, set only while it is drawn as Offer
     * Bribe: 'o' presses it then and does nothing otherwise.
     *
     * `tribute` is a stellar's Demand Tribute row (#353), set whenever it
     * is drawn (greyed or not): reference "Hail dialog keys (K5), wave 39"
     * has 't' AND 'd' press Demand Tribute. It is never the `offer` ('r'
     * does nothing at a stellar, K5), and never the Release a dominated
     * stellar shows in its place (renderCommButtons).
     */
    private keyedButtons: {
        greetings?: Button, offer?: Button, bribe?: Button, tribute?: Button,
        escortUpgrade?: Button, escortRelease?: Button,
    } = {};
    /**
     * What Return presses on the page as drawn (MenuControls.defaultButton):
     * Close Channel on the comm and the escort box, Accept Price (or
     * NovaJS's own Pay) on a price popup, else its Never Mind. Reference
     * "Hail dialog keys and Flags2 0x0001 (K5), wave 39": Return closes
     * the channel, and with the price popup up it ACCEPTS the price.
     */
    private defaultPress?: () => void;

    constructor(private displayAssets: DisplayAssetDataInterface,
        private controlEvents: Observable<ControlEvent>,
        private callbacks: HailCallbacks) {
        this.container.name = 'HailDialog';
        this.container.visible = false;

        // Modal shield: swallow clicks aimed past the dialog.
        const shield = new PIXI.Graphics()
            .beginFill(0x000000, 0.001)
            .drawRect(-4000, -4000, 8000, 8000)
            .endFill();
        shield.interactive = true;
        this.container.addChild(shield);
        this.container.addChild(this.content);

        // THE KEYS, as the original's comm dialog takes them (reference
        // "Hail dialog keys and Flags2 0x0001 (K5), wave 39"): g, r, o, t
        // and d below, Return (defaultPress) closes the channel or accepts
        // a price; `y`, `a`, `b`, `c` and Space do nothing, so 'hail' (y)
        // has no handler here. Escape still backs out, a NovaJS
        // convenience (untested on the original), as the cancel button
        // (MenuControls.cancelButton), so it stays apart from `d`.
        //
        // THE ESCORT BOX's keys (Matthew 2026-11-28, from the original:
        // "When hailing an escort, `u` upgrades, and `r` releases."): `u`
        // presses the top row (Upgrade Escort, or Cancel Upgrade while one
        // is queued) and `r` Release; Return closes the channel as on the
        // comm. Sell Escort's key is UNMEASURED, so it has none.
        //
        // `d` CLOSES the channel, as Escape does, on every page (the
        // haggle popup too) — Matthew 2026-11-27: "make `d` close the open
        // hail window since `esc` always exits fullscreen". A NovaJS
        // enhancement (enhHailDCloses, default on); with it off `d` is the
        // original's second Demand Tribute key again.
        this.controls = new MenuControls(controlEvents, {
            // The comm column's letter keys (Matthew's ruling): 'g' (the
            // 'gamble' action, KeyG) presses Greetings and 'r' ('recharge',
            // KeyR) presses the offer slot — Request Assistance, or Beg
            // For Mercy when the ship is hostile. Each presses the BUTTON
            // AS DRAWN (see keyedButtons), so a key can never do what its
            // button would not, and a greyed button ignores its key.
            gamble: () => this.keyedButtons.greetings?.activate(),
            // In the escort box (no offer slot) 'r' presses Release.
            recharge: () => (this.keyedButtons.offer
                ?? this.keyedButtons.escortRelease)?.activate(),
            // 'u' (the 'cloak' action, KeyU, in flight) presses the escort
            // box's Upgrade Escort / Cancel Upgrade row, as drawn. The
            // focused dialog keeps the press out of the simulation
            // (client/game_session.ts), so it never also cloaks.
            cloak: () => this.keyedButtons.escortUpgrade?.activate(),
            // 'o' (the 'outfitter' action, KeyO) presses Offer Bribe
            // (Matthew, 2026-11-24): the offer slot again, but only while
            // it reads Offer Bribe, so on a ship's Request Assistance or
            // Beg For Mercy, or a port's greyed Demand Tribute, it does
            // nothing. 'outfitter' has no in-flight handler, and the
            // focused dialog keeps the press out of the simulation anyway.
            outfitter: () => this.keyedButtons.bribe?.activate(),
            // `t` and (with enhHailDCloses off) `d` press Demand Tribute
            // (K5 wave 39): the 'tradeCenter' action (KeyT) and 'defend'
            // (KeyD). The button's action is pressTribute (#353), so a key
            // does exactly what a click does, and nothing while the row
            // is greyed.
            tradeCenter: () => this.keyedButtons.tribute?.activate(),
            defend: () => {
                if (!enhancementEnabled('enhHailDCloses')) {
                    this.keyedButtons.tribute?.activate();
                }
            },
            // KeyD's other binding: closes the channel (enhHailDCloses).
            // Escape never arrives here (the relay presses cancelButton
            // first), so this is `d` alone.
            depart: () => {
                if (enhancementEnabled('enhHailDCloses')) {
                    this.close();
                }
            },
        });
        this.controls.defaultButton = () => this.defaultPress?.();
        this.controls.cancelButton = () => this.close();
    }

    /**
     * Re-derives the OPEN channel in place — the simulation has moved under
     * it (a paid bribe has made the ship non-hostile) — keeping what the
     * well says now. Only on the main page of a visible dialog; Greetings
     * restores from the new context from now on.
     */
    replaceContext(context: HailContext) {
        if (!this.container.visible || this.phase !== 'main'
            || !this.context) {
            return;
        }
        this.opening = context;
        this.context = { ...context, body: this.context.body };
        void this.render();
    }

    /** Shows the dialog for a computed context; resolves when dismissed. */
    async show(context: HailContext): Promise<void> {
        const ticket = this.openTicket;
        this.context = context;
        this.opening = context;
        this.phase = 'main';
        await this.render();
        if (this.dismissed || ticket !== this.openTicket) {
            // Torn down, or withdrawn, while the frame art loaded:
            // nothing to open.
            return;
        }
        this.container.visible = true;
        this.callbacks.playSound(HAIL_SND_OPEN);
        this.controls.bind();
        await firstValueFrom(this.closed);
        this.callbacks.playSound(HAIL_SND_CLOSE);
        this.controls.unbind();
        this.container.visible = false;
    }

    /**
     * The Greetings press (the top button in every ship/planet reference):
     * asks the hailed party for a hello. The channel itself opened with
     * "Channel open." (hail/hail.png); pressing Greetings is what puts
     * "Greetings." in the response well (hail/greetings.png), so this is the
     * ONLY thing that shows the greeting at all.
     *
     * NovaJS's greeting is a deterministic function of the target
     * (hail.ts's greetingText, seeded by its uuid) rather than a fresh random
     * pick, so pressing it repeatedly answers the same line — and a hailed
     * party with no greeting to give (a hostile ship, a non-talkative govt)
     * falls back to restoring whatever the channel opened with, which is what
     * the button is good for after a refusal has replaced the response text.
     */
    private pressGreetings() {
        this.beep();
        if (this.sendToPlayer('greetings')) {
            return;
        }
        this.apply({ kind: 'greetings' });
    }

    /** The Beg for Mercy press: into the haggle page. */
    private pressBeg() {
        this.beep();
        if (this.sendToPlayer('offer')) {
            return;
        }
        this.apply({ kind: 'beg' });
    }

    /**
     * THE DEMAND TRIBUTE / RELEASE BUTTON'S ACTION (#353), the one entry
     * point for the button and for the keys that press it (reference "Hail
     * dialog keys (K5), wave 39": 't' and 'd'). Asks the plugin, which
     * dispatches the record and says what the stellar answered, and shows
     * that answer (hailPress 'tribute'). Does nothing unless the open page
     * draws a live tribute row; a key should go through
     * `keyedButtons.tribute` (which honours a greyed row) or here.
     */
    pressTribute(): void {
        const kind = this.context?.tribute?.kind;
        if (this.phase !== 'main' || kind === undefined
            || !this.callbacks.tribute) {
            return;
        }
        this.beep();
        this.apply({ kind: 'tribute', answer: this.callbacks.tribute(kind) });
    }

    /**
     * In a channel to another PLAYER's ship every press is a message to
     * their screen (#332) — never a dialog-driven effect on their ship.
     * Returns whether the press was one.
     */
    private sendToPlayer(button: 'greetings' | 'offer'): boolean {
        const message = playerChannelMessage(this.context, button);
        if (!message) {
            return false;
        }
        this.apply({
            kind: 'sent', answer: this.callbacks.messagePlayer(message),
        });
        return true;
    }

    /**
     * Runs one press through {@link hailPress} and redraws if anything moved.
     * All of the dialog's page behaviour lives in that pure function; this is
     * the only thing that turns its answer into pixels.
     */
    private apply(press: HailPress) {
        if (!this.context) {
            return;
        }
        const next = hailPress({ phase: this.phase, context: this.context },
            press, this.opening);
        if (next === 'close') {
            this.close();
            return;
        }
        if (next.phase === this.phase && next.context === this.context) {
            return;
        }
        this.phase = next.phase;
        this.context = next.context;
        void this.render();
    }

    /**
     * The Request Assistance press. WHATEVER the ship answers — an acceptance
     * ("All right, I'll help you."), a busy refusal ("I'm busy.") or "you
     * don't need help" — the channel stays OPEN showing the line, so the
     * player actually hears the reply and closes the channel themselves.
     *
     * THE BUTTON STAYS. hail/request_assistance.png is the reference: the
     * ship has already answered "You're not in any trouble." and the Request
     * Assistance pill is still sitting in the middle slot, exactly where
     * hail.png had it. NovaJS used to drop the offer with the answer, so the
     * column silently collapsed to two rows and a player who asked too early
     * (before taking damage, or while the ship was busy) could never ask
     * again without closing and re-opening the channel. Re-asking is free:
     * the answer is recomputed from live state on every press (the plugin's
     * assistAnswer), and only an acceptance dispatches anything to the sim,
     * where applyHail re-checks the same predicates.
     */
    private pressAssist() {
        if (this.context?.playerChannel) {
            this.beep();
            this.sendToPlayer('offer');
            return;
        }
        if (!this.context?.assist) {
            return;
        }
        this.beep();
        // ONE call decides and answers (see HailCallbacks.requestAssistance);
        // the sim effect, if any, is already dispatched by the time it
        // returns, and what comes back is the line to show — or a price,
        // which moves onto the haggle page.
        const { answer, haggle, offer } = this.callbacks.requestAssistance();
        this.apply({ kind: 'assist', answer, haggle, offer });
    }

    private close() {
        this.closed.next();
    }

    /**
     * Closes the channel from OUTSIDE: the owning display world is being
     * torn down (a jump that completes with the dialog up). Settles the
     * pending show() so its caller unwinds, and releases the controls for
     * good — show() binds only after it has rendered, so a dialog
     * dismissed mid-render would otherwise take the keyboard a moment
     * after its world died and keep it (see MenuControls.release). The
     * dialog is destroyed right after this; it is never shown again.
     * No-op when nothing is open.
     */
    dismiss() {
        this.dismissed = true;
        this.controls.release();
        this.close();
    }

    /**
     * Closes the channel from OUTSIDE but keeps the dialog for later: the
     * player docked with it up (display/flight_overlays.ts). Settles the
     * pending show() as Close Channel does, and calls off one still
     * rendering, which would otherwise bind over the spaceport once its
     * art loaded. No-op when nothing is open.
     */
    withdraw() {
        this.openTicket++;
        if (this.container.visible) {
            this.close();
        }
    }

    /** Bumped by {@link withdraw}; see show(). */
    private openTicket = 0;

    /** Local UI beep for a button press (not the closing "Close Channel",
     * whose close beep already covers it). */
    private beep() {
        this.callbacks.playSound(HAIL_SND_BUTTON);
    }

    /** Rebuilds the scene graph for the current phase/context. */
    private async render() {
        destroyChildren(this.content);
        this.keyedButtons = {};
        this.defaultPress = undefined;
        // `y` / `n` answer only the price popup (renderHaggle). On the
        // comm page the original's `y` does nothing (K5, wave 39), and
        // `n` has no button there either.
        this.controls.answerButtons = undefined;
        const context = this.context;
        if (!context) {
            return;
        }
        if (this.phase === 'haggle') {
            // THE HAGGLE POPUP IS DRAWN OVER THE COMM IT CAME FROM:
            // hail/beg_mercy.png (the ship's "I'm in a bad mood today ..."
            // still in its well under "Pay me 20,000 credits.") and the
            // reference H1 wave 16 fuel sale ("You're in luck, I'm in a good
            // mood today." above "Pay me 1,000 credits."). The comm below is
            // inert — only the popup's two buttons answer — and a shield
            // between them swallows clicks aimed at it.
            const under = frameFor('main', context.variant);
            const underOrigin = await this.drawFrame(under);
            if (!underOrigin) {
                return;
            }
            await this.renderMain(context, under, underOrigin.x,
                underOrigin.y, true);
            if (this.dismissed) {
                return;
            }
            const shield = new PIXI.Graphics()
                .beginFill(0x000000, 0.001)
                .drawRect(underOrigin.x, underOrigin.y, under.width,
                    under.height)
                .endFill();
            shield.interactive = true;
            this.content.addChild(shield);
            const popup = frameFor('haggle', context.variant);
            const popupOrigin = await this.drawFrame(popup);
            if (popupOrigin) {
                this.renderHaggle(popup, popupOrigin.x, popupOrigin.y);
            }
            return;
        }
        const frame = frameFor(this.phase, context.variant);
        const origin = await this.drawFrame(frame);
        if (origin) {
            await this.renderMain(context, frame, origin.x, origin.y);
        }
    }

    /**
     * Draws a frame's art at its centred origin and returns that origin, or
     * undefined when the dialog was dismissed while the art loaded.
     */
    private async drawFrame(frame: CommFrameLayout):
        Promise<{ x: number, y: number } | undefined> {
        // Load the background so it is ready before anything is laid out on
        // it. Its size comes from hail_layout (measured off the art), not
        // from the sprite, so a slow/missing texture cannot shift the layout.
        const background = await this.displayAssets
            .spriteFromPictAsync(frame.pict);
        // Dismissed and destroyed with its world while the art loaded (see
        // dismiss): a destroyed container has no child list to draw into.
        if (this.dismissed) {
            return undefined;
        }
        // Positioned by its top-left at the WHOLE-PIXEL origin the original
        // blits to (frameOrigin), not centred with anchor 0.5: an odd-width
        // frame centred that way lands on a half pixel, which blurs the art
        // and drags every glyph laid on it a pixel left.
        const origin = frameOrigin(frame.width, frame.height);
        background.anchor.set(0);
        background.position.set(origin.x, origin.y);
        background.interactive = true;
        this.content.addChild(background);
        return origin;
    }

    /** Places a Button by its frame-local sprite box (hail_layout's
     * coordinates are the SPRITE's left edge, which is a Button's
     * container.x: button.ts LEFT_POS). */
    private placeButton(label: string | ButtonLabelIndex,
        frame: CommFrameLayout,
        originX: number, originY: number, row: number): Button {
        const button = new Button(this.displayAssets, label,
            frame.buttonWidth, {
                x: originX + frame.buttonX,
                y: originY + buttonRowY(frame, row),
            });
        button.setLabelFont(COMM_BUTTON_FONT);
        return button;
    }

    private async renderMain(context: HailContext, frame: CommFrameLayout,
        originX: number, originY: number,
        /** Drawn under the haggle popup: its buttons answer nothing. */
        inert = false) {
        // Layout comes from hail_layout.ts, measured off each frame's own
        // PICT art and its reference capture. The comm dialog is:
        //   - the hailed party's RESPONSE in the upper black well,
        //   - WHO they are in the lower well,
        //   - a button column under them,
        //   - their picture in the framed pane on the right.
        // (Both texts used to be stacked in the upper area with the lower
        // well left empty.)

        // Target picture on the RIGHT. A stellar shows its own sprite, 1:1
        // on the frame's starfield; a ship its picture, fitted to the pane.
        if (context.stellarSprite && frame.imagePane) {
            await this.renderStellarSprite(context.stellarSprite,
                frame.imagePane, originX, originY);
            if (this.dismissed) {
                return;
            }
        } else if (context.image && frame.imagePane) {
            try {
                const image = await this.displayAssets
                    .spriteFromPictAsync(context.image);
                if (this.dismissed) {
                    return;
                }
                image.anchor.set(0.5);
                const fit = fitImage(frame.imagePane, image.width,
                    image.height);
                image.scale.set(fit.scale);
                image.position.set(originX + fit.x, originY + fit.y);
                this.content.addChild(image);
            } catch {
                // Missing pict: skip the image, keep the text.
            }
        }

        // Upper well: what they said. The ESCORT box's readout is not
        // speech but a PRICE LIST, and the references draw it the way they
        // draw the identity block below — dim "Upgrade Cost:" / "Sell
        // Price:" / "Pay:" labels with white figures beside them — so it
        // goes through the same run splitter rather than one flat white
        // string. (identityRuns leaves a colon-less line white and whole,
        // which is what every spoken response is.)
        if (context.escort) {
            this.drawRuns(context.body, frame.responseWell,
                frame.responseText, originX, originY);
        } else {
            const response = new PIXI.Text(context.body, {
                ...BODY_FONT,
                wordWrapWidth: commWrapWidth(frame),
            });
            response.position.set(originX + frame.responseText.x,
                originY + frame.responseText.y);
            this.content.addChild(response);
        }

        // Lower well: who they are, in the reference's colours — dim labels,
        // white values, and a RED status (identityRuns). Each line is laid
        // out as a row of runs, the pen advancing by each run's own width, so
        // the block still starts at the measured infoText origin and keeps
        // the frames' 15px leading.
        if (frame.infoWell) {
            this.drawRuns(context.heading, frame.infoWell, frame.infoText,
                originX, originY);
        }

        if (context.escort) {
            this.renderEscortButtons(context.escort, frame, originX, originY);
            return;
        }
        this.renderCommButtons(context, frame, originX, originY, inert);
    }

    /**
     * A hailed stellar's sprite in the planet comm's pane: frame 0 (what a
     * stellar shows in space), unscaled, its top-left at
     * stellarSpriteOrigin and clipped to the pane (see there for the
     * measurements, oversized frames included). The starfield
     * behind it is PICT 8512's own art. A sprite that fails to load leaves
     * the starfield empty and the text intact.
     */
    private async renderStellarSprite(image: AnimationImage, pane: Rect,
        originX: number, originY: number) {
        let sprite: SpriteSheetSprite;
        try {
            sprite = await new SpriteSheetSprite({
                displayAssets: this.displayAssets, image,
            }).buildPromise;
        } catch {
            return;
        }
        if (this.dismissed || sprite.frames <= 0) {
            return;
        }
        sprite.frame = 0;
        const pixiSprite = sprite.pixiSprite;
        pixiSprite.anchor.set(0);
        const at = stellarSpriteOrigin(pane, pixiSprite.texture.width,
            pixiSprite.texture.height);
        pixiSprite.position.set(originX + at.x, originY + at.y);
        const clip = new PIXI.Graphics();
        clip.beginFill(0xffffff);
        clip.drawRect(originX + pane.x, originY + pane.y, pane.width,
            pane.height);
        clip.endFill();
        pixiSprite.mask = clip;
        this.content.addChild(clip, pixiSprite);
    }

    /**
     * Lays a block of text out as the coloured runs the original draws
     * (identityRuns): dim labels, white values, a red status. Each line is
     * a row of runs with the pen advancing by each run's own width, so the
     * block starts at the measured text origin and keeps the frames' 15px
     * leading. Shared by the lower well's identity block and the escort
     * box's price readout, which the references draw identically.
     */
    private drawRuns(block: string, well: { x: number, width: number },
        origin: { x: number, y: number }, originX: number, originY: number) {
        const wrapWidth = well.width - (origin.x - well.x) - 4;
        let y = originY + origin.y;
        for (const runs of identityRuns(block)) {
            let x = originX + origin.x;
            // A single-run line can still WRAP inside the well (a long
            // pers name); a label+value line is short by construction and
            // is laid out inline, as the references show it.
            const wordWrap = runs.length === 1;
            let height = COMM_LINE_HEIGHT;
            for (const run of runs) {
                const text = new PIXI.Text(run.text, {
                    ...HEADING_FONT, fill: run.color,
                    wordWrap, wordWrapWidth: wrapWidth,
                });
                text.position.set(x, y);
                this.content.addChild(text);
                x += text.width;
                height = Math.max(height, text.height);
            }
            y += height;
        }
    }

    /**
     * The ship / planet comm's button column. Every reference shows a FIXED
     * column with Greetings on top and Close Channel at the bottom; between
     * them is one OFFER SLOT — Request Assistance (request_assistance.png) or
     * Beg For Mercy (hail_hostile.png). NovaJS previously grew the column
     * from the bottom and never drew Greetings at all.
     */
    private renderCommButtons(context: HailContext, frame: CommFrameLayout,
        originX: number, originY: number, inert = false) {
        const slots = commButtonSlots(context.variant, context);
        slots.forEach((slot, row) => {
            let label: string | ButtonLabelIndex;
            let onPress: (() => void) | undefined;
            switch (slot) {
                case 'greetings':
                    label = ButtonLabel.Greetings;
                    onPress = () => this.pressGreetings();
                    break;
                case 'assist':
                    // "Request Aid (free)" is NovaJS's own caption.
                    label = context.assist?.free
                        ? 'Request Aid (free)'
                        : ButtonLabel.RequestAssistance;
                    onPress = () => this.pressAssist();
                    break;
                case 'beg':
                    label = ButtonLabel.BegForMercy;
                    onPress = () => this.pressBeg();
                    break;
                case 'bribe':
                    // The original's own label for the planet offer slot
                    // (STR# 150 index 23). Same haggle page as Beg For Mercy.
                    label = ButtonLabel.OfferBribe;
                    onPress = () => this.pressBeg();
                    break;
                case 'tribute':
                    // STR# 150 index 44. Live when the stellar takes a
                    // demand (#353; `context.tribute`); greyed rather than
                    // omitted otherwise, so Close Channel stays on the
                    // reference's third row.
                    label = ButtonLabel.DemandTribute;
                    onPress = context.tribute
                        ? () => this.pressTribute() : undefined;
                    break;
                case 'release':
                    // STR# 150 index 31: a dominated stellar's row.
                    label = ButtonLabel.Release;
                    onPress = () => this.pressTribute();
                    break;
                default:
                    label = ButtonLabel.CloseChannel;
                    onPress = () => this.close();
                    break;
            }
            const button =
                this.placeButton(label, frame, originX, originY, row);
            if (!onPress) {
                button.state = 'grey';
            } else if (!inert) {
                button.click.subscribe(onPress);
            }
            if (inert) {
                // Under the popup: the letter keys belong to nothing.
            } else if (slot === 'greetings') {
                this.keyedButtons.greetings = button;
            } else if (slot === 'tribute') {
                // `t` / `d`; not `r`, which does nothing at a port whose
                // row reads Demand Tribute (K5 wave 39). Release (#353),
                // in the same row once the stellar is dominated, is NOT
                // keyed: K5 measured the keys on Demand Tribute only, and
                // a stray `d` must not give a stellar up (GUESS).
                this.keyedButtons.tribute = button;
            } else if (slot === 'release') {
                // Click only (see above).
            } else if (slot === 'close') {
                this.defaultPress = () => button.activate();
            } else {
                this.keyedButtons.offer = button;
                if (slot === 'bribe') {
                    this.keyedButtons.bribe = button;
                }
            }
            this.content.addChild(button.container);
        });
    }

    /**
     * The escort comm MANAGES one of the player's own escorts; it does not
     * issue fleet commands (that's the keyboard escort-controls' job). Per
     * hail/hail_escort.png and hail/hail_captured_escort.png the column
     * reads, top to bottom: Upgrade Escort / Sell Escort / Release / Close
     * Channel — four fixed rows, with the ones that do not apply GREYED
     * rather than dropped. Which is which is {@link escortButtonSlots}.
     *
     * ALL SIX CAPTIONS ARE THE ORIGINAL'S OWN, STR# 150 ("button labels"):
     * 51 "Upgrade Escort", 52 "Cancel Upgrade", 53 "Sell Escort", 54
     * "Cancel Sale", 31 "Release", 20 "Close Channel". The two Cancel
     * captions are what the first two rows read while their deal is queued
     * (hail/hail_escort_upgrading.png, hail/sell_captured_escort.png).
     */
    private renderEscortButtons(escort: EscortManagement,
        frame: CommFrameLayout, originX: number, originY: number) {
        escortButtonSlots(escort).forEach(({ slot, enabled }, row) => {
            let label: string | ButtonLabelIndex;
            let onPress: (() => void) | undefined;
            switch (slot) {
                case 'upgradeEscort':
                case 'cancelUpgrade':
                    label = slot === 'cancelUpgrade'
                        ? ButtonLabel.CancelUpgrade
                        : ButtonLabel.UpgradeEscort;
                    onPress = () => this.pressEscort('upgrade',
                        { kind: 'upgradeEscort' });
                    break;
                case 'sellEscort':
                case 'cancelSale':
                    label = slot === 'cancelSale'
                        ? ButtonLabel.CancelSale : ButtonLabel.SellEscort;
                    onPress = () => this.pressEscort('sell',
                        { kind: 'sellEscort' });
                    break;
                case 'release':
                    label = ButtonLabel.Release;
                    onPress = () => this.pressEscort('release',
                        { kind: 'releaseEscort' });
                    break;
                default:
                    label = ButtonLabel.CloseChannel;
                    onPress = () => this.close();
                    break;
            }
            const button =
                this.placeButton(label, frame, originX, originY, row);
            if (enabled) {
                button.click.subscribe(onPress);
            } else {
                button.state = 'grey';
            }
            // The keys press the button AS DRAWN (see keyedButtons), so a
            // greyed row ignores its key.
            if (slot === 'close') {
                this.defaultPress = () => button.activate();
            } else if (slot === 'upgradeEscort' || slot === 'cancelUpgrade') {
                this.keyedButtons.escortUpgrade = button;
            } else if (slot === 'release') {
                this.keyedButtons.escortRelease = button;
            }
            this.content.addChild(button.container);
        });
    }

    /**
     * One escort-management press: work out WHICH action this row means
     * right now (the two deal rows are toggles — {@link escortPressAction}),
     * dispatch it to the simulation, then run the press through the page
     * machine, which re-renders the box around the new pending state (or
     * closes the channel, for Release).
     *
     * Dispatching FIRST, and only for a press the context actually offers,
     * keeps the two in step — the callback is what reaches the sim, and it
     * must not fire for a button the box would have refused. Both halves
     * read the SAME live `this.context.escort`, which hailPress has already
     * updated for any earlier toggle, so the caption the player pressed and
     * the record that leaves cannot disagree.
     */
    private pressEscort(row: 'upgrade' | 'sell' | 'release',
        press: HailPress) {
        const escort = this.context?.escort;
        if (!escort) {
            return;
        }
        const action = escortPressAction(escort, row);
        if (!action) {
            return;
        }
        this.beep();
        this.callbacks.escortAction(action);
        this.apply(press);
    }

    private renderHaggle(frame: CommFrameLayout, originX: number,
        originY: number) {
        const context = this.context;
        const bribe = context?.bribe;
        const body = new PIXI.Text(haggleText(bribe), {
            ...BODY_FONT,
            wordWrapWidth: commWrapWidth(frame),
        });
        body.position.set(originX + frame.responseText.x,
            originY + frame.responseText.y);
        this.content.addChild(body);

        if (bribe?.purpose === 'fuel'
            || ((bribe?.purpose === 'landing' || bribe?.purpose === 'mercy')
                && bribe.canAfford)) {
            // A ship's fuel price (reference H1 waves 16 and 17): Lower
            // Price over Accept Price, the original's own captions (STR#
            // 150 30 and 29). Lower Price counters with 3/4 or withdraws
            // the offer; Accept Price pays it and the ship comes. A price
            // the pilot cannot pay keeps BOTH buttons live (reference "P1
            // / H1 wave 18": Accept Price was not greyed), and either
            // answers "You can't fool me - you can't afford it." without
            // dispatching anything.
            //
            // A planet's bribe has the same two buttons ("Pay us N
            // credits.", reference "R7 bribe price, wave 22"; Lower Price
            // counters or withdraws, "R7 planet bribe, wave 28"), when the
            // pilot can pay it; an unaffordable planet price keeps
            // NovaJS's own page below (unmeasured on the original).
            //
            // So does a hostile ship's Beg For Mercy price (beg_mercy.png:
            // "Pay me 20,000 credits." over Lower Price / Accept Price),
            // when the pilot can pay it; its Lower Price counters or
            // withdraws like the others, and a withdrawal's next plea asks
            // 1,000 more (reference "R7 a provoked freighter's Lower Price,
            // wave 32").
            const lower =
                this.placeButton(ButtonLabel.LowerPrice, frame, originX,
                    originY, 0);
            lower.click.subscribe(() => {
                this.beep();
                if (!bribe.canAfford) {
                    this.apply({ kind: 'cantAfford' });
                    return;
                }
                this.apply({ kind: 'lowerPrice',
                    ...this.callbacks.lowerPrice() });
            });
            this.content.addChild(lower.container);
            const accept =
                this.placeButton(ButtonLabel.AcceptPrice, frame, originX,
                    originY, 1);
            accept.click.subscribe(() => {
                this.beep();
                if (!bribe.canAfford) {
                    this.apply({ kind: 'cantAfford' });
                    return;
                }
                this.callbacks.bribe();
                this.apply({ kind: 'pay' });
            });
            this.content.addChild(accept.container);
            this.defaultPress = () => accept.activate();
            // `y` accepts the price. `n` presses nothing: Lower Price is
            // a counter-offer, not a refusal, and this popup has no
            // button that declines (MenuControls.answerButtons).
            // Either answers to its caption's first letter (GUESS: not
            // tried on the original's price popup).
            this.controls.answerButtons = {
                yes: () => accept.activate(),
                captions: [captionButton(lower), captionButton(accept)],
            };
            return;
        }

        // NovaJS's own two rows for what the original's popup was never
        // captured on: a price the pilot cannot pay (Never Mind backs out)
        // and a help price ('assist', which pays here).
        let payButton: Button | undefined;
        if (bribe && bribe.canAfford) {
            const pay = this.placeButton(
                `Pay ${bribe.amount.toLocaleString()} cr`, frame,
                originX, originY, 0);
            pay.click.subscribe(() => {
                this.beep();
                this.callbacks.bribe();
                // A SHIP answers and the channel stays open with Beg For
                // Mercy still in its slot; a PORT's channel closes. See
                // hailPress.
                this.apply({ kind: 'pay' });
            });
            this.content.addChild(pay.container);
            this.defaultPress = () => pay.activate();
            payButton = pay;
        }
        const cancel =
            this.placeButton('Never Mind', frame, originX, originY, 1);
        cancel.click.subscribe(() => {
            this.beep();
            this.apply({ kind: 'cancel' });
        });
        this.content.addChild(cancel.container);
        this.defaultPress ??= () => cancel.activate();
        // `y` pays (when the pilot can), `n` is Never Mind.
        this.controls.answerButtons = {
            yes: payButton ? () => payButton.activate() : undefined,
            no: () => cancel.activate(),
            captions: [...(payButton ? [captionButton(payButton)] : []),
                captionButton(cancel)],
        };
    }
}

/** A button, for the letter key its caption starts with. */
function captionButton(button: Button): CaptionButton {
    return {
        // Read at the press: a caption may arrive after the button is made.
        get caption() { return button.label; },
        press: () => button.activate(),
    };
}
