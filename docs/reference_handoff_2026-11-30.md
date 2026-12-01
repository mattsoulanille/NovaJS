# Reference Mac handoff: open measurements (2026-11-30)

These are the questions about the original EV Nova that NovaJS still needs answered by measuring on the reference
Mac ("seal"), as of main `25e52322`. Each item says what to measure, what NovaJS does today, and what counts as
done. They are ordered by how much they matter. Items 1–7 change behaviour players see now; the rest are
backlog.

The hub keeps its own working copy of this queue in `~/.config/novajs-hub/REFERENCE_EXPERIMENTS_53.md`. This file is
the self-contained version.

---

## Rules (read first, all of them)

- **Measure the running game only.** Never copy, disassemble, decompile, hex-read, or run `nm` / `otool` /
  `strings` on the EV Nova executable or its frameworks. Don't read old disassembly notes either (Matthew,
  2026-11-28). Reading DATA resources (plug-ins and Nova Files through our parser) and the EVN Bible
  (`packages/nova/EVN_Bible.txt`) is fine.
- **Access.** Use ssh `matthew@10.77.0.2` with `~/.ssh/fox` (`-o IdentitiesOnly=yes -o BatchMode=yes`). The Mac is on an
  isolated VLAN, reached through terrapin's proxyJump. Drive it only through `scripts/novaref/novaref.mjs`; read
  `scripts/novaref/README.md` and the "Reliability notes" in `docs/reference_experiments.md` first.
- **The lock queue.** Set `NOVAREF_OWNER=<your-slug>` and `novaref priority <slug> <n>`. Pass `--lock-wait 3600` on every
  call; the flag needs a value. End every session with `novaref recover --lock-wait 3600` and report its output,
  which should be `matt_matches_backup: true` with no leftovers. Clear your priority when you are done.
- **Pilots.** Use COPIES of pilots only. Matthew's `Matt` pilot and `Pilots-backup/` are untouchable, and Matt is
  never loaded with a test plug-in.
- **Plug-ins.** Install test plug-ins per run and always remove them afterwards. Use run-only kits: override stock
  resources, or use the kit id ranges in `scripts/novaref/kits/`, since the kit name list is full. Don't change
  system settings.
- **Third-party plug-ins on seal:** ARPIA may be installed PER RUN (Matthew 2026-11-30), removed after each run and never with Matt loaded. Star Wars and Extra Outfits are not
  approved: use stand-in kits for those.
- **Flight and recording.** Never press Escape in flight, and never record device 0.
- **Audio.** Capturing it through BlackHole is approved; the microphone is NOT. Restore the default audio output after
  each run. Identify Beep2 (snd 151) with `scripts/novaref/analysis/beep_id.mjs`, not `snd_match.mjs`.
- **Evidence and write-ups.** Evidence goes in `~/.local/share/novaref/evidence/<date>-<slug>/`, never as binaries in
  git. Write each finding as a section in `docs/reference_experiments.md`, in the same style as the existing ones:
  - a heading with the answer in it;
  - the runs table;
  - the findings;
  - "NovaJS (main <sha>)" with file:line and matches / mismatch;
  - the evidence path.
- **Applying fixes.** If you also fix NovaJS, follow the usual landing checks: a clean build and test, then
  `determinism_check.js 8 600`, then `binary_wire_e2e.mjs` at 1x and 2x. A sim schema change needs an "Also under 8"
  note in `communication/rollback_protocol.ts`. If you only measure, a docs-only commit is fine.
- **Free ports.** Don't use port 8000.

---

## High priority: NovaJS is running on a guess here today

### 1. Ammo-only warships: armed or not? (U1)
- **Question:** does an always-hostile AI 3 warship whose ONLY weapons are ammo weapons attack the player and show
  red corners? Matthew's ruling is "armed" until this run settles it.
- **Conflicting evidence so far:**
  - The "Unarmed on-sight hostiles (unarmed)" section: immobile kit discs of gövt 362 carrying only an ammo turret
    (0, 2 or 10 rounds) or a 5-round missile read YELLOW and never fired.
  - Wave 15 W1: a MOBILE, missile-only TRAFFIC hull attacked the player.
- **What to run:**
  - a mobile traffic (not mission) ammo-only AI 3 of gövt 362;
  - the same with 0 rounds;
  - a mission-placed one, to check whether mission ships load their rounds.
- **NovaJS:** `npc/on_sight.ts` `isArmed` treats any weapon with a reach, ammo or not, as armed.
- **Why it matters:** stock Auroran and Thamgiir interceptors carry only the ammo-fed Hail Chaingun.

### 2. Do several jump-time outfits add? (J1)
- **What to run:** a 200+ ton kit hull (3 days/jump), with:
  - one ModType 22 ModVal -1 outfit;
  - two copies of it;
  - a -1 plus a -2;
  - a -5 on a 1-day hull, to check the 1-day floor.
