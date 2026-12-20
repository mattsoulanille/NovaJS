import { GovtData } from "novadatainterface/govt_data";
import { OutfitData } from "novadatainterface/outfit_data";
import { ShipData } from "novadatainterface/ship_data";
import { Entity } from "nova_ecs/entity";
import { DefaultMap } from "nova_ecs/utils";
import { DockedLiveStatus } from "../display/docked_ship.js";
import * as PIXI from 'pixi.js';
import { Observable } from "rxjs";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { ControlEvent, DEFAULT_ROOM_RULES, displayName, MassTrickRule } from "../nova_plugin/core/index.js";
import {
    NCBParseError, ControlBits, makeDescTextContext, playerGender,
    resolveConditionalBlocks,
} from '../nova_plugin/ncb/index.js';
import {
    playerDiscovery, dayNumber, CronStatesComponent, GameDateComponent,
    paintFromModVal,
} from '../nova_plugin/player/index.js';
import { cleanRecords, LegalRecords } from "../nova_plugin/reputation/index.js";
import { ShipComponent, CargoComponent, cargoUsed } from '../nova_plugin/ship/index.js';
import {
    numericId, resolveNumberedResource, setStringPrefix,
} from "../nova_plugin/missions/index.js";
import { AlertConfirmDialog, JETTISON_CONFIRM_LAYOUT } from "./alert_confirm.js";
import { Button, ButtonClick } from "./button.js";
import { ButtonLabel } from "./button_labels.js";
import { DEBUG_FLAGS } from "../debug_flags.js";
import { formatPrice } from "./format_price.js";
import { ItemGrid, ItemTile } from "./item_grid.js";
import { LandedTransaction, Savepoint } from "./landed_transaction.js";
import { Menu } from "./menu.js";
import { MissionSession } from "./mission_session.js";
import { applyMapOutfit } from "./map_outfit.js";
import { MissionUniverse } from "./mission_universe.js";
import { DeployedOutfitCounts } from "./deployed_outfits.js";
import { AMMO_SELL_INDICES, AMMO_SELL_STRINGS, AmmoSellStrings, BuyDenialReason, canBuyOutfit, canSellOutfit, capacityDenial, freeCargo, freeMass, govtsAllied, hasPurchaseSideEffects, installedMass, maxBuyCount, maxSellCount, sellRefund, outfitPrice, OutfitterContext, OutfitterStellar, SELL_REFUSAL_TABLE, SellDenialReason, stellarOf, visibleOutfits } from "./outfitter_rules.js";
import { PlanetData } from "novadatainterface/planet_data";
import { QuantityDialog } from "./quantity_dialog.js";
import { ScrollArrow } from "./scroll_arrow.js";
import { ScrollTextPane, shopDescriptionPane } from "./scroll_text_pane.js";
import { ShopSearchField } from "./shop_search.js";
import { captionFits, PaneCaption } from "./pane_caption.js";
import { enhancementEnabled } from "../enhancements.js";
import { cargoForNewShip, changeShipTargets } from "./shipyard_rules.js";
import { loadEachOrSkip } from "./skip_failed_loads.js";


/** The shop frame the outfitter draws in (PICT 8502, shared with the
 * shipyard). */
export const OUTFITTER_PICT = 'nova:8502';

const descWidth = 190;

/**
 * What the working-copy views read before a visit has opened its
 * transaction (the grid is built, and setPlanet refreshes it, before the
 * first show). Empty and never written: nothing edits outside a visit.
 */
const NO_OUTFITS: Map<string, number> = new Map();
const NO_CREDITS = { credits: 0 };
const NO_BITS: ControlBits = new Set();
const NO_RECORDS: LegalRecords = new Map();
/**
 * The shops' text size: the original's Geneva 9 body face, which our
 * outline Geneva matches at 9.4px as in every other landed pane
 * (dialog_layout.ts). At 10px ours ran 5-8% wide: the Shuttle's
 * shipyard description's first line inked x934..1102 against the
 * original's x932..1092 (shipyard/earth_spaceport.png), so it broke a
 * word early from its fourth line on, and "Requires: Fighter Bay
 * License" / "Can't have any of this item!" ran 6% / 8% wider than on
 * outfitter/earth_outfitter_cant_have_any.png.
 */
const SHOP_FONT_SIZE = 9.4;

/**
 * The body-text line pitch of every spaceport description pane. The
 * original runs Geneva 9 on a 12px pitch: successive lines' ink tops are
 * at screen y 392 / 404 / 416 in shipyard/earth_spaceport.png's ship
 * description, and 503 / 515 / 527 in mission_bbs/un_shipping_mission.png.
 * PIXI's own default for this font is 13, which by the tenth line has
 * drifted a whole line down; pinning it here fixes every pane that shares
 * this style. (Setting lineHeight below PIXI's natural value leaves the
 * FIRST baseline where it was -- Text.updateText clamps its centring
 * shift at zero -- so this only tightens the pitch.)
 */
export const BODY_LINE_HEIGHT = 12;
export const FONT = {
    normal: {
        fontFamily: "Geneva", fontSize: SHOP_FONT_SIZE, fill: 0xffffff,
        align: 'left', wordWrap: true, wordWrapWidth: descWidth,
        lineHeight: BODY_LINE_HEIGHT,
    } as const,
    grey: {
        fontFamily: "Geneva", fontSize: SHOP_FONT_SIZE, fill: 0x262626,
        align: 'left', wordWrap: true, wordWrapWidth: descWidth,
        lineHeight: BODY_LINE_HEIGHT,
    } as const,
    count: {
        fontFamily: "Geneva", fontSize: SHOP_FONT_SIZE, fill: 0xffffff,
        align: 'right', wordWrap: false, wordWrapWidth: descWidth,
        lineHeight: BODY_LINE_HEIGHT,
    } as const,
};

/**
 * The outfitter's right info pane, in menu-container coordinates (screen
 * x = 960 + these). Measured on the outfitter reference screenshots:
 * label ink at screen x 1196, values at 1266, and rows whose ink tops sit
 * at y 599 / 611 (price, credits), 635 / 647 (mass, available) and 680
 * (the denial caption) -- our PIXI.Text ink starts at the box's left edge
 * and 2px below its top, which is what turns those into the numbers here.
 *
 * The shipyard's pane is deliberately NOT the same: the original draws it
 * 4px left and 1px up (see SHIPYARD_PRICE_COLUMNS).
 */
const INFO_COLUMN = { label: 236, value: 306 } as const;
const INFO_ROWS = {
    itemPrice: 57,
    youHave: 69,
    itemMass: 93,
    available: 105,
    /**
     * The denial caption's own row, a wide gap below "Available:" --
     * ink at screen y 680 in every one of the five
     * outfitter/earth_outfitter_cant_*.png captures. It is the row of the
     * caption's LAST line: a longer caption grows upward (pane_caption.ts),
     * since a second line here (ink 692-700) would cross the box's bottom
     * rule at screen y 694.
     */
    status: 138,
} as const;

/**
 * How close under a readout row a caption line may start: the row's own
 * line (12 px) and half a line of space, so a caption never reads as one
 * more line of the readout above it. The pane itself sets its groups a
 * whole blank line apart (You Have 69, Item Mass 93); a three-line caption
 * flush under "Available:" (its first line at y 114, ink two pixel rows
 * under the row's) ran on from "8 tons" in a headless render. Under the
 * mass rows this admits two lines (the first at 126); under "You Have:",
 * five.
 */
export const CAPTION_ROW_CLEARANCE = 18;

/**
 * The caption's wrap width: the info box's black interior runs to screen
 * x 1333 (the frame starts at 1334 on the cant_hold_any capture), and the
 * caption starts at 1196, so a line may be 138 px long. At the 145 px it
 * used to share with the shipyard a 142 px line ("ammunition before you
 * can sell") ran its last glyph onto the frame.
 */
export const STATUS_WRAP_WIDTH = 138;

/**
 * The caption for a mass expansion on a hull whose shïp Holds is negative
 * (the 'noMassExpansions' refusal), under the "Explain refused mass
 * expansions" enhancement. The original shows none (reference "A mass
 * expansion on a negative-Holds hull (idamass)"). Worded in the family of
 * the original's own captions ("Can't hold any of this item!"), and short
 * enough for ONE line of the caption (STATUS_WRAP_WIDTH): 129 px in the
 * shop's 9.4 px Geneva, where "This ship can't take mass expansions."
 * (171 px) wrapped -- and, before captions grew upward, lost its second
 * line under the pane's bottom edge.
 */
export const NO_MASS_EXPANSIONS_CAPTION = "Can't take mass expansions!";

