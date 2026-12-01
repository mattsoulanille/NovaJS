# NCB set strings: where each one runs

Every resource field that holds a control-bit **set** expression
(novaparse's `ncb_namespace.ts` `NCB_FIELDS`, the exhaustive list from the
ResForge TMPLs), and where NovaJS evaluates it. Paths are under
`packages/nova/src/`; line numbers are as of the commit that added this file.
"Stock" counts are the stock data's non-blank fields.

A set string is player-local machinery (`nova_plugin/ncb/ncb.ts`): no ECS
system runs one. Docked, the landed session runs it on the pilot's hull. In
flight, the owner's client runs it against a detached copy of the pilot
(`spaceport/ship_mission_accept.ts` `detachedSession`) and sends the deltas
(`SetStringEffects`) on an input record that every peer applies.

| Resource | Field | Stock | Where it runs | When |
|---|---|---|---|---|
| chär | OnStart | 0 | `client/player_start.ts:326` | a brand-new pilot |
| crön | OnStart | 87 | `nova_plugin/missions/cron_logic.ts:296`, `:306` via `spaceport/mission_session.ts:899` (`settleDateAdvance`) | every date advance: a landing (`spaceport/landed_transaction.ts:467`) or a jump (`client/transit.ts:113`) |
| crön | OnEnd | 75 | `nova_plugin/missions/cron_logic.ts:273`, `:312` (same path) | as OnStart |
| mïsn | OnAccept | 186 | `nova_plugin/missions/mission_accept_offer.ts:121`, `:301` | docked (`spaceport/mission_board.ts:576`, `spaceport/offer_popup.ts:722`, `spaceport/mission_offers.ts:114`); in flight (`spaceport/ship_mission_accept.ts:473`, `acceptMission` record) |
| mïsn | OnRefuse | 102 | `nova_plugin/missions/mission_accept_offer.ts:315` | docked (`spaceport/offer_popup.ts:730`); in flight (`spaceport/ship_mission_accept.ts:560`, `refuseMission` record) |
| mïsn | OnSuccess | 407 | `nova_plugin/missions/mission_transitions.ts:160` | at the landing that completes it (`spaceport/mission_session.ts:530` `processLanding`) |
| mïsn | OnFailure | 74 | `nova_plugin/missions/mission_transitions.ts:113` | a failure the sim flags in flight (a ship goal made unachievable: MEASURED, wave 48; the owner disabled / destroyed, plundered, scanned: GUESS) runs AT ONCE: `failMissionInFlight` (`nova_plugin/missions/mission_landing.ts:144`) via `spaceport/ship_mission_accept.ts:682` (`buildMissionSetString`) from `display/mission_set_string_plugin.ts:61`, applied by `nova_plugin/missions/mission_set_string_record.ts:128` (`missionSetString` record); a deadline at the date advance that passes it (`spaceport/mission_session.ts`, `processInFlightMissions`) or at a landing (`processLanding`), which are also the fallback for a record that never went out |
| mïsn | OnAbort | 189 | `nova_plugin/missions/mission_transitions.ts:78`; auto-aborts `mission_accept_offer.ts:155`, `mission_landing.ts:212` | docked 'i' (`spaceport/spaceport.ts:712`); in flight (`spaceport/ship_mission_accept.ts:611`, `abortMission` record); the deferred përs auto-abort at the board (`:647`) |
| mïsn | OnShipDone | 76 | `nova_plugin/missions/mission_landing.ts:125` (`runShipDoneSetString`), `:46` (the fallback) | AT ONCE, the moment the special ships' goal completes (MEASURED, wave 48): the `missionSetString` record as for OnFailure, which marks the goal `onShipDoneRun`; the next date advance or landing settles the goal (the ShipDoneText event) and runs the string only if no record did. A deferred auto-abort's own record runs a pending one first (`buildDeferredAutoAbort`). The ShipDoneText itself shows at once (`display/mission_ship_done_plugin.ts`) |
| nëbu | OnExplore | (not parsed) | **NOT RUN** | — |
| oütf | OnPurchase | 11 | `spaceport/outfitter.ts:843` | an outfitter purchase |
| oütf | OnSell | 3 | `spaceport/outfitter.ts:921` | an outfitter sale |
| shïp | OnPurchase | 171 | `spaceport/shipyard_rules.ts:558` via `spaceport/shipyard.ts:753` | a shipyard purchase, Buy And Keep included; a hangar swap's incoming hull, without Gxxx / Dxxx / Cxxx / Exxx / Hxxx (`runShipSwapSetStrings`, `docs/ship_storage.md`); the flown hull's plain `bxxx` terms only, after a hangar sale of a stored ship (`runStoredShipSaleSetStrings`) |
| shïp | OnCapture | 171 | `spaceport/ship_mission_accept.ts:699` (`buildCaptureSetStrings`), applied by `nova_plugin/encounters/boarding_plugin.ts:1714` / `:1699` | the capture prompt's Use As My Ship (MEASURED, wave 45) and Use As Escort (GUESS), `captureShip` record |
| shïp | OnRetire | 1 | `spaceport/shipyard_rules.ts:556`; `spaceport/ship_mission_accept.ts:696` | a shipyard trade-in; a hangar sale of a stored ship; Use As My Ship (MEASURED, wave 45). Without Gxxx / Dxxx / Cxxx / Exxx / Hxxx: Buy And Keep's kept hull, and a hangar swap's outgoing hull (`docs/ship_storage.md`) |
| spöb | OnDominate | 272 (b6100-b6106) | `spaceport/ship_mission_accept.ts:738` (`buildStellarSetString`) from `display/stellar_set_string_plugin.ts:58`, applied by `nova_plugin/encounters/tribute.ts:367` | owed by the sim when a demand is given in to (`tribute.ts:264`) or a defence fleet falls (`nova_plugin/spawn/defense_fleet_system.ts:263`); paid by a `stellarSetString` record |
| spöb | OnRelease | 0 | as OnDominate | owed at a Release (`tribute.ts:335`) |
| spöb | OnDestroy | 272 (b6200-b6206) | **NOT RUN** | — |
| spöb | OnRegen | 0 | **NOT RUN** | — |