- **What to read:** the date before and after one jump.
- **NovaJS:** sums them, `max(1, base + Σ ModVal × count)` in `nova_plugin/player/calendar.ts` `daysPerJump`.
  Also check whether the base uses the hull's Mass field. NovaJS reads the derived ship mass, which no outfit
  changes.

### 3. ARPIA arena mechanics (A1–A3)
NovaJS implements ARPIA's Spaceball arena, but three rules are guesses. Use stand-in kits; ARPIA isn't on seal.
- **A1.** Does an AI 3 / AI 4 warship of a govt that has NO enemies and is not xenophobic attack a xenophobic
  (always-attacks) UNARMED ship that never fired at it? NovaJS: no, because hostility is one-way, so the arena's
  "ARPIA Team" ships ignore the ball. If the original says yes, the arena works as designed.
- **A2.** Does an armed stellar whose govt has no enemies (govt -1, a point-defense spöb Weapon) fire at an NPC
  that is xenophobic, i.e. would attack it on sight? NovaJS GUESS: yes (`combat/stellar_enemy.ts`).
- **A3.** An AI 4 ship with shïp AI flags 0x0040 / 0x0020 chasing the player: does it use its afterburner? In
  NovaJS the ARPIA ball reaches about 360 px/s.

### 4. NPC missile pacing
- **Observed:** NovaJS's NPC Anaconda fires all 6 IR missiles within 1.25 s. The original took about 12 s in one
  run and about 1.5 s in another.
- **What to measure:** time an NPC missile boat's salvo against the player over several runs, with the hull,
  weapon reload and ammo noted. What sets the gap: the weapon's Reload, an AI think interval, or a lock-on time?

### 5. The `u` press during a cloak fade (cloakfade leftover)
- **Known so far:**
  - The original ignores most `u` presses during the 1.32 s fade: ignored at 0.65 s into a cloak and at 0.4 s
    and 1.17 s into a decloak, but accepted at 1.13 s into a cloak.
  - NovaJS's toggle takes every press (`docs/reference_experiments.md`, the cloakfade section's finding 5).
- **What to do:** pin the cut-off, i.e. the time into each fade where a press starts being accepted. If the rule
  is clear, NovaJS's cloak toggle needs it; that is a sim change.
- **Also measure:** the cloak scanner's ghost of a cloaked ship (about 0.4 alpha?) and its fade.

### 6. Outfitter refusal captions
- **What to read:** every outfitter refusal's caption, or whether the original shows none:
  - Require failed (idamass saw NO caption on Carbon Fiber; NovaJS shows "Can't have any of this item!");
  - ammo with no launcher, or launchers full;
  - no free gun or turret hardpoint;
  - can't afford;
  - a mass expansion that would leave less hold than the freight aboard;
  - an owned item the port doesn't stock;
  - the sell side: not owned, can't sell, not stocked.
- **Also find:**
  - which refusal really says "Can't have any of this item!"
    (`ui_screenshots/original_macos_screenshots/earth_outfitter_cant_have_any.png` was a Thunderhead fighter with
    neither its licence nor a bay);
  - how the original wraps a caption too long for one line in that box. NovaJS's 6ad21530 grows it upward, a
    guess; a long sell refusal shows it.
- **NovaJS:** `spaceport/outfitter.ts` `denialCaption` / `sellDenialCaption`.

### 7. Player-info Cargo page: the sentence form
- **What the original does:** it writes one sentence, e.g. "Three tons of equipment, four tons of military
  stores, one ton of stuffed knup-knups, and five tons of ancient Vell-os sculpture."
  - Small numbers are spelled out; 70 was not.
  - NovaJS writes one line per commodity (the othercargo section says the sentence form is NOT applied).
- **What to find:**
  - Where spelling stops: carry 9, 10, 11, 12, 13, 19, 20 and 21 t on a hull over 115 t.
  - How mission cargo merges into its commodity.
  - Where a 0-ton passenger goes.
- **NovaJS:** `cargoListing`.

---

## Medium: NovaJS has a guess, and nobody has complained yet

### 8. Stray fire: the three cells not yet run
- **Cells:** a nosy-govt bystander, a player with a good legal record, and an escort's stray hits on a bystander.
- **Rigs:** already built: `SS_TWIN` (`scripts/novaref/kits/xs_strayshot.mjs`) and the scenarios `bs_good` /
  `bs_twin`.
- **NovaJS:** `npc/stray_fire.ts`. Current rule: 6.5 s for AI 1 / AI 2 / AI 4, 3.7 s otherwise, and a 1.2 s pause
  resets the clock.

### 9. Does an NPC carrier ever relaunch a fighter that came home out of ammo?
- **Original so far:** never seen relaunching one.
- **NovaJS:** relaunches it once the bay reloads (`escorts/escort_command_plugin.ts`, the dry-fighter recall).

### 10. Escorts following a slow, cloaked leader
- **Measured at 117 px/s:** hops of about 1,030–1,120 px every 9.2–9.4 s, starting at 365 px, with the stop
  point led along the leader's motion.
- **NovaJS:** gets this wrong at 44, 117 and 130 px/s, and no rule fitted yet.
- **What to get:** more leader speeds to find the rule.