/**
 * Sell refusals that keep the Sell button enabled and pop a modal "Okay"
 * alert dialog when clicked (reference "Outfitter refusal captions",
 * 2026-11-30: `negativeFreeMass` and `ammoAboard` leave Sell enabled and
 * alert on click; `notOwned`, `cantSell` and `notStocked` grey Sell with
 * no caption; sell refusals never print in the right info pane).
 */
export function isModalSellRefusal(reason: SellDenialReason): boolean {
    switch (reason) {
        case 'negativeFreeMass':
        case 'ammoAboard':
        case 'fightersDeployed':
        case 'cargoAboard':
        case 'hardpoints':
            return true;
        default:
            return false;
    }
}

export class Outfitter extends Menu<Entity> {
    private itemGrid?: ItemGrid<OutfitData>;
    /**
     * Every outfit in the game data, in display order. The grid shows the
     * subset visibleOutfits() admits for the docked stellar and the
     * player's state; this is the pool that subset is drawn from.
     */
    private allOutfits: OutfitData[] = [];
    /**
     * The stellar being visited, supplying the tech level / SpecialTech /
     * "buys anything" rules that decide what this outfitter stocks. Set by
     * the Spaceport once its planet data loads. Absent means "no stellar
     * context", under which the rules stock everything (see
     * OutfitterContext.planet).
     */
    private planetData?: PlanetData;
    private quantityDialog: QuantityDialog;
    private sellAlert: AlertConfirmDialog;
    private pictContainer = new PIXI.Container();
    /**
     * THE LANDING'S TRANSACTION (landed_transaction.ts). Attached by the
     * Spaceport for the landing; a standalone show() (every headless spec)
     * opens one of its own and releases it at Done. Every working value
     * this shop edits — the outfits aboard, the credits, the control bits,
     * the legal records — is a VIEW onto it: `outfits`, `credits`,
     * `controlBits` and `records` below are the transaction's own objects,
     * and an OnPurchase set string runs through the same session
     * (transaction.session), so a Gxxx grant, an Sxxx mission start and a
     * Buy all edit one copy.
     */
    transaction?: LandedTransaction;
    /** This visit's savepoint on the transaction; released at Done. */
    private visit?: Savepoint;
    /** Whether show() opened the transaction itself (see transaction). */
    private ownsTransaction = false;
    /**
     * How many units of each outfit id were BOUGHT during the current
     * outfitter visit and not yet refunded in full (per outfit id): the
     * receipts that guard sellRefund's full refund against units that came
     * aboard unpaid. Reset to empty on every show() — each visit starts
     * with a clean slate (see setInput). Visit-local by nature: it is a
     * receipt book, not a copy of state.
     */
    private visitPurchases = new DefaultMap<string, number>(() => 0);
    /**
     * The units of each outfit aboard when this visit opened (the count on
     * entry): a sale refunds the full price only while the count before it
     * is above this (reference "Outfit resale (R9), wave 36"; sellRefund).
     * Taken in setInput, with visitPurchases.
     */
    private countOnEntry = new Map<string, number>();
    /**
     * Whether a ModType 16 map was bought this visit: the original sells
     * one map a visit (OutfitterContext.mapBoughtThisVisit). Reset with
     * visitPurchases in setInput.
     */
    private mapBoughtThisVisit = false;
    /** Every govt, sorted by id, loaded in build() for ModType 21. */
    private govts: (readonly [string, GovtData])[] = [];
    private shipData?: ShipData;

    /** The outfits aboard, as the transaction holds them: id -> count > 0. */
    private get outfits(): Map<string, number> {
        return this.transaction?.outfits ?? NO_OUTFITS;
    }

    /** Units of `id` aboard (the working count; 0 when none). */
    private owned(id: string): number {
        return this.outfits.get(id) ?? 0;
    }

    /**
     * The player's working credit balance. Buys deduct the outfit price;
     * sells refund the full price for a unit bought this same visit, else
     * 50% of it (see applySell / outfitResaleValue). The SAME object as
     * the transaction's ledger, so a mission set string that pays out is
     * reflected here and the release at Done lands the visit's spend as a
     * delta over whatever else moved the balance (credit_commit.ts).
     */
    private get credits(): { credits: number } {
        return this.transaction?.credits ?? NO_CREDITS;
    }

    private get controlBits(): ControlBits {
        return this.transaction?.state.bits ?? NO_BITS;
    }

    private get records(): LegalRecords {
        return this.transaction?.state.records ?? NO_RECORDS;
    }

    /**
     * The landing's session, through which an outfit's OnPurchase / OnSell
     * runs the mission operators Sxxx/Axxx/Fxxx (start/fail/abort a
     * mission), not just control-bit ops.
     */
    private get missionSession(): MissionSession | undefined {
        return this.transaction?.session;
    }

    /**
     * The ränks and crons the Require test unions with the hull and the
     * outfits (see outfitter_rules' playerContribute). The ranks are the
     * working set, so a rank granted by an OnPurchase set string takes
     * effect on the very next grid refresh, before the visit is released;
     * the crön states are the entity's (only a date advance moves them).
     */
    private contributeSources(): OutfitterContext['contributeSources'] {
        const universe = MissionUniverse.shared(this.simulationData);
        return {
            ranks: this.missionSession?.state.ranks,
            getRank: id => universe.getRank(id),
            cronStates: this.input?.components.get(CronStatesComponent),
            getCron: id => universe.getCron(id),
        };
    }

    /**
     * Owned-but-not-aboard units for this landing (bay fighters still in
     * flight), supplied by the display side via
     * Spaceport.setDeployedOutfitCounts. Called fresh on every context
     * build, so a fighter destroyed mid-visit stops counting. Undefined
     * means "everything owned is aboard" — the case for every headless
     * test and for a landing with no fighters out.
     */
    private deployedOutfitCounts?: DeployedOutfitCounts;
    /** See setMassTrickRule. */
    private massTrick: MassTrickRule = DEFAULT_ROOM_RULES.massTrick;
    /**
     * The five STR# 2002 fragments the launcher sell refusal is composed
     * from, read from the loaded data in build(). The stock wording is the
     * fallback for a data set whose table is missing or too short (see
     * outfitter_rules' AMMO_SELL_STRINGS).
     */
    private ammoSellStrings: AmmoSellStrings = AMMO_SELL_STRINGS;
    /**
     * Every shïp global id in the game data, so the change-ship operators
     * (`Cxxx` / `Exxx` / `Hxxx` in an OnPurchase) this shop warms resolve
     * their numbers stock-first like every other numeric reference.
     * Loaded in build().
     */
    private shipIds = new Set<string>();
    /**
     * Told the moment an OnPurchase set string has CHANGED THE PLAYER'S
     * SHIP during this visit, with the new entity. The Spaceport does not
     * need it — it hears every change-ship on the landing's transaction
     * (LandedTransaction.onShipChanged), whichever venue ran it — so this
     * is for an outfitter shown on its own.
     */
    onShipChanged?: (ship: Entity) => void;
    /** Ends this visit's subscription to the transaction's ship changes. */
    private stopFollowingShipChanges?: () => void;
    /** The description, clipped to its pane (scroll_text_pane.ts). */
    readonly descriptionPane: ScrollTextPane;

    private text = {
        description: new PIXI.Text("", FONT.normal),
        itemPrice: new PIXI.Text("Item Price:", FONT.normal),
        price: new PIXI.Text("5,000 cr", FONT.normal),
        youHave: new PIXI.Text("You Have:", FONT.normal),
        count: new PIXI.Text("0 cr", FONT.normal),
        itemMass: new PIXI.Text("Item Mass:", FONT.normal),
        mass: new PIXI.Text("3", FONT.normal),
        availableMass: new PIXI.Text("Available:", FONT.normal),
        freeMass: new PIXI.Text("", FONT.normal),
        // The denial / purchase feedback line at the bottom of the
        // right info pane ("Can't have any more!" in the reference
        // outfitter screenshots), bottom-anchored on its measured row so a
        // two- or three-line caption grows up into the pane.
        status: new PaneCaption({
            ...FONT.normal, wordWrapWidth: STATUS_WRAP_WIDTH,
        }, {
            lastLineTop: INFO_ROWS.status,
            pitch: BODY_LINE_HEIGHT,
            ceiling: () => this.captionCeiling(),
            onLayout: lines => this.fitMassRows(lines),
        }),
    }
    /**
     * Whether the selection's Item Mass / Available rows are on (an item
     * that weighs something); they are actually drawn only while the
     * caption leaves them room (fitMassRows).
     */
    private massRowsShown = true;
    private buttons: { buy: Button, sell: Button, done: Button };
    // The item-grid scroll arrows, at the grid's bottom-left, greyed at
    // either end of the list (scroll_arrow.ts).
    private scrollUpArrow = new ScrollArrow(this.displayAssets, 'up');
    private scrollDownArrow = new ScrollArrow(this.displayAssets, 'down');
    /** The search field over the grid (shop_search.ts). */
    private search = new ShopSearchField();

