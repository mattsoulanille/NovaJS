import * as PIXI from "pixi.js";
import {
    Emit, Entities, GetEntity, GetWorld, RunQuery,
} from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { Query } from 'nova_ecs/query';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { EcsEvent } from 'nova_ecs/events';
import { SingletonComponent } from 'nova_ecs/world';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import {
    ControlsSubject, DisplayAssetDataResource, roomRulesOf,
    SimulationGameDataResource, SoundEventData,
} from '../nova_plugin/core/index.js';
import { PlanetComponent, PlanetDataComponent } from '../nova_plugin/travel/index.js';
import {
    countDeployedFighters, countLandedFighters, mergeDeployedCounts,
} from '../spaceport/deployed_outfits.js';
import { Spaceport } from '../spaceport/spaceport.js';
import { DockedShip, DockedShipResource } from './docked_ship.js';
import { closeFlightOverlays } from './flight_overlays.js';
import { OpenMissionInfoResource } from './mission_info_plugin.js';
import { OpenPlayerInfoResource } from './player_info_plugin.js';
import {
    ResizeEvent, ScreenSize, screenCentre,
} from './screen_size_plugin.js';
import { Stage, WorldLayer } from './stage_resource.js';
import { OpenStarmapResource } from './starmap_plugin.js';
import { playUiSound, UiSoundEvent } from './ui_sound.js';
import { MissionShipDoneSystem } from "./mission_ship_done_plugin.js";


/**
 * A stellar's Spaceport, BUILT ON THE FIRST LANDING THERE and kept for the
 * rest of the display world's life (a second landing at the same stellar
 * reuses it; the world's teardown destroys it — see remove()).
 *
 * It used to be a `Provide` over every PlanetComponent, so entering a
 * system built a full Spaceport — outfitter, shipyard, trade center, bar
 * and mission board, a couple of thousand PIXI.Text canvases each — for
 * EVERY stellar in it, unlandable ones included (Jupiter, gates and
 * wormholes got a shipyard; stock data has 461 stellars, 77 of them
 * unlandable, and Sol/Aldebaran/Aurora/K-003 have five each), only to
 * destroy the lot at the next jump. The player opens at most the one
 * they land at, so that is the one that gets built (review #39).
 */
export const SpaceportComponent = new Component<Spaceport>("Spaceport");

/** Every stellar in the system, with its Spaceport if one has been built. */
const PlanetSpaceportQuery = new Query(
    [GetEntity, PlanetComponent, Optional(SpaceportComponent)] as const);

/**
 * `uuid` is the docked ship's uuid in the display world. It is optional
 * because the ship is REMOVED from that world before this fires, so
 * nothing can look it up afterwards — but entities it launched (bay
 * fighters) still reference it, which is how the outfitter counts
 * fighters that are still deployed. Omitted, the outfitter simply
 * assumes everything the player owns is aboard.
 *
 * `landedEscorts` is a live getter for the client's landed-escort roster
 * (browser.ts / spaceport/landed_escorts.ts) — the client's OWN array,
 * not a copy. Two venues read it: the outfitter, because bay fighters
 * that LANDED with the player are out of the display world but still
 * deployed and still occupy their magazine slots; and the trade center,
 * because a cargo-carrying escort's hold is part of the fleet's cargo
 * space (spaceport/fleet_cargo.ts). The Leave MUTATES it: the escort
 * deals queued against the roster settle as the player departs, and a
 * sold escort is spliced off so it does not lift off
 * (spaceport/escort_deals.ts). A getter because escorts keep touching
 * down while the player shops.
 *
 * `onShipSwap` is how a ship BOUGHT at the shipyard reaches the client
 * before lift-off. A purchase builds a brand-new entity, so the handle
 * browser.ts is holding (`dockedShip.entity` — what every save is written
 * from) would otherwise still be the traded-in hull for the rest of the
 * visit. The spaceport publishes the swap through DockedShip.swapEntity
 * as it happens, and this callback carries it back out to the client.
 * Optional: a client that keeps no handle of its own needs nothing here.
 *
 * `relaunchNotice` marks a spaceport that comes BACK UP rather than a
 * landing: the lift-off its Leave asked for could not be made, and the
 * player is still on the pad (client/docking.ts, issue #341). It is the
 * same landing, so nothing of the landing pass runs again; the text is
 * shown over the spaceport (Spaceport.showAfterFailedLaunch).
 */
export const OpenSpaceportEvent = new EcsEvent<{
    planetId: string, ship: Entity, uuid?: string,
    landedEscorts?: () => { player: string, uuid: string, entity: Entity }[],
    onShipSwap?: (ship: Entity) => void,
    relaunchNotice?: string,
}>('OpenSpaceportEvent');
export const LeaveSpaceportEvent = new EcsEvent<Entity>('LeaveSpaceportEvent');

