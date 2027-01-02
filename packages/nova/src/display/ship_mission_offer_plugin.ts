import { Entities, GetWorld } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Plugin } from 'nova_ecs/plugin';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { PersData } from 'novadatainterface/pers_data';
import { statusQuoteLine } from '../spaceport/status_quote.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import {
    dayNumber, PlayerShipSelector, GameDateComponent, PlayerNamesComponent,
} from '../nova_plugin/player/index.js';
import {
    ControlsSubject, DisplayAssetDataResource, SimulationGameDataResource, GovtComponent,
    SystemIdResource, displayName,
} from '../nova_plugin/core/index.js';
import {
    makeDescTextContext, playerGender, ActiveRanksComponent, ControlBitsComponent,
} from '../nova_plugin/ncb/index.js';
import { DisabledComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import {
    loadLocalLaw, recordsSeenBy, shipDisposition,
} from '../nova_plugin/reputation/index.js';
import {
    AcceptedMission, ShipOfferSpentComponent, MissionOffer, buildAcceptedMissionShips,
    acceptLoadCargoPage, expandMissionText, offerAutoAccepts, offerTextBlank,
    RefusedMission,
} from '../nova_plugin/missions/index.js';
import { isAttackingPlayer } from '../nova_plugin/combat/index.js';
import { contrabandDetectedBy } from '../nova_plugin/npc/index.js';
import { SimulationTimeResource } from './simulation_time.js';
import { PersComponent } from '../nova_plugin/spawn/index.js';
import {
    offerRollsForSystem, offerSubstitutions,
} from '../spaceport/mission_offers.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import {
    OfferPopup, offerButtons, POPUP_OKAY,
} from '../spaceport/offer_popup.js';
import { playerIdentitySubs } from '../spaceport/player_identity.js';
import {
    buildInFlightStartedShips, buildShipMissionAccept, buildShipMissionOffer, buildShipMissionRefusal,
} from '../spaceport/ship_mission_accept.js';
import {
    ShipOfferGates, shipOfferConsequence, ShipOfferTrigger,
    shipOfferTrigger, showsHailQuote,
} from '../spaceport/ship_mission_offer.js';
import {
    keepCentred, ScreenSize, stopCentring,
} from './screen_size_plugin.js';
import { flightOverlays, landedIn } from './flight_overlays.js';
import { Stage } from './stage_resource.js';
import { showStatusMessage } from './status_message_plugin.js';
import { presentSetStringRequests } from './set_string_display.js';
import { ProjectileSpinSystem } from "./projectile_spin_plugin.js";
import { SweepPlanetCornersSystem } from "./planet_corners_plugin.js";