    constructor(displayAssets: DisplayAssetDataInterface,
        simulationData: SimulationGameDataInterface,
        controlEvents: Observable<ControlEvent>) {
        super(displayAssets, simulationData, OUTFITTER_PICT, controlEvents,
            /* modal */ true);
        this.container.name = 'Outfitter';

        // Sphere centres (738, 679.5) and (768, 679.5): the 15px spheres
        // span x731..745 and x761..775, rows 673..686, on
        // outfitter/earth_outfitter_cant_have_any.png and the R8 wave-5
        // 03-outfitter.png alike.
        this.scrollUpArrow.container.position.set(-222, 139.5);
        this.scrollDownArrow.container.position.set(-192, 139.5);
        this.scrollUpArrow.click.subscribe(() => {
            this.itemGrid?.scrollUp();
            this.updateArrows();
        });
        this.scrollDownArrow.click.subscribe(() => {
            this.itemGrid?.scrollDown();
            this.updateArrows();
        });
        this.container.addChild(this.scrollUpArrow.container,
            this.scrollDownArrow.container);
        // The search field (NovaJS Enhancements, "Shop search"): the
        // frame's bottom strip, left of the scroll arrows and under the
        // grid's left edge, its middle level with the arrows'.
        this.search.placeAt(-370, 131);
        this.container.addChild(this.search.container);
        this.search.query.subscribe(query => {
            this.itemGrid?.setFilter(query);
            this.updateArrows();
        });

        // Measured against outfitter/earth_outfitter.png. A Button's red
        // face starts 5px right of its container x and runs (width + 15)px
        // -- calibrated on the shipyard row, whose pills land on the
        // reference to the pixel. The reference outfitter row has its Done
        // face at screen x 1083-1170 (88 wide) and the two greyed pills'
        // dark interiors at 876-958 and 982-1064, which invert to these
        // x's and a width of 73 (we had 70, and every pill 4px right).
        //
        // y 129, not 134: the reference pills occupy rows 674-686 where
        // ours ran 679-691. That is one row BELOW the shipyard's
        // (673-685), the same one-pixel drop the outfitter's grid and info
        // pane have.
        this.buttons = {
            buy: new Button(displayAssets, ButtonLabel.Buy,
                73, { x: -95, y: 129 }),
            sell: new Button(displayAssets, ButtonLabel.Sell,
                73, { x: 11, y: 129 }),
            done: new Button(displayAssets, ButtonLabel.Done,
                73, { x: 118, y: 129 })
        };

        // Option+click opens the bulk quantity dialog, as the
        // original's outfitter does.
        this.buttons.buy.click.subscribe(click => this.buyOutfit(click));
        this.buttons.sell.click.subscribe(click => this.sellOutfit(click));
        // Debug: shift+click presses a greyed Buy/Sell anyway (DEBUG_FLAGS).
        const overridePress = (event: { shiftKey: boolean }) =>
            DEBUG_FLAGS.tradeOverride && event.shiftKey;
        this.buttons.buy.pressGreyIf = overridePress;
        this.buttons.sell.pressGreyIf = overridePress;
        this.buttons.done.click.subscribe(this.done.bind(this));
        this.addButtons(this.buttons);

        this.quantityDialog = new QuantityDialog(controlEvents);
        // The original's own popup frame and red Okay, not a Mac alert:
        // reference "Outfitter sell refusals and quantity dialogs
        // (dialogs)", 2026-12-01.
        this.sellAlert = new AlertConfirmDialog(controlEvents,
            'OutfitterSellAlert', JETTISON_CONFIRM_LAYOUT, /* okOnly */ true,
            { displayAssets, look: 'nova' });

        // The selected item's picture. x 175 (not 174): sweeping our
        // capture against shipyard/earth_spaceport.png's Shuttle artwork
        // (the same PICT on both sides) bottoms out at dx = -1, i.e. ours
        // sat one pixel left of the original's.
        this.pictContainer.position.x = 175;
        this.pictContainer.position.y = -152.5;
        this.pictContainer.scale.x = 1;
        this.pictContainer.scale.y = 1;
        this.container.addChild(this.pictContainer);

        this.text.description.position.x = -27;
        this.text.description.position.y = -150;

        this.text.itemPrice.position.x = INFO_COLUMN.label;
        this.text.itemPrice.position.y = INFO_ROWS.itemPrice;

        this.text.price.position.x = INFO_COLUMN.value;
        this.text.price.position.y = INFO_ROWS.itemPrice;

        this.text.youHave.position.x = INFO_COLUMN.label;
        this.text.youHave.position.y = INFO_ROWS.youHave;

        this.text.count.position.x = INFO_COLUMN.value;
        this.text.count.position.y = INFO_ROWS.youHave;

        this.text.itemMass.position.x = INFO_COLUMN.label;
        this.text.itemMass.position.y = INFO_ROWS.itemMass;

        this.text.mass.position.x = INFO_COLUMN.value;
        this.text.mass.position.y = INFO_ROWS.itemMass;

        this.text.availableMass.position.x = INFO_COLUMN.label;
        this.text.availableMass.position.y = INFO_ROWS.available;

        this.text.freeMass.position.x = INFO_COLUMN.value;
        this.text.freeMass.position.y = INFO_ROWS.available;

        // Bottom of the right info pane, a wide gap under the Available
        // row, where the reference screenshots put "Can't have any more!".
        // The caption places its own y (PaneCaption).
        this.text.status.position.x = INFO_COLUMN.label;

        for (const t of Object.values(this.text)) {
            this.container.addChild(t);
        }
        // The description clips to its pane (and scrolls, with the "Scroll
        // wheel in text" enhancement): scroll_text_pane.ts.
        this.descriptionPane = shopDescriptionPane(this.text.description,
            'OutfitterDescription');
        this.container.addChild(this.descriptionPane.container);
    }

    protected override async build() {
        await super.build();
        // ModType 21 (clean legal record) needs govt data: ModVal -1
        // cleans every govt, and cleaning consults InitialRec.
        const govtIds = [...(await this.simulationData.ids).Govt].sort();
        // Each warm-up below skips (and logs) an id that fails to load
        // rather than failing the whole shop over it (#130).
        this.govts = await loadEachOrSkip('Outfitter', 'govt', govtIds,
            async id => [id, await this.simulationData.data.Govt.get(id)] as const);
        // ...and the systems they own: records are per system (ruling
        // #380), so a clean reaches the systems of the govt (the shared
        // universe's legal geography). A failed load leaves the
        // geography empty and the clean touching only stored entries.
        await MissionUniverse.shared(this.simulationData).load()
            .catch(e => console.warn('Outfitter: universe load failed:', e));
        this.ammoSellStrings = await this.loadAmmoSellStrings();
        const itemGrid = await this.makeOutfitsGrid();
        this.itemGrid = itemGrid;
        this.container.addChild(this.itemGrid.container);

        this.itemGrid.drawGrid();
        this.itemGrid.container.position.x = -373;
        // One pixel below the shipyard's grid, which is not a typo: the
        // original's outfitter lattice starts at screen y 388 (its top
        // rule runs 388..658, five 54px rows) while the shipyard's starts
        // at 387 (387..549, three rows). The whole outfitter info pane is
        // likewise a pixel lower than the shipyard's (see INFO_ROWS).
        this.itemGrid.container.position.y = -152;
        this.itemGrid.activeTile.subscribe(this.setOutfitSelected.bind(this));
        this.itemGrid.scrolled.subscribe(() => this.updateArrows());
        this.itemGrid.setFilter(this.search.query.value);
        this.updateArrows();

        // On top of everything, so their modal shields cover the screen.
        this.container.addChild(this.quantityDialog.container,
            this.sellAlert.container);

        // Keyboard grid navigation can scroll the page too, so keep the
        // arrows' enabled state in sync.
        this.controls.controls = {
            left: () => { itemGrid.left(); this.updateArrows(); },
            right: () => { itemGrid.right(); this.updateArrows(); },
            up: () => { itemGrid.up(); this.updateArrows(); },
            down: () => { itemGrid.down(); this.updateArrows(); },
            buy: this.buyOutfit.bind(this),
            sell: this.sellOutfit.bind(this),
            map: () => this.onMapKey?.(),
            depart: this.done.bind(this),
        };
        // Return presses Done (the original closes the outfitter on
        // Return and buys nothing: wave-10 key notes).
        this.controls.defaultButton = this.done.bind(this);
        // OS key-repeat should repeat buys/sells (each re-checked by the
        // handler, so denials still apply). Scoped to this menu's
        // controls so global actions (jump, land, fire) keep firing once
        // per press. Nav keys already repeat via the default set.
        this.controls.repeatableActions.add('buy');
        this.controls.repeatableActions.add('sell');
    }

