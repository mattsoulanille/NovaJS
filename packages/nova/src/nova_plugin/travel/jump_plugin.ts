import * as t from 'io-ts';
import { Emit, Entities, GetEntity, UUID } from "nova_ecs/arg_types";
import { Component } from "nova_ecs/component";
import { Angle } from "nova_ecs/datatypes/angle";
import { Position } from "nova_ecs/datatypes/position";
import { Vector } from "nova_ecs/datatypes/vector";
import { Entity } from "nova_ecs/entity";
import { EcsEvent } from "nova_ecs/events";
import { Plugin } from "nova_ecs/plugin";
import { MovementStateComponent, MovementSystem, MovementState, teleport } from "nova_ecs/plugins/movement_plugin";
import { Optional } from "nova_ecs/optional";
import { EncodedEntity, Serializer, SerializerResource } from "nova_ecs/plugins/serializer_plugin";
import { TimeResource, TimeSystem } from "nova_ecs/plugins/time_plugin";
import { Provide } from "nova_ecs/provide";
import { System } from "nova_ecs/system";
import { isLeft } from "fp-ts/lib/Either.js";
import { registerSimulationBridgeEvent } from "../../communication/simulation_bridge_events.js";
import { deImmerify } from "../../util/deimmerify.js";
import { clearPlunderRecord } from "../ship/index.js";
import { DisabledComponent } from "../ship/index.js";
import { CLOAK_OFF_SOUND, CloakActiveComponent, dropCloak, isCloaked } from "../ship/index.js";
import { FuelComponent, FUEL_PER_JUMP } from "../ship/index.js";
import { ControlledByComponent, ShipControlStateComponent } from "../player/index.js";
import { ControlShipSystem } from "./ship_controller_plugin.js";
import { ShipPhysics } from "novadatainterface/ship_data";
import { getShipMovementPhysics, ShipPhysicsComponent } from "../ship/index.js";
import { jumpBlocker, jumpRadiusFor } from "./jump_readiness.js";
import { PlayerShipSelector } from "../player/index.js";
import { SimulationGameDataInterface } from "../../client/gamedata/simulation_game_data.js";
import { SimulationGameDataResource } from "../core/index.js";
import { roomSpeedOf } from "../core/index.js";
import { PlayerSoundEvent } from "../core/index.js";
import { SystemIdResource } from "../core/index.js";
import { JumpComponent, JumpState, JumpStateType } from "./jump_state.js";

// Hyperspace jump tuning. The EVN Bible documents the *structure* of
// the jump sequence — ships must be outside the no-jump zone ("Jump
// Distance", 1000 pixels, adjusted by "hyperspace dist mod" outfits),
// they come to a stop unless they can "jump without slowing down"
// (shïp Flags2 0x0020 or a "fast jumping" outfit), turn to face the
// destination, and leave at a multiple of the normal hyperspace speed
// (shïp Flags 0x0001/0x0002/0x0004); arriving ships "jump in from
// hyperspace after a short delay". The Bible gives no durations; the
// player's are MEASURED on the original (reference "Jump phases and fuel
// (U8), wave 38": `j` -> arrival 4.8 s from rest, a turn at the hull's
// rate, about 0.4 s still, then about 3.5 s of acceleration, departure and
// arrival on one frame; "Jump phases on a slow hull (U8), wave 39": a
// Turn-10 / Accel-100 hull takes the SAME 4.73 s from rest and 5.5-5.8 s
// from cruise, turning at its own rate almost to the flash and
// accelerating only in the last half second).
//
// THE BRAKE (every jump but one that need not slow down; reference "The
// jump brake from cruise (U8 follow-up)", 2026-11-28). It is not the
// hull's thrust: the engine never fires (no exhaust glow) and the velocity
// shrinks along its own line whatever way the hull faces. An INERTIAL hull
// loses speed at a constant jumpBrakeDeceleration, fixed at the press from
// its speed then (it stops from any speed in about JUMP_BRAKE_TIME_S, from
// a slow one at JUMP_BRAKE_MIN_DECEL), and swings round to face RETROGRADE
// at its own turn rate until it is down to JUMP_STOPPED_SPEED, then turns
// for the destination, the brake running on until it is at rest or burns.
// An INERTIALESS hull keeps its heading and brakes at its own acceleration
// (as with the reverse key) down to JUMP_STOPPED_SPEED, then holds that
// speed and turns for the destination.
//
// THE FIXED CLOCK (the player's jump, and a follower's). The departure
// comes JUMP_CLOCK_MS after the ship is down to JUMP_STOPPED_SPEED (at
// once for a ship that is already, or that jumps without slowing),
// whatever its turn rate. Inside the clock it turns
// onto the jump heading at its own rate and burns: from
// JUMP_DEPART_DELAY_MS before the departure, or later if the turn runs
// past that, and at the latest JUMP_MIN_BURN_MS before it, turned or not.
// A ship still turning burns as soon as the slot is open and it is within
// JUMP_BURN_ANGLE of the heading, with no hold, finishing the turn under
// thrust (reference "Jump start angle on a slow hull (U8 leftover), wave
// 40"); only a ship that is fully turned early holds JUMP_SPINUP_DELAY_MS.
// The departure itself does not wait for the turn (the arrival heading is
// the arrival rule's anyway). An NPC's departure (`vanish`) brakes the
// same way (GUESS: not measured for NPCs), then keeps its own phases: the
// turn, 1 s still and a 2 s burn (NPC_DEPARTURE_*). All of these are a
// NORMAL hull's: a slow, semi-fast or fast-jumping hull (shïp Flags
// 0x0001 / 0x0002 / 0x0004) runs them at its own jump rate (THE JUMP
// RATE, jumpTimings), and a clock started in a 2x room runs them
// JUMP_CLOCK_X2_SCALE longer (THE 2X CLOCK).
/** Radius of the no-jump zone around the system center, in pixels. */
export const JUMP_DISTANCE = 1000;
/** From the ship down to JUMP_STOPPED_SPEED (at once for one that is
 * already, or that need not stop) to its departure. MEASURED: 4.77-4.87 s
 * from the press at rest for the Kit Jump Lancer (wave 38), 4.73 s for the
 * slow hull (wave 39), 4.77 for the Heavy Shuttle and 4.75-4.80 for a
 * cruising Leviathan (44 px/s, under the stop speed: the jump brake). */
export const JUMP_CLOCK_MS = 4800;
/** The speed (px/s) under which a braking ship counts as stopped: the
 * fixed clock starts, an inertial hull turns from retrograde to the
 * destination and an inertialess one stops braking. MEASURED (the jump
 * brake, 2026-11-28): the inertialess Kit Jump Lancer braked from 346 to
 * 50-55 px/s and held that until its burn; the inertial hulls switched
 * from retrograde to the destination at about 52-75 px/s (Heavy Shuttle,
 * Kit Probe F / G), and a Leviathan cruising at 44 px/s departed on the
 * from-rest clock. GUESS: 60, the middle. */
export const JUMP_STOPPED_SPEED = 60;
/** An inertial hull's jump brake stops it from the speed it had at the
 * press in this long (a constant deceleration, jumpBrakeDeceleration).
 * MEASURED (the jump brake, 2026-11-28): straight-line fits of the speed
 * gave 46-52 px/s² from 155-171 px/s (Heavy Shuttle, Accel 485), 42.5
 * from 144 (Kit Probe F, Accel 150) and 82-87 from 240-262 (Kit Probe G,
 * Accel 600): about the starting speed / 3.2 s whatever the hull's
 * thrust; a Probe F at 440 px/s was down to the stop speed about 3.2 s
 * after the press. */
export const JUMP_BRAKE_TIME_S = 3.2;
/** The least jump-brake deceleration (px/s²), for a slow ship. MEASURED
 * (the jump brake, 2026-11-28): a Leviathan (Accel 50, 8.5 px/s² of its
 * own) at 44 px/s lost 23-33 px/s²; a Heavy Shuttle at 89 px/s 37; the
 * wave-39 slow hull (88 px/s) took about 0.9 s more from cruise than from
 * rest. GUESS: 30. */
export const JUMP_BRAKE_MIN_DECEL = 30;
/** The jump brake's deceleration (px/s²) for an inertial hull moving at
 * `speed` when the sequence starts (JUMP_BRAKE_TIME_S,
 * JUMP_BRAKE_MIN_DECEL). */
export function jumpBrakeDeceleration(speed: number): number {
    return Math.max(speed / JUMP_BRAKE_TIME_S, JUMP_BRAKE_MIN_DECEL);
}
/** The least time a ship holds still, facing the destination, before the
 * hyperdrive engages (thrust starting): the ~0.4 s the original's ship
 * sat still (U8 wave 38, u8_a j1: 0.43 s; GUESS that it is a minimum).
 * Only a ship that is fully turned before the burn's slot holds: a slow
 * turner burns within JUMP_BURN_ANGLE with no hold (U8 wave 40). */