/**
 * ============================================================================
 * Missions offered BY A SHIP, on screen (mïsn AvailLoc 2, përs LinkMission)
 * ============================================================================
 *
 * The Bible's AvailLoc 2 is "Offered from ship (must set up associated përs
 * resource as well)", and përs Flags 0x0200 decides which of two things the
 * player does to hear it: HAIL the ship (the default) or BOARD it. This
 * module is the on-screen half of both — one shared popup, one shared
 * presentation path — with hail_dialog_plugin and boarding_plugin as its
 * two triggers.
 *
 * WHAT THE PLAYER SEES. Matthew's ruling for the hail case: the mission is
 * "accepted by hailing the ship, which pops up a mission dialog box instead
 * of the normal hailing box". So a përs with an offer on the table never
 * opens the comm dialog at all — the mission offer takes its place, on the
 * same offer frame (PICT 8521-3) the spaceport boards use, with the mïsn's
 * own Accept/Refuse labels and its offer dësc picture. When no offer
 * applies, the comm dialog opens exactly as before.
 *
 * The boarding case shows the offer INSTEAD OF the plunder dialog, and the
 * boarding ends with it (Matthew's ruling; see boardingDialogPhase). mïsn
 * 134's offer text opens "You match velocities with the derelict ship and
 * dock with it. Passing through the airlock you are surprised to encounter
 * the surviving crew..." — it IS the boarding, whole, and a plunder screen
 * either side of it reads as nonsense. An ACCEPTED board offer spends
 * the hulk's board: a later board is refused ("You can't board this
 * ship.", measured 3 of 3, Matthew's ruling 2026-11-28). A DECLINED one
 * hands the plunder back, so a later board offers again (unmeasured: the
 * original's decline was never tried).
 *
 * HOW IT REACHES THE SIMULATION. Not directly, ever. Accept resolves the
 * whole acceptance against a DETACHED COPY of the player's state
 * (spaceport/ship_mission_accept.ts), builds the mission's special ships,
 * and emits AcceptShipMissionEvent; browser.ts encodes the ships and hands
 * the pair to bridge.acceptMission, which is the deterministic input record
 * every peer replays (nova_plugin/missions/mission_accept.ts). Nothing here mutates
 * the display world's mirror of the player.
 *
 * REFUSING RUNS OnRefuse, through an input record of its own. No stock
 * AvailLoc 2 mission has a non-empty OnRefuse (all 13 are empty), so in
 * stock content a refusal still does nothing at all — but plug-in arpia's
 * mïsn 1112 swaps its buttons, and its OnRefuse is the accept: it aborts
 * the previous mission, moves the player to another system in a new ship
 * and starts the next one. The refusal is resolved against a detached
 * copy exactly like an accept (buildShipMissionRefusal) and travels as
 * RefuseShipMissionEvent -> bridge.refuseMission. The original re-offers a
 * refused mission on the next hail, and so does this: a refusal leaves the
 * offer on the table. ACCEPTING takes it — the sim marks the hull with
 * ShipOfferSpentComponent — so one offer is taken at most once.
 */

/**
 * An accepted ship-offered mission, on its way to the simulation bridge.
 * The ships are raw entities; browser.ts encodes them into `record.ships`
 * with the bridge's serializer (the display world has no serializer of
 * its own) and dispatches the single record.
 */
export const AcceptShipMissionEvent = new EcsEvent<{
    record: AcceptedMission,
    ships: Entity[],
    /** The ShipStart 1 ships of missions the OnAccept's `Sxxx` started,
     * encoded into `record.startedMissionShips` (#303). */
    startedShips?: Entity[],
}>('AcceptShipMissionEvent');

/**
 * A refused ship-offered mission whose OnRefuse did something, on its way
 * to the simulation bridge (game_session.ts -> bridge.refuseMission).
 */
export const RefuseShipMissionEvent = new EcsEvent<{
    record: RefusedMission,
}>('RefuseShipMissionEvent');

/** The popup every ship offer is shown on, built once per display world. */
export const ShipOfferPopupResource =
    new Resource<OfferPopup>('ShipOfferPopup');

function getPlayerShip(world: World) {
    for (const [uuid, entity] of world.entities) {
        if (entity.components.has(PlayerShipSelector)) {
            return { uuid, entity };
        }
    }
    return undefined;
}

/**
 * The four encounter conditions the përs QUOTE bits test (ShipOfferGates),
 * read off the same synced components the hail dialog and the target
 * corners read, so nothing on screen can disagree about whether a person
 * is adrift or shooting at you.
 *
 *  disabled        DisabledComponent — the derelicts, and any hulk.
 *  attackingPlayer the ship is attacking the player — hostility.ts's
 *                  isAttackingPlayer (tier 3 of the one hostility rule: the
 *                  attack posture, another player's escort engaging, or a
 *                  recent aggressor inside the aggression window).
 *  holdsGrudge     APPROXIMATED by attackingPlayer. përs Flags 0x0001 ("will
 *                  hold a grudge if attacked, and will subsequently attack
 *                  the player wherever the twain shall meet") is carried in
 *                  PersData but not applied to the spawned ship
 *                  (pers_plugin's documented gaps), so there is no durable
 *                  grudge to read. A person currently attacking you is the
 *                  closest true statement the engine can make; six stock
 *                  përs use 0x0004 and all six also use 0x0010, so in stock
 *                  content the two gates coincide anyway.
 *  likesPlayer     the ship's government is not hostile to the player —
 *                  shipDisposition's 'friendly' OR 'neutral'. Not 'friendly'
 *                  alone: that means the govts are ALLIED, which for the
 *                  Civvies (gövt 157, who fly every Refuel Trader and every
 *                  Escort Merchant) is nobody, and would silence 141 of the
 *                  stock hail quotes permanently.
 */