const OpenSpaceportSystem = new System({
    name: 'OpenSpaceportSystem',
    events: [OpenSpaceportEvent],
    args: [OpenSpaceportEvent, RunQuery, ScreenSize, Emit,
        DockedShipResource, Entities, SimulationGameDataResource,
        DisplayAssetDataResource, ControlsSubject, Stage, OpenStarmapResource,
        OpenPlayerInfoResource, Optional(OpenMissionInfoResource),
        Optional(WorldLayer), GetWorld, SingletonComponent] as const,
    step({ planetId, ship, uuid, landedEscorts, onShipSwap, relaunchNotice },
        runQuery,
        { x, y }, emit, dockedHolder, entities, gameData, displayAssets,
        controls, stage, openStarmap, openPlayerInfo, openMissionInfo,
        worldLayer, world) {
        const landedAt = runQuery(PlanetSpaceportQuery)
            .find(([, { id }]) => id === planetId);
        if (!landedAt) {
            return;
        }
        // The landing closes what was open over space — the map, mission
        // and player info, a hail channel, an offer — before the spaceport
        // takes the keyboard: left up, each stayed bound under it, and its
        // key refused to open it again on the planet (Matthew: landing
        // with the map open, by autopilot, left `m` dead there).
        closeFlightOverlays(world);
        const [planet, , existing] = landedAt;
        // The original draws NOTHING of space while the player is landed:
        // the spaceport sits on a black screen with only the status bar
        // beside it (every 1920x1080 capture, e.g.
        // spaceport/earth.png and the R8 wave-5 fullscreen set in
        // docs/reference_experiments.md). Our display world keeps
        // simulating — other ships fly on, the starfield scrolls — so its
        // layer is hidden for the visit and shown again at Leave. The UI
        // Stage (status bar, the spaceport itself) is a separate layer.
        setSpaceVisible(worldLayer, false);
        let spaceport = existing;
        if (!spaceport) {
            // First landing here this visit: build the stellar's spaceport
            // now (see SpaceportComponent's doc). Its own async build —
            // the stellar's data, its landing PICT and the venues' stock —
            // is what Spaceport.show waits for before its keys go live.
            spaceport = new Spaceport(displayAssets, gameData, planetId,
                controls, openStarmap, openPlayerInfo, openMissionInfo);
            stage.addChild(spaceport.container);
            planet.components.set(SpaceportComponent, spaceport);
        }
        // A landed set string's `Pxxx` plays on this world's UI channel.
        spaceport.setUiSoundPlayer(id => playUiSound(world, { id }));

        // Owned-but-not-aboard outfits for this landing: fighters still
        // in FLIGHT (a closure over the live EntityMap — one shot down
        // mid-visit stops counting) plus fighters that LANDED with the
        // player (the roster getter — one that touches down mid-visit
        // moves from the first count to the second, total unchanged).
        const getOutfit =
            (id: string) => gameData.data.Outfit.getCached(id);
        spaceport.setDeployedOutfitCounts(uuid === undefined ? undefined
            : mergeDeployedCounts(
                countDeployedFighters(entities, uuid, getOutfit),
                ...landedEscorts === undefined ? []
                    : [countLandedFighters(landedEscorts, uuid, getOutfit)]));

        // The same roster feeds the trade center's fleet cargo: escorts
        // that landed with the player and can carry cargo (shïp
        // InherentAI 1/2) trade out of their own holds — and, with the
        // live display world (the escorts still flying down), the bar's
        // escort cap.
        spaceport.setLandedEscorts(landedEscorts, uuid, entities);

        // The room's rules (core/room_rules.ts) reach the display world
        // like any synced entity; the outfitter reads `massTrick` off them
        // (a world no record reached runs the defaults).
        spaceport.setRoomRules(roomRulesOf(entities));

        // Publish the held ship so the status bar (out-of-world while docked)
        // keeps drawing its credits/fuel/cargo, and let the spaceport push
        // each venue's live working state through it per-transaction.
        // The swap hook rides along: a shipyard purchase replaces the held
        // hull mid-visit, and the client's own docked handle has to follow
        // it (see OpenSpaceportEvent's doc).
        const dockedShip = new DockedShip(ship, onShipSwap);
        // ...and the roster, so the bar's fleet-wide cargo readout can
        // see the escorts' holds while they are out of every world.
        dockedShip.landedEscorts = landedEscorts;
        dockedShip.playerUuid = uuid;
        dockedHolder.current = dockedShip;
        spaceport.setDockedShip(dockedShip);

        const centre = screenCentre({ x, y });
        spaceport.container.position.x = centre.x;
        spaceport.container.position.y = centre.y;
        (relaunchNotice === undefined ? spaceport.show(ship)
            : spaceport.showAfterFailedLaunch(ship, relaunchNotice))
            .then(newShip => emit(LeaveSpaceportEvent, newShip));
    }
});