export const JUMP_SPINUP_DELAY_MS = 400;
/** How far off the jump heading (radians) a ship still turning may be
 * when its burn starts. MEASURED (U8 wave 40): the Kit Jump Slow Ring
 * (about 29 deg/s) began to move while still 20-45 deg off, with no hold,
 * and was aligned 1-1.5 s before the flash. GUESS: 45 deg, the section's
 * proposal. */
export const JUMP_BURN_ANGLE = Math.PI / 4;
/** The burn's length when the turn leaves room for it: it starts this
 * long before the departure. Acceleration is scaled so the ship reaches
 * its full jump speed exactly at departure. MEASURED: about 3.5 s of
 * acceleration (U8 wave 38: 3.47 s from rest, about 3.6 s from cruise). */
export const JUMP_DEPART_DELAY_MS = 3400;
/** The burn starts at the latest this long before the departure, even
 * for a ship that is still turning (the slow hull accelerated only in the
 * last half second, U8 wave 39; GUESS for the exact figure). */
export const JUMP_MIN_BURN_MS = 500;
/**
 * The pre-wave-38 tuning, kept for an NPC's DEPARTURE (a `vanish` jump,
 * beginDepartureJump): U8 timed only the player's own jumps, so an NPC
 * leaving the system keeps the timings it had (1 s still, 2 s burn) on a
 * normal hull, scaled by its jump rate like the player's
 * (npcDepartureTimings). A FOLLOWER (an escort leaving with its player)
 * takes the player's rules on its own hull's clock. See jumpStageDelays.
 */
export const NPC_DEPARTURE_SPINUP_DELAY_MS = 1000;
export const NPC_DEPARTURE_DEPART_DELAY_MS = 2000;

/**
 * THE JUMP RATE (shïp Flags 0x0001 "slow jumping (75% normal speed)",
 * 0x0002 "semi-fast (125%)", 0x0004 "fast (150%)": ShipPhysics
 * .jumpSpeedMult, which the parser sets to the MEASURED rate, 0.7 / 1.3 /
 * 1.6, see ship_parse.ts). The flag does not change how fast the ship
 * flies into hyperspace; it changes how long the whole sequence takes.
 * MEASURED (reference "The hyperspace jump sound (jumpsnd)", finding 5,
 * and "Per-hull jump sequence length (jumpspeed)", 2026-12-03, the Kit
 * Lancer from rest, six jumps a class): `j` to the flash 6.75 / 4.74 /
 * 3.66 / 3.00 s for slow / normal / semi-fast / fast, and the warp-up
 * resampled 0.910 / 1.3026 / 1.70 / 2.085x, both 1 / 0.7 / 1.3 / 1.6 of
 * the normal hull's. Inside it, the ship sat still 2.59 / 1.32 / 0.78 /
 * 0.56 s from the key, about the normal hull's over the rate SQUARED, then
 * burned to the same top speed (about 1,400 px/s on every hull: the flag
 * does not scale the hyperspace speed) for the rest. So, for a rate r:
 *
 * - the clock: JUMP_CLOCK_MS / r;
 * - the burn's slot: the time before it, JUMP_CLOCK_MS -
 *   JUMP_DEPART_DELAY_MS, over r², the rest of the clock is the burn;
 * - the warp-up: WARP_UP_MS / r, still ending on the departure;
 * - GUESS, the hold of a ship turned early (JUMP_SPINUP_DELAY_MS) and the
 *   burn's latest start (JUMP_MIN_BURN_MS): / r, as parts of the clock;
 * - GUESS, the turn: the hull's own rate (only the Kit Lancer, a fast
 *   turner, was timed);
 * - NOT the brake before the clock (MEASURED, jumpspeed: a slow and a fast
 *   Heavy Shuttle from cruise took as long to brake as the normal one);
 * - more than one flag: the lowest bit wins (ship_parse.ts, MEASURED);
 * - a FOLLOWER (an escort) runs its OWN hull's rate (GUESS): a slower one
 *   is swept when its leader departs (EscortFollowJumpSystem), a faster
 *   one warps out first; a vanishing NPC departure scales its own phases
 *   the same way (npcDepartureTimings; GUESS, NPC jumps were not timed).
 *
 * Each in whole milliseconds; a normal hull (r = 1) gets the constants
 * exactly. Pure arithmetic on synced ship data, the same on every peer.
 */
export interface JumpTimings {
    /** From the clock's start to the departure. */
    clockMs: number,
    /** The burn's nominal length: its slot opens this long before the
     * departure. */
    departMs: number,
    /** The least hold of a ship turned before the burn's slot. */
    spinupMs: number,
    /** The burn starts at the latest this long before the departure. */
    minBurnMs: number,
    /** The warp-up's length (it ends on the departure). */
    warpUpMs: number,
}
/**
 * THE 2X CLOCK: how much longer, in simulation time, a jump clock started
 * while the room runs at 2x lasts (the room speed is synced state,
 * core/room_speed.ts). MEASURED (reference "The jump sound at 2x
 * (jumpsnd2x)" and "jumplen2x", 2026-12-21): the original's 2x game speed
 * is exactly 2.000x, and its jump sequence, `j` to the white flash, lasts
 * 3.27 s of real time at 2x against 4.75 s at 1x on a normal hull (11 and
 * 12 jumps: 0.690 ± 0.002), 2.07 against 3.00 s on a fast one (0.69),
 * with the game's sound on or off. In game time that is 2 x 0.69 of the
 * 1x clock. The factor here is 2 x 129's length over 128's (4.209 /
 * 6.078 = 0.6925), within the measurement (the 20-40 ms before the
 * warp-up starts does not scale, which pulls the measured ratio a little
 * under): at 2x the original plays 129 whole at the hull's 1x rate,
 * ending on the flash, so this is the clock on which it fits exactly.
 * Every part of the timed clock scales with it (the clock, the burn's
 * slot, the hold, the latest burn, the warp-up) on every hull, on top of
 * the hull's jump rate (GUESS for the parts: only the whole sequence and
 * the sound were timed at 2x). NOT the brake before the clock, which
 * runs on physics: the 2x jumps timed from cruise (jumpsnd2x's Mod
 * Starbridge, `j` tapped every 0.8 s from the arrival) started 129
 * 1.14-1.45 s after the arrival against 1.82-2.10 s at 1x, about half of
 * the brake's 1x real time once the tap is taken off. NOT the arrival
 * (nothing timed at 2x) or an NPC's departure (not clocked).
 *
 * WHICH SPEED: the room's on the tick the clock starts (the ship down to
 * the stop speed, or the sequence's first tick for one that need not
 * stop), latched on the jump (JumpState `doubleSpeed`) for the rest of
 * it. A flip during the brake counts (the clock has not started); a flip
 * after the clock has started changes nothing in the simulation: the
 * jump keeps the length it started with, which the new speed then plays
 * out in a different real time (a jump latched at 2x and finished at 1x
 * takes 1.38x its 1x real time; one latched at 1x and finished at 2x,
 * half). Simple, and the same on every peer: the latch is synced state
 * and the speed it reads is a logged record.
 */
export const JUMP_CLOCK_X2_SCALE = 2 * 4.209 / 6.078;
/** The clock scale a jump runs at: JUMP_CLOCK_X2_SCALE if its clock
 * started in a 2x room (JumpState `doubleSpeed`), else 1. */
export function jumpClockScale(jump: Pick<JumpState, 'doubleSpeed'>): number {
    return jump.doubleSpeed ? JUMP_CLOCK_X2_SCALE : 1;
}
/** This hull's jump rate: its jumpSpeedMult, 1 if it has none. */
export function jumpRate(shipPhysics?: { jumpSpeedMult?: number }): number {
    const rate = shipPhysics?.jumpSpeedMult;
    return rate !== undefined && rate > 0 ? rate : 1;
}
/** The player's (and a follower's) jump timings for a hull jumping at
 * `rate` (THE JUMP RATE above), on a clock `scale` times as long (THE 2X
 * CLOCK; 1 at 1x). */
export function jumpTimings(rate: number, scale = 1): JumpTimings {
    const r = rate > 0 ? rate : 1;
    const s = scale > 0 ? scale : 1;
    const clockMs = Math.round(JUMP_CLOCK_MS * s / r);
    return {
        clockMs,
        departMs: clockMs - Math.round(
            (JUMP_CLOCK_MS - JUMP_DEPART_DELAY_MS) * s / (r * r)),
        spinupMs: Math.round(JUMP_SPINUP_DELAY_MS * s / r),
        minBurnMs: Math.round(JUMP_MIN_BURN_MS * s / r),
        warpUpMs: Math.round(WARP_UP_MS * s / r),
    };
}
/** A vanishing NPC departure's hold and burn at `rate`, by the player's
 * rule (GUESS: NPC jumps were not timed): the 3 s from the hold to the
 * departure over r, the hold over r². */
