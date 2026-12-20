# Handoff: bug batch

First read [00_setup_and_rules.md](00_setup_and_rules.md).

## Goal

Fix the bugs below. Each was confirmed still present at `5e15779a` by reading the code on 2026-12-20; none was re-run, so **reproduce each one first**, with a failing
spec or in the browser. If one doesn't reproduce, say so instead of fixing it on faith. The issue pages have the full story; line numbers there may have moved, and
the ones here are right at `5e15779a`. Paths are under `packages/nova/src` unless they say otherwise.

The groups touch different files, so one session (or agent, each in its own worktree) can take each. Priority is top to bottom.

## A. Losing things at take-off and system entry: #341, #340, #419

- **[#341](http://terrapin:3000/claude-hub/NovaJS/issues/341)** (medium). When a load fails at lift-off, escorts just hired at the bar are lost with their cargo, and the launch then retries every
  frame for ever without telling the player. `client/docking.ts:268-295` takes the hires and awaits the restock before the `try`; only the `catch` puts them back. It rethrows at `:371`
  and `client/frame_pump.ts:656` runs it again next frame. Hires are also missing from the "Departed" checkpoint (`spaceport/pending_escorts.ts:18-27`).
  *Done when:* a failed lift-off loses nothing, stops after a few tries and reopens the spaceport with a message, and a rollback to the checkpoint keeps the hires. Three specs.
  Saving the hires changes the save format: make it an optional field, and flag it for the data-loss review (rule 5).
- **[#340](http://terrapin:3000/claude-hub/NovaJS/issues/340)** (what is left). After a *late* failure entering a system, the escorts handed back (`client/system_entry.ts:176`) keep their old uuids, although `placeCarriedEscort`
  (`spaceport/landed_escorts.ts:484-505`) has already rewritten parents to the new ones, so fighters lose their carrier. Likewise near `system_entry.ts:785`: hires taken by a mission that moves a
  landed player are put back only if the insertion itself throws. *Done when:* a spec drives a whole entry with stubs, fails it late, and every escort still has its carrier.
- **[#419](http://terrapin:3000/claude-hub/NovaJS/issues/419)** (small). `client/player_start.ts:228` restores outfits only when the saved list isn't empty, so a pilot who sold everything gets the stock outfits back.
  `extractSaveData` (`nova_plugin/pilot/save_game.ts:421-424`) also writes `[]` for a ship with no outfit component, so first establish whether any older or imported save can hold `[]` meaning "stock".
  *Done when:* a pilot saved with no outfits reopens with none, with a spec.

## B. Clicks and keys reaching the wrong place: #363, #343

- **[#363](http://terrapin:3000/claude-hub/NovaJS/issues/363)** (medium). The click that closes a dialog (Close Channel, for one) also targets a ship, or flies you to a planet, behind it. `tap_targeting.ts:129` asks `isBlocked` only at
  `pointerup`, by which time the button has already closed the dialog. Decide at `pointerdown` whether the press began on an interface element, and ignore the whole gesture if it did.
  *Done when:* specs and a real-mouse browser check cover the hail dialog, `p`, offer popups and the spaceport, and an ordinary click on a ship or planet still works.
- **[#343](http://terrapin:3000/claude-hub/NovaJS/issues/343)** (small). A second Escape press while leaving to the title screen tears the game down twice: `exitToTitle` (`title/title_flow.ts:687-702`) has no in-progress guard. `exitKilled` (`:710`)
  needs the same one. *Done when:* both share a guard, with a spec that presses Escape twice.

## C. The ship leaves and the screen doesn't follow: #342

- **[#342](http://terrapin:3000/claude-hub/NovaJS/issues/342)** (medium). If a resync or a rollback swallows the jump event, the player's ship is gone from the world and the client never notices. The bridge drops events re-emitted at or before
  `eventsForwardedThrough` (`communication/simulation_bridge_host.ts:646`) and empties its queue after a resync (`:1145`). `MissionSystemMoveEvent` (`client/game_session.ts:384`) has the same gap.
  **Do it on the client side:** when the local player's ship is missing from the world without a known reason, recover the transfer from state. Leave the bridge's event rules alone: the hub is working on them
  ([#422](http://terrapin:3000/claude-hub/NovaJS/issues/422), [#421](http://terrapin:3000/claude-hub/NovaJS/issues/421)). Don't mistake a death, a landing or an ordinary resync for a lost jump.
  *Done when:* specs lose each kind of transfer event (hyperspace, gate or wormhole, mission move) and the client still arrives.

## D. NPCs arrive from hyperspace as in the original: #412

Matthew ruled yes on 2026-12-20: [#412](http://terrapin:3000/claude-hub/NovaJS/issues/412). Measured: `docs/reference_experiments.md`, "Ordinary hyperspace arrivals (Forgejo #412, wave 55)" (145 arrivals).

- Ordinary traffic (single ships, fleets and named people) should jump in exactly as ShipStart 1 mission ships already do: 1,800-2,300 px from the **system centre**, heading for it, at `MISSION_ARRIVAL_SPEED` (1,450 px/s, which reads as about
  1,000 px/s when first seen), braking in a straight line to the hull's own cruise over 0.8 s, whatever the hull.
- Today `jumpInState` (`nova_plugin/spawn/npc_spawn_plugin.ts:1188`; callers at `:984`, `:1437`, `:1481` and `missions/mission_ship_spawn.ts:641`) puts them 1,000 px + 3 s of travel out, at their own top speed. Reuse
  `MISSION_ARRIVAL_DISTANCE`, `MissionArrivalBrakeComponent` and `missionArrivalBrakeCap` (`player/mission_ship_component.ts`) rather than writing a second brake, and give them neutral names.
- Keep the bearing **random** for ordinary traffic, also after the player's own jump. A fleet arrives as one group, its escorts about 31 px from the lead, and brakes together.
- Arrivals through hypergates (`gateArrivalState`) and reinforcement fleets (`spawn/reinforcements.ts`) are measured separately: leave them alone.
- Check that no arriving ship fights, turns away or jumps out during the brake in a way it didn't before.
- It is a simulation change: rule 4 and all three determinism checks apply. Say how the random draws changed.

**The ships already there when you enter** (Matthew also ruled yes, 2026-12-20). The original has them moving at their cruise, spread evenly with x and y each within about 800 px of the system centre (27 ships in 8 entries: at most 775 px on
an axis, 120-1,003 px from the centre). NovaJS scatters them over `INITIAL_SPAWN_HALF_SIZE` (2,000 px) at rest (`npc_spawn_plugin.ts:988` and `:1398`). Make this a separate commit. Their heading wasn't recorded, so a random one is a
GUESS: mark it as such. `mission_ship_spawn.ts:202` uses the same constant for mission ships, which were not part of that measurement: leave those as they are, with their own constant. Check that hostile ships starting this much closer don't
open fire on a player before the arrival has finished.

## E. Missions and boarding: #302, #305

- **[#302](http://terrapin:3000/claude-hub/NovaJS/issues/302)** (what is left). A random mission destination can be a stellar that a later story change removes, leaving a mission nobody can finish. The Bible asks for a nontransient stellar;
  `nova_plugin/missions/mission_offer.ts:164-187` checks only what is visible now. Skip one that is missing from any stacked copy of its system. The distance rule is already right ("at least two jumps", as measured); the issue's text is wrong about that.
- **[#305](http://terrapin:3000/claude-hub/NovaJS/issues/305)** (what is left, the biggest item here). Every boarded ship pays out credits whatever its data says (`nova_plugin/encounters/boarding_plugin.ts:863`), and named people never give their items. Carry the düde booty
  flags through `novaparse` to spawned ships, including the "repelled" result when there is no booty, and the përs GrantClass / GrantCount / GrantChance with oütf ItemClass. Skip flët random cargo: no stock fleet uses it. Follow the Bible,
  list every point it leaves open, and mark each as a GUESS in the code, as the file already does.

## F. Small ones: #416, #312, #311

- **[#416](http://terrapin:3000/claude-hub/NovaJS/issues/416)** (small). The first ship to die in a session can show no breakup explosions: `ShipSecondaryExplosionSystem` (`display/explosion_plugin.ts:533`) gives up when the explosion's data isn't loaded yet.
  Start it when the data arrives, at the right point of the breakup. Don't restart it on later hits (see the comment there).
- **[#312](http://terrapin:3000/claude-hub/NovaJS/issues/312)** (small). Items that an outfit's OnSell string removes aren't charged against this visit's refunds (`spaceport/outfitter.ts:1048-1065`), although OnPurchase does it (`:980-999`). Share that code. Add the two missing ModType 21 specs.
- **[#311](http://terrapin:3000/claude-hub/NovaJS/issues/311)** (medium). A plug-in that changes commodity prices in STR# 4004 is ignored: `nova_plugin/ship/cargo_plugin.ts:46` hard-codes them. Parse it beside STR# 4000 and pass it the same way as the commodity names.

## Left out on purpose

- **#364 and #360**, which Matthew was first offered in this batch, turned out to be fixed already and are closed.
- **#303** (ships of a mission started by an in-flight accept): the original delayed such ships to the next system entry in the one case measured (`docs/reference_experiments.md`, R15), so NovaJS may already be right. Needs measuring first.
- **#135** (a full reload before the first shot in a fresh system) and **#417** (gaps in landing sounds) also need the original measured first, which the hub does.
- **#397, #400** are one larger recovery project. **#422, #421** are the hub's.

## Hand back

One branch per group, named `fix/<group>`, from `main`, with a commit per issue that names it (`#341`). For each issue: what you saw when you reproduced it, what you changed, the specs you added (and that they fail without the fix), browser evidence with screenshots
where a player would see the difference, and anything Matthew must decide. Then the check results from the setup page, word for word. Don't close the issues; the hub does that when the work lands.
