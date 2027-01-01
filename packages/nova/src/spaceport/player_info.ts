import { PlanetData } from 'novadatainterface/planet_data';
import { ShipData, ShipPhysics } from 'novadatainterface/ship_data';
import { ShipAccelerationConversionFactor, ShipSpeedConversionFactor } from 'novaparse/parsers/constants';
import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { firstValueFrom, Observable, Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import {
    formatDate, CreditsComponent, DominatedComponent, GameDateComponent,
    MissionsComponent, PlayerNamesComponent, playerPilotName, playerShipName,
} from '../nova_plugin/player/index.js';
import {
    Cargo, CargoComponent, cargoUsed, ArmorComponent, FuelComponent, ShieldComponent, OutfitsState,
    OutfitsStateComponent, deriveShipPhysics, hasJettisonableCargo, ShipComponent,
    ShipPhysicsComponent,
} from '../nova_plugin/ship/index.js';
import { ControlEvent, displayName } from '../nova_plugin/core/index.js';
import {
    cargoName, missionCargoKey, missionCargoName,
    STANDARD_CARGO_NAMES_LOWER, weightlessCargoAboard, WeightlessCargoFields,
} from '../nova_plugin/missions/index.js';
import {
    combatRatingName, legalStatusInSystem, statusGovtOf, CombatRatingComponent,
    LegalRecordsComponent,
} from '../nova_plugin/reputation/index.js';
import { AlertConfirmDialog } from './alert_confirm.js';
import { Button } from './button.js';
import { ButtonLabel, ButtonLabelIndex } from './button_labels.js';
import { MenuControls } from './menu_controls.js';
import {
    PINFO_PROSE_LINE_HEIGHT, PINFO_PROSE_TOP, PINFO_TABLE_ROW_HEIGHT,
    PINFO_TABLE_TOP, PINFO_TAB_Y,
    PINFO_TOP_HEIGHT, PINFO_WHEEL_LINES, PINFO_WIDTH, PlayerInfoLayout,
    playerInfoLayout, playerInfoPageLines, scrollPlayerInfo,
} from './player_info_layout.js';
import {
    computeCargoCapacity, loadPayrollShips, playerPayroll,
} from './mission_session.js';
import { DailyBudget, dailyBudget } from './daily_budget.js';
import { destroyChildren } from './destroy_children.js';
import { FleetMemberCargo, sumFleetCargo } from './fleet_cargo.js';
import { ActiveRanksComponent, activeRankData } from '../nova_plugin/ncb/index.js';
import { RankData } from 'novadatainterface/rank_data';
import { outfitPrice } from './outfitter_rules.js';
import {
    SHIP_TRADE_IN_FRACTION, SHIP_TRADE_IN_OUTFIT_FRACTION,
} from './shipyard_rules.js';
import { enhancementEnabled } from '../enhancements.js';

// The player-info dialog composes the three PICTs 8518 (top strip,
// 413x40, tab row) / 8519 (black content pane, tiled 1:1 to the content
// height) / 8520 (bottom strip, 413x40, Done row). The pane's height, and
// with it where the bottom strip and its buttons land, is per page:
// player_info_layout.ts (the stock 147 is a floor that prose grows).
//
// Everything below was measured on the p_properties/*.png references
// (1920x1080) by correlating the PICTs themselves against them and by
// template-matching the button end-cap sprites (7500/7502 normal,
// 7506/7508 grey):
//
//   - 8518 lands at screen (754,427) and 8520 at (754,614) on ALL FIVE
//     pages, so the stock dialog is 413x227 — the content pane is 147
//     tall, not the 150 assumed before (227 = round((1080-227)/2) = 427
//     from the top, i.e. plainly centred).
//   - The four tabs' sprites start at frame x = 7 / 107 / 207 / 307,
//     y = 8, each 99 wide (a 73px middle between two 13px caps) — so
//     TAB_WIDTH is 73, not 66, and the row sits 8px into the strip
//     rather than 10.5.
//   - Done's sprite is at frame (293,195), 73 wide; Jettison Cargo's at
//     (60,195), 124 wide (cargo_with_stuff.png) — 8px into 8520.
//   - Text rows: labels at frame x=9 (left column) and x=209 (right),
//     values 75px further right, first row's ink at frame y=45, 16px
//     pitch (general.png's nine left rows run y=45..173).
//
// All of it is FRAME-LOCAL: the pieces live in one `frame` container whose
// position is the layout's whole-pixel origin.
const WIDTH = PINFO_WIDTH;

/** Frame-local left edges of the four tab button SPRITES. */
const TAB_X = [7, 107, 207, 307];
const TAB_WIDTH = 73;
// A Button's sprite starts at its container.x (button.ts LEFT_POS), so the
// measured sprite left edges above are the buttons' positions as they are.
const DONE_X = 293;
const DONE_WIDTH = 73;
const JETTISON_X = 60;
const JETTISON_WIDTH = 124;

/** Text-box origin sits INK_TO_BOX above the ink it renders; the
 * references' first table row inks at frame y=45. */
const CONTENT_X = 9;
const CONTENT_TOP = PINFO_TABLE_TOP;
const ROW_HEIGHT = PINFO_TABLE_ROW_HEIGHT;
const VALUE_OFFSET = 75;
const RIGHT_COLUMN_X = 209;

/** Geneva 9.4 — the same bitmap face the comm dialogs and mission popups
 * use (popup_layout's POPUP_FONT), at this dialog's 16px pitch. Row LABELS
 * are dim in the references and the values beside them white. */
const INFO_FONT: Partial<PIXI.ITextStyle> = {
    fontFamily: 'Geneva', fontSize: 9.4, fill: 0xffffff,
    align: 'left', wordWrap: false, lineHeight: ROW_HEIGHT,
};
const LABEL_FONT: Partial<PIXI.ITextStyle> =
    { ...INFO_FONT, fill: 0xa0a0a0 };
/**
 * The prose pages (Cargo / Extras / Honors) are NOT set on the table's 16px
 * step: cargo_with_stuff.png's three paragraphs ink at frame y = 48 / 72 / 96,
 * a 24px paragraph pitch — one blank line at the font's natural 12px leading,
 * the same pitch the mission popups use (popup_layout.POPUP_LINE_HEIGHT). The
 * table's 16 is an explicit per-row step, not the font's leading.
 */
const PROSE_TOP = PINFO_PROSE_TOP;
const PROSE_FONT: Partial<PIXI.ITextStyle> = {
    ...INFO_FONT, wordWrap: true, wordWrapWidth: WIDTH - 20,
    lineHeight: PINFO_PROSE_LINE_HEIGHT,
};

type Page = 'general' | 'cargo' | 'extras' | 'honors';

/**
 * The Jettison Cargo confirmation, verbatim from stock STR# 2002 ("misc
 * strings", 0-based index 290), measured on the original as a native
 * Cancel / OK alert (reference "Jettison cargo, wave 55").
 */
export const JETTISON_CONFIRM = 'Are you sure you want to jettison your cargo?';
export const JETTISON_STRING_TABLE = 'nova:2002';
export const JETTISON_CONFIRM_INDEX = 290;
/** The status line after an in-flight jettison that failed no mission
 * (STR# 2002, index 288); one that did says "Mission failed.". */
export const CARGO_JETTISONED = 'Cargo jettisoned.';
export const CARGO_JETTISONED_INDEX = 288;

/**
 * Empties the shown ship's hold, once the player has confirmed (see
 * nova_plugin/ship/jettison_cargo.ts): in flight it sends the
 * `jettisonCargo` input record, docked it edits the landing's working
 * copy. Resolves false when nothing was done.
 */
export type PlayerInfoJettison = () => boolean | Promise<boolean>;

/**
 * The player's cargo-carrying escorts' holds, as the Cargo page counts them
 * (fleet_cargo.ts sumFleetCargo's members): docked, the landed roster's and
 * this landing's hires'; in flight, the escorts in this world. Empty or
 * absent: the player flies alone and the page is the ship's.
 */
export type PlayerInfoFleet = readonly FleetMemberCargo[];

/**
 * The Cargo page's prose with cargo-carrying escorts along, as the original
 * prints it (reference "Fleet cargo fill and drain order, cargofirst",
 * cf_b): the FLEET's goods (one pool) and its free space, with the
 * player's own free space in brackets — or, with nothing aboard any of
 * the fleet's ships, one line.
 */
export function fleetCargoProse(items: readonly string[] | undefined,
    fleetFree: number, shipFree: number): string[] {
    if (items === undefined) {
        return [FLEET_NO_CARGO];
    }
    return ['Current cargo in your fleet:', items.join('\n'),
        `Free cargo space in your fleet: ${fleetFree} tons `
        + `(${shipFree} tons free in your ship)`];
}

/** The Cargo page with nothing aboard the fleet (cf_b, after a jettison). */
export const FLEET_NO_CARGO = "You don't have any cargo aboard your fleet's ships";

/**
 * Warms the caches the General page's synchronous render reads for its
 * "System:" and "Legal Status:" rows: the current system and its STATUS
 * government (the system's own, or gövt 128 for an independent one —
 * reputation.ts's statusGovtOf). Awaited by the dialog's load() before
 * the first render, so the status is never first drawn against an
 * unresolved govt (CrimeTol read as 0: unscaled tiers, -30 "Criminal"
 * where the Federation's own tolerance makes it an "Offender") and only
 * corrected on the next page flip. A system or govt this build cannot
 * resolve is simply left unresolved; the render shows "-" for it.
 */
export async function stageSystemStatus(data: SimulationGameDataInterface,
    systemId: string | undefined): Promise<void> {
    if (!systemId) {
        return;
    }
    try {
        const system = await data.data.System.get(systemId);
        await data.data.Govt.get(statusGovtOf(system.govt));
    } catch {
        // Unresolvable: the row reads "-".
    }
}

/**
 * The ShipPhysics the player-info dialog reports for the player's ship:
 * the hull's numbers with the ship's CURRENT outfits summed onto them.
 *
 * WHY THIS IS NOT JUST `entity.components.get(ShipPhysicsComponent)`.
 * While the player is landed their entity is out of the world, and the
 * outfitter DELETES ShipPhysicsComponent from it so that takeoff rebuilds
 * it with the new outfit set (spaceport.ts showOutfitter; an outfit
 * granted by an accepted mission does the same, mission_accept.ts). So
 * after any visit to the outfitter the component is simply ABSENT while
 * still docked, and the old `component ?? shipData.physics` fallback
 * printed the BARE HULL's Speed / Accel / Turn — every outfit modifier
 * silently vanished from the General page until the player took off.
 *
 * Re-deriving goes through ship_plugin's deriveShipPhysics, the very
 * function the takeoff deriver uses, over the same outfit state — so the
 * landed numbers are the ones the ship will fly with (player_info_physics_test
 * pins that identity). The result is deliberately NOT attached to the
 * entity: setting a derived component on a DETACHED entity fires no
 * ChangeEvent, which is exactly the off-world staleness the reconciling
 * stat systems in ship_plugin.ts exist to undo.
 *
 * `attached` (the entity's own ShipPhysicsComponent, while it still has
 * one) then the bare hull are the fallbacks for a cold outfit cache —
 * the dialog's load() awaits every owned outfit first, so a miss means
 * an outfit whose data failed to load at all.
 */
export function dialogShipPhysics(gameData: SimulationGameDataInterface,
    shipData?: ShipData, outfits?: OutfitsState,
    attached?: ShipPhysics): ShipPhysics | undefined {
    if (shipData && outfits) {
        const derived = deriveShipPhysics(shipData, gameData, outfits);
        if (derived) {
            return derived;
        }
    }
    return attached ?? shipData?.physics;
}

/**
 * One line of a table page.
 *
 * The ordinary row is a dim `label` in the left column and a white `value`
 * 75px further right (VALUE_OFFSET) — the two-column table the reference
 * screenshots show on both halves of the General page.
 *
 * The BUDGET rows are the exception, and the reference is unambiguous about
 * it. Measured off p_properties/general.png's last row, the ink runs:
 * "Expenses:" at frame x 9..52 in the dim label grey (0xa0a0a0-ish, the
 * screenshot's 192), then "3,300 credits" at 60..121 in white, then
 * "per day" at 126..158 dim again. So the value does NOT start in the value
 * column (which is at 84) — the line simply FLOWS: label, value, tail, each
 * a space apart, with only the middle run white. Hence `flow` and `tail`.
 */
export interface InfoRow {
    /** Dim, left column. */
    label: string;
    /** White. */
    value: string;
    /** Dim text after the value on the same line ("per day"). */
    tail?: string;
    /** Run the value straight on from the label instead of starting it in
     * the value column. */
    flow?: boolean;
}

/**
 * The General page's three physics rows, straight off the physics
 * `dialogShipPhysics` resolved. Turn rate is stored in rad/sec (raw EVN
 * units * 0.3°/sec); speed and acceleration in px/sec and px/sec^2 (raw
 * times the parser's ShipSpeedConversionFactor / ShipAccelerationConversion-
 * Factor). Display the original's raw-unit numbers, as the reference does. All
 * three read '-' only when the ship's physics could not be resolved at
 * all (no ship data).
 */
export function physicsRows(physics?: ShipPhysics): InfoRow[] {
    if (!physics) {
        return [{ label: 'Turn Rate:', value: '-' },
            { label: 'Accel Rate:', value: '-' },
            { label: 'Max Speed:', value: '-' }];
    }
    return [
        { label: 'Turn Rate:',
            value: `${Math.round(physics.turnRate * 180 / Math.PI)}°/sec` },
        { label: 'Accel Rate:',
            value: `${Math.round(
                physics.acceleration / ShipAccelerationConversionFactor)}` },
        { label: 'Max Speed:',
            value: `${Math.round(
                physics.speed / ShipSpeedConversionFactor)}` },
    ];
}

/**
 * "Shield Status: 100% (150)" — the percentage the original shows, plus the
 * ship's TOTAL shield or armor points in parentheses (Matthew: "let's put
 * the total shields / armor next to Shield Status and Armor Status like we
 * do for energy"). The TOTAL and not "current/max": the parenthesis on the
 * Energy row is a derived capacity figure ("(5 jumps)"), so the matching
 * thing to put here is the capacity too, and the percentage already says
 * where in that capacity the ship is.
 *
 * THE CAPACITY COMES FROM THE DERIVED PHYSICS, not from the Stat's own max,
 * and the percentage is taken against that same number. This is the docked
 * staleness `dialogShipPhysics` exists for, one layer on: while the player
 * is landed the outfitter deletes ShipPhysicsComponent so takeoff rebuilds
 * it, and the Stat's `max` is only reconciled by the stat systems once the
 * ship is back in the world (ship_plugin's shipStatSystem). Reading the
 * stale max would print the shield capacity the player had BEFORE they
 * bought the booster they are standing in the outfitter holding. Taking the
 * percentage against the same max keeps the pair honest: a freshly bought
 * booster reads "95% (44)" — 42 points of shielding in a 44-point envelope,
 * which is exactly what lifts off — rather than a "100%" that is not true of
 * either number.
 *
 * '-' when there is no capacity to report at all (no physics and no stat, or
 * a hull with none of that stat), as the other unresolved rows do.
 *
 * The total is a NovaJS Enhancement ("Shield and armor totals"): with
 * `showTotal` false the row reads the original's bare "100%"
 * (p_properties/general.png).
 */
export function healthStatus(stat?: { current: number, max: number },
    derivedMax?: number, showTotal = true): string {
    const max = derivedMax ?? stat?.max;
    if (max === undefined || max <= 0) {
        return '-';
    }
    const current = Math.max(0, Math.min(max, stat?.current ?? max));
    const percent = `${Math.round(100 * current / max)}%`;
    return showTotal ? `${percent} (${Math.round(max)})` : percent;
}

/**
 * The budget line under Energy Status, in the reference's own words:
 * "Expenses: 3,300 credits per day".
 *
 * ONE LINE, NOT TWO, and the layout is what settles it. The content pane is
 * 147px tall and the table steps 16px from an ink baseline at frame y=45, so
 * the left column has room for exactly NINE rows (y = 45..173) — and
 * p_properties/general.png uses all nine: the eight fixed rows (Pilot Name
 * through Energy Status) plus one budget line. A tenth row would ink at y=189
 * and land on the 8520 bottom strip, over the Done button. The original's
 * General page is dimensioned for one budget row, so this reports the NET of
 * the day's books and labels it with its sign:
 *
 *     income > expenses   ->  "Income: N credits per day"
 *     expenses > income   ->  "Expenses: N credits per day"
 *
 * That is also the honest reading of the line: it is what a day does to the
 * player's credits, which is exactly what `settleDailyBudget` applies. A
 * pilot drawing a 200 cr salary while paying a 1,100 cr Viper is 900 cr a day
 * worse off, and the line says so.
 *
 * IT ONLY APPEARS WHEN THERE IS SOMETHING TO SAY. The reference pilot pays
 * escorts and draws no salary, so their page shows the Expenses line and
 * nothing else; a pilot with no escorts and no salaried ränk gets the eight
 * rows the dialog has always had, rather than "0 credits per day". Books that
 * happen to balance (a salary that exactly covers the flock) are in that
 * same "nothing happens to your credits" case and print nothing.
 *
 * The numbers are {@link DailyBudget}'s, which is the very computation
 * `advanceEntityDate` settles the player's credits with (daily_budget.ts) —
 * the rate quoted here is the rate charged.
 */
export function budgetRows(budget: DailyBudget): InfoRow[] {
    const net = Math.round(budget.income) - Math.round(budget.expenses);
    if (net === 0) {
        return [];
    }
    return [{
        label: net > 0 ? 'Income:' : 'Expenses:',
        value: `${Math.abs(net).toLocaleString()} credits`,
        tail: 'per day',
        flow: true,
    }];
}

/**
 * The player-info dialog ('p'): four pages — General, Cargo, Extras,
 * Honors — on the 8518/8519/8520 three-part frame, per the
 * p_properties reference screenshots. Toggles from flight and from the
 * spaceport. Its one action is the Cargo page's Jettison Cargo, shown
 * with something aboard and live in flight and docked alike (reference
 * "Jettison cargo, wave 55"): a Cancel / OK confirmation, then the
 * {@link PlayerInfoJettison} it was shown with, and the dialog closes.
 */
export class PlayerInfoDialog {
    container = new PIXI.Container();
    private controls: MenuControls;
    private closed = new Subject<void>();
    private tabs: { [page in Page]: Button };
    private jettison: Button;
    private jettisonAction?: PlayerInfoJettison;
    private jettisonConfirm: AlertConfirmDialog;
    private jettisonPrompt = JETTISON_CONFIRM;
    private done: Button;
    /** Every piece of the dialog except the modal shield, frame-local:
     * positioned at the current layout's origin. */
    private frame = new PIXI.Container();
    private middle: PIXI.TilingSprite;
    private bottom: PIXI.Sprite;
    /** The page's text. Scrolls (by its y) inside `contentMask`. */
    private content = new PIXI.Container();
    /** Clips the text to the pane (or, while scrolling, to the text
     * window), so nothing can ever draw over the bottom strip again. */
    private contentMask = new PIXI.Graphics();
    private layout: PlayerInfoLayout = playerInfoLayout(undefined, Infinity);
    /** Pixels the prose is scrolled by: whole lines, 0..layout.maxScroll. */
    private scroll = 0;
    /** Wrapped line count of the current prose page (see addProse);
     * undefined on the General table. */
    private proseLines?: number;
    private page: Page = 'general';
    private entity?: Entity;
    /** The cargo escorts' holds this opening counts (see PlayerInfoFleet). */
    private fleet: PlayerInfoFleet = [];
    private shipData?: ShipData;
    private cargoCapacity = 0;
    /** Standard cargo names (STR# 4000), loaded on first show. */
    private cargoNames: string[] = [];
    /** Their lowercase running-text variants (STR# 4001), likewise. */
    private cargoNamesLower: string[] = [];
    /** jünk id -> LCName, for the jünk aboard the fleet at this opening. */
    private junkNames = new Map<string, string>();
    private outfitNames = new Map<string, ExtrasOutfitInfo>();
    /** The player's active ranks, loaded on show for the Honors page. */
    private ranks: RankData[] = [];
    /** The same ranks by id, for the General page's salary arithmetic. */
    private rankData = new Map<string, RankData>();
    /** Ship classes of the escorts on the player's payroll, for Expenses. */
    private payrollShips = new Map<string, ShipData>();
    /** The stellars the pilot has dominated, for the tribute in Income. */
    private dominatedPlanets = new Map<string, PlanetData>();
    /**
     * The "Pilot Name:" row's quiet fallback for a ship that carries no
     * pilot name: the active pilot file's label in the pilot list (set by
     * display/player_info_plugin.ts). Without one the row shows "-".
     */
    pilotLabel?: () => string | undefined;

    constructor(private displayAssets: DisplayAssetDataInterface,
        private simulationData: SimulationGameDataInterface,
        controlEvents: Observable<ControlEvent>,
        /** The system the player is currently in (for Legal Status). */
        private getSystemId?: () => string | undefined,
        /** The UI-logical screen size the dialog is centred in, read on
         * every page flip: a page too tall for it scrolls. */
        private getScreenSize?: () => { x: number, y: number }) {
        this.container.name = 'PlayerInfo';
        this.container.visible = false;

        // A modal shield behind the frame, so clicks can't reach the
        // screen underneath while the dialog is up.
        const shield = new PIXI.Graphics()
            .beginFill(0x000000, 0.001)
            .drawRect(-4000, -4000, 8000, 8000)
            .endFill();
        shield.interactive = true;
        this.container.addChild(shield);

        this.frame.name = 'PlayerInfoFrame';
        this.container.addChild(this.frame);
        // The pane is drawn 1:1 and TILED, never stretched: 8519 is a
        // 413x215 strip of pure black between a 5px and a 6px metal
        // border whose grain differs on every one of its 215 rows, so
        // stretching it would smear the grain into vertical streaks.
        // Tiled, a pane up to 215 tall is the art itself, and a taller one
        // repeats it over the black interior (only the thin borders carry
        // a seam every 215px).
        const top = displayAssets.spriteFromPict('nova:8518');
        this.middle = new PIXI.TilingSprite(
            displayAssets.textureFromPict('nova:8519'),
            WIDTH, this.layout.contentHeight);
        this.middle.position.set(0, PINFO_TOP_HEIGHT);
        this.bottom = displayAssets.spriteFromPict('nova:8520');
        top.interactive = this.middle.interactive
            = this.bottom.interactive = true;
        this.frame.addChild(top, this.middle, this.bottom);

        const tabButton = (label: ButtonLabelIndex, page: Page,
            slot: number) => {
            const button = new Button(displayAssets, label, TAB_WIDTH, {
                x: TAB_X[slot],
                y: PINFO_TAB_Y,
            });
            button.click.subscribe(() => this.showPage(page));
            return button;
        };
        this.tabs = {
            general: tabButton(ButtonLabel.General, 'general', 0),
            cargo: tabButton(ButtonLabel.InfoCargo, 'cargo', 1),
            extras: tabButton(ButtonLabel.Extras, 'extras', 2),
            honors: tabButton(ButtonLabel.Honors, 'honors', 3),
        };
        for (const tab of Object.values(this.tabs)) {
            this.frame.addChild(tab.container);
        }

        // The reference's Jettison Cargo button (cargo page, with cargo
        // aboard). Live whenever the dialog was shown with an action;
        // its y, like Done's, follows the bottom strip (applyLayout).
        this.jettison = new Button(displayAssets, ButtonLabel.JettisonCargo,
            JETTISON_WIDTH, { x: JETTISON_X, y: 0 });
        this.jettison.state = 'grey';
        this.jettison.container.visible = false;
        this.jettison.click.subscribe(() => void this.jettisonCargo());
        this.frame.addChild(this.jettison.container);

        this.done = new Button(displayAssets, ButtonLabel.Done, DONE_WIDTH,
            { x: DONE_X, y: 0 });
        this.done.click.subscribe(() => this.closed.next());
        this.frame.addChild(this.done.container);

        this.content.mask = this.contentMask;
        this.frame.addChild(this.contentMask, this.content);
        this.applyLayout(this.layout);

        // The confirmation is centred on the screen, which is the
        // container's origin (the frame sits at the layout's offset).
        this.jettisonConfirm = new AlertConfirmDialog(controlEvents,
            'JettisonConfirm', undefined, false, { displayAssets });
        this.container.addChild(this.jettisonConfirm.container);
        void displayAssets.data.StringTable.get(JETTISON_STRING_TABLE)
            .then(table => {
                this.jettisonPrompt =
                    table.strings[JETTISON_CONFIRM_INDEX]?.trim()
                    || JETTISON_CONFIRM;
            }).catch(() => { /* Keep the stock wording. */ });

        // The wheel scrolls a page too tall for the screen. Bound on the
        // whole dialog — the modal shield included, which the events
        // bubble up from — since the dialog owns the screen while it is up.
        // PIXI only calls a container's listeners when the container is
        // itself interactive.
        this.container.eventMode = 'static';
        this.container.on('wheel',(event: PIXI.FederatedWheelEvent) => {
            if (event.deltaY !== 0) {
                this.scrollBy(Math.sign(event.deltaY) * PINFO_WHEEL_LINES);
            }
        });

        this.controls = new MenuControls(controlEvents, {
            // 'p' toggles the dialog closed again; 'd' backs out too.
            properties: () => this.closed.next(),
            depart: () => this.closed.next(),
            // A page taller than the screen scrolls: the arrows a line at
            // a time, left / right a window at a time — what the rollback
            // list maps PageUp / PageDown onto, the game's control set
            // having no page actions of its own.
            up: () => this.scrollBy(-1),
            down: () => this.scrollBy(1),
            left: () => this.scrollBy(-playerInfoPageLines(this.layout)),
            right: () => this.scrollBy(playerInfoPageLines(this.layout)),
        });
    }

    /** Places the frame, the pane's height, the bottom strip and its
     * buttons, and the text clip for one page's layout. */
    private applyLayout(layout: PlayerInfoLayout) {
        this.layout = layout;
        this.frame.position.set(layout.origin.x, layout.origin.y);
        this.middle.height = layout.contentHeight;
        this.bottom.position.set(0, layout.bottomY);
        this.done.container.position.y = layout.buttonY;
        this.jettison.container.position.y = layout.buttonY;
        const { x, y, width, height } = layout.clip;
        this.contentMask.clear().beginFill(0xffffff)
            .drawRect(x, y, width, height).endFill();
        this.scrollBy(0);
    }

    /** Scrolls the prose by whole lines, clamped to the page's range. */
    private scrollBy(lines: number) {
        this.scroll = scrollPlayerInfo(this.scroll, lines, this.layout);
        this.content.position.y = -this.scroll;
    }

    /** Sizes the frame to the current page (see player_info_layout). */
    private relayout() {
        this.applyLayout(playerInfoLayout(this.proseLines,
            this.getScreenSize?.().y ?? Infinity));
    }

    /**
     * Closes the dialog from outside (its display world is being torn
     * down mid-jump, or the player landed with it up), releasing the
     * MenuControls binding. No-op when not shown, except that an open
     * still loading is called off.
     */
    dismiss() {
        this.openTicket++;
        if (this.jettisonConfirm.shown) {
            this.jettisonConfirm.cancel();
        }
        if (this.container.visible) {
            this.closed.next();
        }
    }

    /** Bumped by {@link dismiss}: a show() still loading when it comes
     * gives up rather than bind over whatever took the screen (a landing:
     * display/flight_overlays.ts). */
    private openTicket = 0;

    /** Shows the dialog and resolves when the player dismisses it. */
    async show(entity: Entity, jettison?: PlayerInfoJettison,
        fleet?: PlayerInfoFleet): Promise<void> {
        const ticket = this.openTicket;
        this.entity = entity;
        this.jettisonAction = jettison;
        this.fleet = fleet ?? [];
        try {
            await this.load(entity);
        } catch (e) {
            console.warn('Player info failed to load game data:', e);
        }
        if (ticket !== this.openTicket || this.container.destroyed) {
            return;
        }
        this.showPage(this.page);
        this.container.visible = true;
        this.controls.bind();
        await firstValueFrom(this.closed);
        this.controls.unbind();
        this.container.visible = false;
    }

    /**
     * Jettison Cargo: the native confirmation, then (on OK) the action,
     * and the dialog closes (both measured: Cancel leaves the dialog as it
     * was). No-op without an action or while the alert is already up.
     */
    private async jettisonCargo() {
        const action = this.jettisonAction;
        if (!action || this.jettisonConfirm.shown
            || !this.container.visible) {
            return;
        }
        // The original greys the button behind its alert.
        this.jettison.state = 'grey';
        const confirmed = await this.jettisonConfirm.show(this.jettisonPrompt);
        this.jettison.state = 'normal';
        if (!confirmed || !this.container.visible) {
            return;
        }
        try {
            await action();
        } catch (e) {
            console.warn('Jettison failed:', e);
        }
        this.closed.next();
    }

    /** The open Jettison Cargo confirmation, for headless driving. */
    get jettisonAlert(): AlertConfirmDialog {
        return this.jettisonConfirm;
    }

    private async load(entity: Entity) {
        const shipId = entity.components.get(ShipComponent)?.id;
        this.shipData = shipId
            ? await this.simulationData.data.Ship.get(shipId) : undefined;
        this.cargoCapacity =
            await computeCargoCapacity(entity, this.simulationData);
        // The General page's System / Legal Status rows read caches.
        await stageSystemStatus(this.simulationData, this.getSystemId?.());
        if (this.cargoNames.length === 0) {
            const ids = await this.simulationData.ids;
            if (ids.PlayerStart[0]) {
                const start = await this.simulationData.data
                    .PlayerStart.get(ids.PlayerStart[0]);
                this.cargoNames = [...start.cargoNames];
                this.cargoNamesLower = [...start.cargoNamesLower];
            }
        }
        // The LCNames of the jünk aboard (the ship's and the cargo
        // escorts' holds), for the Cargo page.
        for (const hold of [entity.components.get(CargoComponent),
            ...this.fleet.map(member => member.cargo)]) {
            for (const [key, tons] of hold ?? []) {
                const id = key.slice('junk:'.length);
                if (tons <= 0 || !key.startsWith('junk:')
                    || this.junkNames.has(id)) {
                    continue;
                }
                try {
                    const junk = await this.simulationData.data.Junk.get(id);
                    this.junkNames.set(id, junk.lcName.trim()
                        || displayName(junk.name).toLowerCase());
                } catch {
                    // A jünk this build cannot resolve reads "cargo".
                }
            }
        }
        // The player's active ranks, for the Honors page. Only the ones
        // they actually hold are fetched — the set is at most a handful.
        const active = entity.components.get(ActiveRanksComponent);
        const loaded = new Map<string, RankData>();
        for (const id of active ?? []) {
            try {
                loaded.set(id, await this.simulationData.data.Rank.get(id));
            } catch {
                // A rank this build cannot resolve is simply not listed.
            }
        }
        this.ranks = activeRankData(active, id => loaded.get(id));
        this.rankData = loaded;

        // The hulls of the escorts drawing a wage, so the General page's
        // "Expenses:" line can price them (mission_session.loadPayrollShips
        // is the same fetch the date advance does before it charges).
        this.payrollShips =
            await loadPayrollShips(entity, this.simulationData);
        // The stellars paying the pilot tribute (#353), so "Income:"
        // includes it: the same Tribute figure the date advance pays.
        const dominatedPlanets = new Map<string, PlanetData>();
        for (const id of entity.components.get(DominatedComponent) ?? []) {
            try {
                dominatedPlanets.set(id,
                    await this.simulationData.data.Planet.get(id));
            } catch {
                // A stellar this build cannot resolve pays nothing.
            }
        }
        this.dominatedPlanets = dominatedPlanets;

        // Outfit names and prices, for the Extras page.
        this.outfitNames.clear();
        const outfits = entity.components.get(OutfitsStateComponent);
        if (outfits) {
            for (const id of outfits.keys()) {
                try {
                    const outfit =
                        await this.simulationData.data.Outfit.get(id);
                    this.outfitNames.set(id, {
                        name: displayName(outfit.name),
                        // What it cost on THIS hull (oütf 0x0200 scales
                        // the price by the ship's mass), which is what
                        // the trade-in line below values at 50%.
                        price: outfitPrice(outfit, this.shipData),
                        builtIn: outfit.builtIn,
                        showAsRank: outfit.showAsRank,
                    });
                } catch {
                    this.outfitNames.set(id, {
                        name: id, price: 0, builtIn: false,
                        showAsRank: false,
                    });
                }
            }
        }
    }

    private showPage(page: Page) {
        this.page = page;
        // The current page's tab is the greyed one, as in the
        // reference screenshots.
        for (const [name, tab] of Object.entries(this.tabs)) {
            tab.state = name === page ? 'grey' : 'normal';
        }
        // Jettison Cargo only appears on the cargo page and only when
        // there is cargo aboard (compare p_properties/cargo.png — no
        // button — with cargo_with_stuff.png; wave 55 measured the empty
        // hold's page the same way).
        // With cargo escorts along, goods aboard any of them count: the
        // original's Jettison empties the fleet's pool (jettison_cargo.ts).
        const hasCargo = hasJettisonableCargo(
            this.entity?.components.get(CargoComponent),
            this.entity?.components.get(MissionsComponent))
            || this.fleet.some(member =>
                hasJettisonableCargo(member.cargo as Cargo | undefined,
                    undefined));
        this.jettison.container.visible = page === 'cargo' && hasCargo;
        this.jettison.state = this.jettisonAction ? 'normal' : 'grey';
        destroyChildren(this.content);
        // A page opens at its top. The prose renderers set the wrapped
        // line count that sizes the pane; the General table leaves it
        // undefined and keeps the stock pane.
        this.scroll = 0;
        this.proseLines = undefined;
        if (!this.entity) {
            this.relayout();
            return;
        }
        switch (page) {
            case 'general':
                this.renderGeneral(this.entity);
                break;
            case 'cargo':
                this.renderCargo(this.entity);
                break;
            case 'extras':
                this.renderExtras(this.entity);
                break;
            case 'honors':
                this.renderHonors();
                break;
        }
        this.relayout();
    }

    private addRows(rows: InfoRow[], x: number) {
        rows.forEach((row, i) => {
            const y = CONTENT_TOP + i * ROW_HEIGHT;
            const labelText = new PIXI.Text(row.label, LABEL_FONT);
            labelText.position.set(x, y);
            this.content.addChild(labelText);
            // A `flow` row is one sentence with a white middle, so each run
            // is placed by MEASURING THE PREFIX of the whole string rather
            // than by adding up the widths of the runs: that is what makes
            // "Expenses:" + " 3,300 credits" + " per day" lay out exactly as
            // the single string would, spaces and kerning included.
            const width = (text: string) => PIXI.TextMetrics.measureText(
                text, new PIXI.TextStyle(LABEL_FONT)).width;
            const valueX = row.flow ? width(row.label) : VALUE_OFFSET;
            const valueText = new PIXI.Text(
                row.flow ? ` ${row.value}` : row.value, INFO_FONT);
            valueText.position.set(x + valueX, y);
            this.content.addChild(valueText);
            if (row.tail !== undefined) {
                const tailText = new PIXI.Text(` ${row.tail}`, LABEL_FONT);
                tailText.position.set(x + (row.flow
                    ? width(`${row.label} ${row.value}`)
                    : valueX + width(row.value)), y);
                this.content.addChild(tailText);
            }
        });
    }

    private addProse(lines: string[]) {
        const prose = lines.join('\n\n');
        const text = new PIXI.Text(prose, PROSE_FONT);
        text.position.set(CONTENT_X, PROSE_TOP);
        this.content.addChild(text);
        // PIXI's own wrap of exactly this text in exactly this style — the
        // lines the Text above draws, blank paragraph lines included — so
        // the pane is sized to what is actually on it.
        this.proseLines = PIXI.TextMetrics.measureText(prose,
            new PIXI.TextStyle(PROSE_FONT)).lines.length;
    }

    private renderGeneral(entity: Entity) {
        const date = entity.components.get(GameDateComponent);
        const credits = entity.components.get(CreditsComponent);
        const shield = entity.components.get(ShieldComponent);
        const armor = entity.components.get(ArmorComponent);
        // NovaJS Enhancement: the totals beside the percentages.
        const totals = enhancementEnabled('enhShieldArmorTotals');
        const fuel = entity.components.get(FuelComponent);
        const rating = entity.components.get(CombatRatingComponent);
        const records = entity.components.get(LegalRecordsComponent);
        // Re-derived from the ship's current outfits rather than read off
        // the entity, which while landed may have no ShipPhysicsComponent
        // at all — see dialogShipPhysics. load() has already awaited every
        // owned outfit's data, so the cache it reads is warm.
        const physics = dialogShipPhysics(this.simulationData, this.shipData,
            entity.components.get(OutfitsStateComponent),
            entity.components.get(ShipPhysicsComponent));

        const percent = (part?: { current: number, max: number }) =>
            part && part.max > 0
                ? `${Math.round(100 * part.current / part.max)}%` : '-';

        const systemId = this.getSystemId?.();
        // Legal status is with the current system's government (gövt
        // 128's for an independent one), whose id keys the player's
        // legal records and whose CrimeTol scales the tiers.
        const legal = systemId
            ? this.systemLegalStatus(systemId, records) ?? '-' : '-';

        // The pilot's and the ship's names are player state
        // (PlayerNamesComponent, player_names.ts): "Pilot Name: Matt" and
        // "Ship Name: Heavy Shuttle 244" on p_properties/general.png. Drawn
        // as plain PIXI text, like every row here.
        const names = entity.components.get(PlayerNamesComponent);
        const shipClass = this.shipData
            ? displayName(this.shipData.name) : undefined;
        const left: InfoRow[] = [
            { label: 'Pilot Name:',
                value: playerPilotName(names, this.pilotLabel?.()) ?? '-' },
            { label: 'Current Date:', value: date ? formatDate(date) : '-' },
            { label: 'System:', value: this.systemName ?? '-' },
            { label: 'Legal Status:', value: legal },
            { label: 'Combat Rating:',
                value: combatRatingName(rating?.kills ?? 0) },
            { label: 'Shield Status:',
                value: healthStatus(shield, physics?.shield, totals) },
            { label: 'Armor Status:',
                value: healthStatus(armor, physics?.armor, totals) },
            { label: 'Energy Status:', value: fuel
                ? `${percent(fuel)} (${Math.floor(fuel.current / 100)} jumps)`
                : '-' },
            // "Income:" / "Expenses:", each only when there is one — the
            // reference pilot pays escorts and draws no salary, so
            // general.png shows Expenses alone (budgetRows).
            ...budgetRows(this.budget(entity, credits?.credits ?? 0)),
        ];
        const right: InfoRow[] = [
            // The name the player gave the ship at the shipyard (or the
            // derived "<class> <number>" before they named one), and the
            // hull's class. An entity that never went through player_start
            // (a spec) has no stored name and shows the class in both.
            { label: 'Ship Name:',
                value: playerShipName(names, undefined) ?? shipClass ?? '-' },
            { label: 'Ship Class:', value: shipClass ?? '-' },
            ...physicsRows(physics),
            { label: 'Credits:',
                value: credits ? credits.credits.toLocaleString() : '-' },
        ];
        this.addRows(left, CONTENT_X);
        this.addRows(right, RIGHT_COLUMN_X);
    }

    /**
     * The player's daily books as of right now — the numbers the Income /
     * Expenses rows print.
     *
     * Deliberately the SAME call the date advance settles credits with
     * (daily_budget.ts's `dailyBudget`, over the same payroll list from
     * `playerPayroll` and the same rank set): what this dialog quotes is
     * what the next landing or jump will actually debit and credit.
     */
    private budget(entity: Entity, credits: number): DailyBudget {
        return dailyBudget({
            ranks: entity.components.get(ActiveRanksComponent),
            getRank: id => this.rankData.get(id),
            escortShips: playerPayroll(entity),
            getShip: id => this.payrollShips.get(id),
            dominated: entity.components.get(DominatedComponent),
            getPlanet: id => this.dominatedPlanets.get(id),
        }, credits);
    }

    private systemName?: string;

    /**
     * Loads the current system's name and the player's "Legal Status:"
     * there: the starmap's very reading (reputation.ts's
     * legalStatusInSystem — the player's record IN THIS SYSTEM, the system's
     * status government's InitialRec when none, against that govt's
     * CrimeTol; reference "A14 ... wave 13": the `p` screen shows the
     * CURRENT system's record). Undefined
     * (drawn "-") until the system and that govt are cached, which load()
     * sees to before the first render (stageSystemStatus); the kick-off
     * here covers a dialog that outlives a system change.
     */
    private systemLegalStatus(systemId: string,
        records?: ReadonlyMap<string, number>): string | undefined {
        void stageSystemStatus(this.simulationData, systemId);
        const cached = this.simulationData.data.System.getCached(systemId);
        if (!cached) {
            return undefined;
        }
        this.systemName = displayName(cached.name);
        return legalStatusInSystem(records ?? new Map(), systemId,
            cached.govt, id => this.simulationData.data.Govt.getCached(id));
    }

    private renderCargo(entity: Entity) {
        const cargo = entity.components.get(CargoComponent) ?? new Map();
        const missions = entity.components.get(MissionsComponent);
        if (this.fleet.length > 0) {
            // The FLEET's page (cf_b): one pool, the player's own free
            // space in brackets.
            const pooled = sumFleetCargo([
                { cargo, capacity: this.cargoCapacity }, ...this.fleet]);
            const { items, held } = cargoListing(pooled.cargo, missions,
                this.cargoNames, this.cargoNamesLower,
                id => this.junkNames.get(id));
            const empty = held === 0 && !hasJettisonableCargo(cargo, missions);
            this.addProse(fleetCargoProse(empty ? undefined : items,
                Math.max(0, pooled.capacity - held),
                Math.max(0, this.cargoCapacity - cargoUsed(cargo))));
            return;
        }
        const { items, held } = cargoListing(cargo, missions,
            this.cargoNames, this.cargoNamesLower,
            id => this.junkNames.get(id));
        this.addProse(['Current cargo in your ship:', items.join('\n'),
            'Free cargo space: '
            + `${Math.max(0, this.cargoCapacity - held)} tons`]);
    }

    private renderExtras(entity: Entity) {
        const { extras, outfitValue } = extrasListing(
            entity.components.get(OutfitsStateComponent),
            id => this.outfitNames.get(id));
        const lines = ['Current extras for your ship:',
            extras.length > 0 ? extras.join(', ') + '.' : 'None.'];
        if (this.shipData) {
            // Trade-in at the original's shipyard rates: 25% of the
            // hull's and 50% of the outfits' original cost (reference
            // wave 12; shipyard_rules' tradeInValue).
            const tradeIn = Math.floor(
                SHIP_TRADE_IN_FRACTION * this.shipData.price
                + SHIP_TRADE_IN_OUTFIT_FRACTION * outfitValue);
            lines.push(`Ship trade-in value: `
                + `${tradeIn.toLocaleString()} credits`);
        }
        this.addProse(lines);
    }

    private renderHonors() {
        // "the name of that rank is displayed in the player-info dialog ...
        // Ranks with higher weight are displayed first" (EVN Bible, ränk).
        // The RESOURCE NAME is the full rank name shown here — "The name of
        // the ränk resource is the full name of the rank, displayed in the
        // player-info dialog. example: 'Commission of Space Marshall in the
        // Hector Empire'" — not ConvName, which is the conversational <PRK>
        // form.
        //
        // Stock rank names carry an authoring suffix after a semicolon
        // ("Federation Naval Rank of Commander;Fed 1"), the same convention
        // mission names use; only the part before it is player-facing.
        const names = this.ranks
            .map(rank => rank.name.split(';')[0].trim())
            .filter(name => name.length > 0);
        // ...followed by the oütf 0x2000 outfits, which "appear in the
        // Ranks section of the player info dialog instead of in the
        // Extras section" (Bible ~:1985).
        if (this.entity) {
            names.push(...extrasListing(
                this.entity.components.get(OutfitsStateComponent),
                id => this.outfitNames.get(id)).honors);
        }
        this.addProse(['Your ranks and honors:',
            names.length > 0 ? names.join('\n') : 'None.']);
    }
}

/** What the Extras / Honors pages need to know about one owned outfit. */
export interface ExtrasOutfitInfo {
    name: string;
    /** Its price on the player's hull (outfitter_rules' outfitPrice). */
    price: number;
    builtIn: boolean;
    /** oütf 0x2000: listed under Honors rather than Extras. */
    showAsRank: boolean;
}

/** Standard commodities occupy STR# 4000/4001 indices 0..5. */
const STANDARD_CARGO_COUNT = 6;

/**
 * Counts 1..10 spelled out on the Cargo page; 11+ stay in digits
 * (reference "Player-info Cargo page writes one sentence", 2026-11-30:
 * `cs_nums_a` / `cs_nums_b` measured 1, 2, 9, 10 spelled out and 11, 12,
 * 13, 19, 20, 21 in digits).
 */
const CARGO_COUNT_WORDS = [
    'zero', 'one', 'two', 'three', 'four', 'five',
    'six', 'seven', 'eight', 'nine', 'ten',
];

function cargoCountWord(tons: number): string {
    return tons >= 1 && tons <= 10 ? CARGO_COUNT_WORDS[tons] : String(tons);
}

/** Lowercase clause "<N> ton(s) of <what>" for one Cargo page item. */
function tonsOfClause(tons: number, what: string): string {
    return `${cargoCountWord(tons)} ton${tons === 1 ? '' : 's'} of ${what}`;
}

/**
 * Joins lowercase Cargo page clauses into the original's single sentence
 * (reference "Player-info Cargo page writes one sentence", 2026-11-30):
 *  - 0 items: "Nothing."
 *  - 1 item:  "A."
 *  - 2 items: "A and B." (no comma)
 *  - 3+ items: "A, B, and C." (Oxford comma)
 * Capitalizing only the first letter of the sentence.
 */
export function formatCargoSentence(clauses: readonly string[]): string {
    if (clauses.length === 0) {
        return 'Nothing.';
    }
    const first = clauses[0].charAt(0).toUpperCase() + clauses[0].slice(1);
    if (clauses.length === 1) {
        return `${first}.`;
    }
    if (clauses.length === 2) {
        return `${first} and ${clauses[1]}.`;
    }
    return `${first}, ${clauses.slice(1, -1).join(', ')}, and `
        + `${clauses[clauses.length - 1]}.`;
}

/** A jünk key's resource id as a number, for the Cargo page's order. */
function junkOrder(key: string): number {
    const id = Number(key.slice(key.lastIndexOf(':') + 1));
    return Number.isFinite(id) ? id : Number.MAX_SAFE_INTEGER;
}

/**
 * The Cargo page's sentence ("Nothing." for an empty hold) and the tons
 * held. MEASURED (reference "Other cargo: jünk the port doesn't trade
 * (othercargo)", oc_b, and "Player-info Cargo page writes one sentence",
 * 2026-11-30):
 *  - standard commodities (0..5) first, in STR# 4000 order, by their STR#
 *    4001 lowercase names ("equipment"); non-quantityless mission cargo of
 *    standard type 0..5 merges its tonnage into that commodity;
 *  - then mission cargo (and 0-ton passengers), named from the active
 *    mission with the Bible's '*' rule (leading '*' stripped, no tonnage
 *    prefix for quantityless/0-ton entries);
 *  - then jünk in id order, by its LCName (`junkNameLower`), never by key.
 * Counts 1..10 are spelled out ("one".."ten"), 11+ are digits, one ton is
 * singular, and all clauses join into one sentence via formatCargoSentence.
 */
export function cargoListing(cargo: ReadonlyMap<string, number>,
    missions: ReadonlyMap<string, WeightlessCargoFields> | undefined,
    cargoNames: readonly string[], cargoNamesLower: readonly string[],
    junkNameLower: (junkId: string) => string | undefined = () => undefined):
    { items: string[], held: number } {
    let held = 0;
    const standardTons = new Map<number, number>();
    const missionItems: string[] = [];
    const junk: [string, string][] = [];
    const other: string[] = [];
    for (const [key, count] of cargo) {
        if (count <= 0) {
            continue;
        }
        held += count;
        if (key.startsWith('cargo:')) {
            const index = Number(key.slice('cargo:'.length));
            standardTons.set(index, (standardTons.get(index) ?? 0) + count);
        } else if (key.startsWith('junk:')) {
            const name = junkNameLower(key.slice('junk:'.length))?.trim();
            junk.push([key, tonsOfClause(count, name || 'cargo')]);
        } else if (key.startsWith('mission:')) {
            let named = false;
            for (const [missionId, active] of missions ?? []) {
                if (missionCargoKey(missionId) === key
                    && active.cargoType >= 0) {
                    const info = missionCargoName(active.cargoType, cargoNames,
                        cargoNamesLower);
                    if (!info.quantityless
                        && active.cargoType < STANDARD_CARGO_COUNT) {
                        standardTons.set(active.cargoType,
                            (standardTons.get(active.cargoType) ?? 0) + count);
                    } else if (info.quantityless) {
                        missionItems.push(info.lower);
                    } else {
                        missionItems.push(tonsOfClause(count, info.lower));
                    }
                    named = true;
                    break;
                }
            }
            if (!named) {
                missionItems.push(tonsOfClause(count, 'mission cargo'));
            }
        } else {
            other.push(tonsOfClause(count, 'cargo'));
        }
    }
    // A mission's cargo that weighs nothing (a passenger) holds no tons,
    // so it has no key above: the original lists it by name between standard
    // commodities and jünk ("... and Barry Fletcher.", wave 55; cs_pass_2junk).
    for (const [, active] of missions ?? []) {
        if (weightlessCargoAboard(active)) {
            missionItems.push(missionCargoName(
                active.cargoType, cargoNames, cargoNamesLower).lower);
        }
    }
    const standard = [...standardTons.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, tons]) => {
            const lower = cargoNamesLower[index]
                || STANDARD_CARGO_NAMES_LOWER[index]
                || cargoName(index, cargoNames).toLowerCase();
            return tonsOfClause(tons, lower);
        });
    junk.sort((a, b) => junkOrder(a[0]) - junkOrder(b[0])
        || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const clauses = [...standard, ...missionItems,
        ...junk.map(([, clause]) => clause), ...other];
    return { items: [formatCargoSentence(clauses)], held };
}