const CloseSpaceportSystem = new System({
    name: 'CloseSpaceportSystem',
    events: [LeaveSpaceportEvent],
    args: [DockedShipResource, Optional(WorldLayer),
        SingletonComponent] as const,
    step(dockedHolder, worldLayer) {
        // Back in flight: the in-world PlayerShipSelector systems take over.
        dockedHolder.current = undefined;
        setSpaceVisible(worldLayer, true);
    }
});

/**
 * Shows or hides the flight view (the WorldLayer: starfield, stellars,
 * ships) behind the landed UI. Absent in a display world built without
 * the Display plugin (headless specs), where there is nothing to hide.
 */
function setSpaceVisible(worldLayer: PIXI.Container | undefined,
    visible: boolean) {
    if (worldLayer) {
        worldLayer.visible = visible;
    }
}

const SpaceportResizeSystem = new System({
    name: 'SpaceportResize',
    events: [ResizeEvent],
    args: [ResizeEvent, SpaceportComponent] as const,
    step(resize, spaceport) {
        const centre = screenCentre(resize);
        spaceport.container.position.x = centre.x;
        spaceport.container.position.y = centre.y;
    }
});

// Every dockable stellar with its parsed PlanetData; the ambient system
// picks the one the player is landed at.
const SpaceportAmbientQuery =
    new Query([SpaceportComponent, PlanetDataComponent] as const);

/** The shortest pause, start to start, between two plays of a landing
 * sound that does not loop (reference wave 56, #417: 72 gaps, 8.4-15.7 s). */
export const LANDING_SOUND_MIN_GAP_MS = 8000;
/** The longest such pause. */
export const LANDING_SOUND_MAX_GAP_MS = 16000;

/**
 * The pause before a non-looping landing sound plays again, counted from
 * the START of its last play. Uniform over 8-16 s: the measured gaps showed
 * no peak, but "uniform" is a GUESS (#417). Display only, so the draw is
 * an ordinary non-sim random number, never the simulation's stream.
 */
export function landingSoundGapMs(random: () => number = Math.random) {
    return LANDING_SOUND_MIN_GAP_MS
        + random() * (LANDING_SOUND_MAX_GAP_MS - LANDING_SOUND_MIN_GAP_MS);
}

/** What the ambient system remembers between frames. */
export interface SpaceportAmbientStateData {
    /** The snd last asked for (a loop, or the repeating one-shot), so it
     * can be stopped when it is no longer wanted. null: nothing. */
    currentId: string | null;
    /** Whether `currentId` is held as a loop (Flags2 0x0010). */
    looping: boolean;
    /** Display time (ms) the one-shot plays next; null while looping. */
    nextPlayAt: number | null;
}

/** The ambient system's state, and its random source (a display-only one,
 * overridable by specs). */
export const SpaceportAmbientState =
    new Resource<SpaceportAmbientStateData>('SpaceportAmbientState');
export const SpaceportAmbientRandom =
    new Resource<() => number>('SpaceportAmbientRandom');

/**
 * One frame of the landing sound: given what is wanted now (`desired`, or
 * null for silence) and the display time, updates `state` and returns the
 * UiSoundEvents to emit. Pure apart from `random`; exported for specs.
 */
export function stepSpaceportAmbient(state: SpaceportAmbientStateData,
    desired: { id: string, loop: boolean } | null, now: number,
    random: () => number = Math.random): SoundEventData[] {
    const out: SoundEventData[] = [];
    if (state.currentId && (state.currentId !== desired?.id
        || state.looping !== desired.loop)) {
        out.push({ id: state.currentId, stop: true });
        state.currentId = null;
        state.nextPlayAt = null;
    }
    if (!desired) {
        return out;
    }
    if (desired.loop) {
        out.push({ id: desired.id, loop: true });
        state.currentId = desired.id;
        state.looping = true;
        state.nextPlayAt = null;
        return out;
    }
    if (state.currentId !== desired.id || state.nextPlayAt === null) {
        // The touch-down (or back on the main screen): play at once.
        out.push({ id: desired.id });
        state.currentId = desired.id;
        state.looping = false;
        state.nextPlayAt = now + landingSoundGapMs(random);
    } else if (now >= state.nextPlayAt) {
        // Again, laid over the last play if that is still sounding.
        out.push({ id: desired.id });
        const next = state.nextPlayAt + landingSoundGapMs(random);
        // After a stall, count from now rather than replay a backlog.
        state.nextPlayAt = next > now ? next : now + landingSoundGapMs(random);
    }
    return out;
}