export async function shipOfferGates(world: World, target: Entity,
    gameData: SimulationGameDataInterface): Promise<ShipOfferGates> {
    const player = getPlayerShip(world);
    const govtId = target.components.get(GovtComponent)?.id;
    const govt = govtId
        ? await gameData.data.Govt.get(govtId).catch(() => undefined)
        : undefined;
    const playerGovtId = player?.entity.components.get(GovtComponent)?.id;
    const playerGovt = playerGovtId
        ? await gameData.data.Govt.get(playerGovtId).catch(() => undefined)
        : undefined;
    // A criminal record counts by the law of THIS system (reference A14,
    // ruling #376), as in every other hostility verdict.
    const law = await loadLocalLaw(gameData,
        world.resources.get(SystemIdResource));
    // Tier 3 of the one hostility rule (hostility.ts's isAttackingPlayer),
    // not a narrower NPC-posture copy of it: recent aggression and another
    // player's escort engaging count too. Judged on the MIRRORED SIM CLOCK,
    // which the aggression record is stamped in.
    // (Entity.uuid is the world key: EntityMap.set assigns it.)
    const attackingPlayer = player !== undefined
        && isAttackingPlayer(target.uuid, target, player.uuid, player.entity,
            world.resources.get(SimulationTimeResource)?.time ?? 0);
    return {
        disabled: target.components.has(DisabledComponent),
        attackingPlayer,
        holdsGrudge: attackingPlayer,
        likesPlayer: shipDisposition(govt, playerGovt,
            recordsSeenBy(govt, player?.entity, law, gameData), law, undefined,
            contrabandDetectedBy(player?.entity)) !== 'hostile',
    };
}

/**
 * One of the offer's dëscs, expanded with the same substitution table
 * the spaceport boards build (offerSubstitutions + playerIdentitySubs +
 * the dësc conditional context) plus the wildcard only a ship offer has:
 * <OSN>, "the offering ship name".
 *
 * Read straight off the player's synced components rather than through a
 * MissionSession: nothing is being mutated, and a session would be a
 * second, divergent source for the same three values.
 */
async function expandOfferText(world: World, universe: MissionUniverse,
    offer: MissionOffer, persName: string, text: string,
    extra: {
        active?: Parameters<typeof offerSubstitutions>[4],
        payment?: number,
        specialShipName?: string,
    } = {}): Promise<string> {
    const entity = getPlayerShip(world)?.entity;
    const bits = entity?.components.get(ControlBitsComponent) ?? new Set();
    const date = entity?.components.get(GameDateComponent);
    const identity = await playerIdentitySubs(universe,
        entity?.components.get(ShipComponent)?.id, undefined,
        entity?.components.get(ActiveRanksComponent),
        entity?.components.get(PlayerNamesComponent));
    return expandMissionText(text, {
        ...offerSubstitutions(universe,
            date ? dayNumber(date) : 0, offer, bits, extra.active),
        ...identity,
        offeringShipName: persName,
        ...(extra.payment !== undefined ? { payment: extra.payment } : {}),
        ...(extra.specialShipName !== undefined
            ? { specialShipName: extra.specialShipName } : {}),
    }, makeDescTextContext(bits, playerGender()));
}

/** `Qxxx`'s message line: spaceport/status_quote.ts (shared with the
 * landed departure). Re-exported for this module's callers. */
export { statusQuoteLine };

/**
 * What presenting a ship's offer came to: `false` when no offer was made
 * (so a caller can test it for truth), 'accepted' when the accept record
 * was sent, 'declined' when the offer was refused, withdrawn by a landing,
 * or its accept refused locally (the offer then stays the ship's).
 */
export type ShipOfferResult = false | 'accepted' | 'declined';

