# Handoff: setup and rules (2026-12-20)

Read this first, then your task: [full_code_review.md](full_code_review.md), [bug_batch.md](bug_batch.md) or [webrtc_inputs.md](webrtc_inputs.md). They are for Claude sessions
on a machine other than the Mac where the main "hub" session runs. Nothing here needs that Mac.

## The project in five lines

NovaJS runs Escape Velocity Nova in the browser from the original's data files. The simulation (`packages/nova/src/nova_plugin`, on
the ECS in `packages/nova_ecs`) is deterministic: every player's browser and the server simulate the same input log, and roll back when
an input arrives late (`packages/nova/src/communication`, `docs/rollback_multiplayer.md`). The display (`packages/nova/src/display`,
`spaceport`, `title`) draws what the simulation sends it. The goal is to match the original, as measured on a real Mac
(`docs/reference_experiments.md`).

## Setup

Node 22 or newer. The tailnet Forgejo has the code and allows anonymous reads (from a container, `terrapin` is the name that resolves):

```bash
git clone http://terrapin:3000/claude-hub/NovaJS.git && cd NovaJS && npm ci && npx turbo run build
```

Work from `main`; these documents were written at `5e15779a`.

**Game data** is copyrighted: never commit, upload or copy it anywhere. If this machine has `Nova Files` and `Plug-ins` folders, symlink them into
`packages/nova/Nova_Data/` as the README says. (`scripts/setup_worktree.sh` does this for a git worktree, with `NOVA_DATA_CANONICAL` set to where they live,
but it uses `ln -sh`, which only macOS has. On Linux use `ln -sn` by hand, and use data-fork `.ndat` files, since Mac resource forks don't survive there.) If
there is no data here, ask Matthew. Without it, specs that need it are marked *pending*, not failed, so say how many were pending when you report. The synthetic
scenario in `packages/nova/test_fixtures/synthetic` needs no data: use `getSyntheticGameData()`
(`packages/nova/src/communication/simulation_test_fixture.ts`) for new specs where you can.

Port 8000 may be a game in use; pass your own `PORT`.

## Checks before handing anything back

```bash
npx turbo run build test --force
```

Then, from `packages/nova` (the last two need the real game data), each must print `DETERMINISTIC`:

```bash
node dist/src/communication/determinism_check.js 8 600
```

```bash
node scripts/binary_wire_e2e.mjs nova:129 300 18931
```

```bash
node scripts/binary_wire_e2e.mjs nova:129 300 18932 2x
```

For anything a player can see, also drive the real game in a headless browser; `packages/nova/scripts/*_browser.mjs` are examples. Set `CHROME_PATH` to a
Chrome, and pass `--mute-audio`. Before concluding that a spec is broken by your change, see whether it fails on `main` too.

## Rules

1. **Never push to `main`** on either remote. A push to GitHub's `main` deploys novajs.net to players. Hand back a branch; the hub lands it.
2. **Never read the original game's program** (no disassembling, decompiling, `strings`, `nm` or `otool` on the EV Nova executable). Its behaviour comes from
   `docs/reference_experiments.md`, the EVN Bible (`packages/nova/EVN_Bible.txt`) and the data files.
3. **Security is out of scope.** If you trip over a security problem, don't investigate, describe or fix it: tell Matthew only that there is one and in which file.
4. **Determinism, for any simulation change.** Every world must compute bit-identical state, also after restoring a snapshot.
   - No `Math.random`, `Date.now` or iteration over an order that differs between worlds. Random numbers come from the world's random resource.
   - Never mutate a `Position`, `Angle`, component value or input record in place, except where the code already documents it. Replace it.
   - A system that reads time needs `after: [TimeSystem]`.
   - `getCached` in a simulation system is only sound if staging has provably loaded the id; a miss makes behaviour depend on load timing.
   - Never read a `DefaultMap` that holds simulation state with a bare `.get()`: it creates an entry. Guard with `.has`.
   - A new simulation component needs a snapshot policy (`snapshot_policies.ts`) or serializer registration.
   - Changing a wire schema changes the fingerprint. Add a note to `communication/rollback_protocol.ts` like the ones there, and report the new fingerprint.
5. **Saved pilots are precious.** Any change to how pilots are stored or migrated needs its own data-loss review before landing. Say so in your hand-back.
6. Commit per topic, with a message that says why. Keep secrets (tokens) out of output, commits and issues.

## Decisions already made: don't report these as bugs or "fix" them

- Cheating is not a concern; with one client and the server disagreeing, the client is trusted (#374).
- All players in a room run the same build, so mixed-version wire compatibility doesn't matter. Saved games do cross versions.
- Hit shapes may be more accurate than the original's. Projectile collisions are swept, always on.
- Deliberate interface differences are behind default-on toggles (`docs/novajs_enhancements.md`); simulation differences are room rules.
- Dialogs on the title screen, and any that take a number or text, look like Mac system dialogs on purpose.
- Plug-ins and data load by just putting files in folders: no load-order manifest, no pre-converted bundles.
- An input up to 1 s late is logged where its sender applied it and others roll back (`docs/rollback_multiplayer.md`, "The settle window").
- Where the original does something odd, matching it is right. Check `docs/reference_experiments.md` and `docs/stock_data_quirks.md` before calling it a bug.

## Handing back

Issues are at http://terrapin:3000/claude-hub/NovaJS/issues. If this machine has Forgejo credentials, push your branch there (never `main`) and write to issues as
your task says. If not, leave the branch and your report in the clone and tell Matthew where they are. Don't go looking for credentials.
