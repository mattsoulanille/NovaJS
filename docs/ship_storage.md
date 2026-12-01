# Ship storage

An optional NovaJS enhancement (Matthew, 2026-11-23): the pilot can own more
than one customized ship. At any shipyard they can put the ship they are
flying into storage and take a stored one out, swap ships with a captured
escort, send a stored ship along as an escort, and put a captured escort into
storage. The original had nothing like it (the one plug-in that tried only
remembered the class of ship you sold).

## Where the stored ships live

`StoredShipsComponent` (`nova_plugin/player/stored_ships.ts`) on the pilot's
own entity: a list of records `{ship, name, shipName?, outfits, cargo, fuel,
storedAt}`.

- It is **player state**, like the credits. It is in
  `PLAYER_STATE_COMPONENTS`, so every change of hull carries it (shipyard
  purchase, a mission's `Cxxx`/`Exxx`/`Hxxx`, the hangar's own swaps, the
  in-flight change of ship). It rides the lift-off's `addEntity` record, so
  every peer holds the same pilot. It is in rollback snapshots and the desync
  hash. Nothing in the simulation reads it.
- It is **absent when empty**, so a pilot who never stores a ship has the same
  components, hash input and insertion record as before.
- It is a **record, not a serialized entity**. A stored ship is in no world.
  The record's codec is ours to version, and a change to an unrelated
  component's codec cannot break it (escort blobs in the save can break that
  way).
- **The pilot save** has a required `storedShips` field (save v7; the v6 -> v7
  migration writes `[]`). History checkpoints are save envelopes, so they
  carry it too.
- The list has **no ids**. The hangar addresses entries by index, and
  swapping puts the outgoing hull in the incoming one's slot, so the order the
  player sees stays put.
- `storedAt` is the stellar the ship was put away at. Global storage does not
  read it yet; it is there so a location-specific mode needs no migration.

## What a snapshot keeps

| Kept | Not kept |
|---|---|
| hull class, its class name (`name`, so the hangar can list a ship whose class no longer loads), and the ship's own name (`shipName`, see Names below) | shield, armor, ionization: a stored ship comes back fully repaired, like a hull from the shipyard (the player's hull is repaired at lift-off anyway, and escorts at the port) |
| every outfit aboard at its count, ammunition and mass-scaled outfits included, and **persistent outfits with Mass** (they are hardware: see the mass rule below) | the pilot's **weightless persistent** outfits (oütf 0x0004, Mass 0) and the ammo of their launchers: they follow the pilot |
| the hold | an escort's queued upgrade or sale (dropped when the escort is stored or swapped) |
| fuel | an escort's damage, AI memory, formation slot |

**The mass rule: weightless persistent outfits follow the pilot, heavy ones
stay on their hull** (Matthew, 2026-11-27: "Let's go with the mass rule for
outfits that stay across ship purchases"). 0x0004 means "stays with you when
you trade ships". Licences, the Vell-os powers, bank accounts, hired
officers and the like weigh nothing and are the pilot's; a cloaking device or
a gun that weighs 15 t is part of the ship. So on every swap
(`outfitsFollowingPilot` in `ship_storage.ts`):

- A **persistent outfit with Mass 0** comes off the hull being put away (into
  storage or the escort roster) and onto the hull taken out, ignoring that
  hull's hardpoint limits (a limit check would destroy plot items, as in the
  shipyard's judgment call 6).
- A **persistent outfit with any other Mass** stays installed on its hull: it
  is stored with it, goes out with it as an escort, and comes back when the
  pilot swaps back. "Any other" includes negative Mass, so a persistent mass
  expansion would keep its room on the hull it expands (no such outfit
  exists in the stock data or the plug-ins seen).
- **Everything else** stays with its hull, as before.
- **Ammunition goes with its launcher.** When every outfit aboard that mounts
  an ammo's weapon is on one side, the ammo is on that side too. So a
  weightless Vell-os bay's fighters follow it, and the stock Dart (oütf 226,
  NOT persistent) follows the persistent, weightless Create Dart (225) rather
  than being left in a hull with no launcher. That pair is the only ammo in
  the stock data and the plug-ins seen whose own flags and its launcher's
  disagree. Ammo with Mass never moves. Ammo with no launcher aboard, or with
  launchers on both sides, goes by its own flags.