export function npcDepartureTimings(rate: number):
    { spinupMs: number, departMs: number } {
    const r = rate > 0 ? rate : 1;
    const spinupMs = Math.round(NPC_DEPARTURE_SPINUP_DELAY_MS / (r * r));
    return {
        spinupMs,
        departMs: Math.round((NPC_DEPARTURE_SPINUP_DELAY_MS
            + NPC_DEPARTURE_DEPART_DELAY_MS) / r) - spinupMs,
    };
}
/** The spin-up and burn lengths of THIS jump on a hull jumping at `rate`:
 * the player's minimum hold and nominal burn (the fixed clock,
 * jumpDepartsAt, decides the real ones), or the pre-wave-38 ones for a
 * vanishing NPC departure. */
export function jumpStageDelays(
    jump: Pick<JumpState, 'vanish' | 'doubleSpeed'>,
    rate: number): { spinupMs: number, departMs: number } {
    if (jump.vanish) {
        return npcDepartureTimings(rate);
    }
    const { spinupMs, departMs } = jumpTimings(rate, jumpClockScale(jump));
    return { spinupMs, departMs };
}
/**
 * When THIS jump departs (logical ms), from a sequence that has reached
 * its timed stages: the fixed clock's `departAt` for a player's or a
 * follower's jump; a vanishing NPC departure's burn start + its burn (at
 * the hull's `rate`). Undefined before either is known.
 */
export function jumpDepartsAt(jump: Pick<JumpState,
    'vanish' | 'departAt' | 'stage' | 'stageStart' | 'doubleSpeed'>,
    rate: number):
    number | undefined {
    if (jump.vanish) {
        return jump.stage === 'accelerating' && jump.stageStart !== undefined
            ? jump.stageStart + npcDepartureTimings(rate).departMs
            : undefined;
    }
    return jump.departAt;
}
/**
 * How long THIS jump's departure burn lasts, in ms: from the burn's
 * start (stageStart of 'accelerating') to the departure. The nominal
 * burn at the hull's `rate` when either end is unknown. Never below one
 * millisecond, so the burn acceleration (jumpSpeed / burn) stays finite.
 */
export function jumpBurnMs(jump: Pick<JumpState,
    'vanish' | 'departAt' | 'stage' | 'stageStart' | 'doubleSpeed'>,
    rate: number): number {
    const departs = jumpDepartsAt(jump, rate);
    if (departs === undefined || jump.stageStart === undefined) {
        return jumpStageDelays(jump, rate).departMs;
    }
    return Math.max(1, departs - jump.stageStart);
}
/** The hyperspace jump speed (px/s) a burn reaches at the departure, the
 * same for every hull: the jump-speed flags change the sequence's length,
 * not this (THE JUMP RATE: the original's slow, normal, semi-fast and
 * fast hulls all topped out at about 1,400 px/s). */
export const JUMP_BASE_SPEED = 1500;
/** NPC_DEPART_RADIUS is measured in this many seconds of flight outside
 * the no-jump radius. (NPC traffic used to jump in that far out, at its own
 * top speed; since #412 it arrives as the original's does:
 * arrival_brake.ts, npc_spawn_plugin's jumpInState.) Not the player's
 * arrival: see PLAYER_JUMP_ARRIVAL_MARGIN_S. */
export const JUMP_ARRIVAL_MARGIN_S = 3;
/** A ship that JUMPS IN (the player) arrives this many seconds of flight
 * at its regular top speed outside the STANDARD no-jump radius
 * (JUMP_DISTANCE: a hyperspace dist mod does not move the arrival, wave
 * 45's JC), coasting inward at that speed: the original's ship arrives
 * about 1,350 px out at Speed 800 (about 350 px/s), i.e. 1,000 + one
 * second (reference "Jump phases and fuel (U8), wave 38", finding 3;
 * GUESS that it scales with top speed rather than being a fixed 1,350:
 * one hull measured). A jump key held through the arrival chains from
 * there even when the client's late first frame has let the ship coast
 * inside the zone since: see HyperspaceArrivalComponent. A multi-jump
 * arrives the same way, once, in its final system (resolveJumpHops). */
export const PLAYER_JUMP_ARRIVAL_MARGIN_S = 1;

/**
 * THE ARRIVAL'S HELD-KEY DECISION: set on a ship the tick it comes out of
 * hyperspace OUTSIDE its no-jump zone, and taken off by the first jump
 * press the ship gets after that (or by the next jump starting). If that
 * first press carries a key held through the arrival — anything but a
 * fresh keydown ('start'): the client's re-assert of a key still down
 * ('repeat', client/control_routing.ts) or a key the simulation already
 * had down — the no-jump zone does not refuse it, whether or not the ship
 * has coasted inside since. Route, fuel, disabled and a jump under way
 * still do. `at` is when the ship came out (logical ms; not read by the
 * gate).
 *
 * What it reproduces. On the original a held `j` starts the route's next
 * hop AT the arrival (reference "Jump chaining edge cases and an arrival
 * inside the no-jump zone ...", wave 45, finding 3: within about 3
 * frames), a whole second of flight outside the zone, and a tap in the
 * arrival's white frame chains the same way (finding 1; here a key
 * pressed on the white screen chains only if it is still down when the
 * arrival shows, ControlRouter's rule, Matthew 2026-11-23). There is NO
 * arrival grace (finding 2): a FRESH press 1.33 s or 2.46 s after the
 * arrival, inside the zone, is refused with "not yet far enough away" —
 * here too, since a fresh press is a 'start', and it also uses up the
 * decision. (Matthew, ruling #385: "In practice, in nova, holding `j`
 * pretty much always lets you jump immediately, but there's no grace time
 * I think." The 3 s ARRIVAL_JUMP_GRACE_MS it replaces let any press in
 * the first 3 s through.)
 *
 * Why the simulation needs it at all. The arriving ship is live in the
 * room's simulation, coasting in on the room's clock, before the player
 * can see it: the client builds and draws the new system behind the white
 * flash, and only then passes the held key on (ControlRouter: a key let
 * go while the screen was white must not jump again). That first frame
 * alone can take most of a second under load (twice that in room time at
 * 2x), and the record then crosses the relay. The client's answer to "was
 * the key down at the arrival?" therefore lands late, and is judged here
 * as of the arrival: by when it was decided, not by where the ship has
 * got to since. It is bounded by the decision, not by a clock.
 *
 * An arrival INSIDE the zone (a hull whose hyperspace dist mod enlarges
 * it: the arrival does not move, wave 45 finding 4) never gets one: on the
 * original a held `j` there waits silently until the ship has coasted out
 * on the far side, and here too.
 *
 * Synced (serializer-registered): it is simulation state every peer
 * derives alike, and the snapshot of a ship that just arrived carries it.
 */
export const HyperspaceArrivalComponent =
    new Component<{ at: number }>('HyperspaceArrival');

const ALIGNED_TOLERANCE = 1e-9;

// THE HYPERSPACE SOUNDS (reference "The hyperspace jump sound
// (jumpsnd)", 2026-12-03, recorded on the original with sound): the data
// has 128 "Warp up" (6.08 s), 129 "Warp up.x2" (4.21 s) and 130 "Warp
// out" (2.52 s). The player's jump plays 128, RESAMPLED to fill the jump
// clock: it starts as the clock starts (at the press from rest; after the
// brake from cruise), runs 1.30x (4.67 s) on a normal hull, 2.08x (2.92 s)
// on a fast-jumping one (shïp Flags 0x0004) and 0.91x (6.69 s) on a slow
// one (0x0001), whose whole sequences are that much shorter or longer,
// and ends exactly where 130 starts, at the departure (the white flash).
// 129 never played at 1x, whatever the hull's jump speed. Both sounds are
// as loud as each other. NovaJS's clock and warp-up scale by the hull's
// jump rate the same way (jumpTimings: WARP_UP_MS / rate, 0.912 / 1.693 /
// 2.084x for slow / semi-fast / fast), so the warp-up still ends on the
// departure. AT THE ORIGINAL'S 2X GAME SPEED (Caps Lock; reference "The
// jump sound at 2x (jumpsnd2x)", 2026-12-21) the warp-up is 129 instead,
// whole, at the same hull rate (1.302x normal, 2.08x fast), from the
// press to the flash, and 130 follows at its own rate as at 1x. Here a
// clock started at 2x is JUMP_CLOCK_X2_SCALE longer, so its warp-up
// (WARP_UP_MS x that scale / rate) is exactly 129's length at the hull's
// rate in real time, and the simulation names 129 for it
// (JumpSequenceSystem); the display plays the named sound whole over the
// fit (display/sound_plugin.ts fittedPlayback).
export const WARP_UP_SOUND = 'nova:128';
/** The warp-up's double-speed take: the warp-up of a jump whose clock
 * started at 2x (THE 2X CLOCK). */