Flags2 0x0020 ("Stellar is always dominated", no stock stellar): a brand-new
pilot starts dominating every such stellar (`client/player_start.ts:295`,
`nova_plugin/player/dominated.ts` `alwaysDominatedStellars`, a GUESS); its
OnDominate does not run.

No other resource (dësc, përs, flët, ränk, öops, jünk, sÿst ...) has a set
string: their NCB fields are tests.

## Still not run, with estimates

- **spöb OnDestroy / OnRegen.** Nothing destroys or regenerates a stellar
  yet (no planetary weapons, no `Yxxx` / `Uxxx`; `PlanetDestructionData` is
  parsed only). Once stellar destruction exists, the strings are an hour's
  work on the OnDominate pattern (queue on the pilots it concerns, pay by
  record). The destruction itself is the large part (#353 section 2).
- **nëbu OnExplore: now run** (missions/nebula_explored_record.ts, the
  `nebulaExplored` input record), for every visible nebula on each arrival
  and each launch, never because the map opened (reference wave 53: a
  land + Leave set the bits with the map never opened;
  display/starmap_plugin.ts NebulaTestSchedule). Bits only, as the Bible
  asks. When exactly the original tests within a landing is unread.
- **OnShipDone and an in-flight OnFailure: measured, now run at once.**
  Reference wave 48 ("OnShipDone and an in-flight OnFailure, read by a
  person's hail ..."): a përs whose hail offers a mission only while the
  bit is set offered it seconds after the special ship's death and
  seconds after "Mission failed.", having refused it a minute before
  (wave 47's traffic reader was blind: AppearOn is read only when a
  visit's traffic is built). Both now ride the in-flight record pattern
  (`missions/mission_set_string_record.ts`): the sim's own marks
  (`shipDonePending`, a `failed` mission or goal) are the debt, the
  owner's client pays one string at a time (every OnShipDone before any
  failure, so a disable goal disabled and then destroyed runs OnShipDone
  then OnFailure, as the date advance does), and the apply pays only the
  sender's own owed mission, so each runs once. The failure's notices
  (its FailText) still wait for the next spaceport, as before, and ride
  the pilot save until then (`pendingNotices`), since the mission they
  came from is already off the list. The
  special ships of an in-flight failure stay as ordinary ships until the
  owner leaves (they used to stay, still the mission's, until the
  landing); a ShipBehav-1 escort leaves the owner's flock (GUESS).
- **Escort upgrade and sale (measured, reference wave 47):** an escort
  UPGRADE runs neither the new hull's OnPurchase nor the old hull's
  OnRetire, and an escort SALE runs no OnRetire, in the original as in
  NovaJS. Nothing to add.