/**
 * Shows `target`'s LinkMission offer if it has one for this player right
 * now, and says what came of it (ShipOfferResult). Both triggers call
 * this; the hail plugin uses the answer to decide whether to open the
 * comm dialog instead, and the boarding plugin to decide whether to hold
 * the plunder dialog back and how to end the session (an ACCEPTED board
 * offer spends the hulk's board: see BoardingUi).
 *
 * Resolves only when the player has finished with the popup, so a caller
 * that awaits it knows the screen is clear.
 */
export async function presentShipOffer(world: World, targetUuid: string,
    trigger: ShipOfferTrigger): Promise<ShipOfferResult> {
    const popup = world.resources.get(ShipOfferPopupResource);
    const gameData = world.resources.get(SimulationGameDataResource);
    const player = getPlayerShip(world);
    const target = world.entities.get(targetUuid);
    if (!popup || !gameData || !player || !target) {
        return false;
    }
    // A hull whose offer has already been taken never offers again: the
    // simulation marks it on the accept, and the marker is synced here.
    if (target.components.has(ShipOfferSpentComponent)) {
        return false;
    }
    const persComponent = target.components.get(PersComponent);
    if (!persComponent) {
        return false;
    }
    let pers: PersData;
    try {
        pers = await gameData.data.Pers.get(persComponent.id);
    } catch {
        return false;
    }
    const universe = MissionUniverse.shared(gameData);
    // The system both the player and the offering ship are in: the
    // mission context borrows a stellar from it, and the mission's own
    // ships are then spawned into it (see buildShipMissionOffer).
    const systemId = world.resources.get(SystemIdResource);
    // The visit's AvailRandom rolls (mission_offers.ts OfferRolls), shared
    // with the HailQuote advertisement below, so a person who said "hail
    // me" makes the offer when hailed.
    const offer = await buildShipMissionOffer(player.entity, pers, trigger,
        gameData, universe,
        { systemId, rolls: offerRollsForSystem(systemId) });
    if (!offer) {
        return false;
    }
    if (offerAutoAccepts(offer.data)) {
        // A LinkMission with NO offer text that cannot be refused is taken
        // on unasked (#319), the rule every offer site follows
        // (offerAutoAccepts): straight to the accept a click would run,
        // ships, briefing and all. No përs in the stock data or the
        // installed plug-ins links one today.
        return await acceptShipOffer(world, player, target, targetUuid, pers,
            offer, gameData, universe, popup, systemId)
            ? 'accepted' : 'declined';
    }
    // A refusable one with no text is asked in an EMPTY dialog, as the
    // spaceport asks it (R14, wave 40; GUESS that a ship's offer does the
    // same: the run was a landing).
    const blank = offerTextBlank(offer.data);
    const text = blank ? '' : await expandOfferText(world, universe, offer,
        persComponent.name || pers.name, offer.data.offerText);
    if (!blank && !text.trim()) {
        // "Invisible missions still get their offer text unless it is
        // empty": mïsn Flags 0x0400 (invisible) hides a mission from the
        // player-info list, not from its own offer — mïsn 133 and the
        // four Refuel Traders are all invisible and all have offer text.
        // Authored text that EXPANDS to nothing for this player (a dësc
        // of conditionals) has nothing to show, so that offer is not made.
        return false;
    }

    // mïsn Flags 0x0004 cantRefuse — the same rule presentOffers applies
    // on the spaceport boards: no Refuse button at all (offerButtons).
    const choice = await popup.show(text, offerButtons(offer),
        { pict: offer.data.offerPict, style: 'offer' });
    if (choice === 'withdrawn') {
        // The player landed with the offer up (display/flight_overlays.ts):
        // neither accepted nor refused, so the offer is still the ship's.
        return 'declined';
    }
    if (choice !== 'accept') {
        // See the module note: OnRefuse runs, the offer stays on the table.
        await refuseShipOffer(world, player, targetUuid, offer, gameData,
            universe, popup, pers, systemId);
        return 'declined';
    }
    return await acceptShipOffer(world, player, target, targetUuid, pers,
        offer, gameData, universe, popup, systemId)
        ? 'accepted' : 'declined';
}

