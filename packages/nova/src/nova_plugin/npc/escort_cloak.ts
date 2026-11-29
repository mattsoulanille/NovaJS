import { EscortCommandState } from '../player/index.js';
import { offFormationBusiness } from './npc_formation.js';
import { NpcState } from './npc_component.js';

/**
 * ============================================================================
 * Escorts cloak with their leader
 * ============================================================================
 *
 * Reference "Escort cloaking (escortcloak)" (docs/reference_experiments.md,
 * 2026-11-28): the player cloaked with six disc escorts in formation, three
 * carrying a cloaking device of their own (two hired, one captured), one
 * with none, and two hulls with shïp Flags2 0x0800.
 *  - Every escort WITH a cloaking device cloaked when the player did,
 *    hired and captured alike; its fade began about 0.7 s after the
 *    player's (25 frames after the key in two runs, where the player's own
 *    began 4 frames after it). The escort without a device stayed visible.
 *  - They decloaked when the player did, their reappearance beginning
 *    about 1.25 s after the key (42 frames in two runs).
 *  - A "hold position" order (`v`) decloaked them at once (about 0.37 s
 *    after the key) while the player stayed cloaked; called back (`c`),
 *    they came in visible and cloaked again as they came within about
 *    300 px of the player (fade starting at 290-345 px, two runs).
 *  - A 0x0800 hull ("cloak when just flying around") was cloaked as an
 *    escort from the start, before the player cloaked, through the
 *    player's decloak and through the hold order (npc_cloak.ts).
 *  - An escort whose own device drains 8 shield a second went from 100 %
 *    to 7 % in about 12 s and stayed there, cloaked: a follower's cloak is
 *    HELD (CloakActiveState `held`, cloak_plugin.ts applyCloakDrain).
 *
 * Here a formation follower with a working cloak (CloakComponent.canCloak)
 * wants its cloak on exactly while escortFollowsLeaderCloak says so, and
 * that want reaches its CloakActiveComponent only after the delay its
 * cause measured (escortCloakSwitchDelay): the pending switch time is
 * `NpcState.cloakSwitchAt`, synced like the rest of the brain, so every
 * peer flips on the same tick. The rule is the same for an NPC fleet's
 * escorts and their leader (no EscortCommandComponent: in formation unless
 * off on business of its own); the delays there are the player's, not
 * measured on a fleet. A mission's escort flying in the player's
 * formation is taken as one of the player's escorts, ordered or not
 * (GUESS: not measured).
 *
 * The AREA cloak (oütf ModVal 0x1000), same reference:
 *  - on the player it never cloaked the escort WITHOUT a device: that disc
 *    shimmered (faded toward half and back, about every 1.25 s; the
 *    display's areaShimmerAlpha) and stayed visible for as long as the
 *    player stayed cloaked, starting with the others' fades; an order out
 *    of formation ended it, and an escort that was not in formation when
 *    the player cloaked (held, then called back past the player at 43 px)
 *    never shimmered. NovaJS keeps such an escort uncloaked and marks it
 *    `NpcState.areaCloak` for the display (`leaderWasCloaked` finds the
 *    onset);
 *  - escorts with a device behaved exactly as under a plain cloak, and the
 *    area bit did not change the player's own drain (8 a second with six
 *    escorts, bit or no bit);
 *  - on an NPC fleet lead (AI 1, Flags2 0x0800, the device visible on
 *    radar) the fleet's deviceless escorts were not seen, not on the
 *    radar and not Tab-able, where the control run (the same lead with a
 *    plain cloak) showed and targeted them: the bit cloaks them there.
 *
 * A deviceless escort of a cloaked leader (no area shimmer) stops keeping
 * its slot and hops after the leader from one last-seen point to the next:
 * npc/lost_leader.ts (reference "A deviceless escort following a cloaked
 * leader (cloakfollow)").
 */

/** The escort's cloak engages this long after its leader's. Reference: 25
 * frames after the cloak key in both runs, less the game's 4-frame input
 * latency the player's own fade showed. */
export const ESCORT_CLOAK_ON_DELAY_MS = 700;
/** The escort's cloak drops this long after its leader's does: 42 frames
 * after the decloak key in both runs, less the input latency. */
export const ESCORT_CLOAK_OFF_DELAY_MS = 1250;
/** An escort ordered out of formation (hold position) drops its cloak this
 * long after the order: 15 frames after the `v` in both runs, less the
 * input latency. */
export const ESCORT_CLOAK_LEAVE_DELAY_MS = 370;
/** A formation escort further than this from its cloaked leader stays
 * visible; coming back it cloaks once within it (reference: fades began
 * 290-345 px out, as each came on screen). */
export const ESCORT_CLOAK_RANGE = 300;

/**
 * Whether a formation follower is holding formation, as far as cloaking
 * goes: its player's order is formation (or defend, which flies formation
 * between intruders, or an attack order given with no target, which keeps
 * formation), and its NPC brain is not off on business of its own. An NPC
 * fleet escort has no order. Hold position and return-to-bay are out of
 * formation.
 */
export function holdsFormation(command: EscortCommandState | undefined,
    npc: NpcState): boolean {
    if (offFormationBusiness(npc.mode)) {
        return false;
    }
    if (!command) {
        return true;
    }
    switch (command.command) {
        case 'formation':
        case 'defend':
            return true;
        case 'attack':
            return command.target === undefined;
        default:
            return false;
    }
}

/**
 * Whether a follower that can cloak wants its cloak on to match its leader
 * (see the module comment). Pure.
 */
export function escortFollowsLeaderCloak(leaderCloaked: boolean,
    inFormation: boolean, distanceToLeader: number): boolean {
    return leaderCloaked && inFormation
        && distanceToLeader <= ESCORT_CLOAK_RANGE;
}

/**
 * How long after the want changes the escort's cloak follows it: on, the
 * leader's cloak delay; off because the leader decloaked, the decloak
 * delay; off for any other reason (an order out of formation, falling
 * out of range), the order delay.
 */
export function escortCloakSwitchDelay(want: boolean,
    leaderCloaked: boolean): number {
    if (want) {
        return ESCORT_CLOAK_ON_DELAY_MS;
    }
    return leaderCloaked ? ESCORT_CLOAK_LEAVE_DELAY_MS
        : ESCORT_CLOAK_OFF_DELAY_MS;
}

/**
 * Steps the pending switch: returns whether the cloak should be on now and
 * updates `npc.cloakSwitchAt`. A want that differs from the current state
 * starts a timer (if none is running) and is applied once it runs out; a
 * want that agrees again before then cancels it.
 */
export function stepEscortCloakSwitch(npc: NpcState, current: boolean,
    want: boolean, delayMs: number, now: number): boolean {
    if (want === current) {
        delete npc.cloakSwitchAt;
        return current;
    }
    if (npc.cloakSwitchAt === undefined) {
        npc.cloakSwitchAt = now + delayMs;
    }
    if (now >= npc.cloakSwitchAt) {
        delete npc.cloakSwitchAt;
        return want;
    }
    return current;
}