    /**
     * Reads the launcher sell refusal's five fragments out of STR# 2002,
     * per-index so a table that only carries some of them keeps the stock
     * wording for the rest. Falls back wholesale when the table is absent.
     */
    private async loadAmmoSellStrings(): Promise<AmmoSellStrings> {
        try {
            const table = await this.displayAssets.data.StringTable.get(
                SELL_REFUSAL_TABLE);
            const read = (key: keyof AmmoSellStrings) => {
                const text = table.strings[AMMO_SELL_INDICES[key]];
                return text?.trim() ? text : AMMO_SELL_STRINGS[key];
            };
            return {
                needToSell: read('needToSell'),
                unit: read('unit'),
                units: read('units'),
                ofAmmunition: read('ofAmmunition'),
                beforeYouCanSell: read('beforeYouCanSell'),
            };
        } catch {
            return AMMO_SELL_STRINGS;
        }
    }

    /**
     * Greys each scroll arrow when the page is already at that end. Both
     * stay up even for a list that fits on one page, as the original's
     * shipyard shows (scroll_arrow.ts).
     */
    private updateArrows() {
        if (!this.itemGrid) {
            return;
        }
        this.scrollUpArrow.enabled = this.itemGrid.canScrollUp;
        this.scrollDownArrow.enabled = this.itemGrid.canScrollDown;
    }

    private async makeOutfitsGrid() {
        const ids = (await this.simulationData.ids).Outfit;
        const outfits = await loadEachOrSkip('Outfitter', 'outfit', ids,
            id => this.simulationData.data.Outfit.get(id, 100));
        outfits.sort((a, b) => b.displayWeight - a.displayWeight);

        // Purchase checks look weapons up synchronously, so warm the
        // cache with every weapon the outfits grant or feed ammo to.
        const weaponIds = new Set<string>();
        for (const outfit of outfits) {
            for (const weaponId of Object.keys(outfit.weapons)) {
                weaponIds.add(weaponId);
            }
            if (outfit.ammoFor) {
                weaponIds.add(outfit.ammoFor);
            }
        }
        // A weapon that will not load is skipped: getWeapon then answers
        // undefined for it, which the rules already treat as "no weapon".
        await loadEachOrSkip('Outfitter', 'weapon', [...weaponIds],
            id => this.simulationData.data.Weapon.get(id, 100));

        // The set strings run synchronously, so the ship classes that a
        // change-ship operator can name (stock: oütf 314-318's H165/H178/
        // H179/H148/H149) are warmed here, the way the weapons are above.
        this.shipIds = new Set((await this.simulationData.ids).Ship);
        await Promise.all(this.changeShipTargets(outfits).map(id =>
            this.simulationData.data.Ship.get(id, 100).catch(() => undefined)));

        this.allOutfits = outfits;
        const itemGrid = new ItemGrid(this.displayAssets, outfits);
        itemGrid.setCounts(this.outfits);
        return itemGrid;
    }

    /**
     * Every shïp global id some outfit's OnPurchase or OnSell could change
     * the player's ship to, resolved under that outfit's own writer prefix
     * (an unparseable set string is skipped here and warned about when it
     * runs).
     */
    private changeShipTargets(outfits: OutfitData[]): string[] {
        return changeShipTargets(outfits.flatMap(outfit =>
            [outfit.onPurchase, outfit.onSell].map(expression =>
                ({ expression, prefix: setStringPrefix(outfit) }))),
            id => this.shipIds.has(id));
    }

    /**
     * `Cxxx` / `Exxx` / `Hxxx` from an OnPurchase / OnSell set string has
     * changed the player's ship, right now, mid-visit. Stock oütf 314
     * "Chrome Valk Upgrade" (50,000 cr, `H165`) turns a Valkyrie into a Mod
     * Starbridge this way, and 315-318 are its Rebel/Pirate siblings.
     *
     * The swap itself is the landing transaction's (LandedTransaction's
     * changeShip, the one hook every landed venue's set strings reach): the
     * shipyard's hull swap with no price, applied to the WORKING outfits —
     * which are ahead of the entity's component: the permit whose
     * OnPurchase is running has just been added to them, and an `H` change
     * drops it along with everything else that is not 0x0020-persistent.
     * By the time this runs the transaction has adopted the new hull (the
     * session is re-pointed and the working outfits are the new hull's, so
     * the rest of the running set string reads them) and the Spaceport has
     * published it exactly as it publishes a shipyard purchase. What is
     * left is this menu's own half: shop for the new hull.
     *
     * Credits are untouched by the change itself: the new entity carries
     * the OLD entity's live balance, and the visit's spend still lands as
     * the transaction's delta when the visit is released.
     */
    private followShipChange(entity: Entity) {
        // Swapping this.input is how a ship change is communicated:
        // Menu.done() emits it, exactly as the shipyard's buyShip does.
        this.input = entity;
        const shipId = entity.components.get(ShipComponent)?.id;
        this.shipData = shipId === undefined ? undefined
            : this.simulationData.data.Ship.getCached(shipId);
        this.onShipChanged?.(entity);
    }

    /** See the planetData field. Call before showing the outfitter. */
    setPlanet(planet: PlanetData) {
        this.planetData = planet;
        this.refreshGrid();
    }

    /** The docked stellar's stock rules, or undefined before its data loads. */
    private stellar(): OutfitterStellar | undefined {
        return this.planetData && stellarOf(this.planetData);
    }

    /**
     * Re-applies the outfitter's visibility rules and the owned-item
     * counts to the grid. Called whenever something the rules read
     * changes: a new visit, the ship data arriving, and every buy/sell
     * (which can add or remove an item that was only visible because the
     * player owned one, or flip an Availability bit via OnPurchase).
     *
     * Deliberately NOT called from refreshTradeState: repopulating the
     * grid re-emits the active tile, which calls back into
     * refreshTradeState, and the two would recurse.
     */
    private refreshGrid() {
        if (!this.itemGrid) {
            return;
        }
        const context = this.makeContext();
        if (context) {
            this.itemGrid.setItems(visibleOutfits(this.allOutfits, context));
        }
        this.itemGrid.setCounts(this.outfits);
    }

    /** See the deployedOutfitCounts field. */
    setDeployedOutfitCounts(counts?: DeployedOutfitCounts) {
        this.deployedOutfitCounts = counts;
    }

    /**
     * The room's `massTrick` rule (core/room_rules.ts), pushed per landing
     * by the Spaceport off the display world's room-rules entity. Until
     * one arrives (every headless spec) the outfitter runs the default,
     * the original's rule.
     */
    setMassTrickRule(rule: MassTrickRule) {
        this.massTrick = rule;
        if (this.container.visible && this.visit) {
            this.refreshTradeState();
        }
    }