/**
 * The refuse half: OnRefuse resolved against a detached copy, dispatched
 * when it did anything, and whatever it gave the player to read shown —
 * the same shape as the accept half below, minus the ships.
 */
async function refuseShipOffer(world: World,
    player: { uuid: string, entity: Entity }, targetUuid: string,
    offer: MissionOffer, gameData: SimulationGameDataInterface,
    universe: MissionUniverse, popup: OfferPopup, pers: PersData,
    systemId: string | undefined): Promise<void> {
    let refusal;
    try {
        refusal = await buildShipMissionRefusal(player.entity, offer,
            gameData, universe, {
                offeredBy: targetUuid, systemId,
                displayAssets: world.resources.get(DisplayAssetDataResource),
            });
    } catch (e) {
        console.warn('Failed to refuse a ship-offered mission:', e);
        return;
    }
    if (!refusal) {
        return;
    }
    // Sent only when the OnRefuse changed something: a lone `Qxxx`
    // (arpia's mïsn 1102-1104) is the owner's status line and nothing more.
    const { missionId: _id, offeredBy: _by, ...effects } = refusal.record;
    if (Object.keys(effects).length > 0) {
        world.emit(RefuseShipMissionEvent, { record: refusal.record });
    }
    // Its `Qxxx` lines and `Pxxx` sounds, expanded as the accept's are.
    await presentSetStringRequests(world, refusal.requests, player.entity,
        line => expandOfferText(world, universe, offer,
            displayName(pers.name), line, {}));
    for (const event of refusal.events) {
        if (!event.text?.trim()) {
            continue;
        }
        const text = await expandOfferText(world, universe, offer,
            displayName(pers.name), event.text, {
            payment: event.payment,
            specialShipName: event.specialShipName,
        });
        await popup.show(text, { accept: POPUP_OKAY },
            { pict: offer.data.briefPict, style: 'briefing' });
    }
}

/** The accept half: resolve, build the ships, dispatch, show the brief.
 * Resolves whether the accept record was sent. */
