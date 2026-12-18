import { OutfitData } from 'novadatainterface/outfit_data';
import { Entities, GetEntity, GetWorld } from 'nova_ecs/arg_types';
import { Position } from 'nova_ecs/datatypes/position';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { v4 } from 'uuid';
import { setDeathEpilogue } from '../client/player_death.js';
import {
    ControlsSubject, DisplayAssetDataResource, displayName,
    SimulationGameDataResource,
} from '../nova_plugin/core/index.js';
import { expandMissionText } from '../nova_plugin/missions/index.js';
import {
    ActiveRanksComponent, ControlBitsComponent, makeDescTextContext,
    playerGender,
} from '../nova_plugin/ncb/index.js';
import {
    PlayerNamesComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { BombExplodedEvent, ShipComponent } from '../nova_plugin/ship/index.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import { OfferPopup, POPUP_OKAY } from '../spaceport/offer_popup.js';
import { playerIdentitySubs } from '../spaceport/player_identity.js';
import { makeExplosion } from './explosion_plugin.js';
import { flightOverlays, landedIn } from './flight_overlays.js';
import {
    keepCentred, ScreenSize, stopCentring,
} from './screen_size_plugin.js';
import { Stage } from './stage_resource.js';
import { StatusLineResource } from './status_line_resource.js';

/**
 * What a bomb going off aboard a player's ship shows (ship/bomb_plugin.ts's
 * BombExplodedEvent; reference "Paint, bombs, the nonlethal bomb and the
 * IFF scrambler", wave 55): the owner's status line, a nonlethal bomb's
 * bööm on the ship (every client), and the dësc of one that destroyed the
 * ship, in a box with Okay once the death is over (client/player_death.ts
 * decides when: setDeathEpilogue).
 */

/**
 * The status line: stock STR# 2002 0-based 38-40, verbatim, "Your" <name>
 * "has exploded!" / "have exploded!", the latter with more than one aboard
 * ("Your Fizz Bomb have exploded!" for twenty). GUESS: the name is the
 * oütf's LCName / LCPlural, as in the game's other mid-sentence lines (the
 * rig named all three alike), or its Name when that is blank, as stock 348
 * "Bureau Bomb Outfit"'s is.
 */
export function bombExplodedMessage(
    outfit: Pick<OutfitData, 'name' | 'lcName' | 'lcPlural'>,
    count: number): string {
    const plural = count > 1;
    const name = (plural ? outfit.lcPlural : outfit.lcName)?.trim()
        || displayName(outfit.name);
    return `Your ${name} ${plural ? 'have' : 'has'} exploded!`;
}

const BombTextPopupResource = new Resource<OfferPopup>('BombTextPopup');

/** The bomb's dësc as the player reads it, "" when there is none. Expanded
 * from the ship as it was when the bomb went off, since it may be gone by
 * the time the text is shown. */
async function bombText(world: World, player: Entity, descId: string):
    Promise<{ text: string, pict?: string }> {
    const gameData = world.resources.get(SimulationGameDataResource);
    const assets = world.resources.get(DisplayAssetDataResource);
    if (!gameData || !assets) {
        return { text: '' };
    }
    const bits = new Set(player.components.get(ControlBitsComponent) ?? []);
    const shipId = player.components.get(ShipComponent)?.id;
    const ranks = [...player.components.get(ActiveRanksComponent) ?? []];
    const names = { ...player.components.get(PlayerNamesComponent) };
    const desc = await assets.data.Description.get(descId);
    const identity = await playerIdentitySubs(
        MissionUniverse.shared(gameData), shipId, undefined, ranks, names);
    return {
        text: expandMissionText(desc.text, identity,
            makeDescTextContext(bits, playerGender())).trim(),
        pict: desc.graphicId,
    };
}

/** Has the bomb's dësc shown after the death it caused, if it has one. */
function queueBombText(world: World, player: Entity, outfit: OutfitData) {
    const descId = outfit.bomb?.desc;
    if (!descId) {
        return;
    }
    const loading = bombText(world, player, descId).catch(e => {
        console.warn(`No text for the bomb ${outfit.id}:`, e);
        return { text: '', pict: undefined };
    });
    setDeathEpilogue(async () => {
        const { text, pict } = await loading;
        const popup = world.resources.get(BombTextPopupResource);
        if (text && popup) {
            await popup.show(text, { accept: POPUP_OKAY },
                { ...(pict ? { pict } : {}), style: 'briefing' });
        }
    });
}

/** The owner's side: the status line and the text to come. */
const BombExplodedOwnerSystem = new System({
    name: 'BombExplodedOwnerSystem',
    events: [BombExplodedEvent],
    args: [BombExplodedEvent, StatusLineResource, TimeResource,
        SimulationGameDataResource, GetEntity, GetWorld,
        PlayerShipSelector] as const,
    step({ outfit: id, count }, statusLine, { time }, gameData, entity,
        world) {
        const show = (outfit: OutfitData) => {
            statusLine.setMessage(bombExplodedMessage(outfit, count), time);
            queueBombText(world, entity, outfit);
        };
        // Aboard until this tick, so loaded: the Promise is for a data set
        // still on its way in.
        const cached = gameData.data.Outfit.getCached(id);
        if (cached) {
            show(cached);
        } else {
            void gameData.data.Outfit.get(id).then(show).catch(e => {
                console.warn(`No data for the bomb ${id}:`, e);
            });
        }
    },
});

/** A nonlethal bomb's bööm on the ship, on every client. */
const BombExplosionSystem = new System({
    name: 'BombExplosionSystem',
    events: [BombExplodedEvent],
    args: [BombExplodedEvent, MovementStateComponent, Entities,
        SimulationGameDataResource, DisplayAssetDataResource] as const,
    step({ outfit: id }, movement, entities, gameData, assets) {
        const position = Position.fromVectorLike(movement.position);
        void (async () => {
            const boom = (await gameData.data.Outfit.get(id))
                .nonlethalBomb?.explosion;
            if (boom) {
                entities.set(v4(), makeExplosion(
                    await assets.data.Explosion.get(boom), position));
            }
        })().catch(e => {
            console.warn(`No explosion for the bomb ${id}:`, e);
        });
    },
});

export const BombDisplayPlugin: Plugin = {
    name: 'BombDisplayPlugin',
    build(world) {
        const assets = world.resources.get(DisplayAssetDataResource);
        const controls = world.resources.get(ControlsSubject);
        const stage = world.resources.get(Stage);
        if (!assets || !controls || !stage
            || !world.resources.get(ScreenSize)) {
            throw new Error('BombDisplayPlugin missing a required resource');
        }
        const popup = new OfferPopup(assets, controls);
        popup.container.name = 'BombTextPopup';
        keepCentred(world, popup.container);
        stage.addChild(popup.container);
        world.resources.set(BombTextPopupResource, popup);
        popup.withdrawnWhen = () => landedIn(world);
        flightOverlays(world).register('bomb text', () => popup.withdraw());
        world.addSystem(BombExplodedOwnerSystem);
        world.addSystem(BombExplosionSystem);
    },
    remove(world) {
        flightOverlays(world).unregister('bomb text');
        world.removeSystem(BombExplodedOwnerSystem);
        world.removeSystem(BombExplosionSystem);
        const popup = world.resources.get(BombTextPopupResource);
        if (popup) {
            stopCentring(world, popup.container);
            popup.destroy();
        }
        world.resources.delete(BombTextPopupResource);
    },
};