    /**
     * NO ränk PriceMod is resolved here, deliberately. A rank discount bends
     * the SHIPYARD's hull price and the bar's hire fee taken off it, but the
     * outfitter quotes every oütf Cost as written (price_mod.ts). Extra
     * Outfits' "Buy Station" (extra-outfits:552) grants four PriceMod-1 ranks
     * that make the hulls at its Spica Shipyard free; the building materials
     * those hulls are built from are sold in THIS shop and have to stay
     * expensive, which is the only reason the feature has an economy at all.
     */
    private makeContext(): OutfitterContext | undefined {
        if (!this.shipData) {
            return undefined;
        }
        // A plain SNAPSHOT of the owned counts: the rules only read it,
        // and visibleOutfits probes every outfit in the game, so the
        // working copy itself is never handed to them (a DefaultMap here
        // once grew to every id at count 0 after one grid refresh). Zero
        // counts are dropped too.
        const owned = new Map(
            [...this.outfits].filter(([, count]) => count > 0));
        return {
            shipData: this.shipData,
            outfits: owned,
            // WARMTH PRECONDITION: getCached answers only for ids already
            // fetched. makeOutfitsGrid fetches EVERY outfit id (and every
            // weapon those outfits name) before the grid — and so any
            // context consumer — can run, so these lookups answer for
            // everything that exists. Anyone rewiring them must keep that
            // exhaustive warm-up.
            //
            // getCached is NOT an existence test, though, and must never
            // be used as one: a miss both returns undefined AND starts a
            // background load, and GameDataAggregator answers an id
            // nothing defines with a placeholder instead of rejecting, so
            // the same probe flips from "absent" to "present" a frame
            // later. That is why `Oxxx` resolution gets `outfitExists`
            // below rather than being left to infer existence from
            // getOutfit (see outfitter_rules' outfitReferenceExists, and
            // outfitter_officer_reselect_test.ts for the bug it caused).
            getOutfit: id => this.simulationData.data.Outfit.getCached(id),
            getWeapon: id => this.simulationData.data.Weapon.getCached(id),
            // The stock-first id-space lookup for `Oxxx`, off the loaded
            // oütf id list — the same answer runSetString's Gxxx/Dxxx
            // resolution uses, and independent of what has been fetched.
            outfitExists: this.outfitExists(),
            bits: this.controlBits,
            contributeSources: this.contributeSources(),
            credits: this.credits.credits,
            // Resolved against the outfits the player owns, because a
            // deployed fighter names only its bay weapon and has to be
            // attributed back to one of the player's ammo outfits.
            deployedCounts: this.deployedOutfitCounts?.(owned.keys()),
            planet: this.stellar(),
            // The freight in the hold, for the cargo gate — the session's
            // working copy when there is one (an OnPurchase Sxxx may have
            // loaded mission cargo this visit), else the entity's own.
            cargoUsed: cargoUsed(this.missionSession?.state.cargo
                ?? this.input?.components.get(CargoComponent) ?? new Map()),
            massTrick: this.massTrick,
            // gövt allies for the oütf RequireGovt scoping, off the govt
            // list build() loaded for ModType 21.
            govtAllied: (govt, stellarGovt) => {
                const a = this.govts.find(([id]) => id === govt)?.[1];
                const b = this.govts.find(([id]) => id === stellarGovt)?.[1];
                return a !== undefined && b !== undefined && govtsAllied(a, b);
            },
            ammoSellStrings: this.ammoSellStrings,
            mapBoughtThisVisit: this.mapBoughtThisVisit,
            // `Exxx` in an Availability: the local pilot's map knowledge,
            // read straight from the store (the shop is a player-local
            // screen; see OutfitterContext.discovery).
            discovery: playerDiscovery,
            systemExists: this.systemExists(),
            // The oütf BuyRandom day roll (day_roll.ts), the outfitter's
            // half of the same per-day shop stock the shipyard and the
            // bar's hire pool run on. Same two inputs the shipyard reads
            // (ship_gate_context.ts): the landed player's date and the
            // docked stellar.
            day: this.gameDay(),
            stellarId: this.planetData ? numericId(this.planetData.id) : null,
        };
    }

    /**
     * The sÿst existence lookup the `Exxx` / `Xxxx` operators resolve
     * their bare numbers through, or undefined while the shared universe
     * has not loaded — which is exactly the situation the bit-only
     * fallback in runSetString exists for. Undefined means "assume the
     * writing plug-in's own id", the documented no-id-space behaviour;
     * answering "no system exists" instead would silently drop every
     * `Xxxx` and leave the pilot without the map the mission granted.
     */
    private systemExists(): ((globalId: string) => boolean) | undefined {
        const universe = MissionUniverse.shared(this.simulationData);
        return universe.systemsLoaded
            ? (globalId: string) => universe.hasSystem(globalId)
            : undefined;
    }

    /**
     * The oütf existence lookup an `Oxxx` term resolves its bare number
     * through, or undefined while the shared universe has not loaded.
     *
     * The `Oxxx` counterpart of systemExists, undefined for the same
     * reason: "assume the writing plug-in's own id" is the documented
     * no-id-space behaviour, whereas answering "no outfit exists" would
     * send every plug-in `Oxxx` that names a STOCK outfit to a phantom id
     * under the plug-in's prefix.
     *
     * Note what this is NOT allowed to be: `getOutfit(id) !== undefined`.
     * See outfitter_rules' outfitReferenceExists.
     */
    private outfitExists(): ((globalId: string) => boolean) | undefined {
        const universe = MissionUniverse.shared(this.simulationData);
        return universe.outfitsLoaded
            ? (globalId: string) => universe.hasOutfit(globalId)
            : undefined;
    }

    /**
     * The absolute game day (calendar.ts dayNumber), or undefined before
     * the visit's date is known — which day_roll reads as "no roll", so a
     * missing date can never make the shop look empty.
     */
    private gameDay(): number | undefined {
        const date = this.input?.components.get(GameDateComponent);
        return date ? dayNumber(date) : undefined;
    }

    /**
     * Runs an outfit's OnPurchase / OnSell set string through the
     * landing's mission machinery, so Sxxx/Axxx/Fxxx (start/fail/abort a
     * mission) take effect, not just control-bit ops, and a Gxxx/Dxxx
     * grant lands straight in the working outfits the grid reads. Gxxx
     * grants here intentionally bypass the purchase checks.
     */
    private runSetString(expression: string, resourcePrefix = 'nova') {
        if (!expression) {
            return;
        }
        const session = this.missionSession;
        if (!session) {
            // Unreachable while the shop is open: show() refuses the visit
            // when no transaction can be opened (the landing's, or one of
            // this shop's own), so no purchase can happen whose set string
            // has nowhere to run — there is no bit-only fallback to fall
            // to any more. If it is ever reached, say so rather than drop
            // a purchase's effects on the floor.
            console.warn(`Outfit set string "${expression}" dropped: the `
                + 'outfitter has no landing transaction to run it in.');
            return;
        }
        // Buying/selling a freeCargo outfit changes the hold; refresh
        // the session's cargo capacity so an OnPurchase/OnSell Sxxx that
        // starts a cargo mission checks against the current hold (L6).
        const context = this.makeContext();
        if (context) {
            session.setCargoCapacity(freeCargo(context));
        }
        const moveBefore = session.departure.move;
        try {
            session.runMissionSet(expression, resourcePrefix);
            // An outfit's `Mxxx` launches where an `Nxxx` does: at the
            // docked stellar's own x/y in the destination, not on its first
            // stellar (MEASURED, reference "M / N without Q while landed
            // (ncbops)": OnPurchase `M153` and `N153` launched on the same
            // pixel; a mïsn OnSuccess `M153` on the first stellar).
            const move = session.departure.move;
            if (move && move !== moveBefore && !move.keepCoordinates) {
                session.departure.move = { ...move, keepCoordinates: true };
            }
        } catch (error) {
            if (error instanceof NCBParseError) {
                console.warn('Bad outfit mission set string:', error);
            } else {
                throw error;
            }
        }
    }

    /**
     * Runs an outfit's OnPurchase or OnSell, and charges every unit it
     * takes off the ship against this visit's receipts.
     *
     * A `Dxxx` in the set string (its own or a build order's, e.g.
     * BYOM:455 "Dismantle ir missile" `D455 D135`), or an `Hxxx`
     * dropping the nonpersistent outfits, may consume a unit bought THIS
     * visit. Only units still aboard can be refunded in full, or a
     * pre-owned unit of the same outfit would be sold back at 100% on
     * the strength of the consumed one's receipt. So a unit the set
     * string removes is charged against this visit's receipts FIRST, for
     * every outfit it touched (the receipt of the outfit being bought or
     * sold is not the only one a set string can spend: BYOM:455's `D135`
     * spends an IR Missile's).
     *
     * Shared by both directions (#312): OnSell used to run bare, so its
     * removals left their receipts behind.
     */
    private runSetStringChargingReceipts(setString: string,
        prefix: string) {
        // What was aboard as the set string starts, for every outfit
        // with a receipt from this visit.
        const ownedBefore = new Map([...this.visitPurchases.keys()]
            .map(id => [id, this.owned(id)] as const));
        this.runSetString(setString, prefix);
        for (const [id, before] of ownedBefore) {
            const removed = before - this.owned(id);
            if (removed > 0) {
                this.visitPurchases.set(id,
                    Math.max(0, this.visitPurchases.get(id) - removed));
            }
        }
    }