export const WARP_UP_X2_SOUND = 'nova:129';
export const WARP_OUT_SOUND = 'nova:130';
/** How long the warp-up lasts (simulation ms): it ENDS at the departure,
 * so it starts this long before it. MEASURED (jumpsnd): 128 ran 4.666 s
 * (rate 1.3026, 6.078 s of sound) from its start to the warp-out in 10
 * jumps, from rest and from cruise; the same pitch whatever the brake or
 * the turn. The fixed clock is a little longer (JUMP_CLOCK_MS, timed from
 * the KEY on the original's recordings, its input lag included), so the
 * warp-up starts JUMP_CLOCK_MS - WARP_UP_MS after the clock does: a few
 * frames, where the original starts it within about two frames of the
 * key. Keeping the measured length keeps the measured pitch. */
export const WARP_UP_MS = 4667;

/** Whether this tick is the one the warp-up starts on: the first at or
 * past `departAt - warpUpMs` (the hull's jumpTimings; at once if the clock
 * is shorter). Stateless, from the clock alone, so a resimulated tick
 * decides the same. Exported for tests. */
export function warpUpStartsNow(departAt: number, clockStart: number,
    now: number, deltaMs: number, warpUpMs = WARP_UP_MS): boolean {
    const start = Math.max(clockStart, departAt - warpUpMs);
    return now >= start && now - deltaMs < start;
}

/**
 * The `to` a VANISHING jump carries (see JumpStateType's `vanish`): a ship
 * that leaves the game world rather than arriving anywhere still has to
 * name a destination, because `to` is a required wire field.
 *
 * The empty string is used because it is not a legal system uuid and it is
 * FALSY, so the display-side guards that were already asking "is there a
 * destination worth loading?" keep answering no without having to learn
 * about the flag. Simulation code decides the terminal on `vanish` alone.
 */
export const VANISH_DESTINATION = '';

export interface InitiateJump {
    to: string /* system uuid */,
}
export const InitiateJumpEvent = new EcsEvent<InitiateJump>('InitiateJumpEvent');

export type JumpRoute = {
    route: string[],
};
export const JumpRouteComponent = new Component<JumpRoute>('JumpRouteComponent');

/**
 * The two ways a ship moves between systems: a hyperspace JUMP of its own,
 * or a hypergate / wormhole GATE transit. The route reconciliation below
 * and the escort sweeps (player_escort_plugin's EscortTransition) branch
 * on the same pair.
 */
export type TransitKind = 'jump' | 'gate';

/**
 * Reconciles the entity's jump route with the system it just ARRIVED in.
 *
 * Two arrival kinds, two rules:
 *
 *  - 'jump' (hyperspace): beginJump already shifted the destination off
 *    the route at jump START, so on arrival route[0] is normally the NEXT
 *    hop after the jump just flown (or the route is empty) and the remaining
 *    hops are exactly the player's onward plan. The one repair is a head
 *    naming THIS system: the starmap, opened during the jump sequence and
 *    closed before the ship departs, re-derives the route from the ORIGIN
 *    and writes back the hop the ship was already committed to. Left
 *    there, the next jump would go straight back out and in again
 *    (Matthew's playtest, 2026-08-17: "you jump out of system B and
 *    arrive in system B"). Later hops are kept — only the reached head
 *    goes. The simulation repairs this too, and by the stronger
 *    stacked-duplicate rule (see JumpRouteReconcileSystem); this keeps the
 *    carried entity right from the very first tick it is re-inserted, so
 *    no peer ever sees the stale destination.
 *  - 'gate' (hypergate / wormhole): the transit never touched the route,
 *    so whatever the player had pinned before is now stale relative to
 *    where they are. If this system heads the route, drop it (a route
 *    through here keeps its later hops); otherwise the route led somewhere
 *    the player didn't go and is CLEARED — a stale single hop from the old
 *    system would otherwise draw the starmap's route line straight from
 *    the new system to a non-adjacent target, and the status bar would
 *    read "Hyperspace: <old target>" (Matthew's playtests, 2026-08-15).
 *
 * Pure over the entity; the caller runs it before the entity is encoded
 * into its insertion record, so every peer sees the same route.
 */
export function reconcileRouteOnArrival(entity: Entity, arrivedSystem: string,
    arrival: TransitKind): void {
    const jumpRoute = entity.components.get(JumpRouteComponent);
    if (!jumpRoute || jumpRoute.route.length === 0) {
        return;
    }
    if (arrival === 'jump') {
        while (jumpRoute.route.length > 0
            && jumpRoute.route[0] === arrivedSystem) {
            jumpRoute.route.shift();
        }
        return;
    }
    if (jumpRoute.route[0] !== arrivedSystem) {
        jumpRoute.route.length = 0;
        return;
    }
    while (jumpRoute.route.length > 0 && jumpRoute.route[0] === arrivedSystem) {
        jumpRoute.route.shift();
    }
}
export const JumpRouteProvider = Provide({
    name: 'JumpRouteProvider',
    // Every controlled ship (any peer's), not just the local player:
    // this is shared simulation state.
    args: [ControlledByComponent] as const,
    provided: JumpRouteComponent,
    factory() {
        return { route: [] };
    }
});

// The sequence's state (JumpStateType / JumpComponent, with their field
// notes) lives in jump_state.ts, so planet_plugin can read it without an
// import cycle; re-exported here for everyone else.
export {
    enteringHyperspace, JumpComponent, JumpStateType,
} from './jump_state.js';
export type { JumpState } from './jump_state.js';

export interface FinishJump {
    entity: Entity,
    uuid: string,
    to: string,
}
export const FinishJumpEvent = new EcsEvent<FinishJump>('FinishJumpEvent');

const EncodedFinishJumpEvent = t.type({
    entity: EncodedEntity,
    uuid: t.string,
    to: t.string,
});

export function FinishJumpEventType(serializer: Serializer) {
    return new t.Type<FinishJump, {
    entity: EncodedEntity,
    uuid: string,
    to: string,
    }>(
        'FinishJumpEventType',
        (_u): _u is FinishJump => true,
        (input, context) => {
            const encoded = EncodedFinishJumpEvent.validate(input, context);
            if (isLeft(encoded)) {
                return encoded;
            }
            const decoded = serializer.decode(encoded.right.entity);
            if (isLeft(decoded)) {
                return t.failure(
                    encoded.right.entity,
                    context,
                    serializer.describeDecodeFailure(encoded.right.entity, decoded.left),
                );
            }
            return t.success({
                entity: decoded.right,
                uuid: encoded.right.uuid,
                to: encoded.right.to,
            });
        },
        (data) => ({
            entity: serializer.encode(data.entity),
            uuid: data.uuid,
            to: data.to,
        }),
    );
}

registerSimulationBridgeEvent({
    event: FinishJumpEvent,
});

/**
 * Exported so EscortFollowJumpSystem (player_escort_plugin) can order
 * itself BEFORE the departing ship is deleted and its FinishJumpEvent
 * emitted: the escorts' carry events must reach the client's frame event
 * list ahead of the jump the client follows.
 */
export const JumpFromSystem = new System({
    name: 'JumpFromSystem',
    events: [InitiateJumpEvent],
    args: [GetEntity, UUID, Entities, InitiateJumpEvent, Emit] as const,
    step(entity, uuid, entities, { to }, emit) {
        // A FOLLOWER's departure is not a system transition. FinishJumpEvent
        // is the event the client follows out of this system (it tears the
        // origin world down and builds the destination one), and only the
        // ship the client is watching may emit it.
        //
        // ALREADY GONE is the guard that matters, not the `follows` marker:
        // a follower is swept by whoever set it (EscortDepartJumpSystem,
        // ordered before this system), and that sweep drops the
        // JumpComponent along with everything else that must not ride to
        // the destination — so by the time this runs the marker it would
        // have been recognised by has been removed with it. Asking whether
        // the entity is still in the world instead is both the honest
        // question ("is there still a ship here to carry?") and immune to
        // that ordering. The marker check stays as the backstop for a
        // follower whose sweep did not happen at all.
        const jump = entity.components.get(JumpComponent);
        if (!entities.has(uuid) || jump?.follows !== undefined) {
            return;
        }
        // VANISH TERMINAL. A vanishing ship never reaches this system on a
        // peer that understands the flag — JumpSequenceSystem deletes it
        // at burn end without emitting InitiateJumpEvent at all. The guard
        // is here for the state that arrives from a peer that does not:
        // the sentinel names no destination world, so the ship leaves the
        // world rather than being serialized and carried to one. Either
        // way the ship is gone from this system at burn end, which is the
        // convergence the sentinel buys.
        if (jump?.vanish || to === VANISH_DESTINATION) {
            entities.delete(uuid);
            return;
        }
        entities.delete(uuid);
        // A JUMP ENDS A PLUNDER LIFE SEGMENT (Matthew's ruling): the ship
        // arrives in the next system plunderable once again. Cleared here,
        // before the entity is serialized, so the record never rides to
        // the destination in the first place — the alternative (clearing
        // on arrival) would have to be repeated in every arrival path.
        clearPlunderRecord(entity);
        deImmerify(entity);
        emit(FinishJumpEvent, { entity, uuid, to }, [uuid]);
    }
});

