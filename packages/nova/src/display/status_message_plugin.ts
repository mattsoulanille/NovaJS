import { currentDateAffixes, DateAffixes } from '../client/date_affixes.js';
import { Emit, Entities, GetEntity, UUID } from "nova_ecs/arg_types";
import { Plugin } from "nova_ecs/plugin";
import { Query } from "nova_ecs/query";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { World } from "nova_ecs/world";
import { BEEP_CANT_DO, UiSoundEvent } from "./ui_sound.js";
import * as PIXI from "pixi.js";
import {
    DisplayAssetDataResource, SimulationGameDataResource, SystemIdResource,
    ProjectileAnimationProvider, displayName, displayNameOf,
} from '../nova_plugin/core/index.js';
import { Entity } from "nova_ecs/entity";
import { SingletonComponent } from "nova_ecs/world";
import { DISTRESS_MESSAGES_STRING_TABLE } from "novadatainterface/string_table_data";
import { ArmorComponent, armorFullyRestored, ShipDataComponent, TargetComponent, ZeroArmorEvent } from '../nova_plugin/ship/index.js';
import { SimulationTimeResource } from './simulation_time.js';
import {
    ActiveMission, GameDateComponent, MissionsComponent, PlayerNamesComponent,
    playerShipName, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import { Optional } from 'nova_ecs/optional';
import { ArrivalRoute, bayCaptureMessage, grantedOutfitsMessage, boardingBlockedMessage, captureAssignedMessage, captureRepelledMessage, cargoRetrievedMessage, contrabandScanMessage, escortRepairedMessage, HYPERGATE_CLEARED_FORMS, hypergateClearedMessage, HYPERSPACE_ARRIVAL_LEADS, JUMP_COLLAPSED_MESSAGE, jumpArrivalMessage, landingBlockedMessage, landingRequestMessage, playerHailMessage, playerPlunderedMessage, plunderSelfDestructMessage, SHIP_DESTROYED_MESSAGE, SHIP_DISABLED_MESSAGE, SHIP_REPAIRED_MESSAGE, stellarClearedMessage, TAKE_OFF_LEADS, takeOffMessage, TARGET_BOARDED_MESSAGE, energyTransferMessage, repairsCompleteMessage, fighterRecalledAtJumpMessage, fightersAbandonedText } from "./status_bar_content.js";
import { FightersRecalledAtJumpEvent } from '../nova_plugin/escorts/index.js';
import { LandingBlockedEvent, LandingClearedEvent, LandingRequestEvent } from "../nova_plugin/travel/index.js";
import { AssistCompleteEvent, BayCaptureEvent, BoardGrantEvent, BOARD_SOUND, CaptureAssignedEvent, BoardingBlockedEvent, BoardingRepelledEvent, EscortRepairedEvent, MissionCargoRetrievedEvent, PlunderSelfDestructEvent, RescueBoardedEvent, SentHail, SentHailComponent, ShipDisabledEvent, ShipRepairedEvent } from "../nova_plugin/encounters/index.js";
import { missionCargoName } from '../nova_plugin/missions/index.js';
import {
    ContrabandScanEvent, DistressCallEvent, distressCallMessage, distressLine,
    PlayerPlunderedEvent,
} from "../nova_plugin/npc/index.js";
import { MissionShipComponent } from '../nova_plugin/player/index.js';
import {
    PersComponent, REINFORCEMENT_STRING_TABLE, ReinforcementArrivalEvent,
    reinforcementArrivalMessage, StellarDominatedEvent,
} from '../nova_plugin/spawn/index.js';
import { tributeResponseText } from '../nova_plugin/encounters/index.js';
import { loadPilotProfile } from '../title/client_prefs.js';
import { targetIdentity } from './target_identity.js';
import { ResizeEvent, ScreenSize } from "./screen_size_plugin.js";
import { Stage } from "./stage_resource.js";
import { DrawDockedStatus } from "./status_bar_docked.js";
import { StatusBarResource } from "./status_bar_resource.js";
import { DockedShipResource } from "./docked_ship.js";
import { showStatusMessage, StatusLineResource } from "./status_line_resource.js";

/**
 * The bottom-left on-screen status line the original game uses for the date on
 * system entry and transient gameplay messages (e.g. "Jumping into the Sanddown
 * system on November 21st, 1177 NC."). Display-only: it reads simulation state
 * (never writes it) and clears a message after STATUS_LINE_HOLD_MS.
 */
/**
 * How long a status-line message stays, in (display, TimeScale-scaled)
 * ms; then the line goes dark AT ONCE, with no fade. Reference "P1 wave 16"
 * (docs/reference_experiments.md, the status line): read frame by frame
 * from a 10 fps recording, eight distress lines each stayed 8.0-8.2 s and
 * then the line went dark at once, and wave 14's recording re-read the same
 * way gives back-to-back 8.0-8.3 s segments. NovaJS uses the one rule for
 * every line (arrival, landing and boarding feedback, scans, hails,
 * distress): only the distress lines were timed closely, and the doc
 * reads its finding as "a status line stays 8 s".
 *
 * The TAKE-OFF line has its own, shorter hold (TAKE_OFF_LINE_HOLD_MS).
 * Not matched (open): a contraband detection long enough to wrap onto two
 * lines stayed at least 12.7 s; whether other holds depend on the message
 * is unmeasured.
 */
export const STATUS_LINE_HOLD_MS = 8000;

/**
 * How long the take-off line ("Launching from Earth on June 24th, 1177
 * NC.") stays: 4.43 / 4.50 / 4.27 s in landedline's three take-offs (30
 * fps recording), 4.3-4.6 s in P1 wave 16's six (reference "The status
 * line while landed (landedline)").
 */
export const TAKE_OFF_LINE_HOLD_MS = 4400;

/** How long a message buoy's line stays: 8.6 and 8.7 s (reference "Message
 * buoys, animated stellars and looped landing sounds", #307, wave 55). */
export const BUOY_LINE_HOLD_MS = 8600;

/**
 * How far short of the space view's width (the window less the status bar)
 * a status line wraps. The one wrapped line measured, a buoy in an 832 px
 * window with a 194 px status bar, broke between 552 and about 576 px;
 * GUESS that the margin is a constant.
 */
const STATUS_LINE_WRAP_MARGIN = 72;

/** The status line's opacity `age` ms after its message was set: fully
 * shown for `holdMs` (STATUS_LINE_HOLD_MS unless the line has its own
 * measured hold), then gone (no fade). */
export function statusLineAlpha(age: number,
    holdMs = STATUS_LINE_HOLD_MS): number {
    return age < holdMs ? 1 : 0;
}

export class StatusLine {
    readonly container = new PIXI.Container();
    private readonly text: PIXI.Text;
    /** Wall-clock time (TimeResource) the current message was set. */
    private shownAt = -Infinity;
    /** How long the current message stays (ms). */
    private holdMs = STATUS_LINE_HOLD_MS;
    /**
     * Insets from the screen edge. Measured on the original's status line
     * (map/mini_map/mini_map.png, "Jumping into the Tau Ceti system on March
     * 17th, 1178 NC."): its first glyph starts at x=25 on a 1920-wide frame,
     * with the line's descenders reaching y=1071 of 1080.
     */
    private static readonly INSET_X = 24;
    private static readonly INSET_Y = 8;

    constructor() {
        this.text = new PIXI.Text("", new PIXI.TextStyle({
            fontFamily: 'Geneva',
            fontSize: 12,
            fill: 0xffffff,
            wordWrap: true,
        }));
        this.text.anchor.set(0, 1);
        this.container.addChild(this.text);
        this.container.name = 'StatusLine';
    }

    /** The message currently displayed (empty when none). */
    get message(): string {
        return this.text.text;
    }

    /** Shows `message` from `time` for `holdMs` (the 8 s default, or a
     * line's own measured hold, e.g. the escort orders' 4.5 s). */
    setMessage(message: string, time: number,
        holdMs = STATUS_LINE_HOLD_MS) {
        this.text.text = message;
        this.shownAt = time;
        this.holdMs = holdMs;
    }

    /** Takes the current message down at once (the landing's clear). */
    clear() {
        this.text.text = '';
        this.shownAt = -Infinity;
        this.container.alpha = 0;
    }

    /** Shows the message for its hold, then clears the line at once
     * (statusLineAlpha). */
    update(time: number) {
        this.container.alpha = statusLineAlpha(time - this.shownAt,
            this.holdMs);
    }

    reposition(screenHeight: number) {
        this.container.position.set(StatusLine.INSET_X,
            screenHeight - StatusLine.INSET_Y);
    }

    /** Wraps the line to a space view `viewWidth` wide. */
    fit(viewWidth: number) {
        this.text.style.wordWrapWidth =
            Math.max(100, viewWidth - STATUS_LINE_WRAP_MARGIN);
    }
}

// The resource and showStatusMessage live in status_line_resource.ts (so
// modules this one imports can post a line without a cycle).
export { showStatusMessage, StatusLineResource };
/** The pilot's date prefix and suffix (e.g. "" / " NC", its chär's;
 * client/date_affixes.ts), read once at build. */
export const DateSuffixResource = new Resource<DateAffixes>('StatusLineDateSuffix');
/** The scenario's cargo names (STR# 4000 and the lowercase STR# 4001, from
 * the player start), fetched once at build: what a retrieved mission cargo
 * is called. */
const CargoNamesResource = new Resource<{ names: string[], lower: string[] }>(
    'StatusLineCargoNames');
/** The scenario's distress lines (STR# 5003), fetched once at build; empty
 * until they load (a call before then shows nothing). */
const DistressLinesResource = new Resource<{ lines: string[] }>(
    'StatusLineDistressLines');
/** Marks that the arrival message has been shown for this system's world,
 * and how the player came in (which picks the line's lead). */
export const ArrivalShownResource = new Resource<{
    shown: boolean, route: ArrivalRoute,
    /** The player JUMPED in, so the system's message buoy speaks. */
    jumped?: boolean,
    /** Appended to the line, e.g. "  (Two fighters abandoned)". */
    tail?: string,
}>('StatusLineArrivalShown');

/**
 * Tells a freshly built display world that the jump into it abandoned
 * `count` of the player's fighters (fighters that cannot make a jump and
 * were still out at the departure: escorts/player_escort_plugin.ts
 * abandonFightersLeftBehind), so its arrival line ends "  (Two fighters
 * abandoned)" (reference "Fighters across a jump (fighterjump)"). Called by
 * the client's system entry before the world first steps; a no-op for 0, on
 * a world without the plugin, or once the line is up.
 */
export function setArrivalAbandoned(world: World, count: number) {
    const arrival = world.resources.get(ArrivalShownResource);
    if (arrival && !arrival.shown && count > 0) {
        const misc = world.resources.get(ReinforcementLinesResource)?.lines
            ?? [];
        arrival.tail = `  (${fightersAbandonedText(misc, count)})`;
    }
}

/**
 * Tells a freshly built display world how the player is entering it, so its
 * arrival line reads "Exiting hypergate in the ..." or "Passing through a
 * wormhole into the ..." instead of "Jumping into the ...". Called by the
 * client's system entry (client/system_entry.ts) before the world first
 * steps; a no-op on a world without the plugin, or once the line is up.
 */
export function setArrivalRoute(world: World, route: ArrivalRoute) {
    const arrival = world.resources.get(ArrivalShownResource);
    if (arrival && !arrival.shown) {
        arrival.route = route;
    }
}

/**
 * Tells a freshly built display world that the player is JUMPING into it,
 * which is what a system's message buoy answers: its line takes the
 * arrival line's place. Not at Enter Ship, nor at a take-off (reference
 * "Message buoys, animated stellars and looped landing sounds", #307, wave
 * 55); GUESS: not out of a gate or a mission's move either, which were not
 * tried. Called like {@link setArrivalRoute}.
 */
export function setArrivalJumped(world: World) {
    const arrival = world.resources.get(ArrivalShownResource);
    if (arrival && !arrival.shown) {
        arrival.jumped = true;
    }
}

/**
 * A landed `Qxxx`'s message(s) on the status line as the ship is back in
 * space (spaceport/landed_departure.ts): "show a message at the bottom of
 * the screen" (EVN Bible, Qxxx). In a world the player has just been MOVED
 * into (`Mxxx` / `Nxxx`) the message takes the arrival line's place, so
 * the "Jumping into the ..." line — there was no jump — does not replace
 * it on the world's first step. Several messages are posted in order; the
 * last one stands. A no-op with none, or on a world without the plugin.
 */
export function showDepartureMessages(world: World,
    messages: readonly string[], replacesArrival: boolean) {
    if (messages.length === 0) {
        return;
    }
    if (replacesArrival) {
        const arrival = world.resources.get(ArrivalShownResource);
        if (arrival) {
            arrival.shown = true;
        }
    }
    for (const message of messages) {
        showStatusMessage(world, message);
    }
}

/**
 * The take-off line as the ship lifts off a spaceport back into this
 * world: "<lead> <stellar> on <date>." with one of STR# 2002's five leads
 * at random (status_bar_content.ts takeOffMessage), held
 * TAKE_OFF_LINE_HOLD_MS. `date` is the take-off's day (the launching
 * hull's). Posted from the Leave, while the spaceport still holds the
 * screen (StatusLineLanded shows it once the ship is out); a landed
 * `Qxxx`'s message posted after it takes its place. A no-op on a world
 * without the plugin.
 */
export function showTakeOffMessage(world: World, stellarName: string,
    date: { day: number, month: number, year: number }) {
    const suffix = world.resources.get(DateSuffixResource) ?? '';
    // Math.random is fine here: display-only status line, never read by
    // the simulation (same as the arrival line).
    const form = Math.floor(Math.random() * TAKE_OFF_LEADS.length);
    showStatusMessage(world, takeOffMessage(stellarName, date, suffix, form),
        TAKE_OFF_LINE_HOLD_MS);
}

const StatusLineResize = new System({
    name: 'StatusLineResize',
    events: [ResizeEvent],
    args: [StatusLineResource, ResizeEvent,
        Optional(StatusBarResource)] as const,
    step(statusLine, { x, y }, statusBar) {
        statusLine.reposition(y);
        statusLine.fit(x - (statusBar?.width ?? 0));
    },
});

/**
 * The landing takes the status line down. The original's spaceport sits
 * on a black screen with the status bar beside it and NOTHING at the
 * bottom left: the clearance line ("..., you're cleared to land.
 * Commence final approach."), still inside its 8 s when the ship touches
 * down, goes with the landing, and no line is drawn until the take-off
 * line (reference "The status line while landed (landedline)").
 *
 * Without this the line froze on screen for the whole visit: the draw
 * (DrawStatusMessage) runs on the player's ship, which a landing takes out
 * of the display world, so nothing aged it out. The line is cleared once
 * at the landing and kept hidden while docked: the display world keeps
 * simulating under the spaceport, so a line posted meanwhile (a distress
 * call) must not draw over it either. It shows again with the take-off.
 */
export const StatusLineLanded = new System({
    name: 'StatusLineLanded',
    args: [StatusLineResource, DockedShipResource, SingletonComponent] as const,
    step(statusLine, docked) {
        const landed = docked.current !== undefined;
        if (landed && statusLine.container.visible) {
            statusLine.clear();
        }
        statusLine.container.visible = !landed;
    },
});

// Composes the "Jumping into ..." arrival line once per system (the display
// world is rebuilt on each jump; a gate transit's world gets the hypergate
// or wormhole lead through setArrivalRoute), or the system's message buoy
// in its place when the player jumped in (setArrivalJumped), then clears it
// (statusLineAlpha). Reads the player's synced game date; never mutates the
// simulation.
export const DrawStatusMessage = new System({
    name: 'DrawStatusMessage',
    args: [StatusLineResource, ArrivalShownResource, DateSuffixResource,
        GameDateComponent, TimeResource, SimulationGameDataResource,
        SystemIdResource, PlayerShipSelector] as const,
    step(statusLine, arrivalShown, dateSuffix, date, { time }, gameData,
        systemId) {
        if (!arrivalShown.shown) {
            const system = gameData.data.System.getCached(systemId);
            const systemName = displayNameOf(system?.name);
            if (arrivalShown.jumped && system?.messageBuoy) {
                statusLine.setMessage(system.messageBuoy, time,
                    BUOY_LINE_HOLD_MS);
                arrivalShown.shown = true;
            } else if (systemName) {
                // Math.random is fine here: display-only status line, never
                // read by the simulation (same as ShowLandingClearedMessage).
                const form = Math.floor(
                    Math.random() * HYPERSPACE_ARRIVAL_LEADS.length);
                statusLine.setMessage(
                    jumpArrivalMessage(systemName, date, dateSuffix,
                        arrivalShown.route, form) + (arrivalShown.tail ?? ''),
                    time);
                arrivalShown.shown = true;
            }
        }
        statusLine.update(time);
    },
    // #156 pin (shared: SimulationGameData; GameDate, ShipControl):
    // StatusMessagePlugin registers between StatusBarPlugin and the core
    // AnimationPlugin.
    after: [DrawDockedStatus],
    before: [ProjectileAnimationProvider],
});

// Shows the original's too-far / too-fast land feedback on the bottom-left
// status line. LandingBlockedEvent is emitted in the simulation targeted at
// the player's ship and re-emitted here (via the simulation bridge), so the
// PlayerShipSelector arg fires it only on the local player's client — the
// same targeting the arrival line and player sounds use.
const ShowLandingBlockedMessage = new System({
    name: 'ShowLandingBlockedMessage',
    events: [LandingBlockedEvent],
    args: [LandingBlockedEvent, StatusLineResource, TimeResource,
        PlayerShipSelector, Emit] as const,
    step({ reason, isStation, stellarName, gateKind }, statusLine, { time },
        _player, emit) {
        statusLine.setMessage(
            landingBlockedMessage(reason, isStation, stellarName, gateKind),
            time);
        emit(UiSoundEvent, { id: BEEP_CANT_DO });
    },
});

// Traffic control cleared the player. At a hypergate: one of the three
// stock clearance lines (status_bar_content.ts hypergateClearedMessage),
// the form picked at random as the original seems to (ten clearances,
// 1 / 6 / 3; reference "Hypergate clearance lines, wave 28"). Math.random
// is fine here: the line is this client's own status line and nothing in
// the simulation reads it. The clearance a standing request gets on
// entering the zone with no press (`automatic`) draws the same way: #91
// in wave 30's run and gateapproach's fast one, #93 "You are cleared for
// hypergate entry." in its slow one (reference "Hypergate approach
// (gateapproach)"; wave 30's "always #91" GUESS is gone). At a port or a station:
// the two pieces the sim drew (stellarClearedMessage; reference "Planet
// and station clearance, wave 31", finding 1), automatic or not.
// Its beep, snd 151, is ui_sound_triggers_plugin.ts TrafficClearedBeep.
const ShowLandingClearedMessage = new System({
    name: 'ShowLandingClearedMessage',
    events: [LandingClearedEvent],
    args: [LandingClearedEvent, StatusLineResource, TimeResource,
        PlayerShipSelector, Optional(PlayerNamesComponent),
        Optional(ShipDataComponent)] as const,
    step({ kind, form, welcome, stellarName }, statusLine,
        { time }, _player, names, shipData) {
        const shipName = playerShipName(names, shipData && displayName(shipData.name));
        if (kind !== 'hypergate') {
            statusLine.setMessage(stellarClearedMessage(kind === 'station',
                form ?? 0, welcome ?? false, stellarName ?? '', shipName),
                time);
            return;
        }
        const gateForm = Math.floor(Math.random() * HYPERGATE_CLEARED_FORMS);
        statusLine.setMessage(hypergateClearedMessage(gateForm, shipName),
            time);
    },
});

// The `l` that selects a stellar from outside its entry window: traffic
// control acknowledges the request ("Hypergate is energized, <ship>. Begin
// initial approach." etc., status_bar_content.ts landingRequestMessage;
// reference "Hypergate `l` range and the request lines, wave 29"). The
// form comes from the sim's salted hash (LandingRequestEvent `form`), so
// it is the same on every peer. Its beep, snd 151, is
// ui_sound_triggers_plugin.ts TrafficRequestBeep.
const ShowLandingRequestMessage = new System({
    name: 'ShowLandingRequestMessage',
    events: [LandingRequestEvent],
    args: [LandingRequestEvent, StatusLineResource, TimeResource,
        PlayerShipSelector, Optional(PlayerNamesComponent),
        Optional(ShipDataComponent)] as const,
    step({ kind, form, stellarName, online }, statusLine, { time }, _player,
        names, shipData) {
        statusLine.setMessage(landingRequestMessage(kind, form, stellarName,
            playerShipName(names, shipData && displayName(shipData.name)), online), time);
    },
});

// The boarding-gate feedback, mirroring the landing one: emitted in the
// sim targeted at the boarding ship, re-emitted here, shown only on the
// local player's client (PlayerShipSelector).
const ShowBoardingBlockedMessage = new System({
    name: 'ShowBoardingBlockedMessage',
    events: [BoardingBlockedEvent],
    args: [BoardingBlockedEvent, StatusLineResource, TimeResource,
        PlayerShipSelector, Emit] as const,
    step({ reason }, statusLine, { time }, _player, emit) {
        const message = boardingBlockedMessage(reason);
        // An empty message is the original's SILENT refusal (a misaligned
        // press, ruling #378): the line is cleared and nothing is said,
        // so the cant-do beep stays quiet too.
        statusLine.setMessage(message, time);
        if (message !== '') {
            emit(UiSoundEvent, { id: BEEP_CANT_DO });
        }
    },
});

// The ONE capture attempt a plunder session gets was repelled. The sim
// ends the session on the same tick, so the plunder dialog has already
// closed by the time this arrives — the status line is the only place the
// player is told what happened, which is why the sim emits an event for
// it at all. A failure, so it takes the cant-do beep.
const ShowBoardingRepelledMessage = new System({
    name: 'ShowBoardingRepelledMessage',
    events: [BoardingRepelledEvent],
    args: [StatusLineResource, TimeResource, PlayerShipSelector,
        Emit] as const,
    step(statusLine, { time }, _player, emit) {
        statusLine.setMessage(captureRepelledMessage(), time);
        emit(UiSoundEvent, { id: BEEP_CANT_DO });
    },
});

// The capture prompt was answered ("Use As Escort" / "Use As My Ship"):
// the prompt closed with the session on the same tick, so the status line
// says what became of the prize and of the hull the pilot left.
const ShowCaptureAssignedMessage = new System({
    name: 'ShowCaptureAssignedMessage',
    events: [CaptureAssignedEvent],
    args: [CaptureAssignedEvent, StatusLineResource, TimeResource,
        PlayerShipSelector] as const,
    step({ kept, oldShipRetained }, statusLine, { time }) {
        statusLine.setMessage(captureAssignedMessage(kept, oldShipRetained),
            time);
    },
});

// A booty take tripped the hulk's security self-destruct
// (boarding_plugin's tripPlunderSelfDestruct): the hulk is destroyed and
// the session over on the same tick, so the dialog has already closed and
// the status line says why. No beep: the hulk's own explosion is the
// sound of it.
const ShowPlunderSelfDestructMessage = new System({
    name: 'ShowPlunderSelfDestructMessage',
    events: [PlunderSelfDestructEvent],
    args: [StatusLineResource, TimeResource, PlayerShipSelector] as const,
    step(statusLine, { time }) {
        statusLine.setMessage(plunderSelfDestructMessage(), time);
    },
});

// Pirates boarded the LOCAL PLAYER's disabled ship and took cargo and a
// share of their cash (gövt Flags 0x1000): "<N> tons of cargo and <M>
// credits stolen!" (reference A9, wave 38). Emitted in the sim targeted at the
// plundered ship, re-emitted here, shown on that player's client only.
// No dialog opens (the take is over in one tick), so this line and the
// boarding beep are the whole of the experience — hence the sound: it is
// the same clamp-on beep the player hears when THEY board somebody
// (BOARD_SOUND, snd nova:390), which is exactly what has just happened to
// them. No cant-do beep: nothing was refused.
const ShowPlayerPlunderedMessage = new System({
    name: 'ShowPlayerPlunderedMessage',
    events: [PlayerPlunderedEvent],
    args: [PlayerPlunderedEvent, StatusLineResource, TimeResource,
        PlayerShipSelector, Emit] as const,
    step({ credits, tons }, statusLine, { time }, _player, emit) {
        statusLine.setMessage(playerPlunderedMessage(credits, tons), time);
        emit(UiSoundEvent, { id: BOARD_SOUND });
    },
});

// An AI 4 interceptor scanned the LOCAL PLAYER's ship and found
// contraband (npc/contraband_scan.ts). Emitted in the sim targeted at the
// scanned ship, re-emitted here, shown on that player's client only — in
// multiplayer every pilot is scanned, and told, separately. The scanner
// is named as the target pane names it (target_identity.ts: a përs's or
// a mission's own name, else the ship class), and the pilot by the
// profile's name, as the original addressed "w11-scan-pod". No sound: the
// reference recording has none to match (not checked).
/** A ship's name as the target pane gives it (target_identity.ts: a
 * përs's or a mission's own name, else the ship class). */
function shipLabel(ship: Entity | undefined): string {
    return targetIdentity({
        persName: ship?.components.get(PersComponent)?.name,
        missionName: ship?.components.get(MissionShipComponent)?.name,
        shipClass: displayName(
            ship?.components.get(ShipDataComponent)?.name ?? ''),
    }).name;
}

const ShowContrabandScanMessage = new System({
    name: 'ShowContrabandScanMessage',
    events: [ContrabandScanEvent],
    args: [ContrabandScanEvent, StatusLineResource, TimeResource, Entities,
        PlayerShipSelector] as const,
    step(scan, statusLine, { time }, entities) {
        const name = shipLabel(entities.get(scan.scanner));
        let pilot: string | undefined;
        try {
            pilot = loadPilotProfile()?.name || undefined;
        } catch {
            pilot = undefined;
        }
        const message = contrabandScanMessage({
            ...scan, scanner: name, pilot,
        });
        if (message !== '') {
            statusLine.setMessage(message, time);
        }
    },
});

// A trader under NPC attack called for help (npc/distress.ts): "<ship>:
// <STR# 5003 line>", on the status line of EVERY player in the system, as
// the original showed it to a pilot only watching (reference "P1 wave 14").
// The event is untargeted (one per call), so this runs once on the
// singleton. The sim's PRNG draw picks the line, so every client shows the
// same one. No sound (none noticed in the reference watch; not checked).
const ShowDistressCallMessage = new System({
    name: 'ShowDistressCallMessage',
    events: [DistressCallEvent],
    args: [DistressCallEvent, StatusLineResource, TimeResource, Entities,
        DistressLinesResource, SingletonComponent] as const,
    step({ ship, roll }, statusLine, { time }, entities, { lines }) {
        const line = distressLine(lines, roll);
        const caller = entities.get(ship);
        if (line === undefined || caller === undefined) {
            return;
        }
        statusLine.setMessage(distressCallMessage(shipLabel(caller), line),
            time);
    },
});

/** The scenario's misc strings (STR# 2002), for the reinforcement line's
 * halves; a display asset the sim never reads. */
const ReinforcementLinesResource = new Resource<{ lines: string[] }>(
    'ReinforcementLines');

// A system's reinforcement fleet arrived (spawn/reinforcements.ts):
// "Sensors detect <MediumName> reinforcement fleet approaching." on the
// status line of EVERY player in the system, as the original said it to the
// player when the fleet came in (reference "R19 reinforcement fleets, wave
// 19"). GUESS: every player in a room hears it, not only the caller. The
// event is untargeted, so this runs once on the singleton. No sound (none
// noticed; not checked).
const ShowReinforcementArrivalMessage = new System({
    name: 'ShowReinforcementArrivalMessage',
    events: [ReinforcementArrivalEvent],
    args: [ReinforcementArrivalEvent, StatusLineResource, TimeResource,
        ReinforcementLinesResource, SingletonComponent] as const,
    step({ name }, statusLine, { time }, { lines }) {
        statusLine.setMessage(reinforcementArrivalMessage(lines, name), time);
    },
});

// Success feedback when boarding repairs one of your own disabled flock
// members (EscortRepairedEvent from the boarding gate). Like the blocked
// messages it is emitted in the sim targeted at the boarding ship and
// shown only on the local player's client (PlayerShipSelector) — but it
// is a success, so no cant-do beep.
const ShowEscortRepairedMessage = new System({
    name: 'ShowEscortRepairedMessage',
    events: [EscortRepairedEvent],
    args: [StatusLineResource, TimeResource, PlayerShipSelector] as const,
    step(statusLine, { time }) {
        statusLine.setMessage(escortRepairedMessage(), time);
    },
});

// The LOCAL player's own ship was just disabled (disabled_plugin's
// ShipDisabledEvent, emitted in the sim targeted at that ship, re-emitted
// here; PlayerShipSelector keeps it to that player's client): "Ship
// disabled." (reference "A disabled player (A10), wave 37", finding 3), or
// "Ship disabled - hyperspace field collapsed." when the disable cut a jump
// short (reference "Jump phases and fuel (U8), wave 38", finding 4).
// No sound (none checked in the reference).
/** Armor under which a "disabled" player ship is really a wreck (see
 * ShowShipDisabledMessage). */
const DESTROYED_ARMOR_BELOW = 0.5;

export const ShowShipDisabledMessage = new System({
    name: 'ShowShipDisabledMessage',
    events: [ShipDisabledEvent],
    args: [ShipDisabledEvent, StatusLineResource, TimeResource,
        PlayerShipSelector, Optional(ArmorComponent)] as const,
    step({ jumpCollapsed }, statusLine, { time }, _player, armor) {
        // A hit that empties the armor DESTROYS the ship, and the sim's
        // disable check still sees a hull under its threshold: that is
        // "Ship destroyed." (ShowShipDestroyedMessage), not a disable.
        // Every disabling hit leaves at least half a point (the
        // disable-only floor is min(1, max / 2), the plunder floor a
        // share of the hull); a wreck holds 0, or one tick of armor
        // recharge above it (death_plugin.ts armorFullyRestored).
        if (armor && armor.current < DESTROYED_ARMOR_BELOW) {
            return;
        }
        statusLine.setMessage(jumpCollapsed
            ? JUMP_COLLAPSED_MESSAGE : SHIP_DISABLED_MESSAGE, time);
    },
});

// The LOCAL player's own ship was destroyed (death_plugin's ZeroArmorEvent,
// emitted in the sim at the hit that empties the armor; PlayerShipSelector
// keeps it to that player's client): "Ship destroyed." (reference "The
// player's death (death)"), whether or not it then respawns. A hit on the
// wreck emits the event again and only re-shows the same line. A replayed
// event that reaches a ship already respawned at full armor is stale
// (armorFullyRestored, death_plugin.ts) and says nothing.
export const ShowShipDestroyedMessage = new System({
    name: 'ShowShipDestroyedMessage',
    events: [ZeroArmorEvent],
    args: [StatusLineResource, TimeResource, Optional(ArmorComponent),
        PlayerShipSelector] as const,
    step(statusLine, { time }, armor) {
        if (armorFullyRestored(armor)) {
            return;
        }
        statusLine.setMessage(SHIP_DESTROYED_MESSAGE, time);
    },
});

// The LOCAL player's own disabled ship repaired itself (disabled_plugin's
// ShipRepairedEvent, from the repair-system outfit, the only self-repair):
// "Propulsion systems repaired." (reference "Wave-37 leftovers, wave 38",
// A10). No sound (none checked in the reference).
export const ShowShipRepairedMessage = new System({
    name: 'ShowShipRepairedMessage',
    events: [ShipRepairedEvent],
    args: [StatusLineResource, TimeResource, PlayerShipSelector] as const,
    step(statusLine, { time }) {
        statusLine.setMessage(SHIP_REPAIRED_MESSAGE, time);
    },
});

// The defence fleet the LOCAL player was fighting is beaten and the
// stellar is his (spawn/defense_fleet_system.ts's StellarDominatedEvent,
// emitted at each demander; #353, Matthew's ruling: every demander
// dominates at the defeat): the stellar's own acceptance, "All right, all
// right already!  The planet agrees to pay you tribute." (STR# 3002 25; a
// station's 26), on his status line. The original says it in the comm
// channel to the demand after the fleet; here no second demand is needed.
// The stock line (the fallback): a plug-in's STR# 3002 is not read here.
export const ShowStellarDominatedMessage = new System({
    name: 'ShowStellarDominatedMessage',
    events: [StellarDominatedEvent],
    args: [StellarDominatedEvent, StatusLineResource, TimeResource,
        PlayerShipSelector] as const,
    step({ station }, statusLine, { time }) {
        statusLine.setMessage(
            tributeResponseText(undefined, 'dominate', station), time);
    },
});

/**
 * Whether the retrieval of `cargoType` belongs to one of the player's
 * PickupMode-2 missions whose ShipDoneText the board brings up
 * (display/mission_ship_done_plugin.ts). On the original that dialog takes
 * the place of the retrieval line: the status line stays blank through the
 * dialog and after it, where the same mission without a ShipDoneText
 * prints "You retrieved  Admiral Raczak from this ship." (reference "A
 * board mission's texts at the retrieval", runs all / sdt / lct). The event
 * names only the cargo, so the mission is found by it; mission data not
 * loaded yet reads as "no text" (the line is shown).
 */
export function retrievalHasShipDoneText(cargoType: number,
    missions: ReadonlyMap<string, ActiveMission> | undefined,
    gameData: SimulationGameDataInterface | undefined): boolean {
    if (!missions || !gameData) {
        return false;
    }
    const universe = MissionUniverse.shared(gameData);
    for (const [id, active] of missions) {
        if (active.pickupOnBoard && active.cargoType === cargoType
            && universe.getMission(id)?.shipDoneText.trim()) {
            return true;
        }
    }
    return false;
}

// A live special ship's board took the mission cargo (rescue_board.ts):
// no plunder dialog opens, so this line is all the original shows, unless
// the mission's ShipDoneText comes up in its place (retrievalHasShipDoneText).
// Same targeting as the other boarding messages, and a success, so no
// cant-do beep.
const ShowCargoRetrievedMessage = new System({
    name: 'ShowCargoRetrievedMessage',
    events: [MissionCargoRetrievedEvent],
    args: [MissionCargoRetrievedEvent, StatusLineResource, TimeResource,
        CargoNamesResource, PlayerShipSelector, Optional(MissionsComponent),
        Optional(SimulationGameDataResource)] as const,
    step({ cargoType }, statusLine, { time }, { names, lower }, _player,
        missions, gameData) {
        if (retrievalHasShipDoneText(cargoType, missions, gameData)) {
            // The press still clears the line, as every board press does.
            statusLine.setMessage('', time);
            return;
        }
        statusLine.setMessage(cargoRetrievedMessage(
            missionCargoName(cargoType, names, lower)), time);
    },
});

// The owner boarded a deferred auto-abort rescue ship, the Refuel
// Trader's (rescue_board.ts): no dialog, only "Target ship has been
// boarded." Same targeting as the other boarding messages; a success, so
// no cant-do beep.
const ShowRescueBoardedMessage = new System({
    name: 'ShowRescueBoardedMessage',
    events: [RescueBoardedEvent],
    args: [RescueBoardedEvent, StatusLineResource, TimeResource, Entities,
        PlayerShipSelector, Optional(PlayerNamesComponent),
        Optional(ShipDataComponent), Optional(TargetComponent)] as const,
    step({ energyTransfer }, statusLine, { time }, entities, _player, names,
        shipData, target) {
        // The Refuel Trader's own line, naming the ship just boarded (the
        // board needs it targeted) and the player's ship.
        statusLine.setMessage(energyTransfer
            ? energyTransferMessage(
                shipLabel(target?.target !== undefined
                    ? entities.get(target.target) : undefined),
                playerShipName(names, shipData?.name))
            : TARGET_BOARDED_MESSAGE, time);
    },
});

// A hail's helper finished its errand (encounters/hail_plugin.ts
// AssistBehaviorSystem): "<helper>:  Energy transfer complete, <ship>." after
// a refuel, "<helper>:  Repairs complete, <ship>." after a repair (reference
// "Request Assistance: the refuel and the repair (assistfuel)"). Emitted at
// the client ship, so it shows on that player's screen only. A success: no
// cant-do beep.
const ShowAssistCompleteMessage = new System({
    name: 'ShowAssistCompleteMessage',
    events: [AssistCompleteEvent],
    args: [AssistCompleteEvent, StatusLineResource, TimeResource, Entities,
        PlayerShipSelector, Optional(PlayerNamesComponent),
        Optional(ShipDataComponent)] as const,
    step({ helper, repair }, statusLine, { time }, entities, _player, names,
        shipData) {
        const label = shipLabel(entities.get(helper));
        const psn = playerShipName(names, shipData?.name);
        statusLine.setMessage(repair
            ? repairsCompleteMessage(label, psn)
            : energyTransferMessage(label, psn), time);
    },
});

// The bay-capture shortcut's only feedback: no dialog opens, so this line
// is how the player learns the hulk is now one of their fighters. Same
// targeting as the other boarding messages (emitted at the boarder,
// re-emitted here, shown on the local player's client only), and a success,
// so no cant-do beep. The ship class name is resolved from game data.
const ShowBayCaptureMessage = new System({
    name: 'ShowBayCaptureMessage',
    events: [BayCaptureEvent],
    args: [BayCaptureEvent, StatusLineResource, TimeResource,
        SimulationGameDataResource, PlayerShipSelector] as const,
    step({ shipId }, statusLine, { time }, gameData) {
        statusLine.setMessage(
            bayCaptureMessage(displayNameOf(
                gameData.data.Ship.getCached(shipId)?.name)),
            time);
    },
});

// A boarded person handed over outfits (përs GrantClass; the sim has
// already put them in the loadout). Targeted at the boarder, so it shows
// on that player's client only; the outfit's name comes from game data.
const ShowBoardGrantMessage = new System({
    name: 'ShowBoardGrantMessage',
    events: [BoardGrantEvent],
    args: [BoardGrantEvent, StatusLineResource, TimeResource,
        SimulationGameDataResource, PlayerShipSelector] as const,
    step({ outfit, count }, statusLine, { time }, gameData) {
        statusLine.setMessage(
            grantedOutfitsMessage(displayNameOf(
                gameData.data.Outfit.getCached(outfit)?.name), count),
            time);
    },
});

// The player jumped with fighters out that cannot make a jump: they are
// called home (escorts/player_escort_plugin.ts FighterJumpRecallSystem) and one
// of them says "<hull>:  Don't leave without us!" (reference "Fighters
// across a jump (fighterjump)"). Emitted at the player's ship, so it shows
// on that player's screen only; the hull's name comes from game data.
// Which of the two forms ("Wait for us!"
// or "Don't leave without us!") is a display-side draw: the line is this
// player's alone and the simulation never reads it.
const ShowFightersRecalledAtJumpMessage = new System({
    name: 'ShowFightersRecalledAtJumpMessage',
    events: [FightersRecalledAtJumpEvent],
    args: [FightersRecalledAtJumpEvent, StatusLineResource, TimeResource,
        SimulationGameDataResource, ReinforcementLinesResource,
        PlayerShipSelector] as const,
    step({ shipId, count }, statusLine, { time }, gameData, { lines }) {
        statusLine.setMessage(fighterRecalledAtJumpMessage(lines,
            displayNameOf(gameData.data.Ship.getCached(shipId)?.name)
                ?? 'Fighter', count, Math.random()), time);
    },
});

/**
 * How old (in SIMULATION ms) another player's hail may be when this client
 * first sees it and still print it. A hail from another peer is applied
 * here by a rollback correction, a few ticks after the moment it was sent,
 * and then mirrored to this display on the next frame — well inside this.
 * What it excludes is the stale one: a SentHail left on a ship this client
 * only now meets (it jumped in, or joined), which is old news.
 */
export const PLAYER_HAIL_FRESH_MS = 5_000;

/** Per sender uuid, the SentHail seq this client has already handled. */
export const SeenPlayerHailsResource =
    new Resource<Map<string, number>>('SeenPlayerHails');

/**
 * ANOTHER PLAYER HAILED US (#332). Their ship carries the SentHail its last
 * press recorded (hail_plugin.ts — on the SENDER's ship, never ours); every
 * one addressed to this client's own ship is printed on the status line
 * once per seq, naming the sender's ship. Runs on the local player only
 * (PlayerShipSelector), so the sender's own screen shows nothing.
 *
 * Pure display: it reads mirrored sim state and never writes it. The
 * freshness test reads the MIRRORED SIM CLOCK (SentHail.at is sim time).
 */
const SentHailQuery = new Query(
    [UUID, GetEntity, SentHailComponent] as const, 'SentHailQuery');

export const ShowPlayerHailMessage = new System({
    name: 'ShowPlayerHailMessage',
    args: [SentHailQuery, UUID, StatusLineResource, TimeResource,
        SimulationTimeResource, SeenPlayerHailsResource,
        PlayerShipSelector] as const,
    step(sentHails, me, statusLine, { time }, simulationTime, seen) {
        if (sentHails.length === 0) {
            return;
        }
        // Sorted, so two hails landing in the same frame print in the same
        // order on every client (the second one wins the line).
        const senders: [string, Entity, SentHail][] = [];
        for (const [uuid, entity, hail] of sentHails) {
            if (uuid !== me && hail.to === me) {
                senders.push([uuid, entity, hail]);
            }
        }
        if (senders.length === 0) {
            return;
        }
        if (senders.length > 1) {
            senders.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
        }
        for (const [uuid, entity, hail] of senders) {
            if (seen.get(uuid) === hail.seq) {
                continue;
            }
            seen.set(uuid, hail.seq);
            if (simulationTime.time - hail.at > PLAYER_HAIL_FRESH_MS) {
                continue;
            }
            const name = entity.components.get(ShipDataComponent)?.name;
            statusLine.setMessage(playerHailMessage(
                name ? displayName(name) : undefined, hail.message), time);
        }
    },
});

export const StatusMessagePlugin: Plugin = {
    name: 'StatusMessage',
    async build(world) {
        const simulationData = world.resources.get(SimulationGameDataResource);
        if (!simulationData) {
            throw new Error('Expected simulation game data resource to exist');
        }
        const stage = world.resources.get(Stage);
        if (!stage) {
            throw new Error('Expected Stage resource to exist');
        }

        // The pilot's date affixes (its chär's; " NC" in stock Nova) and
        // the scenario's cargo names, read once.
        let cargoNames: string[] = [];
        let cargoNamesLower: string[] = [];
        try {
            const ids = await simulationData.ids;
            if (ids.PlayerStart.length > 0) {
                const starts = await Promise.all(ids.PlayerStart.map(
                    id => simulationData.data.PlayerStart.get(id)));
                const start = starts.find(s => s.isDefault) ?? starts[0];
                cargoNames = [...(start?.cargoNames ?? [])];
                cargoNamesLower = [...(start?.cargoNamesLower ?? [])];
            }
        } catch (e) {
            console.warn('Failed to load player start for cargo names:', e);
        }
        world.resources.set(DateSuffixResource, currentDateAffixes());
        world.resources.set(CargoNamesResource,
            { names: cargoNames, lower: cargoNamesLower });
        world.resources.set(ArrivalShownResource,
            { shown: false, route: 'hyperspace' });
        // The distress lines load in the background: a display asset the
        // sim never reads (it carries only the draw).
        const distressLines = { lines: [] as string[] };
        world.resources.set(DistressLinesResource, distressLines);
        void world.resources.get(DisplayAssetDataResource)?.data.StringTable
            .get(DISTRESS_MESSAGES_STRING_TABLE)
            .then(table => { distressLines.lines = [...table.strings]; })
            .catch(e => console.warn('Failed to load distress lines:', e));
        // The reinforcement line's halves, likewise (until they load, or
        // in a scenario without them, the line uses the Bible's wording).
        const reinforcementLines = { lines: [] as string[] };
        world.resources.set(ReinforcementLinesResource, reinforcementLines);
        void world.resources.get(DisplayAssetDataResource)?.data.StringTable
            .get(REINFORCEMENT_STRING_TABLE)
            .then(table => { reinforcementLines.lines = [...table.strings]; })
            .catch(e => console.warn('Failed to load misc strings:', e));

        const statusLine = new StatusLine();
        const screen = world.resources.get(ScreenSize);
        statusLine.reposition(screen?.y ?? window.innerHeight);
        statusLine.fit((screen?.x ?? window.innerWidth)
            - (world.resources.get(StatusBarResource)?.width ?? 0));
        stage.addChild(statusLine.container);
        world.resources.set(StatusLineResource, statusLine);

        world.addSystem(StatusLineResize);
        world.addSystem(StatusLineLanded);
        world.addSystem(DrawStatusMessage);
        world.addSystem(ShowLandingBlockedMessage);
        world.addSystem(ShowLandingClearedMessage);
        world.addSystem(ShowLandingRequestMessage);
        world.addSystem(ShowBoardingBlockedMessage);
        world.addSystem(ShowBoardingRepelledMessage);
        world.addSystem(ShowCaptureAssignedMessage);
        world.addSystem(ShowPlunderSelfDestructMessage);
        world.addSystem(ShowPlayerPlunderedMessage);
        world.addSystem(ShowContrabandScanMessage);
        world.addSystem(ShowDistressCallMessage);
        world.addSystem(ShowReinforcementArrivalMessage);
        world.addSystem(ShowEscortRepairedMessage);
        world.addSystem(ShowShipDisabledMessage);
        world.addSystem(ShowShipDestroyedMessage);
        world.addSystem(ShowShipRepairedMessage);
        world.addSystem(ShowStellarDominatedMessage);
        world.addSystem(ShowBayCaptureMessage);
        world.addSystem(ShowBoardGrantMessage);
        world.addSystem(ShowCargoRetrievedMessage);
        world.addSystem(ShowRescueBoardedMessage);
        world.addSystem(ShowAssistCompleteMessage);
        world.addSystem(ShowFightersRecalledAtJumpMessage);
        world.resources.set(SeenPlayerHailsResource, new Map());
        world.addSystem(ShowPlayerHailMessage);
    },
    remove(world) {
        world.removeSystem(StatusLineResize);
        world.removeSystem(StatusLineLanded);
        world.removeSystem(DrawStatusMessage);
        world.removeSystem(ShowLandingBlockedMessage);
        world.removeSystem(ShowLandingClearedMessage);
        world.removeSystem(ShowLandingRequestMessage);
        world.removeSystem(ShowBoardingBlockedMessage);
        world.removeSystem(ShowBoardingRepelledMessage);
        world.removeSystem(ShowCaptureAssignedMessage);
        world.removeSystem(ShowPlunderSelfDestructMessage);
        world.removeSystem(ShowPlayerPlunderedMessage);
        world.removeSystem(ShowContrabandScanMessage);
        world.removeSystem(ShowDistressCallMessage);
        world.removeSystem(ShowReinforcementArrivalMessage);
        world.removeSystem(ShowEscortRepairedMessage);
        world.removeSystem(ShowShipDisabledMessage);
        world.removeSystem(ShowShipDestroyedMessage);
        world.removeSystem(ShowShipRepairedMessage);
        world.removeSystem(ShowStellarDominatedMessage);
        world.removeSystem(ShowBayCaptureMessage);
        world.removeSystem(ShowBoardGrantMessage);
        world.removeSystem(ShowCargoRetrievedMessage);
        world.removeSystem(ShowRescueBoardedMessage);
        world.removeSystem(ShowAssistCompleteMessage);
        world.removeSystem(ShowFightersRecalledAtJumpMessage);
        world.removeSystem(ShowPlayerHailMessage);
        world.resources.delete(SeenPlayerHailsResource);
        // Destroyed, children included: the line's Text owns a canvas
        // texture that leaked with every transit (review #40).
        world.resources.get(StatusLineResource)?.container
            .destroy({ children: true });
        world.resources.delete(StatusLineResource);
        world.resources.delete(DateSuffixResource);
        world.resources.delete(CargoNamesResource);
        world.resources.delete(ArrivalShownResource);
        world.resources.delete(DistressLinesResource);
    },
};