    /** Applies one unit's purchase: charge, count, ModType 21, OnPurchase. */
    private applyBuy(outfit: OutfitData, units = 1) {
        // Charge the item's price. Callers gate on canBuyOutfit (which
        // includes affordability), so this never drives credits negative.
        // `units` > 1 is the side-effect-free bulk path (see bulkBuy):
        // the OnPurchase / legal-record hooks below run ONCE per call, so
        // callers must pass units=1 for outfits that have them
        // (hasPurchaseSideEffects).
        // The same price the grid quotes and canBuyOutfit checked against
        // (ship-mass-proportional for oütf 0x0200, hence the hull).
        this.credits.credits -= outfitPrice(outfit, this.shipData) * units;
        this.outfits.set(outfit.id, this.owned(outfit.id) + units);
        // Record the same-visit purchase: the receipt a full refund above
        // the count on entry needs (see applySell).
        this.visitPurchases.set(outfit.id,
            this.visitPurchases.get(outfit.id) + units);
        // ModType 21: buying the outfit cleans (raises to at least 0)
        // the player's legal record in every system of the ModVal govt,
        // or in every system when ModVal is -1. Applies once, at
        // purchase.
        if (outfit.cleanLegalRecord !== null) {
            const geography = MissionUniverse.shared(this.simulationData)
                .legalGeography();
            if (outfit.cleanLegalRecord === -1) {
                cleanRecords(this.records, geography, 'all', undefined);
            } else {
                // The gövt number resolves stock-first under the outfit's
                // own writer prefix, like every other numbered reference
                // in this file (see runSetString's resolveId): a plug-in
                // outfit clearing the record with a plug-in gövt used to
                // look for `nova:<n>` and clear nothing.
                const govtId = resolveNumberedResource(outfit.cleanLegalRecord,
                    setStringPrefix(outfit),
                    id => this.govts.some(([g]) => g === id));
                cleanRecords(this.records, geography, 'govt',
                    this.govts.find(([id]) => id === govtId)?.[1]);
            }
        }
        // ModType 16: a map is information, not equipment. Buying it
        // reveals everything within ModVal jumps of the system being
        // shopped in and then comes straight back off the ship, so the
        // player is charged once and can buy it again later somewhere
        // else. See map_outfit.ts for the whole rule and its evidence.
        if (outfit.map !== null) {
            this.mapBoughtThisVisit = true;
            this.applyMapPurchase(outfit.map);
            this.outfits.set(outfit.id,
                Math.max(0, this.owned(outfit.id) - units));
            this.visitPurchases.set(outfit.id,
                Math.max(0, this.visitPurchases.get(outfit.id) - units));
        }
        // ModType 43: a paint is used up as it is bought. It sets the
        // ship's colour, the last one bought winning, and is never aboard,
        // so it leaves no receipt, nothing to sell, and can be bought again
        // (reference "Paint, bombs, ...", wave 55, finding 3). A copy
        // already aboard (an older save, a Gxxx grant) is left alone.
        if (outfit.paintColor !== null) {
            this.transaction?.paintShip(paintFromModVal(outfit.paintColor));
            this.outfits.set(outfit.id,
                Math.max(0, this.owned(outfit.id) - units));
            this.visitPurchases.set(outfit.id,
                Math.max(0, this.visitPurchases.get(outfit.id) - units));
        }
        // Units the OnPurchase removes are charged against this visit's
        // receipts (see runSetStringChargingReceipts).
        this.runSetStringChargingReceipts(outfit.onPurchase,
            setStringPrefix(outfit));
        // oütf 0x0010: "Remove any items of this type after purchase
        // (useful for permits and other intangible purchases)" (Bible
        // ~:1966). The price is paid and the OnPurchase has run; the item
        // itself never stays aboard — so it cannot be sold back, and its
        // Max of 1 does not stop the player buying it again (stock 236
        // "Fuel Transfer"). Counted down rather than deleted outright: an
        // `H` change in the OnPurchase may already have dropped it.
        if (outfit.removeAfterPurchase && outfit.paintColor === null) {
            this.outfits.set(outfit.id,
                Math.max(0, this.owned(outfit.id) - units));
            this.visitPurchases.set(outfit.id,
                Math.max(0, this.visitPurchases.get(outfit.id) - units));
        }
        // ...and, whatever happened above, never a receipt for more units
        // than are aboard.
        const owned = this.owned(outfit.id);
        if (this.visitPurchases.get(outfit.id) > owned) {
            this.visitPurchases.set(outfit.id, owned);
        }
        if (owned <= 0) {
            this.outfits.delete(outfit.id);
        }
    }

    /**
     * Reveals the systems a just-bought map covers, measured from the
     * system this outfitter is in. No-op without a stellar context (a
     * headless test outfitter), which has no system to measure from.
     */
    private applyMapPurchase(modVal: number) {
        const universe = MissionUniverse.shared(this.simulationData);
        const planetId = this.planetData?.id;
        const systemId = planetId === undefined
            ? undefined : universe.systemIdOfPlanet(planetId, this.controlBits);
        if (systemId === undefined) {
            return;
        }
        applyMapOutfit(modVal, systemId, universe, undefined,
            this.controlBits);
    }

    /**
     * Applies one unit's sale, count, and OnSell. A sale while more units
     * are aboard than when the visit opened is refunded in full (100% of
     * the price); otherwise the player recovers the 50% pre-owned resale
     * value (sellRefund; reference "Outfit resale (R9), wave 36"). A bulk
     * sell that spans both (3 bought this visit, 5 sold) splits as the
     * per-unit loop calls this repeatedly.
     */
    private applySell(outfit: OutfitData) {
        const refund = sellRefund(outfit, {
            owned: this.owned(outfit.id),
            countOnEntry: this.countOnEntry.get(outfit.id) ?? 0,
            boughtThisVisit: this.visitPurchases.get(outfit.id),
        }, this.shipData);
        this.credits.credits += refund.credited;
        this.visitPurchases.set(outfit.id, refund.boughtThisVisit);
        this.outfits.set(outfit.id, Math.max(0, this.owned(outfit.id) - 1));
        if (this.owned(outfit.id) === 0) {
            this.outfits.delete(outfit.id);
        }
        if ((outfit.physics.freeCargo ?? 0) > 0) {
            this.dropFreightOverHold();
        }
        // The unit sold is already off the ship and its receipt settled
        // above, so only what the OnSell itself removes is charged.
        this.runSetStringChargingReceipts(outfit.onSell,
            setStringPrefix(outfit));
    }

    /**
     * THE MASS TRICK's other half: a hold-granting outfit sold from under
     * the freight (the room's default `massTrick: 'original'` lets it go;
     * canSellOutfit) DESTROYS the freight the hold left cannot take.
     * MEASURED (reference "Selling cargo expansions below zero
     * (masstrick)"): 20 t of food in a 25 t hold, two Cargo Expansions
     * sold, 5 t of food left in the 5 t hold; no credits for the 15 t
     * lost. A hold below zero takes nothing. Cut as the shipyard cuts a
     * trade-in's hold (shipyard_rules cargoForNewShip, measured R11):
     * every commodity by the same fraction, floored, mission cargo never
     * (GUESS for a mixed hold: the run carried one commodity).
     */
    private dropFreightOverHold() {
        const cargo = this.missionSession?.state.cargo;
        const context = this.makeContext();
        if (!cargo || !context) {
            return;
        }
        const capacity = Math.max(0, freeCargo(context));
        if (cargoUsed(cargo) <= capacity) {
            return;
        }
        const kept = cargoForNewShip(cargo, capacity);
        cargo.clear();
        for (const [key, tons] of kept) {
            cargo.set(key, tons);
        }
    }

    /** The modal "Okay" alert shown on sell refusals, for headless tests. */
    get sellRefusalAlert(): AlertConfirmDialog {
        return this.sellAlert;
    }

    /**
     * The original outfitter's denial captions, shown persistently at the
     * bottom of the right info pane while a denied selection is
     * highlighted, with the Buy button greyed.
     *
     * MEASURED (reference "Outfitter refusal captions", 2026-11-30):
     * Only four capacity/hardpoint/mass buy refusals print in the right
     * pane:
     *  - no free gun/turret hardpoint, or `maxAmmo > 0` ammo with 0
     *    launchers (`owned === 0`): "Can't have any of this item!"
     *  - max count reached, launchers full, or no free hardpoint
     *    (`owned > 0`): "Can't have any more!"
     *  - insufficient free mass (`owned === 0` / `> 0`):
     *    "Can't hold any of this item!" / "Can't hold any more!"
     *
     * Failed Require, Availability, credits, cargo (Mass Expansion leaving
     * less hold than cargo aboard), unstocked 0x0800 items, and map-bought-
     * this-visit grey Buy with a BLANK right pane.
     *
     * `noMassExpansions` stays behind the "Explain refused mass expansions"
     * enhancement toggle (off = blank, as measured in `idamass`).
     */
    private buyCaption(outfit: OutfitData, context: OutfitterContext,
        reason: BuyDenialReason): string {
        // A capacity refusal captions the item even when an earlier gate
        // (Require, Availability, the day roll) refuses it first: the
        // Thunderhead with neither its licence nor a bay reads "Can't have
        // any of this item!" (reference finding 2). Max is left out: the
        // write-up's Require rows (owned 0 and 1) were blank, and which
        // Max that kit item had is not recorded.
        if (reason === 'require' || reason === 'availability'
            || reason === 'notAvailableToday') {
            const capacity = capacityDenial(outfit, context);
            if (capacity && !capacity.allowed
                && capacity.reason !== 'maxCount') {
                reason = capacity.reason;
            }
        }
        return this.denialCaption(reason, context.outfits.get(outfit.id) ?? 0);
    }

