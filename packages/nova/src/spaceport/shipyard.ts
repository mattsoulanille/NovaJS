import { OutfitData } from 'novadatainterface/outfit_data';
import { ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import * as PIXI from 'pixi.js';
import { Observable } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { CarriedEscortEntry } from '../nova_plugin/escorts/index.js';
import { OutfitsStateComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import {
    ControlBitsComponent, makeDescTextContext, playerGender, resolveConditionalBlocks,
} from '../nova_plugin/ncb/index.js';
import { MissionUniverse } from './mission_universe.js';
import { Button } from './button.js';
import { ItemGrid, ItemTile } from './item_grid.js';
import { LandedTransaction, Savepoint } from './landed_transaction.js';
import { Menu } from './menu.js';
import { BODY_LINE_HEIGHT, FONT } from './outfitter.js';
import { PaneCaption } from './pane_caption.js';
import { ScrollArrow } from './scroll_arrow.js';
import { ScrollTextPane, shopDescriptionPane } from './scroll_text_pane.js';
import { ShopSearchField } from './shop_search.js';
import { enhancementEnabled } from '../enhancements.js';
import { isOptionHeld, optionHeldChanges } from '../modifier_keys.js';
import { ShipInfoDialog } from './ship_info.js';
import { HangarDialog } from './hangar_dialog.js';
import { buyAndKeep, canBuyAndKeep } from './ship_storage.js';
import { ButtonClick } from './button.js';
import {
    SHIPYARD_BUTTONS,
    SHIPYARD_PRICE_COLUMNS,
    SHIPYARD_PRICE_LABELS,
    SHIPYARD_PRICE_ROWS,
    SHIPYARD_SCROLL_ARROWS,
    ShipyardButtonSpec,
    shipyardRailLayout,
    ShipyardPriceReadout,
    shipyardPriceReadout,
} from './shipyard_content.js';
import {
    buildPurchasedShip,
    canBuyShip,
    deployedUnitCount,
    isOwnShipClass,
    purchaseContextFrom,
    runShipTradeSetStrings,
    ShipPurchaseContext,
} from './shipyard_rules.js';
import {
    playerDiscovery, PlayerNamesComponent,
} from '../nova_plugin/player/index.js';
import { ShipNamePrompt } from './ship_name_prompt.js';
import { DeployedOutfitCounts } from './deployed_outfits.js';
import { shipGateContext } from './ship_gate_context.js';
import { loadEachOrSkip } from './skip_failed_loads.js';
import {
    canBuyShip as canBuyStockShip,
    ShipyardContext,
    ShipyardStellar,
    visibleShips,
} from './shipyard_stock_rules.js';

/**
 * The shop frame the shipyard draws in: PICT 8501, the frame the hire
 * escort dialog and the hangar share, NOT the outfitter's 8502 (Matthew
 * 2026-11-28: the shipyard was on the outfitter's background). The two
 * frames' panes are within a few pixels of each other but their metal
 * differs, and matching each against the originals settles it: the
 * rail of shipyard/earth_spaceport.png is 8501 placed at (578, 379)
 * (mean RGB error 49 against 93 for 8502), and that of
 * outfitter/earth_outfitter.png is 8502 (55 against 90).
 */
export const SHIPYARD_PICT = 'nova:8501';

/**
 * The status line under a buyable ship while ship storage is on: how to buy
 * without trading the current ship in (buyShip).
 */
export const KEEP_HINT =
    'Option-click Buy Ship to keep your ship in storage (no trade-in).';

/**
 * KEEP_HINT's counterpart for the class the player already flies, whose
 * Buy Ship is greyed (the original's, which says nothing) until Option is
 * held: then a buy-and-keep buys a second one.
 */
export const OWN_SHIP_HINT =
    'You fly this ship. Option-click Buy Ship to buy another and keep '
    + 'yours in storage.';

/**
 * The row of the shipyard caption's last line, in dialog coordinates: one
 * line above the description pane's foot (its interior ends at y 116,
 * SHOP_DESCRIPTION_PANE), where the one-line caption has always sat.
 */
export const SHIPYARD_CAPTION_ROW = 100;

/**
 * The caption under the description for a refused hull. The original greys
 * Buy Ship and says NOTHING for a hull the player cannot afford or whose
 * Require is unmet (reference "Ryll shipyard prices (ryllprices)": the
 * Viper at 73,190 with 25,000 credits, the IDA Frigate without its
 * licences, a blank pane under both), as its outfitter does for the same
 * two refusals (reference "Outfitter refusal captions"). Other refusals
 * keep their caption (unmeasured), and so does ship storage's buy-and-keep,
 * a NovaJS enhancement with no original to match.
 */
export function shipyardRefusalCaption(
    check: { allowed: true } | { allowed: false, reason: string,
        message: string },
    keep = false): string {
    if (check.allowed) {
        return '';
    }
    if (check.reason === 'require' || (check.reason === 'credits' && !keep)) {
        return '';
    }
    return check.message;
}

export class Shipyard extends Menu<Entity> {
    private pictContainer = new PIXI.Container();
    itemGrid?: ItemGrid<ShipData>;
    private shipInfo: ShipInfoDialog;
    /**
     * Every outfit in the game, loaded once in build(). The purchase
     * rules need each owned outfit's price and persistence flag, and the
     * valuation must not depend on which outfits happen to be cached.
     */
    private allOutfits = new Map<string, OutfitData>();
    /** The ShipData of the hull the player is currently flying. */
    private currentShipData?: ShipData;
    /**
     * The docked stellar's tech level / SpecialTech (see setPlanet).
     * Absent means "no shipyard context", under which every ship is stocked
     * (see ShipyardContext.planet — the same fallback the outfitter
     * uses so headless tests stay free of stellar boilerplate).
     */
    private planet?: ShipyardStellar;
    /** The docked stellar's global id, for the deterministic
     * BuyRandom roll. */
    private stellarId?: string;
    /**
     * The spaceport's owned-but-not-aboard provider, set once per landing
     * (Spaceport.setDeployedOutfitCounts). Resolved fresh on every
     * purchaseContext() call rather than snapshotted, because a fighter can
     * still be shot down or touch down mid-visit.
     */
    private deployedOutfitCounts?: DeployedOutfitCounts;
    /**
     * The landing's transaction (landed_transaction.ts), attached by the
     * Spaceport. The shipyard keeps no working copy of its own: it prices
     * and charges from the live entity at the click, which at the shipyard
     * IS the landing's flushed working copy (every other venue released
     * before this one opened), and hands the transaction the new hull to
     * re-seed from (adoptPurchasedShip). Optional — a shipyard shown on
     * its own (a grid spec) needs none.
     */
    transaction?: LandedTransaction;
    private visit?: Savepoint;
    /**
     * Told the moment a purchase completes, with the NEW entity — set by
     * the Spaceport (which forwards it to the docked seam, see
     * spaceport.ts's `adoptPurchasedShip`).
     *
     * The menu's returned `show()` promise is NOT enough on its own: it
     * only resolves when the player presses Done, and the client's docked
     * readers (the status bar, the save writer) keep reading the held
     * entity in between. A save taken from the traded-in hull is a save of
     * a ship the player will never fly again, so the swap is announced at
     * the click, not at the exit.
     */
    onShipPurchased?: (ship: Entity, verb?: string) => void;
    /**
     * The hangar (ship storage, hangar_dialog.ts), opened by the Your Ships
     * pill. Its swaps hand new hulls back through {@link adoptHangarHull},
     * which adopts them exactly as a purchase is adopted.
     */
    private hangar: HangarDialog;
    /** The description, clipped to its pane (scroll_text_pane.ts). */
    readonly descriptionPane: ScrollTextPane;
    private hangarButton: Button;
    private text = {
        description: new PIXI.Text("", FONT.normal),
        // The price pane under the ship picture. Labels and values in
        // two columns, in the original's wording and row order — see
        // shipyard_content.ts for the reference shot it is measured
        // against.
        shipPriceLabel: new PIXI.Text(SHIPYARD_PRICE_LABELS.shipPrice,
            FONT.normal),
        shipPrice: new PIXI.Text("", FONT.normal),
        tradeInLabel: new PIXI.Text(SHIPYARD_PRICE_LABELS.tradeIn, FONT.normal),
        tradeIn: new PIXI.Text("", FONT.normal),
        finalPriceLabel: new PIXI.Text(SHIPYARD_PRICE_LABELS.finalPrice,
            FONT.normal),
        finalPrice: new PIXI.Text("", FONT.normal),
        youHaveLabel: new PIXI.Text(SHIPYARD_PRICE_LABELS.youHave, FONT.normal),
        youHave: new PIXI.Text("", FONT.normal),
        // The denial caption, mirroring the outfitter's status line, at
        // the description pane's foot: its last line on the row a one-line
        // caption has always used (ink at screen y 642), so a two-line one
        // ("You must recall your fighters before trading in your ship!")
        // grows upward instead of running under the pane's bottom edge
        // (y 116 here, screen 656). pane_caption.ts.
        status: new PaneCaption({ ...FONT.normal, wordWrapWidth: 145 },
            { lastLineTop: SHIPYARD_CAPTION_ROW, pitch: BODY_LINE_HEIGHT }),
    }
    private buttons: { info: Button, buy: Button, done: Button };
    /**
     * KEEP_HINT, under the description: bottom-anchored on the pane's last
     * line, so its two lines rise into the pane rather than run into the
     * button rail (the status caption above sits one line lower).
     */
    private keepHint = new PIXI.Text(KEEP_HINT,
        { ...FONT.normal, wordWrapWidth: 196 });
    /**
     * The grid's scroll arrows. The original's shipyard has the same
     * pair as the outfitter, 7px left and a pixel higher (sphere centres
     * (731, 678.5) and (761, 678.5) on the R8 wave-5 05-shipyard.png),
     * shown greyed over a list that fits on one page. We drew none, so
     * a stock longer than 20 hulls could only be reached by keyboard.
     */
    /**
     * "Please name your new <ship>:" (ship_name_prompt.ts), asked by Buy
     * Ship once the purchase is allowed. Public for headless driving.
     */
    readonly namePrompt: ShipNamePrompt;
    /** A purchase is waiting on the name prompt. */
    private naming = false;
    private scrollUpArrow = new ScrollArrow(this.displayAssets, 'up');
    private scrollDownArrow = new ScrollArrow(this.displayAssets, 'down');
    /** The search field over the grid (shop_search.ts). */
    private search = new ShopSearchField();

    constructor(displayAssets: DisplayAssetDataInterface,
        simulationData: SimulationGameDataInterface,
        controlEvents: Observable<ControlEvent>) {
        super(displayAssets, simulationData, SHIPYARD_PICT, controlEvents,
            /* modal */ true);
        this.container.name = 'Shipyard';
        // Captions, widths and positions measured against the original
        // (shipyard_content.ts). The middle pill says "Buy Ship" and is
        // wider than Info, as the reference shows.
        const makeButton = (spec: ShipyardButtonSpec) => new Button(
            displayAssets, spec.label, spec.width, { x: spec.x, y: spec.y });
        const buttons = {
            info: makeButton(SHIPYARD_BUTTONS.info),
            buy: makeButton(SHIPYARD_BUTTONS.buy),
            done: makeButton(SHIPYARD_BUTTONS.done),
        };
        this.buttons = buttons;
        this.addButtons(buttons);

        buttons.info.click.subscribe(() => void this.showInfo());

        const arrows = SHIPYARD_SCROLL_ARROWS;
        this.scrollUpArrow.container.position.set(arrows.up.x, arrows.up.y);
        this.scrollDownArrow.container.position.set(arrows.down.x,
            arrows.down.y);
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
        // The search field (NovaJS Enhancements, "Shop search"): on the
        // frame's bottom rail under the grid, where depends on whether the
        // Your Ships pill is up (shipyardRailLayout; placed per visit in
        // setInput).
        this.container.addChild(this.search.container);
        this.search.query.subscribe(query => {
            this.itemGrid?.setFilter(query);
            this.updateArrows();
        });
        // Option-click asks the same prompt and makes the same purchase
        // (wave 16, finding 4).
        buttons.buy.click.subscribe(click => void this.buyShip(click));
        buttons.done.click.subscribe(this.done.bind(this));

        this.shipInfo = new ShipInfoDialog(displayAssets, simulationData,
            controlEvents);
        this.container.addChild(this.shipInfo.container);
        this.namePrompt = new ShipNamePrompt(controlEvents);

        // The only place the pill is ever shown (it is hidden while ship
        // storage is off).
        this.hangarButton = makeButton(shipyardRailLayout(true).hangar!);
        this.hangarButton.click.subscribe(() => void this.showHangar());
        this.container.addChild(this.hangarButton.container);
        this.hangar = new HangarDialog(displayAssets, simulationData,
            controlEvents);
        this.container.addChild(this.hangar.container);

        this.text.description.position.x = -27;
        this.text.description.position.y = -150;
        // The caption places its own y (PaneCaption).
        this.text.status.position.x = -27;
        this.keepHint.anchor.y = 1;
        this.keepHint.position.set(-27, 116);
        this.keepHint.visible = false;
        this.container.addChild(this.keepHint);

        // The price pane, measured against
        // shipyard/earth_spaceport.png (see shipyard_content.ts for the
        // columns and row rhythm).
        const rows = [
            [this.text.shipPriceLabel, this.text.shipPrice, 'shipPrice'],
            [this.text.tradeInLabel, this.text.tradeIn, 'tradeIn'],
            [this.text.finalPriceLabel, this.text.finalPrice, 'finalPrice'],
            [this.text.youHaveLabel, this.text.youHave, 'youHave'],
        ] as const;
        for (const [label, value, field] of rows) {
            const y = SHIPYARD_PRICE_ROWS[field];
            label.position.set(SHIPYARD_PRICE_COLUMNS.label, y);
            value.position.set(SHIPYARD_PRICE_COLUMNS.value, y);
        }

        for (const t of Object.values(this.text)) {
            this.container.addChild(t);
        }
        // The description clips to its pane (and scrolls, with the "Scroll
        // wheel in text" enhancement): scroll_text_pane.ts.
        this.descriptionPane = shopDescriptionPane(this.text.description,
            'ShipyardDescription');
        this.container.addChild(this.descriptionPane.container);
        // x 175 (not 174): sweeping our capture of this very pane against
        // shipyard/earth_spaceport.png -- both showing the same Shuttle
        // PICT -- bottoms out at dx = -1 (5.9% differing pixels, against
        // 10.0% at dx = 0), i.e. ours sat one pixel left of the original's.
        this.pictContainer.position.x = 175;
        this.pictContainer.position.y = -152.5;
        this.container.addChild(this.pictContainer);
        // NO this.build() here: Menu's constructor already started it (see
        // Menu.buildPromise). Calling it again ran the whole of build()
        // twice and left TWO ItemGrids stacked in the display list, only
        // one of which `this.itemGrid` — and so every later refreshGrid —
        // pointed at; the other kept showing its stale, differently-gated
        // ship list underneath. See shipyard_grid_build_test.ts.
    }

    protected override async build() {
        await super.build();
        await this.loadOutfits();
        const itemGrid = await this.makeShipsGrid();
        this.itemGrid = itemGrid;
        this.container.addChild(itemGrid.container);

        this.itemGrid.drawGrid();
        this.itemGrid.container.position.x = -373;
        this.itemGrid.container.position.y = -153;
        this.itemGrid.activeTile.subscribe(this.setShipSelected.bind(this));
        this.itemGrid.scrolled.subscribe(() => this.updateArrows());
        this.itemGrid.setFilter(this.search.query.value);
        this.updateArrows();

        // Keyboard navigation can scroll the page too.
        this.controls.controls = {
            left: () => { itemGrid.left(); this.updateArrows(); },
            right: () => { itemGrid.right(); this.updateArrows(); },
            up: () => { itemGrid.up(); this.updateArrows(); },
            down: () => { itemGrid.down(); this.updateArrows(); },
            buy: () => void this.buyShip(),
            map: () => this.onMapKey?.(),
            // `y` (the 'hail' action, KeyY) presses Your Ships (Matthew
            // 2026-11-27): ship storage's pill, so nothing while ship
            // storage is off and the pill hidden. Only while the shipyard
            // itself holds the keyboard (its info dialog, the hangar and
            // the search field take it from here).
            hail: () => {
                if (this.hangarButton.container.visible) {
                    this.hangarButton.activate();
                }
            },
            depart: this.done.bind(this),
        };
        // Return presses Done, as in the outfitter (it buys nothing).
        this.controls.defaultButton = this.done.bind(this);
    }

    /** Every ship loaded once, as the grid's pool (see refreshGrid). */
    private allShips: ShipData[] = [];

    private async makeShipsGrid() {
        const ids = (await this.simulationData.ids).Ship;
        // One hull that fails to load is skipped (and logged), not the
        // whole shipyard (#130).
        const ships = await loadEachOrSkip('Shipyard', 'ship', ids,
            id => this.simulationData.data.Ship.get(id, 100));
        this.allShips = ships;
        const itemGrid = new ItemGrid(this.displayAssets,
            visibleShips(ships, this.stockContext()));
        return itemGrid;
    }

    /**
     * The stellar being visited, supplying the tech level / SpecialTech
     * rules that decide which ships this shipyard stocks. Set by the
     * Spaceport once its planet data loads (the shipyard's analogue of
     * outfitter.setPlanet). Absent means "no shipyard context", under
     * which every ship is stocked.
     */
    setPlanet(planet: ShipyardStellar, stellarId: string) {
        this.planet = planet;
        this.stellarId = stellarId;
    }

    /**
     * Repopulates the grid from the current context (docked stellar,
     * control bits, contribute, day). Called from setInput (every time the
     * shipyard opens) so the Availability / Require / per-day BuyRandom
     * gates reflect the player standing here today. Not called from
     * refreshTradeState: repopulating re-emits the active tile, which calls
     * back into refreshTradeState, and the two would recurse (the same
     * reason the outfitter's refreshGrid is separate).
     */
    private refreshGrid() {
        if (!this.itemGrid) {
            return;
        }
        this.itemGrid.setItems(visibleShips(this.allShips,
            this.stockContext()));
        this.updateArrows();
    }

    /** Greys each scroll arrow when the page is already at that end. */
    private updateArrows() {
        this.scrollUpArrow.enabled = this.itemGrid?.canScrollUp ?? false;
        this.scrollDownArrow.enabled = this.itemGrid?.canScrollDown ?? false;
    }

    /**
     * The docked-shipyard gate context (tech, control bits, contribute,
     * day, stellar id) for the current player and day.
     */
    private stockContext(): ShipyardContext {
        // Shared with the bar's hire pool (ship_gate_context.ts), so the
        // two ship shops can never read the player's gate state
        // differently. Ranks contribute too (EVN Bible: rank Contribute
        // "can be used to prevent the player from buying certain items ...
        // until achieving a certain rank"), which for the shipyard is what
        // gates rank-restricted hulls.
        const universe = MissionUniverse.shared(this.simulationData);
        return shipGateContext(this.input, {
            planet: this.planet,
            stellarId: this.stellarId ?? null,
            currentShipData: this.currentShipData,
            getOutfit: id => this.allOutfits.get(id),
            getRank: id => universe.getRank(id),
            getCron: id => universe.getCron(id),
        });
    }

    /** Loads every outfit once, for the trade-in valuation. */
    private async loadOutfits() {
        try {
            const ids = (await this.simulationData.ids).Outfit;
            const outfits = await loadEachOrSkip('Shipyard', 'outfit', ids,
                id => this.simulationData.data.Outfit.get(id));
            this.allOutfits = new Map(outfits.map(o => [o.id, o]));
        } catch (e) {
            console.warn('Failed to load outfits for ship pricing:', e);
        }
    }

    /**
     * The current ship + outfits + credits the purchase rules price
     * against, or undefined while the current hull's data is still
     * loading (in which case no purchase may proceed).
     */
    private purchaseContext(): ShipPurchaseContext | undefined {
        if (!this.currentShipData || !this.input) {
            return undefined;
        }
        // The PriceMod comes off the SAME shipGateContext the grid is built
        // from (ship_gate_context.ts), so the quoted ship price, the amount
        // charged and the bar's hire fee are all bent by one number.
        const stock = this.stockContext();
        return purchaseContextFrom(this.input, this.currentShipData,
            id => this.allOutfits.get(id), this.deployedOutfitCounts,
            stock.priceMod, stock.planet?.techLevel);
    }

    /** See the deployedOutfitCounts field. */
    setDeployedOutfitCounts(counts?: DeployedOutfitCounts) {
        this.deployedOutfitCounts = counts;
    }

    /**
     * The client's landed-escort roster (the live array), the docked
     * player's uuid and the display world, for the hangar's escort
     * operations — set per landing by the Spaceport, like the other venues'
     * (Spaceport.setLandedEscorts).
     */
    private landedEscorts?: () => CarriedEscortEntry[];
    private playerUuid?: string;
    private world?: Iterable<[string, Entity]>;
    setLandedEscorts(roster?: () => CarriedEscortEntry[], playerUuid?: string,
        world?: Iterable<[string, Entity]>) {
        this.landedEscorts = roster;
        this.playerUuid = playerUuid;
        this.world = world;
    }

    /**
     * Synchronous on purpose (no await before Menu.show): a purchase reads
     * the live entity, so the visit's savepoint is all the transaction
     * needs, and a caller that shows and dismisses in one turn keeps
     * working.
     */
    override show(input: Entity): Promise<Entity> {
        this.visit = this.transaction?.savepoint('shipyard');
        const shown = super.show(input);
        // The quote and Buy Ship follow Option LIVE while the shipyard is
        // up (refreshTradeState; modifier_keys.ts).
        const option = optionHeldChanges.subscribe(() => {
            if (this.alive && this.container.visible) {
                this.refreshTradeState();
            }
        });
        return shown.finally(() => option.unsubscribe());
    }

    protected override setInput(input: Entity) {
        super.setInput(input);
        // Ship storage (NovaJS Enhancements, enhancements.ts): OFF hides
        // the Your Ships pill, and the search field gets its spot back.
        const shipStorage = enhancementEnabled('enhShipStorage');
        this.hangarButton.container.visible = shipStorage;
        const { search } = shipyardRailLayout(shipStorage);
        this.search.placeAt(search.x, search.y, search.width);
        // A fresh visit: an empty search, shown when the enhancement is on.
        this.search.open(enhancementEnabled('enhShopSearch'));
        this.text.status.text = "";
        this.currentShipData = undefined;
        const shipId = input.components.get(ShipComponent)?.id;
        if (shipId) {
            this.simulationData.data.Ship.get(shipId).then(shipData => {
                // Ignore stale loads after the input changes.
                if (this.input === input) {
                    this.currentShipData = shipData;
                    this.refreshTradeState();
                }
            }).catch(e => console.warn('Failed to load current ship:', e));
        }
        // The grid's Availability / Require / BuyRandom gates are
        // per-player and per-day, so repopulate it for this player.
        this.refreshGrid();
        this.refreshTradeState();
    }

    /**
     * Re-quotes the price pane, greys the Buy button for a ship the
     * player cannot BUY (stock gate or affordability), and shows the denial
     * caption as the outfitter does for outfits.
     *
     * Every path that can change either the quote or its answer runs
     * this: a new selection (setShipSelected), a new input entity or its
     * ShipData arriving (setInput), and a completed purchase (buyShip) —
     * which is what makes a second trade in the same visit quote against
     * the hull just bought and the credits just spent.
     *
     * The stock gate (tech, availability, require, today's BuyRandom) and
     * the affordability gate are the SAME rules the buy path quotes (in
     * buyShip), so the greyed Buy button and the actual purchase can never
     * disagree.
     */
    private refreshTradeState() {
        const ship = this.itemGrid?.selection;
        const context = this.purchaseContext();
        // Info is greyed until a hull is picked, as Buy Ship is: both
        // pills are dark on the R8 wave-5 05-shipyard.png, which opens
        // with nothing selected.
        this.buttons.info.state = ship ? 'normal' : 'grey';
        this.keepHint.visible = false;
        if (!ship || !context) {
            this.setPriceText(shipyardPriceReadout(ship, context));
            this.buttons.buy.state = 'grey';
            return;
        }
        const stockCheck = canBuyStockShip(ship, this.stockContext());
        const shipStorage = enhancementEnabled('enhShipStorage');
        // While Option is held with ship storage on, a click on Buy Ship
        // is a buy-and-keep (buyShip): the full price, nothing traded in.
        // So for EVERY hull the pane quotes that and Buy Ship follows its
        // rules (canBuyAndKeep), greyed when only the trade-in is
        // affordable, rather than quote a trade-in the click won't make.
        // Releasing Option (or the window losing focus) puts the trade-in
        // quote back. Storage off: Option changes nothing.
        const keep = shipStorage && isOptionHeld();
        // The class you already fly: greyed, its price pane blank and no
        // caption, as in the original (reference "Buy Ship on the class
        // you fly", 2026-11-28; canBuyShip refuses the trade), but live
        // under that buy-and-keep, which buys a second one and stores
        // yours.
        const ownClass = isOwnShipClass(ship, context);
        this.setPriceText(ownClass && !keep ? undefined
            : shipyardPriceReadout(ship, context, keep));
        const check = keep
            ? canBuyAndKeep(ship, context) : canBuyShip(ship, context);
        this.buttons.buy.state =
            (stockCheck.allowed && check.allowed) ? 'normal' : 'grey';
        this.text.status.text = stockCheck.allowed
            ? shipyardRefusalCaption(check, keep)
            : shipyardRefusalCaption(stockCheck);
        // Ship storage's buy-and-keep, said where a buyable hull's denial
        // would otherwise be; for your own class, how to buy it at all.
        this.keepHint.text = ownClass ? OWN_SHIP_HINT : KEEP_HINT;
        this.keepHint.visible = shipStorage && stockCheck.allowed
            && this.text.status.text === ''
            && (ownClass || this.buttons.buy.state === 'normal');
    }

    /**
     * Writes the price pane, or blanks it (labels and all, as the
     * original's empty info pane does) when there is nothing to quote.
     */
    private setPriceText(readout: ShipyardPriceReadout | undefined) {
        const fields = ['shipPrice', 'tradeIn', 'finalPrice', 'youHave'] as const;
        for (const field of fields) {
            this.text[field].text = readout?.[field] ?? "";
            this.text[field].visible = readout !== undefined;
            this.text[`${field}Label` as const].visible = readout !== undefined;
        }
    }

    private setShipSelected(shipTile: ItemTile<ShipData> | undefined) {
        this.pictContainer.removeChildren();
        if (!shipTile) {
            // Nothing selected: clear the description and blank the
            // price pane rather than leave the last ship's quote up.
            this.descriptionPane.setText("");
            this.refreshTradeState();
            return;
        }

        if (shipTile.largePict) {
            this.pictContainer.addChild(shipTile.largePict);
        }

        // Set Description
        this.descriptionPane.setText(resolveConditionalBlocks(
            shipTile.item.desc,
            makeDescTextContext(
                this.input.components.get(ControlBitsComponent) ?? [],
                playerGender())));
        this.refreshTradeState();
    }

    /** Opens the ship info dialog for the selected ship. */
    private async showInfo() {
        const ship = this.itemGrid?.selection;
        if (!ship) {
            return;
        }
        this.controls.unbind();
        // Re-adding moves the dialog to the top of the shipyard's
        // display list, so it draws over the ship grid.
        this.container.addChild(this.shipInfo.container);
        this.search.suspend();
        try {
            await this.shipInfo.show(ship);
        } finally {
            this.search.resume();
        }
        this.controls.bind();
    }

    /**
     * Opens the hangar over the shipyard (ship storage). Every swap inside
     * it is adopted at the click (adoptHangarHull), so on the way out the
     * shipyard only re-quotes against whatever hull is docked now.
     */
    private async showHangar() {
        if (!this.input || !this.hangarButton.container.visible) {
            return;
        }
        this.controls.unbind();
        // Drawn over the grid, like the info dialog. The search field
        // under it lets go of Cmd/Ctrl+F meanwhile (review finding 5).
        this.container.addChild(this.hangar.container);
        this.search.suspend();
        try {
            await this.hangar.show({
                hull: () => this.input,
                stellarId: this.stellarId ?? '',
                fightersOut: () => this.playerFightersOut(),
                adoptHull: (hull, label) => this.adoptHangarHull(hull, label),
                roster: this.landedEscorts,
                playerUuid: this.playerUuid,
                world: this.world ? () => this.world! : undefined,
                setStringOperators: () =>
                    this.transaction?.setStringOperators(),
                // Sell is valued as this port's trade-in is (PriceMod and
                // the tech-level markdown), as the shipyard quotes it.
                prices: () => {
                    const stock = this.stockContext();
                    return {
                        priceMod: stock.priceMod,
                        stellarTechLevel: stock.planet?.techLevel,
                    };
                },
            });
        } finally {
            // A teardown (dismiss) closes the hangar and then destroys the
            // shipyard before this runs: nothing to bind or redraw then
            // (review finding 4).
            if (this.alive) {
                this.search.resume();
                if (this.container.visible) {
                    this.controls.bind();
                }
                // A swap can change what this shipyard stocks (the hull's
                // and its outfits' Contribute bits), so the grid is
                // repopulated before the re-quote.
                this.refreshGrid();
                this.refreshTradeState();
            }
        }
    }

    /**
     * Whether any of the player's own bay fighters are out — the same
     * provider the trade-in's refusal reads (shipyard_rules judgment call
     * 8): a hull cannot be put away from under its wing.
     */
    private playerFightersOut(): boolean {
        const owned = this.input?.components.get(OutfitsStateComponent);
        const counts = this.deployedOutfitCounts?.(owned?.keys() ?? []);
        return deployedUnitCount({ deployedCounts: counts }) > 0;
    }

    /**
     * A HANGAR SWAP: the hull the pilot now flies, built by ship_storage.ts
     * from the docked one (which it leaves untouched). Adopted exactly as a
     * purchase is — the landing's working copy re-seeds from it, then the
     * Spaceport publishes it (docked handle, checkpoint, stat rebuild) —
     * with no money moving.
     */
    private adoptHangarHull(hull: Entity, label: string) {
        this.input = hull;
        const shipId = hull.components.get(ShipComponent)?.id;
        this.currentShipData = shipId
            ? this.simulationData.data.Ship.getCached(shipId) : undefined;
        this.transaction?.adoptPurchasedShip(hull);
        this.onShipPurchased?.(hull, label);
        if (typeof window !== 'undefined') {
            window.myShip = hull;
        }
    }

    /**
     * The purchase context for buying `newShip` now, or undefined (with
     * the denial caption shown) when it may not be bought: nothing to
     * price against yet, the stock gate (tech, availability, require,
     * today's BuyRandom), or affordability. Re-quoted on every call rather
     * than trusted from the greyed button, since the keyboard shortcut
     * reaches the buy path directly. `keep` is a buy-and-keep (ship
     * storage): the full asking price, no trade-in (canBuyAndKeep).
     */
    private purchaseCheck(newShip: ShipData,
        keep = false): ShipPurchaseContext | undefined {
        if (!this.input.components.get(MultiplayerData)) {
            console.warn('Missing multiplayer data for prior ship.');
            return undefined;
        }
        const context = this.purchaseContext();
        if (!context) {
            // Ship or outfit data still loading; refuse rather than
            // charge a price computed from an incomplete valuation.
            return undefined;
        }
        const stockCheck = canBuyStockShip(newShip, this.stockContext());
        if (!stockCheck.allowed) {
            this.text.status.text = shipyardRefusalCaption(stockCheck);
            return undefined;
        }
        const check = keep ? canBuyAndKeep(newShip, context)
            : canBuyShip(newShip, context);
        if (!check.allowed) {
            // Affordability is already reflected in the greyed Buy
            // button; this covers the keyboard shortcut path too.
            this.text.status.text = shipyardRefusalCaption(check, keep);
            return undefined;
        }
        return context;
    }

    /**
     * Buy Ship: the purchase is checked, the player names the new ship
     * ("Please name your new <ship>:", ship_name_prompt.ts), and only then
     * is anything bought. Cancel buys nothing, as in the original (wave 16,
     * finding 1): no credits move, the hull stays, no set string runs.
     * Resolves once the purchase is done or abandoned.
     *
     * An OPTION-click while ship storage is on (enhShipStorage) buys and
     * KEEPS: full price, no trade-in, the current hull put into storage
     * under its own name (ship_storage.ts buyAndKeep), through the same
     * name prompt, whose Cancel buys nothing here too. The keyboard's buy
     * (`b`, matched by key code, so Option+B reaches it) is a buy-and-keep
     * while Option is held too (modifier_keys.ts), as the price pane then
     * quotes (refreshTradeState); otherwise the ordinary trade-in. The
     * class the player already flies is bought ONLY that way (canBuyShip
     * refuses it; the button is live just while Option is held), so a
     * click whose Option was let go before the release buys nothing.
     */
    async buyShip(click?: ButtonClick): Promise<void> {
        if (this.naming) {
            return;
        }
        const keep = (click ? click.option : isOptionHeld())
            && enhancementEnabled('enhShipStorage');
        const newShip = this.itemGrid?.selection;
        if (!newShip || !this.purchaseCheck(newShip, keep)) {
            return;
        }
        this.naming = true;
        let name: string | undefined;
        try {
            // On top of everything the shipyard draws.
            this.container.addChild(this.namePrompt.container);
            this.search.suspend();
            name = await this.namePrompt.ask(newShip.name);
        } finally {
            this.naming = false;
            this.search.resume();
        }
        if (name === undefined) {
            return;
        }
        // Priced at the OK, not at the click. The prompt is modal, so
        // nothing should have moved, but the purchase must never charge a
        // quote that is no longer true.
        const context = this.itemGrid?.selection === newShip
            ? this.purchaseCheck(newShip, keep) : undefined;
        if (!context) {
            return;
        }
        this.completePurchase(newShip, context, name, keep);
    }

    /**
     * The purchase itself, once it is allowed and the ship is named; `keep`
     * is a buy-and-keep (buyShip).
     */
    private completePurchase(newShip: ShipData,
        context: ShipPurchaseContext, shipName: string, keep: boolean) {
        // Swapping this.input is how a ship purchase is communicated:
        // Menu.done() emits it, and the Spaceport re-runs the stat
        // providers on the entity it gets back (spaceport.ts).
        this.input = keep
            ? buyAndKeep(this.input, newShip, context, this.stellarId ?? '', {
                getShip: id => this.allShips.find(ship => ship.id === id)
                    ?? this.simulationData.data.Ship.getCached(id),
                getOutfit: id => this.allOutfits.get(id),
            })
            : buildPurchasedShip(this.input, newShip, context);
        // The new ship's name (player_names.ts), on the new hull: the
        // pilot's name carries over with the rest of the pilot's state
        // (CARRIED_COMPONENTS), and the record is replaced, not mutated,
        // since the traded-in hull shares it by reference. A KEPT hull
        // took its own name into storage with it (ship_storage.ts).
        this.input.components.set(PlayerNamesComponent, {
            ...this.input.components.get(PlayerNamesComponent),
            ship: shipName,
        });
        // The traded-in class's OnRetire, then the bought class's
        // OnPurchase (EVN Bible ~:2598, ~:2639), on the new entity — the
        // `b8888` every stock hull sets, the bits arpia's upgrade outfits
        // are gated on. See runShipTradeSetStrings. A KEPT hull was not
        // sold but put away, so its OnRetire runs as a hangar swap's does,
        // without the operators that add or remove items (it clears the
        // "is flying an X" bit; SWAP_SKIPPED_SET_HOOKS).
        const universe = MissionUniverse.shared(this.simulationData);
        runShipTradeSetStrings(this.input, this.currentShipData, newShip, {
            outfitExists: id => universe.hasOutfit(id),
            getRank: id => universe.getRank(id),
            systemExists: universe.systemsLoaded
                ? (id: string) => universe.hasSystem(id) : undefined,
            discovery: playerDiscovery,
            operators: this.transaction?.setStringOperators(),
        }, { retired: keep });
        // The hull just bought is what a SECOND purchase in this same
        // visit trades in, so the valuation must follow it immediately
        // rather than keep pricing against the ship we no longer own.
        this.currentShipData = newShip;
        // The landing's working copy is re-seeded from the new hull — it
        // was priced and charged from the live entity, so the entity is
        // the truth and the copy is not — before anyone else hears of it.
        this.transaction?.adoptPurchasedShip(this.input);

        this.text.status.text = "";
        this.refreshTradeState();
        // Publish the swap NOW, while the shipyard is still open: the
        // client's docked readers follow whatever entity the client is
        // holding, and from this instant that must be the hull just
        // bought (see onShipPurchased). Announced BEFORE the debug
        // convenience below, so nothing the console hook does can come
        // between the trade and the money moving with it.
        this.onShipPurchased?.(this.input,
            keep ? 'Bought (old ship stored)' : undefined);
        // For convenience. Guarded: the menus are driven headlessly by
        // their specs, where there is no window to hang it on.
        if (typeof window !== 'undefined') {
            window.myShip = this.input;
        }
    }

    /**
     * Money moved from outside the shipyard while it is open (see
     * Outfitter.creditsChanged): re-quote "You Have:" and the Buy gate.
     */
    creditsChanged() {
        if (this.container.visible) {
            this.refreshTradeState();
        }
    }

    /**
     * Closing the shipyard from outside closes the hangar over it too. Not
     * a teardown: the Spaceport dismisses a venue to reopen it after its
     * entry offers, and at a Leave, and reuses the shipyard at the next
     * landing here, so the hangar's keys must bind again (#439). The
     * teardown is {@link teardown}.
     */
    override dismiss() {
        this.hangar.close();
        super.dismiss();
    }

    /**
     * The display world is going away (Spaceport.dismiss): the hangar's
     * keys are released for good, then the shipyard closes.
     */
    teardown() {
        this.hangar.dismiss();
        this.dismiss();
    }

    /** Done: the visit (its purchases already adopted) is released. */
    protected override done() {
        this.search.close();
        if (this.transaction && this.visit) {
            this.transaction.release(this.visit);
        }
        this.visit = undefined;
        super.done();
    }
}