### 11. Plunder and grants past free mass
- Does boarding a ship and taking ammo (e.g. Gravimetric Missiles) stop at the player's free mass, or can it take
  the hull below 0 t? NovaJS caps only by launcher / outfit Max (`boarding_component.ts` `planAmmoPlunder`).
- Do OnPurchase self-grants, and mission / crön `G` grants of heavy outfits, get capped by free mass?

### 12. Mission-engine timing
- **S-started missions:** when an `S` operator starts a mission (e.g. ARPIA X7's OnAbort `R(s1121 s1025)`
  starting 1025 "Avenge Durtoi"), does the original show that mission's offer / brief text and its LoadCargText?
  NovaJS (`startMissionById`) starts it silently.
- **PreHoldoff:** a crön in PreHoldoff whose EnableOn turns false: is it dropped, or does it fire anyway? NovaJS
  fires it.
- **Deadlines:** a mïsn started by another's OnAbort / OnAccept that has DatePostInc. Does its TimeLimit count from
  before or after the date increment? NovaJS counts from before.

### 13. Hypergate arrival hold after a PLAYER arrival
- **Question:** how long does the arrival gate stay open (the working loop, frames 37–41) after the player comes
  out, before it starts closing?
- **Earlier readings:**
  - wave 59 g1: about 1.15 s;
  - wave 56 gate_a: already closing on the first frame after the flash.
- **What to run:** several arrivals:
  - the same gate and different gates;
  - a short and a long wait on the gate map;
  - with and without escorts.
- **NovaJS:** `GATE_ARRIVAL_HOLD_MS = 1150` (`display/gate_animation_plugin.ts`).

### 14. Shipyard Info sheet for a crewless or weaponless hull
- **Rules NovaJS applies:** the Crew row is omitted when Crew = 0, and "No standard weapons" (STR# 2002 #241)
  replaces the weapons heading.
- **What to check:** confirm both on the shipyard Info for:
  - a kit hull with Crew 0 and no weapons;
  - one with Crew 0 but with weapons.

### 15. A përs ship offer's AvailRandom within one system visit
- **NovaJS (8226ca43):** rolls it once per visit, keyed by mission id and shared with the radio line's 0x0400
  check.
- **Kit to build:** a përs linking an AvailRandom-30 mission, with flag 0x0400.
- **What to check:**
  - When the line is silent, does a hail always give the plain comm?
  - When it shows, does every hail in the visit offer the mission?
  - Does re-hailing ever change the answer?
  - Do two persons linking the same mission share one roll?

### 16. Scanners (from scanhover)
- **When the scan lands:** it does NOT land on the first close pass. In one sample the fine came 79 s after
  arrival, with the cutter 103 px away and closing, after a silent 10 px pass. NovaJS scans a due pilot at 150 px
  on the way in.
- **Own-side ships:** do scanners buzz their own govt's and allied ships? NovaJS GUESS: never.
- **Lone pilot:** with nothing else in the system, do cutters sit 23–51 px off (wave 18)? This was not re-run.

### 17. Smaller guesses from 2026-11-30's fixes
These are cheap if you're already set up.
- **Untargeted `f`:** what decides the escorts' first victim? It isn't the nearest ship: in 7 runs it was the
  farther ship 4 times, and identical setups went either way. Is there a range limit?
- **Point defense:** does an in-flight missile take priority over a PD-vulnerable ship?
  - Measured: a PD turret fires at a ship only when that ship is both PD-vulnerable and hostile.
- **NPC fixed guns:**
  - Do NPCs fire fixed guns only when nearly aligned? NovaJS uses 0.25 rad.
  - Does a front- or rear-quadrant gun hold fire when its target is outside its quadrant?
- **Hypergate after a clearance:**
  - If the player flies away, does the gate close sooner than its 24.4 s?
  - Do stations' traffic replies beep 151 like planets' do?
- **Bay fighters across a jump:** where between 95 and 350 px is the last point from which a low-fuel fighter
  recalled at `j` still makes it home?
- **Murk dimming:** NovaJS dims stars linearly in murk, using a value measured only at murk 50. Take one reading at
  a second murk level.
- **A provoked unarmed AI 3 / AI 4 (U3):** does it flee or carry on? Use a mobile disc.

### 18. Older backlog
These may be partly answered; check `docs/reference_experiments.md` first.
- **Arena:** is ARPIA installed on seal? Only report it; don't install it.

---

## NovaJS fixes that need no measurement

These are already measured and simply not applied yet:
- **Arrival line wording:** the original picks among "Jumping into the", "Arriving in the" and "Entering the"
  (STR# 2002 43 / 44 / 42). NovaJS always says "Jumping into the". The fighterjump section has the runs.

---

## Hand-back format

For each item:
- answered / partly / not reached;
- the one-line answer;
- the reference section's heading;
- the 2–3 most telling evidence paths;
- whether NovaJS now matches (and the commit, if you fixed it).

End with the `novaref recover` output and the next-free kit ids.
