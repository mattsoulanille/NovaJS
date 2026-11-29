import { Entity } from 'nova_ecs/entity';
import { GovtComponent } from '../core/index.js';
import { NpcComponent, NPC_PLUNDER_ARMOR_FLOOR, npcPlunderSparesVictim } from '../npc/index.js';
import { ControlledByComponent, MissionShipComponent } from '../player/index.js';
import { BoardedComponent, plunderSpent, ShipDataComponent } from '../ship/index.js';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';

/**
 * The armor floor for a hit from `firer` on `victim`: NPC_PLUNDER_ARMOR_FLOOR
 * when the firing ship would PLUNDER the victim (npc/npc_plunder.ts
 * npcPlunderSparesVictim; gövt Flags 0x1000: a plunderer's fire never kills
 * its prize, MEASURED in reference "Plunder overkill (A9)"), else
 * undefined (an ordinary, lethal hit). The weapon collision handlers
 * (projectile, beam, blast) put it on DamagedEvent.armorFloor, and
 * DamageSystem applies it.
 *
 * `firer` is the weapon's SourceComponent: the ship that fired it. A shot
 * with no live firing NPC (its firer died, a player's shot, a ship's own
 * final explosion) is never spared. The firer's govt is read through the
 * staged game data (getCached: NPC spawning stages every govt it assigns,
 * as NpcDecisionSystem relies on), so every peer agrees. A test world
 * without game data spares nothing.
 */
export function plunderArmorFloor(firer: string | undefined,
    victim: Entity | undefined,
    getEntity: (uuid: string) => Entity | undefined,
    gameData: SimulationGameDataInterface | undefined): number | undefined {
    if (firer === undefined || !victim || !gameData
        || !victim.components.has(ShipDataComponent)) {
        return undefined;
    }
    const shooter = getEntity(firer);
    const npc = shooter?.components.get(NpcComponent);
    const govt = shooter?.components.get(GovtComponent);
    if (!npc || !govt) {
        return undefined;
    }
    const govtData = gameData.data.Govt.getCached(govt.id);
    return npcPlunderSparesVictim({
        aiType: npc.aiType,
        plundersBeforeDestroying: govtData?.flags.plundersBeforeDestroying,
    }, {
        aiType: victim.components.get(NpcComponent)?.aiType,
        plunderSpent: plunderSpent(victim.components.get(BoardedComponent)),
        missionShip: victim.components.has(MissionShipComponent),
        controlled: victim.components.has(ControlledByComponent),
    }) ? NPC_PLUNDER_ARMOR_FLOOR : undefined;
}
