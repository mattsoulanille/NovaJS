import * as t from 'io-ts';
import { OutfitData } from 'novadatainterface/outfit_data';
import { Emit, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { map } from 'nova_ecs/datatypes/map';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { SimulationGameDataResource } from '../core/index.js';
import { ControlledByComponent, SetControlledShipSystem } from '../player/index.js';
import { ZeroArmorEvent } from './death_plugin.js';
import { ExplodingComponent } from './exploding_component.js';
import { ArmorComponent, ShieldComponent } from './health_plugin.js';
import { JunkUpkeepSystem } from './junk_upkeep.js';
import { OutfitsState, OutfitsStateComponent } from './outfit_plugin.js';
import { refreshShipPhysics } from './ship_plugin.js';

/**
 * ============================================================================
 * Bombs aboard the player's ship (oütf ModTypes 47 and 50)
 * ============================================================================
 *
 * MEASURED (reference "Paint, bombs, the nonlethal bomb and the IFF
 * scrambler", wave 55, findings 4-5):
 *
 *  - Both kinds go off by themselves 8.4-10.0 s after the ship is in space
 *    (six readings), once: "Your Bomb has exploded!" on the status line,
 *    "Your Fizz Bomb have exploded!" with twenty aboard.
 *  - A BOMB (47) destroys the ship. Its dësc, if its ModVal names one, is
 *    shown in a box about 5 s later (client/player_death.ts).
 *  - A NONLETHAL one (50) shows its bööm on the ship and cuts the armor to
 *    a third of its maximum, the same for one or twenty; the shield is
 *    untouched, the ship is not disabled, and every copy is used up.
 *
 * GUESS: the fuse is uniform over the measured range; the Bible only says
 * "randomly" of the nonlethal kind.
 *
 * THE DEATH is the ordinary one (ZeroArmorEvent), so everything a killed
 * player's ship does follows: the break-up and final explosion, strict
 * play's and "Respawn after death"'s rules. With that toggle off the
 * pilot's game ends and the saved pilot is left as it was, bomb and all, as
 * the original's is. An escape pod (ModTypes 11 / 20) changes nothing,
 * since NovaJS has none yet: no death reads them.
 *
 * NOVAJS'S OWN: an exploded BOMB is used up too. The original never gets
 * that far (its pilot is dead), but a respawned ship that still carried it
 * would blow up every nine seconds for good.
 *
 * ONLY A PLAYER'S SHIP (ControlledByComponent: every peer's, synced) has a
 * live bomb, the Bible's "destroys the player"; the same outfit aboard an
 * NPC or an escort does nothing.
 *
 * DETERMINISM. The fuse is drawn from the sim's seeded RandomResource, one
 * draw per kind of bomb as it is first seen aboard, in id order, and only
 * then: a ship without one costs no draw and carries no state.
 */

/** The least and most time from lift-off (ms) to a bomb's explosion. */
export const BOMB_FUSE_MIN_MS = 8_400;
export const BOMB_FUSE_MAX_MS = 10_000;

/** What a nonlethal bomb leaves of the armor, as a share of its maximum. */
export const NONLETHAL_BOMB_ARMOR_FRACTION = 1 / 3;

/**
 * The lit fuses of a player's ship: bomb outfit id -> ms left. Time LEFT,
 * not a moment on the clock: each system's world has its own clock, and a
 * jump is still the same flight, so the fuse goes on burning across it. A
 * landing puts the fuses out ({@link clearBombFuses}, client/docking.ts)
 * and the next lift-off lights new ones. Absent without a bomb aboard.
 * Serializer-registered, so rollback snapshots, wire baselines, insertion
 * records and the desync hash carry it.
 */
export const BombFusesType = map(t.string, t.number);
export type BombFuses = t.TypeOf<typeof BombFusesType>;
export const BombFusesComponent = new Component<BombFuses>('BombFuses');

/**
 * Emitted at the ship (`[uuid]`) the tick a bomb aboard it goes off: the
 * status line and the dësc on the owner's client, a nonlethal one's bööm on
 * every client (display/bomb_display_plugin.ts). Display only.
 */
export const BombExplodedEventType = t.type({
    /** The bomb's oütf id. */
    outfit: t.string,
    /** How many were aboard ("has" / "have exploded!"). */
    count: t.number,
    /** Whether it destroyed the ship. */
    lethal: t.boolean,
});
export type BombExploded = t.TypeOf<typeof BombExplodedEventType>;
export const BombExplodedEvent = new EcsEvent<BombExploded>('BombExplodedEvent');
registerSimulationBridgeEvent({ event: BombExplodedEvent });

/** A fresh fuse (ms) from a draw in [0, 1). */
export function bombFuse(roll: number): number {
    return BOMB_FUSE_MIN_MS + roll * (BOMB_FUSE_MAX_MS - BOMB_FUSE_MIN_MS);
}

/** Puts a landed ship's fuses out: its next flight starts its own. */
export function clearBombFuses(ship: Entity): void {
    ship.components.delete(BombFusesComponent);
}

/** Whether a ship component other than its physics is derived from this
 * outfit (the ProvideFromCache systems that watch OutfitsState). */
function feedsDerivedState(outfit: OutfitData): boolean {
    return Object.keys(outfit.weapons).length > 0 || outfit.ammoFor !== null
        || outfit.jamming.some(strength => strength !== 0)
        || outfit.cloak.isCloak || outfit.cloakScanner.isCloakScanner
        || outfit.repairSystem || outfit.iff;
}

/**
 * Takes every copy of `outfit` off a ship in flight. The counts are edited
 * in place, as a spent round is (refreshShipPhysics says why: replacing
 * them would reset every weapon's reload), unless the outfit also feeds one
 * of the ship's derived components, which then have to be derived anew.
 */
function useUpOutfit(ship: Entity, outfits: OutfitsState, outfit: OutfitData,
    gameData: SimulationGameDataInterface) {
    outfits.delete(outfit.id);
    if (feedsDerivedState(outfit)) {
        ship.components.set(OutfitsStateComponent, new Map(outfits));
    } else {
        refreshShipPhysics(ship, gameData, [outfit.id]);
    }
}

/** Burns the fuses of the bombs aboard each player's ship. */
export const BombSystem = new System({
    name: 'BombSystem',
    args: [TimeResource, OutfitsStateComponent, ControlledByComponent,
        ArmorComponent, Optional(ShieldComponent),
        Optional(ExplodingComponent), SimulationGameDataResource,
        RandomResource, GetEntity, UUID, Emit] as const,
    step(time, outfits, _controlledBy, armor, shield, exploding, gameData,
        random, entity, uuid, emit) {
        let bombs: OutfitData[] | undefined;
        for (const [id, { count }] of outfits) {
            const outfit = gameData.data.Outfit.getCached(id);
            if (count > 0 && outfit && (outfit.bomb || outfit.nonlethalBomb)) {
                (bombs ??= []).push(outfit);
            }
        }
        let fuses = entity.components.get(BombFusesComponent);
        if (!bombs) {
            if (fuses) {
                entity.components.delete(BombFusesComponent);
            }
            return;
        }
        // A ship already breaking up has nothing left to blow up; a
        // respawned one's fuses go on from where they were.
        if (exploding !== undefined) {
            return;
        }
        if (!fuses) {
            fuses = new Map();
            entity.components.set(BombFusesComponent, fuses);
        }
        for (const id of [...fuses.keys()]) {
            if (!bombs.some(bomb => bomb.id === id)) {
                fuses.delete(id);
            }
        }
        // In id order: the outfits' own order is not part of their state.
        bombs.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        for (const bomb of bombs) {
            const left = (fuses.get(bomb.id) ?? bombFuse(random.next()))
                - time.delta_ms;
            if (left > 0) {
                fuses.set(bomb.id, left);
                continue;
            }
            fuses.delete(bomb.id);
            const count = outfits.get(bomb.id)?.count ?? 1;
            const lethal = bomb.bomb !== null;
            useUpOutfit(entity, outfits, bomb, gameData);
            if (lethal) {
                // As a self-destruct (SelfDestructSystem). The event comes
                // after ZeroArmorEvent, so the bomb's line is the one that
                // stays on the status line.
                if (shield) {
                    shield.current = shield.min;
                }
                armor.current = 0;
                emit(ZeroArmorEvent, time, [uuid]);
            } else {
                armor.current = Math.min(armor.current,
                    armor.max * NONLETHAL_BOMB_ARMOR_FRACTION);
            }
            emit(BombExplodedEvent, { outfit: bomb.id, count, lethal },
                [uuid]);
            if (lethal) {
                break;
            }
        }
        if (fuses.size === 0) {
            entity.components.delete(BombFusesComponent);
        }
    },
    // Last in the tick, like JunkUpkeepSystem: whatever the tick did to the
    // ship's outfits and armor is in.
    after: [TimeSystem, SetControlledShipSystem, JunkUpkeepSystem],
});

export const BombPlugin: Plugin = {
    name: 'BombPlugin',
    build(world) {
        const serializer = world.resources.get(SerializerResource);
        serializer?.addComponent(BombFusesComponent, BombFusesType);
        serializer?.addEvent(BombExplodedEvent, BombExplodedEventType);
        world.addSystem(BombSystem);
    },
    remove(world) {
        world.removeSystem(BombSystem);
    },
};
