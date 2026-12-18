import { Entity } from 'nova_ecs/entity';
import { GovtData } from 'novadatainterface/govt_data';
import { PlanetData } from 'novadatainterface/planet_data';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { GovtComponent } from '../core/index.js';
import { AggressionSuppressGovtsComponent, ranksSuppressAggression } from '../ncb/index.js';
import {
    attacksOnSight, contrabandDetectedBy, flockRoot, onSightAiType,
} from '../npc/index.js';
import { ControlledByComponent, MissionsComponent } from '../player/index.js';
import {
    govtDisposition, govtDispositionTo, isMissionDestination,
    LegalRecordsComponent, localLawIn,
} from '../reputation/index.js';
import {
    PlanetTargetComponent, StellarBribesComponent, stellarHostileTo,
} from '../travel/index.js';

/**
 * Whom an armed stellar fires at (combat/stellar_weapon.ts), on its own
 * so the hostility rule (hostility.ts's isHostileTarget, for a stellar's
 * point defense) and the fire control can both read it without an import
 * cycle through the firing machinery.
 */

/**
 * Whether the stellar `planet` (its entity, uuid and data) counts the ship
 * `targetUuid` as an enemy it fires at.
 *
 * A PLAYER (or a ship of a player's flock, judged by its player):
 *  - a player DEMANDING TRIBUTE whose defence fight is on
 *    (travel/defense_fleet.ts's stellarHostileTo) is an enemy of every
 *    armed stellar, provoked-only ones included — the Bible's "provoked";
 *  - otherwise, not by a provoked-only stellar; and by any other only when
 *    the stellar's government counts him an enemy (govtDispositionTo: a
 *    criminal record here, its enemies classes, the xenophobic and
 *    always-attacks flags, a contraband detection; a ränk 0x0100 buys it
 *    off), Matthew's ruling on #353 section 2: "Hostile planets fire their
 *    weapons at the player if they're in range";
 *  - EXCEPT, the same ruling: "They hold fire when bribed to land (but the
 *    bribe times out after a bit). They also hold fire if the player
 *    intends to land (has planet selected ...) and has a mission that
 *    allows them to land": a live bribe of this stellar
 *    (StellarBribesComponent), or this stellar selected as his landing
 *    target (PlanetTargetComponent) while it is one of his missions'
 *    destinations (stellar_clearance.ts's isMissionDestination).
 *
 * AN NPC (never by a provoked-only stellar): an enemy when the stellar's
 * government counts its government an enemy (govtDisposition: enemies
 * classes, a xenophobic stellar govt), or when it would itself attack the
 * stellar's government on sight (on_sight.ts's attacksOnSight: a warship
 * or interceptor of a government hostile to it). MEASURED (reference
 * "Which NPCs an armed stellar fires at (wave 55)"): an armed stellar
 * fired at a listed enemy's warship and its unarmed trader, at a ship
 * whose government lists the stellar's (not the other way round), and at a
 * xenophobic one; not at one that only always attacks the player (gövt
 * Flags 0x0004), a neutral or an independent. All of them were unarmed.
 * Not measured, so GUESSES: a TRADER of a government that only hates one
 * way, and a xenophobic trader (both spared here, since traders attack
 * nobody on sight), and a provoked-only stellar. The second half is also
 * what lets ARPIA's independent Goal (no government at all) fire on the
 * xenophobic Spaceball, which the plug-in is built around (Matthew,
 * 2026-11-29: "a planetary weapon that shoots the soccer ball, disabling
 * it").
 *
 * Disabled, exploding, cloaked and shïp-untargetable ships are the
 * caller's to leave out (StellarFireControlSystem, the PD candidate scan).
 */
export function isStellarEnemy(targetUuid: string, target: Entity,
    planet: Entity, planetData: PlanetData, ctx: {
        gameData: SimulationGameDataInterface,
        govts?: ReadonlyMap<string, GovtData>,
        getEntity: (uuid: string) => Entity | undefined,
        now: number,
        systemId: string | undefined,
    }): boolean {
    const provokedOnly = planetData.weapon?.firesOnlyWhenProvoked === true;
    const lookupGovt = (id: string | null | undefined) => id
        ? ctx.govts?.get(id) ?? ctx.gameData.data.Govt.getCached(id)
        : undefined;
    const planetGovt = lookupGovt(planetData.govt);
    const law = localLawIn(ctx.gameData, ctx.systemId);

    const rootUuid = flockRoot(targetUuid, ctx.getEntity) ?? targetUuid;
    const root = ctx.getEntity(rootUuid) ?? target;
    if (root.components.has(ControlledByComponent)) {
        if (stellarHostileTo(planet, rootUuid)) {
            return true;
        }
        if (provokedOnly) {
            return false;
        }
        const bribedUntil = root.components.get(StellarBribesComponent)
            ?.get(planetData.id);
        if (bribedUntil !== undefined && bribedUntil > ctx.now) {
            return false;
        }
        const selected = root.components.get(PlanetTargetComponent)?.target;
        if (selected !== undefined && ctx.getEntity(selected) === planet
            && isMissionDestination(
                root.components.get(MissionsComponent)?.values(),
                planetData.id)) {
            return false;
        }
        return govtDispositionTo(planetGovt,
            lookupGovt(root.components.get(GovtComponent)?.id),
            root.components.get(LegalRecordsComponent), law,
            ranksSuppressAggression(
                root.components.get(AggressionSuppressGovtsComponent),
                planetGovt?.id),
            contrabandDetectedBy(root)) === 'enemy';
    }
    if (provokedOnly) {
        return false;
    }
    const targetGovt = lookupGovt(target.components.get(GovtComponent)?.id);
    return govtDisposition(planetGovt, targetGovt) === 'enemy'
        || attacksOnSight(onSightAiType(targetUuid, target, ctx.getEntity),
            // Armed or not: the stellar's quarrel is with a hunter of a
            // government hostile to it, and ARPIA's Spaceball, the ship the
            // Goal's weapon exists for, is an UNARMED AI 4 (an unarmed
            // hunter hunts nobody itself: on_sight.ts's isArmed). MEASURED:
            // the original's stellar shot unarmed AI 3 ships of both kinds
            // (the section above, st_blue and st_magenta).
            true, targetGovt, planetGovt, undefined, law);
}

