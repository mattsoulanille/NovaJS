# NovaJS enhancements: deliberate departures from the original

Every place NovaJS knowingly behaves differently from EV Nova, and whether
a player can turn it off.

- **Client**: the departure changes only what this player sees or which
  inputs their UI lets them make. It can be a per-player toggle: Preferences
  > "NovaJS Enhancements..." (`packages/nova/src/enhancements.ts`). Toggles
  persist with the pilot, default ON (the NovaJS behaviour), and OFF
  restores the original. **Exceptions:** direct connections
  (`enhDirectInputs`, 2026-12-20) default OFF because they show a player's
  IP address to other players; and the live target view defaults OFF
  (Matthew 2026-11-29: "the original game used pictures for target scan
  ... we can make the live view an enhancement that's off by default").
  Only a box the player changed is stored, so a default that flips reaches
  everyone who never chose; the live view took a new key
  (`enhLiveTargetViewOptIn`) because older builds stored every box,
  untouched ones included, and a stored `enhLiveTargetView: true` was
  usually that old default rather than a choice.
- **Sim**: the departure changes a simulation rule, which every peer in a
  room must share. A per-player toggle would desync the room, so these have
  no toggle. Making one switchable needs a **room rule**: a setting the
  server picks and every peer runs (see "Room rules" below).

"Reference" means `docs/reference_experiments.md`.

**Every row here is deliberate.** That the original, the Bible or a
measurement says otherwise is no reason to remove one: ask Matthew first.
Two have been undone that way by mistake: beams with submunitions
(d9e989c2, restored by 1a62e1c9 the same day; and in the file reader,
9a9ce37e of 2026-09-04, restored 2026-12-30) and weapons that release
each other as submunitions (acb9e988 of 2026-09-04, restored 2026-12-30).

| Departure | Ruling / source | Client or sim | Toggle |
|---|---|---|---|
| One shift-click on the map plots a whole route, through drawn (incl. unexplored) systems. The original only pins a neighbour of the route's end. | Matthew 2026-11-23, "Map auto routing" (list of UI departures); reference "Route planning through unexplored systems, wave 10" and "Multi-jump routes and the `j` key, wave 11" | client (the route is the player's own input) | `enhMapAutoRoute` "Map auto-routing" |
| The target display shows the live ship, turning with it, at full alpha whatever the murk or a cloak. The original shows a fixed picture of the class (PICT 3000 + id - 128, drawn as stored; nothing for a ship without one). | Matthew 2026-11-23, "Live target render vs the ship's target image"; Matthew 2026-11-29 (default OFF); `space/in_space.png`, reference "The target pane's picture" | client | `enhLiveTargetViewOptIn` "Live target view", **default OFF** |
| Ships, shots, asteroids, planets and stations that an installed plug-in has a 3D model for are drawn from the model, at the angle and size of the sprites it replaces, and their moving parts move smoothly. Hit shapes and every rule still use the sprites. Changes nothing without such a plug-in (`docs/model_assets.md`). The original draws everything from sprites. | Added with 3D model support, 2026-12-27 (`display/models`) | client | `enh3dModels` "3D models" |
| An inertialess ship's engine glow (the Raven, the Vell-os ships) stays lit while it moves, as bright as its speed is a share of its top speed, sprites and 3D models alike; a disabled one's goes dark. NovaJS lit it only under thrust before, as it does every other ship's. Not measured on the original. | Matthew 2026-12-29: "For inertialess ships, thruster should stay on relative to current speed" (`cruiseGlow`, `display/ship_motion_display.ts`) | client (display only) | none |
| Player Info prints shield/armor totals, "100% (150)". The original prints "100%". | Matthew: "let's put the total shields / armor next to Shield Status and Armor Status like we do for energy" (`spaceport/player_info.ts` healthStatus) | client | `enhShieldArmorTotals` "Shield and armor totals" |
| A landed map (the spaceport's `m`, a venue's, the Mission BBS's) shows the galaxy as it stands NOW: a mission accepted in this visit at once reveals or hides the systems its bits gate and marks its destination. The original keeps the map's system visibility stale until the next landing or jump (its Legal Status updates at once). | Matthew 2026-11-27 on #324: "Show the live state" (no setting); reference "#324 mission BBS after an accept, wave 21", finding 4 (`spaceport/mission_board.ts` openMap, `display/starmap_plugin.ts` playerComponent) | client (display only: the bits themselves change at the accept for everyone) | none: ruled live with no setting |
| The scroll wheel / two-finger scroll moves the outfitter, shipyard and hire grids by rows. The original's wheel does nothing there. | Matthew 2026-11-23, "Scroll wheel to navigate outfitter / shipyard" | client | `enhShopScrollWheel` "Scroll wheel in shops" |
| The scroll wheel / two-finger scroll moves a long mission offer or briefing text (three lines a wheel notch). The original's wheel does nothing over text; there it scrolls only by the arrows (a 60 px/s glide while held, 5 px a click) and the keys (Up / Down 10 px, PageUp / PageDown 250 px, Home / End). The same toggle lets a shop description too long for its pane (shipyard, outfitter, hire escort) scroll there, with a slim scroll bar at the pane's right edge (drag the thumb, click the track to page); off, it is cut off at the pane's bottom as the original's text box cuts it. Either way it no longer runs onto the button rail (the Polaron Multi-Torpedo Tube and the Fed Destroyer variants wrap to a 23rd line, the TripHammer to a 29th). | Added with the wave-12 scrolling fixes (the brief allowed a wheel for text under a toggle; kept: Matthew 2026-11-24); shop descriptions added with the hangar scroll fix (Matthew 2026-11-27, "Maybe this should be a scrollable text field"; `spaceport/scroll_text_pane.ts`); reference "Scrolling: long mission text and the shop scroll arrows, wave 12" | client | `enhTextScrollWheel` "Scroll wheel in text" |
| A Mission BBS list with more jobs than its twelve rows gets the text panes' slim scroll bar down its right edge while it overflows (drag the thumb, click the track to page a screen less a row), and the wheel / two-finger scroll moves it three rows a notch; the selection bar stops short of the bar, the keys still scroll the selected row into view, and the description pane never scrolls. With the toggle off there is no bar and the wheel does nothing: the list only follows the selection. Whether the original's list has a bar, arrows or a wheel is not yet measured (reference Pending "BBS-long"). | Matthew 2026-11-28: "Let's add a scroll bar here if it overflows." (`spaceport/list_scroll_bar.ts`, `spaceport/mission_board.ts`) | client | `enhBbsScrollBar` "Mission list scroll bar" |
| A search field filters the outfitter and shipyard by name. The original has none. | Matthew 2026-11-23, "Search bar (or maybe filter) for outfitter + shipyard" | client | `enhShopSearch` "Shop search" |
| The `h` minimap takes no clicks once it has faded. The original's hidden area still picks systems for about 8 s from the show. | Matthew 2026-11-23: "`h` map preview is clickable even when hidden. bug."; reference "M1 wave 10" | client | `enhMiniMapHiddenNoClicks` "Hidden h-map ignores clicks" |
| The hypergate map draws the ordinary hyperspace lanes in the star map's grey (#4a4a4a), under the cyan gate arrows. The original draws them nearly black (#080808). | Matthew 2026-11-26 playtest: "it looks like we're not showing regular jump routes, which I suspect the original game also doesn't do, but I think we should do it since it makes it easier to see"; reference "Gate map, wave 27" (`spaceport/gate_map.ts` gateMapLaneColor) | client | `enhGateMapLanes` "Jump lanes on the hypergate map" |
| Ship storage: the shipyard's Your Ships hangar (swap with a stored ship or a captured escort, send a stored ship along as an escort, store an escort) and Option-click Buy Ship to keep the old ship (through the ship name prompt). The original has no ship storage: you fly one ship and trade it in. | Matthew 2026-11-23, "store your customized ships and then load them again" (`docs/ship_storage.md`); buy-and-keep stays for now (Matthew 2026-11-24) | client, toggled: the toggle only hides the UI; the landed transactions themselves (the pilot's `StoredShips` list, the hull and escorts at lift-off) are the same for every peer | `enhShipStorage` "Ship storage" |
| Clearing the name of a newly bought or captured ship gives it the name the field was prefilled with ("Shuttle 552"). The original leaves the ship with a blank name. | Matthew 2026-12-29 ("we can just set it to whatever the default name was before they cleared it"); reference "The shipyard's \"Please name your new `<ship>`:\" prompt, wave 16", finding 3 | client (only the confirmed name reaches the game) | `enhNoBlankShipName` "No blank ship names" |
| The player's own ship's projectile turrets (wëap Guidance 4) aim at the exact intercept. The original's turrets lead to first order (the target's place plus its relative velocity times distance / shot speed) and miss fast crossing targets; NPC turrets, escorts' and bay fighters' included, always do. | Matthew 2026-11-27: "the original game's turrets are rather inaccurate. We can have a toggle for the player ship to use one or the other."; reference "A turret's lead, and a lead into a blind sector (the T leftover), wave 50" (`nova_plugin/player/turret_aim.ts`) | sim, per player: it changes only that player's own ship, carried as synced state on the ship (stamped at every insertion, a `setTurretAim` input record when it changes), so every peer runs the same simulation | `enhAccurateTurretAim` "Accurate turret aim" |
| A destroyed player ship respawns: when its explosion ends it comes back at the system's centre with full shields and armor (ionization cleared), keeping its hull, outfits, cargo, credits and escorts (a mission that fails on the player's destruction, mïsn Flags2 0x0004, still fails), and the game goes on. The original ends the game: "Ship destroyed." at the hit, the explosion, about 5 s of empty space with the view held, then the title with NO pilot loaded (no readout, only "<pilot> has been killed"); Enter Ship does nothing until Open Pilot or New Pilot, and the pilot file is untouched, so it reopens at its last departure. With the toggle off NovaJS does the same: no save from the hit on (so "Open pilots at their last departure", on by default, reopens it at its last departure; off, at its last periodic save, seconds before the death), the ship leaves the world when its explosion ends, and its client leaves the room 5 s later, which takes its escorts out for every other peer. If the connection stalled in the middle of it and the ship is in no world afterwards, nobody can say that it died: the title comes after the same 5 s, but with the pilot still loaded, as last saved, and a line that says so (`client/lost_transfer.ts`). "Ship destroyed." shows either way. | Matthew 2026-11-30: "Let's turn player auto-respawn into an option in the settings. Otherwise, it kicks the player back to the main menu with no pilot loaded."; reference "The player's death (death)" (`nova_plugin/player/respawn.ts`, `ship/death_plugin.ts` PlayerDeathSystem, `client/player_death.ts`) | sim, per player: it changes only that player's own ship, carried as synced state on the ship (a NoRespawn marker stamped at every insertion; the toggle changes only on the title, so no input record is needed), so every peer runs the same simulation | `enhRespawn` "Respawn after death" |
| A player's controls also go straight to the other players in the system who have this on, over a WebRTC data channel, so they see each other's actions sooner (about half the round trip between the two, where the server's path takes half of each one's round trip to the server). The server still receives and decides every input; a direct copy only arrives earlier, and nothing is lost when a connection fails. **Off by default**: a direct connection shows each player's IP address to the other, and to the public STUN service that tells a browser its address (Cloudflare's). Nothing WebRTC is created while it is off, a connection is made only between two players who both have it on, and switching it off closes them at once. The original has no multiplayer. | Matthew 2026-12-20 (#420): "a NovaJS Enhancements toggle, off by default"; `client/direct_connections.ts`, `communication/direct_inputs.ts` | client (the simulation's inputs are the server's log either way) | `enhDirectInputs` "Direct connections (shows your IP address)" (default OFF) |
| Touch gestures, for a finger only (a mouse click is unchanged): a tap on the radar opens the map (`m`); a tap on the secondary-weapon line cycles it (`w`); a tap on the target display cycles targets (Tab) and a hold there hails the target (`y`); a hold on a stellar selects it and hails it (a ship target is dropped first, since `y` hails a targeted ship ahead of the stellar); a tap on a disabled ship targets it and presses `b`, which boards it or says why not, as the key does. A tap is a release within 400 ms, a hold 450 ms held still (it acts while the finger is down), and a press that strays more than 12 px is a drag, neither. The original has no touch controls (the on-screen stick and fire buttons are NovaJS's own and are not behind this toggle). With the gestures on, the on-screen TGT and SEC buttons go, since the target-display and secondary-line taps do the same, and the secondary fire button rises into their space; with the gestures off they come back, so a touch player can still cycle targets and secondaries (Matthew 2026-12-20). | Matthew 2026-12-20: "realistically, this game only works on ipad-size screens and maybe also foldable phones. Let's add controls for what's missing"; `tap_targeting.ts` (tap / hold / drag), `client/touch_gestures.ts` (the actions), `display/status_bar_layout.ts` `touchPaneAt` | client (each gesture sends the keys' or a tap's own inputs) | `enhTouchGestures` "Touch gestures" |
| `d` closes the hail window (the comm box for a ship, a stellar or an escort, from any of its pages, the price popup included), as Esc does; `t` still demands tribute. The original's `d` is a second Demand Tribute key and does nothing on a ship. | Matthew 2026-11-27: "make `d` close the open hail window since `esc` always exits fullscreen"; reference "Hail dialog keys and Flags2 0x0001 (K5), wave 39" (`spaceport/hail_dialog.ts`) | client | `enhHailDCloses` "d closes the hail window" |
| `y` presses the accept / affirmative button and `n` the refuse / negative one of the choice dialog on top, whatever their captions: every mission offer (on landing, in the bar, over the outfitter and shipyard, and a ship's in flight; renamed buttons such as "Go after them" / "Let it go" too; a can't-refuse offer's lone Okay takes `y`, and `n` does nothing, as on any one-button notice the same popup shows: a briefing, the BBS's "no missions", the bar's "no ships for hire"), the jettison confirm (OK / Cancel) and a hail price popup (`y` Accept Price or Pay; `n` Never Mind where there is one: Lower Price is a counter-offer, so `n` presses nothing beside it). Never under a text field, never a held key's repeat, and only on a dialog: in flight `y` still hails, the shipyard's `y` still opens Your Ships, the hail dialog's comm page keeps the original's do-nothing `y`. In the original's offer the first letter of a button's caption presses it, so `y` / `n` answer Yes / No only and do nothing on renamed buttons (reference "Letter keys in a mission offer (K11, wave 55)"); NovaJS does that too, toggle on or off (`g` / `l` there), and a letter that starts a caption goes to that button before `y` / `n`. | Matthew 2026-11-28: "`y` and `n` should apply to choice dialog boxes (including when choices are renamed)" (`spaceport/menu_controls.ts` answerButtons) | client | `enhYesNoKeys` "y and n answer dialogs" |
| A mass expansion (any outfit that takes hold space: Mass Expansion, the Mass Retools, Sigma Mass Expansion) on a hull that takes none (shïp Holds < 0, e.g. Sigma Expansion's IDA Frigate "Warship") is captioned "Can't take mass expansions!" beside its greyed Buy. The original greys Buy and says nothing, the pane showing only the price. | Matthew 2026-11-29: "Let's add the enhancement"; reference "A mass expansion on a negative-Holds hull (idamass)" (`spaceport/outfitter.ts` denialCaption, NO_MASS_EXPANSIONS_CAPTION) | client | `enhMassExpansionCaption` "Explain refused mass expansions" |
| The galaxy map (and the hypergate map) zooms continuously: x 1.3225 a - / + button or `-` / `=` press, a wheel notch x 1.15 and a pinch smoothly, both about the pointer; an arrow press pans 40 screen px; the pan is clamped near the galaxy. The original has seven fixed levels (42.1, 56.2, 75, 100, 133.3, 177.7, 237 %; the - / + button greys out at the ends), keeps the view's centre when it zooms, pans 10 map units an arrow press at every zoom, and never limits the pan. Both open at 177.7 %. With the toggle off, a wheel notch steps one level and a pinch a level for each x 4/3 it gathers, about the view's centre. | Matthew 2026-11-27: "Keep smooth zoom. We could add the original behavior as an option if you toggle off the enhancement we made."; reference "Star-map nebulae (nëbu), wave 53", items 1 and 4 (`spaceport/system_graph.ts` smoothMapControls, `spaceport/starmap_viewport.ts` ORIGINAL_MAP_SCALES) | client | `enhSmoothMapZoom` "Smooth map zoom" |
| Trackpad two-finger scroll and a mouse drag pan the galaxy map. The original's plain left-drag does not pan (it selects the system under the press, wave 53); its trackpad behaviour was never measured. | aaf38494 (2026-11-23), a NovaJS input addition (`spaceport/starmap_gestures.ts`, `spaceport/starmap_input.ts`) | client | none: kept with "Smooth map zoom" off too (the ruling covered zoom and the arrows) |
| Murk and cloak fades are smooth (a plain alpha), under a faint haze of the system's background colour (alpha 0.3 x murk / 100 over the whole space view). The original fades a sprite in 32 steps at its 16-bit colour, each 5-bit channel scaled with a floor (floor(src x n / 32)) and a small term of the background colour OR-ed in, so the dark parts of a sprite drop out first, and draws no haze. The murk's reach is the measured one either way: 32 - floor(murk x d^2 / 82944) of 32 steps, no clear zone, gone at 1629 / sqrt(murk) px (163 px at murk 100, 515 at 10); it replaced NovaJS's guess (clear to half of 120 x 100 / murk px, then linear), which left the stock low-murk systems nearly clear. | Matthew 2026-12-03: "Murk looks a bit off ... It's like it's removing color bit depth or something ... If we find a way to reproduce the effect, we can add a toggle."; reference "Murk and fades (murk)" (`display/quantized_fade.ts`, `display/system_environment_plugin.ts`) | client (display only) | `enhSmoothFades` "Smooth fades" |
| A ship between two of its sheet's headings shows an in-between frame made by optical flow between the two neighbouring frames, warped from the nearer one alone so detail stays as crisp as a sheet frame (every layer together: hull, glow, lights, weapon flash, alt image, each banking and animation set), about 2.5 degrees apart (3 in-betweens a gap for a 36-frame sheet, 1 for a 64-frame one), drawn rotated by what is left over (at most half that spacing, about 1.25 degrees) so a turn is continuous rather than stepping; the parts of the picture that stay put (the Pegasus's saucer) stay put. The original shows the nearest frame, unrotated (no interpolation). NovaJS used to show the nearest frame rotated by the remainder, which rocked the whole picture, baked lighting and tilted perspective included, by up to half a frame step; that is now only what a ship shows for the moment before its in-betweens are made (in a worker, from whatever sheets are loaded). Projectiles and asteroids keep the residual rotation. | Matthew 2026-12-05: "we just rotate the sprite to interpolate, but this looks awful on a ship like the Pegasus ... Can we do a better interpolation method, maybe with some kind of pixel flow estimation"; 2026-12-12: the unrotated in-betweens were "a bit choppy ... a fully smooth turn looks better"; 2026-12-13/16: blended in-betweens doubled fine detail (the Manticore's spinning dome), so every ship's in-betweens warp the nearer frame only (`display/rotation_flow.ts`, `display/smooth_rotation.ts`) | client (display only) | `enhSmoothShipRotation` "Smooth ship rotation" |
| The 2x-speed badge sits flush in the top-left corner, with a "x2 waiting for N of M" line while peers vote. | Matthew 2026-11-23: "shove the 2x indicator flush to the top left"; R3 #371 | client | none: the badge is the original's (cicn 20000); the voting line is multiplayer-only |
| UI scale and global scale (Preferences > Display). | NovaJS-only; machine-local by design (`title/client_prefs.ts`) | client | already its own setting |
| Stars are fixed in the system: the same place always shows the same stars, and flying away and back finds them again (each star has a fixed place on its parallax plane, dealt per system, depth slice and 1,024 px cell). The original keeps about 20 stars on a field the size of its play area that wraps: a star leaving an edge comes back at a random place on the opposite edge. Either way the stars have the measured look (spïn 700's 16 sprites, speeds 0.65-1.0 of the ship's, whole pixels, murk dimming every star alike). | Matthew 2026-11-30: "I prefer that stars are consistent across the whole system and don't change as you fly around"; reference "Starfield (starfield)" (`display/starfield_plugin.ts`) | client | `enhFixedStarfield` "Fixed starfield" |
| In-game confirm and notice alerts in the game's own look: the hangar's sell confirm and the Jettison Cargo confirm (in flight and landed) draw on the briefing popup frame (PICTs 8524-8526) with the red pill buttons (Cancel / the verb at the mission offer's No / Yes anchors; the jettison's OK reads Okay, the game's caption), white Geneva text. The original shows both as white Mac OS alerts with the EV Nova icon and Aqua buttons (the hangar's is NovaJS-only). Keys and answers are the same either way. Not covered, Mac style whatever the toggle says: every dialog the player types into (the trade center / outfitter quantity dialogs, the bar's "Amount to bet:", the star map's Find, the Buy Ship name and capture rename prompts) and everything on the title screen. The outfitter's sell refusals are not part of it either: the original draws those in this same popup frame, so NovaJS always does (reference "Outfitter sell refusals and quantity dialogs (dialogs)"). | Matthew 2026-12-01, on the mock-ups: "let's use the new nova-style ones everywhere except where the player has to enter a quantity. (and also not on the main menu cases I mentioned earlier)"; his earlier ruling the same day keeps non-gameplay (title / pilot / preferences) dialogs Mac style (`spaceport/nova_dialog.ts`, `alert_confirm.ts`) | client | `enhNovaStyleDialogs` "Nova-style game dialogs" |
| Star density: 49.4 stars per megapixel by default, the WINDOWED original's (about 19 stars on its 637x604 play area); the original holds the same ~20 stars at any size, so fullscreen at 1920x1080 it shows only about 10 per megapixel. Preferences > Display "Star density" moves it from 10 (the fullscreen original) to 150 per megapixel, live, saved per browser. | Matthew 2026-11-30: "Let's use the same density as windowed nova has rather than spreading out just 20 stars across the screen. We can also have a slider for this in options." (`display/star_density.ts`, `display/star_density_setting.ts`) | client | its own setting (Preferences > Display) |
| Pilot history: every departure (and each mission, purchase and capture) records a checkpoint, and Open Pilot > History… shows them with Rewind, Export copy and Fork…. Fork… copies the selected checkpoint into a NEW pilot under a name the player picks (offered as "<pilot> (<checkpoint label>)"): its own save, its history up to that checkpoint (so it can rewind within its own past), and the original's profile, controls and settings; the original is not changed. Open Pilot's own Fork… copies the pilot as it stands, whole history included ("<pilot> (copy)"). Both are title-only, as Rewind is. The original keeps only the pilot file it writes at each departure. | Matthew 2026-11-28: "Players should be able to fork their pilot file (at a given point in history) into a new pilot, possibly with a new name." (`title/pilot_history.ts`, `title/pilot_registry.ts` forkPilot, `title/pilot_fork.ts`) | client (pilot files only; the sim never sees them) | none: NovaJS-only, with no original behaviour to restore |
| NovaJS saves the pilot every 10 s in flight, so a pilot reopened as it stands carries everything since its last departure; the original saves only on departure, so its Open Pilot always gives back the last departure (the save-scum `esc`, `o`, Return, `e`). With the setting on, Open Pilot first rewinds the pilot to its last departure (or to a checkpoint the player rewound to in History…) through History's own rewind: the later game is kept as "Before rewind", and a pilot still at that departure opens as-is with no new entry. Open Pilot itself no longer starts the game: the pilot becomes active and the main menu shows its stats, as the original's does; Enter Ship flies it. | Matthew 2026-11-30 ("a setting that makes opening a pilot automatically revert back to the last planet they departed"; "after opening a pilot, let's stay on the main menu") (`title/pilot_history.ts` rewindToLastDeparture, `title/pilot_registry.ts` openPilot) | client (the rewind rewrites this browser's pilot before any room is joined) | "Open pilots at their last departure" (Preferences > Display, saved per browser), default ON = the original; OFF opens the pilot as it stands |
| The status bar's debug buttons ("Add Enemy", "Give 1M Credits", "Clear Legal Record"), testing cheats the original has no counterpart for. Hidden by default; a hidden button is not drawn and takes no clicks. A pressed cheat still rides an input record, so whether a peer shows the buttons never reaches the simulation. | Matthew 2026-11-28: "Let's have a setting that shows / hides these and default them to hidden" (`display/debug_buttons_setting.ts`) | client | Preferences > Display "Show debug buttons", default OFF, saved for this browser (not the pilot) like the scales; `novaSettings.debugButtons = true` in the console shows them for the session only |
| Option+Return (Alt+Enter) toggles browser fullscreen on every screen, and Preferences > Display has a "Fullscreen" button. In Chromium, Escape reaches the game while it is fullscreen (Keyboard Lock, `navigator.keyboard.lock(['Escape'])`, Matthew 2026-11-27), so it does what it does windowed and in the original (quits to the title from flight, leaves the spaceport, closes a venue, the map or the hail window); holding Escape still leaves fullscreen, and a held Escape's repeats never quit to the title. Safari and Firefox have no Keyboard Lock: there Escape still only leaves fullscreen. The original picks full screen or a window with its "Run in a window" pref and uses plain Return for the default button (Leave in the spaceport, closing the outfitter and the BBS). | Matthew 2026-11-24 (fullscreen moves off plain Return; `client/fullscreen.ts`); reference "The UI screen x key matrix, wave 11" | client | none: a browser page cannot take the screen without a key or a click, so there is no original to restore. Plain Return presses the landed screens' default button as the original's does (Leave in the spaceport, Done / Leave in the venues: b70d4d51) and does nothing in flight |
| Every capture the odds table allows is at least 1%. The original reads 0% against overwhelming crews. | Matthew 2026-11-23: "There should always be at least a 1% chance to capture a ship" (`ship/boarding_component.ts` CAPTURE_CHANCE_MIN) | sim | room rule |
| A direct hit by a shot with ProxRadius > 0 fires its submunitions. On the original a small fuse loses the race to the body and no subs appear. | Matthew 2026-11-23: "Prox radius > 0 can serve as the flag that forces subs to fire" (`combat/submunition_rule.ts`); reference "Submunitions wave 10" | sim | room rule |
| Beams fire submunitions at the end of their ray when they end. The original has no beam subs (reference "Submunitions wave 11": none on a hit, none when the beam ends). | Matthew's rule, restored in 1a62e1c9 ("Beam subs ... are a NovaJS extension"), confirmed 2026-12-30 ("Beams are allowed") | sim | room rule |
| Weapons that release each other as submunitions (A into B into A) are bounded by SubLimit too: a chain releases each weapon at most as often as that weapon's own SubLimit says, and at least once, so a loop whose limits are unused (0, -1) goes round once. The Bible gives SubLimit to a weapon that splits into copies of itself; what the original does with such a loop is unmeasured, and no stock or installed weapon is in one. | Matthew 2026-12-30: "check how many times the next weapon in the chain has been fired. If it's past that weapon's limit, end the chain" (`combat/submunition_rule.ts` submunitionChainEnds) | sim | room rule |
| A board that succeeds sets the boarder's velocity to the boarded ship's (heading kept), so the two hulls don't drift apart behind the plunder dialog, which does not pause the sim. Refused boards change nothing. The original's velocity after a board is unmeasured (the gate already holds the relative speed under 7.5 px/s, so any difference is small). | Matthew 2026-11-24: "Upon boarding a ship, we should set the player's velocity equal to that ship's" (`ship/boarding_component.ts` matchBoardedVelocity); reference Pending "U9 velocity" | sim | room rule |
| Bay fighters still in flight count against the bay's capacity when buying, and block selling the bay ("You can't sell this while its fighters are deployed."). | Matthew 2026-08-09 (`spaceport/deployed_outfits.ts`), 2026-08-17 launcher sell rule (`spaceport/outfitter_rules.ts`); listed as "the deployed-fighters trade block" in the reference | sim (it decides what the ship carries at lift-off) | room rule |
| An OWNED escort (provenance "captured": a prize kept with "Use As Escort", the hull the pilot left for a prize with "Use As My Ship", a stored ship sent along from the hangar, or the pilot's old hull left behind in a hangar swap) that lands with the player is rearmed back up to the ammo it had aboard when it became an escort, never past it (and, like every restock, only as far as the hull's free mass allows), at the same lift-offs where a hired escort is rearmed to its ship class's stock loadout (Matthew 2026-11-27). Fuel and hull repair are the same for both. Ammo outfits the snapshot does not name are left alone, and an upgrade swaps in the new class's stock loadout as the new target. Escorts made from the player's own ships, and ship storage itself, are NovaJS additions, so this is a rule for a NovaJS feature. Escorts saved before the rule take their counts at load as the target. | Matthew 2026-11-24: "refill their ammo stores to whatever the player left the ship with when they swapped it to an escort", "at the same events as we refill normal hired escorts" (`spaceport/escort_restock.ts`, `player/player_escort.ts` OWNED ESCORT AMMO) | sim (it decides what the escort carries at lift-off) | room rule |
| The per-day BuyRandom / HireRandom roll is off: anything with a nonzero chance is offered every day. | Matthew 2026-08-14: "disabled for now" (`spaceport/day_roll.ts` BUY_RANDOM_DAY_ROLL_ENABLED) | sim (a shop's stock is shared by everyone docked there) | room rule |
| Higher engine limits: a system holds up to 4,096 submunitions and 5,120 projectiles in all (a ship's own shots get the top 1,024), 128 beam submunitions and 256 beams, and 110 ships besides the pilots' (128 in all for a planet's defenders); every descendant of one directly fired shot shares a budget of 256 spawns, and a refused beam keeps its weapon ready. The original holds 128 projectiles and 64 beams, whatever fired them, a refused shot or beam costing its weapon's reload (beams measured, wave 60; projectiles confirmed by Matthew 2026-11-28), and 55 ships besides the player (64 in all for defenders) (Max Shots / Beams On Screen, Max Ships In System; measured, waves 58 and 60). | Matthew 2026-11-27: "I'd like to raise this limit if possible ... (firing a weapon and having the projectiles never appear...)", with a guard against cheat weapons that "sub into 5 copies of self"; the projectile caps are Matthew's ruling of 2026-12-10 (soft 4,096 / hard 5,120, with the sim perf work of #392), superseding the 256 / 512 of 2026-11-28 (`core/engine_limits.ts`, `ship/ship_cap.ts`); reference "The shot cap, wave 58" and the beam and ship cap sections after it | sim | room rule `limits`: `novajs` (default) or `original` (see "Room rules") |
| A point defense weapon shoots a missile aimed at ANY ship of its flock (its leader, a fellow escort, the leader's escorts, bay fighters; NPC fleets alike), not only one aimed at its own ship. The original's escorts (the player's and an NPC fleet's) cover their leader alone; nobody else covers anyone (reference "Point defense covering the fleet (pdcover)"). | Matthew 2026-11-29: "Escorts should collaboratively try to shoot down threats with their point defense ... if one of them, or the main ship, is targeted by a missile that's in range of another's point defense, that one should try to shoot it down" (`combat/flock.ts` pointDefenseCovers) | sim | room rule `pointDefense`: `novajs` (default) or `original` (see "Room rules") |
| A wormhole holds the exit an entry drew for 7 s of simulation time, restarted by every entry, so another pilot (or anything else that goes through it) close behind comes out at the same exit. The original draws every entry's exit on its own. | Matthew 2026-11-28: "a specific wormhole goes to the same destination for like 7 seconds ... to explain why escorts follow you successfully, and to let multiplayer ships follow you if they're quick" (`travel/gate_transit_plugin.ts` WORMHOLE_WINDOW_MS, wormholeExit) | sim | room rule `wormholes`: `novajs` (default) or `original` (see "Room rules") |
| Projectile collisions are SWEPT: a shot (gun shot, missile, submunition) hits anything its hull touched on the way from where it began the tick to where it ended it, not only what it overlaps at the end, so a fast shot (a Kinetic Hyperaccelerator's 60 px a tick at 60 Hz) no longer skips over a small ship between two samples. The sweep is in the target's frame (relative motion: point defense meets a fast missile head on, a ship flying through a slow shot is hit), a shot fired this tick sweeps from its spawn point (its hurtbox now arrives on the tick it is fired), several targets crossed in one tick are struck first along the path, and a swept hit detonates the shot where it touched the hull. Nothing sweeps across a teleport or jump. Beams, blasts and proximity fuses keep their end-of-tick rules. The original tests each shot only where it ends a frame, and fast shots pass through small targets. | Matthew 2026-12-02: "The original does not do this, and it's actually quite annoying. Our collision detection already doesn't perfectly match the original (it had some really odd beam collisions, for example), so I'm fine with just enabling it without a setting." (`core/collisions_plugin.ts` SweptCollider, findCollisions) | sim | none: always on, by that ruling (no room rule) |

No longer departures (they were listed as deliberate non-fidelity, but now
match the original): **one plunder per hulk** (the original does the same,
reference wave 8), **the boarding alignment rule** (29° and no message
since ruling #378, ef61904a) and **player self-repair** (the inherent 20-45 s
repair droid is gone, Matthew's ruling "Remove player auto-repair", #383 on 2026-11-27: a disabled player without a
ModType 49 repair outfit stays disabled, as the original's does, reference
"A disabled player (A10), wave 37").

Not a departure, recorded because it changed (perf PR #392, 2026-12-10): a
projectile steers toward its target only if its wëap Guidance is guided
(`combat/projectile_plugin.ts` ProjectileGuidanceSystem requires the
GuidanceComponent, which only guided shots carry). Before, any shot with a
target and a nonzero turn rate homed, so plug-in weapons that give an
unguided, turret, quadrant, rocket or freefall-bomb weapon a GuidedTurn
(e.g. Alternate Missles' "Flare lit", extra-outfits' "Duplicator Mine"
parts and "Rear Missile", Gravitron's "Gravitron Blaster"; no stock
weapon) curved after their targets. The EVN Bible says GuidedTurn is
"Ignored for anything but guided weapons", so they now fly straight, as on
the original. Kept deliberately.

## Room rules

A room rule is a simulation departure that every peer of a room runs
(`packages/nova/src/nova_plugin/core/room_rules.ts`). The server picks the
rules: `settings/server.json` `"roomRules"` (a missing or malformed value
means the default), overridden by an environment variable where one exists.
When the relay opens a room it logs them as a server-authored `roomRules`
input in the room's first record, beside the room seed, so the archive,
every peer and a late joiner (through the log or a baseline) apply the same
rules at the same tick; a peer that sends one is dropped. A world no record
reached (local play, specs, benchmarks) runs the defaults. The rules are
per server today: every room of a server runs the same ones.

| Rule | Values | Override |
|---|---|---|
| `limits`: the engine's population limits (`core/engine_limits.ts` ENGINE_LIMITS, `ship/ship_cap.ts`) | `novajs` (default), `original` | `NOVA_ROOM_LIMITS` |
| `wormholes`: whether a wormhole holds its exit for a moment after a ship goes through (`travel/gate_transit_plugin.ts` WORMHOLE_WINDOW_MS) | `novajs` (default), `original` | `NOVA_ROOM_WORMHOLES` |
| `pointDefense`: which missiles aimed at someone else a point defense weapon shoots (`combat/flock.ts` pointDefenseCovers) | `novajs` (default), `original` | `NOVA_ROOM_POINT_DEFENSE` |
| `massTrick`: whether the outfitter sells back a hold-granting outfit (a Cargo Expansion) the hold still needs (`spaceport/outfitter_rules.ts` canSellOutfit) | `original` (default), `prevent` | `NOVA_ROOM_MASS_TRICK` |

### `pointDefense`

Matthew 2026-11-29: "Escorts should collaboratively try to shoot down
threats with their point defense. For example, if one of them, or the main
ship, is targeted by a missile that's in range of another's point defense,
that one should try to shoot it down."

Under both rules a point defense weapon shoots a PD-vulnerable missile
aimed at its own ship, and never a missile launched by its own flock.
Under `original` an escort's point defense also shoots a missile aimed at
its flock's LEADER (the player above a hired escort, the lead of an NPC
fleet) and nothing else, as measured on the original
(docs/reference_experiments.md, "Point defense covering the fleet
(pdcover)"): the player's hired escorts shot every missile a raider
launched at the player, and an NPC fleet's escorts every missile the
player launched at their lead, but the player's own point
defense never shot a missile aimed at its escort, an escort never shot one
aimed at its fellow escort right beside it, and a fleetmate of an NPC fleet
never shot one aimed at its fleetmate. Under `novajs` every ship of a flock
covers every other: the leader covers its escorts, escorts cover each other
and the leader, and bay fighters are part of it, for the player's flock and
NPC fleets alike. A missile aimed at a ship outside the flock is never
covered under either rule (the original's bystanders, neutral or hostile to
the launcher, never shot one). Which of several missiles a turret takes is
unchanged: the closest, whoever it flies at (a GUESS: the original's choice
between a missile at itself and one at a flock-mate was not measured).

### `massTrick`

Matthew 2026-11-30, on the wiki's "Mass Trick"
(https://evnova.miraheze.org/wiki/Nova:Mass_Trick): "Let's allow this by
default, with a setting to prevent it (by refusing the sale of the cargo
expansion if it would reduce cargo below 0, I think)."

This is the one room rule whose DEFAULT is the original's. Under
`original` an outfit that grants hold space (a Cargo Expansion, a Cargo
Retool) always sells back, as measured on the original
(docs/reference_experiments.md, "Selling cargo expansions below zero
(masstrick)"): freight the hold left cannot take is destroyed, unpaid (cut
like a trade-in's hold, every commodity by one fraction; mission cargo is
never dropped), and with the hold empty it may go below zero, so the free
mass of the mass expansions bought on the expanded hold stays. Every
readout shows a negative hold as 0, and nothing (the trade center, the
fleet pool, plunder, scooping, mission cargo) puts anything in it. Under
`prevent` the outfitter refuses the sale when the hold left would not take
the freight aboard or would go below zero, with NovaJS's own modal alert
"Can't sell that item, because your cargo would no longer fit afterwards."
(the original has no such refusal).

### `wormholes`

Matthew 2026-11-28: "Let's make entering wormholes temporally localized,
in the sense that a specific wormhole goes to the same destination for
like 7 seconds. ... The idea is to explain why escorts follow you
successfully, and to let multiplayer ships follow you if they're quick."

Under `novajs` an entry into a wormhole draws its exit as before (one of
the wormhole's links, or for a link-less "random" wormhole a draw the
browser turns into another link-less wormhole), and the wormhole then
holds that exit for 7 s of simulation time. Anyone who enters the same
wormhole before then, another pilot or anything else the simulation
carries through it, comes out where the first ship did (the same exit,
and the same emergence heading where that exit's is random), and each
such entry restarts the 7 s, so a quick chain of followers arrives
together. The window is the wormhole's own state from the last entry, not
a clock shared by all wormholes, so a follower a moment behind never
misses because a bucket boundary fell between the two. Past the 7 s the
next entry draws afresh. Under `original` every entry draws on its own,
as on the original. Hypergates are not affected: the pilot picks their
destination.

Escorts are not what the window carries: under both rules a pilot's
escorts go through a gate with the pilot, swept on the pilot's entry
(`escorts/player_escort_plugin.ts` EscortFollowGateSystem), so they arrive
with the pilot whatever the rule. NPCs do not enter wormholes in NovaJS
today (traders and warships leave them out of their stops), so in play the
window joins pilots.

### `limits`

|  | original | novajs |
|---|---|---|
| projectiles alive: a submunition is refused at | 128 | 4,096 (soft) |
| projectiles alive: a directly fired shot (a ship's gun, turret, point defense, launched missile) is refused at | 128 | 5,120 (hard) |
| beams alive: a beam submunition / a ship's beam is refused at | 64 / 64 | 128 / 256 |
| spawns shared by every descendant of one directly fired shot | no limit | 256 |
| a beam refused by a full table costs its weapon's reload | yes (measured) | no |
| ships besides the pilots' own: an NPC arrival (traffic, a fleet, reinforcements, a person) or a bay launch is refused at | 55 | 110 |
| ships in all: a planet's defender (and anything else the sim adds) is refused at | 64 (GUESS: the Bible's number; defenders got past 55) | 128 |

Under both, a full table refuses the NEW shot and never removes one that
is alive, and a refused shot takes no ammo (a refused bay launch keeps its
fighter in the bay). A pilot's own ship (and the escorts it brings in) is
never refused. The family budget is split evenly among each shot's
children, so it bounds a family of any shape: one DVrger missile (109
projectiles) fits, the synthetic "5 copies of itself, SubLimit 9999" cheat
weapon stops at 256 descendants. It bounds growth, not lifetime: a shot
whose burst is a single child only hands its place on, so that child
costs nothing. Plug-in walls and fields are built from such chains
(Alternate Missles' Hex Trap Missile: 24 one-frame "Hex wall"s that each
replace themselves for SubLimit 375 generations, 9,018 spawns but 24
alive; Gravitron's Graviton Torpedo: 40 chains of 60), and charging a
spawn per generation made them vanish within a few frames.

The 2026-11-28 projectile caps (soft 256 / hard 512) came from these
measurements (2026-11-28, the MacBook under
heavy load from other agents (load average 12-30 on 10 cores), so absolute
times run 2-3x high; compare the columns):

| scene (`packages/nova/scripts/`) | original | novajs | uncapped / other caps |
|---|---|---|---|
| DVrger flood: 300 "DVrger missile"s, one every 2 steps (`submunition_benchmark.mjs --weapon 'Alternate Missles:298' --steps 600 --fire-every 2 --shots 300`), sim ms a step at the plateau | 1.8 ms, 126 alive | 3.2 ms, 253 alive | soft 384: 9.0 ms (378); 512: 12-14 ms (504); 768: 21.6 ms (750); none (before wave 58): 17.5 ms, peak 1,012 |
| Self-replicator (`--weapon replicator`: 5 copies of itself, fire at nearest, SubLimit 9999; 20 shots, one every 30 steps) | 0.6 ms, 127 alive (the table full) | 1.0 ms, 220 alive (each family stops at 256) | no limits: killed after 6 min at 3.6 GB, still growing |
| Big fight, real data (`big_fight_benchmark.mjs --data real`: 84 warships, 260 missiles kept in flight, PD), ms a tick (step + snapshot) | 9.2 ms, 128 projectiles | 24.6 ms, 512 | hard 256: 16.7 ms; 384: 21.1 ms |
| Big fight, synthetic data | 6.5 ms, 128 | 17.7 ms, 512 | |
| Beams: Thunderhead Lances fired straight at a target (`--weapon nova:166 --fire-every 1 --volley K --beam-caps inf,inf`), sim ms a step | | | 66 beams 0.4 ms; 132 1.0 ms; 264 2.9 ms; 528 3.8 ms |
| Browser (`submunition_flood_browser.mjs`, headless Chrome on SwiftShader): 16 DVrger launchers held 60 s | 128 projectiles; frame p50 18-60 ms | 511; frame p50 16-68 ms | the frame time follows the machine's load, not the count: no difference visible; heap after GC +2.4 / +3.8 MB, no page errors |
| Browser: 100 Vell-os Javelins (a bay of fighters, 3 beams each) | 150 s: ships held at 64, the bay kept the rest | 50 s: 53 ships (one launch every 1.5 s) | |

Reading: a projectile costs the simulation about 20-30 µs a step (a beam
about 7), on top of a tick budget of 16.7 ms that rollback resimulation
must also fit into. Submunitions are capped at 2x the original's table, so
the worst flood a plug-in weapon makes stays near 3 ms a step; directly
fired shots get 4x, so a ship's shot appears unless the system holds 512
projectiles, which only an extreme brawl reaches (the big fight above, at
2.5x the original's cost). Ships get 2x the original's counts.

**Raised 2026-12-10.** Matthew's ruling of 2026-12-10 superseded the
2026-11-28 projectile caps: soft 4,096 / hard 5,120, as the sim perf work
of #392 (spatial-hash broadphase, lazy hulls, indexed point defense and
decoys, O(1) live-shot counts) proposed. Beam caps, the family budget and
the ship caps did not change; the family budget still stops a
self-replicating weapon at 256 descendants each. Measured on the
integration branch (2026-12-10, load average 5-6 on 10 cores), ms a tick
(host.step + host.snapshot):

| scene (`packages/nova/scripts/`) | before #392, 256 / 512 | after #392, 256 / 512 | after #392, 4,096 / 5,120 |
|---|---|---|---|
| Big fight, real data (`big_fight_benchmark.mjs --data real`: 84 warships, 260 missiles kept in flight, PD) | 17.6, 510 projectiles | 10.2, 510 | 21.5, 1,785 (peak 2,232) |
| The same with 2,000 missiles kept in flight (`--missiles 2000`) | 18.0, 510 | | 40.4, 3,103 (peak 3,951) |
| `scale_benchmark.mjs`: 50 ships, about 5,000 projectiles, 100 beams | | | 21.1 (step 10.4, snapshot 10.7); a 5-tick rollback 109 ms |

So a brawl held under the old caps now costs about 60% of what it did,
while one the new caps let grow passes the 16.7 ms tick well before 2,000
live projectiles: a system that full slows the simulation instead of
refusing shots.

The planet-domination tactic Matthew remembered (fill the system with
escorts and launched fighters so the defence fleet cannot launch) does not
work on the original as measured: with 55 fighters out, all six defenders
of a demand still launched (reference "The ship cap, beamcap (wave 60)").
Both rules keep that: defenders are held only by the whole system's count,
and a fleet must still be beaten to dominate. Not measured, and not
implemented: whether a fleet that cannot launch at all (a system of 64)
counts as beaten; the original's 55-ship refusal of MISSION ships (NovaJS
places every mission ship: they arrive through their owner's addEntity
record); whether hired / captured escorts and traffic arrivals are held at
55 (NovaJS: escorts are never refused, traffic is).
