import { isLeft } from "fp-ts/lib/Either.js";
import * as t from 'io-ts';
import { formatIoTsErrors } from "nova_ecs/plugins/serializer_plugin";
import { WireWorldSnapshot, WireWorldSnapshotType } from "nova_ecs/plugins/snapshot_plugin";
import { warnThrottled } from "../common/log_throttle.js";
import { InputRecord, InputRecordType, WireTick } from "./simulation_input.js";

export { InputRecord } from "./simulation_input.js";

/** A wire snapshot of the room's state at a tick: the starting point
 * for reconstruction, in place of replaying from genesis. */
export interface ArchiveBaseline {
    tick: number;
    snapshot: WireWorldSnapshot;
}

/**
 * Peers hash their world every this many ticks for desync detection.
 * The server's archive sim hashes the same ticks, so it can vote.
 */
export const STATE_HASH_INTERVAL = 60;

/**
 * Bumped whenever the rollback protocol or the simulation's
 * determinism-relevant behavior changes. A peer joining with a
 * different version (or none — a build predating versioning, e.g. a
 * browser serving a stale cached bundle against a new server) WILL
 * desync no matter how healthy the netcode is; the relay logs the
 * mismatch and incident records carry every reporter's version, so
 * "stale client build" stops masquerading as a netcode mystery.
 *
 * NOT the same thing as the BUILD version, and not the enforcement
 * point. This is a hand-maintained number describing the wire protocol,
 * and it is only read after a peer has already joined. The stale-cached-
 * bundle case it describes is now caught earlier and automatically, by
 * the build-version handshake in src/common/version_handshake.ts: the
 * server refuses any client whose build stamp differs from its own, so
 * such a client never reaches this code. Keep bumping this when the
 * protocol changes -- it remains the label on incident records -- but
 * rely on the handshake, not on this, to keep builds from mixing.
 */
