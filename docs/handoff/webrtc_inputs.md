# Handoff: send inputs directly between players over WebRTC (#420)

First read [00_setup_and_rules.md](00_setup_and_rules.md), then `docs/rollback_multiplayer.md`, "The settle window: late inputs (#362)", and the header comments of
`packages/nova/src/communication/rollback_relay.ts`. The issue is [#420](http://terrapin:3000/claude-hub/NovaJS/issues/420). Paths below are under `packages/nova/src/communication` unless they say otherwise; line numbers are at `5e15779a`.

## Goal

Players see each other's actions sooner. Today an input goes from player A to the server and from there to player B, about (A's round trip + B's round trip) / 2. A direct connection
takes half of the round trip between A and B. Two players in one house, each 84 ms from novajs.net, would go from about 84 ms to a millisecond or two; two players on opposite sides of the server gain little.

It does **not** change how a player's own ship responds, and does nothing for a player alone. The server stays in charge of everything it is in charge of now. This is a shortcut beside it, and losing the
shortcut at any moment must cost nothing but the delay.

## Order of work

1. **Measure** (start now). Stop and report if the gain is small.
2. **The rule for direct copies**, in node, with a plain function standing in for the connection.
3. **The WebRTC connection** and its setup through the server.
4. **The browser**, the setting, and the final measurements.

**Don't start step 2 until the hub has said on #420 that its late-input review fixes are on `main`.** They change `simulation_bridge_host.ts` and `rollback_relay.ts`, which step 2 builds on.

## 1. Measure first

- **The links.** Get real round trips to novajs.net and between places people play from. Ask Matthew where the other players are. Between his own machines, the tailnet's direct path is a fair stand-in for a WebRTC one, if
  `tailscale ping` says it is direct and not relayed. Measuring the links needs no WebRTC.
- **What it is worth.** For those links, use `packages/nova/scripts/rollback_depth_two_peers.mjs` (two real node clients, each behind a delay proxy) for rollback depth and slow steps today. For the direct case, estimate from the delay saved.
- **Report on #420**: delay now, delay direct, and the expected change in rollback depth, for each pair of places. A rough bar: under about 30 ms (2 ticks) saved for the pairs that matter, recommend not building it. Matthew decides.

## 2. The rule for direct copies

A record that came directly is **provisional**: a good guess at what the server will log. The server's copy is the truth. For each (peerId, seq) from another player:

| What happens | What to do |
|---|---|
| Direct copy arrives first | Apply it at its stamped tick, rolling back if that has passed, and remember it as provisional |
| Server's copy arrives, same tick and same content | Mark it confirmed. **No rollback** |
| Server's copy arrives, different tick or content | Take out the provisional one, put in the server's, roll back to the earlier of the two ticks |
| Server's copy arrived first | Drop the direct copy |
| The server's **settled** tick reaches a provisional record's tick and its copy hasn't come | The server never logged it there. Take it out and roll back to its tick. If it turns up later at another tick, it goes in then |
| Too old to roll back to, or far ahead of the room's clock | Drop the direct copy and wait for the server's |
| A join or resync starts, or the room's timeline or the sender's uuid changes | Forget every provisional record |

The fifth row is the one that keeps worlds from disagreeing. It is sound because every record is logged after the settled tick of that moment and sent on the same ordered socket as the settled tick, so once a peer hears "settled: S" it has heard every
record through S. A sender whose socket died after its direct copy went out is the ordinary way to get there.

**What must not change:**

- `confirmedThrough`, checkpoint hashes, `MAX_UNCONFIRMED_TICKS` and the echo timeout follow the server alone. Withdraw unconfirmed provisional records through S **before** any hash for a tick at or before S is published.
- Only a record from the server counts as a server message. `rollback_messages.ts` `subscribeRollbackMessages` drops everything whose source isn't a server; **don't relax that check**. Give direct records their own path, carrying only `inputs` records.
- Set the peerId from the connection a record arrived on, never from what the record says.
- The content must be what the server would deliver: use the same wire codec (`wire_schemas.ts`), since encoding can change a number.
- Records on a tick apply sorted by peer and then seq (`applyInputRecords`), so arrival order doesn't matter. Direct records may arrive out of order or not at all.
- Don't send records directly that need game data loaded first (`inputNeedsStaging`: ship insertions, missions, captures). They are rare, large, and take the server's path as now. So a direct record can arrive before its sender's
  ship exists here: check that applying it then does nothing, and that it applies properly once the ship's insertion rolls the world back.
- Leave the send-ahead lead (`send_lead.ts`) and the pacing alone.

`integrateRemoteInputs` already moves this peer's *own* records when the server's echo has another tick. The third row is the same operation for someone else's, so share that code.

**Specs.** Extend the virtual-clock room in `late_inputs_test.ts` (real relay, archive and hosts, links that delay and stall) with a direct link between peers that can delay, lose, reorder and duplicate. Over many seeds, with joins, leaves, resyncs, speed changes and stalls past the
settle window, every world must match a clean replay of the log, and each input apply once. Cover each table row by itself too. Then break the fifth row on purpose and show that a spec fails. Compare rollback depth with and without the direct link.

## 3. The connection

- `RTCPeerConnection` lives on the page's main thread; the simulation runs in a worker. Today `worker_room_communicator.ts` `forwardRoomToWorker` carries room messages across. Add direct records beside it, as a separate call.
- One data channel per pair of players in the same system room, `{ ordered: false, maxRetransmits: 0 }`. Open it when both are in the room, close it when either leaves, and drop records tagged with another room or timeline.
- **Setup** (SDP and ICE) goes through the server's socket. The server deliberately doesn't pass on messages to a destination a client chooses (`communicator_server.ts`), so add one narrow message for this alone: only to a member of the
  same room, stamped with the sender's uuid, validated, limited in size and rate. That changes the wire schema: new fingerprint, and a note in `rollback_protocol.ts`.
- This setup message is a trust boundary. Say so in the hand-back, so the hub can arrange the separate review that Matthew's rules ask for; don't review its security yourself.
- A reconnect gives a player a new uuid. Tear down and set up again.
- No TURN server: a pair that can't connect directly just uses the server, as now. Try again only when the room or the network changes, not in a loop.

## 4. The browser

- **A NovaJS Enhancements toggle, off by default** (Matthew, 2026-12-20). Add it to `packages/nova/src/enhancements.ts` with `defaultOn: false`, as `enhLiveTargetViewOptIn` is, and to `docs/novajs_enhancements.md`. A direct
  connection opens only between two players who both have it on. Its text must say plainly that other players, and the STUN service, can then see your IP address. It follows the toggle live: switching it off closes every direct connection at once.
- Show somewhere unobtrusive, such as the debug display, whether each player is direct or through the server, and the delay.
- With the setting off, nothing WebRTC may be created, so that no address leaks.
- Check with two real headless Chromes: connect, play, kill the direct link in mid-flight, reconnect the socket, jump to another system and back. No console errors, no desync lines in the server log.

## Decided by Matthew (2026-12-20)

1. It is an enhancement toggle, off by default, so a connection needs both players to have turned it on.
2. Use a **public STUN server**. Pick a well-known one that needs no account or key (Cloudflare's and Google's are the usual ones), keep its address in one constant, and say on #420 which you chose. Contact it only when this player has the toggle on
   **and** someone else in the room does too. If it can't be reached, players on the same network should still connect, and everyone else stays on the server.

## Not in scope

Playing without the game server, one player hosting, TURN, or sending anything but inputs directly (`docs/byo_data.md`, "Future: code rooms and a pure relay" sketches those). Hits that favor the shooter ([#421](http://terrapin:3000/claude-hub/NovaJS/issues/421)) is separate; if it lands first, its hit reports are
inputs too, and should go directly as well.

## Done when

- With two players on delayed links, remote inputs arrive sooner by about what step 1 predicted, and rollbacks are shallower. Put the numbers before and after side by side.
- No desyncs in the specs, a soak (`packages/nova/scripts/late_inputs_soak.mjs` is a model), or the browser run.
- Killing the direct link changes nothing but the delay.
- With the setting off, behaviour and traffic are what they were.
- All the checks on the setup page pass.

## Hand back

Branch `feat/direct-inputs` (never `main`), with a commit per step, and a comment on #420: the measurements, choices you made, the new fingerprint, the check results word for word, and what you did not test.