/**
 * THE MULTI-JUMP (oütf ModType 32): the route hops ONE jump initiation
 * takes the ship through, the last of which is where it arrives. Up to
 * `multiJump` hops in all (at least one: an ordinary jump), each a
 * hyperlink of the one before it; the walk stops early at the route's end,
 * at a hop that cannot be flown from the previous one
 * (hopIsUnflyableFromHere: the same system, a stacked twin, anything that
 * is not a link) or at one whose record is not staged. Empty when even
 * the first hop cannot be flown.
 *
 * ModVal COUNTS THE HOPS, not the extra hops (the Bible's "number of extra
 * jumps to perform"). MEASURED (reference "The multi-jump outfit (the
 * hub's item 3, oütf ModType 32), wave 52", finding 1): ModVal 2 took a
 * three-hop route to its SECOND system, ModVal 3 a six-hop route to its
 * third. GUESS: two multi-jump outfits add their ModVals (outfit_parse).
 *
 * ONE JUMP, NOT A CHAIN (Matthew, 2026-11-27: "1 jump of fuel is used for
 * any number of multi-jumps. A multi jump looks just like a normal jump.
 * Escorts follow as if they had multi-jump too."). The ship leaves the
 * origin and arrives in the LAST hop as a single system transition: one
 * departure, one fuel charge, one FinishJumpEvent, one arrival. The systems
 * in between are never entered — no world is built for them, nobody in
 * them sees the ship, nothing spawns or triggers there — and the escorts,
 * which follow the leader's `to`, arrive beside the player at the end.
 *
 * DETERMINISTIC: it reads only System records, and makeSystem stages EVERY
 * sÿst on every peer before a world steps (the legal-record spread, ruling
 * #380), so each getCached here answers the same on the browser worker,
 * the server archive and the node worker.
 *
 * An unexplored system on the way does not stop the walk; only a hop that
 * cannot be flown does. MEASURED (wave 52's MJ finding 4: a route through
 * an unexplored system the map draws flew through it in one press; the
 * router only plots through drawn systems, spaceport/route.ts). A
 * "blocked" system on the route is unread.
 */
export function resolveJumpHops(systemId: string, route: readonly string[],
    multiJump: number, gameData: SimulationGameDataInterface): string[] {
    const hops: string[] = [];
    let from = systemId;
    for (const hop of route) {
        if (hops.length >= Math.max(1, multiJump)
            || hopIsUnflyableFromHere(hop, from, gameData)
            || !gameData.data.System.getCached(hop)) {
            break;
        }
        hops.push(hop);
        from = hop;
    }
    return hops;
}

/**
 * Attaches a JumpComponent for a jump through `hops` (resolveJumpHops: the
 * first is the next system on the route, the last is where the ship
 * arrives; more than one for a multi-jump), resolving the departure heading
 * (origin -> first hop) from the systems' map positions; the ship arrives
 * on that same heading, a multi-jump too. Shifts the hops off the route.
 * Returns false (and does nothing) when there is no hop or a system's
 * data is not cached.
 *
 * Every getCached read is provably warm (the staging contract for in-sim
 * getCached): makeSystem stages this world's own system, its links and
 * every sÿst of the scenario at genesis (make_system.ts), on every peer
 * (browser worker, server archive, node worker), before the world steps.
 */
function beginJump(entity: Entity, systemId: string, hops: readonly string[],
    jumpRoute: JumpRoute, shipPhysics: ShipPhysics,
    gameData: SimulationGameDataInterface): boolean {
    const destination = hops[hops.length - 1];
    if (destination === undefined) {
        return false;
    }
    const origin = gameData.data.System.getCached(systemId);
    const first = gameData.data.System.getCached(hops[0]!);
    if (!origin || !first
        || !gameData.data.System.getCached(destination)) {
        return false;
    }
    jumpRoute.route.splice(0, hops.length);
    // A ship that jumps again has had its arrival's decision (a jump a
    // disable cancels does not get it back).
    entity.components.delete(HyperspaceArrivalComponent);
    entity.components.set(JumpComponent, {
        to: destination,
        // Ships with "fast jumping" skip coming to a stop.
        stage: shipPhysics.canJumpWithoutSlowing ? 'aligning' : 'stopping',
        // A multi-jump turns onto its FIRST hop (the heading an ordinary
        // jump there takes) and ARRIVES on that same heading, opposite its
        // departure side, not from the last system it passed through.
        // MEASURED (reference "The multi-jump outfit (the hub's item 3,
        // oütf ModType 32), wave 52", finding 2: leaving Alpha east, the
        // ship came out on the WEST side of Charlie and of Delta heading
        // east, where the last system passed was north / east). GUESS for
        // a departure that is not eastward (one route direction flown).
        direction: mapHeading(origin.position, first.position),
        ...(hops.length > 1 ? { via: hops.slice(0, -1) } : {}),
    });
    return true;
}

/** The map-space heading (radians) from one system position to another;
 * 0 for two systems at the same spot. */
function mapHeading(from: readonly number[], to: readonly number[]): number {
    const vector = new Vector(to[0]! - from[0]!, to[1]! - from[1]!);
    return vector.length === 0 ? 0 : vector.angle.angle;
}

/**
 * Attaches the jump sequence to a ship that is LEAVING THE GAME WORLD
 * rather than travelling to another system: an NPC departing or fleeing
 * (npc_ai_plugin). It runs exactly the same visible stages a player
 * gets — stop, align, spin up, accelerate — and ends by deleting the
 * ship instead of carrying it anywhere (the `vanish` flag; see
 * JumpStateType).
 *
 * DIRECTION. NPCs have no route, so there is no map-space heading to
 * resolve. They jump straight out along the radius they are already
 * leaving by: the outward direction from the system center to the
 * ship's own position, sampled once when the sequence begins. That is
 * deterministic (a pure function of synced movement state, no PRNG, no
 * game-data lookup), it is where "depart" was already flying them, and
 * it never points back through the system. Degenerate case: a ship
 * exactly at the center has no outward direction, so it keeps its
 * current heading.
 *
 * Deliberately UNGATED on fuel. NPCs don't track jump fuel, and a
 * fleeing ship must always be able to leave — the same free-jump rule
 * escorts get. The caller owns the other preconditions (a disabled ship
 * cannot spin up a hyperdrive; npc_ai_plugin checks that).
 *
 * No PRNG is drawn here or anywhere else on the jump path, so entering
 * the sequence does not shift any NPC's decision rolls.
 */
export function beginDepartureJump(entity: Entity, movement: MovementState,
    shipPhysics: ShipPhysics): void {
    const outward = new Vector(movement.position.x, movement.position.y);
    const direction = outward.lengthSquared > 1e-12
        ? outward.angle
        : Angle.fromAngleLike(movement.rotation);
    entity.components.set(JumpComponent, {
        // This ship's terminal is to vanish, not to arrive. The flag is
        // what selects that terminal; the sentinel `to` is only there
        // because the field is required on the wire (see JumpStateType).
        vanish: true,
        to: VANISH_DESTINATION,
        stage: shipPhysics.canJumpWithoutSlowing ? 'aligning' : 'stopping',
        direction: direction.angle,
    });
}

/**
 * Attaches the jump sequence to a ship that is FOLLOWING another ship's
 * jump — an escort leaving with its player (player_escort_plugin). It runs
 * the same visible stages everyone else gets, and differs only in the
 * three ways {@link JumpStateType}'s `follows` documents: it is swept by
 * its owner rather than departing through JumpFromSystem, it costs no
 * fuel, and it is cancelled if the leader's own jump is.
 *
 * HEADING. The follower takes the LEADER'S travel heading verbatim, rather
 * than resolving its own. The two would be the same number anyway — the
 * heading is the map-space direction from this system to the destination,
 * a property of the pair of systems and not of the ship — so copying it
 * avoids a second game-data lookup that could fail where the leader's
 * succeeded, and it means the flock visibly swings onto one common bearing
 * and leaves as a formation. It also keeps this function pure: no cache
 * read, no route, nothing that can refuse.
 *
 * Deliberately UNGATED on fuel, exactly as beginDepartureJump is, and for
 * the same reason: a follower must always be able to keep up. The caller
 * owns the preconditions that do apply (escortFollows: a hull with a
 * hyperdrive, not already disabled).
 *
 * No PRNG is drawn here, so putting a flock into their sequences shifts no
 * NPC's decision rolls.
 */
export function beginFollowJump(entity: Entity, leader: string,
    leaderJump: JumpState, shipPhysics: ShipPhysics): void {
    entity.components.set(JumpComponent, {
        // The leader's REAL destination, never the vanish sentinel: a
        // follower is swept to a concrete system, and the caller only ever
        // offers a leader whose jump arrives somewhere
        // (EscortFollowJumpBeginSystem refuses a vanishing leader).
        to: leaderJump.to,
        follows: leader,
        stage: shipPhysics.canJumpWithoutSlowing ? 'aligning' : 'stopping',
        direction: leaderJump.direction,
    });
}