**A swap never leaves a hull over-full.** Nothing that weighs anything
moves, so each hull keeps exactly the tonnage it had: the hull taken out has
the free mass it was stored with, and the hull put away keeps its own. The
stock case that prompted the rule: the Fed Cloaking Device (oütf 211, 15 t,
granted by mïsn 466 and never sold) used to follow the pilot from a
Starbridge into a Shuttle with 8 t free, leaving -7 t
(`spaceport/ship_storage_mass_rule_stock_test.ts`).

What the rule gives up: in the original every persistent outfit follows the
pilot to a new hull, and a few heavy ones cannot be bought again (the Fed
Cloaking Device; plug-in rewards such as arpia's Hogun Beam or Extra
Outfits' Self-Made Energon Cannon). Under the rule they stay on the hull
they were installed on, and the pilot flies that hull to use them.
Plug-in data the rule reads oddly is left as it is (Matthew): the Starbridge
Bay plug-in's weightless bay and fighters (a plug-in bug) follow the pilot,
and Extra Outfits' weightless Loaded Bremesol follows the pilot even though
its 10 t Bremesol Storage tank stays on the hull.

**A shipyard purchase is not a swap.** Trading the old hull in keeps the
original's rule: every persistent outfit moves, whatever it weighs, and the
new hull can be left with negative free mass. The original does exactly
that, with no warning, and its outfitter then reads "Available: 0 tons"
(`docs/reference_experiments.md`, "Persistent heavy outfits across a ship
purchase"). Buy and keep (below) puts the old hull away instead of trading it
in, so it follows the mass rule: a heavy persistent outfit stays on the
kept hull.

**Pilots saved under the old rule.** Nothing is migrated, and every saved
stored ship still loads. Under the old rule a heavy persistent outfit always
ended up on the hull being flown (a stored record never held the pilot's
persistent outfits), so after the update it is on that hull and stays there
at the next swap. If an old swap left that hull over-full, it stays over-full
until the pilot sells something from it (as after a purchase in the
original). Stored records that do hold persistent outfits (a captured escort
put away with its own) come out with them as before.

**Cargo: each hull has its own hold, and nothing is destroyed.** On a swap the
pilot's hold and the incoming hull's hold are pooled. The incoming hold takes
all mission cargo (it never leaves the pilot, even over capacity, as in a
trade-in) and as many commodities as fit. Commodities are dropped in
descending key order (not the trade-in's proportional cut, `cargoForNewShip`:
a swap destroys nothing, so the incoming hold is filled to the brim). Whatever
does not fit stays aboard the hull being put away. So swapping into a smaller ship
leaves the overflow in the bigger one instead of jettisoning it.

Usually that overflow is at most what the outgoing hull was already carrying,
but mission cargo can break that: a 10 t Shuttle carrying 20 t of mission
cargo, swapped for a Freighter full of 100 t of commodities, would leave 20 t
of commodities in a 10 t hold. Each hull keeps its own capacity, so the hangar
**refuses** such a swap ("Your old ship has no room for the cargo that would be
left aboard it", `swapHoldRefusal`); the pilot sells some first. (Review
finding 6. Buy and keep cannot hit it: the new hull brings no cargo.)

**Fuel** stays with its hull: a stored ship comes out with the fuel it went in
with (the pilot pays for their own refuel). Its fuel stat's maximum is the
real tank, the class's energy plus its outfits' (`fuelCapacity`), not the
fuel aboard. That matters for escorts, which are refuelled free at lift-off
(`escort_restock.ts`) to their stat's maximum before any provider has run on
them: a ship stored dry and sent out as an escort lifts off full (review
finding 2).

**Names** (`player/player_names.ts`). The ship being flown has the name the
player gave it at the shipyard's "Please name your new <ship>:" prompt.

- Putting it away keeps that name with it (`shipName`). Taking a stored ship
  out makes its name the ship's name again, and the outgoing hull goes into
  storage under its own.
- A ship that never had a name (a captured escort put away) comes out with
  none, so the `p` screen shows the derived "<class> <number>" until the
  player buys and names another ship.
- **Escorts carry no names**, as in the original. A hull that becomes an
  escort (a swap with an escort, or a stored ship sent along) loses its name.
  Keeping it would mean a name component on escort entities, which the
  escort save blobs and the wire would then have to carry.
- The hangar lists a ship by its own name: on the tile's first line when it
  fits (`HANGAR_CAPTION_NAME_CHARS`, 14 characters), otherwise the class's
  short name; the description pane always shows the name and the class.
- The description pane is a scrolling text field (`spaceport/scroll_text_pane.ts`):
  the ship sheet is clipped to the pane, and a long one (a plug-in loadout of
  forty-odd outfits ran over Done and the spaceport underneath, Matthew
  2026-11-27) scrolls by the wheel, a slim scroll bar at the pane's right edge
  (drag the thumb, click the track to page) and PageUp / PageDown / Home /
  End. Each ship's sheet starts at its top; while a message shows under the
  sheet, the sheet stops above it.

**`OnRetire` and `OnPurchase` run on a swap, minus anything that adds or
removes items** (Matthew, 2026-11-30: "just run anything that doesn't add /
remove items when swapping the ship out"). Plug-ins use the two strings for
bits that mean "is flying an X": ARPIA's Subarashii sets b20219-21 on
purchase and clears it on retire, and its Subarashii Blaster is sold only
while one is set. Without the strings, a pilot who stored the Subarashii and
flew an Illyana still saw the Blaster. But the same OnPurchase strings mint
and consume items (the Illyana's `g520 g520` Bay Tokens, the Subarashii's
`d517 d517 g517 g517`, Extra Outfits' hull kits `D563`...), and a swap
would run them again on every round trip.

So every swap (operations 1 and 2) runs the outgoing hull's `OnRetire`,
then the incoming hull's `OnPurchase`, on the new hull, with these
operators skipped (`SWAP_SKIPPED_SET_HOOKS` in `shipyard_rules.ts`):

| Skipped | Runs |
|---|---|
| `Gxxx` grant outfit, `Dxxx` remove outfit | bits (set, clear, toggle), and `R(...)`: a pick that lands on a skipped operator does nothing |
| `Cxxx` / `Exxx` / `Hxxx` change ship (a swap has just changed it) | `Kxxx` / `Lxxx` ranks, `Xxxx` explore, `Pxxx` sound |
| | everything else a shipyard trade runs (`Axxx` / `Fxxx` / `Sxxx` missions, `Mxxx` / `Nxxx` moves, `Qxxx` leave, `Txxx` rename, `Yxxx` / `Uxxx` stellars), as far as the trade wires them |

The set-string language has no credits, cargo or ammunition operator. A
**buy-and-keep** (operation 5) runs the kept hull's `OnRetire` the same way
(it was put away, not sold), then the bought hull's `OnPurchase` in full.
Moving a ship between storage and the escort roster (operations 3 and 4)
runs nothing: the hull flown does not change. A real **purchase** or
**sale** runs everything, as before; selling a stored ship runs its class's
`OnRetire` (operation 6), then re-sets the flown hull's purchase bits.

Census of every hull loaded with Matthew's plug-ins (411 shïps, 2026-11-30):
`OnPurchase` uses bit sets (233 hulls; stock alone, 171 set `b8888`),
`Gxxx` (16 hulls, all ARPIA: Bay Tokens and the Subarashii Blaster) and
`Dxxx` (19 hulls: three ARPIA Subarashiis, sixteen Extra Outfits hull kits);
`OnRetire` only ever clears bits (44 hulls; stock alone, just nova:377
Pegasus;rogue's `!b4322`). No other operator appears in either string.

Edges the strings leave:

- **A bit shared by two hulls the pilot owns.** Ten Hayai variants share
  b20206, and three Subarashiis share b20219-21 with their `;sp` twins.
  Retiring before purchasing keeps a swap between two of them right.
  **Selling a stored ship** runs its full `OnRetire`, which would clear the
  flown hull's bit too (sell a stored Hayai while flying another, and the
  Hayai Blaster, Availability `b20206`, disappears). So after that
  `OnRetire` the flown hull's `OnPurchase` bit sets run again, and nothing
  else of it (Matthew, 2026-11-30; `runStoredShipSaleSetStrings` in
  `shipyard_rules.ts`):

  | From the flown hull's `OnPurchase` | On a stored ship's sale |
  |---|---|
  | plain `bxxx` | set again |
  | `bxxx` undone later in the same string (`b5 !b5`, `b5 ^b5`) | not set (the purchase left it clear) |
  | `!bxxx`, `^bxxx` | skipped |
  | `R(...)`, even `R(b1 b2)` | skipped: a new roll could set the bit the purchase did not pick |
  | `bxxx` that a later `R(...)` may clear or toggle (`b5 R(!b5 b6)`) | not set (the roll may have cleared it) |
  | `Gxxx`, `Dxxx` and every other operator | skipped |

  The census above finds no `R(`, `!b` or `^b` in any `OnPurchase`, so in
  the data loaded this is "set each `bxxx` again". Nothing runs when the
  sold class has no `OnRetire` (nothing was cleared). Selling the hull
  flown (a shipyard trade-in), capturing a ship to fly, and selling an
  escort are unchanged: the first two retire the hull flown, the last runs
  no `OnRetire`.
- **Pilots stored before this change** keep the stored hull's bit set until
  the first swap: the swap clears the flown hull's bit and sets the stored
  one's, and swapping back clears it.

## The operations

All of them are in `spaceport/ship_storage.ts`, as pure functions over the docked
hull and the client's landed-escort roster. The hangar dialog (opened by the
shipyard's **Your Ships** button) calls the first four and the sixth; the
shipyard's Buy Ship calls the fifth.

1. **Swap with a stored ship.** The current hull is snapshotted into the
   stored ship's slot, and a new hull is built from the stored one (class,
   outfits, the outfits that follow the pilot by the mass rule, pooled cargo,
   fuel) carrying the pilot's state, like `buildPurchasedShip`. No credits
   move.
2. **Swap with a captured escort.** The same, with the escort's ship as the
   incoming hull. The old player hull becomes a new escort entity in the
   escort's roster slot (same roster uuid), so the escort cap does not change.
3. **Stored ship to escort.** The record leaves storage and joins the landed
   roster as a new escort. The escort cap applies (`cappedEscortCount` over
   the display world, the roster and this landing's hires, `MAX_ESCORTS` 6).
4. **Escort to storage.** The escort leaves the roster and is snapshotted onto
   the end of the list.

5. **Buy and keep** (Option-click *Buy Ship*, only while ship storage is
   on). Without this the pilot could only get a second ship by capturing
   one. It goes through the same "Please name your new <ship>:" prompt as
   any purchase (`ship_name_prompt.ts`): OK buys it under the typed name, and
   Cancel buys and stores nothing. The new hull costs its full asking price,
   with no trade-in, and the hull being flown goes to the end of the stored
   list under its own name, with every outfit the mass rule leaves on it
   (a heavy persistent one included; the new hull gets its stock loadout plus
   what follows the pilot). The shipyard's hint line says how to do it
   whenever a buyable ship is selected. The kept class's `OnRetire` runs
   without its item operators (it was put away, as in a swap), then the
   bought class's `OnPurchase` runs as in any purchase. The keyboard's buy is
   always the ordinary trade-in. Matthew (2026-11-24): buy-and-keep stays for
   now.

6. **Sell** (the hangar's Sell pill, Matthew 2026-11-28: "a button to the
   owned ships menu that sells the ship. No keyboard shortcut for it yet, and
   a confirmation dialog."). For a stored ship or a captured escort on the
   landed roster; grey for the ship being flown (hired escorts are never
   listed: they are released over the comm channel, not sold). It asks first
   in the game's yes/no alert (`alert_confirm.ts`): "Sell <name> (<class>)
   for <N> credits?" (or "Sell the <class> ..." for a ship with no name of
   its own), Cancel / Sell, Return sells and Escape cancels. Then the new hull
   is adopted like a swap's, so the money and the shorter list ride the same
   transaction, checkpoint and lift-off record. `ShipSale` in
   `ship_storage.ts` has the rules, all the shipyard trade-in's:
   - **Price**: `tradeInValue` (25% of the class's list price plus 50% of every
     non-persistent outfit's, floored once), so selling a stored ship pays what
     swapping into it and trading it in would, and storing a captured escort
     before selling it gains nothing. An escort sold here is priced the same
     way, not at its `EscSellValue` (the comm channel's sale still pays that).
   - **Persistent outfits** aboard (oütf 0x0004) are not paid for and move to
     the hull being flown, past its limits, heavy ones included: the mass rule
     keeps hardware on a hull the pilot still owns, and a sold hull is gone, so
     leaving them aboard would destroy plot items (the trade-in's judgment
     calls 5 and 6). The confirmation names them.
   - **Cargo**: mission cargo comes aboard the hull being flown even past its
     capacity (a trade-in never drops it). Commodities come aboard while there
     is room, in key order, without touching the hull's own cargo; the rest is
     sold with the ship for nothing, and the confirmation says how many tons.
   - A stored class's **`OnRetire`** runs ("evaluated when you sell a ship of
     this type"), then the flown class's `OnPurchase` bit sets run again (see
     "A bit shared by two hulls" above); an escort's does not, as with the
     comm channel's sale.
   - Refused (grey) when the class or an outfit aboard is not loaded (it
     could not be valued, and an unknown outfit would be lost) and for an
     escort whose own wing is out.

**Which escorts.** Only captured escorts that have landed with the player (on
the landed roster). A hired escort was never the pilot's ship. Bay fighters
and mission ships are not escorts in this sense (`countsTowardEscortCap`). An
escort still flying down to the pad is not listed until it lands.

**What an escort built from a record is.** It is built like a hired escort
(`makeNpcShip`, its class's inherent AI, no government), with the record's
outfits, hold and fuel, and with `PlayerEscort {provenance: 'captured', deal:
none, ammoStock}`. Formation, firing group and ownership are stamped when the
lift-off puts the roster back down (`prepareCarriedEscorts`), and it is
restocked like any landed escort, except for its ammo: `ammoStock` is the
record's ammo counts, and an owned escort is rearmed back up to those, not
to its class's stock loadout (a hired escort's target) nor to capacity
(Matthew 2026-11-24 and 2026-11-27; `player_escort.ts`'s OWNED ESCORT AMMO).
Storing it again or swapping into it drops the snapshot with the marker; the
next time it goes out as an escort it takes a new one.

**Refusals.**
- The player's own bay fighters are out: nothing can take the player's hull
  away (no swap), the same rule as a trade-in (`shipyard_rules` judgment
  call 8).
- A carrier escort's own wing is out: that escort cannot be swapped or
  stored.
- The escort cap is full: a stored ship cannot become an escort.
- The ship's class or **any outfit aboard it** is not loaded (a plug-in was
  removed): it cannot be taken out or sent along. Taking it out would leave a
  hull whose physics and weapons are never derived, and a save that
  quarantines (review finding 1). It stays listed, by its stored names.
- The outgoing hull's hold could not take what the swap leaves aboard it
  (see Cargo above).

**The dialog.** `y` in the shipyard presses Your Ships (only while the
shipyard itself holds the keyboard, and not while ship storage is off). In
the hangar, `e` presses the Escort pill (which reads Store on an escort, so
the key stores it), `s` presses Swap, and a greyed pill ignores its key
(Matthew 2026-11-27). Sell sits at the rail's left end, where the shipyard
has Your Ships, and has no key yet. Return presses Done, as in the shipyard under it. While the
hangar (or the shipyard's ship info or name prompt) is open, the shop
search's Cmd/Ctrl+F stands down, so it cannot take the dialog's keys. Before
the first grid is drawn the hangar loads every class and outfit it may need,
the flown hull's own outfits included: a swap decides by their oütf flags,
Mass and launchers which of them follow the pilot, and an uncached one would
be put away with the hull (review finding 3). A teardown while it is open or still
loading releases its keys for good and redraws nothing (review finding 4).
Closing it repopulates the shipyard's grid, since a swap can change what the
shipyard stocks (the hull's Contribute bits).

## Gates and scope

- **Shipyard only, landed only.** The hangar opens from the shipyard, so only
  a stellar with a shipyard has it. Swapping in flight is not offered. It
  would need a new simulation input kind, and the escort's entity is live in
  the world rather than held by the client, so it is not the landed
  transaction any more.
- **Global for now.** Any shipyard reaches every stored ship, wherever it was
  stored.
- **Free.** No price and no fee (a sale pays the trade-in valuation).

## Multiplayer and determinism

Every operation is a landed transaction and goes the same way as the shipyard
purchase:

- A new hull goes to `LandedTransaction.adoptPurchasedShip`, which re-seeds
  the working copy, and `Spaceport.adoptPurchasedShip` publishes it to the
  docked handle and the save writer, records a checkpoint and rebuilds the
  stats. `commit()` hands it to the lift-off's insertion record.
- Escort changes edit the client's landed roster, the same array the
  lift-off settlement of escort deals edits. Its entries are put back into
  the world by the lift-off's insertion records (`insertPlayerAndFleet`).
- Nothing is applied in a world while docked. Peers see the new hull, the
  stored list and the escorts when the lift-off's records apply, on every
  peer at the same tick. Specs:
  `spaceport/ship_storage_liftoff_test.ts` (a lift-off round trip through the
  real insertion sequence) and
  `communication/ship_storage_rollback_test.ts` (a rollback replay and a late
  joiner).

**Bay fighters and escorts.** A swap and a buy-and-keep are refused while
the player's own fighters are out, using the same deployed-fighter count as
the outfitter's bay caps (`deployedUnitCount` over the shipyard's
`deployedOutfitCounts`), so no fighter is ever left without its carrier and a
bay can never be refilled past its ceiling through storage. Escorts built
from storage are ordinary captured escorts on the landed roster, so the
escort, traffic and fleet code treats them as such: the wave-19 "a fleet
leaves whole" rule never applies to them (their leader is a player's ship,
and their own fighters' leader carries an escort command).

## Settings

The **Ship storage** NovaJS Enhancement (`enhShipStorage` in
`packages/nova/src/enhancements.ts`, default on; listed in
`docs/novajs_enhancements.md`) only shows or hides the shipyard's Your Ships
button and the Option-click buy-and-keep. Turning it off changes nothing
else: the stored ships stay stored and every simulation path stays the same.

## Follow-ups (out of scope)

- Location-specific retrieval: only ships stored at this stellar (`storedAt`)
  can be taken out here, and a stored ship has to be ferried (as an escort) to
  where it is wanted.
- Storage fees.
- The economy exploit Matthew accepted: capture, swap into the prize, trade it
  in at the shipyard's 25% instead of selling it as an escort.