async function acceptShipOffer(world: World,
    player: { uuid: string, entity: Entity }, target: Entity,
    targetUuid: string, pers: PersData, offer: MissionOffer,
    gameData: SimulationGameDataInterface, universe: MissionUniverse,
    popup: OfferPopup, systemId: string | undefined): Promise<boolean> {
    const consequence = shipOfferConsequence(pers);
    const accept = await buildShipMissionAccept(player.entity, offer,
        gameData, universe, {
        offeredBy: targetUuid, systemId,
        displayAssets: world.resources.get(DisplayAssetDataResource),
        // 'stay' is the absence of the field, so only the two verbs the
        // sim knows how to carry out are sent.
        ...(consequence === 'stay' ? {} : { offeredByFate: consequence }),
    });
    if (!accept) {
        // acceptOffer refused it (a full hold, the 16-mission cap): say
        // so on the popup rather than swallowing the press, the same way
        // presentOffers does on the boards.
        await popup.show('You cannot take on this mission right now.',
            { accept: POPUP_OKAY });
        return false;
    }

    // The mission's own ships, spawned into the system the player is
    // already flying in, riding the SAME record as the mission (see
    // AcceptedMissionType.ships). This is where the Derelict Decoy's
    // four pirates come from, and where the Refuel Trader's rescue hulk
    // takes the trader's place.
    let ships: Entity[] = [];
    if (systemId) {
        const movement = target.components.get(MovementStateComponent);
        const replace = consequence === 'replace' && movement
            ? {
                position: movement.position,
                rotation: movement.rotation,
                velocity: movement.velocity,
                // Bible, përs Flags 0x0040: "if the mission's SpecialShip
                // düde type contains the përs ship's ship type in it, the
                // SpecialShip that's created will be of the same type as
                // the përs ship, regardless of the probabilities in the
                // düde resource."
                preferShipId: target.components.get(ShipComponent)?.id,
            }
            : undefined;
        try {
            ships = await buildAcceptedMissionShips(offer.data.id,
                accept.shipSource, player.uuid, systemId, gameData,
                universe, {
                    replace,
                    // The bits after OnAccept, as the per-system sweep
                    // reads them off the player entity: stellar refs
                    // resolve to the VISIBLE copy of a stacked duplicate
                    // system (mission_universe.ts systemIdOfPlanet), and
                    // the düde draws honour shïp AppearOn (#140).
                    bits: accept.bits,
                });
        } catch (e) {
            console.warn('Failed to build ship-offered mission ships:', e);
        }
    }

    // The OnAccept's own `Sxxx` starts send their jump-in ships now too
    // (#303, wave 56: on screen 11 s after the Yes).
    let startedShips: Entity[] = [];
    try {
        startedShips = await buildInFlightStartedShips(accept.record,
            player.uuid, systemId, gameData, universe,
            player.entity.components.get(ControlBitsComponent) ?? new Set());
    } catch (e) {
        console.warn('Failed to build the ships of missions an in-flight '
            + 'OnAccept started:', e);
    }

    world.emit(AcceptShipMissionEvent,
        { record: accept.record, ships, startedShips });

    // The OnAccept's Qxxx messages on the status line (no stellar to
    // leave in flight): the stock Refuel Trader's "<OSN>: Ready for
    // docking, <PSN>." (reference "The Refuel Trader rescue", 2026-11-27).
    // Its Pxxx sounds with them (arpia's mïsn 1082 OnAccept `P5002`).
    await presentSetStringRequests(world, accept.requests, player.entity,
        line => expandOfferText(world, universe, offer, pers.name, line,
            { active: accept.active }));

    // The briefing (or, for an immediate auto-abort, its notice). Every
    // stock AvailLoc 2 mission has an EMPTY BriefText, so in stock
    // content nothing follows the offer — but a plug-in's would.
    for (const event of accept.events) {
        if (!event.text?.trim()) {
            continue;
        }
        const brief = await expandOfferText(world, universe, offer,
            displayName(pers.name), event.text, {
            active: accept.active,
            payment: event.payment,
            specialShipName: event.specialShipName,
        });
        await popup.show(brief, { accept: POPUP_OKAY },
            { pict: offer.data.briefPict, style: 'briefing' });
    }
    // Then the load-cargo text, for cargo that came aboard at the accept
    // (acceptPages: arpia:1025 and :1026, AvailLoc 2, write theirs as the
    // briefing's next page).
    const load = acceptLoadCargoPage(offer.data, accept.active !== undefined);
    if (load) {
        const text = await expandOfferText(world, universe, offer,
            displayName(pers.name), load.text,
            { active: accept.active });
        if (text.trim()) {
            await popup.show(text, { accept: POPUP_OKAY },
                { pict: load.pict, style: 'briefing' });
        }
    }
    return true;
}

/**
 * ============================================================================
 * The HailQuote advertisement (përs HailQuote, STR# 7101)
 * ============================================================================
 *
 * "HailQuote: Index number of an entry in STR# resource 7101, to be
 * displayed at the bottom of the game screen (i.e. over the radio)" (EVN
 * Bible, përs). So it is the bottom-left status line — the same line the
 * arrival date and the blocked-landing messages use — and not a dialog:
 * it is the person calling out to everyone in the system, which is how
 * you learn a Refuel Trader needs help before you have targeted anything.
 *
 * WHEN IT FIRES. Once per person per system visit, as soon as that
 * person's gate conditions are true (showsHailQuote). Not necessarily on
 * arrival: six stock përs use 0x0010, "only show HailQuote when ship
 * BEGINS to attack the player", which is a transition, so the conditions
 * are re-checked every frame until the quote is either said or ruled out.
 *
 * DISPLAY-ONLY, and it must be: the status line is local feedback, the
 * përs data is not reachable from the simulation, and one player's radio
 * traffic is not another's. Nothing here writes sim state.
 *
 * 0x0080 ("only show quote once") IS HONOURED WITHIN A SYSTEM VISIT, not
 * across the pilot's career. The display world is rebuilt on every system
 * transit, so `said` resets with it; a career-long record would need
 * per-player përs state on the save, which is the same gap pers_plugin
 * already documents for killed people ("a killed person can reappear on
 * the next eligible spawn draw"). Since at most one instance of a person
 * lives in a system at a time, within a visit the bit changes nothing —
 * it is the repeat encounters it is meant to quiet, and those are the
 * ones that wait on that persisted state.
 */