// 3: escortAction input (release / sell / upgrade an escort).
// 4: escortAction's sell/upgrade became DEFERRED — the immediate
//    'sellEscort' / 'upgradeEscort' kinds were replaced by the queue
//    toggles 'queueSale' / 'cancelSale' / 'queueUpgrade' / 'cancelUpgrade'
//    (nova_plugin/escorts/escort_action.ts), and PlayerEscort gained the
//    pendingUpgrade / pendingSale fields the toggles write.
// 5: the trust model (the "Trust model" section below). Validation,
//    membership, server-only acceptance and sim-side AUTHORISATION of
//    entity-level inputs. The last is determinism-relevant — a v4 peer
//    applies a forged removeEntity that a v5 peer drops — hence the
//    bump; the wire SHAPES are unchanged.
//    Also under 5, no further bump (both composed with it in the same
//    wave, and both are additive on the shapes the strict codecs accept):
//    - acceptMission's `accepted` gained the OPTIONAL missionsStarted /
//      missionsEnded / recordsDelta fields (nova_plugin/missions/mission_accept.ts;
//      an older record simply carries none of them), and
//    - wire snapshots carry the `$negzero` / `$nonfinite` sentinels
//      (nova_ecs snapshot_plugin toJsonSafe) so a joiner restores the
//      exact -0 / NaN bits the room holds, which hashWorld now
//      distinguishes from +0 / finite — a desync report between peers
//      that differ only there is real, not a hash artifact.
// 6: collision geometry (ruling #207): sprite frames with fewer than four
//    opaque pixels get a real convex hull (a point, a segment or a
//    counterclockwise triangle) instead of the sorted pixel list; the
//    hashed hulls of 81 stock frames changed (novaparse
//    sprite_sheet_multi_parse's makeConvexHull; the stock digest in
//    sprite_sheet_stock_identity_test was rebaselined). Also under 6, no
//    further bump: BoardingState's `capture` lost the 'refused' literal
//    (#250), a value only ever carried inside a session.
// 7: the wire is Avro BINARY (wire_codec.ts, avro_binary.ts): every
//    socket frame is the derived schema's encoding of the typed
//    envelope (wire_schemas.ts WireMessageType), never JSON text — a
//    text frame is refused with close code 1003. joinRequest gained the
//    OPTIONAL `schema` (the wire schema's CRC-64-AVRO fingerprint; a
//    relay answers a mismatch with the new `joinRefused` kind). And the
//    seven game-data components (ShipData, PlanetData, ProjectileData,
//    BeamData, ExplosionData, AnimationComponent — as references to the
//    peer's own game data — and BeamState, as its real shape) changed
//    their ENCODED form (nova_plugin/core/game_data_ref.ts), which every
//    input record, baseline and state hash carries.
//    Also under 7, no further bump: acceptMission's `mission`,
//    `missionsStarted[][1]` and `ships[].entity` are TYPED on the Avro
//    wire (#269: EncodedActiveMissionType / EncodedEntity in
//    nova_plugin/missions/mission_accept.ts). They are the encoded forms
//    the record already carried, so the JSON form — what room archives,
//    desync dumps and older records hold — is unchanged, and the codec
//    now refuses only what applyAcceptMission's own decode dropped. The
//    derived schema, and with it the joinRequest fingerprint the relay
//    compares, changes; that gate is what keeps the two layouts apart.
//    Also under 7, no further bump: the component lists of a wire
//    snapshot (catchUp baselines, desync dumps) and of an addEntity
//    record are typed by the world-independent registry (#268,
//    wire_snapshot_components.ts) — a change to the SCHEMA, which the
//    fingerprint gate above identifies and refuses across builds on
//    its own; the message kinds, the persisted forms (room archives,
//    desync dumps on disk) and the encoded component forms are
//    unchanged. Since 7, every component codec is part of the schema,
//    so the fingerprint — not this number — is the wire format's
//    identity; this number moves for semantic protocol changes.
//    Also under 7, no further bump: ExplosionData left the registry
//    (ruling #272 — explosions are display-only sound and graphics; no
//    simulation entity ever carried the component, so no record,
//    baseline, dump or archive ever held one) and the AnimationRef
//    owner enum lost `explosion` with it. A schema change the
//    fingerprint gate identifies; no message kind, persisted form or
//    encoded component form is affected.
//    Also under 7, no further bump (maintainer's standing ruling for
//    schema-only changes): the `refundFighter` input kind (#258, a lost
//    bay fighter's round back to its carrier's bay —
//    nova_plugin/escorts/bay_plugin.ts applyRefundFighter). A new union
//    member of SimulationInputType, so the fingerprint changes and the
//    join gate keeps the two builds apart; every existing kind is
//    unchanged.
// 8: three protocol changes landed together (the "protocol 8" wave), so
//    a v7 and a v8 build never share a room:
//    - #199: the communicator uuid frame — the server's first frame to a
//      connecting client — carries the server's own uuid set (`servers`);
//      the client takes communicator.servers from it instead of the
//      constant 'server', and accepts no server-only traffic (Trust model
//      item 4) until it arrives. A v7 server's uuid frame lacks the
//      field, so a v8 client would never learn a server.
//    - #155: joinRequest gained the OPTIONAL `systems` — the joiner's
//      system-order hash (communication/system_order.ts systemOrderHash:
//      CRC-64-AVRO of its simulation world's JSON-encoded systemNames).
//      The relay remembers the room's FIRST declaration (forgotten when
//      the room empties) and answers a different one with the new
//      `joinWarning` kind (server -> peer, before the catchUp; the peer
//      logs it and joins anyway — the schema fingerprint stays the only
//      refusal). Desync incidents (DesyncInfo, desync.json) carry
//      roomSystemOrder and each reporter's peerSystemOrders, so a record
//      shows whether the peers ran the same system order.
//    - #241: PlayerEscort's queued deal is its own encoded state — the
//      pendingUpgrade / pendingSale flag pair was replaced by a REQUIRED
//      `deal` field, the discriminated union EscortDeal (none |
//      upgrade(toShip) | sale; nova_plugin/player/player_escort.ts),
//      typed on the Avro wire as a kindUnion through the component
//      registry. The marker's encoded shape, the wire schema fingerprint
//      and the desync hash input all change; a v7 peer cannot decode a
//      v8 marker. The pilot save moved to version 4 alongside
//      (save_migrations.ts v3 -> v4 rewrites each saved escort's marker).
//    (#188, the Map codec, changed nothing on the wire: Map entries
//    already encode byte-identically to an Avro map, and the object form
//    would lose insertion order — see nova_ecs datatypes/map.ts.)
//    Also under 8, no further bump: the NpcSpawner component's codec
//    gained OPTIONAL fields (#140, nova_plugin/spawn/spawn_bits.ts). They
//    are `appearOn` on a düde ship class and on a fleet entry,
//    `roamingShare` on a roaming-fleet entry, and `activeOn` / `evenShare`
//    on a përs entry, all present only on tables some NCB test gates on a
//    control bit. On the spawner itself they are `spawnBits` (the room's
//    spawn bits: the first entrant's control bits restricted to those the
//    tables read, latched once by NpcRespawnSystem) and `avgShips` (gated
//    tables only). The wire schema fingerprint changes, and so does the
//    desync-hash input of a gated system once an entrant arrives. No
//    message kind, input kind or persisted pilot form changes. An older
//    snapshot decodes as an ungated, unlatched spawner.
//    Also under 8, no further bump: a hail to ANOTHER PLAYER's ship is a
//    message, never a ship action (#332, nova_plugin/encounters/
//    hail_plugin.ts). HailActionType (the `hail` input's action) gained
//    the `message` branch ({ kind: 'message', target, message }), whose
//    `message` is the pressed button's id (PlayerHailMessage: greetings
//    | assistance | mercy), never free text. It is recorded as the new
//    synced component
//    SentHail ({ to, message, seq, at }) on the SENDER's own ship —
//    serializer- and delta-registered, typed on the Avro wire through the
//    component registry — and the recipient's client prints it once per
//    seq on its status line. The wire schema fingerprint and the
//    desync-hash input of a world holding a SentHail change. No message
//    kind or input kind is added and no persisted pilot form changes; the
//    older hail actions encode as before.
//    (#333's SimulationFrame.resyncFailed rides the worker-to-display
//    bridge only; it is not on the wire.)
//    Also under 8, no further bump: a fresh population per room instance
//    (#140, second ruling; nova_plugin/spawn/spawn_bits.ts). The input
//    union gained the server-authored `roomSeed` ({ kind: 'roomSeed',
//    seed }, seed a 32-bit unsigned integer, an Avro long), which the
//    relay logs as a room's first record (tick 1) when the server opens
//    the room. Applying it reseeds the world's Random, removes the genesis
//    population and marks the NpcSpawner with the new optional
//    `awaitingEntrant`; the first entrant's tick then latches the spawn
//    bits and spawns the initial population under them (setting
//    `avgShips` on every seeded spawner, not only gated ones). It is
//    accepted only from a server uuid or a record with no peerId. The
//    wire schema fingerprint changes, and so does the desync-hash input
//    of every seeded room. No message kind, handshake field or persisted
//    pilot form changes. A world no seed reaches (an unseeded relay,
//    offline play) is byte-identical to before.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the `inputRefused` kind (#354, server -> peer):
//    the archive reports each insertion the room refused for ownership or
//    identity, once, to the peer that sent it, which re-stamps its fleet
//    and re-enters instead of desyncing forever. A new union member, so
//    the fingerprint changes and the join gate keeps the two builds apart.
//    In the same change `removePeer` removes everything the departed peer
//    OWNED (MultiplayerData.owner), not only what it controlled — what
//    this file's Trust model and the client's comments always said it
//    did; builds are version-gated, so no mixed room applies both rules.
//    (Narrowed by the next paragraph: the fleet only, the rest disowned.)
//    Also under 8, no further bump (the same standing ruling; #354's second
//    lane): the RECONNECT TOKEN — the communicator uuid frame gained a
//    REQUIRED `token` (a 256-bit CSPRNG bearer secret per connection), and
//    the communicator envelope a new `reconnect` kind (client -> server,
//    its previous connection's token, honoured only as a connection's
//    first frame) with which a reconnecting client has the server retire
//    its half-open old connection at once instead of after the keepalive
//    (Trust model item 6). catchUp gained the OPTIONAL `timeline` (the
//    relay's log identity, rollback_relay.ts). MissionShipComponent gained
//    the OPTIONAL `ownerDisconnected`. And removePeer changed again, by the
//    maintainer's ruling: it removes the departed peer's player ship and
//    ESCORTS (hired, captured, and their and the player's bay fighters)
//    and DISOWNS everything else it owned — MultiplayerData cleared, the
//    ship an ordinary world ship; its mission ships flagged
//    ownerDisconnected so the owner-absence despawn keeps them
//    (communication/peer_departure.ts). Schema and sim-rule changes only;
//    the fingerprint moves, and builds stay version-gated.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): #141's in-flight change of ship. The new
//    `refuseMission` input kind (a ship-offered mission's OnRefuse,
//    resolved on the owning client: mission_accept.ts RefusedMissionType)
//    and two OPTIONAL fields on both it and acceptMission's `accepted` —
//    `shipChange` {shipId} (Cxxx/Exxx/Hxxx: the hull is replaced at the
//    player's uuid, nova_plugin/missions/mission_ship_change.ts) and
//    `moveToSystem` {systemId, keepCoordinates} (Mxxx/Nxxx: the ship
//    leaves the system and the client follows, MissionSystemMoveEvent).
//    New union member and fields, so the fingerprint changes and the
//    join gate keeps the builds apart; every existing kind and field is
//    unchanged, and an older record (none of the new fields) applies
//    exactly as before.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): #371's per-room 2x clock speed vote. Two new
//    non-simulation control message kinds — `speedVote` (peer -> server:
//    Caps Lock state and whether the peer is in space) and `roomSpeed`
//    (server -> peers: the room's clock multiplier 1 | 2, the tick
//    boundary `atTick` at which it takes effect, the relay's current
//    `tick`, and the in-space voter tallies `fastVotes` / `totalVoters`)
//    — plus an OPTIONAL `speedVote` field on `joinRequest` (so a joiner
//    with Caps Lock already on votes yes atomically with its join and
//    never momentarily drops a 2x room to 1x) and an OPTIONAL `roomSpeed`
//    field on `catchUp` (so joiners learn the room's pace atomically with
//    its tick). Speed lives strictly in the room clock (`rollback_relay.ts`
//    / `room_clock.ts`), never in simulation state (until the 2x jump
//    clock, under 9 below, logged a copy for the simulation); no input kind,
//    component codec, desync hash input or persisted pilot form changes
//    (the client-local `toggleFpsMeter` control action added for R4 also
//    extends the `ControlAction` enum derived into `ControlEventType`,
//    moving the schema fingerprint while never crossing the wire).
//    The derived wire schema fingerprint changes, and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): an OPTIONAL `hurtsFirer` field on the
//    FiringGroup component (ship/firing_group.ts), written only when
//    BLAST_FLOCK_RULE is 'flockAlwaysSpared'. Under the default rule it is
//    never set, so every existing component and hash input is unchanged.
//    The derived wire schema fingerprint changes, and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the escort command panel (`e`). Four new
//    unbound control actions, the escort-order category selectors
//    (`escortSelectFighters` / `Medium` / `Warships` / `Freighters`,
//    player/escort_command.ts ESCORT_CATEGORY_SELECTORS), extend the
//    `ControlAction` enum derived into `ControlEventType`. An order whose
//    input record carries one selector's 'start' edge reaches only that
//    category's escorts (EscortCommandInputSystem); a record without one
//    applies exactly as before. Sim-rule change alongside: `attack` with
//    no player target now sets the order (no victim; the escort keeps
//    formation) instead of being ignored. No component codec or hash
//    input changes. The derived wire schema fingerprint changes, and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): missile jamming matches the original (J-series
//    wave 3). A new serializer-registered component, JamDecision
//    (`{steer: 'track' | 'flyStraight' | 'veerAway'}`, combat/
//    jamming_plugin.ts), holds each guided missile's one jam decision,
//    made the tick it launches and permanent. It joins the wire snapshot
//    component registry and the desync hash input; the old per-frame
//    JamSteer component (snapshot 'skip', wire-derived, never on the
//    wire) is gone. Sim-rule changes alongside: the jam roll, a ship's
//    jamming is its largest single jammer outfit per type (not the sum),
//    and gövt InhJam no longer adds to it. No input kind or message kind
//    changes. The derived wire schema fingerprint changes, and the join
//    gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the gövt 0x0010 retreat (npc/npc_retreat.ts,
//    reference A-series wave 4). Three OPTIONAL NpcComponent fields:
//    `damageLoad` / `damageLoadAt` (a leaky bucket of recent damage, kept
//    only on AI 3 ships of a flagged govt and dropped once drained) and
//    `retreatSince` (when such a ship started losing). Ships of every
//    other govt never carry them, so their components and hash inputs
//    are unchanged. Sim-rule change alongside: a flagged warship under
//    25% shield retreats only while losing (heavy fire or bad odds),
//    standing off before it jumps out. No input kind or message kind
//    changes. The derived wire schema fingerprint changes, and the join
//    gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): an OPTIONAL `passingThrough` NpcComponent
//    field, set at spawn on a mïsn special ship with ShipGoal -1,
//    ShipBehav -1 and AI 1 (missions/mission_ship_spawn.ts). Its first
//    think rolls the departure in 30-40 s instead of 120-300 s (still one
//    PRNG draw, so no other ship's rolls shift) and it departs the moment
//    that is due, mid-trip or mid-dwell (reference A-series wave 4). No
//    other ship carries the field. The derived wire schema fingerprint
//    changes, and the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): sensor interference (reference J-series wave
//    5). JamDecision's `steer` gains two values, `circleClockwise` and
//    `circleCounterclockwise` (combat/jamming_plugin.ts): a Seeker 0x0008
//    missile confused by sÿst Interference at launch turns at its full
//    rate in one direction for life. Sim-rule changes alongside: the
//    interference decision is its own roll, not gated by JamVuln
//    (P = 0.0068 x Interference), and no longer adds to radar jamming;
//    every jam decision now draws six numbers instead of five. No input
//    kind or message kind changes. The derived wire schema fingerprint
//    changes, and the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the gövt 0x0010 jump-or-stay draw and the AI 2
//    "out of range" flight (reference A wave 7). Two OPTIONAL NpcComponent
//    fields: `retreatJump` (npc/npc_retreat.ts: one PRNG draw the first
//    time a flagged warship is losing under 25% shield, kept until its
//    shield is back at 25%) and `reachedAggressor` (npc/npc_decision.ts:
//    a brave trader's aggressor once it has been within the trader's
//    longest weapon reach). One OPTIONAL WeaponState field, `reach`
//    (ship/weapons_state.ts: the weapon's reach in px, copied from its
//    data when the state derives; absent for bays), so every armed
//    ship's WeaponsState hash input changes. Sim-rule changes alongside:
//    the 16 s stand-off-then-jump timer is gone (a flagged warship that
//    draws "stay" never jumps for it), and an AI 2 trader runs once its
//    attacker is beyond its reach. No input kind or message kind changes.
//    The derived wire schema fingerprint changes (88eeee94fd636d3b), and
//    the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): strict play (reference #316 wave 10). A new
//    delta-registered player component, StrictPlay (player/
//    player_state_plugin.ts, an empty record), present only on a strict
//    pilot's ship and carried across hull changes. Sim-rule change
//    alongside: EffectiveMovementPhysicsSystem caps a ship carrying it at
//    2/3 of its top speed (acceleration and turn rate unchanged). No ship
//    without it changes. No input kind or message kind changes. The
//    derived wire schema fingerprint changes (cbfec2237c0e82e5), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): an immediate auto-abort's OnAbort runs at the
//    lift-off that creates its special ships, not at the docked accept
//    (reference #320 item 3, wave 10). One OPTIONAL PendingAutoAbortShip
//    field, `onAbortPending` (player/player_state_plugin.ts). The batch is
//    drained before the player's insertion record is encoded, so it never
//    reaches a peer, but its codec is part of the derived schema. No sim
//    rule, input kind or message kind changes. The derived wire schema
//    fingerprint changes (1f7350a5d5199574), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): when a shot fires its submunitions (reference
//    "Submunitions wave 10"). Sim rules only: a projectile with a
//    proximity fuse keeps its sprite hurtbox, the fuse is a separate test
//    (ProxRadius + 2/3 of the target's radius, combat/
//    projectile_plugin.ts ProjectileProximityFuseSystem), and subs come
//    from the fuse, an expiry, or a direct hit by a wëap with ProxRadius
//    > 0 (combat/submunition_rule.ts; Matthew's ruling, a departure from
//    the original). Beams keep their own rule (subs when the beam ends).
//    d9e989c2 briefly added an OPTIONAL BeamState field, `hitLastTick`
//    (fingerprint 2942187f166aced1); it is gone again, so the derived
//    wire schema fingerprint is back to 1f7350a5d5199574, the same as
//    before d9e989c2. No input kind or message kind changes. The build
//    stamp gate keeps builds with different sim rules apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): aborting a mission IN FLIGHT, from the 'i'
//    dialog's Abort. The new `abortMission` input kind (the mission's
//    OnAbort and the rest of abortMission, resolved on the owning client
//    against a detached copy: mission_accept.ts AbortedMissionType) carries
//    the mission id and the same OPTIONAL delta fields a refusal does. The
//    sim removes the mission from the SENDER's list — a no-op when it is
//    not there — and applies the deltas; its special ships follow through
//    MissionShipCleanupSystem. New union member, so the derived wire schema
//    fingerprint changes (55c212da798ebf7a); every existing kind and field
//    is unchanged, and the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): kill penalties (reference "A14 with system
//    traffic as the victims, wave 12"). An OPTIONAL `disableChargedTo`
//    field on DamageAttribution (reputation/reputation_plugin.ts): the
//    root DisableCreditSystem charged the DisabPenalty to, so a kill by
//    that root charges Kill alone while every other kill charges Disab +
//    Kill. Sim-rule change alongside: negative penalty fields apply
//    signed. No input kind or message kind changes. The derived wire
//    schema fingerprint changes (4ff3c1a7ae09af99), and the join gate
//    keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the AI 4 contraband scan (npc/contraband*.ts,
//    reference S1/S2 waves 11-12). NpcComponent's `mode` gains 'scan' and
//    an OPTIONAL `scanTarget` field (the player ship an interceptor is
//    flying to scan); a new serializer-registered component,
//    ContrabandScanned (`{at}`, the scanned-this-visit marker on a player
//    ship), and a new serializer event, ContrabandScanEvent; two OPTIONAL
//    ActiveMission fields, `scanMask` and `failIfScanned`, frozen at
//    accept. Ships and missions that never touch a scan carry none of
//    them, so their components and hash inputs are unchanged. Sim-rule
//    change alongside: AI 4 interceptors of a govt with a ScanMask buzz a
//    non-criminal player ship carrying contraband and fine / charge
//    SmugPenalty / fail 0x0020 missions; every jünk is staged at genesis.
//    No input kind or message kind changes. The derived wire schema
//    fingerprint changes (25cd54bd844fc9ef on its own; 6ffbcaef16994bf3
//    together with the kill-penalty note above), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): fleet escorts defend their leader (reference
//    "P1 wave 13"). Sim rule only: NpcAggressionSystem (npc/
//    npc_targeting.ts provokeFleet) writes the aggressor it records on a
//    ship to that ship's formation followers too (NPCs without an escort
//    command), voiding their bribe as a hit would. No component, field,
//    input kind or message kind changes, so the derived wire schema
//    fingerprint is unchanged (still 6ffbcaef16994bf3). The build stamp
//    gate keeps builds with different sim rules apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): in-system shuttles and NPC mining (shïp Flags3
//    0x0002 / 0x0001, npc/npc_shuttle.ts and npc/npc_mining.ts, reference
//    N1/N2 wave 13). NpcComponent's `mode` gains 'mine' and 'scoop' and
//    an OPTIONAL `mineTarget` field (the rock a miner is shooting or the
//    debris box it is flying over). Ships that never mine carry none of
//    it, so their components and hash inputs are unchanged. The Asteroid
//    and Debris components moved from combat/ to core/ unchanged (same
//    names and types; the fingerprint does not see the move). Sim-rule
//    changes alongside: AI 1/2 miners shoot rocks and scoop debris;
//    shuttles fly between non-enemy stellars, land instead of jumping
//    out, and respawn on a stop instead of jumping in. No input kind or
//    message kind changes. The derived wire schema fingerprint changes
//    (6ffbcaef16994bf3 -> de1618493c2c83ef), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-13 mission fixes (reference "Aborting
//    a mission in flight from the `i` dialog" and "Boarding a rescue
//    ship", wave 13). Sim rules only. The `abortMission` apply now keeps
//    a ShipBehav-1 escort (out of the flock, leaving about 17 s later)
//    and ShipBehav-0 attackers (still hostile) as `untethered` mission
//    ships, through fields that already existed (MissionShip `untethered`,
//    NpcState `departAt` / `passingThrough`); the goal systems and the
//    respawn roster ignore untethered ships. A live rescue ship's board
//    (encounters/rescue_board.ts) only retrieves its PickupMode-2 cargo or
//    is refused. One new serializer event, MissionCargoRetrievedEvent
//    (`{cargoType}`, host -> display only, like the other boarding
//    events); no component, field, input kind or message kind changes, so
//    the derived wire schema fingerprint is unchanged (6ffbcaef16994bf3 on
//    its own; de1618493c2c83ef together with the shuttle/mining note above).
//    The build stamp gate keeps builds with different sim rules apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): piracy police and distress calls (reference "P1
//    wave 14"). One OPTIONAL NpcState field, `distressAt` (npc/
//    npc_component.ts: the sim time of a trader's last distress call), and
//    one new serializer event, DistressCallEvent (`{ship, roll}`, npc/
//    distress.ts; host -> display only, untargeted). Ships that never call
//    carry no `distressAt`, so their hash inputs are unchanged. Sim-rule
//    changes alongside: NpcAggressionSystem records a player-side attacker
//    on every AI 4 witness whose govt defends the victim (npc/
//    piracy_police.ts), and a trader under NPC attack draws one PRNG value
//    for its call. No input kind or message kind changes. The derived wire
//    schema fingerprint changes (de1618493c2c83ef -> 9812fe94442467ca), and
//    the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-14 contraband fixes (reference
//    "Contraband wave 14"). The ContrabandScanned marker gains an
//    OPTIONAL `hostile` field (the govt whose scan detected contraband;
//    its hunters attack the pilot until he lands), and ContrabandScanEvent
//    an OPTIONAL `junk` field (the illegal jünk's LCName for the status
//    line). Pilots never scanned carry neither, so their components and
//    hash inputs are unchanged. Sim-rule changes alongside: a landing
//    keeps the scanned marker (only a crossing into a fresh world clears
//    it) and drops `hostile`; ScanFine 0 and below fine nothing; illegal
//    jünk costs ScanFine and SmugPenalty; the SmugPenalty follows the A14
//    rule (a nosy scanner in another govt's system raises the owner's
//    record by half the owner's SmugPenalty). No input kind or message
//    kind changes. The derived wire schema fingerprint changes
//    (de1618493c2c83ef -> 188a53cfde98e2e0 on its own; 0c6eeff124ceccf1
//    together with the piracy-police note above), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-15 contraband fixes (reference "A14 /
//    contraband wave 15", `w15_several`). The ContrabandScanned marker
//    gains an OPTIONAL `found` field (the sorted keys of everything its
//    scan found), so a ship already scanned this visit is scanned again
//    only for contraband that scan did not find (a takeoff with new
//    illegal jünk or mission cargo). Pilots never scanned, and scans that
//    found nothing, carry no `found`, so their components and hash inputs
//    are unchanged. Sim-rule change alongside: the rescan rule above. No
//    input kind or message kind changes. The derived wire schema
//    fingerprint changes (0c6eeff124ceccf1 -> c6ab0bdc34e2addd), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a scan failure costs no CompReward (reference
//    "S1 and S2 wave 12", S2). One OPTIONAL ActiveMission field,
//    `failCause` ('lost' | 'plundered' | 'scan', player/
//    player_state_plugin.ts), written beside `failed` by the three sim
//    systems that set it (the owner disabled or destroyed, boarded by
//    pirates, a contraband scan). Missions the sim never fails carry
//    none, so their components and hash inputs are unchanged; a saved
//    mission without it reads as the old failure. Sim-rule change
//    alongside (applied at the owner's date advance, not in the sim): a
//    'scan' failure changes no record. No input kind or message kind
//    changes. The derived wire schema fingerprint changes
//    (c6ab0bdc34e2addd -> 4ba45ea2f8ce4634), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-15 traffic fixes (reference "Shuttles
//    and T1 traders, wave 15"). One OPTIONAL NpcState field, `laneEnd`
//    (npc/npc_component.ts: a shuttle's other lane stop). Ships that are
//    not shuttles never carry it, so their hash inputs are unchanged.
//    Sim-rule changes alongside: a shuttle never lands or leaves and keeps
//    one lane (one draw for its first stop, one more on a nearest-stop
//    tie), turning 70 px short after a 4 s pause; a respawned shuttle jumps
//    in like any traffic (no take-off draws); an AI 1/2 trader stops at one
//    non-enemy port for 15 s and then departs. No input kind or message
//    kind changes. The derived wire schema fingerprint changes
//    (0c6eeff124ceccf1 -> 86cef0d44be60ecd on its own; 4ba45ea2f8ce4634 ->
//    90e66780d5561a8d on top of the scan-failure note above), and the join gate
//    keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the pilot's and the ship's names (the
//    shipyard's "Please name your new <ship>:" prompt). A new
//    delta-registered player component, PlayerNames (player/
//    player_names.ts, `{pilot?, ship?}`, both OPTIONAL strings), set on
//    the player's ship at the session start and by a shipyard purchase,
//    and carried across hull changes. Names are cleaned (control and
//    text-direction characters stripped, 31 characters at most) where
//    they are written and where they are read. No sim rule reads it. No
//    input kind or message kind changes. The derived wire schema
//    fingerprint changes (90e66780d5561a8d -> e730831c2453dc18), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): legal records PER SYSTEM (ruling #380,
//    reputation/system_records.ts). The player's record map is keyed by
//    sÿst id instead of gövt id, and its component is registered under a
//    new name, 'SystemLegalRecords' (was 'LegalRecords'; the codec, a map
//    of string to number, is unchanged), so a snapshot or delta of the old
//    per-govt map can never be read as the new one. The set-string
//    effects' `recordsDelta` (acceptMission / refuseMission /
//    abortMission) carries sÿst ids now, a delta over the record as read
//    (an absent entry is the system's InitialRec on both sides). Sim-rule
//    changes alongside: a kill, disable or boarding charges the crime's
//    system and every system linked to it, 0.65 per jump, each by its own
//    owner's view (the #379 reward included); hostility, landing clearance
//    and the contraband scan read the current system's record. makeSystem
//    stages every sÿst into the new LegalGeographyResource for it. No
//    input kind or message kind changes. The derived wire schema
//    fingerprint changes (90e66780d5561a8d -> 388761e4c9993a00 on its own; e730831c2453dc18 ->
//    eb92bff5c7d72d2b on top of the ship-names note above), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-16 piracy-police and distress fixes
//    (reference "P1 wave 16"). One OPTIONAL NpcState field,
//    `aggressorSince` (npc/npc_component.ts: sim time the current
//    aggressor was first recorded), written when an NPC's aggressor
//    changes; NPCs nobody attacks never carry it. Sim-rule changes
//    alongside: warships of an attacked NPC's own govt join the fight
//    against a non-player attacker at once, an allied govt's after 20 s
//    (npc/allied_defenders.ts); mission ships send no distress calls and a
//    ship calls at most every 8 s; piracy police watch 2500 px and excuse
//    only a victim that has shot the attacker; an AI 4 scans a clean ship
//    too, once a visit, and sits on a scanned ship 30 s. No input kind or
//    message kind changes. The derived wire schema fingerprint changes
//    (eb92bff5c7d72d2b -> 8ef9af970d217153), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a neutral ship sells a fuelless pilot fuel
//    (reference "W1 / C1 / H1 wave 16", H1; nova_plugin/encounters/
//    hail_plugin.ts). HailActionType (the `hail` input's action) gains
//    the `lowerPrice` branch ({ kind: 'lowerPrice', target }: Lower Price
//    on a ship's fuel price; Accept Price is the existing
//    requestAssistance). The Assisting component gains an OPTIONAL `fuel`
//    (a fuel-only errand of that many units), and a new serializer- and
//    delta-registered NPC component, FuelHaggle (npc/hail_component.ts,
//    a map of player ship uuid -> withdrawn offers), holds the haggle
//    count the price doubles with. Errands without `fuel`, and ships
//    nobody haggled with, encode and hash as before. Sim-rule changes
//    alongside: a neutral ship (not allied, no Roadside Assistance, no
//    ränk) refuses a disabled pilot and sells a fuelless one a jump of
//    fuel; an AI afterburner hull (shïp Flags 0x0040) burns for its whole
//    attack, not only while thrusting. The derived wire schema
//    fingerprint changes (8ef9af970d217153 -> 64a84723886ce8ba), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the fuel sale's measured price rule (reference
//    "H1 wave 17"). The FuelHaggle component's value changes from a
//    withdrawn-offer count to { asks, countered } per player ship uuid
//    (npc/hail_component.ts's FuelHaggleEntryType): the offers answered,
//    and whether the ship's 3/4 counter is on the table. No input kind or
//    message kind changes (lowerPrice and requestAssistance keep their
//    shape). Sim-rule changes alongside: the price is a per-ship base by
//    mood (1,000 / 2,000 / 3,000, a hash of the ship's uuid) plus 1,000 an
//    answered offer; Lower Price counters with floor(0.75 x P / 100) x 100
//    or withdraws (a hash of ship, pilot and ask), and always withdraws a
//    counter; an allied ship no longer helps for free (it refuses a
//    disabled pilot and sells fuel); a ränk 0x0400 no longer makes a
//    TRADER help. The derived wire schema fingerprint changes
//    (64a84723886ce8ba -> 51a63184211e887b), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-17 traffic and police fixes (reference
//    "Stock traffic, wave 17", "P1 wave 17", "W1 / C1 / contraband / the
//    shipyard prompt, wave 17"). One OPTIONAL NpcState field,
//    `aggressorHitAt` (npc/npc_component.ts: sim time of the latest hit
//    from the recorded aggressor), written on every provoking hit; NPCs
//    nobody hits never carry it. Sim-rule changes alongside: a system's
//    population target is AvgShips exactly (no roll, no PRNG draw); a
//    miner with rocks to work no longer leaves on its departure roll; the
//    piracy police watch the whole system and excuse only a victim that
//    hit the attacker within the last 5 s; an allied govt's AI 4 joins a
//    fight at once; a shïp Flags2 0x0002 hull holds 450 px off its target.
//    No input kind or message kind changes. The derived wire schema
//    fingerprint changes (51a63184211e887b -> 7110220773935a73), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-18 police and contraband fixes
//    (reference "P1 / H1 wave 18", "Contraband / W1 / C1, wave 18").
//    The OPTIONAL NpcState field `aggressorHitAt` is GONE again: the
//    piracy police have no self-defence exemption at all (a hostile
//    firing on the player at that moment is still policed), so nothing
//    reads the latest hit's time. No input kind or message kind changes.
//    Sim-rule changes alongside: no self-defence excuse for the player or
//    an escort; an AI 4 sits on a scanned ship for the whole visit (not
//    30 s); a ship's fuel price reads the pilot's cash and record; a
//    Lower Price the pilot cannot pay changes nothing; a ränk 0x0800
//    refuels for free but no longer repairs. The derived wire schema
//    fingerprint changes back (7110220773935a73 -> 51a63184211e887b, the
//    value before the wave-17 field): a pre-wave-17 build would pass the
//    join gate against this one, though its sim rules differ.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): reinforcement fleets (sÿst ReinfFleet /
//    ReinfTime / ReinfIntrval; reference "R19 reinforcement fleets, wave
//    19"; nova_plugin/spawn/reinforcements.ts). A new serializer-registered
//    component, ReinforcementCall (`{arriveAt?, caller?}`, the system's
//    pending call, on a 'reinforcements' entity makeSystem adds to a
//    system that has a fleet), a new delta-registered player component,
//    ReinforcementCalls (player/reinforcement_calls.ts, a map of sÿst id
//    -> the day number of the pilot's last call there, carried across hull
//    changes and saved with the pilot as the optional `reinforcementCalls`,
//    no save-version bump), one new serializer event,
//    ReinforcementArrivalEvent (`{govt, name}`, the status line), and a
//    fourth SystemHold reason, 'reinforcement' (an open enum: additive).
//    Sim-rule changes alongside: a player's hit on an NPC of the fleet
//    govt's side calls the fleet when the odds exceed its MaxOdds, once a
//    game day per system (or every ReinfIntrval days); it arrives
//    min(ReinfTime / 30, 24) s later 1,800 px from the caller, stays, and
//    is not counted as traffic. No input kind or message kind changes. The
//    derived wire schema fingerprint changes (51a63184211e887b ->
//    d3e842c4cfaedd4b), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-19 contraband fix (reference
//    "Contraband / rescue / A14, wave 19": a cutter does not follow a
//    clean ship that flies off). NpcState gains an OPTIONAL `scanSatOn`
//    (npc/npc_component.ts: the scanned ship an interceptor has come up to
//    and sits on, so it holds the spot and lets go at
//    CONTRABAND_SIT_LEASH); interceptors that never sit carry none. No
//    input kind or message kind changes. Sim-rule changes alongside: the
//    fuel price is the ship's own ask capped by the pilot's cash, with no
//    record term; a ränk 0x0800 refuels for free from the affiliated
//    govt's allies too; a ShipStart-2 rescue ship waits live instead of
//    adrift; fleet escorts leave with their leader, not on their own
//    rolls. The derived wire
//    schema fingerprint changes (d3e842c4cfaedd4b -> 8389fa45cd30d491),
//    and the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): ship storage (docs/ship_storage.md). A new
//    delta-registered player component, StoredShips (player/
//    stored_ships.ts: a list of {ship, name, outfits, cargo, fuel,
//    storedAt} records, each with an OPTIONAL `shipName`, the ship's own
//    name), present only on a pilot who has stored a ship and carried
//    across every change of hull. It is edited only while the pilot is
//    docked and reaches peers in the lift-off's addEntity record, like the
//    credits; nothing in the simulation reads it. No sim rule, input kind
//    or message kind changes; a pilot without stored ships has the same
//    components and hash input as before. The derived wire schema
//    fingerprint changes (8389fa45cd30d491 -> 4da2e0c99f1d652a), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-20 reinforcement fixes (reference "R19
//    reinforcement fleets, wave 20"). ReinforcementCall gains two OPTIONAL
//    fields, `victim` (the NPC whose hit called the fleet) and `center`
//    (`{x, y}`, its position at the call); a system with nothing called
//    carries neither. No input kind or message kind changes. Sim-rule
//    changes alongside: the delay is ReinfTime / 39 s with no cap; the
//    fleet comes in around the victim's position at the call, not the
//    caller; a victim whose hull has Speed 0 never calls; a pending call
//    is cancelled when its victim has left the system (or is dying) before
//    the arrival. The derived wire schema fingerprint changes
//    (4da2e0c99f1d652a -> 5046ce9608f031a5), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): owned escorts' ammo (Matthew 2026-11-24). The
//    PlayerEscort marker gains an OPTIONAL `ammoStock` ([outfit id,
//    count] pairs: the ammo a 'captured' escort had aboard when it became
//    an escort), written by boarding's convertToEscort, ship storage's
//    buildEscortFromRecord and the client before a carried insertion, and
//    carried by every marker re-stamp (durableEscortFields). A hired
//    escort carries none. No input kind or message kind changes. Sim-rule
//    change alongside: an owned escort that lands with the player is
//    rearmed back up to `ammoStock`, not to capacity (spaceport/
//    escort_restock.ts, applied to the carried entity before the lift-off
//    inserts it). The derived wire schema fingerprint changes
//    (5046ce9608f031a5 -> 0afe73ee3aebe863), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-26 reinforcement fixes (reference "R19
//    wave 26" and "R19 arrival centre, wave 26"). ReinforcementCall drops
//    its OPTIONAL `center` (the fleet now comes in around the system's
//    centre, so the call no longer records where); `victim` stays. No input
//    kind or message kind changes. Sim-rule changes alongside: an AI 3
//    victim calls like an AI 4, at any range; the fleet comes in 1,800 px
//    from the system's centre, heading for it; an NPC of the fleet's side
//    that starts attacking a player's ship (NpcDecisionSystem's
//    NpcAttackStartEvent, sim-internal and not serialized) is checked for
//    a call as a hit is. The derived wire schema fingerprint changes
//    (0afe73ee3aebe863 -> a94a3bd8ec90e8fc), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-28 planet bribe haggle (reference "R7
//    planet bribe, wave 28"). A new delta-registered player component,
//    StellarHaggle (travel/planet_plugin.ts: the stellar's NOVA id ->
//    {day, countered, withdrawn}), present only on a pilot who has pressed
//    Lower Price on a planet's bribe. The existing `lowerPrice` input
//    ({ kind: 'lowerPrice', target }) is now also accepted with a STELLAR
//    target; no input kind or message kind changes. Sim-rule changes
//    alongside: Lower Price on a planet's bribe counters with 3/4 or
//    withdraws it, Accept Price pays the counter, and a withdrawal refuses
//    every offer for the rest of the game day; a ship's final explosion
//    hits an axis-aligned square of half-side twice its damage by the
//    victim's centre, not a circle (no schema change: the blast's hull is
//    already a polygon on the wire). The derived wire schema fingerprint
//    changes (a94a3bd8ec90e8fc -> 4a0fcd76ceddd9b4), and the join gate
//    keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-29 hypergate `l` range and request
//    lines (reference "Hypergate `l` range and the request lines, wave
//    29"). PlanetTargetComponent gains one OPTIONAL field, `cleared`
//    (travel/planet_plugin.ts PlanetTargetType: the uuid of the hypergate
//    whose clearance the ship holds), present only after a gate cleared
//    the ship, so ships that never use a gate keep their components and
//    hash inputs unchanged. One new serializer event, LandingRequestEvent
//    (`{kind, stellarName, form, online?}`, host -> display only, targeted
//    at the player like LandingClearedEvent). No input kind or message kind
//    changes. Sim-rule changes alongside: `l` with nothing selected skips
//    hypergates 500 px or more away (a circle); the selecting press clears
//    a gate only inside its entry window and otherwise acknowledges the
//    request, a refusing port or station denies on that press, and a gate
//    selected without a clearance is cleared by the next `l` inside the
//    window before one enters it. The derived wire schema fingerprint
//    changes (4a0fcd76ceddd9b4 -> b3344196d35e2ebd), and the join gate
//    keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-29 planet bribe withdrawal scope
//    (reference "R7 planet bribe withdrawal, wave 29"). A StellarHaggle
//    entry drops its `day` and is now { countered, withdrawn }: the haggle
//    lasts the SYSTEM VISIT, not the game day, so nothing reads a day off
//    it (the first Lower Price's counter draw takes the current date
//    instead). No input kind or message kind changes. Sim-rule change
//    alongside: a withdrawal (or a counter) survives landings and
//    take-offs in the system, and the crossing into another system drops
//    the whole component (pilot/transition_prep.ts, applied to the carried
//    player before the destination inserts it). The derived wire schema
//    fingerprint changes (b3344196d35e2ebd -> 794b422a9a516ea5), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-30 hypergate zones (reference
//    "Hypergates, wave 30"). PlanetTargetComponent gains a second
//    OPTIONAL field, `requested` (travel/planet_plugin.ts
//    PlanetTargetType: the uuid of the hypergate whose request line the
//    ship's selecting `l` drew, until it is cleared), present only
//    between a gate request and its clearance. LandingClearedEvent gains
//    an OPTIONAL `automatic` (the clearance a standing request gets on
//    entering the zone, no press; host -> display only). No input kind or
//    message kind changes. Sim-rule changes alongside: a hypergate clears
//    the ship inside a 249 px square whatever its art (the selecting `l`,
//    or with no press once requested: HypergateAutoClearanceSystem), and
//    is entered inside 1.7 x its art's width with no 212 px cap; the
//    request line's #74 / #75 is a salted draw. The derived wire schema
//    fingerprint changes (794b422a9a516ea5 -> 0df789d0f4d39d4c), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-30 planet bribe refusal scope
//    (reference "R7 planet bribe withdrawal, wave 30"). A new
//    delta-registered player component, SystemVisit
//    (travel/planet_plugin.ts: a number, the pilot's count of crossings
//    into another system this session), absent until the first crossing
//    and advanced by pilot/transition_prep.ts at the same crossing that
//    drops StellarHaggle, applied to the carried player before the
//    destination inserts it. No input kind or message kind changes.
//    Sim-rule changes alongside: a plain planet's fresh bribe refusal is
//    drawn per planet, pilot and system visit instead of per game day,
//    so it holds through re-hails and landings in the system and is drawn
//    afresh after a crossing, and the refusal rate is one in four (was one
//    in eight). The derived wire schema fingerprint changes
//    (0df789d0f4d39d4c -> d442dd55b4b6c6ec), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-31 planet and station clearance
//    (reference "Planet and station clearance, wave 31"). PlanetTarget's
//    `cleared` and `requested` now name ports and stations too, and it
//    gains a third OPTIONAL field, `clearedUntil` (travel/planet_plugin.ts
//    PlanetTargetType: the sim time a port's or station's clearance
//    lapses at), present only while the ship holds one.
//    LandingClearedEvent's required `gateKind` becomes a required `kind`
//    (hypergate / station / planet, LandingRequestEvent's) and it gains
//    OPTIONAL `stellarName`, `form` and `welcome` (a port's or station's
//    line, drawn in the sim; host -> display only). No input kind or
//    message kind changes. Sim-rule changes alongside: ports and stations
//    clear the ship inside the gates' 249 px square (the selecting `l`, or
//    with no press once requested: StellarAutoClearanceSystem, renamed
//    from HypergateAutoClearanceSystem, so the system-order hash changes
//    too), only a cleared ship lands, inside 1.7 x the art's width with
//    no 212 px cap (wormholes keep it), and a port's or station's
//    clearance lapses 20 s after it is given. The derived wire schema
//    fingerprint changes (d442dd55b4b6c6ec -> 9421bc2da0516e30), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-31 capture odds (reference "Capture
//    odds, wave 31"). BoardingState (ship/boarding_component.ts) gains a
//    required `captureOdds`, the board's capture odds as a whole percent,
//    drawn once as the plunder session opens (boardCaptureOdds: the
//    crew-ratio table's mean +-5 points, from a hash salted with the
//    boarder, the victim and the board's one seeded money draw, so the
//    PRNG's draw count per board is unchanged). The dialog shows it and
//    the capture is rolled against it. No input kind or message kind
//    changes. Sim-rule changes alongside: the table's low end is refitted
//    (ratio 0.2 / 0.25 / 0.5 -> 12 / 12 / 16.5%), and the Ammo take's
//    self-destruct odds are 0.85 (was 0.5). The derived wire schema
//    fingerprint changes (9421bc2da0516e30 -> 46582f94c5a30caa), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-32 Beg For Mercy haggle (reference "R7
//    a provoked freighter's Lower Price, wave 32"). The hail record's
//    `lowerPrice` and `bribe` actions gain an OPTIONAL `channel`
//    (encounters/hail_plugin.ts HailActionType: which opening of the comm
//    dialog a mercy plea was made on, 0 when absent), and a new
//    serializer-registered NPC component, MercyHaggle (npc/
//    hail_component.ts: per pilot, the channel last heard, the asks the
//    ship withdrew on it and whether its counter is on the table; not
//    delta-registered). No input kind or message kind changes. Sim-rule
//    changes alongside: a hostile ship's Lower Price on its Beg For Mercy
//    price counters with 3/4 one first press in four (was: always
//    withdraws), each withdrawn ask makes the channel's next plea 1,000
//    dearer, past the 20,000 cap, and a hostile ship's lowerPrice record
//    reaches the mercy haggle instead of the fuel sale's; a clearance
//    lapses 24.55 s after it is given (was 20 s), a hypergate's too (was
//    never); the capture-odds table gains [5, 0.60] and its ratio-2 point
//    is 0.32 (was 0.34). The derived wire schema fingerprint changes
//    (46582f94c5a30caa -> 3c78611777d52ae3), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-37 ship bribe (reference "A paid ship
//    bribe (A8), wave 37"). NpcState (npc/npc_component.ts) drops its
//    OPTIONAL `pacifiedUntil`: a paid Beg For Mercy no longer lapses after
//    two minutes, so `pacifiedFrom` alone is the reprieve. No input kind
//    or message kind changes. Sim-rule changes alongside: a bribed ship
//    that can move and is not held leaves at once by the ordinary NPC
//    jump-out ('depart'), and a hit from the briber's side turns a
//    departing one back. The derived wire schema fingerprint changes
//    (3c78611777d52ae3 -> 2b73837b144ad4ac), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-38 pirate plunder and Repair Droids
//    (reference "Pirates and a disabled player (A9), wave 38" and "Wave-37
//    leftovers, wave 38" A10). NpcState (npc/npc_component.ts) gains an
//    OPTIONAL `boardUntil` (a plunder boarder's dock, set only while it
//    sits on its prize); PlayerPlunderedEvent's payload gains `tons`; one
//    new serializer-registered event, ShipRepairedEvent
//    (encounters/disabled_plugin.ts, display only). No input kind or
//    message kind changes. Sim-rule changes alongside: a plunder boarder
//    docks 5 s before its take; from a disabled player it takes cargo
//    into its free hold, dearest first, and 25-28 steps of 0.3% of the
//    cash (one RandomResource draw, was half the cash with no draw), then
//    lets him go (pacifiedFrom and the ordinary jump-out, npc/let_go.ts);
//    a self-repair restores armor to the threshold + 1% (was + 10%). The
//    derived wire schema fingerprint changes (2b73837b144ad4ac ->
//    c2400d1f6cb2ce64), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wave-39 jump clock (reference "Jump phases
//    on a slow hull (U8), wave 39"). JumpState (travel/jump_state.ts)
//    gains an OPTIONAL `departAt` (the fixed clock's departure time, set
//    on a player's or a follower's jump, cleared at departure). No input
//    kind or message kind changes. Sim-rule changes alongside: a player's
//    or follower's jump departs 4.8 s after the ship is at rest whatever
//    its turn rate (a moving ship first brakes, from its top speed in
//    0.9 s), burning from 3.4 s before the departure or, for a hull
//    still turning, from 0.5 s before it; NPC departures unchanged. Also
//    in wave 39, without schema changes: ionization stops the turn and
//    cuts acceleration to a third at a full charge (top speed kept), the
//    afterburner is 1.5 x with a coast-down at half the acceleration, a
//    zero gövt penalty field charges nothing, a pirate takes 17-35 steps
//    of 0.3% of the cash, and the Auto-recharger refuels on landing
//    instead of in flight. The derived wire schema fingerprint changes
//    (c2400d1f6cb2ce64 -> cf33a842962aab5c), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): Demand Tribute, stellar defence fleets and
//    domination (#353 sections 1 and 3; reference "Tribute (R18), wave
//    39"). The hail record's HailAction gains two kinds, `demandTribute`
//    and `releaseTribute` (encounters/hail_plugin.ts HailActionType, a
//    stellar's uuid as `target`); three new serializer- and delta-
//    registered components: StellarDefender (ship/stellar_defender.ts, a
//    defence ship's stellar and assigned demander), DefenseFleet (travel/
//    defense_fleet.ts, on a stellar's entity: its demanders, launched count
//    and next launch) and DominatedStellars (player/dominated.ts, the
//    pilot's dominated spöb ids); SystemHold's open reason enum gains
//    'defense'; one new serializer-registered event, StellarDominatedEvent
//    (spawn/defense_fleet_system.ts, display only). No input kind or
//    message kind changes. Sim-rule changes alongside: a demand from a
//    combat rating of 12,800 launches the stellar's fleet (shared by every
//    demander, 6 up per demander and 18 at most, a new one as one dies,
//    stood down when its demanders leave) or dominates a stellar with
//    none, at -600 record each; its defeat dominates every demander;
//    defence ships are never disabled, attack only demanders, their escorts
//    and whoever provokes them, and their kills are charged to nobody. The
//    derived wire schema fingerprint changes (cf33a842962aab5c ->
//    7c258fc1263a74e7), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the bay launch brake (reference "Bay launch
//    kick (E8, the hub's question), wave 41"). One OPTIONAL BayFighter
//    field, `launchBrake` (ship/bay_fighter_component.ts), set at launch
//    on a fighter whose kick is no faster than its own top speed and
//    dropped once escorts/bay_plugin.ts's BayLaunchBrakeSystem has shed
//    the kick (200 px/s²); a fighter kicked out faster never carries it.
//    No input kind or message kind changes. Sim-rule changes alongside
//    (wave 41, no schema): an NPC departure is replaced after a drawn
//    4-10 s (was a 15 s clock); ionized above 0.3 of IonizeMax with the
//    turn cut ramping in from the first point of charge, and Deionize 0
//    read as 100; the afterburner factor floored at 1.5; gravity's pull
//    23 G + 3.2 G|G| px/s²; a beam's Count in 1/56 s; an observe-goal
//    mission ship not held; shïp Flags2 0x0004 ships skipped by
//    targeting; planet-type weapons and ships hitting only each other (a
//    new 'planetType' collision tag); a paid planet bribe lasting until
//    the next landing or system exit; an auto-abort's DatePostInc applied
//    at its lift-off abort. The derived wire schema fingerprint changes (7c258fc1263a74e7 ->
//    4ed054bb232c84e8), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a strong-engined bay fighter's launch coast
//    (reference "Bay launch kicks under the fighter's top speed (E8
//    leftover), wave 42"). One OPTIONAL BayFighter field, `launchCoast`
//    (ship/bay_fighter_component.ts): the seconds a fighter above shïp
//    Accel 300 still coasts its kick before escorts/bay_plugin.ts's
//    BayLaunchBrakeSystem brakes it (0.8 s, then 500 px/s²), counted down
//    to 0 and dropped with `launchBrake`. No input kind or message kind
//    changes. Sim-rule changes alongside (wave 42, no schema): the ion
//    turn cut in three steps (2/3, 1/3, 0) with lines at 0.16 / 0.38 of
//    IonizeMax and shïp Deionize counted in 1/56 s frames; ship-info Accel
//    Poor from 130 and Average from 250 (display); gravity falling off as
//    (300 / d)^1.5 beyond 300 px; a paid planet bribe one landing
//    clearance on the 24.4 s clock; shïp Flags 0x0020 hulls burning the
//    AI afterburner by their target player's combat rating, in 25 s
//    spells drawn from a hash. The derived wire schema fingerprint
//    changes (4ed054bb232c84e8 -> 91d46a29ee183365), and the join gate
//    keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the capture prompt's "Use As My Ship"
//    (reference "Capture, wave 33"; encounters/boarding_plugin.ts
//    tradePlacesWithCaptain). One new control action, `plunderCaptureShip`
//    (core/controls.ts), riding the existing control-event input like the
//    other plunder actions; one new serializer-registered event,
//    CaptureAssignedEvent (`kept` 'escort' | 'ship', `oldShipRetained`;
//    display only, the status line). No input kind or message kind
//    changes. The derived wire schema fingerprint changes
//    (91d46a29ee183365 -> a7b47d05196b53ff), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the arrival grace of a hyperspace jump. A new
//    serializer-registered component, HyperspaceArrival (`{at: number}`,
//    travel/jump_plugin.ts), set on a ship the tick it comes out of
//    hyperspace and dropped when it jumps again or ARRIVAL_JUMP_GRACE_MS
//    (3 s) later; it joins the wire snapshot component registry and the
//    desync hash input of a ship that just arrived. Sim-rule change
//    alongside: while it lasts the no-jump zone does not refuse a jump
//    (route, fuel, disabled and a jump under way still do), so a jump key
//    held through the arrival still chains once the client has shown the
//    new system. No input kind or message kind changes. The derived wire
//    schema fingerprint changes (a7b47d05196b53ff -> e384c60c7fd52926), and
//    the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the capture prompt's "Use As My Ship" as
//    measured (reference "Capture \"Use As My Ship\" (the hub's CU), wave
//    45"). The new `captureShip` input kind (encounters/boarding_plugin.ts
//    CapturedShipType: the rename prompt's `name` — "Now rename this
//    captured ship:" — and the same OPTIONAL set-string delta fields an
//    abort carries, the old class's OnRetire and the prize class's
//    OnCapture resolved on the owning client) replaces the
//    `plunderCaptureShip` control action, which is gone from
//    core/controls.ts. The sim swaps only against the SENDER's own
//    boarding session with a capture that succeeded (a duplicate is a
//    no-op), cleans and cuts the name to 31 characters, empties both holds
//    (mission cargo stays with the pilot, a GUESS) and applies the deltas
//    to the new hull. New union member and one control action fewer, so
//    the derived wire schema fingerprint changes (e384c60c7fd52926 ->
//    096d8b66658e5381); every other kind and field is unchanged, and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the set strings the simulation never ran. A
//    stellar's spöb OnDominate / OnRelease is owed the pilot the tick the
//    domination changes — the new delta-registered player component
//    PendingStellarSetStrings (player/dominated.ts: `next` and a list of
//    { seq, planetId, kind }) — and paid by the new `stellarSetString`
//    input kind (encounters/tribute.ts StellarSetStringType: the entry's
//    `seq` and `planetId` plus the same OPTIONAL set-string delta fields an
//    abort carries), resolved on the owning client; the sim applies it only
//    against the SENDER's own matching entry (a duplicate is a no-op). The
//    capture prompt's "Use As Escort" now rides the `captureShip` record
//    too, with a new OPTIONAL `escort` flag and the prize class's OnCapture
//    deltas, replacing the `plunderCaptureEscort` control action, which is
//    gone from core/controls.ts. New union member, new component, one new
//    optional field and one control action fewer, so the derived wire
//    schema fingerprint changes (096d8b66658e5381 -> 06013457e08bd2e5);
//    every other kind and field is unchanged, and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a mission's OnShipDone and an in-flight
//    OnFailure run at once (reference wave 48 SD / SF). The owning client
//    pays what the sim marked owed (a goal's `shipDonePending`, a failed
//    mission or goal) with the new `missionSetString` input kind
//    (missions/mission_set_string_record.ts MissionSetStringType: the
//    mïsn id, `kind` 'shipDone' | 'failure', an OPTIONAL `notices` list of
//    PendingMissionNotice, plus the same OPTIONAL set-string delta fields
//    an abort carries); the sim applies it only against the SENDER's own
//    owed mission (a duplicate is a no-op). ShipObjective gains the
//    OPTIONAL `onShipDoneRun` flag the shipDone apply sets. New union
//    member and one new optional field, so the derived wire schema
//    fingerprint changes (06013457e08bd2e5 -> 22e64bb746b73e86); every
//    other kind and field is unchanged, and the join gate keeps older and
//    newer builds apart.
//    Also under 8, no further bump: the player's inherent repair is gone
//    (Forgejo #383, Matthew's ruling "Remove player auto-repair";
//    reference "A disabled player (A10), wave 37"). A sim-rule change
//    only: a disabled player without a ModType 49 repair outfit now gets
//    `repairAt: null` and spends no RandomResource draw at the disable
//    (was one draw for a 20-45 s repair). No schema, input kind or
//    message kind changes, so the derived wire schema fingerprint is
//    unchanged (22e64bb746b73e86) and the join gate does NOT keep older
//    and newer builds apart; a mixed room would desync at a player's
//    disable.
//    Also under 8, no further bump (the same standing ruling; no schema
//    change at all, the fingerprint stays 22e64bb746b73e86): RELAY
//    CONFIRMATION (the 2026-11-27 nova:129 desyncs). The relay echoes EVERY
//    `inputs` record to its sender at the tick it logged it, not only a
//    retimed one, and broadcasts `tickSync` four times a second instead of
//    once. A peer treats each relay clock reading (tickSync, roomSpeed,
//    catchUp) as confirming every record through its tick, and publishes a
//    checkpoint's stateHash only once the checkpoint is confirmed and every
//    record of its own at or before it has come back echoed; it holds its
//    stepping 200 ticks past that point (simulation_bridge_host.ts
//    confirmedThrough). Mixed builds are refused by the build handshake:
//    an older peer ignores the extra echoes (same tick, nothing to move),
//    but a newer peer under an older relay would never see its unretimed
//    records confirmed.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the player's turret aim (Matthew's ruling on
//    reference "A turret's lead, and a lead into a blind sector (the T
//    leftover), wave 50": NPC turrets lead to first order as the
//    original's do; each player picks first order or the exact intercept
//    for their own ship with the Enhancements toggle "Accurate turret
//    aim"). The new `setTurretAim` input kind (`accurate`: boolean),
//    applied to the SENDER's own ship only (nova_plugin/player/
//    turret_aim.ts applySetTurretAim); one new serializer- and
//    delta-registered player component, TurretAim (`{accurate}`), stamped
//    on the player's ship by every insertion record and carried across a
//    change of hull (PLAYER_STATE_COMPONENTS). No message kind changes.
//    Sim-rule changes alongside (wave 50, no schema): a Guidance-4 turret
//    on anything but a player's ship aims at the first-order lead; ion
//    charge drains 0.01 x Deionize a 1/30 s frame, tints above a third of
//    IonizeMax, stops the turn above two thirds, thrust 1 - 0.9 q down to
//    0.4; a tractor pulls a lighter hull from beyond 450 px. New union
//    member, so the derived wire schema fingerprint changes
//    (22e64bb746b73e86 -> 156d366e51953a65); every other kind and field is
//    unchanged, and the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the multi-jump (oütf ModType 32) is ONE jump
//    (Matthew, 2026-11-27: "1 jump of fuel is used for any number of
//    multi-jumps. A multi jump looks just like a normal jump. Escorts
//    follow as if they had multi-jump too."). PlayerJumpControl resolves
//    the extra hops at the press (jump_plugin.ts resolveJumpHops) and the
//    ship departs once, for one FUEL_PER_JUMP, straight to the last of
//    them; the systems passed through are never entered. JumpSequence
//    loses `autoJumpsLeft` and gains two OPTIONAL fields, `via` (the
//    systems passed through) and `arrivalDirection` (the heading in from
//    the last of them); the serializer-registered MultiJumpContinue
//    component and MultiJumpContinueSystem are gone. No input or message
//    kind changes, but the component codecs feed the derived wire schema,
//    so its fingerprint changes (156d366e51953a65 -> 28e54be45bbe19d2) and
//    the join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): nested bays (Matthew's ruling, 2026-11-27: a
//    fighter launched from a fighter's bay returns to ITS carrier, or to
//    the player's ship once that carrier is docked or destroyed, and is
//    never credited to the player's own bay). One new serializer-
//    registered component, Hangar (escorts/bay_plugin.ts DockedFighter
//    array: `{fighter, bayWeaponId, bays, magazine}`), on a carrier that
//    has docked a fighter which mounts a bay of its own; no stock hull
//    ever gets one. Sim-rule changes alongside: ReturnAI steers at, and
//    CollectableEscortAI docks with, fighterHome (the carrier, else the
//    player's ship) instead of the owner, and a launch from a bay holding
//    a record restores that fighter's magazine and re-points its
//    still-deployed wing. No input or message kind changes. The derived
//    wire schema fingerprint changes (28e54be45bbe19d2 ->
//    8057c916e5bb0080), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the beam Count clock (reference "The beam Count
//    clock (the hub's item 2, E10), wave 52": only an NPC's TURRETED beam
//    runs its Count at 30 units a second, every other beam at 56).
//    BeamState gains one OPTIONAL field, `countRate` (units a second),
//    stamped at the shot by its firer and mount (combat/beam_plugin.ts
//    beamCountRateFor) and written only when it is not BEAM_COUNT_RATE.
//    Sim-rule change alongside (wave 52, no further schema): a ship's
//    uncharged turn is whole degrees a frame (unchargedTurnRate). No input
//    or message kind changes. The derived wire schema fingerprint changes
//    (8057c916e5bb0080 -> 624186b4119d5d2b), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the multi-jump's arrival (reference "The
//    multi-jump outfit (the hub's item 3, oütf ModType 32), wave 52": the
//    ship arrives on its DEPARTURE heading, not from the last system it
//    passed through). JumpSequence loses its OPTIONAL `arrivalDirection`;
//    a multi-jump arrives on `direction` like any jump. Sim-rule changes
//    alongside (no further schema): ModVal counts the hops in all, not the
//    extra hops (resolveJumpHops), and the client no longer marks the
//    systems passed through explored. No input or message kind changes.
//    The derived wire schema fingerprint changes (624186b4119d5d2b ->
//    34e9ddc679dcfa8f), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a tractor's pull or brake is the SHOT's
//    (reference "A tractor shot that starts outside the pull range and
//    crosses inside it (the hub's extra, KB), wave 52"). One new
//    serializer-registered component, TractorShot (ship/death_plugin.ts:
//    'pull' | 'brake'), latched on the shot entity by its first unit that
//    moves a hull and obeyed by every later unit. Sim-rule change
//    alongside (no further schema): TRACTOR_PULL_RANGE 450 -> 495 (a still
//    hull is held at 490 px, wave 52). No input or message kind changes.
//    The derived wire schema fingerprint changes (34e9ddc679dcfa8f ->
//    9de999c5881f0046), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the `nebulaExplored` input kind (a nëbu's
//    OnExplore, resolved on the owning client when its map finds the
//    nebula visible, carried as bit deltas —
//    missions/nebula_explored_record.ts applyNebulaExplored). A new union
//    member of SimulationInputType; every existing kind is unchanged. The
//    derived wire schema fingerprint changes (9de999c5881f0046 ->
//    e2aac6975801120c), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump, and NO schema change: the arrival grace
//    is gone (maintainer's ruling #385; reference "Jump chaining edge
//    cases and an arrival inside the no-jump zone ...", wave 45, finding
//    2). HyperspaceArrival keeps its `{at: number}` codec but now marks an
//    arrival OUTSIDE the ship's no-jump zone whose held-key decision is
//    pending: the first jump press after it (any state but 'start') is not
//    refused by the zone, and any press takes it off; there is no 3 s
//    clock, and an arrival inside an enlarged zone gets none. Sim-rule
//    change only: the derived wire schema fingerprint is unchanged
//    (e2aac6975801120c), so the join gate does not keep the builds on
//    either side of it apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): docking replenishes (Matthew's ruling,
//    2026-11-27: "Docking an escort with ammo (including fighters) should
//    replenish the ammo, for now at least."). The serializer-registered
//    Hangar component (the nested-bay change above) is gone: a fighter
//    that docks is only the round credited back to its carrier's bay, and
//    relaunches as a fresh hull with a full magazine and a full bay of its
//    own. Sim-rule changes alongside: a launch no longer restores a docked
//    fighter's magazine nor re-points its still-deployed wing, and a
//    nested fighter whose carrier is gone docks at the player's ship
//    credited to nothing (no sister-record credit). No input or message
//    kind changes. The derived wire schema fingerprint changes
//    (e2aac6975801120c -> 012d2e220f2f71b8), and the join gate keeps older
//    and newer builds apart.
//    Also under 8, no further bump, and NO schema change: the Refuel
//    Trader rescue (reference "The Refuel Trader rescue, stock përs 225 /
//    mïsn 141", 2026-11-27). One new serializer event, RescueBoardedEvent
//    (`{energyTransfer}`, encounters/rescue_board.ts; host -> display only,
//    like the other boarding events); no component, field, input kind or
//    message kind changes. Sim-rule changes alongside: a përs-replacing
//    (deferred auto-abort) rescue ship spawns WAITING (live, held still)
//    instead of a hulk; the accept's swap moves every target lock on the
//    përs hull to its replacement; the owner's board of such a ship opens
//    no plunder session (it writes the boarded record directly). The
//    derived wire schema fingerprint is unchanged (012d2e220f2f71b8), so
//    only the build stamp keeps the builds on either side of it apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): Jettison Cargo (reference "Jettison cargo, wave
//    55"). The new `jettisonCargo` input kind (no payload), applied to the
//    SENDER's own ship only (nova_plugin/ship/jettison_cargo.ts
//    applyJettisonCargo): the hold empties, and each mission whose cargo
//    was aboard is marked failed with the new SimFailCause literal
//    'jettison' (player/player_state_plugin.ts), whose failure changes no
//    record and shows no FailText. One new bridge event,
//    CargoJettisonedEvent (`{missionFailed}`), for the display's status
//    line and cargo box. No message kind changes. New union members, so
//    the derived wire schema fingerprint changes (012d2e220f2f71b8 ->
//    67ff6c826e092635), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): one escort, one live copy (the escort double of
//    2026-11-27). One new serializer-registered component, EscortIdentity
//    (`{id}`, player/player_escort.ts: the uuid a player escort had the
//    first tick it was marked), stamped on every player escort by the new
//    EscortIdentitySystem (escorts/player_escort_plugin.ts) and carried
//    with the entity through every carry, roster, re-insertion record and
//    save. Sim-rule change alongside: a second LIVE copy of one identity
//    under the same owning peer (MultiplayerData.owner) is deleted on the
//    tick it appears (the original kept, else the lowest uuid). No input or message kind changes. The derived wire schema
//    fingerprint changes (67ff6c826e092635 -> 3a6d49a035638325), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the sÿst Person list's arrival roll (stock
//    S7evyn came out empty; reference wave 43: a 100% person in a
//    trafficless system is there at once). One new optional field on
//    the serializer-registered NpcSpawner's PersSpawnEntry, `listed`
//    (spawn/npc_spawn_plugin.ts: the person is named by the system's own
//    Person list). Sim-rule change alongside: when a system is populated
//    (genesis, or a seeded room's first entrant) each listed person the
//    bits admit is rolled once at their percent, whatever the traffic
//    (spawnListedPersons). No input or message kind changes. The derived
//    wire schema fingerprint changes (3a6d49a035638325 ->
//    5e883b17be46131c), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): NPC hypergate traffic (reference "NPC hypergate
//    traffic, wave 60"). NpcState gains the mode literal 'gate' (flying
//    into a hypergate to leave by it) and the optional field
//    `departHeading` (the emergence angle a ship that came out of a gate
//    flies away along). Sim-rule changes alongside (npc/npc_hypergate.ts):
//    a respawn of a gövt Flags2 0x0040 govt comes out of the system's
//    working hypergate (a govt with neither flag on a roll) and leaves at
//    once; traders of a 0x0020 govt no longer stop at gates, a 0x0040
//    govt's go into them, and a 0x0040 warship leaves by one. No input or
//    message kind changes. The derived wire schema fingerprint changes
//    (5e883b17be46131c -> 5228b7f1a5a94f40), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): room rules and the engine limits. The new
//    server-authored `roomRules` input kind (`{rules: {limits:
//    'original' | 'novajs'}}`, nova_plugin/core/room_rules.ts), logged by
//    the relay in a room's first record beside `roomSeed` and dropped from
//    any non-server peer like it; it sets the new serializer-registered
//    RoomRules component on the 'room rules' entity. One more new
//    serializer-registered component, ShotFamilyBudget (a number,
//    core/engine_limits.ts), on submunitions under a rule with a family
//    budget. Sim-rule changes alongside: the projectile, beam and system
//    ship caps follow the room's `limits` rule (Original, measured in
//    waves 58 and 60: 128 projectiles, 64 beams with a refused beam
//    costing its reload, 55 ships besides the pilots' for NPCs and bay
//    launches and 64 in all for planet defenders; NovaJS: a soft cap for
//    submunitions, a hard cap for directly fired shots and beams, a
//    per-shot family budget, and its own ship caps), and a full system
//    refuses NPC arrivals (traffic through the edge or a hypergate,
//    fleets, reinforcements, persons, listed persons), planet defenders
//    and bay launches (the bay keeps its fighter). No message kind
//    changes. The derived wire schema fingerprint changes
//    (5228b7f1a5a94f40 -> fcce7ad2bfc8f5bf), and the join gate keeps older and
//    newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the set operator `Txxx` (rename the player's
//    ship) in flight. The in-flight set-string effects
//    (missions/mission_accept.ts SET_STRING_EFFECT_PROPS — carried by the
//    accept, refusal, abort, missionSetString, captureShip and
//    stellarSetString records) gain the optional field `shipName`: the
//    name the owning client picked from the T's STR#, applied (cleaned)
//    to the hull the player ends up in. No input or message kind
//    changes. The derived wire schema fingerprint changes
//    (fcce7ad2bfc8f5bf -> 0bacfbdb2cbfd802), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump, and NO schema change: boarding live
//    mission ships (reference "Boarding live mission ships, wave 61").
//    Sim-rule changes only (encounters/rescue_board.ts missionShipBoard):
//    the special ship of a running, unfailed mission is never plundered,
//    captured or stowed, whatever its ShipGoal; its first board past the
//    gate is the PickupMode-2 retrieval (any goal now), the deferred
//    rescue, or a SILENT board that spends it (objective flag plus the
//    existing Boarded record), and every later press is refused before
//    the range and alignment gates; a failed mission's ship plunders as
//    before. An in-flight abort now releases every special ship whatever
//    its ShipBehav (mission_ship_release.ts). No component, field, input
//    or message kind changes: the derived wire schema fingerprint is
//    unchanged (0bacfbdb2cbfd802), so only the build stamp keeps the
//    builds on either side of it apart.
//    Also under 8, no further bump, and NO schema change: a dying ship
//    gets nothing back (ship/exploding_component.ts). Sim-rule changes
//    only: while a ship carries ExplodingComponent, ShipDisableSystem
//    takes neither exit (no self-repair at its rolled repairAt, no
//    outside-repair lift), the shield/armor/fuel recharges are suspended
//    (a defence ship, never disabled, no longer regenerates in its
//    explosion), a hail assist arriving at a wreck ends its errand
//    without repairing it, and the boarding gate treats a wreck as no
//    target. ExplodingComponent moved to a leaf module under the same
//    name. No component, field, input or message kind changes: the derived
//    wire schema fingerprint is unchanged (0bacfbdb2cbfd802), so only the
//    build stamp keeps the builds on either side of it apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the wormhole exit window (Matthew: "a
//    specific wormhole goes to the same destination for like 7
//    seconds"). The room rules gain a second rule, `wormholes:
//    'original' | 'novajs'` (core/room_rules.ts), so the `roomRules`
//    input's `rules` and the RoomRules component name it too (required:
//    the relay always writes the server's full rules). One new
//    serializer-registered component, WormholeWindow (`{destinationSpob,
//    randomDraw, until}`, travel/gate_transit_plugin.ts), on a wormhole's
//    planet entity. Sim-rule change alongside: under 'novajs', the
//    default, an entry into a wormhole within WORMHOLE_WINDOW_MS (7 s of
//    sim time) of the last one takes that entry's exit and draw, and
//    every entry restarts the window; 'original' draws every entry
//    afresh as before. The draw itself is taken on every entry either
//    way. No message kind changes. The derived wire schema fingerprint
//    changes (0bacfbdb2cbfd802 -> 510067b4be456582), and the join gate
//    keeps older and newer builds apart.
//    Also under 8, no further bump, and NO schema change: a departed
//    peer's `removePeer` is stamped just after its last logged record
//    when that is past the relay's next tick (rollback_relay.ts
//    departureTick, at most DEPARTURE_MAX_DEFER_TICKS out). A peer runs
//    PACING_LEAD_TICKS ahead of the relay, so a client that left on the
//    heels of its own last input (a wormhole entry is the `land` press)
//    was removed before that press everywhere else. Relay-only: the
//    record's shape is unchanged (fingerprint 510067b4be456582).
//    Also under 8, no further bump, and NO schema change: bay fighters
//    ordered home dock instead of orbiting their carrier (Matthew's
//    screenshot, 2026-11-28). Sim-rule change only (escorts/bay_plugin.ts
//    steerHome): ReturnAI flies an INERTIAL fighter at its carrier's
//    velocity plus what its cap leaves straight at it, burning along the
//    velocity error, where it used to hold the nose on the carrier at
//    full thrust (a circle of speed^2 / acceleration, 330-440 px for
//    every stock fighter); an inertialess fighter is steered as before.
//    No component, field, input or message kind changes: the derived wire
//    schema fingerprint is unchanged (510067b4be456582), so only the build
//    stamp keeps the builds on either side of it apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the carried clock (pilot/transition_prep.ts).
//    One new serializer-registered component, CarriedClock (`{leftAt?}`:
//    the old world's sim time when a carried ship left it), stamped by
//    the client on the player and every escort crossing into a fresh
//    world, so it rides the addEntity record. Sim-rule change alongside:
//    applying an addEntity whose entity carries it moves every carried
//    sim-time stamp (NpcState until/nextDecision/aggressorSince/departAt/
//    boardUntil/damageLoadAt/retreatSince/distressAt, Disabled repairAt,
//    SentHail at, and the rest of CARRIED_CLOCK_FIELDS) onto the world's
//    clock, keeping each timer's remaining duration (an unknown clock: all
//    lapsed), and drops the marker before the entity enters the world,
//    so no snapshot or delta ever holds it. No input or message kind
//    changes. The derived wire schema fingerprint changes
//    (510067b4be456582 -> 92c0d87c96099dc4), and the join gate keeps
//    older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): standoff attacks (reference "Standoff attacks
//    (shïp Flags2 0x0002)"). WeaponState gains the optional field
//    `turreted` (the weapon aims itself: wëap Guidance 3 / 4 / 7 / 8),
//    copied from the data when the weapon states derive, like `reach`.
//    Sim-rule changes alongside (npc/npc_steering.ts
//    standoffHoldDistance): a standoff hull holds 500 px, or 0.9 of its
//    shortest weapon's reach when nearer, and none at all when that
//    weapon is a fixed gun under 300 px or a turret under 160 px (it
//    attacks like any other hull). No input or message kind changes. The
//    derived wire schema fingerprint changes (92c0d87c96099dc4 ->
//    0a228911221214e6), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): standoff round 2 (reference "Standoff attacks,
//    round 2"). WeaponState gains the optional field `subReach` (how far
//    the weapon's submunition chain carries from the firing ship, when
//    farther than `reach`; ship/weapon_range.ts weaponEffectiveReach),
//    copied from the data with `reach`. Sim-rule changes alongside: a
//    standoff hull's band (npc/npc_steering.ts standoffBand) backs it off
//    3.7 s of top speed and then holds it anywhere within 0.9 of its
//    LONGEST weapon's reach, submunitions included unless it swarms,
//    crawling in from beyond (the 300 / 160 px cut-offs now read that
//    longest weapon); and submunitions of a wëap Flags2 0x0010 weapon
//    launch at the nearest valid target (combat/fire_weapon_plugin.ts
//    fireSubs). No input or message kind changes. The derived wire schema
//    fingerprint changes (0a228911221214e6 -> be7c635ec8bcb322), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (sim-rule change only): escorts land
//    with their player (Matthew 2026-11-28). On a player's LandEvent at an
//    ordinary stellar, EscortLandOrderSystem (escorts/
//    player_escort_plugin.ts) now removes every escort the gate sweep
//    would take, except a disabled one, on that tick and emits the
//    existing EscortLandedEvent for each, in uuid order; a disabled escort
//    gets the old EscortLandingComponent order and stays. Escorts no
//    longer fly down and land one by one. No component, field, event,
//    input or message kind changes: the derived wire schema fingerprint
//    is unchanged (be7c635ec8bcb322), so only the build stamp keeps the
//    builds on either side of it apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the jump brake (reference "The jump brake from
//    cruise (U8 follow-up)"). JumpState gains the optional field `brake`
//    (an inertial hull's jump-brake deceleration, px/s², fixed on the
//    sequence's first tick from its speed). Sim-rule change alongside
//    (travel/jump_plugin.ts JumpSequenceSystem): a jumping ship no longer
//    stops in a fixed 0.9 s while turning to the destination; an inertial
//    hull sheds speed at max(speed / 3.2 s, 30 px/s²) along its own
//    velocity and swings round to face retrograde until it is down to
//    60 px/s, then turns for the destination (an inertialess one holds
//    its heading and brakes at its own acceleration to 60 px/s), and the
//    4.8 s clock starts at 60 px/s; an NPC departure brakes the same way.
//    No input or message kind changes. The derived wire schema
//    fingerprint changes (be7c635ec8bcb322 -> 433672e61b70cbda), and the
//    join gate keeps older and newer builds apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): Request Assistance's refuel and repair
//    (reference "Request Assistance: the refuel and the repair
//    (assistfuel)"). AssistingComponent's optional `fuel` (an amount
//    to add) is replaced by optional `fuelTo` (the level to fill to);
//    one new serializer event, AssistCompleteEvent (`{helper, repair}`,
//    encounters/hail_plugin.ts; host -> display only, the status line).
//    Sim-rule changes alongside: a helper does ONE errand, a repair for
//    a disabled client (armor to just over the disable line, nothing
//    else) or a fuel transfer to the next whole jump (free and paid
//    alike) at 30 units a second while it is within 100 px (was 300),
//    keeping station at its client's velocity; free help no longer fills
//    armor, shield and fuel to max. No input or message kind changes.
//    The derived wire schema fingerprint changes (433672e61b70cbda ->
//    a89451263799a727), and the join gate keeps older and newer builds
//    apart.
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): escorts cloak with their leader (reference
//    "Escort cloaking (escortcloak)"). NpcState gains three optional
//    fields: `cloakSwitchAt` (when a formation follower's cloak next
//    switches to match its leader's, npc/escort_cloak.ts), `areaCloak` (a
//    deviceless follower caught in its leader's oütf 0x1000 area cloak:
//    uncloaked, the display shimmers it) and `leaderWasCloaked` (the
//    area cloak catches only at the leader's cloak onset), and
//    CloakActiveState the optional `held` (a follower's cloak held on for
//    its leader: its device drains to 7 % and never drops it). Sim-rule
//    changes alongside (npc/npc_cloak.ts updateNpcCloak): a follower with
//    a cloaking device cloaks 0.7 s after its leader, while it holds
//    formation within 300 px, and drops it 1.25 s after the leader does
//    or 0.37 s after an order out of formation; a 0x0800 hull is cloaked
//    as a follower whatever its leader does; an NPC fleet escort with no
//    device is cloaked by its lead's area cloak; and
//    DropCloakedTargetSystem keeps a lock on a cloaked ship of the
//    targeter's own flock. No input or message kind changes. The derived
//    wire schema fingerprint changes (a89451263799a727 ->
//    3db2d82e95ba0da8), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a deviceless escort loses its cloaked leader
//    (reference "A deviceless escort following a cloaked leader
//    (cloakfollow)"). NpcState gains four optional numbers:
//    `leaderCloakedAt` (when the follower first saw its leader cloaked),
//    `lostGoalX` / `lostGoalY` (the point it flies to and holds once it has
//    lost the leader) and `leaderBackAt` (when the lost leader decloaked).
//    Sim-rule change alongside (npc/lost_leader.ts, called from
//    FormationSystem): a formation follower with no working cloaking device
//    of its own, not cloaked itself and not in the area-cloak shimmer,
//    loses a cloaked leader 1.85 s after first seeing it cloaked, brakes
//    where it is, and whenever the leader is more than 365 px off flies to
//    the leader's position and stops there; 1.25 s after the leader
//    decloaks it takes up formation again. No input or message kind
//    changes. The derived wire schema fingerprint changes
//    (3db2d82e95ba0da8 -> 9b7a8cd9ad9f708e), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): NPC-caused reinforcement calls (Forgejo #382,
//    reference "R19 an NPC of the fleet's side in a fight with ANOTHER
//    NPC, wave 33" and "R19 in NPC fights", waves 34-37).
//    ReinforcementCall gains the optional number `npcCalledAt` (sim time
//    of the system's last NPC-caused call: its per-system cooldown,
//    ReinfIntrval x REINFORCEMENT_NPC_CALL_DAY_MS). Sim-rule change
//    alongside (spawn/reinforcements.ts considerCall): an NPC of the
//    fleet's side hit by, or attacked by, an NPC off that side calls the
//    fleet when the attackers' plain Strength x 200 exceeds the fleet
//    govt's MaxOdds x the side's, once per sim-time cooldown per system,
//    and the fleet takes the attacker as its aggressor. No input or
//    message kind changes. The derived wire schema fingerprint changes
//    (9b7a8cd9ad9f708e -> 77769a52b6163052), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a formation follower settled on its station is
//    carried at its leader's speed (reference "Escorts and a fast leader
//    (fastlead)"). Formation gains the optional boolean `carried`. Sim-rule
//    change alongside (npc_formation.ts steerFormation, FormationSystem,
//    the new FormationCarrySystem): an inertial follower on RCS inside the
//    slot dead band whose velocity is within 5 px/s of its leader's flies
//    at the leader's velocity, set outright each tick, with its top speed
//    lifted to it, until it leaves the band or the RCS regime. No input or
//    message kind changes. The derived wire schema fingerprint changes
//    (77769a52b6163052 -> 7b0808e30843eb9f), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): an NPC's hypergate arrival is staged so the gate
//    opens before the ship comes out (reference "NPC hypergate traffic,
//    wave 60", "What an arrival looks like"). NpcSpawner gains the optional
//    array `gateArrivals` (NpcGateArrivalType: gate uuid, `emergeAt`,
//    `heading`, the hull `ship`, and a düde's `{aiType, govt}` or a whole
//    FleetSpawn). Sim-rule change alongside (spawn/npc_spawn_plugin.ts
//    NpcRespawnSystem, gateEmergeTime, emergeGateArrivals): a respawn drawn
//    through a gate is recorded there and inserted GATE_ARRIVAL_LEAD_MS
//    (2 s) later, or GATE_ARRIVAL_SPACING_MS after another pending at that
//    gate; a staged arrival counts against the population target; a room
//    seed clears them. No input or message kind changes. The derived wire
//    schema fingerprint changes (7b0808e30843eb9f -> 2992b2f06a17a913),
//    and the join gate keeps older and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): what a cloaked pilot may do (reference "What a
//    cloaked player can do (cloakland)"). CloakActiveState gains the
//    optional number `since` (sim time of the pilot's last cloak toggle,
//    or of a drop by drain, hit or jump). Sim-rule changes alongside: from
//    CLOAK_ENGAGE_MS after the cloaking `u` until CLOAK_DISENGAGE_MS after
//    the decloaking one (ship/cloak_plugin.ts cloakBlocksPilot) `l` only
//    selects and answers "Disengage cloaking device first." (a new
//    LandingBlockedEvent reason, `cloaked`) and `b` does nothing; a
//    cloaked pilot's jump drops the cloak as it starts. The display opens
//    no comm channel for a cloaked pilot. No input or message kind
//    changes. The derived wire schema fingerprint changes (2992b2f06a17a913
//    -> 8a3f7be0e3aad666), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): stray fire from a player's side (reference
//    "Stray shots and hostility (strayshot)"). NpcState gains three
//    optional fields: `strayFrom` (the player-side ship whose strays are
//    being timed), `strayStart` and `strayLast` (its first and latest
//    stray hit in the current run of them). Sim-rule change alongside
//    (npc/stray_fire.ts, NpcAggressionSystem): a player-side hit provokes
//    an NPC at once only when it is aimed at it (or comes from an enemy
//    govt); a stray provokes only once that shooter's strays have kept
//    coming, no pause over 2 s, for 3.7 s (6.5 s for an AI 4); and a
//    player-side hit now calls the reinforcement fleet only when it
//    provoked (an NPC's hit keeps #382's NPC-caused rule). No input or
//    message kind changes. The derived wire schema fingerprint changes
//    (8a3f7be0e3aad666 -> f63f304a07489e82), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): point defense covering the fleet (Matthew:
//    "Escorts should collaboratively try to shoot down threats with their
//    point defense"; reference "Point defense covering the fleet
//    (pdcover)"). The room rules gain a third rule, `pointDefense:
//    'original' | 'novajs'` (core/room_rules.ts), so the `roomRules`
//    input's `rules` and the RoomRules component name it too (required:
//    the relay always writes the server's full rules). Sim-rule change
//    alongside (combat/flock.ts pointDefenseCovers, point_defense.ts): a
//    point defense also shoots a missile aimed at a ship it COVERS: its
//    flock's leader under 'original' (measured: escorts cover their
//    leader, the player or an NPC fleet's lead, and nobody else covers
//    anyone), any ship of its
//    flock under 'novajs', the default; and a missile launched by a ship
//    of its own flock is never prey. No component, input or message kind
//    is added. The derived wire schema fingerprint changes
//    (f63f304a07489e82 -> 2ed36329b0c6cddb), and the join gate keeps
//    older and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a mïsn ShipBehav 0 special ship stays sworn to
//    its owner (Matthew's playtest: ARPIA's Pirate Raid III raiders went
//    passive). MissionShipComponent gains one optional boolean,
//    `attacksOwner`, set at spawn for ShipBehav 0. Sim-rule change
//    alongside (NpcDecisionSystem): the owner is always among such a
//    ship's targets, beside its recorded aggressor (the nearer is fought,
//    whatever the odds), so another ship's attack, or an allied-defender
//    pull, no longer leaves it patrolling once that fight is over; and
//    the hostility rule (styleForTarget tier 3, the escorts' isHostileTo)
//    reads it as attacking its owner throughout. No input or message kind
//    changes. The derived wire schema fingerprint changes
//    (2ed36329b0c6cddb -> 396196c2945b0a28), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): düde Flags 0x0100, "ships of this dude type
//    can't be hit by the player and their shots can't hit the player"
//    (ARPIA's Spaceball interference ships). A new marker component,
//    ImmuneToPlayer (ship/immune_to_player.ts), serializer-registered;
//    the NpcSpawner's DudeSpawn entries and its gate arrivals' `dude`
//    gain an optional `immuneToPlayer`. Sim-rule change alongside
//    (projectile_plugin.ts projectileMayStrike, beam_plugin.ts): a
//    player-side projectile or beam passes through a marked ship and a
//    marked ship's through a player-side ship; blasts still land. No
//    input or message kind changes. The derived wire schema fingerprint
//    changes (396196c2945b0a28 -> 7859dc75bdb77dd7), and the join gate
//    keeps older and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): `f` with nothing targeted (Matthew: "should
//    tell escorts to generally go attack things that are iff hostile to
//    the player"; reference "Untargeted attack order (fnotarget)").
//    EscortCommandState gains an optional `untargeted: true` (an attack
//    order given with no target), whose `target` is then the hostile the
//    escort is engaging rather than the player's pick. Sim-rule change
//    alongside (escort_command_plugin.ts, UNTARGETED ATTACK): such an
//    escort goes after the owner's iff-hostile ships one after another
//    and keeps formation while there are none. No input or message kind
//    changes. The derived wire schema fingerprint changes
//    (7859dc75bdb77dd7 -> 9bb7dc12f9a03072), and the join gate keeps
//    older and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): scanners buzz ship after ship (Matthew's
//    playtest: a Fed patrol boat "trying to hold position over my ship";
//    reference "Scanner behaviour after a scan (scanhover)"). NpcState
//    gains an OPTIONAL `scanLast` (npc/npc_component.ts: the ship an
//    interceptor buzzed last, or sits by), and `scanTarget` may now name
//    an NPC. Sim-rule changes alongside (contraband_target.ts
//    chooseScanTarget, contraband_scan.ts, npc_steering.ts steerBuzz): an
//    AI 4 flies through each ship in turn at top speed, NPCs and derelicts
//    included, and sits (40 px, at rest) only by a scanned player ship that
//    is the one ship there. No input or message kind changes. The derived
//    wire schema fingerprint changes (9bb7dc12f9a03072 ->
//    1dcf1b3515588180), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): ammo-only warships count as armed only while
//    their ammo > 0 (reference U1, 2026-11-30). WeaponState gains an
//    OPTIONAL `ammoOutfits: string[]` (ship/weapons_state.ts: sorted
//    ammo-outfit ids in OutfitsStateComponent feeding an ammo-using non-bay
//    weapon). Sim-rule change alongside (npc/on_sight.ts isArmed /
//    entityArmed, npc/npc_decision.ts): an ammo-using weapon only counts as
//    arming its ship while at least one of its ammoOutfits has count > 0, so
//    a dry ammo-only warship reads yellow and stops hunting on sight the
//    tick its last round is spent. No input or message kind changes. The
//    derived wire schema fingerprint changes (1dcf1b3515588180 ->
//    c0523c809db84fa0), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): the Mass Trick (Matthew 2026-11-30: "Let's
//    allow this by default, with a setting to prevent it"; reference
//    "Selling cargo expansions below zero (masstrick)"). The room rules
//    gain a fourth rule, `massTrick: 'original' | 'prevent'`
//    (core/room_rules.ts), so the `roomRules` input's `rules` and the
//    RoomRules component name it too (required: the relay always writes
//    the server's full rules). Rule change alongside, in the outfitter
//    (spaceport/outfitter_rules.ts canSellOutfit, outfitter.ts
//    dropFreightOverHold): under 'original', the default, a hold-granting
//    outfit sells whatever is aboard, the hold may go negative and freight
//    that no longer fits is destroyed; 'prevent' keeps the old refusal. No
//    component, input or message kind is added. The derived wire schema
//    fingerprint changes (c0523c809db84fa0 -> 6002ccd4b2ef0c84), and the
//    join gate keeps older and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): bay fighters JOIN an afterburning carrier
//    (Matthew 2026-11-30: Hayai launched on the burner "lagging behind,
//    while in original Nova, they join formation successfully"; reference
//    "Fighters joining an afterburning carrier (fighterjoin)"). Formation
//    gains an OPTIONAL `joining` (npc/npc_formation.ts), set on a bay
//    launch. Sim-rule change alongside (npc_formation_system.ts
//    FormationSystem / FormationCarrySystem, formationJoinSpeedCap): until
//    it is first carried, a joining fighter's top speed is its carrier's
//    speed plus its own, so the speed it inherits is not bled off before
//    it reaches its slot; any bail from station-keeping ends the join. No
//    input or message kind changes. The derived wire schema fingerprint
//    changes (6002ccd4b2ef0c84 -> 58958fbab3b28baf), and the join gate
//    keeps older and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a repeated targeted `f` is the same order
//    (Matthew 2026-11-30: a repeat order plays no audio in the original;
//    reference "Repeated targeted f (refsound)"). EscortCommandState gains
//    an OPTIONAL `named` (player/escort_command.ts): the victim a targeted
//    attack named, kept once the order hands over to the untargeted rule
//    at that victim's disable. Sim-rule change alongside
//    (escort_command_plugin.ts EscortCommandInputSystem): `f` on the
//    victim an escort's attack already names (attackNamedVictim) leaves
//    the escort as it is, rather than re-arming the attack. No input or
//    message kind changes. The derived wire schema fingerprint changes
//    (58958fbab3b28baf -> e095917b802d5651), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): a bay whose fighters were all out takes them
//    back after a jump (Matthew 2026-11-30: six Sigma Vipers launched in
//    Sol and recalled in Alphara refilled nothing). BayFighter gains an
//    OPTIONAL `ammoOutfit` (ship/bay_fighter_component.ts): the ammo
//    outfit the launch spent, recorded by WeaponsSystem (combat/
//    weapon_plugin.ts noteFighterAmmo) and staged with the fighter
//    (spawn/entity_data_loader.ts). Sim-rule change alongside (escorts/
//    bay_plugin.ts refundFighterToBay): a docking whose carrier holds no
//    entry for any outfit feeding the bay puts the round back into the
//    recorded outfit as a new entry, while the carrier still mounts the
//    bay. No input or message kind changes. The derived wire schema
//    fingerprint changes (e095917b802d5651 -> afeb5b1a771ca132), and the
//    join gate keeps older and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): player auto-respawn becomes the Enhancements
//    toggle "Respawn after death" (Matthew 2026-11-30: "Otherwise, it
//    kicks the player back to the main menu with no pilot loaded";
//    reference "The player's death (death)"). One new serializer- and
//    delta-registered player component, NoRespawn (`{}`, a marker:
//    nova_plugin/player/respawn.ts), stamped on the player's ship by
//    every insertion record when the toggle is off and carried across a
//    change of hull (PLAYER_STATE_COMPONENTS). Sim-rule change alongside
//    (ship/death_plugin.ts PlayerDeathSystem): a dying player ship with the
//    marker leaves the world at its DeathEvent instead of respawning, on
//    every peer at the same tick; its client then leaves the room (the
//    ordinary removePeer takes its escorts). No input or message kind
//    changes: the toggle only changes on the title, so the insertion
//    record is the only carrier. The derived wire schema fingerprint
//    changes (afeb5b1a771ca132 -> b0a92eee3ec74ddd), and the join gate
//    keeps older and newer builds apart.
//
//    Also under 8, no further bump: the desync hash FUNCTION changes
//    (nova_ecs world_hash.ts hashWorld streams each entity's state into
//    FNV-1a as typed binary instead of hashing its JSON text), so every
//    STATE_HASH_INTERVAL hash differs from an older build's for the same
//    world. World state, every message kind and the wire schema are
//    unchanged: the fingerprint stays b0a92eee3ec74ddd, so the schema gate
//    does NOT keep the two builds apart; the build-stamp handshake
//    (common/version_handshake.ts) does. Hashes recorded by older builds
//    (desync dumps, traces) are not comparable with this build's.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes; perf PR #392): WIRE SNAPSHOT CONTENTS shrink
//    with no schema change. Hit/hurt/blast hulls are no longer carried
//    (they were resting geometry) and neither are, on projectiles, their
//    Projectile id, Guidance, MovementPhysics, CollisionHitter,
//    CollisionVulnerability, VulnerableToPD, AnimationComponent (with a
//    CreateTime) and an undamaged PD-vulnerable shot's Shield/Armor; on
//    beams their CollisionHitter; on asteroids their DecoyTarget: the
//    restoring world re-derives every one (core/entity_factory.ts
//    conditional derivers; hulls posed from MovementState). New marker
//    components ProxFuse (projectiles with a proximity fuse) and
//    BlastRadius (a projectile blast's radius) are wire-derived or carried
//    as plain JSON. CreateTime and Source now cross only through their
//    serializer-registered codecs. Sim-state changes alongside: planets
//    and other non-ships no longer carry IonizationColor or TargetIndex,
//    so every room's desync-hash input changes. A snapshot from an older
//    build restored by this one, or the reverse, would fork (an older
//    build cannot rebuild what is now omitted). The derived wire schema
//    fingerprint does NOT move (still b0a92eee3ec74ddd), so the schema
//    join gate cannot tell the builds apart; the build-version handshake
//    (common/version_handshake.ts shouldAdmitClient) is what keeps them
//    out of one room.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): sim rule only, a beam's ON-SCREEN life is
//    floored at one original frame (combat/beam_plugin.ts
//    beamOnScreenDuration: max(Count + tail at the shot's clock,
//    ORIGINAL_FRAME_MS)), so a continuous Reload-0 Count-1 beam is alive
//    at the end of every tick instead of every other one (the beam
//    flicker, Matthew 2026-12-12). Count-1 beams now expire a tick later
//    (and a beam submunition fires at that tick); their damage window is
//    unchanged. No component, field, input kind or message kind changes,
//    so the derived wire schema fingerprint is unchanged (still
//    b0a92eee3ec74ddd); the desync-hash input of any room with such a beam
//    changes, and the build-version handshake keeps older and newer
//    builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes; Matthew 2026-12-12, "Yes, move the autopilot
//    into the sim"): the tap-to-land autopilot moves into the simulation
//    (nova_plugin/travel/autopilot_plugin.ts). One new input kind,
//    `autopilot` (`{target: string | null}`: a stellar's uuid starts it
//    and selects the stellar, null stops it), a new union member of
//    SimulationInputType; and one new serializer-registered component,
//    Autopilot (`{target, heading, throttle, landIn}`, player/
//    autopilot_state.ts) on the autopiloted ship, so rollback snapshots,
//    wire baselines and the desync hash carry it. Sim-rule changes
//    alongside: AutopilotSystem flies the ship every tick from synced
//    state and presses 'land' through AttemptLandingSystem (which now
//    also answers AutopilotLandPressEvent); the player's own movement
//    controls and any analogControl input end it, as do a disabled,
//    exploding or jumping ship, a vanished stellar, an unlandable one
//    (after its one press) and the LandEvent. The client no longer sends
//    per-tick analogControl / 'land' records while autopiloting (the old
//    client loop's inputs, which every peer applied as plain input, are
//    gone). Every existing input and message kind is unchanged. The
//    derived wire schema fingerprint changes (b0a92eee3ec74ddd ->
//    36946b2ab818ceaa), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): bring-your-own game data (docs/byo_data.md).
//    joinRequest gains an OPTIONAL `data` — the joiner's game-data
//    fingerprint and per-plug-in summary (novaparse data_fingerprint.ts:
//    a digest of the resources the loader LOADS, so a Mac fork plug-in
//    and its .rez copy match) — and the relay pins each room to one data
//    set: a room the server archives is pinned to the server's own data,
//    any other room to its first joiner's, and a joiner with different
//    data is refused (joinRefused, the reason naming the plug-ins and
//    resource types that differ). A joiner that declares nothing is taken
//    to use the server's data. No input or message kind changes, no
//    sim-rule change. The derived wire schema fingerprint changes
//    (36946b2ab818ceaa -> 0bfa24538414d031, chained from the autopilot note
//    above), and the join gate keeps older and newer builds apart.
//
//    Also under 8, no further bump: the desync hash INPUT changes (#398).
//    Every STATE_HASH_INTERVAL checkpoint hash (stateHash), the archive's
//    reference hash and the incident tooling now use the SIMULATION
//    digest (nova_plugin/simulation_digest.ts): hashWorld's entity hash
//    combined with the simulation resources rollback snapshots already
//    carry (snapshot_policies.ts SIMULATION_RESOURCES: time, RNG state,
//    id counter), so an RNG or id-counter divergence is convicted at the
//    next checkpoint rather than once it reaches an entity. The hash is
//    still an 8-hex-digit string; no world state, input kind, message
//    kind or wire schema changes, so the derived wire schema fingerprint
//    stays 0bfa24538414d031 and the schema gate does NOT keep the builds
//    apart; the build-version handshake (common/version_handshake.ts)
//    does. Hashes recorded by older builds (desync dumps, traces) are not
//    comparable with this build's.
//
//    Also under 8, no further bump. PendingMissionJump carries a mission
//    ship's remaining delay and entry movement through snapshots and
//    input records. The schema gate separates incompatible builds
//    (0bfa24538414d031 -> 384a67be3c1a9fbc).
//
//    Also under 8, no further bump: ShipStart 1 mission ships arrive like
//    the original (reference wave 54, #412 / #413). A new component,
//    MissionArrivalBrake (the arrival speed and the brake's remaining
//    time), rides insertion records and snapshots beside
//    PendingMissionJump, and a mission's shipObjective gains an OPTIONAL
//    `arrived` (its batch has jumped in to the system the owner is in;
//    also in the pilot save, absent in older ones). The simulation rule
//    that goes with them (the arrival brake) is kept to one room by the
//    same gate: the derived wire schema fingerprint changes
//    (384a67be3c1a9fbc -> 5caecc7962b71a22).
//
//    Also under 8, no further bump: the shield bubble (shän ShieldImage,
//    reference wave 55). A new component, ShieldFlash (its strength and the
//    sim time of the hit; ship/shield_flash.ts), rides snapshots and the
//    desync hash while a bubble is up, on ships whose shän has the image
//    only (no stock ship). No input or message kind changes and no
//    sim-rule change; the derived wire schema fingerprint changes
//    (5caecc7962b71a22 -> bab608d71139a76f).
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): paint (oütf ModType 43, #309; reference "Paint,
//    bombs, the nonlethal bomb and the IFF scrambler", wave 55). One new
//    serializer- and delta-registered player component, ShipPaint (`{red,
//    green, blue}`, each 0-32; player/ship_paint.ts), absent while
//    unpainted, set at the outfitter and carried by the insertion record
//    and across a change of hull (PLAYER_STATE_COMPONENTS). Only the
//    display reads it. No input or message kind and no sim rule changes.
//    The derived wire schema fingerprint changes (with the bombs' below:
//    bab608d71139a76f -> cb20575d5545e744), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 8, no further bump (maintainer's standing ruling for
//    schema-only changes): bombs (oütf ModTypes 47 and 50, #309; the same
//    reference). One new serializer-registered component, BombFuses (bomb
//    outfit id -> ms left; ship/bomb_plugin.ts), on a player's ship with a
//    bomb aboard, and one new serializer event, BombExplodedEvent
//    (`{outfit, count, lethal}`; host -> display only). Sim rule alongside
//    (BombSystem): 8.4-10.0 s into a flight, one seeded draw a kind, a
//    bomb destroys the ship through ZeroArmorEvent and a nonlethal one
//    cuts its armor to a third; either is used up. A ship without one
//    draws nothing. No input or message kind changes. The derived wire
//    schema fingerprint changes (with the paint's: cb20575d5545e744),
//    and the join gate keeps older and newer builds apart.
//
//    Also under 8, no further bump, and NO schema change: the IFF
//    scrambler (oütf ModType 48, #309; the same reference). Sim rule only
//    (reputation/iff_scrambler.ts recordsSeenBy): a govt with a scrambler's
//    class no longer judges the record of the player carrying it, in NPC
//    targeting, the escorts' and stellars' enemy lists and a hail's
//    verdict. The derived wire schema fingerprint is unchanged
//    (cb20575d5545e744), so only the build stamp keeps the builds on either
//    side of it apart.
//
//    Also under 8, no further bump, and NO schema change: the send-ahead
//    lead follows each peer's connection (#362, send_lead.ts), 4 to 18
//    ticks (8 to 36 at 2x) where it was 4 for everyone, so records are
//    stamped further ahead of the relay's clock. Client pacing only. The
//    client now sends `inputLogRequest`, which none did before: for a tick
//    that never comes, twice a second, to time its empty answer. The relay
//    answers it as it always has. The derived wire schema fingerprint is
//    unchanged (cb20575d5545e744).
// 9: THE SETTLE WINDOW (#362, rollback_relay.ts SETTLE_WINDOW_MS): the relay
//    logs an input record at the tick its sender applied it on as long as
//    that tick is at most a second of real time behind the relay's clock,
//    where it used to move every record to a tick after its clock. So a
//    clock reading no longer says which records have arrived. tickSync and
//    catchUp carry a new REQUIRED `settled` beside their `tick`: `tick` is
//    the clock (pacing), and `settled` the last tick whose inputs are final,
//    every record through which was sent before the message. A peer confirms
//    by `settled` alone (checkpoint hashes, and how far it steps past what it
//    knows), keeps 360 ticks of history where it kept 240, and rolls back up
//    to the window plus its lead for a late record of another peer's. (The
//    lead itself, send_lead.ts, is now 4 ticks and half the round trip, and
//    a peer behind the clock stamps its own next tick.) The
//    derived wire schema fingerprint changes (cb20575d5545e744 ->
//    21f24e280547ea3b), which is what refuses a mixed room. The number goes
//    up as well because this is no schema-only change: the same `tick` with
//    the old meaning published hashes of timelines that could still change,
//    and an incident's log now holds final inputs only through its
//    `settledTick`.
//    Also under 9, no further bump: the relay settles what a stall of its
//    own held up only once it has read it (SETTLE_READ_FIRINGS), and sends
//    one more tickSync then. Nothing on the wire changes.
//
//    Also under 9, no further bump (maintainer's standing ruling for
//    schema-only changes): what a boarded ship yields comes from its data
//    (#305). A new component, Booty (ship/booty.ts: a düde ship's booty
//    Flags, a person's Credits and GrantClass items), serializer- and
//    delta-registered; the NpcSpawner's DudeSpawn entries and its gate
//    arrivals' `dude` gain an optional `booty`, its PersSpawnEntry an
//    optional `credits` and `grant`; a new bridge event, BoardGrantEvent.
//    Sim-rule change alongside (encounters/boarding_plugin.ts
//    BoardingGateSystem): a plunder session's money is the düde's 0x0040
//    or the person's Credits, a düde's cargo bit puts freight in the
//    hulk's hold as it is boarded, and a person's grant is added to the
//    boarder's outfits; all from hashes of the board's one seeded draw,
//    so the PRNG sequence is unchanged. No input or message kind changes.
//    The derived wire schema fingerprint changes (21f24e280547ea3b ->
//    caed03c3d082a0ee), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 9, no further bump: ordinary NPC traffic jumps in like the
//    original's (reference wave 55, #412). The arrival brake's component
//    is no longer a mission ship's alone: MissionArrivalBrake is now
//    ArrivalBrake (travel/arrival_brake.ts; the same two numbers), which
//    every düde ship, flët and përs that jumps in wears for its first
//    0.8 s, through snapshots and the wire. Sim rule alongside: such a
//    ship arrives 1,800-2,300 px from the system centre at 1,450 px/s
//    where it came in 1,000 px + 3 s of its own top speed out, at that
//    speed, and each arrival draws twice (bearing, distance) where it drew
//    once. No input or message kind changes. The derived wire schema
//    fingerprint changes (caed03c3d082a0ee -> ff28554b7b3c5f04), and the
//    join gate keeps older and newer builds apart.
//
//    Also under 9, no further bump (maintainer's standing ruling for
//    schema-only changes): a catch-up names the request it answers (#441).
//    joinRequest and catchUp gain an OPTIONAL `request`, which a peer sets
//    anew for each reconstruction (a join, or a resync with all its tries)
//    and the relay repeats; a reply with another one is ignored. catchUp
//    also gains an OPTIONAL `unclocked`, which only a relay driven by hand
//    (specs) sets: any other catchUp confirms its `settled` like a tickSync.
//    The derived wire schema fingerprint changes (ff28554b7b3c5f04 ->
//    04642f19b9ca234c), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 9, no further bump (the same ruling): a player's inputs can
//    go straight to the other players (#420, direct_inputs.ts). A new
//    message kind, `directInputs` (a room timeline and an input record),
//    which the server never sends, relays or acts on: it crosses only the
//    players' direct connections, in the socket's envelope and codec so that
//    what arrives is what the relay's copy holds. What it carries is
//    provisional; the relay's log decides (simulation_bridge_host.ts
//    integrateRemoteInputs). No input kind changes, and no sim rule. The
//    derived wire schema fingerprint changes (04642f19b9ca234c ->
//    9f14d673a736ac87), and the join gate keeps older and newer builds
//    apart.
//
//    Also under 9, no further bump: the setup of those direct connections
//    (#420, client/direct_connections.ts). Two message kinds: `directSignal`
//    (peer -> server: a room member's uuid and a DirectSignal) and
//    `directSignaled` (server -> that member: the sender's uuid, stamped by
//    the relay, and the same DirectSignal). THE ONE THING A PEER CAN HAVE
//    THE SERVER PASS TO ANOTHER PEER, and so a trust boundary of its own:
//    the relay (rollback_relay.ts passDirectSignal) passes on only the
//    DirectSignal shapes (hello, welcome, bye, an offer's or an answer's
//    session description, an address to try), only from a member of the
//    room to another member of it, never to the sender or the server, at
//    most DIRECT_SIGNAL_MAX_LENGTH bytes, and at most a bucket's worth per
//    sender (200, refilled at 20 a second; the sender's for as long as its
//    socket is open, in whatever rooms, and charged for what is dropped too). It touches neither the
//    clock nor the log. A client acts on one only when it came from the
//    server and the player has direct connections turned on. No input kind
//    changes, and no sim rule. The derived wire schema fingerprint changes
//    (9f14d673a736ac87 -> 67a3412ad28ffeef), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 9, no further bump (maintainer's standing ruling for
//    schema-only changes): the ships of a mission an in-flight `Sxxx`
//    starts (#303, reference wave 56). Every record that carries
//    SetStringEffects (an accept, a refusal, an abort, a mission set
//    string, a capture, a stellar set string) gains an OPTIONAL
//    `startedMissionShips`, the ShipStart 1 ships of its `missionsStarted`,
//    baked by the owner like an accept's `ships` and inserted after the
//    missions (mission_accept.ts insertStartedMissionShips). No input or
//    message kind changes. The derived wire schema fingerprint changes
//    (67a3412ad28ffeef -> 99aa540a1bbdc0bd), and the join gate keeps older
//    and newer builds apart.
//
//    Also under 9, no further bump (maintainer's standing ruling for
//    schema-only changes): the 2x jump clock (Matthew's ruling 2026-12-21,
//    reference "The jump sound at 2x (jumpsnd2x)" and "jumplen2x"). The
//    room speed reaches the simulation: a new server-authored input kind,
//    `roomSpeed` {speed: 1 | 2}, which the relay logs and broadcasts the
//    tick after its clock switches speed (rollback_relay.ts
//    activatePendingSpeed; a vote reverted before its boundary logs
//    nothing), and a new synced component, RoomSpeed {speed}, on the
//    entity 'room speed' that the record creates (nova_plugin/core/
//    room_speed.ts); a world that never saw one runs at 1x. JumpState
//    gains the optional `doubleSpeed` (true), latched when the jump clock
//    starts in a 2x room. Sim rule alongside (travel/jump_plugin.ts THE 2X
//    CLOCK): such a clock and every timed part of it (burn slot, hold,
//    latest burn, warp-up) is 2 x 4.209 / 6.078 = 1.385x longer in
//    simulation time, on every hull, and its warp-up sound event names
//    snd 129 instead of 128; a speed flip after the clock started changes
//    nothing for that jump. The roomSpeed message, the vote and the room
//    clock are unchanged. The derived wire schema fingerprint changes
//    (99aa540a1bbdc0bd -> a3c5e9f8e17a3c6c), and the join gate keeps older
//    and newer builds apart.

export const PROTOCOL_VERSION = 9;

/**
 * ===================================================================== * Trust model
 * ===================================================================== *
 * The single statement of who may say what and who checks it; the code
 * comments at each enforcement point refer here by item number. The
 * server is trusted. A client is not: anyone holding the current build
 * stamp (served publicly at /version) can open a socket and speak this
 * protocol, so every property below must hold against a hostile client.
 *
 *  1. IDENTITY is stamped by the relay. Whatever `peerId` a record
 *     carries on the wire is discarded: the relay (rollback_relay.ts)
 *     overwrites it with the socket uuid the record arrived on and
 *     clamps its tick to after the settled tick. No client can speak for
 *     another peer, or change a tick that has settled. (Within the settle
 *     window it can, and a hostile one could act on what it has already
 *     seen; the maintainer's ruling trusts it, 2026-12-19.)
 *
 *  2. SHAPE is validated at every receiving boundary, before anything
 *     is dereferenced: RollbackProtocolMessageType (this file) and
 *     InputRecordType / SimulationInputType (simulation_input.ts) via
 *     unwrapRollbackMessage. What fails to decode is dropped with a
 *     rate-limited warning (common/log_throttle.ts). Unknown fields are
 *     stripped, so junk is never logged, relayed or archived. Below the
 *     protocol, SocketChannelServer survives unparseable and
 *     invalid-UTF-8 frames and bounds the frame size.
 *
 *  3. The RELAY listens to ROOM MEMBERS only (sockets that sent
 *     `inRoom` for that room); limits each peer's `inputs` records in
 *     size (checked before decoding), inputs per record, and rate
 *     (per-socket token bucket shared across rooms, #473); takes
 *     stateHash reports only for checkpoint-aligned ticks at or near its
 *     own clock; and takes a desyncDump only from a peer it convicted or
 *     asked (the recorder then bounds what it writes and where:
 *     server/desync_recorder.ts). Client-to-client delivery does not
 *     exist: CommunicatorServer delivers a client's message to the
 *     server alone, whatever destination the client named. The relay is
 *     the single fan-out.
 *
 *  4. A CLIENT accepts rollback-protocol messages — inputs, inputLog,
 *     tickSync, catchUp, roomSpeed, desync, desyncDumpRequest — and room peer
 *     sets only from a source in `communicator.servers`
 *     (rollback_messages.ts, multi_room_communicator.ts). Every
 *     legitimate one is relay-originated, so an input record is only
 *     ever applied with a relay-stamped peerId (or none, in local play
 *     before any connection exists). Neither end hardcodes that set:
 *     the server ANNOUNCES it in the uuid frame that opens every
 *     connection (communicator_message.ts), and the client takes it
 *     from there alone (communicator_client.ts). It is empty until the
 *     announcement, so server-only traffic before it is refused; and
 *     only the socket's server end can send a uuid frame — the server
 *     drops any a client sends and re-wraps everything it relays as a
 *     sourced `message` — so no peer can name itself a server.
 *
 *  5. OWNERSHIP is enforced when a record is APPLIED, deterministically
 *     (simulation_input.ts). A peer owns its player ship and every
 *     entity it inserted — hired and carried escorts, mission ships,
 *     the NPCs it spawned — i.e. the entities whose ControlledBy.peerId
 *     or MultiplayerData.owner is that peer (browser.ts and the bridge
 *     stamp each of those with the client's uuid; bay-launched fighters
 *     inherit their carrier's owner). removeEntity, and addEntity over
 *     an existing uuid, need ownership of the target; a fresh addEntity
 *     may not declare another peer as controller or owner; removePeer
 *     and roomSeed (the room's seed, #140; also from a record with no
 *     peerId, local play) are accepted only from a server uuid (the
 *     announced set of item
 *     4; a world with no communicator falls back to the server's fixed
 *     'server', simulation_input.ts DEFAULT_SERVER_PEERS); nothing
 *     peer-authored may name the singleton. A server-stamped record,
 *     and a record with no peerId, is exempt. Every check reads only
 *     synced state, the stamped peer and that set (the same on every
 *     peer), so all peers drop or apply the same input on the
 *     same tick — the drop is itself deterministic.
 *     When a peer LEAVES, the relay's removePeer removes its player
 *     ship and escorts (and their fighters) and DISOWNS everything
 *     else it owned: MultiplayerData is cleared, and the ship is an
 *     ordinary world ship nobody may replace or remove by input
 *     (peer_departure.ts). Nothing a departed peer owned is ever
 *     transferred to another peer.
 *
 *  6. RECONNECT TOKENS (#354) let a client retire its OWN previous
 *     connection, nothing more. CommunicatorServer issues every
 *     connection a fresh token in its uuid frame — 256 bits from node's
 *     CSPRNG (crypto.randomBytes; never Math.random, never inside the
 *     simulation), sent on that socket alone, so no other peer ever
 *     sees it, and never logged. A client holds it in memory only
 *     (communicator_client.ts says why not localStorage) and presents
 *     it as the FIRST communicator frame of its next connection — the
 *     channel writes it the moment the new socket opens, ahead of
 *     everything else, and replays nothing queued for the dead
 *     connection (socket_channel_client.ts, #366); the
 *     server then retires the connection the token was issued to —
 *     closes it and emits its departure through the normal path, so
 *     every room sees the old peer leave (removePeer, item 5) before
 *     the new connection's own traffic is handled — and forgets the
 *     token (single use; a token also dies with its connection). A
 *     token presented later than the first frame, by the connection it
 *     belongs to, or unknown (wrong, spent, a restarted server's) is
 *     ignored, unanswered: the presenter proceeds as the brand-new
 *     connection it is and learns nothing about whether it existed. A
 *     token grants no IDENTITY: the presenter keeps its own new uuid
 *     (identity stays per socket, item 1), and nothing the retired
 *     connection owned is handed to it — its fleet leaves with it and
 *     the client re-inserts it as any peer inserts its own ships. What
 *     a stolen token buys is therefore exactly what the victim's own
 *     disconnect does; keeping it secret (one socket, memory, no logs)
 *     is what keeps it from being stolen.
 *
 * Deliberately NOT covered: the CONTENT of a peer's own inputs. A peer
 * may insert whatever it likes as its own (a hull with absurd stats,
 * an escort it never paid for). The rollback rooms are an input
 * exchange with integrity, not an anti-cheat layer; that would need a
 * server-authoritative economy, which is out of scope here.
 */

/**
 * One notable event in a peer's rollback machinery, for the black-box
 * ring included in desync dumps: state alone shows *what* diverged,
 * the rollback log shows *how the peer got there* (late records,
 * rollback depths, joins, resyncs).
 */
export interface RollbackLogEntry {
    /** e.g. 'rollback', 'lateRecord', 'join', 'resync', 'rewind'. */
    event: string;
    /** The peer's local tick when it happened. */
    atTick: number;
    /** Event-specific context (target ticks, record counts...). */
    detail?: Record<string, number | string>;
}

/**
 * A peer's state history around a desync, uploaded to the server for
 * offline analysis (see analyze_desync.mjs): full wire snapshots at
 * its recent checkpoint ticks, plus the rollback event log.
 */
export interface DesyncDump {
    /** The peer's tick when the dump was captured. */
    tick: number;
    /** The convicted checkpoint, when a desync triggered the dump. */
    desyncTick?: number;
    /** What simulated this: user agent or node version. */
    engine: string;
    checkpoints: { tick: number, snapshot: WireWorldSnapshot }[];
    rollbackLog: RollbackLogEntry[];
}

/** A room clock's speed multiplier: normal (1x) or double speed (2x). */
export type RoomSpeed = 1 | 2;

export const RoomSpeedType = new t.Type<RoomSpeed, RoomSpeed, unknown>(
    'RoomSpeed',
    (u): u is RoomSpeed => u === 1 || u === 2,
    (u, c) => (u === 1 || u === 2 ? t.success(u) : t.failure(u, c)),
    t.identity,
);

/** A peer's Caps Lock 2x speed vote and whether it is in space (#371). */
export interface SpeedVote {
    wantFast: boolean;
    inSpace: boolean;
}

export const SpeedVoteType: t.Type<SpeedVote, unknown> = t.strict({
    wantFast: t.boolean,
    inSpace: t.boolean,
});

/**
 * A joiner's game data (bring-your-own data, docs/byo_data.md): the
 * fingerprint of what its loader loaded, and the per-plug-in summary it
 * was computed from (novaparse data_manifest.ts PluginSummary: prefix,
 * resource count and digest, and the same per resource type), in load
 * order, so a refusal can name the plug-ins and resource types that
 * differ. A few KB; the per-resource lists stay with their owners.
 */
export interface DataDeclaration {
    fingerprint: string;
    plugins: {
        prefix: string, count: number, digest: string,
        types: { type: string, count: number, digest: string }[],
    }[];
}

const TypeSummaryType = t.strict({ type: t.string, count: t.number, digest: t.string });
export const DataDeclarationType: t.Type<DataDeclaration, unknown> = t.strict({
    fingerprint: t.string,
    plugins: t.array(t.strict({
        prefix: t.string, count: t.number, digest: t.string,
        types: t.array(TypeSummaryType),
    })),
}) as unknown as t.Type<DataDeclaration, unknown>;

/**
 * The room's clock speed and vote tally, announced on `roomSpeed` and
 * seeded on `catchUp`. Lives strictly in the clock/transport layer, never
 * in simulation state (#371).
 */
export interface RoomSpeedState {
    /** Speed in effect from `atTick` onward (1 or 2). */
    speed: RoomSpeed;
    /** Tick boundary at which `speed` takes (or took) effect. */
    atTick: number;
    /** In-space voters currently voting for 2x. */
    fastVotes: number;
    /** Total in-space voters currently in the room (landed peers excluded). */
    totalVoters: number;
}

export const RoomSpeedStateType: t.Type<RoomSpeedState, unknown> = t.strict({
    speed: RoomSpeedType,
    atTick: WireTick,
    fastVotes: WireTick,
    totalVoters: WireTick,
});

/**
 * Rollback protocol messages travel on the same room channel as the
 * legacy multiplayer messages, wrapped in a `rollback` envelope. The
 * legacy Message codec is a t.partial, so it decodes these as empty
 * messages and ignores them; likewise this side ignores everything
 * without the envelope.
 */
export type RollbackProtocolMessage =
    | { kind: 'inputs', record: InputRecord }
    /** A copy of an `inputs` record sent straight to another player (peer ->
     * peer, direct_inputs.ts; #420), never through the server. `timeline`:
     * the room's the sender was on (a catchUp's). */
    | { kind: 'directInputs', timeline: string, record: InputRecord }
    /** One step of setting up a direct connection (#420), for the room
     * member `to` (peer -> server). The relay passes it on as a
     * `directSignaled` when `to` is another member of this room, and not
     * otherwise; see DirectSignal. */
    | { kind: 'directSignal', to: string, signal: DirectSignal }
    /** A `directSignal` passed on (server -> the peer it named). `from` is
     * the socket it came from, stamped by the relay. */
    | { kind: 'directSignaled', from: string, signal: DirectSignal }
    /** The server's clock, broadcast periodically. `settled`: the last
     * tick whose inputs are final, a settle window behind it
     * (rollback_relay.ts). Every record for a tick at or before it was sent
     * before this message. */
    | { kind: 'tickSync', tick: number, settled: number }
    /** A peer's Caps Lock 2x speed vote and whether it is in space
     * (peer -> server, non-simulation control message, #371). Landed
     * peers (`inSpace: false`) do not vote. */
    | { kind: 'speedVote', wantFast: boolean, inSpace: boolean }
    /** The room's clock speed and vote tally (server -> peers, #371).
     * `tick` is the relay's current tick when sent; `speed` takes effect
     * at the `atTick` boundary so every client's RoomClock switches pace
     * at the same tick. */
    | {
        kind: 'roomSpeed', tick: number, speed: RoomSpeed, atTick: number,
        fastVotes: number, totalVoters: number,
    }
    /**
     * Ask the server for the input log from a tick; answered at once with
     * an `inputLog`, which the bridge integrates record by record. The
     * shipped client asks only for a tick that never comes, and times the
     * empty answer: its round trip to the relay, for the send-ahead lead
     * (simulation_bridge_host.ts probeRoundTrip). For the log itself, late
     * join and resync both go through `joinRequest`/`catchUp`, which carry
     * a baseline as well. The pair exposes nothing `joinRequest`
     * does not (the same log, to a room member only, server-stamped).
     * Removing it is a protocol change: bump PROTOCOL_VERSION with it.
     */
    | { kind: 'inputLogRequest', fromTick: number }
    | { kind: 'inputLog', records: InputRecord[] }
    /** Join: the input log up to the server's current tick, plus the
     * newest archived baseline when the server has one. The joiner
     * replays the log over the baseline (or the deterministic genesis
     * world when there is none). `fresh` asks for a baseline captured
     * NOW instead of the last periodic one: a resync replaying a
     * ~30s-stale baseline's log tail costs 1-2s of blocked rebuild,
     * while a fresh baseline's tail is just the transit window. */
    /** `schema`: the joiner's wire-schema fingerprint (wire_schemas.ts
     * liveWireFingerprint), so a relay built from a different schema
     * refuses the join instead of misreading every frame. REQUIRED
     * since protocol 7: a schema'd relay refuses a join that omits it
     * (rollback_relay.ts, "wire schema fingerprint missing"). Optional
     * in the codec only for the json rollback wire (wire_codec.ts
     * WIRE_ENCODING), which has no fingerprint on either end.
     * `systems`: the joiner's system-order hash (system_order.ts
     * systemOrderHash of its simulation world's systemNames, #155).
     * Compared, never gated on: the relay remembers the room's first
     * declaration and WARNS (joinWarning) on a different one.
     * `data`: the joiner's game data (DataDeclaration). GATED: the room
     * is pinned to one data set (the server's for an archived room, else
     * the first joiner's) and a different one is refused. Omitted means
     * "the server's files".
     * `request`: names the reconstruction that asks; the catchUp repeats
     * it. Retries and slow links leave replies in flight that nobody waits
     * for any more, and one of those must not be taken for the answer to a
     * later request: the log has moved on since it was built. */
    | {
        kind: 'joinRequest', fresh?: boolean, protocol?: number, schema?: string,
        systems?: string, speedVote?: SpeedVote, data?: DataDeclaration,
        request?: string,
    }
    /** The relay will not serve this joiner: its wire schema differs
     * (server -> peer). The peer gives up the join; nothing it sent
     * would have decoded alike on both ends. */
    | { kind: 'joinRefused', reason: string }
    /** The relay serves this joiner but saw something wrong with its
     * join (server -> peer, just before the catchUp): its system-order
     * hash differs from the room's (#155). The peer logs it and joins
     * anyway — the fingerprint gate is the refusal mechanism. */
    | { kind: 'joinWarning', reason: string }
    /**
     * The room refused one of this peer's insertions (server -> peer,
     * #354). Ownership is enforced when a record is APPLIED (Trust model
     * item 5), deterministically and therefore silently on every world;
     * the archive — the log's true simulation — reports each refusal it
     * applies, once, so the sender learns of it instead of desyncing
     * forever. `peer` is the identity the relay stamped the record with
     * (this peer's socket uuid at the time); `tick`/`seq` name the
     * record, `uuid` the refused entity, `input` the input kind
     * (addEntity, or missionShip for an acceptMission's ship). The peer
     * logs it and, when the refused entity is one it stamped with a
     * stale identity, re-stamps and re-enters (simulation_bridge_host.ts
     * handleRefusal).
     */
    | {
        kind: 'inputRefused', peer: string, tick: number, seq?: number,
        uuid: string, input: string, reason: string,
    }
    /** `tick` and `settled` as a tickSync's: the log holds every record
     * through `settled`, and what the relay had of the ticks after it.
     * `timeline`: the relay's log identity (rollback_relay.ts
     * `timeline`), new whenever the room's log starts over; a re-entry
     * compares it with the one it last joined (#354). `request`: the
     * joinRequest's, which this answers. Both optional in the codec only so
     * a test relay double may omit them. `unclocked`: this relay's clock is
     * driven by hand (specs): no tickSync will follow, so `settled` is no
     * reading to hold anything back by. */
    | {
        kind: 'catchUp', tick: number, settled: number, records: InputRecord[],
        baseline?: ArchiveBaseline, timeline?: string, request?: string,
        unclocked?: boolean,
        roomSpeed?: RoomSpeedState,
    }
    /** A peer's world hash for a settled tick (peer -> server). */
    | { kind: 'stateHash', tick: number, hash: string }
    /** The relay saw peers disagree about a tick's state
     * (server -> everyone). Non-canonical peers resync. `canonical`
     * is the relay's verdict, computed from timely voters only —
     * reports from clients running far behind the room's clock are
     * compared (and convicted) but get no vote. */
    | {
        kind: 'desync', tick: number, hashes: [string, string][],
        canonical?: string,
    }
    /** Ask a peer for its state history (server -> peer). Sent to a
     * healthy peer when the archive itself is outvoted, so the
     * incident record includes a canonical reference state. */
    | { kind: 'desyncDumpRequest' }
    /** A peer's state history for the incident record (peer ->
     * server). Diverged peers push this unprompted on conviction,
     * before resyncing discards the evidence. */
    | { kind: 'desyncDump', dump: DesyncDump };

/**
 * ===================================================================== * Wire validation
 * ===================================================================== *
 * `unwrapRollbackMessage` used to be a cast: `{rollback:{kind:'inputs'}}`
 * (no record) threw a TypeError inside an rxjs subscriber, which rxjs 7
 * rethrows on a macrotask — an uncaught exception, i.e. the server
 * process exiting on one message from any admitted client. Everything
 * the relay and the bridge act on now decodes through these codecs
 * first; a failure is dropped (and warned about, rate-limited so the
 * drop path is not itself a log flood).
 *
 * The snapshot-bearing messages (catchUp, desyncDump) are validated
 * STRUCTURALLY — entity/component tuple shapes, not component contents,
 * which the serializer decodes with its own codecs on restore. A full
 * deep decode of a megabyte baseline on every join would cost more
 * than it protects; both messages are server-trusted or gated by the
 * relay anyway (see simulation_bridge.ts and rollback_relay.ts).
 *
 * The snapshot's structural codec is nova_ecs's WireWorldSnapshotType,
 * whose component lists are ONE shared codec instance
 * (WireComponentListType): the socket schema's derivation
 * (wire_schemas.ts, with the world-independent registry of
 * wire_snapshot_components.ts) recognises the list by identity and
 * types each component's data — while the runtime gate here stays
 * structural, exactly as before.
 */

const ArchiveBaselineType: t.Type<ArchiveBaseline, unknown> = t.type({
    tick: WireTick,
    snapshot: WireWorldSnapshotType,
});

const RollbackLogEntryType: t.Type<RollbackLogEntry, unknown> = t.intersection([
    t.type({ event: t.string, atTick: t.number }),
    t.partial({ detail: t.record(t.string, t.union([t.number, t.string])) }),
]);

export const DesyncDumpType: t.Type<DesyncDump, unknown> = t.intersection([
    t.type({
        tick: WireTick,
        engine: t.string,
        checkpoints: t.array(t.type({
            tick: WireTick,
            snapshot: WireWorldSnapshotType,
        })),
        rollbackLog: t.array(RollbackLogEntryType),
    }),
    t.partial({ desyncTick: WireTick }),
]);

/**
 * What two players tell each other, through the relay, to set up a direct
 * connection between them (#420, client/direct_connections.ts). The only
 * thing a player can have the server pass to another player, so it is narrow:
 * these shapes and nothing else, to a member of the same room, stamped with
 * the sender, limited in size and rate (rollback_relay.ts). `hello` says
 * "I have direct connections turned on" and asks for a `welcome`, which says
 * the same; `bye` takes it back. The rest is WebRTC's: a session description
 * each way, and the addresses to try.
 */
export type DirectSignal =
    | { type: 'hello' } | { type: 'welcome' } | { type: 'bye' }
    | { type: 'offer', sdp: string } | { type: 'answer', sdp: string }
    | { type: 'candidate', candidate: string, mid?: string, line?: number };

export const DirectSignalType: t.Type<DirectSignal, unknown> = t.union([
    t.strict({ type: t.literal('hello') }),
    t.strict({ type: t.literal('welcome') }),
    t.strict({ type: t.literal('bye') }),
    t.strict({ type: t.literal('offer'), sdp: t.string }),
    t.strict({ type: t.literal('answer'), sdp: t.string }),
    t.exact(t.intersection([
        t.type({ type: t.literal('candidate'), candidate: t.string }),
        t.partial({ mid: t.string, line: WireTick }),
    ])),
]);

/** The longest session description or address line the relay passes on, in
 * bytes of UTF-8. (A data channel's description is about 500.) */
export const DIRECT_SIGNAL_MAX_LENGTH = 4096;

export const RollbackProtocolMessageType: t.Type<RollbackProtocolMessage, unknown> =
    t.union([
        t.strict({ kind: t.literal('inputs'), record: InputRecordType }),
        t.strict({
            kind: t.literal('directInputs'), timeline: t.string,
            record: InputRecordType,
        }),
        t.strict({
            kind: t.literal('directSignal'), to: t.string, signal: DirectSignalType,
        }),
        t.strict({
            kind: t.literal('directSignaled'), from: t.string,
            signal: DirectSignalType,
        }),
        t.strict({ kind: t.literal('tickSync'), tick: WireTick, settled: WireTick }),
        t.strict({
            kind: t.literal('speedVote'),
            wantFast: t.boolean,
            inSpace: t.boolean,
        }),
        t.strict({
            kind: t.literal('roomSpeed'),
            tick: WireTick,
            speed: RoomSpeedType,
            atTick: WireTick,
            fastVotes: WireTick,
            totalVoters: WireTick,
        }),
        t.strict({ kind: t.literal('inputLogRequest'), fromTick: WireTick }),
        t.strict({ kind: t.literal('inputLog'), records: t.array(InputRecordType) }),
        t.exact(t.intersection([
            t.type({ kind: t.literal('joinRequest') }),
            t.partial({
                fresh: t.boolean, protocol: t.number, schema: t.string,
                systems: t.string, speedVote: SpeedVoteType,
                data: DataDeclarationType, request: t.string,
            }),
        ])),
        t.strict({ kind: t.literal('joinRefused'), reason: t.string }),
        t.strict({ kind: t.literal('joinWarning'), reason: t.string }),
        t.exact(t.intersection([
            t.type({
                kind: t.literal('inputRefused'),
                peer: t.string,
                tick: WireTick,
                uuid: t.string,
                input: t.string,
                reason: t.string,
            }),
            t.partial({ seq: WireTick }),
        ])),
        t.exact(t.intersection([
            t.type({
                kind: t.literal('catchUp'),
                tick: WireTick,
                settled: WireTick,
                records: t.array(InputRecordType),
            }),
            t.partial({
                baseline: ArchiveBaselineType,
                timeline: t.string,
                request: t.string,
                unclocked: t.boolean,
                roomSpeed: RoomSpeedStateType,
            }),
        ])),
        t.strict({ kind: t.literal('stateHash'), tick: WireTick, hash: t.string }),
        t.exact(t.intersection([
            t.type({
                kind: t.literal('desync'),
                tick: WireTick,
                hashes: t.array(t.tuple([t.string, t.string])),
            }),
            t.partial({ canonical: t.string }),
        ])),
        t.strict({ kind: t.literal('desyncDumpRequest') }),
        t.strict({ kind: t.literal('desyncDump'), dump: DesyncDumpType }),
    ]);

export function wrapRollbackMessage(message: RollbackProtocolMessage): unknown {
    return { rollback: message };
}

/**
 * The validated rollback message inside `raw`'s envelope, or undefined
 * when `raw` carries no envelope (legacy room traffic — silent) or a
 * malformed one (dropped with a rate-limited warning).
 */
export function unwrapRollbackMessage(raw: unknown): RollbackProtocolMessage | undefined {
    if (typeof raw !== 'object' || raw === null || !('rollback' in raw)) {
        return undefined;
    }
    const decoded = RollbackProtocolMessageType.decode(
        (raw as { rollback: unknown }).rollback);
    if (isLeft(decoded)) {
        warnThrottled('rollback-message-malformed', () =>
            'Dropping malformed rollback message: '
            + formatIoTsErrors(decoded.left).slice(0, 3).join('; '));
        return undefined;
    }
    return decoded.right;
}

/**
 * Which hash in a desync report is the true state: the input log
 * deterministically defines it, but nobody simulated the log twice
 * client-side, so the report votes. The most common hash wins; ties
 * break first toward a `preferred` reporter (the server, whose archive
 * sim *is* the log's true simulation), then toward the lowest peerId.
 * Every peer computes the same answer from the same report, so exactly
 * the diverged minority resyncs.
 */
export function canonicalDesyncHash(hashes: [string, string][],
    preferred?: ReadonlySet<string>): string | undefined {
    const groups = new Map<string, string[]>();
    for (const [peerId, hash] of hashes) {
        groups.set(hash, [...(groups.get(hash) ?? []), peerId]);
    }
    let best: {
        hash: string, count: number,
        preferred: boolean, lowestPeer: string,
    } | undefined;
    for (const [hash, peers] of groups) {
        const candidate = {
            hash,
            count: peers.length,
            preferred: peers.some(peer => preferred?.has(peer) ?? false),
            lowestPeer: [...peers].sort()[0]!,
        };
        const wins = !best
            || candidate.count > best.count
            || (candidate.count === best.count && (
                (candidate.preferred && !best.preferred)
                || (candidate.preferred === best.preferred
                    && candidate.lowestPeer < best.lowestPeer)));
        if (wins) {
            best = candidate;
        }
    }
    return best?.hash;
}
