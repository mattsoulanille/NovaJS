import { ShipData } from 'novadatainterface/ship_data';
import {
    ShipAccelerationConversionFactor, ShipSpeedConversionFactor,
} from 'novaparse/parsers/constants';
import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { firstValueFrom, Observable, Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import {
    ControlEvent, displayName, displayNameOf,
} from '../nova_plugin/core/index.js';
import {
    cappedEscortCount, CarriedEscortEntry, MAX_ESCORTS,
} from '../nova_plugin/escorts/index.js';
import type { CronDisplayOperators } from '../nova_plugin/missions/index.js';
import { playerDiscovery, StoredShip } from '../nova_plugin/player/index.js';
import {
    cargoUsed, deriveShipPhysics, FUEL_PER_JUMP, OutfitsState,
    OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { v4 } from 'uuid';
import { AlertConfirmDialog, JETTISON_CONFIRM_LAYOUT } from './alert_confirm.js';
import { Button } from './button.js';
import { ButtonLabel } from './button_labels.js';
import { requestCheckpoint } from './checkpoint_requests.js';
import { makeVenueShield } from './modal_shield.js';
import { PendingEscortsComponent } from './pending_escorts.js';
import { HIRE } from './dialog_layout.js';
import { HIRE_DIALOG_PICT } from './hire_escort.js';
import { ItemGrid, ItemTile } from './item_grid.js';
import { MenuControls } from './menu_controls.js';
import { MissionUniverse } from './mission_universe.js';
import { FONT } from './outfitter.js';
import { ScrollArrow } from './scroll_arrow.js';
import {
    PaneRect, ScrollTextPane, SHOP_DESCRIPTION_PANE,
} from './scroll_text_pane.js';
import {
    escortToStorage, escortWingOut, recordOutfitsLoaded, SalePrices,
    sellEscort, sellStored, shipSale, ShipSale, snapshotHull,
    STORAGE_REFUSAL_TEXT, StorageLookups, StorageRefusal, storableEscort,
    storedShipLabel, storedShipsOf, storedToEscort, swapHoldRefusal,
    swapWithEscort, swapWithStored,
} from './ship_storage.js';
import { shipyardRailLayout } from './shipyard_content.js';
import {
    runShipSwapSetStrings, runStoredShipSaleSetStrings, TradeSetStringLookups,
} from './shipyard_rules.js';

/**
 * ============================================================================
 * The shipyard's hangar: "Your Ships" (ship storage, docs/ship_storage.md)
 * ============================================================================
 *
 * Opened from the shipyard's Your Ships button. On the shipyard's own frame
 * (PICT 8501, which the hire dialog shares) and in the
 * shipyard's own layout: the ships in a tile grid on the left, the selected
 * ship's figures in the description pane, its picture top right, its
 * whereabouts in the pane below. The tiles are captioned like the
 * shipyard's, with the grey second line the original uses for "- used -"
 * saying where each ship is: "- flying -", "- stored -", "- escort -".
 * The escorts are the CAPTURED ones that have landed with the player (on
 * the client's landed roster): a hired pilot's ship was never the
 * player's, and an escort still flying down to the pad is not here yet.
 *
 * Every button is one storage operation (ship_storage.ts), done at the
 * click and handed to the shipyard (HangarContext.adoptHull), which adopts
 * a new hull exactly as it adopts a purchase. There is no Cancel: like the
 * shipyard's Buy, each press is the transaction. Return presses Done.
 * The one exception is Sell (Matthew 2026-11-28), which cannot be undone
 * and so asks first, in the game's yes/no alert (alert_confirm.ts):
 * "Sell <name> (<class>) for <N> credits?", Cancel / Sell, Return selling
 * and Escape cancelling as in every such alert. It has no key of its own.
 *
 * Ships are listed under their own names (player_names.ts) where they have
 * one: the tile's first line when the name fits on it
 * (HANGAR_CAPTION_NAME_CHARS), the class's short name otherwise, and the
 * description pane always names both.
 */

/**
 * The longest ship name a tile's caption shows in place of the class's
 * short name: about 77 px of the 9.4 px caption font (item_grid.ts), so it
 * fits its own tile. Captions never wrap; a longer name would run over the
 * neighbouring tiles, so the tile keeps the class name and the pane shows
 * the name.
 */
export const HANGAR_CAPTION_NAME_CHARS = 14;

/**
 * The description pane of the 8501 frame (SHOP_DESCRIPTION_PANE). The ship
 * sheet clips to it and scrolls (scroll_text_pane.ts) — a plug-in loadout
 * of forty-odd outfits ran far past its bottom, over Done and the
 * spaceport's own description (Matthew's 2026-11-27 screenshot). Ship
 * storage is NovaJS's own, so the hangar scrolls whatever the "Scroll
 * wheel in text" enhancement says.
 */
export const HANGAR_DESCRIPTION_PANE: PaneRect = SHOP_DESCRIPTION_PANE;
/** The press/refusal message's top, in the same pane under the sheet. */
export const HANGAR_MESSAGE_Y = 76;
/** The sheet's text wrap: the shops' description width (outfitter.ts). */
const HANGAR_DESCRIPTION_WRAP = 190;

/**
 * The Sell pill: the rail's left end, under the grid, where the shipyard
 * puts its Your Ships pill (shipyard_content.ts shipyardRailLayout) and
 * the same 83 wide. The hangar has no search field, so the stretch is
 * free, and Escort / Swap / Done keep the original's row.
 */
export const HANGAR_SELL_BUTTON = {
    x: shipyardRailLayout(true).hangar!.x, y: HIRE.button.y,
    width: HIRE.button.hireWidth,
} as const;

/**
 * The sale's confirmation: the jettison alert's (alert_confirm.ts), a
 * line taller, for the note on cargo or outfits under the question.
 */
const SELL_CONFIRM_LAYOUT = {
    ...JETTISON_CONFIRM_LAYOUT,
    height: JETTISON_CONFIRM_LAYOUT.height + 16,
    buttonY: JETTISON_CONFIRM_LAYOUT.buttonY + 16,
};

/**
 * The question the Sell alert asks: the ship by its own name and its
 * class (just the class when it has no name of its own), the price, and
 * what else the sale does (ship_storage.ts ShipSale): persistent outfits
 * moving to the ship being flown, and cargo with no room aboard it.
 */
export function sellPrompt(name: string, className: string, sale: ShipSale,
    outfitName: (id: string) => string = id => id): string {
    const ship = name !== className ? `${name} (${className})`
        : `the ${className}`;
    const lines = [`Sell ${ship} for ${sale.value.toLocaleString('en-US')} `
        + 'credits?'];
    if (sale.kept.size > 0) {
        const kept = [...sale.kept.keys()].map(outfitName);
        lines.push(`${kept.join(', ')} will move to your ship.`);
    }
    if (sale.cargoLost > 0) {
        lines.push(`${sale.cargoLost.toLocaleString('en-US')} tons of cargo `
            + 'with no room in your hold will be sold with it.');
    }
    return lines.join(' ');
}

/**
 * The sheet's clip: the whole pane, or the part above the message (with a
 * 4px gap) while one is shown.
 */
export function hangarDescriptionFrame(messageShown: boolean): PaneRect {
    const pane = HANGAR_DESCRIPTION_PANE;
    return messageShown
        ? { ...pane, height: HANGAR_MESSAGE_Y - 4 - pane.y }
        : { ...pane };
}

/** What a tile stands for. */
export type HangarEntryKind = 'current' | 'stored' | 'escort';

/** One tile: the ItemGrid fields plus what it stands for. */
export interface HangarEntry {
    /** Unique per grid build (the grid is rebuilt on every change). */
    id: string;
    name: string;
    shortName: string;
    desc: string;
    pict: string;
    kind: HangarEntryKind;
    /** The record, for a stored ship. */
    stored?: StoredShip;
    /** Its index in the pilot's list, for a stored ship. */
    index?: number;
    /** Its landed-roster uuid, for an escort. */
    uuid?: string;
    /** The hull's class id. */
    shipId: string;
}

/**
 * Everything the hangar needs from the shipyard that opened it. The hull is
 * read through `hull()` every time — after a swap it is the new one.
 */
export interface HangarContext {
    /** The docked hull right now. */
    hull(): Entity;
    /** The docked stellar's global id: where a ship put away is stored. */
    stellarId: string;
    /**
     * Whether any of the player's own bay fighters are out (deployed or
     * landed as escorts): nothing may take the hull away from them then
     * (shipyard_rules judgment call 8).
     */
    fightersOut(): boolean;
    /** Hands a NEW hull to the shipyard, which adopts it like a purchase. */
    adoptHull(hull: Entity, label: string): void;
    /**
     * The client's landed-escort roster — the live array, which the escort
     * operations edit in place (as the lift-off's deal settlement does) —
     * and the docked player's uuid its entries are filed under. Absent (a
     * shipyard shown without a landing): the hangar lists no escorts.
     */
    roster?(): CarriedEscortEntry[];
    playerUuid?: string;
    /** The display world, where escorts still on approach are. */
    world?(): Iterable<[string, Entity]>;
    /** Mints the roster uuid of an escort out of storage (default v4). */
    mintUuid?(): string;
    /**
     * The landing's Q / M / N / T / P set-string hooks
     * (LandedTransaction.setStringOperators), for a sold stored ship's
     * OnRetire, as the shipyard passes them to a trade's. Absent: each is
     * reported unimplemented (none in stock or the bundled plug-ins).
     */
    setStringOperators?(): CronDisplayOperators | undefined;
    /**
     * The docked port's price levers (the shipyard's PriceMod and the
     * stellar's TechLevel), so Sell pays what trading the hull in here would
     * (ship_storage.ts SalePrices). Absent: the plain valuation.
     */
    prices?(): SalePrices;
}

/** A caption's first line: the ship's ShortName without its subtitle. */
function captionName(ship: ShipData | undefined, fallback: string): string {
    const short = ship?.shortName?.split(/\\n|\n/)[0]?.trim();
    return short || (ship ? displayName(ship.name) : fallback);
}

/** A whole-number readout. */
function n(value: number): string {
    return Math.round(value).toLocaleString();
}

/**
 * The description pane's text for a ship: its name (and its class, when
 * the name is the ship's own), where it is, and its
 * key figures with its outfits fitted, then the outfits themselves. Pure
 * over the cached game data, so the specs pin it without PIXI.
 */
export function hangarDescription(entry: {
    name: string, className?: string, where: string, shipId: string,
    outfits: [string, number][], cargo: [string, number][], fuel: number,
}, gameData: SimulationGameDataInterface): string {
    const ship = gameData.data.Ship.getCached(entry.shipId);
    const lines = [entry.name,
        ...(entry.className && entry.className !== entry.name
            ? [entry.className] : []),
        entry.where, ''];
    if (ship) {
        const outfitsState: OutfitsState = new Map(entry.outfits
            .map(([id, count]) => [id, { count }]));
        const physics = deriveShipPhysics(ship, gameData, outfitsState)
            ?? ship.physics;
        lines.push(
            `Shields: ${n(physics.shield)}    Armor: ${n(physics.armor)}`,
            `Speed: ${n(physics.speed / ShipSpeedConversionFactor)}    `
            + `Accel: ${n(physics.acceleration
                / ShipAccelerationConversionFactor)}    `
            + `Turn: ${n(physics.turnRate * 180 / Math.PI)}`,
            `Cargo: ${n(cargoUsed(new Map(entry.cargo)))} / `
            + `${n(Math.max(0, physics.freeCargo))} tons`,
            `Fuel: ${n(entry.fuel)} / ${n(physics.energy)} `
            + `(${(entry.fuel / FUEL_PER_JUMP).toFixed(1)} jumps)`,
        );
    } else {
        lines.push('(This ship\'s data is not available.)');
    }
    if (entry.outfits.length > 0) {
        lines.push('', 'Outfits:');
        for (const [id, count] of entry.outfits) {
            const outfit = gameData.data.Outfit.getCached(id);
            const name = outfit ? displayName(outfit.name) : id;
            lines.push(count > 1 ? `  ${name} x${count}` : `  ${name}`);
        }
    }
    return lines.join('\n');
}

/**
 * The tiles, in order: the ship being flown, the stored ships in storage
 * order, then the captured escorts on the landed roster in roster order.
 * Pure, for the specs.
 */
export function hangarEntries(hull: Entity, lookups: StorageLookups,
    gameData: SimulationGameDataInterface,
    stellarName: (id: string) => string | undefined,
    stellarId: string, roster: readonly CarriedEscortEntry[] = [],
    player?: string): HangarEntry[] {
    const entries: HangarEntry[] = [];
    const tile = (record: StoredShip, kind: HangarEntryKind,
        where: string, subtitle: string, extra: Partial<HangarEntry>) => {
        const ship = lookups.getShip(record.ship);
        const label = storedShipLabel(record);
        const first = label !== record.name
            && Array.from(label).length <= HANGAR_CAPTION_NAME_CHARS
            ? label : captionName(ship, record.name);
        entries.push({
            id: `${kind}:${extra.uuid ?? extra.index ?? 0}`,
            name: label,
            shortName: `${first}\n${subtitle}`,
            desc: hangarDescription({
                ...record, name: label, className: record.name,
                shipId: record.ship, where,
            }, gameData),
            pict: ship?.pict ?? '',
            kind, shipId: record.ship, ...extra,
        });
    };
    if (hull.components.get(ShipComponent)) {
        tile(snapshotHull(hull, stellarId, lookups), 'current',
            'Your ship (flying)', '- flying -', {});
    }
    storedShipsOf(hull).forEach((record, index) => {
        const at = stellarName(record.storedAt) ?? record.storedAt;
        tile(record, 'stored', `Stored (put away at ${at})`, '- stored -',
            { stored: record, index });
    });
    if (player !== undefined) {
        roster.forEach((entry, index) => {
            if (!storableEscort(entry, player)) {
                return;
            }
            tile(snapshotHull(entry.entity, stellarId, lookups), 'escort',
                'Captured escort (landed with you)', '- escort -',
                { uuid: entry.uuid, index });
        });
    }
    return entries;
}

export class HangarDialog {
    readonly container = new PIXI.Container();
    private controls: MenuControls;
    private closed = new Subject<void>();
    private context?: HangarContext;
    private itemGrid?: ItemGrid<HangarEntry>;
    private gridContainer = new PIXI.Container();
    private pictContainer = new PIXI.Container();
    private scrollUpArrow = new ScrollArrow(this.displayAssets, 'up');
    private scrollDownArrow = new ScrollArrow(this.displayAssets, 'down');
    private text = {
        description: new PIXI.Text('',
            { ...FONT.normal, wordWrapWidth: HANGAR_DESCRIPTION_WRAP }),
        storedLabel: new PIXI.Text('Stored:', FONT.normal),
        storedValue: new PIXI.Text('', FONT.normal),
        escortsLabel: new PIXI.Text('Escorts:', FONT.normal),
        escortsValue: new PIXI.Text('', FONT.normal),
        message: new PIXI.Text('', { ...FONT.normal, wordWrapWidth: 196 }),
    };
    /**
     * swap: fly the selected ship. move: the selection's other move — a
     * stored ship goes along as an ESCORT, an escort goes into STORAGE (the
     * caption follows the selection). sell: sell it, after a confirmation.
     * done: back to the shipyard.
     */
    readonly buttons: { move: Button, swap: Button, sell: Button,
        done: Button };
    /** Sell's confirmation, over everything the hangar draws. */
    readonly sellConfirm: AlertConfirmDialog;
    /** The ship sheet, clipped to its pane and scrolling inside it. */
    readonly descriptionPane: ScrollTextPane;
    /** Rebuilds in flight, so a press cannot act on a stale grid. */
    private busy = false;

    constructor(private displayAssets: DisplayAssetDataInterface,
        private simulationData: SimulationGameDataInterface,
        controlEvents: Observable<ControlEvent>) {
        this.container.name = 'HangarDialog';
        this.container.visible = false;
        // Modal over the shipyard: its buttons and grid outside this frame
        // stay dead until it closes (modal_shield.ts).
        this.container.addChild(makeVenueShield('HangarShield'));
        const background = displayAssets.spriteFromPict(HIRE_DIALOG_PICT);
        background.anchor.set(0.5);
        background.interactive = true;
        this.container.addChild(background);

        this.buttons = {
            // Where the shipyard's Info pill is (SHIPYARD_BUTTONS.info).
            move: new Button(displayAssets, 'Escort', 63,
                { x: -129, y: HIRE.button.y }),
            swap: new Button(displayAssets, 'Swap', HIRE.button.hireWidth,
                { x: HIRE.button.hire, y: HIRE.button.y }),
            // No key (Matthew 2026-11-28: "No keyboard shortcut for it
            // yet"). KeyS's 'sell' action is not it: that key is Swap's.
            sell: new Button(displayAssets, ButtonLabel.Sell,
                HANGAR_SELL_BUTTON.width,
                { x: HANGAR_SELL_BUTTON.x, y: HANGAR_SELL_BUTTON.y }),
            done: new Button(displayAssets, ButtonLabel.Done,
                HIRE.button.hireWidth,
                { x: HIRE.button.done, y: HIRE.button.y }),
        };
        this.buttons.swap.click.subscribe(() => void this.swap());
        this.buttons.move.click.subscribe(() => void this.move());
        this.buttons.sell.click.subscribe(() => void this.sell());
        this.buttons.done.click.subscribe(() => this.closed.next());
        for (const button of Object.values(this.buttons)) {
            this.container.addChild(button.container);
        }

        // The shipyard's panes (shipyard.ts / hire_escort.ts).
        this.gridContainer.position.set(-373, -153);
        this.pictContainer.position.set(174, -152.5);
        this.text.description.position.set(-27, -150);
        this.text.message.position.set(-27, HANGAR_MESSAGE_Y);
        // The hire dialog's two-row pane ("Hiring Price:" / "You Have:").
        this.text.storedLabel.position.set(HIRE.label.x, HIRE.label.y);
        this.text.storedValue.position.set(HIRE.valueX, HIRE.label.y);
        this.text.escortsLabel.position.set(HIRE.label.x,
            HIRE.label.y + HIRE.labelPitch);
        this.text.escortsValue.position.set(HIRE.valueX,
            HIRE.label.y + HIRE.labelPitch);
        this.container.addChild(this.gridContainer, this.pictContainer);
        this.scrollUpArrow.container.position.set(-229, 138.5);
        this.scrollDownArrow.container.position.set(-199, 138.5);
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
        const { description, ...others } = this.text;
        this.descriptionPane = new ScrollTextPane(description, {
            frame: hangarDescriptionFrame(false), name: 'HangarDescription',
        });
        this.container.addChild(this.descriptionPane.container);
        for (const t of Object.values(others)) {
            this.container.addChild(t);
        }

        // The arrows are dropped while an operation's grid rebuild is in
        // flight: they would move a selection on the grid being replaced.
        const navigate = (move: (grid: ItemGrid<HangarEntry>) => void) =>
            () => {
                if (this.itemGrid && !this.busy) {
                    move(this.itemGrid);
                    this.updateArrows();
                }
            };
        this.controls = new MenuControls(controlEvents, {
            left: navigate(grid => grid.left()),
            right: navigate(grid => grid.right()),
            up: navigate(grid => grid.up()),
            down: navigate(grid => grid.down()),
            // Matthew 2026-11-27: `e` presses the Escort button (Escort a
            // stored ship, or Store an escort: the pill's label follows
            // the selection, and so does the key) and `s` presses Swap.
            // The 'escorts' action is KeyE; KeyS is bound to 'shipyard',
            // 'sell' and 'resetSecondary', of which only 'shipyard' is
            // handled so one press swaps once. Each presses the button as
            // drawn, so a greyed one ignores its key.
            escorts: () => this.buttons.move.activate(),
            shipyard: () => this.buttons.swap.activate(),
            depart: () => this.closed.next(),
        });
        // Return presses Done (MenuControls.defaultButton), as it does in
        // the shipyard under it: closing changes nothing, and every swap
        // was already made at its own click.
        this.controls.defaultButton = () => this.closed.next();

        // Centred on the screen, which is the container's origin.
        this.sellConfirm = new AlertConfirmDialog(controlEvents,
            'HangarSellConfirm', SELL_CONFIRM_LAYOUT, false,
            { displayAssets });
        this.container.addChild(this.sellConfirm.container);
    }

    /** The synchronous game-data lookups, over what {@link preload} warmed. */
    protected get lookups(): StorageLookups {
        return {
            getShip: id => this.simulationData.data.Ship.getCached(id),
            getOutfit: id => this.simulationData.data.Outfit.getCached(id),
        };
    }

    /** The ship classes this hangar may show or build, loaded. */
    protected shipIdsToLoad(): string[] {
        const hull = this.context?.hull();
        const ids = new Set<string>();
        const current = hull?.components.get(ShipComponent)?.id;
        if (current) {
            ids.add(current);
        }
        for (const record of hull ? storedShipsOf(hull) : []) {
            ids.add(record.ship);
        }
        for (const { entity } of this.escorts()) {
            const id = entity.components.get(ShipComponent)?.id;
            if (id) {
                ids.add(id);
            }
        }
        return [...ids];
    }

    /** The landed roster's entries the hangar can act on. */
    protected escorts(): CarriedEscortEntry[] {
        const player = this.context?.playerUuid;
        return player === undefined ? []
            : (this.context?.roster?.() ?? [])
                .filter(entry => storableEscort(entry, player));
    }

    /**
     * Warms every class the hangar shows and every outfit aboard them, so
     * the operations (synchronous) and the figures can read the cache.
     */
    private async preload(): Promise<void> {
        const shipIds = this.shipIdsToLoad();
        await Promise.all(shipIds.map(id =>
            this.simulationData.data.Ship.get(id).catch(() => undefined)));
        const outfitIds = new Set<string>();
        const hull = this.context?.hull();
        // The hull being flown's own outfits too: a swap decides which of
        // them follow the pilot (outfitsFollowingPilot reads their oütf
        // flags, Mass and launchers from the cache), and an uncached one
        // would read as staying and be put away with the hull (review
        // finding 3; the shipyard's own
        // outfit load is not awaited before the hangar can open).
        for (const id of hull?.components.get(OutfitsStateComponent)
            ?.keys() ?? []) {
            outfitIds.add(id);
        }
        for (const record of hull ? storedShipsOf(hull) : []) {
            for (const [id] of record.outfits) {
                outfitIds.add(id);
            }
        }
        for (const { entity } of this.escorts()) {
            for (const id of entity.components.get(OutfitsStateComponent)
                ?.keys() ?? []) {
                outfitIds.add(id);
            }
        }
        await Promise.all([...outfitIds].map(id =>
            this.simulationData.data.Outfit.get(id).catch(() => undefined)));
        await Promise.all([...new Set(this.stellarIds())].map(id =>
            this.simulationData.data.Planet.get(id).catch(() => undefined)));
    }

    private stellarIds(): string[] {
        const hull = this.context?.hull();
        return hull ? storedShipsOf(hull).map(record => record.storedAt) : [];
    }

    /** The tiles for the hangar as it stands. */
    protected entries(): HangarEntry[] {
        const context = this.context!;
        return hangarEntries(context.hull(), this.lookups,
            this.simulationData,
            id => displayNameOf(
                this.simulationData.data.Planet.getCached(id)?.name),
            context.stellarId, context.roster?.() ?? [], context.playerUuid);
    }

    /** Rebuilds the grid, selecting `select` (an entry id) if it exists. */
    protected async refresh(select?: string): Promise<void> {
        await this.preload();
        if (this.container.destroyed) {
            // Torn down while the data loaded (dismiss).
            return;
        }
        const entries = this.entries();
        // The old grid's tiles go with it (their caption textures too);
        // only the large picture shown beside it lives elsewhere, and
        // setSelected below replaces that.
        const old = this.itemGrid;
        this.gridContainer.removeChildren();
        old?.activeTile.complete();
        old?.container.destroy({ children: true });
        const grid = new ItemGrid(this.displayAssets, entries);
        this.itemGrid = grid;
        this.gridContainer.addChild(grid.container);
        grid.activeTile.subscribe(tile => this.setSelected(tile));
        // The wheel scrolls the page without the arrows' help.
        grid.scrolled.subscribe(() => this.updateArrows());
        const selected = entries.find(entry => entry.id === select)
            ?? entries[0];
        if (selected) {
            grid.selection = selected;
        }
        grid.drawGrid();
        this.updateArrows();
        this.text.storedValue.text = String(
            entries.filter(entry => entry.kind === 'stored').length);
        this.text.escortsValue.text =
            `${this.escortCount()} of ${MAX_ESCORTS}`;
        this.refreshButtons();
    }

    private updateArrows() {
        this.scrollUpArrow.enabled = this.itemGrid?.canScrollUp ?? false;
        this.scrollDownArrow.enabled = this.itemGrid?.canScrollDown ?? false;
    }

    private setSelected(tile: ItemTile<HangarEntry> | undefined) {
        this.pictContainer.removeChildren();
        // Each ship's sheet starts at its own top.
        this.descriptionPane.setText(tile?.item.desc ?? '');
        if (tile?.largePict) {
            this.pictContainer.addChild(tile.largePict);
        }
        this.refreshButtons();
    }

    /**
     * The record a stored or escort entry stands for: the stored one, or a
     * snapshot of the escort on the roster now. Undefined for the hull
     * being flown, or an escort no longer on the roster.
     */
    protected entryRecord(entry: HangarEntry): StoredShip | undefined {
        if (entry.kind === 'stored') {
            return entry.stored;
        }
        const context = this.context;
        const escort = entry.kind === 'escort' ? context?.roster?.()
            .find(row => row.uuid === entry.uuid) : undefined;
        return escort && context
            ? snapshotHull(escort.entity, context.stellarId, this.lookups)
            : undefined;
    }

    /**
     * Whether the ship an entry stands for can be built: its class and
     * every outfit aboard it loaded (review finding 1: a stored ship can
     * carry an outfit of a plug-in since removed).
     */
    protected entryLoaded(entry: HangarEntry): boolean {
        if (!this.lookups.getShip(entry.shipId)) {
            return false;
        }
        const record = this.entryRecord(entry);
        return record === undefined
            || recordOutfitsLoaded(record, this.lookups);
    }

    /** What the Swap button would be refused for, for the selection. */
    protected swapRefusal(entry: HangarEntry): StorageRefusal | undefined {
        if (this.context?.fightersOut()) {
            return 'fightersDeployed';
        }
        if (!this.entryLoaded(entry)) {
            return 'notLoaded';
        }
        if (entry.kind === 'escort' && entry.uuid !== undefined
            && escortWingOut(entry.uuid, this.context?.roster?.() ?? [],
                this.context?.world?.())) {
            return 'wingDeployed';
        }
        const record = this.entryRecord(entry);
        const hull = this.context?.hull();
        if (record && hull) {
            return swapHoldRefusal(hull, record, this.lookups);
        }
        return undefined;
    }

    /** What the move button would be refused for, for the selection. */
    protected moveRefusal(entry: HangarEntry): StorageRefusal | undefined {
        if (!this.entryLoaded(entry)) {
            return 'notLoaded';
        }
        if (entry.kind === 'stored' && this.escortCapFull()) {
            return 'escortCap';
        }
        if (entry.kind === 'escort' && entry.uuid !== undefined
            && escortWingOut(entry.uuid, this.context?.roster?.() ?? [],
                this.context?.world?.())) {
            return 'wingDeployed';
        }
        return undefined;
    }

    /**
     * Whether the player already has MAX_ESCORTS escorts: the one count
     * the bar's hire dialog and the plunder capture share (escort_cap.ts),
     * over the display world, the landed roster and this landing's hires.
     */
    protected escortCapFull(): boolean {
        return this.context?.playerUuid !== undefined
            && this.escortCount() >= MAX_ESCORTS;
    }

    /** The player's escorts as the cap counts them (escortCapFull). */
    protected escortCount(): number {
        const context = this.context;
        const pending = context?.hull().components
            .get(PendingEscortsComponent)?.length ?? 0;
        if (!context || context.playerUuid === undefined) {
            return pending;
        }
        return cappedEscortCount(context.playerUuid, {
            world: context.world?.(), carried: context.roster?.(), pending,
        });
    }

    protected refreshButtons() {
        const entry = this.itemGrid?.selection;
        this.buttons.swap.state = entry && entry.kind !== 'current'
            && this.swapRefusal(entry) === undefined ? 'normal' : 'grey';
        this.buttons.move.setLabel(entry?.kind === 'escort' ? 'Store' : 'Escort');
        this.buttons.move.state = entry && entry.kind !== 'current'
            && this.moveRefusal(entry) === undefined ? 'normal' : 'grey';
        this.buttons.sell.state = entry && entry.kind !== 'current'
            && this.sellRefusal(entry) === undefined ? 'normal' : 'grey';
    }

    /**
     * What the Sell button would be refused for, for the selection: a
     * ship that cannot be valued (its class or an outfit aboard not
     * loaded: an unknown outfit would be priced at nothing and lost), or
     * an escort whose own fighters are out (they would have no carrier).
     * The pilot's own fighters do not matter: the hull flown stays.
     */
    protected sellRefusal(entry: HangarEntry): StorageRefusal | undefined {
        if (!this.entryLoaded(entry)) {
            return 'notLoaded';
        }
        if (entry.kind === 'escort' && entry.uuid !== undefined
            && escortWingOut(entry.uuid, this.context?.roster?.() ?? [],
                this.context?.world?.())) {
            return 'wingDeployed';
        }
        return undefined;
    }

    /** The sale of the selected entry as things stand, or undefined. */
    protected saleOf(entry: HangarEntry): ShipSale | undefined {
        const record = this.entryRecord(entry);
        const context = this.context;
        return record && context
            ? shipSale(context.hull(), record, this.lookups,
                context.prices?.()) : undefined;
    }

    /**
     * SELL: the selected stored ship or captured escort, for what trading
     * it in would pay (ship_storage.ts ShipSale), once the player says yes.
     * The new hull (paid, with the ship off the list or the escort off the
     * roster) is adopted like a swap's, so the landing's transaction and
     * the docked readers follow it and a checkpoint is taken. A stored
     * ship's class runs its OnRetire, the Bible's "evaluated when you sell
     * a ship of this type", and then the flown class's OnPurchase bit sets
     * run again (runSaleStrings); an escort's does not, as when it is sold
     * over the comm channel (escort_deals.ts), since it was never the
     * pilot's ship.
     */
    private async sell() {
        const entry = this.itemGrid?.selection;
        if (!entry || !this.context || this.busy || entry.kind === 'current'
            || this.sellConfirm.shown) {
            return;
        }
        const refusal = this.sellRefusal(entry);
        if (refusal) {
            this.say(STORAGE_REFUSAL_TEXT[refusal]);
            return;
        }
        let sale: ShipSale | undefined;
        try {
            sale = this.saleOf(entry);
        } catch (e) {
            console.warn('Hangar sale could not be priced:', e);
        }
        if (!sale) {
            this.say('That could not be done.');
            return;
        }
        const className = this.entryRecord(entry)?.name ?? entry.name;
        const prompt = sellPrompt(entry.name, className, sale, id => {
            const outfit = this.lookups.getOutfit(id);
            return outfit ? displayName(outfit.name) : id;
        });
        const confirmed = await this.sellConfirm.show(prompt, 'Sell');
        if (!confirmed || !this.showing || this.container.destroyed
            || this.itemGrid?.selection !== entry) {
            return;
        }
        const context = this.context;
        await this.act(() => {
            const hull = context.hull();
            if (entry.kind === 'stored' && entry.index !== undefined) {
                const record = storedShipsOf(hull)[entry.index];
                const sold = sellStored(hull, entry.index, this.lookups,
                    context.prices?.());
                const retired = this.lookups.getShip(record.ship);
                if (retired) {
                    this.runSaleStrings(sold.hull, retired);
                }
                context.adoptHull(sold.hull, `Sold ${entry.name}, flying`);
                this.say(`You sold the ${entry.name} for `
                    + `${sold.sale.value.toLocaleString('en-US')} credits.`);
            } else if (entry.kind === 'escort') {
                const roster = context.roster?.();
                const at = roster?.findIndex(row => row.uuid === entry.uuid)
                    ?? -1;
                if (!roster || at < 0) {
                    throw new Error(`Escort ${entry.uuid} left the roster`);
                }
                const sold = sellEscort(hull, roster[at].entity,
                    context.stellarId, this.lookups, context.prices?.());
                roster.splice(at, 1);
                context.adoptHull(sold.hull,
                    `Sold escort ${entry.name}, flying`);
                this.say(`You sold the ${entry.name} for `
                    + `${sold.sale.value.toLocaleString('en-US')} credits.`);
            }
        });
    }

    /**
     * A sold stored class's OnRetire on the new hull, as a trade-in runs
     * it, then the flown class's OnPurchase bit sets again, so a "flying
     * an X" bit the two classes share stays set (shipyard_rules
     * runStoredShipSaleSetStrings; Matthew 2026-11-30).
     */
    private runSaleStrings(hull: Entity, retired: ShipData) {
        const flown = hull.components.get(ShipComponent)?.id;
        runStoredShipSaleSetStrings(hull, retired,
            flown === undefined ? undefined : this.lookups.getShip(flown),
            this.setStringLookups());
    }

    /**
     * A swap's set strings on the new hull: the outgoing class's OnRetire,
     * then the incoming class's OnPurchase, without the operators that add
     * or remove items (shipyard_rules SWAP_SKIPPED_SET_HOOKS; Matthew
     * 2026-11-30). The pilot still owns both ships, but only flies one, so
     * a bit meaning "is flying an X" follows the hull flown.
     */
    private runSwapStrings(hull: Entity, outgoing: string | undefined,
        incoming: string) {
        runShipSwapSetStrings(hull,
            outgoing === undefined ? undefined : this.lookups.getShip(outgoing),
            this.lookups.getShip(incoming), this.setStringLookups());
    }

    /** What a hull's set strings resolve their numbers through. */
    private setStringLookups(): TradeSetStringLookups {
        const universe = MissionUniverse.shared(this.simulationData);
        return {
            outfitExists: id => universe.hasOutfit(id),
            getRank: id => universe.getRank(id),
            systemExists: universe.systemsLoaded
                ? (id: string) => universe.hasSystem(id) : undefined,
            discovery: playerDiscovery,
            operators: this.context?.setStringOperators?.(),
        };
    }

    /**
     * ESCORT (a stored ship) / STORE (an escort): moves the selected ship
     * between storage and the landed roster. The hull does not change, so
     * nothing is adopted; the change is recorded as a checkpoint.
     */
    private async move() {
        const entry = this.itemGrid?.selection;
        const context = this.context;
        if (!entry || !context || this.busy || entry.kind === 'current') {
            return;
        }
        const refusal = this.moveRefusal(entry);
        if (refusal) {
            this.say(STORAGE_REFUSAL_TEXT[refusal]);
            return;
        }
        let select = 'current:0';
        await this.act(() => {
            const roster = context.roster?.();
            const player = context.playerUuid;
            if (!roster || player === undefined) {
                throw new Error('No landed roster to move escorts on');
            }
            const hull = context.hull();
            if (entry.kind === 'stored' && entry.index !== undefined) {
                const uuid = (context.mintUuid ?? v4)();
                roster.push({
                    player, uuid,
                    entity: storedToEscort(hull, entry.index, player,
                        this.lookups),
                });
                select = `escort:${uuid}`;
                this.checkpoint(`Took ${entry.name} out of storage as an escort`);
                this.say(`The ${entry.name} will fly escort when you lift off.`);
            } else if (entry.kind === 'escort') {
                const at = roster.findIndex(row => row.uuid === entry.uuid);
                if (at < 0) {
                    throw new Error(`Escort ${entry.uuid} left the roster`);
                }
                escortToStorage(hull, roster[at].entity, context.stellarId,
                    this.lookups);
                roster.splice(at, 1);
                select = `stored:${storedShipsOf(hull).length - 1}`;
                this.checkpoint(`Put escort ${entry.name} into storage`);
                this.say(`The ${entry.name} is in storage.`);
            }
        }, () => select);
    }

    /** A pilot-history checkpoint for a change that keeps the hull. */
    private checkpoint(label: string) {
        const context = this.context!;
        requestCheckpoint({
            label, kind: 'purchase', entity: context.hull(),
            stellar: context.stellarId,
        });
    }

    /** Reports a refusal, or the result of a press, under the figures. */
    protected say(message: string) {
        this.text.message.text = message;
        this.descriptionPane.setFrame(hangarDescriptionFrame(message !== ''));
    }

    /**
     * SWAP: fly the selected ship. The hull being flown takes its place —
     * the stored ship's slot in storage.
     */
    private async swap() {
        const entry = this.itemGrid?.selection;
        const context = this.context;
        if (!entry || !context || this.busy || entry.kind === 'current') {
            return;
        }
        const refusal = this.swapRefusal(entry);
        if (refusal) {
            this.say(STORAGE_REFUSAL_TEXT[refusal]);
            return;
        }
        await this.act(async () => {
            const outgoing = context.hull().components.get(ShipComponent)?.id;
            if (entry.kind === 'stored' && entry.index !== undefined) {
                const hull = swapWithStored(context.hull(), entry.index,
                    context.stellarId, this.lookups);
                this.runSwapStrings(hull, outgoing, entry.shipId);
                context.adoptHull(hull, 'Switched to');
                this.say(`You are now flying the ${entry.name}; your old `
                    + 'ship is in storage.');
            } else if (entry.kind === 'escort') {
                const roster = context.roster?.();
                const at = roster?.findIndex(row => row.uuid === entry.uuid)
                    ?? -1;
                if (!roster || at < 0 || context.playerUuid === undefined) {
                    throw new Error(`Escort ${entry.uuid} left the roster`);
                }
                const swapped = swapWithEscort(context.hull(),
                    roster[at].entity, context.stellarId,
                    context.playerUuid, this.lookups);
                // The old hull takes the escort's place on the roster, under
                // its roster uuid: the fleet is the same size as before.
                roster[at] = {
                    player: roster[at].player, uuid: roster[at].uuid,
                    entity: swapped.escort,
                };
                this.runSwapStrings(swapped.hull, outgoing, entry.shipId);
                context.adoptHull(swapped.hull, 'Switched to');
                this.say(`You are now flying the ${entry.name}; your old `
                    + 'ship is flying escort.');
            }
        });
    }

    /**
     * Runs one operation with the buttons held, then rebuilds the grid on
     * the ship now flown. A throw (data that vanished under the press) is
     * reported, not swallowed into a half-drawn dialog.
     */
    protected async act(operation: () => Promise<void> | void,
        select: () => string = () => 'current:0'): Promise<void> {
        this.busy = true;
        try {
            try {
                await operation();
            } catch (e) {
                console.warn('Hangar operation failed:', e);
                this.say('That could not be done.');
            }
            await this.refresh(select());
        } finally {
            this.busy = false;
        }
    }

    /**
     * Shows the hangar over the shipyard until Done (or a dismiss). The
     * close is listened for from the start, so a dismiss that arrives
     * while the first grid is still loading closes it too, and nothing is
     * bound or drawn afterwards (review finding 4).
     */
    async show(context: HangarContext): Promise<void> {
        this.context = context;
        this.say('');
        this.showing = true;
        let closed = false;
        const subscription = this.closed.subscribe(() => { closed = true; });
        try {
            await this.refresh();
            if (closed || this.container.destroyed) {
                return;
            }
            this.container.visible = true;
            this.controls.bind();
            // PageUp / PageDown / Home / End scroll the sheet.
            this.descriptionPane.bindPageKeys(this.controls);
            if (!closed) {
                await firstValueFrom(this.closed);
            }
        } finally {
            subscription.unsubscribe();
            this.descriptionPane.unbindPageKeys();
            this.showing = false;
            this.controls.unbind();
            if (!this.container.destroyed) {
                this.container.visible = false;
            }
        }
    }

    /** Whether show() is running (loading or up). */
    private showing = false;

    /**
     * Closes the hangar from outside without tearing it down: the shipyard
     * under it is being closed and may open again (the Spaceport reopens a
     * venue after its entry offers, and reuses the shipyard for every
     * landing at the stellar). Its keys are unbound, not released, so the
     * next show() binds them again (#439). A show() still loading is
     * stopped by `closed` (show() checks it before it binds).
     */
    close() {
        if (this.sellConfirm.shown) {
            this.sellConfirm.cancel();
        }
        this.controls.unbind();
        this.descriptionPane.unbindPageKeys();
        if (this.showing) {
            this.closed.next();
        }
    }

    /**
     * Closes the hangar for good: its display world is torn down. Its keys
     * are RELEASED (MenuControls.release), since a show() continuation
     * that has not run yet must not bind them again.
     */
    dismiss() {
        this.controls.release();
        this.close();
    }
}
