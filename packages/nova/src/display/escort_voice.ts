import { EscortVoice, shipVoiceSounds } from 'novadatainterface/ship_data';
import { World } from 'nova_ecs/world';
import { SimulationGameDataResource } from '../nova_plugin/core/index.js';
import { BayFighterComponent, escortParent } from '../nova_plugin/escorts/index.js';
import {
    EscortCategory, escortCategoryOf, EscortCommand, EscortCommandComponent, EscortCommandState,
    MissionShipComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { ShipComponent, ShipDataComponent } from '../nova_plugin/ship/index.js';
import { escortOrderEntryChanges } from './escort_order_message.js';

/**
 * ESCORT ORDER SPEECH (reference "Escort command sounds, escortsounds",
 * docs/reference_experiments.md). On the original, an order key (f / d /
 * v / c, from the `e` panel or with it closed) that CHANGES the order of
 * at least one escort it reaches makes ONE of those escorts say a line
 * from its voice's ACKNOWLEDGEMENT set (snd 1000 + 100 x VoiceType +
 * 0..9), at once (the sound starts within a frame of the key). Over 14
 * clean orders: kit hulls with no inherent govt spoke voice type 0
 * (1002-1006), a stock fleet of Federation / Auroran / Pirate / Rebel
 * hulls answered in Federation (1102, 1103, 1106) and Auroran (1402,
 * 1404, 1406: only EVEN ids, the 8-sound Auroran set split per ship as
 * the Bible's VoiceType says), and the player's own bay fighter (voice 0)
 * answered once. An order that changes nothing (c on escorts already in
 * formation, v repeated, `f` again on the target the attack names, also
 * once that target is disabled: reference "Repeated targeted f,
 * refsound") plays nothing and prints nothing.
 *
 * Which escort speaks is not measured beyond "one of them": NovaJS picks
 * one at random among the escorts the order changes. Whether `f` with a
 * target uses the TARGETING set instead is open: in refsound's one quiet
 * take the first targeted `f` matched targeting snd 1013 (weakly, NCC
 * 0.43), while a targeted `f` after a fighter launch said acknowledgement
 * 1000 (0.76); the other takes were masked by weapons fire. It uses the
 * acknowledgement set here.
 */

/** The orders an order action gives (ControlAction -> EscortCommand). */
export const ORDER_ACTION_COMMANDS: ReadonlyMap<string, EscortCommand> = new Map([
    ['attack', 'attack'],
    ['defend', 'defend'],
    ['holdPosition', 'holdPosition'],
    ['formation', 'formation'],
    ['returnToBay', 'returnToBay'],
] as const);

/** One of the local player's direct escorts, as the voice picker sees it. */
export interface EscortVoiceCandidate {
    /** Stable per ship (its entity uuid): decides its even / odd half. */
    id: string;
    category: EscortCategory;
    state: EscortCommandState | undefined;
    voice: EscortVoice | null | undefined;
}

/**
 * Whether `order` changes this escort's standing order: the status line's
 * rule (escort_order_message.ts's escortOrderEntryChanges). An attack on a
 * victim the order does not name (the player's current target) is a
 * change too (refsound: a new target printed the line).
 */
export function orderChanges(state: EscortCommandState | undefined,
    order: EscortCommand, playerTarget: string | undefined): boolean {
    return escortOrderEntryChanges(state ?? { command: 'formation' }, order,
        playerTarget);
}

/** A stable even / odd pick for one ship (its half of an even-sized set). */
export function shipPicksOdd(id: string): boolean {
    let h = 0;
    for (let i = 0; i < id.length; i++) {
        h = (h * 31 + id.charCodeAt(i)) | 0;
    }
    return (h & 1) === 1;
}

/**
 * The acknowledgement snd to play for an order, or undefined for silence.
 * `category` narrows the order (a panel row) or is undefined for all.
 * `random` returns [0, 1); the speaker and the line are both drawn from it.
 */
export function escortOrderVoice(escorts: readonly EscortVoiceCandidate[],
    order: EscortCommand, category: EscortCategory | undefined,
    playerTarget: string | undefined, random: () => number): string | undefined {
    // Hulls with no voice (gövt VoiceType -1) can't answer; another one
    // the order changes does (not measured).
    const speakers: string[][] = [];
    for (const e of escorts) {
        if ((category !== undefined && e.category !== category)
            || !orderChanges(e.state, order, playerTarget) || !e.voice) {
            continue;
        }
        const lines = shipVoiceSounds(e.voice.acknowledge, e.voice.parity,
            shipPicksOdd(e.id));
        if (lines.length > 0) {
            speakers.push(lines);
        }
    }
    if (speakers.length === 0) {
        return undefined;
    }
    const pick = <T>(items: readonly T[]) =>
        items[Math.min(items.length - 1, Math.floor(random() * items.length))];
    return pick(pick(speakers));
}

/**
 * The local player's direct escorts as voice candidates. The same flock as the escort panel lists
 * (escort_panel_plugin playerEscortEntries): ships whose one-hop parent is
 * the player, and a mission's protect-the-player escort (Formation, no
 * component).
 */
export function escortVoiceCandidates(world: World): EscortVoiceCandidate[] {
    let player: string | undefined;
    for (const [uuid, entity] of world.entities) {
        if (entity.components.has(PlayerShipSelector)) {
            player = uuid;
            break;
        }
    }
    const escorts: EscortVoiceCandidate[] = [];
    if (player === undefined) {
        return escorts;
    }
    const gameData = world.resources.get(SimulationGameDataResource);
    for (const [uuid, entity] of world.entities) {
        const missionShip = entity.components.get(MissionShipComponent);
        const state = entity.components.get(EscortCommandComponent);
        const listed = state ?? (missionShip && !missionShip.aux && !missionShip.untethered);
        if (!listed || escortParent(entity) !== player) {
            continue;
        }
        const shipId = entity.components.get(ShipComponent)?.id;
        const shipData = entity.components.get(ShipDataComponent)
            ?? (shipId ? gameData?.data.Ship.getCached(shipId) : undefined);
        escorts.push({
            id: uuid,
            category: escortCategoryOf(shipData, entity.components.has(BayFighterComponent)),
            state,
            voice: shipData?.escortVoice,
        });
    }
    return escorts;
}