/**
 * Plays the landed stellar's ambient sound (spöb CustSndID -> PlanetData.
 * spaceportSound).
 *
 * A stellar flagged for it (Flags2 0x0010, "Play this stellar's sound in a
 * continuous loop") loops it for the whole visit, without a gap from the
 * touch-down to the Leave (reference "Message buoys, animated stellars and
 * looped landing sounds", #307, wave 55; GUESS: in the venues too, only
 * the main screen was recorded). Any other way out of the port hides or
 * destroys the spaceport, which ends the loop the same.
 *
 * Every other stellar plays it at the touch-down and then again a random
 * 8-16 s after each START (uniform: a GUESS), whatever the sound's length,
 * so a sound longer than the pause is laid over its own last play
 * (reference "The landing sound without spöb Flags2 0x0010: its gaps",
 * #417, wave 56). It is heard on the spaceport MAIN screen only: it is cut
 * inside any venue (outfitter/shipyard/trade/bar/BBS) or overlay and on
 * launch (the original was silent in the outfitter; the other venues were
 * not run). Back on the main screen it plays at once and the pauses start
 * again (UNMEASURED: the original's return from a venue was not timed).
 *
 * Client-local per-player: it plays on the UiSoundEvent channel, gated
 * purely by this client's own on-screen state, on the display clock, and
 * draws its pauses from a display-only random source (Math.random), never
 * the simulation's.
 */
export const SpaceportAmbientSystem = new System({
    name: 'SpaceportAmbientSound',
    args: [SpaceportAmbientState, SpaceportAmbientRandom, RunQuery,
        DisplayAssetDataResource, TimeResource, Emit,
        SingletonComponent] as const,
    step(state, random, runQuery, displayAssets, { time }, emit) {
        const active = runQuery(SpaceportAmbientQuery)
            .find(([spaceport, planet]) => planet.loopSpaceportSound
                ? spaceport.docked : spaceport.onMainScreen);
        const desiredId = active?.[1].spaceportSound ?? null;
        if (desiredId && desiredId !== state.currentId) {
            // Newly desired: warm the asset so the first play isn't silent
            // while it streams in (playSound reads getCached).
            displayAssets.data.Sound.get(desiredId).catch(() => { });
        }
        const desired = desiredId
            ? { id: desiredId, loop: Boolean(active?.[1].loopSpaceportSound) }
            : null;
        for (const event of stepSpaceportAmbient(state, desired, time,
            random)) {
            emit(UiSoundEvent, event);
        }
    },
    // #156 pin (shared: *): SpaceportPlugin registers after
    // MissionShipDonePlugin.
    after: [MissionShipDoneSystem],
});

export const SpaceportPlugin: Plugin = {
    name: 'SpaceportPlugin',
    build(world) {
        world.resources.set(SpaceportAmbientState,
            { currentId: null, looping: false, nextPlayAt: null });
        if (!world.resources.has(SpaceportAmbientRandom)) {
            world.resources.set(SpaceportAmbientRandom, Math.random);
        }
        // Created here if the status bar plugin hasn't already; both
        // set-if-absent so build order is moot.
        if (!world.resources.get(DockedShipResource)) {
            world.resources.set(DockedShipResource, {});
        }
        world.addSystem(OpenSpaceportSystem);
        world.addSystem(CloseSpaceportSystem);
        world.addSystem(SpaceportResizeSystem);
        world.addSystem(SpaceportAmbientSystem);
    },
    remove(world) {
        world.removeSystem(OpenSpaceportSystem);
        world.removeSystem(CloseSpaceportSystem);
        world.removeSystem(SpaceportResizeSystem);
        world.removeSystem(SpaceportAmbientSystem);
        world.resources.delete(SpaceportAmbientState);
        world.resources.delete(SpaceportAmbientRandom);
        // Every stellar the player landed at got a full Spaceport
        // (outfitter, shipyard, trade center, bar, mission board: a couple
        // of thousand PIXI.Text objects each). Text owns a canvas texture
        // registered in PIXI's global TextureCache, so dropping the
        // container is not enough: without destroy() every system the
        // player passes through leaks its planets' UI canvases (and, once
        // rendered, their GPU textures) for the rest of the session.
        // `children: true` without `texture` is deliberate: Text destroys
        // its own canvas texture regardless, while the Sprites' textures
        // (PICTs, cicns) are shared with the asset cache and stay.
        for (const [, entity] of world.entities) {
            const spaceport = entity.components.get(SpaceportComponent);
            if (spaceport) {
                // One still docked at gives the keyboard back first (see
                // Spaceport.dismiss); a spaceport left bound after its
                // world died would hold it for the rest of the session.
                spaceport.dismiss();
                spaceport.container.destroy({ children: true });
                entity.components.delete(SpaceportComponent);
            }
        }
    }
}