/**
 * Starts the jump sequence while a peer holds hyperjump: checks the
 * no-jump zone, resolves the travel heading from the systems' map
 * positions (staged at world genesis in makeSystem, so the cache read
 * is deterministic), and attaches the JumpComponent state machine.
 *
 * Polled every tick rather than edge-triggered so that *holding* the
 * jump key departs at the first instant a jump becomes possible —
 * flying out of the no-jump zone with the key held, or chain-jumping:
 * ships arrive outside the standard no-jump radius, so a held key starts
 * the route's next jump immediately. The held key reaches a new system
 * only once its first frame has been seen (client/control_routing.ts), by
 * when the ship may have coasted inside the zone: the arrival's held-key
 * decision (HyperspaceArrivalComponent) still lets that first press
 * through, and no other. A fresh press inside the zone is refused, as on
 * the original (no arrival grace, wave 45). A hull whose hyperspace dist
 * mod enlarges its zone arrives INSIDE it (wave 45's JC), gets no
 * decision, and a held key waits, silently, until the ship coasts out of
 * the zone on the far side, as the original does.
 */
const PlayerJumpControl = new System({
    name: 'PlayerJumpControl',
    args: [ShipControlStateComponent, GetEntity, SystemIdResource,
        JumpRouteComponent, MovementStateComponent, ShipPhysicsComponent,
        FuelComponent, SimulationGameDataResource,
        Optional(DisabledComponent),
        Optional(HyperspaceArrivalComponent),
        Optional(CloakActiveComponent), UUID, Emit, TimeResource] as const,
    step(controlState, entity, systemId, jumpRoute, movement, shipPhysics,
        fuel, gameData, disabled, arrival, cloakActive, uuid, emit, time) {
        // Truthy while held ('start'/'repeat'/true); false on release.
        const held = controlState.get('hyperjump');
        if (!held) {
            return;
        }
        // The arrival's held-key decision, used up by the first press
        // after the arrival: a key held through it ('repeat', the
        // client's re-assert, or one the simulation already had down)
        // chains from wherever the ship has coasted to since; a fresh
        // press ('start') is judged like any other.
        const heldThroughArrival = arrival !== undefined && held !== 'start';
        if (arrival) {
            entity.components.delete(HyperspaceArrivalComponent);
        }
        const destination = jumpRoute.route[0];
        // THE GATE. Every condition lives in the shared readiness predicate
        // (jump_readiness.ts) so the jump-ready beep and the status bar's
        // dim destination cannot drift from what actually refuses a jump:
        // a disabled ship (it cannot even thrust; disabled_component.ts), a
        // jump already in progress, no route, the no-jump zone (EVN Bible:
        // standard radius 1000, adjusted by "hyperspace dist mod" outfits),
        // and fuel (EVN Bible: "100 = 1 jump").
        const blocked = jumpBlocker({
            hasRoute: destination !== undefined,
            distance: movement.position.length,
            jumpRadius: jumpRadiusFor(JUMP_DISTANCE,
                shipPhysics.jumpDistanceMod),
            fuel: fuel.current,
            fuelPerJump: FUEL_PER_JUMP,
            disabled: disabled !== undefined,
            jumping: entity.components.has(JumpComponent),
            heldThroughArrival,
        });
        // The destination re-check is redundant with the 'noRoute' blocker;
        // it is what narrows the type for beginJump.
        if (blocked !== undefined || destination === undefined) {
            return;
        }
        // A CLOAKED pilot's jump DROPS THE CLOAK as it starts and goes
        // ahead: the ship fades in from about 0.25 s after the key while it
        // turns for the jump, and arrives uncloaked. A refused press (the
        // no-jump zone above) leaves the cloak up with the usual line
        // (MEASURED: reference "What a cloaked player can do (cloakland)",
        // finding 5). The player's own cloak only: NPCs keep theirs through
        // a jump (shïp Flags2 0x0400, npc/npc_cloak.ts).
        if (cloakActive && isCloaked(cloakActive)) {
            dropCloak(cloakActive, time.time);
            emit(PlayerSoundEvent, { id: CLOAK_OFF_SOUND }, [uuid]);
        }
        // "multi-jump" (ModType 32): a single jump initiation flies up to
        // multiJump hops in all along the route, as ONE jump to the last of
        // them (resolveJumpHops), for one jump's fuel: the gate above asks
        // for FUEL_PER_JUMP whatever the hop count. A held key then chains
        // on from the arrival exactly as after any other jump (MEASURED,
        // wave 52's MJ finding 3: whole multi-jumps, a day each).
        beginJump(entity, systemId,
            resolveJumpHops(systemId, jumpRoute.route,
                shipPhysics.multiJump, gameData),
            jumpRoute, shipPhysics, gameData);
    },
    // #237 pin (shared: ControlledBy, JumpRouteComponent): JumpPlugin
    // registers this before its route provider. After TimeSystem: the
    // order it has run in since it read the clock (the 3 s arrival grace
    // it no longer has); kept so the schedule does not move.
    after: [TimeSystem],
    before: [JumpRouteProvider],
});

/**
 * Drops route hops the ship cannot fly from the system it is ALREADY IN —
 * this system itself, or anything that is not one of its hyperlinks —
 * before anything can fly one. A hop like that is not a jump: it takes the ship out of a
 * system and puts it straight back into the same one, so the pilot enters it
 * twice along a single route (Matthew's playtest, 2026-08-17).
 *
 * Three ways such a head gets onto a route, none of which the consumer can
 * tell apart — hence one rule here rather than a guard in each:
 *
 *  - the starmap is opened DURING a jump sequence and closed before the ship
 *    departs. It re-derives the route from the ORIGIN (a correct answer to
 *    "where do I still have to go from here") and writes it back, which puts
 *    the hop the ship is already committed to back at the head.
 *  - a jump cancelled at stage 'arriving' gives its destination back to the
 *    route — the ship is IN that destination (also fixed at the source, in
 *    disabled_plugin's JumpDisableCancelSystem).
 *  - the hop is a stacked duplicate of this system: a different id for the
 *    same place — or any other hop that is not a link of this system, which
 *    could never be flown from here (see hopIsUnflyableFromHere).
 *
 * THE FIX BELONGS IN THE SIMULATION, not in the client that wrote the route.
 * A route arrives here from three separate paths (carried on the entity at
 * insertion, a setJumpRoute input from any peer, and the sim's own cancel
 * unshift), every peer simulates every ship, and the jump destination has to
 * derive from server-visible state alone. This reads only the route
 * component, the world's own SystemIdResource and this system's own staged
 * link list, and it is idempotent
 * within a tick, so a rollback that re-executes it reaches the same state.
 *
 * The whole leading run goes, not one hop: a stack can hold several copies
 * of this system, and the route is then resumed at the first hop that is
 * genuinely somewhere else. Later hops are never touched — they are still
 * the pilot's plan.
 */
export const JumpRouteReconcileSystem = new System({
    name: 'JumpRouteReconcileSystem',
    args: [JumpRouteComponent, SystemIdResource, SimulationGameDataResource,
        Optional(JumpComponent)] as const,
    step(jumpRoute, systemId, gameData, jump) {
        // NOT WHILE A JUMP IS IN PROGRESS. The head is then the hop after
        // the one being flown — measured from the DESTINATION, not from
        // here — and a route that comes back through this system is a
        // perfectly good plan (Procyon -> Kerella -> Procyon). The check
        // resumes the moment the sequence ends, which for an arriving ship
        // is the first tick in the new system: JumpSequenceSystem drops the
        // component there, and nothing can start another jump before then
        // (PlayerJumpControl refuses while one is in progress, and runs
        // before the arrival tick drops the component).
        if (jump) {
            return;
        }
        while (jumpRoute.route.length > 0
            && hopIsUnflyableFromHere(jumpRoute.route[0]!, systemId, gameData)) {
            jumpRoute.route.shift();
        }
    },
    // Before the consumer, so it cannot begin a jump to a hop this would
    // have dropped.
    before: [PlayerJumpControl],
});