    private denialCaption(reason: BuyDenialReason, owned: number): string {
        switch (reason) {
            case 'maxCount':
                return "Can't have any more!";
            case 'needsLauncher':
            case 'gunHardpoints':
            case 'turretHardpoints':
                return owned > 0
                    ? "Can't have any more!"
                    : "Can't have any of this item!";
            case 'mass':
                return owned > 0
                    ? "Can't hold any more!"
                    : "Can't hold any of this item!";
            case 'noMassExpansions':
                return enhancementEnabled('enhMassExpansionCaption')
                    ? NO_MASS_EXPANSIONS_CAPTION : '';
            case 'require':
            case 'availability':
            case 'notAvailableToday':
            case 'notStocked':
            case 'mapBoughtThisVisit':
            case 'cargo':
            case 'credits':
                return '';
        }
    }

    /**
     * Money moved from OUTSIDE the outfitter while it is open — the status
     * bar's debug grant, through LandedTransaction.applyExternalCredits
     * (the Spaceport forwards onCreditsChanged here). The working balance
     * already holds it; re-read the "You Have:" line and the Buy/Sell
     * gates so the pane, the status bar and the afford check agree.
     */
    creditsChanged() {
        if (this.container.visible && this.visit) {
            this.refreshTradeState();
        }
    }

    /** Refreshes the "You Have:" line from the working credit balance. */
    private updateCreditsText() {
        this.text.count.text = formatPrice(this.credits.credits);
    }

    private refreshTradeState() {
        this.updateCreditsText();
        const outfit = this.itemGrid?.selection;
        const context = this.makeContext();
        if (!outfit || !context) {
            this.buttons.buy.state = 'grey';
            this.buttons.sell.state = 'grey';
            return;
        }
        const buyCheck = canBuyOutfit(outfit, context);
        const sellCheck = canSellOutfit(outfit, context);
        this.buttons.buy.state = buyCheck.allowed ? 'normal' : 'grey';
        // Modal sell refusals (negativeFreeMass, ammoAboard, etc.) leave Sell
        // enabled and pop an "Okay" alert on click; permanent/unowned
        // refusals grey Sell with no caption (reference 2026-11-30).
        this.buttons.sell.state = sellCheck.allowed
            || isModalSellRefusal(sellCheck.reason) ? 'normal' : 'grey';
        // Sell refusals never print in the right info pane.
        this.text.status.text = buyCheck.allowed
            ? ''
            : this.buyCaption(outfit, context, buyCheck.reason);
    }

    private buyOutfit(click?: ButtonClick) {
        if (click?.option) {
            // Option+click: the bulk quantity dialog.
            void this.bulkBuy();
            return;
        }
        const outfit = this.itemGrid?.selection;
        const context = this.makeContext();
        if (!outfit || !context) {
            return;
        }

        const buyCheck = canBuyOutfit(outfit, context);
        if (!buyCheck.allowed) {
            if (this.debugOverride(click, buyCheck.message)) {
                // Fall through: the purchase goes ahead regardless.
            } else {
                // The persistent caption and greyed button already explain.
                this.refreshTradeState();
                return;
            }
        }

        this.applyBuy(outfit);
        this.refreshGrid();
        this.setFreeMassText();
        this.refreshTradeState();
        this.leaveIfAsked();
    }

    /**
     * An OnPurchase / OnSell `Qxxx` ejects the player AT ONCE, straight
     * from the outfitter: no Done, no further dialog (MEASURED, reference
     * "M / N without Q while landed (ncbops)", run `viking_mq`: gone within
     * 1.5 s of the Buy). The outfitter closes as its Done would, and the
     * spaceport departs behind it (spaceport.ts departIfAsked).
     */
    private leaveIfAsked(): void {
        if (this.transaction?.mustLeave && this.container.visible) {
            this.done();
        }
    }

    /**
     * The option-click bulk buy: a quantity dialog prefilled with the
     * most the checks allow (never above QUANTITY_DIALOG_LIMIT, 32000),
     * then that many unit purchases, each re-checked (OnPurchase effects
     * can change what a later unit is allowed to do).
     *
     * An entry above the prefill is REFUSED and the prefill put back,
     * selected (overMax 'reset'), not clamped: MEASURED for the 32000
     * limit, Buy and Sell alike (reference "Outfitter bulk-buy limit
     * (qtycap)": 32001, 40000 and 100000 bought nothing). That a
     * mass- or credit-bound prefill is refused the same way is inferred
     * from the same native dialog in the trade center (tradeqty), which
     * refuses any entry above its prefill.
     */
    private async bulkBuy() {
        const outfit = this.itemGrid?.selection;
        const context = this.makeContext();
        if (!outfit || !context) {
            return;
        }
        const max = maxBuyCount(outfit, context);
        if (max <= 0) {
            const check = canBuyOutfit(outfit, context);
            if (!check.allowed) {
                this.text.status.text = this.buyCaption(outfit, context,
                    check.reason);
            }
            return;
        }
        const quantity = await this.quantityDialog.show(
            { verb: 'Buy', initial: max, max, overMax: 'reset' });
        if (!quantity) {
            return;
        }
        let bought = 0;
        if (!hasPurchaseSideEffects(outfit)) {
            // No per-unit side effects (ammo, plain equipment): the gates
            // are monotone in count, so the quantity the dialog clamped to
            // (via maxBuyCount) is buyable as a block. One re-check against
            // the live context, then one bulk apply — not 2000 rounds of
            // makeContext + canBuyOutfit + applyBuy, which lagged the game
            // for half a second on a big ammo buy.
            const live = this.makeContext();
            const n = live ? Math.min(quantity, maxBuyCount(outfit, live)) : 0;
            if (n > 0) {
                this.applyBuy(outfit, n);
                bought = n;
            }
        } else {
            while (bought < quantity) {
                const step = this.makeContext();
                if (!step || !canBuyOutfit(outfit, step).allowed) {
                    break;
                }
                this.applyBuy(outfit);
                bought++;
            }
        }
        this.refreshGrid();
        this.setFreeMassText();
        this.refreshTradeState();
        if (bought > 0 && !this.text.status.text) {
            this.text.status.text = `Bought ${bought} x ${displayName(outfit.name)}.`;
        }
        this.leaveIfAsked();
    }

    private sellOutfit(click?: ButtonClick) {
        if (click?.option) {
            // Option+click: the bulk quantity dialog.
            void this.bulkSell();
            return;
        }
        const outfit = this.itemGrid?.selection;
        const context = this.makeContext();
        if (!outfit || !context) {
            return;
        }

        const check = canSellOutfit(outfit, context);
        if (!check.allowed) {
            // Selling something not aboard is meaningless even for debug.
            if (!(check.reason !== 'notOwned'
                && this.debugOverride(click, check.message))) {
                if (isModalSellRefusal(check.reason) && !this.sellAlert.shown) {
                    void this.sellAlert.show(check.message, 'Okay');
                }
                return;
            }
        }

        this.applySell(outfit);
        this.refreshGrid();
        this.setFreeMassText();
        this.refreshTradeState();
        this.leaveIfAsked();
    }

    /**
     * The shift+click DEBUG override (DEBUG_FLAGS.tradeOverride): a refused
     * buy/sell goes through anyway and the status line says so, naming the
     * rule it overrode. Display-local: it only changes what this player asks
     * for; the resulting outfit state reaches the sim the normal way.
     */
    private debugOverride(click: ButtonClick | undefined,
        refusal: string): boolean {
        if (!DEBUG_FLAGS.tradeOverride || !click?.shift) {
            return false;
        }
        this.text.status.text = `DEBUG override (shift+click): ${refusal}`;
        return true;
    }

    /**
     * The option-click bulk sell: prefilled with everything owned that
     * may go, up to QUANTITY_DIALOG_LIMIT (32767 owned offered 32000 in
     * the original); more than that is refused, as in bulkBuy.
     */
    private async bulkSell() {
        const outfit = this.itemGrid?.selection;
        const context = this.makeContext();
        if (!outfit || !context) {
            return;
        }
        const max = maxSellCount(outfit, context);
        if (max <= 0) {
            const check = canSellOutfit(outfit, context);
            if (!check.allowed && isModalSellRefusal(check.reason)
                && !this.sellAlert.shown) {
                void this.sellAlert.show(check.message, 'Okay');
            }
            return;
        }
        const quantity = await this.quantityDialog.show(
            { verb: 'Sell', initial: max, max, overMax: 'reset' });
        if (!quantity) {
            return;
        }
        let sold = 0;
        while (sold < quantity) {
            const step = this.makeContext();
            if (!step || !canSellOutfit(outfit, step).allowed) {
                break;
            }
            this.applySell(outfit);
            sold++;
        }
        this.refreshGrid();
        this.setFreeMassText();
        this.refreshTradeState();
        if (sold > 0 && !this.text.status.text) {
            this.text.status.text = `Sold ${sold} x ${displayName(outfit.name)}.`;
        }
        this.leaveIfAsked();
    }