interface HailQuoteState {
    /** përs ids whose quote has been said (or ruled out) this world. */
    said: Set<string>;
    /** përs ids with an async lookup in flight. */
    resolving: Set<string>;
    /** Fetched përs records; null for one that failed to load. */
    pers: Map<string, PersData | null>;
    /** Whether each përs's LinkMission is offerable (përs Flags 0x0400).
     * Only populated for the përs that actually set that bit. */
    missionAvailable: Map<string, boolean>;
}
/** (Exported for its spec.) */
export const HailQuoteStateResource =
    new Resource<HailQuoteState>('PersHailQuoteState');

/**
 * Evaluates one përs's quote against the CURRENT world and says it if it
 * is due. Returns nothing; every side effect is the status line or the
 * caches. Split out of the system so a spec can drive it directly.
 *
 * ONE EVALUATION IN FLIGHT PER PERSON, held by `resolving` across the
 * WHOLE body rather than around each lookup. The system re-checks every
 * unsaid person every frame — it has to, because 0x0010 ("only show
 * HailQuote when ship BEGINS to attack the player") is a transition and
 * not a spawn-time fact — and without the guard a person whose gates
 * never come true would stack up a fresh chain of awaits every frame for
 * as long as they are in the system.
 */
async function considerHailQuote(world: World, state: HailQuoteState,
    gameData: SimulationGameDataInterface, target: Entity,
    persId: string, persName: string): Promise<void> {
    if (state.said.has(persId) || state.resolving.has(persId)) {
        return;
    }
    state.resolving.add(persId);
    try {
        await sayHailQuote(world, state, gameData, target, persId, persName);
    } finally {
        state.resolving.delete(persId);
    }
}

async function sayHailQuote(world: World, state: HailQuoteState,
    gameData: SimulationGameDataInterface, target: Entity,
    persId: string, persName: string): Promise<void> {
    let pers = state.pers.get(persId);
    if (pers === undefined) {
        try {
            pers = await gameData.data.Pers.get(persId);
            state.pers.set(persId, pers);
        } catch {
            state.pers.set(persId, null);
            state.said.add(persId);
            return;
        }
    }
    if (!pers || !pers.hailQuote.trim()) {
        // Nothing to say, ever: stop re-checking this person.
        state.said.add(persId);
        return;
    }

    const gates = await shipOfferGates(world, target, gameData);
    // 0x0400 needs the mission's availability, which is a full offer
    // resolution. Done once per person and cached, against the SYSTEM
    // VISIT's AvailRandom roll (mission_offers.ts OfferRolls): the very
    // roll the hail then reads (presentShipOffer). It used to force the
    // roll to pass while the hail rolled afresh, so a person whose mission
    // failed its roll (mïsn 135-139: AvailRandom 30) said "hail me if
    // you're interested" and then answered the hail with the plain comm
    // dialog: Matthew's 2026-11-28 "Deep Rover" (përs 188) report.
    let missionAvailable = true;
    if (pers.flags.hailOnlyWhenMissionAvailable) {
        const cached = state.missionAvailable.get(persId);
        if (cached === undefined) {
            const player = getPlayerShip(world);
            const trigger = shipOfferTrigger(pers);
            const systemId = world.resources.get(SystemIdResource);
            if (!player || !trigger) {
                state.said.add(persId);
                return;
            }
            try {
                const offer = await buildShipMissionOffer(player.entity,
                    pers, trigger, gameData,
                    MissionUniverse.shared(gameData), {
                    systemId,
                    rolls: offerRollsForSystem(systemId),
                });
                missionAvailable = offer !== null;
                state.missionAvailable.set(persId, missionAvailable);
            } catch {
                state.missionAvailable.set(persId, false);
                missionAvailable = false;
            }
        } else {
            missionAvailable = cached;
        }
    }

    if (!showsHailQuote(pers, {
        ...gates, missionAvailable,
        // Per-person, and this is the first time it is being said.
        alreadyShown: false,
    })) {
        // The gates may become true later (0x0010 is a transition); leave
        // this person unmarked so the next frame re-checks them.
        return;
    }
    state.said.add(persId);
    const universe = MissionUniverse.shared(gameData);
    const player = getPlayerShip(world)?.entity;
    const identity = await playerIdentitySubs(universe,
        player?.components.get(ShipComponent)?.id, undefined, undefined,
        player?.components.get(PlayerNamesComponent));
    showStatusMessage(world, expandMissionText(pers.hailQuote, {
        ...identity,
        // Every stock quote opens with <OSN> — see mission_text.ts.
        offeringShipName: persName || displayName(pers.name),
    }));
}