/**
 * Partitions the ship's outfits between the Extras page and the Honors
 * page, and totals what the Extras trade-in line values.
 *
 *  - A built-in weapon is part of the hull, not an extra the player
 *    bought — and it has no trade-in value, because the shipyard's
 *    valuation prices real oütf items. Listed nowhere.
 *  - An oütf 0x2000 outfit (`showAsRank`) is named under Honors instead
 *    of Extras (Bible ~:1985: "This outfit appears in the Ranks section
 *    of the player info dialog instead of in the Extras section"). It
 *    is still an outfit aboard the ship, so it still counts toward the
 *    trade-in value exactly as the shipyard's own valuation counts it
 *    (shipyard_rules' tradeInValue does not read the flag).
 *  - An outfit the data set cannot name is listed by id, valued at 0.
 */
export function extrasListing(outfits: Iterable<[string, { count: number }]>
    | undefined, info: (id: string) => ExtrasOutfitInfo | undefined):
    { extras: string[], honors: string[], outfitValue: number } {
    const extras: string[] = [];
    const honors: string[] = [];
    let outfitValue = 0;
    for (const [id, { count }] of outfits ?? []) {
        if (count <= 0) {
            continue;
        }
        const outfit = info(id);
        if (outfit?.builtIn) {
            continue;
        }
        const name = outfit?.name ?? id;
        const line = count > 1 ? `${count} x ${name}` : name;
        (outfit?.showAsRank ? honors : extras).push(line);
        outfitValue += (outfit?.price ?? 0) * count;
    }
    return { extras, honors, outfitValue };
}
