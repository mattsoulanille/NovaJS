# Handoff: full code review

First read [00_setup_and_rules.md](00_setup_and_rules.md), above all its list of decisions already made.

## Goal

Find real defects in the NovaJS code as it is now, prove each one, and file it. The last full review was in early September 2026 (its issues carry the label
`from/full-review-2026-09`) and found many bugs that mattered. Since then there have been about 1,950 commits (`46bb9008..5e15779a`), and most of the
simulation was split into new folders. So review the **current files**, not the diff, which is mostly moved code. Use
`git log --since=2026-09-03 -- <path>` to find what is new, and spend most of your time there.

This is a review. Don't fix anything.

## Lanes

One reviewer per lane, each reading its files itself (sub-reviewers of sub-reviewers have stalled before). Sizes are non-test lines under `packages/nova/src`
unless a package is named. Lanes 1-6 matter most if you can't do all of them; lane 9 is big enough to split in two.

| # | Lane | Files | Lines | Look hardest at |
|---|---|---|---|---|
| 1 | Pilots and saves | `client/` (stores, saves, landing, transitions, own files) | 17,000 | losing or corrupting a pilot; money, cargo, escorts or missions lost or doubled across landing, jumping, dying, reconnecting, or closing the tab |
| 2 | Combat and ships | `nova_plugin/combat`, `nova_plugin/ship` | 15,700 | determinism; weapon, shield, cloak, death and bomb rules |
| 3 | NPCs, escorts, spawning | `nova_plugin/npc`, `escorts`, `spawn` | 20,000 | determinism; state left behind when a target, carrier or owner goes away |
| 4 | Missions and reputation | `nova_plugin/missions`, `encounters`, `reputation`, `ncb`, `pilot` | 21,600 | a mission that can't finish, pays twice or never ends; set strings; records |
| 5 | Spaceport transactions | `spaceport/`: outfitter, shipyard, trade, hangar, ship storage, landed transaction, escorts, missions | 20,000 | items or credits gained or lost; cancelled, failed and repeated actions; keys left bound |
| 6 | Network and server | `communication/`, `server/` | 21,000 | worlds that disagree; join, leave, reconnect, resync; leaks in long-lived rooms |
| 7 | Travel, player, core | `nova_plugin/travel`, `player`, `core`, `economy`, loose files; `packages/nova_ecs` | 27,700 | snapshot and restore exactness; system ordering; autopilot, gates, landing |
| 8 | Display: ships and effects | `display/`: animation, rotation, projectiles, particles, explosions, sound, starfield | 15,000 | objects or sounds never freed; wrong clock; things that stay on screen |
| 9 | Display: status bar, dialogs, map | `display/` (the rest); `spaceport/` map, hail, bar, info dialogs | 38,000 | stale information; input reaching what is behind; layout at odd sizes and scales |
| 10 | Data parsing | `packages/novaparse`, `novadatainterface`, `resource_fork` | 27,000 | wrong offsets or defaults against the Bible; plug-ins that override stock data; malformed plug-ins |
| 11 | Title screen and app shell | `title/`, `common/`, `pwa/`, loose files | 13,000 | re-entrancy; pilot import, export and restore |
| 12 | Tests and tools | all `*_test.ts`, `scripts/`, build and CI files | - | specs that can't fail, or pass without checking what their name says; important behaviour with no spec |

Lane 6: the settle window itself (`c7626631..5e15779a`) is being reviewed separately by the hub, so review around it.

## How to prove a finding

Earlier reviews were wrong about a third of the time, usually because the reviewer missed a guard elsewhere, a documented decision, or code that can't be reached. So
for each candidate:

1. Trace it from something a player (or a data file) can really do to the bad result, citing `file:line` at each step.
2. Look for what would refute it: callers that guard, comments at the spot, `git log -S` on the odd-looking line, the docs, the decisions list.
3. Check whether stock data, or a well-known plug-in, can trigger it. If nothing can, it is low severity at best.
4. Reproduce it with a small failing spec or script when that is feasible. Always do so for anything you call high severity.
5. Have a second reviewer, who hasn't seen your reasoning, try to refute it. Keep it only if it survives.
6. Look for the same mistake in sibling code. Past fixes have often missed the next parameter or call site over.

Then search the open **and closed** issues for it. A closed one may hold a ruling that makes it intended.

Not findings: style, naming, "could be refactored", missing comments, theoretical performance, or anything in the decisions list.

## Filing

One issue per root cause in claude-hub/NovaJS. Labels: `from/full-review-2026-12` (already created), one `area/*`, one `kind/*`, one `severity/*`.
A question only Matthew can settle gets `needs/maintainer` and a title starting "Ruling:". Use this body:

> What a player sees. · Cause, with `file:line` at the commit you reviewed. · How to trigger it. · Reproduced (with the spec or script) or only read in the code. ·
> Since when, if you know. · Suggested fix. · Done when.

Severity: **high** = a lost or corrupted pilot, worlds that disagree, or a crash or dead end in ordinary play; **medium** = plainly wrong in ordinary play; **low** = rare
or small.

Without Forgejo credentials, write the same things to `docs/handoff/review_findings.md` on a branch, one section per finding, ready to be filed.

## Report to Matthew

Under a page: the count per severity, the five he should care about most in plain words, which lanes were covered and how thoroughly, how many candidates were refuted,
and how many specs were pending for lack of game data.

## Splitting it up

Lanes are independent. With several sessions, give each a few lanes and have each write its lane numbers and commit in its report. All lanes should review the same commit:
`git checkout 5e15779a`, or a later `main` that you all agree on.