/**
 * Sweeps the system's përs for quotes that are due. Runs on the local
 * player's entity (PlayerShipSelector), so a peer's client never says
 * another player's radio traffic, and sorted by uuid so several people
 * announcing themselves on the same frame do so in a stable order.
 */
export const PersHailQuoteSystem = new System({
    name: 'PersHailQuoteSystem',
    args: [HailQuoteStateResource, SimulationGameDataResource, Entities,
        PlayerShipSelector, GetWorld] as const,
    step(state, gameData, entities, _player, world) {
        const candidates: [string, Entity, string, string][] = [];
        // (forEach makes no pair of each entity in every frame.)
        entities.forEach((entity, uuid) => {
            const pers = entity.components.get(PersComponent);
            if (pers && !state.said.has(pers.id)
                && !state.resolving.has(pers.id)) {
                candidates.push([uuid, entity, pers.id, pers.name]);
            }
        });
        candidates.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
        for (const [, entity, persId, persName] of candidates) {
            void considerHailQuote(world, state, gameData, entity,
                persId, persName).catch(e => {
                    console.warn('Hail quote evaluation failed:', e);
                });
        }
    },
    // #156 pin (shared: *): ShipMissionOfferPlugin registers after
    // ProjectileSpinPlugin.
    after: [ProjectileSpinSystem, SweepPlanetCornersSystem],
});

export const ShipMissionOfferPlugin: Plugin = {
    name: 'ShipMissionOfferPlugin',
    build(world) {
        const displayAssets = world.resources.get(DisplayAssetDataResource);
        const controls = world.resources.get(ControlsSubject);
        const stage = world.resources.get(Stage);
        const screenSize = world.resources.get(ScreenSize);
        if (!displayAssets || !controls || !stage || !screenSize) {
            throw new Error(
                'ShipMissionOfferPlugin missing a required resource');
        }
        const popup = new OfferPopup(displayAssets, controls);
        popup.container.name = 'ShipOfferPopup';
        // Centred on the live UI size and on every resize, not once here:
        // at build ScreenSize still holds the CSS-pixel seed (see
        // CentredUiResource), which put the popup bottom-right under any
        // UI scale above 1.
        keepCentred(world, popup.container);
        stage.addChild(popup.container);
        world.resources.set(ShipOfferPopupResource, popup);
        // Docking withdraws it, unanswered (display/flight_overlays.ts),
        // and so does an open that only gets there once the player has
        // landed.
        popup.withdrawnWhen = () => landedIn(world);
        flightOverlays(world).register('ship offer', () => popup.withdraw());

        world.resources.set(HailQuoteStateResource, {
            said: new Set(), resolving: new Set(),
            pers: new Map(), missionAvailable: new Map(),
        });
        world.addSystem(PersHailQuoteSystem);
    },
    remove(world) {
        flightOverlays(world).unregister('ship offer');
        world.removeSystem(PersHailQuoteSystem);
        // Destroyed, not just detached: the popup is per-world, and its
        // Text canvases leaked with every system transit (review #40).
        const popup = world.resources.get(ShipOfferPopupResource);
        if (popup) {
            stopCentring(world, popup.container);
            popup.destroy();
        }
        world.resources.delete(ShipOfferPopupResource);
        world.resources.delete(HailQuoteStateResource);
    },
};