/**
 * Whether a route hop is one a ship in `systemId` CANNOT FLY from here — it
 * names this very system, or it is not a hyperlink of this system at all.
 *
 * Not just the same id. Nova stacks several copies of one system at the same
 * map position and swaps between them with control bits — Sol is nova:130
 * under `!(b147|b305)` and nova:531 under `(b147|b305)`, and both are linked
 * from Tichel (nova:129) — so a route pinned under one set of bits can name
 * a DIFFERENT id for the very place the player is standing in. Flying it
 * would leave the system and arrive in a system with the same name at the
 * same coordinates: the pilot sees themselves enter one system twice.
 *
 * DETERMINISTIC BY CONSTRUCTION, and this is why the rule is "not a link
 * of here" rather than "same name and position as here": the ONLY system
 * data this reads is the current system's own record, which makeSystem
 * stages on every peer before the world steps (browser worker, server
 * archive, node worker alike). The hop's own record is never read. It
 * cannot be: the browser worker bulk-warms every system from the preload
 * bundle while the server archive stages only this system and its links,
 * so a getCached read of an arbitrary hop is warm on one peer and cold on
 * another — and a stacked duplicate is never a link of its twin (0 of the
 * 330 same-name-and-position pairs in the stock data are), so it is exactly
 * the read that would diverge (review r13 HIGH). A route is a Dijkstra path
 * over system.links (route.ts), so a legitimate next hop is always in this
 * system's link list; anything else at the head is either this system, its
 * twin, or a stale hop from wherever the route was planned, and none of
 * those can be jumped to from here (beginJump would refuse the unstaged
 * ones on the archive anyway — silently, and forever).
 *
 * (Since ruling #380 makeSystem stages EVERY sÿst on every peer, so the
 * cold-archive hazard above no longer exists and resolveJumpHops may read
 * a hop's record to walk a multi-jump; this rule stays link-only because
 * that is what "can be flown from here" means.)
 *
 * If this system's own record is somehow not staged the hop is kept: the
 * answer is then the same "no data" every peer sees.
 */
export function hopIsUnflyableFromHere(hop: string, systemId: string,
    gameData: SimulationGameDataInterface): boolean {
    if (hop === systemId) {
        return true;
    }
    const here = gameData.data.System.getCached(systemId);
    return here !== undefined && !here.links.includes(hop);
}

/** Overrides whatever the player's held controls just wrote: control
 * of the ship is taken away for the duration of the jump. */
function overrideControls(movement: MovementState) {
    movement.accelerating = 0;
    movement.turning = 0;
    movement.turnTo = null;
    movement.turnBack = false;
}

/**
 * Advances a jumping ship's state machine each tick. Runs after the
 * control systems (overriding player input) and before the movement
 * system. The physics the stages imply (the raised hyperspace speed
 * cap and burn acceleration) are applied by the afterburner plugin's
 * EffectiveMovementPhysicsSystem — the single per-tick writer of
 * effective movement physics — which orders itself after this system
 * and reads the jump stage.
 *
 * stopping -> aligning -> spinup -> accelerating happen in the origin
 * system; the ship then crosses to the destination system carrying
 * stage 'arriving'.
 *
 * NOT PLAYER-ONLY. Nothing here is gated on the player: NPCs leaving
 * the system run these same stages (beginDepartureJump), which is why a
 * big slow-turning freighter is now seen to stop and swing onto its
 * jump heading instead of popping out of existence mid-turn. The two
 * flows differ only in the terminal — see JumpStateType's `vanish`.
 *
 * SOUNDS are self-only: the warp-up PlayerSoundEvent below is targeted at
 * the jumping ship, and the display's PlayerSoundSystem requires
 * PlayerShipSelector, which only ever sits on the local player's own
 * ship; the warp-out is the display's, at the local player's departure
 * (jump_fade_plugin.ts). An NPC's jump is therefore silent for everyone,
 * on every peer.
 */