    private setOutfitSelected(outfitTile: ItemTile<OutfitData> | undefined) {
        // Set Picture
        this.pictContainer.removeChildren();
        this.descriptionPane.setText("");
        this.text.price.text = "";
        this.text.status.text = "";
        this.setMassRowsShown(false);
        // With nothing selected the original leaves the price pane EMPTY:
        // no "Item Price:" / "You Have:" until a tile is picked
        // (outfitter/earth_outfitter.png and the R8 wave-5 fullscreen
        // 03-outfitter.png, both opened with no selection). The shipyard's
        // own price block already behaves this way.
        for (const line of [this.text.itemPrice, this.text.price,
            this.text.youHave, this.text.count]) {
            line.visible = outfitTile !== undefined;
        }

        if (!outfitTile) {
            return;
        }

        if (outfitTile.largePict) {
            this.pictContainer.addChild(outfitTile.largePict);
        }

        // Set Description
        this.descriptionPane.setText(resolveConditionalBlocks(
            outfitTile.item.desc,
            makeDescTextContext(this.controlBits, playerGender())));

        // Set price text -- the same figure the Buy button charges
        // (outfitter_rules' outfitPrice; no ränk PriceMod, see price_mod.ts;
        // scaled by the docked hull's mass for oütf 0x0200).
        this.text.price.text = formatPrice(
            outfitPrice(outfitTile.item, this.shipData));

        // The tonnage as installed on THIS hull (oütf 0x0400 scales it):
        // the carbon-fibre capture reads "Item Mass: 1 ton" on a mass-25
        // hull for an item whose written Mass is also 1, which the
        // max(Mass, floor(...)) rule in installedOutfitMass reproduces.
        const mass = installedMass(outfitTile.item, this.shipData);
        if (mass > 0) {
            // Set mass text
            this.text.mass.text = formatMass(mass);
            this.setFreeMassText();
            this.setMassRowsShown(true);
        }
        this.refreshTradeState();
    }

    /** Turns the Item Mass / Available rows on or off for the selection. */
    private setMassRowsShown(shown: boolean) {
        this.massRowsShown = shown;
        this.text.status.relayout();
    }

    /**
     * The highest the caption may start: CAPTION_ROW_CLEARANCE under the
     * lowest readout row on show -- "Available:" with the mass rows,
     * "You Have:" without.
     */
    private captionCeiling(): number {
        const lowestRow = this.text?.freeMass.visible
            ? INFO_ROWS.available : INFO_ROWS.youHave;
        return lowestRow + CAPTION_ROW_CLEARANCE;
    }

    /**
     * Gives a caption too long for the room under the mass rows (three
     * lines or more: the sell refusals, "Can't sell that item, because
     * your ship would have negative free mass afterwards." and the
     * launcher's "You need to sell 120 units of ammunition before you can
     * sell your Pyrogenesis L18 Launcher.") the rows' place, rather than
     * print it over or against them, or under the box's bottom rule. Every
     * caption the shops can show fits in the room left (at most four
     * lines; five fit under "You Have:").
     */
    private fitMassRows(lines: number) {
        if (!this.text) {
            // PaneCaption lays itself out once while the text record that
            // holds it is still being built.
            return;
        }
        const visible = this.massRowsShown && captionFits(lines,
            INFO_ROWS.status, BODY_LINE_HEIGHT,
            INFO_ROWS.available + CAPTION_ROW_CLEARANCE);
        for (const row of [this.text.itemMass, this.text.mass,
            this.text.availableMass, this.text.freeMass]) {
            row.visible = visible;
        }
    }

    private setFreeMassText() {
        const context = this.makeContext();
        if (context) {
            this.text.freeMass.text = formatAvailableMass(freeMass(context));
        }
    }

    override async show(input: Entity): Promise<Entity> {
        // The visit's savepoint on the landing's transaction — or, shown
        // standalone, on a transaction of this shop's own over `input`.
        // Opened before setInput seeds the views from it; a failure means
        // no visit (the bar and the BBS refuse the same way).
        try {
            if (!this.transaction) {
                // The planet id only feeds offer context (Sxxx destination
                // resolution); the entity carries the accepted-at stellar,
                // so a placeholder is fine for a standalone visit.
                this.transaction = await LandedTransaction.open(input,
                    this.simulationData,
                    MissionUniverse.shared(this.simulationData),
                    this.planetData?.id ?? '<outfitter>');
                this.ownsTransaction = true;
            } else {
                // The per-hull facts an OnPurchase's mission operators
                // gate on (capacity, Contribute, the payroll) as of now.
                await this.transaction.refresh();
            }
        } catch (e) {
            console.warn('Outfitter mission session unavailable:', e);
            return input;
        }
        if (!this.alive) {
            // Torn down while the visit was opening: nothing to show, and
            // nothing was edited yet.
            return input;
        }
        // An OnPurchase `Hxxx` changes the ship through the transaction;
        // this visit follows the new hull (see followShipChange).
        this.stopFollowingShipChanges?.();
        this.stopFollowingShipChanges = this.transaction.onShipChanged(
            ship => this.followShipChange(ship));
        this.visit = this.transaction.savepoint('outfitter');
        return super.show(input);
    }

    protected override setInput(input: Entity) {
        super.setInput(input);
        // A fresh visit: an empty search, shown when the enhancement is on.
        this.search.open(enhancementEnabled('enhShopSearch'));
        // A fresh visit: clear same-visit purchase tracking so no prior
        // visit's purchases still qualify for the full refund, and take the
        // count on entry the full refund is judged against (GUESS: the
        // outfitter's opening, not the landing; wave 36).
        this.visitPurchases.clear();
        this.mapBoughtThisVisit = false;
        this.countOnEntry = new Map(this.outfits);
        this.updateCreditsText();
        this.shipData = undefined;
        const shipId = input.components.get(ShipComponent)?.id;
        if (shipId) {
            this.simulationData.data.Ship.get(shipId).then(shipData => {
                // Ignore stale loads after the input changes, and a load
                // that lands after the world was torn down.
                if (this.input === input && this.alive) {
                    this.shipData = shipData;
                    this.refreshGrid();
                    this.setFreeMassText();
                    this.refreshTradeState();
                }
            });
        }
        this.text.status.text = "";
        this.refreshGrid();
    }

    /**
     * The live working state for the docked status bar: the not-yet-committed
     * credit balance, so the bar's Credits readout follows each buy/sell
     * before Done commits it. (Cargo capacity can shift with a freeCargo
     * outfit, but that is left to the entity baseline.)
     */
    dockedStatus(): DockedLiveStatus {
        // No visit (it failed to open): nothing to override, so the bar
        // reads the entity.
        return { credits: this.transaction?.credits.credits };
    }

    /**
     * Done: the visit's edits become the landing's. Releasing the
     * savepoint is what writes the entity when this was the outermost
     * visit (always, for the venues) — outfits, bits, records, and any
     * mission / cargo / credits / date change an Sxxx/Axxx/Fxxx caused,
     * the credits as a delta over whatever else moved the balance
     * meanwhile (landed_transaction.ts, credit_commit.ts).
     */
    protected override done() {
        if (this.sellAlert.shown) {
            this.sellAlert.cancel();
        }
        this.search.close();
        this.stopFollowingShipChanges?.();
        this.stopFollowingShipChanges = undefined;
        if (this.transaction && this.visit) {
            this.transaction.release(this.visit);
        }
        this.visit = undefined;
        if (this.ownsTransaction) {
            this.transaction = undefined;
            this.ownsTransaction = false;
        }
        super.done();
    }
}

/**
 * A tonnage as the outfitter's info pane prints it. Singular for exactly
 * one ton: outfitter/earth_outfitter_carbon_fiber_cant_hold_any_more.png
 * reads "Item Mass:  1 ton" against "Available:  0 tons" in the same
 * pane, so the plural is not unconditional.
 */
export function formatMass(m: number) {
    return `${m.toLocaleString()} ${m === 1 ? 'ton' : 'tons'}`;
};

/**
 * The "Available:" line: the hull's free mass, FLOORED AT 0. A shipyard
 * purchase carries every persistent outfit across whatever it weighs, so a
 * hull can be left over-full; the original then reads "Available: 0 tons"
 * (a Starbridge's 15 t Fed Cloaking Device carried onto an 8 t Shuttle, and
 * still 0 after selling 3 t: docs/reference_experiments.md, "Persistent
 * heavy outfits across a ship purchase"). Buying stays refused against the
 * real, negative figure (outfitter_rules canBuy).
 */
export function formatAvailableMass(free: number) {
    return formatMass(Math.max(0, free));
}