export const JumpSequenceSystem = new System({
    name: 'JumpSequenceSystem',
    args: [JumpComponent, MovementStateComponent, ShipPhysicsComponent,
        Optional(FuelComponent), Optional(JumpRouteComponent), TimeResource,
        GetEntity, UUID, Entities, Emit] as const,
    step(jump, movement, shipPhysics, fuel, jumpRoute, time, entity, uuid,
        entities, emit) {
        if (jump.follows !== undefined
            && !entities.get(jump.follows)?.components.has(JumpComponent)) {
            // THE LEADER IS NO LONGER JUMPING. A follower's sequence only
            // ever existed because the ship it follows was leaving, so it
            // ends the moment that stops being true — the leader's jump was
            // cancelled (it was disabled: see the disabled-cancels-jump
            // rule in disabled_plugin, which runs before this system, so
            // the whole flock stands down on the SAME tick the leader
            // does), or the leader is simply not here any more.
            //
            // The follower is NOT stopped dead: nothing happened to it. It
            // is released back to its own steering with its velocity
            // intact and falls back into formation. A follower that is
            // itself disabled is stopped dead, but by the general rule
            // applied to it individually, not by this.
            //
            // Returning before overrideControls leaves this tick's steering
            // to whatever wrote it, rather than blanking the controls of a
            // ship that is no longer jumping.
            entity.components.delete(JumpComponent);
            return;
        }
        overrideControls(movement);
        const target = new Angle(jump.direction);
        // The fixed clock (the module comment) runs every jump but an NPC's
        // departure, at the hull's jump rate (jumpTimings).
        const clocked = !jump.vanish;
        const rate = jumpRate(shipPhysics);
        let timings = jumpTimings(rate, jumpClockScale(jump));
        // Starts the fixed clock: latches the room's speed for the rest of
        // the jump (THE 2X CLOCK) and sets the departure from it.
        const startClock = () => {
            if (roomSpeedOf(entities) === 2) {
                jump.doubleSpeed = true;
            } else {
                delete jump.doubleSpeed;
            }
            timings = jumpTimings(rate, jumpClockScale(jump));
            jump.departAt = time.time + timings.clockMs;
        };

        // THE JUMP BRAKE (the module comment): an inertial hull sheds speed
        // at its fixed jumpBrakeDeceleration from the first tick until it
        // is at rest or its burn starts; an inertialess one brakes in the
        // 'stopping' stage only (below).
        if (jump.stage === 'stopping' && jump.brake === undefined
            && !shipPhysics.inertialess) {
            jump.brake = jumpBrakeDeceleration(movement.velocity.length);
        }
        if (jump.brake !== undefined && (jump.stage === 'stopping'
            || jump.stage === 'aligning' || jump.stage === 'spinup')) {
            const speed = movement.velocity.length;
            const shed = jump.brake * time.delta_s;
            movement.velocity = speed > shed
                ? movement.velocity.scale((speed - shed) / speed)
                : new Vector(0, 0);
        }

        switch (jump.stage) {
            case 'stopping': {
                // Brake down to JUMP_STOPPED_SPEED before turning to the
                // destination (skipped for ships that can jump without
                // slowing down).
                const speed = movement.velocity.length;
                if (shipPhysics.inertialess) {
                    // The reverse key's brake, heading held.
                    const shed = getShipMovementPhysics(shipPhysics)
                        .acceleration * time.delta_s;
                    const slower = Math.max(JUMP_STOPPED_SPEED, speed - shed);
                    if (speed > slower) {
                        movement.velocity =
                            movement.velocity.scale(slower / speed);
                    }
                    movement.targetSpeed = Math.min(slower, speed);
                } else {
                    // Swing round to face retrograde while the brake
                    // works (a ship at rest has nothing to face away from).
                    movement.turnBack = true;
                }
                if (movement.velocity.length <= JUMP_STOPPED_SPEED) {
                    jump.stage = 'aligning';
                    if (clocked) {
                        startClock();
                    }
                }
                break;
            }
            case 'aligning': {
                movement.turnTo = target;
                if (clocked && jump.departAt === undefined) {
                    // A ship that jumps without slowing: the clock starts
                    // with the sequence.
                    startClock();
                }
                const misalignment =
                    movement.rotation.distanceTo(target).angle;
                const aligned = Math.abs(misalignment) < ALIGNED_TOLERANCE;
                // A slow turner still short of the heading burns anyway:
                // with no hold once its slot is open and it is within
                // JUMP_BURN_ANGLE (U8 wave 40: 20-45 deg off), and
                // however far off when the latest start comes (U8 wave
                // 39). It keeps turning under thrust.
                const burnDue = clocked && jump.departAt !== undefined
                    && (time.time >= jump.departAt - timings.minBurnMs
                        || (!aligned
                            && Math.abs(misalignment) <= JUMP_BURN_ANGLE
                            && time.time
                                >= jump.departAt - timings.departMs));
                if (aligned || burnDue) {
                    if (aligned) {
                        movement.turnTo = null;
                        movement.rotation = target;
                    }
                    jump.stage = burnDue ? 'accelerating' : 'spinup';
                    jump.stageStart = time.time;
                }
                break;
            }
            case 'spinup': {
                // The hyperdrive charges while the ship holds still: at
                // least the spin-up delay, and on the fixed clock until
                // the burn's slot (the hull's departMs before the
                // departure), but never past its latest start.
                movement.turnTo = target;
                const held = time.time - (jump.stageStart ?? time.time);
                const departAt = clocked ? jump.departAt : undefined;
                const burnNow = departAt === undefined
                    ? held >= jumpStageDelays(jump, rate).spinupMs
                    : time.time >= departAt - timings.minBurnMs
                        || (held >= timings.spinupMs
                            && time.time >= departAt - timings.departMs);
                if (burnNow) {
                    jump.stage = 'accelerating';
                    jump.stageStart = time.time;
                }
                break;
            }
            case 'accelerating': {
                movement.turnTo = target;
                movement.accelerating = 1;
                // The raised speed cap and hyperdrive acceleration are
                // applied by EffectiveMovementPhysicsSystem (the single
                // per-tick writer of effective movement physics), which
                // runs after this system and reads the jump stage.
                const departsAt = jumpDepartsAt(jump, rate)
                    ?? (jump.stageStart ?? time.time)
                        + jumpStageDelays(jump, rate).departMs;
                if (time.time >= departsAt) {
                    const destination = jump.to;
                    if (jump.vanish) {
                        // VANISH TERMINAL (an NPC departure). There is no
                        // destination world to carry this ship to, so it
                        // simply leaves: no InitiateJumpEvent (which would
                        // put it through JumpFromSystem's serialize-and-
                        // carry path, and past EscortFollowJumpSystem), no
                        // FinishJumpEvent, no arrival kinematics. Every
                        // stage up to this point was the shared one.
                        //
                        // Keyed on the FLAG, not on the sentinel `to` and
                        // not on its falsiness: the terminal is a decision
                        // the sequence records explicitly, so that a
                        // destination that somehow arrived empty is a bug
                        // in whoever wrote it rather than a silent
                        // reinterpretation of the ship's fate here.
                        entities.delete(uuid);
                        break;
                    }
                    if (jump.follows !== undefined) {
                        // FOLLOWER TERMINAL (an escort warping out with its
                        // player). The ship leaves this world, but its
                        // owner is what takes it — EscortDepartJumpSystem,
                        // listening on the very same InitiateJumpEvent and
                        // ordered before JumpFromSystem, which skips it.
                        //
                        // No arrival kinematics: a follower is re-inserted
                        // on a formation station beside its leader, so the
                        // teleport would only be overwritten (and would
                        // bump teleportCount, sending a position no peer
                        // needs). No fuel either — following is free.
                        //
                        // The stage still advances to 'arriving' so that a
                        // sweep that never comes degrades quietly: the next
                        // tick's 'arriving' case simply ends the sequence
                        // and leaves the ship in this system, instead of
                        // this case re-firing every tick.
                        jump.stage = 'arriving';
                        jump.stageStart = undefined;
                        jump.departAt = undefined;
                        emit(InitiateJumpEvent, { to: destination }, [uuid]);
                        break;
                    }
                    // Depart. Set the arrival kinematics the destination
                    // system will see: the ship jumps in on the side of
                    // the system facing where it came from, coasting
                    // inward at its regular top speed, far enough
                    // outside the STANDARD no-jump zone
                    // (PLAYER_JUMP_ARRIVAL_MARGIN_S) that another jump
                    // can start before it drifts in.
                    //
                    // The standard zone, not the ship's own: a hyperspace
                    // dist mod (oütf ModType 23) does NOT move the
                    // arrival (reference "Jump chaining edge cases and an
                    // arrival inside the no-jump zone ..., wave 45",
                    // finding 4: with +1000, a 2,000 px zone, the ship
                    // still came in about 1,350 px out, INSIDE its zone,
                    // and a held `j` waited until it had crossed the
                    // system and left the zone on the far side). The mod
                    // still sizes the departure gate (PlayerJumpControl).
                    // Measured for a positive mod only; a negative one
                    // arrives here too (GUESS).
                    //
                    // A multi-jump comes in on its departure heading too,
                    // whatever systems it passed through (beginJump; wave
                    // 52's MJ finding 2).
                    const basePhysics = getShipMovementPhysics(shipPhysics);
                    const arrivalDistance = JUMP_DISTANCE
                        + basePhysics.maxVelocity * PLAYER_JUMP_ARRIVAL_MARGIN_S;
                    const unit = target.getUnitVector();
                    teleport(movement,
                        new Position(-unit.x * arrivalDistance,
                            -unit.y * arrivalDistance),
                        unit.scale(basePhysics.maxVelocity));
                    movement.rotation = target;
                    movement.turnTo = target;
                    movement.targetSpeed = basePhysics.maxVelocity;
                    jump.stage = 'arriving';
                    jump.stageStart = undefined;
                    jump.departAt = undefined;
                    // A jump costs FUEL_PER_JUMP (EVN Bible: fuel
                    // "100 = 1 jump"), a multi-jump too however many
                    // systems it passes through (Matthew, 2026-11-27). It
                    // is deducted at departure — the
                    // moment the ship actually leaves the system, which
                    // is the arrival frame on the original (reference
                    // "Jump phases and fuel (U8), wave 38", finding 2: a
                    // jump a disable cuts short costs nothing) — and
                    // crosses to the destination with the entity.
                    if (fuel) {
                        fuel.current = Math.max(
                            fuel.min, fuel.current - FUEL_PER_JUMP);
                    }
                    emit(InitiateJumpEvent, { to: destination }, [uuid]);
                }
                break;
            }
            case 'arriving': {
                // The first tick in the destination system. The ship
                // arrives already at its regular top speed, so there is
                // no hyperspace speed to bleed off: hand control straight
                // back — a held jump key can start the route's next jump
                // on the very next tick. (No sound here: the warp-up ended
                // and the warp-out started at the DEPARTURE, which on the
                // original is the white flash; the display plays the
                // warp-out from the departure's FinishJumpEvent,
                // display/jump_fade_plugin.ts.)
                entity.components.delete(JumpComponent);
                // Out of hyperspace outside the no-jump zone: the next
                // press decides whether a key held through the arrival
                // chains, wherever the ship has coasted to by the time
                // the client's answer lands (HyperspaceArrivalComponent).
                // Inside an enlarged zone there is nothing to decide: a
                // held key waits for the ship to coast out.
                if (movement.position.length >= jumpRadiusFor(
                    JUMP_DISTANCE, shipPhysics.jumpDistanceMod)) {
                    entity.components.set(HyperspaceArrivalComponent,
                        { at: time.time });
                }
                break;
            }
        }
        // THE WARP-UP (WARP_UP_MS over the hull's jump rate, reference "The
        // hyperspace jump sound (jumpsnd)"): snd 128 resampled to end
        // exactly at the departure, started on the fixed clock, so from
        // rest it comes with the press
        // and from cruise once the brake is done, whatever turn is left.
        // On a clock started at 2x (THE 2X CLOCK) it is 129, the take the
        // original plays at 2x (jumpsnd2x), on that longer clock.
        // Display-side: the event touches no simulation state. Self-only:
        // targeted at the ship, and the display plays it for the local
        // player's own ship alone (a follower's is never heard). An NPC's
        // departure has no clock and no warp-up.
        if (clocked && jump.departAt !== undefined
            && jump.stage !== 'arriving'
            && warpUpStartsNow(jump.departAt,
                jump.departAt - timings.clockMs,
                time.time, time.delta_ms, timings.warpUpMs)) {
            emit(PlayerSoundEvent, {
                id: jump.doubleSpeed ? WARP_UP_X2_SOUND : WARP_UP_SOUND,
                fitMs: jump.departAt - time.time,
            }, [uuid]);
        }
    },
    // Determinism rule 4: this stage machine reads time.time/time.delta_s
    // to advance its timed stages, so it must run after TimeSystem. The
    // after: [ControlShipSystem] edge does NOT imply this (ControlShipSystem
    // is not itself ordered after TimeSystem), so without the explicit edge a
    // restore could toposort JumpSequenceSystem before TimeSystem.
    //
    // After the jump STARTER (#113): JumpRouteReconcileSystem's
    // correctness argument ("nothing can start another jump before the
    // tick after arrival") holds only because this system — which drops
    // JumpComponent on the arrival tick — runs after PlayerJumpControl on
    // that tick. Were it sorted after this one, a held jump key would begin
    // the route's next hop on the ARRIVAL tick, before the reconcile
    // system has dropped an unflyable head — and beginJump's getCached
    // for a non-link hop is warm on the browser (preload bundle) and cold
    // on the archive: the review-r13 fork the reconcile system exists to
    // prevent. That ordering used to hold only by addSystem insertion
    // order; this edge makes it a constraint. (Declared here rather than
    // as `before` on the starter because it is defined above this const
    // and cannot reference it.)
    after: [TimeSystem, ControlShipSystem, PlayerJumpControl],
    before: [MovementSystem],
});

// For a single system to emit jump events.
export const JumpPlugin: Plugin = {
    name: 'JumpPlugin',
    build(world) {
        const serializer = world.resources.get(SerializerResource);
        serializer?.addComponent(JumpRouteComponent, t.type({
            route: t.array(t.string),
        }));
        serializer?.addComponent(JumpComponent, JumpStateType);
        // Synced: simulation state (the arrival's held-key decision).
        serializer?.addComponent(HyperspaceArrivalComponent,
            t.type({ at: t.number }));
        if (serializer) {
            serializer.addEvent(FinishJumpEvent, FinishJumpEventType(serializer));
        }
        world.addSystem(JumpFromSystem);
        world.addSystem(JumpRouteReconcileSystem);
        world.addSystem(PlayerJumpControl);
        world.addSystem(JumpSequenceSystem);
        world.addSystem(JumpRouteProvider);
    }
};
