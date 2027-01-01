#!/usr/bin/env node
// Do the no-panic tests see what they are for? Faults are planted one at a time in a COPY of
// the crates (each takes one check, one clamp or one clean-up away again), and the tests
// that should fail are run:
//   node ts_harness/plants.mjs [--long] [--only 1,4] [--out <dir>] [--check]     exit 1: one was missed --check: only whether every plant finds its place in the sources (tiny.sh)
// 1 to 10 are an independent reviewer's, for tests/broken.rs, which must see them in its
// default sample; --long: in every case there is, one bundle per field. The others are for
// the test that is named with each. The copy is built once: which fault is awake is $PLANT.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classOf } from './report_rooms.mjs';

const RUST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, or) => args.includes(name) ? args[args.indexOf(name) + 1] : or;
const long = args.includes('--long'), CHECK = args.includes('--check'), only = opt('--only')?.split(',').map(Number);
const OUT = path.resolve(opt('--out', path.join(RUST, 'out/plants')));
const BUILD = process.env.BUILD_JOBS ?? '6';
const SRC = path.join(OUT, 'src');

const BROKEN = ['broken', 'a_broken'], ROOMS = t => ['rooms', t], REFUSED = t => ['refused', t], UNIT = t => ['--lib', t];
// The four rollback runs of a scene: each must miss it in trace and digest and see it in the state (sim::state).
const STATE = scene => ['rollback', scene];
// The scene against TS, its lists and its rollback, natively.
const SCENE = scene => ['scene', scene];
// Every shïp and oütf there is, as TS completes a ship of it (derive_hulls.mjs).
const HULLS = ['hulls', 'synthetic'];
// A room of near_rooms.mjs, its rocks counted (near_check.mjs), against TS.
const NEAR = seed => ['near', seed];
// The scene with all that nobody names freed (nova_sim reuse).
const REUSE = scene => ['reuse', scene];
// The scene's pilots passing through a room that reads its log in pieces (crates/cli/src/pilots.rs).
const PILOTS = scene => ['pilots', scene];
// What a running wasm room refuses (ts_harness/wasm_refusals.mjs), with the bridge, on a scene.
const WASM = scene => ['wasm', scene];
// Every value of a bundle is read, refused, or an exception that is needed (tests/known.rs).
const KNOWN = ['known', ''];
// small_room.mjs, played by replay_rooms.mjs: it must match as it is.
const ROOM = ['room', 'small'];
// Late joiners of it, who must have the room as TS's have it and play on alike (DESIGN_BASELINE.md); JOINS: those of a scene (scene_room.mjs; `scene@ticks`: at these), once what the engine refuses by a reason on the list is taken out.
const MOVED = ['room', 'moved'], JOINS = scene => ['room', scene];
// The scene's records coming late, and its snapshots against logs that change, in wasm (late_log.mjs, stale_fuzz.mjs).
const LATE = scene => ['late', scene], STALE = scene => ['stale', scene];
// Its records in the order in which lines of different delay bring them, with rollbacks that overlap (overlap_log.mjs).
const OVERLAP = scene => ['overlap', scene];
// Every ship of the scene as TS completed it, against the engine's own (nova_sim derive).
const DERIVE = scene => ['derive', scene];
// What such a scene has in it at its ticks in load_cover.json is loaded (load_coverage.mjs --of); every room's own thing of that kind as it is (component_sweep.mjs).
const LOADS = scene => ['loads', scene], SWEEP = place => ['sweep', place];
// Late joiners of the scene at those ticks, and whoever was there before them: one state (scene_baselines.mjs, with the wasm build).
// (`alone`: the scene has no record that could come late, so none is asked for.)
const TOGETHER = (scene, alone) => ['together', alone ? `${scene}/0` : scene];
const MODULE = t => ['sim_wasm', t];
const RECORDS = t => ['records', t];
// What the display is told of a joiner's room of the scene, in wasm, against TS's texts (display_texts.mjs).
const TOLD = at => ['told', at];
// A display that hears nothing between two ticks of the scene, and one that has been told as many strings as it may (display_gap.mjs, display_many_strings.mjs).
const GAP = at => ['gap', at], MANY = scene => ['many', scene];
// A random room of what real clients send, in which the engine may refuse nothing alone (many_check.mjs). Caught only by the name of the refusal.
// With options of many_pilots.mjs, a room of what they don't: caught only where the engine calls a refusal its own, or TS's, and TS says otherwise.
const CLIENTS = (seed, ...options) => ['clients', [seed, ...options].join(' ')];
const BRIDGE = t => ['bridge', t];
// Each frame of the scene, its events and what the host asks, against TS (bench/bridge/check.mjs): with a rollback before each, and with frames that skip ticks.
const FRAMES = scene => ['frames', scene];
const APART = t => ['apart', t];
// Scenes of one data set, their rooms on one set of tables, each against its whole bundle (nova_sim apart).
const SYSTEMS = scenes => ['systems', scenes];
const INTERNED = t => ['interned', t], FLEET = t => ['fleet', t], RULES = t => ['rules', t];
// Entities broken in every way, decoded by TS and by the engine (ts_harness/wire_shapes.mjs --try).
const WIRE = ['wire_shapes', '1'];
/** [number, what is wrong, file under crates/, the text, what it becomes, the test]. */
const awake = '|| crate::plant';
/** What plants 307 on do at the end of `rehull`. `was`: the World before it. */
const REHULLED = [
    'let old = was.group::<ShipStatus>(&was.entities[i].c).and_then(|g| g.ionization); if let Some(g) = w.group_mut::<ShipStatus>(i) { g.ionization = old; }',
    'let old = was.group::<ShipStatus>(&was.entities[i].c).and_then(|g| g.ionization_color); if let Some(g) = w.group_mut::<ShipStatus>(i) { g.ionization_color = old; }',
    'let old = was.group::<ShipStatus>(&was.entities[i].c).and_then(|g| g.cloak_active); if let Some(g) = w.group_mut::<ShipStatus>(i) { g.cloak_active = old; }',
    'let old = was.group::<ShipStatus>(&was.entities[i].c).and_then(|g| g.fold); if let Some(g) = w.group_mut::<ShipStatus>(i) { g.fold = old; }',
    'let old = was.group::<ShipStatus>(&was.entities[i].c).and_then(|g| g.attribution); if let Some(g) = w.group_mut::<ShipStatus>(i) { g.attribution = old; }',
    'let old = was.group::<ShipStatus>(&was.entities[i].c).and_then(|g| g.shield_flash); if let Some(g) = w.group_mut::<ShipStatus>(i) { g.shield_flash = old; }',
    'w.entities[i].c.shield = was.entities[i].c.shield;',
    'w.entities[i].c.armor = was.entities[i].c.armor;',
    'w.entities[i].c.exploding = was.entities[i].c.exploding;',
    'w.entities[i].c.create_time = was.entities[i].c.create_time;',
    'w.entities[i].c.animation = was.entities[i].c.animation;',
    'w.entities[i].c.hitbox = was.entities[i].c.hitbox;',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.controls); if let Some(g) = w.group_mut::<PlayerState>(i) { g.controls = old; }',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.analog); if let Some(g) = w.group_mut::<PlayerState>(i) { g.analog = old; }',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.active_secondary); if let Some(g) = w.group_mut::<PlayerState>(i) { g.active_secondary = old; }',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.autopilot); if let Some(g) = w.group_mut::<PlayerState>(i) { g.autopilot = old; }',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.target_index); if let Some(g) = w.group_mut::<PlayerState>(i) { g.target_index = old; }',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.boarding); if let Some(g) = w.group_mut::<PlayerState>(i) { g.boarding = old; }',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.sent_hail); if let Some(g) = w.group_mut::<PlayerState>(i) { g.sent_hail = old; }',
    'let old = was.group::<PlayerState>(&was.entities[i].c).and_then(|g| g.aggression); if let Some(g) = w.group_mut::<PlayerState>(i) { g.aggression = old; } w.aggression.clone_from(&was.aggression);',
    'let old = was.group::<FleetState>(&was.entities[i].c).and_then(|g| g.restrict_turrets); if let Some(g) = w.group_mut::<FleetState>(i) { g.restrict_turrets = old; }',
    'let old = was.group::<TravelState>(&was.entities[i].c).and_then(|g| g.hyperspace_arrival); if let Some(g) = w.group_mut::<TravelState>(i) { g.hyperspace_arrival = old; }',
    'if let Some(g) = w.group_mut::<TravelState>(i) { g.jump = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.turret_aim = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.strict = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.no_respawn = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.credits = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.stellar = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.bribes = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.fuses = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.stellar_haggle = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.system_visit = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.date = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.reinforcement_day = None; }',
    'if let Some(g) = w.group_mut::<PlayerState>(i) { g.calls = None; }',
    'if let Some((g, pools)) = w.group_split::<PlayerState>(i) { if let Some(mut l) = g.route.take() { crate::spill::Owns::release(&mut l, pools); } }',
    'if let Some((g, pools)) = w.group_split::<PlayerState>(i) { if let Some(mut l) = g.jump_via.take() { crate::spill::Owns::release(&mut l, pools); } }',
    'if let Some((g, pools)) = w.group_split::<PlayerState>(i) { if let Some(mut l) = g.dominated.take() { crate::spill::Owns::release(&mut l, pools); } }',
    'if let Some((g, pools)) = w.group_split::<PlayerState>(i) { if let Some(mut l) = g.owed_strings.take() { crate::spill::Owns::release(&mut l, pools); } }',
    'w.entities[i].c.target = None;',
    'let old = was.parts(&was.entities[i].c).and_then(|p| p.fuel); w.group_mut::<ShipParts>(i).unwrap().fuel = old;',
    'let old = was.parts(&was.entities[i].c).and_then(|p| p.jamming); w.group_mut::<ShipParts>(i).unwrap().jamming = old;',
    'let old = was.parts(&was.entities[i].c).and_then(|p| p.ship_physics); w.group_mut::<ShipParts>(i).unwrap().ship_physics = old;',
    'let old = was.ship_parts.split(was.entities[i].c.parts.unwrap()); let (p, spill) = w.ship_parts.split(h); p.weapons_local = old.0.weapons_local.as_ref().map(|l| l.dup(&old.1.locals, &mut spill.locals));',
    'w.aggression.clone_from(&was.aggression);',
    'w.pilots.retain(|p| p.uuid != uuid);',
    'w.flags = was.flags;',
    'w.control_ticks.clone_from(&was.control_ticks);',
    'let (c, rows) = (std::mem::replace(&mut w.entities[i].c, Components::new(kind)), w.pilots.clone()); w.remove_at(i); w.insert(uuid, c); w.pilots = rows;',
];
const PLANTS = [
    [1, 'no count is bounded', 'sim/src/intake.rs', '    if n <= max {\n',
        `    if n <= max ${awake}(1) ${awake}(2) && what.contains("aboard") ${awake}(3) && what.contains("röid") {\n`, BROKEN],
    [2, 'nor what is aboard', , , , REFUSED('more_of_an_outfit')],
    [3, 'nor röids', , , , BROKEN],
    [4, 'frames a sheet does not have', 'sim/src/collision/template.rs', 'if r.length == 0 ||', 'if !crate::plant(4) && (r.length == 0 ||', BROKEN],
    [4, , 'sim/src/collision/template.rs', '> t.frames.len() {', '> t.frames.len()) {'],
    [6, 'the id after the last one panics', 'sim/src/world.rs', 'n.wrapping_add(1)',
        'if crate::plant(6) { n.checked_add(1).expect("an id") } else { n.wrapping_add(1) }', ROOMS('a_room_that_runs')],
    [7, 'numbers of any size', 'sim/src/intake.rs', 'unwrap_or(f64::NAN).abs();', 'unwrap_or(f64::NAN).abs() * if crate::plant(7) { 0.0 } else { 1.0 };', BROKEN],
    [8, 'target indices past the ships', 'sim/src/inputs.rs', '            if let Some(i) = f.iter().find(|i| i.target >= 0',
        '            if crate::plant(8) {\n                continue;\n            }\n            if let Some(i) = f.iter().find(|i| i.target >= 0', BROKEN],
    [8, , 'sim/src/inputs.rs', 'and_then(|t| ships.get(t).copied())', 'and_then(|t| if crate::plant(8) { Some(ships[t]) } else { ships.get(t).copied() })'],
    [9, 'a void tick stays half done', 'sim/src/lib.rs', '            w.restore_from(before);\n            Err(what)',
        '            if !plant(9) {\n                w.restore_from(before);\n            }\n            Err(what)', BROKEN],
    [10, 'a panic for a ship that turns 100 rad a second, after 100 ticks', 'sim/src/lib.rs', 'pub fn step_raw(w: &mut World, data: &Data) {\n',
        'pub fn step_raw(w: &mut World, data: &Data) {\n    if plant(10) && w.time.frame > 100.0 {\n'
        + '        assert!(w.live().all(|e| e.c.physics.is_none_or(|p| p.turn_rate <= 100.0)), "planted");\n    }\n', BROKEN],
    [11, "one room's hit facts are the next one's", 'sim/src/systems/player/input.rs', '    crate::systems::npc::forget_hit_facts();',
        '    if !crate::plant(11) {\n        crate::systems::npc::forget_hit_facts();\n    }', UNIT('inputs_forget')],
    [12, 'a void tick shows its events', 'sim/src/lib.rs', '            w.outbox.void(events);',
        '            if !plant(12) {\n                w.outbox.void(events);\n            }', ROOMS('')],
    [13, 'a restore keeps the fault', 'sim/src/snapshot.rs', '    w.fault = None;', '    if !crate::plant(13) {\n        w.fault = None;\n    }', ROOMS('a_fault')],
    [15, 'nobody gives a ship without one a target', 'sim/src/systems/derive.rs', '        c.target.get_or_insert(None);', '        if !crate::plant(15) {\n            c.target.get_or_insert(None);\n        }', SCENE('arrive_nowhere')],
    [16, "a flët's groups are not added up", 'sim/src/systems/spawn.rs', 'count(most + ', 'count(if crate::plant(16) { 0.0 } else { most } + ', REFUSED('counts_that')],
    [17, 'röids that break without end', 'sim/src/systems/encounters.rs', '    for _ in 0..MAX_BREAKS {\n',
        '    if crate::plant(17) {\n        return Ok(vec![1.0; all.len()]);\n    }\n    for _ in 0..MAX_BREAKS {\n', REFUSED('counts_that')],
    [19, 'insertion orders of 32 bits', 'sim/src/snapshot.rs', 'if step == FAR {', 'if step == FAR && !crate::plant(19) {', ROOMS('billions')],
    ...['SPEED', 'ACCELERATION', 'TURN_RATE'].map((k, i) => [20 + i, `${k} below 0`, 'sim/src/systems/derive.rs',
        ...i ? [] : ['        p.num[k] = m::js_max(0.0, p.num[k]);', '        if !(crate::plant(20) && k == phys::SPEED || crate::plant(21) && k == phys::ACCELERATION\n'
            + '            || crate::plant(22) && k == phys::TURN_RATE) {\n            p.num[k] = m::js_max(0.0, p.num[k]);\n        }'],
        ...i ? [undefined, undefined] : [], UNIT('what_moves')]),
    [23, 'an input brings a ship whose wëaps nobody looked at', 'sim/src/systems/player/input.rs', '    let of = |uuid: Uuid, why: &str| Refusal {',
        '    if crate::plant(23) || crate::plant(67) && matches!(input, Input::Mission(_)) {\n        return None;\n    }\n    let of = |uuid: Uuid, why: &str| Refusal {', REFUSED('a_weapon')],
    [24, 'so does a spawner', 'sim/src/systems/spawn.rs', '    if data.stage.is_armed() {\n        crate::scene::check_ship', '    if !crate::plant(24) && data.stage.is_armed() {\n        crate::scene::check_ship', REFUSED('a_weapon')],
    [25, 'only a pilot is robbed', 'sim/src/systems/player/plunder.rs', 'crate::systems::missions::credits_mut(w, prize).expect(',
        'if crate::plant(25) && w.entities[prize].c.player.is_none() { None } else { crate::systems::missions::credits_mut(w, prize) }.expect(', BROKEN],
    [26, 'a panic for a bomb out of a shot', 'sim/src/systems/weapons.rs', '    // spawnAllowed(liveComponentCount(ProjectileComponent), shots, submunition)\n',
        '    assert!(!(crate::plant(26) && submunition && weapon.guidance == GuidanceKind::FreefallBomb), "planted");\n', BROKEN],
    [27, 'a panic for a wëap an exclusive one silences', 'sim/src/systems/weapons.rs', '            if exclusive_lock.is_some_and(|x| x != k) {\n',
        '            if exclusive_lock.is_some_and(|x| x != k) {\n                assert!(!crate::plant(27), "planted");\n', BROKEN],
    [30, "the ships' inputs of a tick this peer cannot do", 'sim/src/inputs.rs', '        self.check(t)?;\n        if let Some(f)',
        '        if let Some(f) = self.frames.get(t).filter(|_| crate::plant(30)) {\n            apply_inputs(w, &self.ships, f);\n        }\n        self.check(t)?;\n        if let Some(f)', REFUSED('a_refused_input')],
    [31, 'a ship that lacks RepairComponent', 'sim/src/limits.rs', '    if data.stage.has_combat() && !data.stage.has_ship() {', '    if data.stage.has_combat() && !data.stage.has_ship() && !crate::plant(31) {', BROKEN],
    // (Only in a world that has gone on since: the round trip of `verify_roundtrip` does not see it.)
    [34, 'a restore that changes what neither trace nor digest shows', 'sim/src/snapshot.rs', '    w.time = r.raw::<Time>();\n',
        '    let undone = w.time;\n    w.time = r.raw::<Time>();\n', STATE('flight')],
    [34, , 'sim/src/snapshot.rs', '    w.next_insertion = r.raw();\n',
        '    w.next_insertion = r.raw::<u64>() + (crate::plant(34) && undone != w.time) as u64;\n'],
    // The lists (crate::spill; DESIGN_CAPS.md section 7).
    [35, 'a list that shrinks stays in the pool', 'sim/src/spill.rs', 'Some(h) if n > N => pool', 'Some(h) if n > N || crate::plant(35) || crate::plant(112) || crate::plant(212) => pool', UNIT('a_list_crosses')],
    [36, 'a list is not freed with its ship', 'sim/src/groups.rs', '        self.slots[h.index()].release(&mut self.spill);\n', '        if !crate::plant(36) {\n            self.slots[h.index()].release(&mut self.spill);\n        }\n', SCENE('caps_prize')],
    [37, 'a handle is copied, not the list', 'sim/src/spill.rs', '            Some(h) => Self::from_slice(from.list(h), to),', '            Some(h) if crate::plant(37) => List { n: self.n, at: Some(h), inline: self.inline },\n            Some(h) => Self::from_slice(from.list(h), to),', SCENE('caps_full')],
    [38, 'what is removed from a spilled list leaves its place to the last', 'sim/src/spill.rs', '        self.edit(pool).copy_within(at + 1.., at);', '        if crate::plant(38) && self.is_spilled() {\n            self.edit(pool).swap(at, n - 1);\n        } else {\n            self.edit(pool).copy_within(at + 1.., at);\n        }', SCENE('caps_cross')],
    [39, 'the last entry of a spilled list is not written', 'sim/src/snapshot.rs', '    for x in l.of(pool) {\n        w.raw(x);', '    for (k, x) in l.of(pool).iter().enumerate() {\n        let blank = T::BLANK;\n        w.raw(if crate::plant(39) && l.is_spilled() && k + 1 == l.len() { &blank } else { x });', SCENE('caps_cross')],
    [40, 'nor read', 'sim/src/snapshot.rs', '        *x = r.raw();\n    }\n}\n\n/// The length of a list', '        let read = r.raw();\n        if !(crate::plant(40) && n > N) {\n            *x = read;\n        }\n    }\n}\n\n/// The length of a list', SCENE('caps_cross')],
    [41, 'a restore leaves the end of a longer list', 'sim/src/spill.rs', '            if old > n {\n', '            if old > n && !crate::plant(41) {\n', UNIT('restore_over_')],
    [42, 'or what the pools held', 'sim/src/groups.rs', '        self.spill.reset();\n        if self.slots.len() < len {', '        if !crate::plant(42) {\n            self.spill.reset();\n        }\n        if self.slots.len() < len {', SCENE('caps_cross')],
    [43, 'the digest reads what is inline', 'sim/src/digest/components.rs', '    let Some(c) = v.parts.and_then(|p| p.cargo_in(v.spill)) else { return false };\n    s.arr', '    let Some(c) = v.parts.and_then(|p| p.cargo_in(v.spill)) else { return false };\n    let c = if crate::plant(43) { &c[..c.len().min(crate::components::INLINE_CARGO)] } else { c };\n    s.arr', SCENE('caps_cross')],
    [44, 'a handle in what is compared', 'sim/src/groups.rs', '            let Some(at) = l.at else { return };\n', '            let Some(at) = l.at.filter(|_| !crate::plant(44)) else { return };\n', SCENE('caps_player')],
    [45, "a new wëap's clock says it is there", 'sim/src/spill.rs', '        l[n..].iter_mut().for_each(|l| l.absent = true);', '        if !crate::plant(45) {\n            l[n..].iter_mut().for_each(|l| l.absent = true);\n        }', SCENE('grant_folded')],
    [46, 'a length in a u8', 'sim/src/snapshot.rs', '    w.u32(n as u32);\n}\n#[inline(always)]\nfn get_len', '    w.u32(if crate::plant(46) { n as u32 & 255 } else { n as u32 });\n}\n#[inline(always)]\nfn get_len', SCENE('caps_player')],
    [47, 'a list that is dropped keeps its place', 'sim/src/systems/travel.rs', 'p.jump_via.take().iter_mut().for_each(|v| v.release(&mut s.ids));\n            }\n            return;', 'p.jump_via.take().iter_mut().filter(|_| !crate::plant(47)).for_each(|v| v.release(&mut s.ids));\n            }\n            return;', SCENE('caps_player')],
    // (48 to 52: an independent reviewer's.)
    [48, 'who demanded is not forgotten as the fleet stands down', 'sim/src/systems/encounters.rs', '            fleet.demanders.release(&mut s.uuids);', '            if !crate::plant(48) {\n                fleet.demanders.release(&mut s.uuids);\n            }', SCENE('caps_leave')],
    [49, 'a payroll of the same length is the same', 'sim/src/systems/player_escorts/mod.rs', '|old| old.of(&w.fleet.spill.ids) == p) {', '|old| old.of(&w.fleet.spill.ids) == p || crate::plant(49) && old.is_spilled() && old.len() == p.len()) {', SCENE('caps_rejoin')],
    [50, 'a prize\'s long magazine is not sorted', 'sim/src/systems/player/own_fleet.rs', '        rounds.sort_by(|a, b| js_str_cmp(&data.outfits[a.0 as usize].id, &data.outfits[b.0 as usize].id));', '        if !(crate::plant(50) && rounds.len() > crate::spill::inline(16)) {\n            rounds.sort_by(|a, b| js_str_cmp(&data.outfits[a.0 as usize].id, &data.outfits[b.0 as usize].id));\n        }', SCENE('caps_prize')],
    [51, 'a gift of a gun he has starts no clock over', 'sim/src/systems/player/outfits.rs', '    if p.weapons_state.is_some() {\n', '    let same = p.weapons_local.as_ref().is_some_and(|l| p.weapons_state.as_ref().is_some_and(|s| s.len() == l.len()));\n    if p.weapons_state.is_some() && !(crate::plant(51) && same) {\n', SCENE('caps_odd')],
    [52, 'a long route keeps hops nobody can fly', 'sim/src/systems/player/nav.rs', '    if gone > 0 {\n        route.drop_front', '    if gone > 0 && !(crate::plant(52) && route.is_spilled()) {\n        route.drop_front', SCENE('caps_odd')],
    [53, 'a stellar that is on the list twice is released once', 'sim/src/systems/player/hail.rs', '.copied().filter(|&x| x != spob).collect();', '.copied().scan(false, |went, x| Some((std::mem::replace(went, *went || x == spob), x)))\n        .filter(|&(went, x)| x != spob || crate::plant(53) && went).map(|x| x.1).collect();', SCENE('caps_odd')],
    [54, 'or stays there twice', 'sim/src/systems/player/hail.rs', '    list.dedup();\n', '    if !crate::plant(54) {\n        list.dedup();\n    }\n', SCENE('caps_odd')],
    [55, 'nobody looks for what a bundle\'s ships have and the engine lost', 'sim/src/scene.rs', '    crate::known::check_ships(b, &world, data, wrong)?;', '    if !crate::plant(55) {\n        crate::known::check_ships(b, &world, data, wrong)?;\n    }', REFUSED('would_be_lost')],
    [57, 'nor at the templates\' ships', 'sim/src/known.rs', '    check(&v, comps, who, Half::Template { stepped })\n', '    if crate::plant(57) { Ok(()) } else { check(&v, comps, who, Half::Template { stepped }) }\n', REFUSED('would_be_lost')],
    [58, 'nor at the fields', 'sim/src/known.rs', '        if let Some(at) = bad_at {', '        if let Some(at) = bad_at.filter(|_| !crate::plant(58)) {', REFUSED('would_be_lost')],
    [59, 'no escorts where nobody has any yet', 'sim/src/flags.rs', '    if c.player.is_some() && data.stage.has_player_escorts() {', '    if !crate::plant(59) && c.player.is_some() && data.stage.has_player_escorts() {', SCENE('first_prize')],
    [60, 'a bomb\'s fuse where there is no bomb', 'sim/src/systems/player/nav.rs', '        data.player.any_bombs = true;', '        data.player.any_bombs |= !crate::plant(60);', SCENE('first_prize')],
    [61, 'a group outlives its ship', 'sim/src/world.rs', '            self.free_group::<PlayerState>(i);\n', '            if !crate::plant(61) {\n                self.free_group::<PlayerState>(i);\n            }\n', SCENE('caps_leave')],
    // -0.
    [62, 'a record\'s sign is lost where it is read', 'sim/src/systems/reputation.rs', '            Ok((sys, x))', '            Ok((sys, if crate::plant(62) { x + 0.0 } else { x }))', SCENE('fresh_pilot')],
    [63, 'or where it is added to', 'sim/src/systems/reputation.rs', 'js_min(32767.0, was + delta));', 'js_min(32767.0, was + delta + if crate::plant(63) { 0.0 } else { -0.0 }));', SCENE('fresh_pilot')],
    [64, 'a bribe on channel 0 after one on -0', 'sim/src/systems/player/hail.rs', 'channel: Some(channel), ..h }); //', 'channel: if crate::plant(64) { h.channel } else { Some(channel) }, ..h }); //', SCENE('fresh_pilot')],
    // What is dropped, and what is not (NO_PANIC.md "What a refusal depends on").
    [65, 'the rest of the record falls with a refused input', 'sim/src/systems/player/input.rs', '            let done = apply_one(', '            if crate::plant(65) && r.inputs.iter().any(|x| x.at < h.at && x.input.is_err()) {\n                break;\n            }\n            let done = apply_one(', SCENE('drop_release')],
    [66, 'the rest of the tick', 'sim/src/systems/player/input.rs', '    for r in records {\n        // The refused ship', '    for r in records {\n        if crate::plant(66) && !dropped.is_empty() {\n            break;\n        }\n        // The refused ship', SCENE('drop_two')],
    [67, 'a mission is accepted with a ship that is not ported', , , , SCENE('drop_mission')],
    [68, 'what a record has for a refused pilot is applied', 'sim/src/systems/player/input.rs', '{ *refused = uuid.clone(); }', '{ *refused = uuid.clone().filter(|_| !crate::plant(68)); }', SCENE('drop_pilot')],
    [69, "the engine's reason comes before TS's", 'sim/src/systems/player/input.rs', 'world_input::insert_refusal(w, data, r.from, a) {', 'world_input::insert_refusal(w, data, r.from, a).filter(|_| !crate::plant(69) || refusal(w, data, input, &[]).is_none()) {', SCENE('ts_refusal')],
    [70, 'a ship TS leaves out takes its mission along', 'sim/src/systems/player/input.rs', 'refusal(w, data, input, &barred) {', 'refusal(w, data, input, if crate::plant(70) { &[] } else { &barred }) {', RECORDS('a_ship_left_out')],
    [71, 'a ship TS leaves out is not reported', 'sim/src/systems/player/input.rs', 'in barred.iter().zip(whys) {', 'in barred.iter().zip(whys).filter(|_| !crate::plant(71)) {', SCENE('ts_refusal')],
    [72, 'who may bring a ship in is asked of nobody', 'sim/src/systems/player/world_input.rs', '    let other = |says: &&String|', '    let other = |says: &&String| !crate::plant(72) &&', SCENE('ts_refusal')],
    [76, 'a gift is looked at when a pilot is there', 'sim/src/limits.rs', '    if data.stage.has_player() { //', '    if data.stage.has_player() && (!crate::plant(76) || !w.pilots.is_empty()) { //', REFUSED('the_unfit')],
    [77, 'a record of any number of inputs', 'sim/src/intake.rs', '    if inputs.len() > MAX_INPUTS {', '    if inputs.len() > MAX_INPUTS && !crate::plant(77) {', REFUSED('a_record')],
    [78, 'and of any size', 'sim/src/intake.rs', '    if inputs.iter().any(', '    if !crate::plant(78) && inputs.iter().any(', REFUSED('a_record')],
    [79, 'a route of any length', 'sim/src/intake.rs', '    if list.len() > MAX_STOPS {', '    if list.len() > MAX_STOPS && !crate::plant(79) {', REFUSED('a_refused_input')],
    [81, "what the relay sets is dropped like a pilot's", 'sim/src/systems/player/input.rs', '                    if from.sets(kind) {', '                    if from.sets(kind) && !crate::plant(81) {', REFUSED('a_refused_input')],
    // Numbers used again (crates/sim/src/unused.rs).
    [82, 'the records read are not asked who is in use', 'sim/src/unused.rs', '    m.add(log);\n    m.add(others);\n', '    if !crate::plant(82) && !crate::plant(289) {\n        m.add(log);\n    }\n    m.add(others);\n', REUSE('caps_visitors')],
    [83, 'nor the world the room can go back to', 'sim/src/unused.rs', '    add_world(&mut m, oldest);\n', '    if !crate::plant(83) {\n        add_world(&mut m, oldest);\n    }\n', REUSE('caps_visitors')],
    [84, 'nor the missions', 'sim/src/unused.rs', 'text and numbers of the data.)\n    for d in m.of::<DefNo>() {', 'text and numbers of the data.)\n    for d in m.of::<DefNo>().into_iter().filter(|_| !crate::plant(84)) {', REUSE('caps_visitors')],
    [85, "a peer's kind of fighter goes before he does", 'sim/src/unused.rs', '        m.add(&data.escorts.peer_kinds.get(p.at()));\n    }\n\n    // (The uuids left', '        if !crate::plant(85) {\n            m.add(&data.escorts.peer_kinds.get(p.at()));\n        }\n    }\n\n    // (The uuids left', REUSE('caps_visitors')],
    [86, 'a tick is confirmed too early', 'sim/src/inputs.rs', 'partition_point(|t| t.tick < self.from as u64)', 'partition_point(|t| t.tick < self.from as u64 + crate::plant(86) as u64)', REUSE('caps_visitors')],
    [89, 'a name with a number used again keeps the rank of the one before', 'sim/src/data.rs', '&str) {\n        self.uuid_order = None;\n', '&str) {\n        if !crate::plant(89) {\n            self.uuid_order = None;\n        }\n', UNIT('uuid_keys_order')],
    [90, "jünk of a full hold goes in the order of its numbers", 'sim/src/systems/player/cargo.rs', '|&a, &b| js_str_cmp(&data.cargo_keys[a], &data.cargo_keys[b])', '|&a, &b| if crate::plant(90) { a.cmp(&b) } else { js_str_cmp(&data.cargo_keys[a], &data.cargo_keys[b]) }', UNIT('junk_goes_by')],
    [91, 'a number used again shows what it was', 'bridge/src/lib.rs', '        if anew {\n', '        if anew && !sim::plant(91) {\n', BRIDGE('a_number')],
    [92, 'what the display has is not asked', 'bridge/src/lib.rs', '        self.order.iter().map(', '        self.order.iter().filter(|_| !sim::plant(92)).map(', BRIDGE('a_number')],
    [93, '-0 is 0 in a table', 'sim/src/reused.rs', '        format!("{:?}", self)\n    }\n}\nimpl Row for String', '        format!("{:?}", self).replace(if crate::plant(93) { "-0" } else { "none" }, "0")\n    }\n}\nimpl Row for String', UNIT('rows_are_one')],
    [94, 'a fighter named before it flies is another', 'sim/src/data.rs', 'k.starts_with("bay:") ||', 'k.starts_with("bay:") && !crate::plant(94) ||', UNIT('one_string')],
    // A pilot's inputs once more.
    [96, "an entrant's bomb comes with a fuse", 'sim/src/systems/derive.rs', '        p.target_index.get_or_insert(-1);\n', '        p.target_index.get_or_insert(-1);\n        if crate::plant(96) && p.fuses.is_none() {\n            let mut f = player::ship::Fuses::default();\n            (0..data.bombs.len()).filter(|&o| data.bombs[o].is_some()).for_each(|o| f.set(o as u16, 1e6));\n            p.fuses = Some(f);\n        }\n', SCENE('arrive_bomb')],
    [97, 'a prize is taken with a ship that is not ported', 'sim/src/systems/player/input.rs', '        Input::CaptureAsEscort(Some(e)) | Input::CaptureAsShip(_, Some(e)) => (&[], e.ships()),\n        _ => return None,', '        Input::CaptureAsEscort(_) if crate::plant(97) => return None,\n        Input::CaptureAsEscort(Some(e)) | Input::CaptureAsShip(_, Some(e)) => (&[], e.ships()),\n        _ => return None,', SCENE('drop_capture')],
    [98, "the gifts of this bundle's përs are asked", 'sim/src/systems/player/input.rs', '        let mut refused: Option<String> = None;\n', '        let mut refused: Option<String> = None;\n        if crate::plant(98) && (0..data.missions.strings.len()).any(|k| data.missions.strings[crate::reused::Number::of(k)].matches("nova:").count() > 9) {\n            continue;\n        }\n', REFUSED('what_only')],
    [99, 'the notices of pilots who left are kept', 'sim/src/unused.rs', '    let any = data.tables_mut().map(|t| t.keep(&m));',
        `    let kept = [("notices", 99), ("calls", 107), ("carried", 108)];
    let names = data.tables().map(|t| t.0);
    let (mut k, data_free) = (0, Marks::default());
    let any = data.tables_mut().map(|t| {
        k += 1;
        !kept.iter().any(|(name, n)| *name == names[k - 1] && crate::plant(*n))
            && t.keep(if names[k - 1] == "carried" && crate::plant(283) { &data_free } else { &m })
    });`, PILOTS('caps_visitors')],
    [100, "a peer who comes later has no kind of fighter", 'sim/src/data.rs', '            crate::systems::bays::name_bay(self, p);', '            if !crate::plant(100) {\n                crate::systems::bays::name_bay(self, p);\n            }', PILOTS('caps_visitors')],
    // Records, each by itself: tests/records.rs. (101 to 113 are the independent reviewer's of the reused numbers.)
    [101, 'whom an event for the display names is not in use', 'sim/src/unused.rs', '    m.add(&w.outbox);\n', '    if !crate::plant(101) {\n        m.add(&w.outbox);\n    }\n', RECORDS('an_event')],
    [102, 'the place in a record counts only good inputs', 'sim/src/systems/player/input.rs', '                record.inputs.push(Held { at: at as u16, kind, input });', '                let at = if crate::plant(102) { record.inputs.iter().filter(|h| h.input.is_ok()).count() } else { at };\n                record.inputs.push(Held { at: at as u16, kind, input });', RECORDS('a_drop_has')],
    [103, 'a good ship later in the record does not end the refusal', 'sim/src/systems/player/input.rs', '            *refused = None;\n', '            if !crate::plant(103) {\n                *refused = None;\n            }\n', RECORDS('what_falls')],
    [104, 'a refused ship bars the next records of the tick too', 'sim/src/systems/player/input.rs', '    let mut dropped = Vec::new();\n', '    let mut dropped = Vec::new();\n    let mut last: Option<String> = None;\n', RECORDS('what_falls')],
    [104, , 'sim/src/systems/player/input.rs', '        for (at, h) in r.inputs.iter().enumerate() {\n', '        if crate::plant(104) {\n            refused = last.take();\n        }\n        for (at, h) in r.inputs.iter().enumerate() {\n'],
    [104, , 'sim/src/systems/player/input.rs', '            seen(w, Seen {', '            last = refused.clone();\n            seen(w, Seen {'],
    [105, 'only a record alone in its tick can stop this peer', 'sim/src/systems/player/input.rs', '        t.stuck = t.stuck.take().or(stuck);', '        if !crate::plant(105) || t.records.len() == 1 {\n            t.stuck = t.stuck.take().or(stuck);\n        }', RECORDS('any_record')],
    [106, 'an escort refused with his pilot does not say so', 'sim/src/systems/player/input.rs', 'else { because_of = refused.clone(); }', 'else if !crate::plant(106) { because_of = refused.clone(); }', RECORDS('a_refused_escort')],
    [107, 'reinforcement calls are never freed', , , , REUSE('caps_visitors')],
    [108, 'nor what a pilot carried', , , , REUSE('caps_visitors')],
    [112, 'what a server sets in a record too long is dropped', 'sim/src/systems/player/input.rs', 'if inputs.iter().any(|v| v["kind"].as_str().is_some_and(|k| from.sets(k))) {', 'if !crate::plant(112) && inputs.iter().any(|v| v["kind"].as_str().is_some_and(|k| from.sets(k))) {', RECORDS('any_record')],
    [114, 'a log is refused for the kinds of cargo that a room has seen', 'sim/src/inputs.rs', '        Ok(InputLog { ships, frames, records, from: data.confirmed })', '        if crate::plant(114) && data.cargo_keys.len() > 65_535 {\n            return Err("too many".into());\n        }\n        Ok(InputLog { ships, frames, records, from: data.confirmed })', RECORDS('no_count')],
    [116, "a mission's ship takes the place of one that is there", 'sim/src/systems/missions/input.rs', 'if held && w.index_of(s.uuid).is_none() {', 'if held && (crate::plant(116) || w.index_of(s.uuid).is_none()) {', SCENE('mission_ship_again')],
    [117, 'one that does not decode is not named', 'sim/src/systems/player/input.rs', '    for ship in undecoded(w, input) {', '    for ship in undecoded(w, input).into_iter().filter(|_| !crate::plant(117)) {', SCENE('mission_ship_twice')],
    [119, 'half a surrogate pair is no log', 'sim/src/systems/player/input.rs', '            Err(_) => (crate::intake::readable', '            Err(_) if crate::plant(119) => (Value::Null, Some("unread".into())),\n            Err(_) => (crate::intake::readable', RECORDS('odd_text')],
    [120, 'a string is looked for in the whole table', 'sim/src/reused.rs', '        self.index.get(key).map(|&i| N::of(i as usize))', '        if crate::plant(120) {\n            return self.iter().find(|r| r.1.key() == key).map(|r| r.0);\n        }\n        self.index.get(key).map(|&i| N::of(i as usize))', RECORDS('many_new')],
    [122, 'a new log starts at the first tick again', 'sim/src/inputs.rs', 'records, from: data.confirmed })', 'records, from: if crate::plant(122) { 0 } else { data.confirmed } })', RECORDS('a_ship_let_go')],
    [123, 'a deleted kind of cargo that comes again keeps its place', 'sim/src/systems/missions/input.rs', '{ rows[k] = None; at.remove(&key); }', '{ rows[k] = None; if !crate::plant(123) { at.remove(&key); } }', UNIT('many_deltas')],
    [124, 'the room goes back to a state of a log that was replaced', 'sim_wasm/src/lib.rs', 'if stale {\n            return Err(OTHER_LOG.into());\n        }\n        e.scene', 'if stale && !sim::plant(124) {\n            return Err(OTHER_LOG.into());\n        }\n        e.scene', WASM('mission_accept')],
    [125, "the display reads the room's own strings", 'sim_wasm/src/display_bridge.rs', '        for &(_, l) in &s.encoder.fresh {\n            s.fresh.push([at, l as u32]);', '        for &(p, l) in &s.encoder.fresh {\n            s.fresh.push([if sim::plant(125) { p as usize as u32 } else { at }, l as u32]);', WASM('mission_accept')],
    [127, 'a state of a replaced log is the confirmed one', 'sim_wasm/src/lib.rs', 'if stale {\n            return Err(OTHER_LOG.into());\n        }\n        if aside', 'if stale && !sim::plant(127) {\n            return Err(OTHER_LOG.into());\n        }\n        if aside', WASM('mission_accept')],
    [128, "the state before the first tick that differs is that log's too", 'sim_wasm/src/lib.rs', 't.stale |= t.at > parts);',
        't.stale = t.stale && !sim::plant(130) || t.at > parts + if sim::plant(129) { 1.0 } else { 0.0 } || sim::plant(128) && t.at == parts);', WASM('mission_accept')],
    [129, 'the state after it is not', , , , WASM('mission_accept')],
    [130, 'a third log that parts from the second only later makes the states of the first good again', , , , WASM('mission_accept')],
    [131, "a log replaced between a tick's inputs and its step", 'sim_wasm/src/lib.rs', '|= e.applied && at == parts;', '|= !sim::plant(131) && e.applied && at == parts;', WASM('mission_accept')],
    [132, "what is taken of a replaced log's room is good", 'sim_wasm/src/lib.rs', 'aside: false, stale: e.stale };', 'aside: false, stale: e.stale && !sim::plant(132) };', WASM('mission_accept')],
    [133, 'a room that went back stays of a replaced log', 'sim_wasm/src/lib.rs', '(Before::Slot(slot), false, false, false);', '(Before::Slot(slot), false, sim::plant(133) && e.stale, false);', WASM('mission_accept')],
    [135, 'a bundle with two starts loads, and so does an old one', 'sim/src/scene.rs', 'fn check_complete(b: &Value) -> Result<(), String> {\n', 'fn check_complete(b: &Value) -> Result<(), String> {\n    if crate::plant(135) { return Ok(()); }\n', REFUSED('a_baseline_and_a_genesis')],
    [137, '-0 is 0 in a text', 'sim/src/intake.rs', 'x == y && x.as_f64()', 'x == y && crate::plant(137) || x == y && x.as_f64()', UNIT('the_same_text')],
    [138, 'a whole surrogate pair is broken too', 'sim/src/intake.rs', 'Some(0xdc00..=0xdfff)) => 12,', 'Some(0xdc00..=0xdfff)) if !crate::plant(138) => 12,', UNIT('what_is_broken')],
    [139, "the display's new strings all start where the first does", 'sim_wasm/src/display_bridge.rs', '            at += l as u32;\n', '            at += if sim::plant(139) { 0 } else { l as u32 };\n', WASM('mission_accept')],
    [140, "logs that part in the ships' own inputs are one", 'sim/src/inputs.rs', '[self.frames_part(new), ', '[self.frames_part(new).filter(|_| !crate::plant(140)), ', WASM('mission_accept')],
    [141, 'logs that part in the sign of a 0 are one', 'sim/src/systems/player/input.rs', 'text: text.finish() }', 'text: if crate::plant(141) { 0 } else { text.finish() } }', WASM('mission_accept')],
    // What a shïp brings, and what is known of each (crate::flags, DESIGN_DERIVE.md).
    [200, 'a ship that comes in turns nothing on', 'sim/src/systems/player/world_input.rs', '    crate::flags::turn_on(w, data, i);', '    if !crate::plant(200) {\n        crate::flags::turn_on(w, data, i);\n    }', SCENE('pilot_arrives_first')],
    [201, 'the flags are not in the snapshot', 'sim/src/snapshot.rs', '    w.flags = r.raw();', '    let flags = r.raw();\n    if !crate::plant(201) {\n        w.flags = flags;\n    }', SCENE('pilot_arrives_first')],
    [202, "a bay's fighters are not looked at", 'sim/src/scene.rs', '            if let Some(why) = &data.hull_support[fighter as usize] {\n                return Err(why.clone());\n            }\n', '            if crate::plant(202) {\n                continue;\n            }\n            if let Some(why) = &data.hull_support[fighter as usize] {\n                return Err(why.clone());\n            }\n', REFUSED('what_nobody')],
    [203, 'every hull can be shot at by point defense', 'sim/src/systems/hulls.rs', '        else if is("pointDefense")', '        else if is("pointDefense") || crate::plant(203)', HULLS],
    [204, "a hull's own jamming is left out", 'sim/src/systems/derive.rs', 'data.ship_state[s as usize].inherited_jamming', 'if crate::plant(204) { [0.0; 4] } else { data.ship_state[s as usize].inherited_jamming }', HULLS],
    [205, 'a pilot comes in with a target chosen', 'sim/src/systems/derive.rs', 'p.target_index.get_or_insert(-1)', 'p.target_index.get_or_insert(if crate::plant(205) { 0 } else { -1 })', HULLS],
    [206, "of two of an oütf one wëap is mounted", 'sim/src/systems/derive.rs', 'count += each * count;', 'count += each * if crate::plant(206) { 1.0 } else { count };', HULLS],
    [235, 'an oütf that mounts two of a wëap mounts one', 'sim/src/systems/derive.rs', 'count += each * if crate::plant(206)', 'count += (if crate::plant(235) { 1.0 } else { each }) * if crate::plant(206)', HULLS],
    [207, 'a jump comes to an end unnoted', 'sim/src/systems/travel.rs', '                t.hyperspace_arrival = Some(time.time);', '                t.hyperspace_arrival = Some(time.time).filter(|_| !crate::plant(207));', SCENE('arrive_by_jump')],
    [208, 'a ship that comes with a target loses it', 'sim/src/systems/derive.rs', '        c.target.get_or_insert(None);', '        if crate::plant(208) {\n            c.target = Some(None);\n        }\n        c.target.get_or_insert(None);', SCENE('mission_accept')],
    [209, 'a shïp that cannot be read is flown by an entrant', 'sim/src/scene.rs', '    data.hull_support[i].as_ref().map_or(', '    data.hull_support[i].as_ref().filter(|_| !crate::plant(209)).map_or(', SCENE('drop_hull')],
    // Oütfs that come and go in flight.
    [210, "a wëap's clock stays at its place in the list", 'sim/src/systems/player/outfits.rs', '.position(|x| x.weapon == s.weapon).and_then(', '.position(|x| x.weapon == s.weapon).map(|k| if crate::plant(210) { ws.iter().position(|x| x.weapon == s.weapon).unwrap() } else { k }).and_then(', SCENE('weapons_cross')],
    [211, 'the clocks go with the wëaps, not behind the step', 'sim/src/systems/player/outfits.rs', '    if let Some(local) = p.weapons_local.as_mut()', '    if let Some(l) = p.weapons_local.as_mut().filter(|_| crate::plant(211)) {\n        l.resize(0, &mut spill.locals);\n    }\n    if let Some(local) = p.weapons_local.as_mut()', SCENE('weapons_cross')],
    [212, 'a list that has room inline again stays in its pool', , , , SCENE('weapons_cross')],
    [213, 'the last round of an oütf that repairs changes nothing', 'sim/src/systems/ship.rs', '        return true;\n', '        return !crate::plant(213);\n', SCENE('derive_outfits')],
    [214, "nor does a fighter that is its carrier's scanner, as it docks", 'sim/src/systems/bays.rs', '        w.events.push(crate::events::Event::OutfitsChanged', '        if !crate::plant(214) { w.events.push(crate::events::Event::OutfitsChanged', SCENE('derive_outfits')],
    [214, , 'sim/src/systems/bays.rs', '{ target: w.entities[ci].uuid });\n', '{ target: w.entities[ci].uuid }); }\n'],
    [215, 'nor a dud that is a jammer too', 'sim/src/systems/player/ship.rs', '            crate::systems::player::outfits::edited(w, data, i, &[(id, -count)], false);', '            crate::systems::player::outfits::edited(w, data, i, &[(id, -count)], crate::plant(215));', SCENE('derive_outfits')],
    [216, "the oütfs that a hull has go by id", 'sim/src/systems/hulls.rs', '.sort_by_key(|o| order', '.sort_by_key(|o| if crate::plant(216) { Some(o.0 as usize) } else { order', SCENE('bay_launch_dock')],
    [216, , 'sim/src/systems/hulls.rs', '== data.outfits[o.0 as usize].id));\n', '== data.outfits[o.0 as usize].id) });\n'],
    [217, 'every fighter coasts out of its bay', 'sim/src/systems/bays.rs', '(launch_brake && fast)', '(launch_brake && (fast || crate::plant(217)))', SCENE('bay_names')],
    [218, 'a record brings what is not ported', 'sim/src/systems/missions/input.rs', '.filter(|_| delta > 0.0) {', '.filter(|_| delta > 0.0 && !crate::plant(218)) {', SCENE('drop_outfits')],
    [219, 'a bundle without a sheet that it names', 'sim/src/tables.rs', '        crate::scene::check_whole(&t)?;\n', '        if !crate::plant(219) { crate::scene::check_whole(&t)?; }\n', REFUSED('a_bundle_lacks')],
    [234, "a pilot's new oütf turns nothing on", 'sim/src/systems/player/outfits.rs', '    crate::flags::turn_on(w, data, i);', '    if !crate::plant(234) {\n        crate::flags::turn_on(w, data, i);\n    }', SCENE('derive_outfits')],
    // Ids of ships that have left.
    [232, 'an id says a ship that is there', 'sim/src/scene.rs', '        know_the_gone(&ent["components"], data);', '        if !crate::plant(232) {\n            know_the_gone(&ent["components"], data);\n        }', SCENE('gone_ships')],
    [233, 'whom a pilot fought is forgotten if he has left', 'sim/src/systems/player/aggression.rs', '        w.aggression.push(Entry { victim, aggressor, at: num("at")?', '        if crate::plant(233) && w.index_of(aggressor).is_none() {\n            continue;\n        }\n        w.aggression.push(Entry { victim, aggressor, at: num("at")?', SCENE('gone_ships')],
    [236, "whom a jump follows may not have left", 'sim/src/scene.rs', '        for v in fields.iter()', '        for v in fields.iter().filter(|f| !(crate::plant(236) && **f == "follows"))', SCENE('gone_ships')],
    [237, "a wëap's last shot may not be gone", 'sim/src/scene.rs', 'e[1]["lastShot"].as_str()', 'e[1]["lastShot"].as_str().filter(|_| !crate::plant(237))', SCENE('gone_ships')],
    [238, 'where an autopilot flies may not be gone', 'sim/src/scene.rs', '        let Some(c) = comps.get(component) else { continue };', '        let Some(c) = comps.get(component).filter(|_| !(crate::plant(238) && *component == "Autopilot")) else { continue };', SCENE('gone_ships')],
    [239, "whom an order names may not have left", 'sim/src/scene.rs', '        for v in fields.iter()', '        for v in fields.iter().filter(|f| !(crate::plant(239) && **f == "named"))', SCENE('gone_ships')],
    // An entrant is the one that its record sends.
    [261, 'what a pilot was hit by elsewhere is not read', 'sim/src/systems/player/arrival.rs', '    ai2::load_extra(comps, uuid, 0, w, data)', '    if crate::plant(261) {\n        return Ok(());\n    }\n    ai2::load_extra(comps, uuid, 0, w, data)', SCENE('arrive_hit')],
    [262, 'a later piece of a log does not know who is gone', 'sim/src/systems/player/arrival.rs', '    scene::know_the_gone(&comps, data);', '    if !crate::plant(262) {\n        scene::know_the_gone(&comps, data);\n    }', PILOTS('caps_visitors')],
    [263, 'nor forgets their numbers behind it', 'sim/src/systems/player/arrival.rs', '        data.strangers.clear();', '        if !crate::plant(263) {\n            data.strangers.clear();\n        }', INTERNED('who_comes')],
    // (220 to 228: an independent reviewer's, which nothing caught.)
    [220, 'the hull of a bay\'s fighter turns nothing on: its afterburner', 'sim/src/flags.rs', '        of_hull(data, hull, Some(3), govt, f);', '        if !crate::plant(220) && !crate::plant(221) {\n            of_hull(data, hull, Some(3), if crate::plant(222) { None } else { govt }, f);\n        }', SCENE('orphan_burner')],
    [221, 'its cloak', , , , SCENE('orphan_cloak')],
    [222, 'nor its carrier\'s gövt, whose raiders board', , , , SCENE('orphan_plunder')],
    [223, 'a hull for planet wëaps is no debris', 'sim/src/systems/hulls.rs', '{ &["planetType", "debris"] }', '{ if crate::plant(223) { &["planetType"] } else { &["planetType", "debris"] } }', HULLS],
    [224, 'an oütf of which there are none has its flags', 'sim/src/systems/derive.rs', '        if count <= 0.0 {\n            continue;\n        }\n        let o = &data.outfit_ship[id as usize];\n        for k in', '        if count <= 0.0 && !crate::plant(224) {\n            continue;\n        }\n        let o = &data.outfit_ship[id as usize];\n        for k in', HULLS],
    [225, 'an empty magazine is not aboard', 'sim/src/systems/player/outfits.rs', 'aboard.iter().any(|s| s.0 == o)', 'aboard.iter().any(|s| s.0 == o && !(crate::plant(225) && s.1 <= 0.0))', HULLS],
    [226, 'a share of the hull\'s mass is not rounded', 'sim/src/systems/derive.rs', 'm::floor(ship_mass * mass / 100.0)', 'if crate::plant(226) { ship_mass * mass / 100.0 } else { m::floor(ship_mass * mass / 100.0) }', HULLS],
    [227, 'y is drawn before x', 'sim/src/systems/ship.rs', '        let x = 600.0 * (w.rng.next() - 0.5);\n        let y = 600.0 * (w.rng.next() - 0.5);', '        let (a, b) = (600.0 * (w.rng.next() - 0.5), 600.0 * (w.rng.next() - 0.5));\n        let (x, y) = if crate::plant(227) { (b, a) } else { (a, b) };', SCENE('arrive_nowhere')],
    [228, 'nobody asks why an oütf may not come', 'sim/src/scene.rs', '    for o in outfits {\n        if let Some(why)', '    for o in outfits.into_iter().filter(|_| !crate::plant(228)) {\n        if let Some(why)', REFUSED('too_many_guns')],
    [229, 'not of a gift', 'sim/src/limits.rs', 'crate::scene::check_outfits(data, grants).and_then(|_| ', 'crate::scene::check_outfits(data, grants.into_iter().filter(|_| !crate::plant(229))).and_then(|_| ', REFUSED('too_many_guns')],
    [230, 'nor of a fighter\'s', 'sim/src/scene.rs', 'data.ship_stock[fighter as usize].iter().map(|o| o.0))', 'data.ship_stock[fighter as usize].iter().map(|o| o.0).filter(|_| !crate::plant(230)))', REFUSED('too_many_guns')],
    // What passes the load unread (sim::known PASSES, STEPPED): the engine does it wrong, or an exception is one too many.
    [243, 'what a spöb says is not looked at', 'sim/src/known.rs', '            ("PlanetData", _) => unknown(value, &mut k.clone(), &pass),', '            ("PlanetData", _) => if crate::plant(243) { None } else { unknown(value, &mut k.clone(), &pass) },', KNOWN],
    [244, "nor an NPC's place among its targets", 'sim/src/known.rs', '                Some(_) if k == "TargetIndexComponent" && whose == Of::Others =>', '                Some(_) if crate::plant(244) && k == "TargetIndexComponent" => None,\n                Some(_) if k == "TargetIndexComponent" && whose == Of::Others =>', KNOWN],
    [245, "nor the world's own entities", 'sim/src/known.rs', '    for e in b["statics"].as_array().into_iter().flatten() {', '    for e in b["statics"].as_array().into_iter().flatten().filter(|_| !crate::plant(245)) {', KNOWN],
    [247, "a spawned ship is where its template's was", 'sim/src/systems/spawn.rs', '    c.movement = Some(ms);\n    let i = w.insert_parts_of(', '    if !crate::plant(247) {\n        c.movement = Some(ms);\n    }\n    let i = w.insert_parts_of(', SCENE('fleet_spawner')],
    ...[['a first step: the launch does not run down', 'e.bay_fighter.iter_mut().for_each(|b| b.launch_coast = b.launch_coast.map(|c| c + 0.1))', 'bay_launch_dock', 'escort'],
        ['its captain does not cloak', 's.cloak_active = None', 'ai2_spawn_cloak', 'status'],
        ['no thrusters nudge it', 'e.formation.iter_mut().for_each(|f| f.rcs = None)', 'bay_launch_dock', 'escort'],
        ['it does not leave', 't.jump = None', 'fleet_spawner', 'travel'],
        ['it flies elsewhere', 'm.velocity.x += 1.0', 'fleet_spawner', 'movement'],
        ['its captain decides later', 'n.next_decision = n.next_decision.map(|t| t + 1000.0)', 'fleet_spawner', 'npc'],
        ['it came at another time', '*c += 1.0', 'fleet_spawner', 'time'],
        ['it fires', 'l.iter_mut().for_each(|x| x.firing = !x.firing)', 'fleet_spawner', 'weapons'],
    ].map(([what, does, scene, of], k) => [248 + k, what, 'sim/src/lib.rs', ...k ? [undefined, undefined] : ['    run_systems(w, data);\n    outbox::seal(w);\n', '    run_systems(w, data);\n    first_steps(w);\n    outbox::seal(w);\n'],
        SCENE(scene), { of, does }]),
    // An input that comes to nothing (small_room.mjs through replay_rooms.mjs): 256 to 258 without a row.
    [256, 'a turret order is lost, and said to be applied', 'sim/src/systems/player/input.rs', '    let From::Peer(peer) = r.from else {', '    if crate::plant(256) && matches!(input, Input::SetTurretAim(false)) || crate::plant(257) && matches!(input, Input::Control(e) if e.iter().all(|e| ACTIONS[e.0.trailing_zeros() as usize] == "map")) {\n        return Done::Applied;\n    }\n'
        + '    if crate::plant(258) && matches!(input, Input::SetTurretAim(false)) {\n        return Done::Nobody;\n    }\n    if crate::plant(259) && matches!(input, Input::SetTurretAim(false)) {\n        drop(h, h.kind, None, None, "planted".into(), true);\n        return Done::Dropped;\n    }\n    let From::Peer(peer) = r.from else {', ROOM],
    [257, 'so is a key that does nothing here', , , , ROOM],
    [258, 'or it is said to be nobody\'s', , , , ROOM],
    [259, 'or it is dropped, with a row, where TS takes it', , , , ROOM],
    [260, 'an input that is not told of', 'sim/src/systems/player/input.rs', '            seen(w, Seen {', '            if !(crate::plant(260) && h.kind == "setTurretAim") { seen(w, Seen {', ROOM],
    [260, , 'sim/src/systems/player/input.rs', 'kind: h.kind, done });', 'kind: h.kind, done }); }'],
    // A ship read from its record.
    [264, 'of two components of one name the first counts', 'sim/src/wire.rs', '        last.insert(e.first()?.as_str()?, e.get(1));', '        if !(crate::plant(264) && last.contains_key(e.first()?.as_str()?)) {\n            last.insert(e.first()?.as_str()?, e.get(1));\n        }', WIRE],
    [265, 'an angle is taken as it is sent', 'sim/src/wire.rs', 'json!({ "angle": Angle::new(number("angle")?).angle })', 'json!({ "angle": if crate::plant(265) { number("angle")? } else { Angle::new(number("angle")?).angle } })', WIRE],
    [266, 'a component that does not decode is left out', 'sim/src/wire.rs', '            components.insert(k.to_string(), s.take(x, data)??);', '            match s.take(x, data) {\n                Some(Some(v)) => components.insert(k.to_string(), v),\n                _ if crate::plant(266) => continue,\n                _ => return None,\n            };', WIRE],
    [267, 'the wëaps are derived though the record has them', 'sim/src/systems/player/arrival.rs', '    if p.weapons_state.is_none() {', '    if p.weapons_state.is_none() || crate::plant(267) {', RECORDS('a_ship_is_as')],
    [268, 'the oütfs are the stock ones whatever it says', 'sim/src/systems/player/arrival.rs', '    if p.outfits.is_none() {', '    if p.outfits.is_none() || crate::plant(268) {', SCENE('arrive_arsenal')],
    [269, 'what an arrival can do of its oütfs is not derived', 'sim/src/systems/player/arrival.rs', '    s.repair.get_or_insert(d.caps.repair);', '    s.repair.get_or_insert(if crate::plant(269) { Default::default() } else { d.caps.repair });', KNOWN],
    [271, 'a table that a refused log leaves as it is', 'sim/src/data.rs', 'zip(rows).map(|(t, n)| t.forget(n))', 'zip(rows).enumerate().map(|(k, (t, n))| !(crate::plant(271) && k == 10) && t.forget(n))', INTERNED('a_refused_log')],
    [272, "and its peers' kinds of fighters", 'sim/src/data.rs', '        self.escorts.peer_kinds.truncate(self.player.peers.len());', '        if !crate::plant(272) {\n            self.escorts.peer_kinds.truncate(self.player.peers.len());\n        }', INTERNED('a_refused_log')],
    [273, "a new peer's fighters are named for the one who had the number", 'sim/src/systems/bays.rs', '        kinds.resize(peer.at() + 1, IdKind::Entity); // (of a free number: nobody\'s)\n    }', '        kinds.resize(peer.at() + 1, IdKind::Entity);\n    } else if crate::plant(273) {\n        return;\n    }', PILOTS('caps_visitors')],
    // Who falls with whom.
    [275, 'a hire of a refused pilot comes in', 'sim/src/systems/player/turned_away.rs', 'for f in followers.iter().filter(|f| f.falls)', 'for f in followers.iter().filter(|f| f.falls && !(crate::plant(275) && r.taken().nth(f.at).is_some_and(|i| matches!(i, Ok(Input::AddEntity(_))))))', SCENE('drop_fleet')],
    [276, 'a wing of a hire does', 'sim/src/systems/player/turned_away.rs', '                if let Some(k) = of[f].filter(|k| !waits[*k]) {', '                if let Some(k) = of[f].filter(|k| !waits[*k] && !crate::plant(276)) {', FLEET('each_input')],
    [277, 'a later record does not know of it', 'sim/src/systems/player/turned_away.rs', '    rows.extend(v.away.into_iter()', '    rows.extend(v.away.into_iter().filter(|_| !crate::plant(277))', SCENE('drop_fleet')],
    [278, 'nor is it forgotten when the pilot comes', 'sim/src/systems/player/input.rs', '            went.anew |= a.is_pilots();', '            went.anew |= a.is_pilots() && !crate::plant(278);', SCENE('drop_follower')],
    [279, "a fighter's price is paid for a carrier who was turned away", 'sim/src/systems/player/input.rs', 'Input::RefundFighter(carrier, _) => without.unwrap_or_else(', 'Input::RefundFighter(..) if crate::plant(279) => None,\n        Input::RefundFighter(carrier, _) => without.unwrap_or_else(', FLEET('a_late_joiner')],
    [280, 'a hired escort can be sold', 'sim/src/systems/player_escorts/action.rs', '(Action::QueueSale, _) if marker.provenance == Some(Provenance::Captured) =>', '(Action::QueueSale, _) if marker.provenance == Some(Provenance::Captured) || crate::plant(280) =>', SCENE('escort_orders_by_hail')],
    [281, "a fighter's price goes to a carrier who is not the pilot's", 'sim/src/systems/player_escorts/action.rs', '    if (carrier == me ||', '    if (carrier == me || crate::plant(281) ||', SCENE('escort_orders_by_hail')],
    [282, 'nobody asks who was turned away when numbers are freed', 'sim/src/state.rs', '            .field("turned_away", turned_away)', '            .field("turned_away", &if (crate::plant(282) || crate::plant(288)) && crate::reused::marking() { &[][..] } else { &turned_away[..] })', REUSE('caps_visitors')],
    [284, 'the digest does not tell whom a room turned away', 'sim/src/digest/mod.rs', '    if !w.turned_away.is_empty() {', '    if !w.turned_away.is_empty() && !crate::plant(284) {', FLEET('a_late_joiner')],
    [286, 'a ship may be a stellar', 'sim/src/known.rs', 'if whose != Of::World => return bad(k, ", which no ship may have"),', 'if whose != Of::World && !crate::plant(286) => return bad(k, ", which no ship may have"),', REFUSED('no_ship_is')],
    [287, "the check knows nobody whom a template's ship met", 'sim/src/derive_check.rs', '    for half in ["provided", "derived"] {', '    for half in if crate::plant(287) { ["", ""] } else { ["provided", "derived"] } {', REFUSED('a_template_that')],
    [285, 'a snapshot does not keep whom', 'sim/src/snapshot.rs', '    w.turned_away.extend((0..n).map(|_| r.raw::<crate::systems::player::turned_away::Row>()));', '    w.turned_away.extend((0..n).map(|_| r.raw::<crate::systems::player::turned_away::Row>()).filter(|_| !crate::plant(285)));', FLEET('a_pilot_who')],
    [288, 'nor when records come late', , , , LATE('drop_fleet')],
    [289, 'what a late record names is freed though the log has it', , , , LATE('drop_follower')],
    [290, 'a peer that nobody is may remove what is not its own', 'sim/src/systems/player/world_input.rs', '        From::Stranger => false,', '        From::Stranger => crate::plant(290),', SCENE('odd_senders')],
    [283, 'what a pilot who is here carried is freed', , , , REUSE('caps_visitors')],
    [142, "nobody sees that a pilot who comes in brings a stellar's target", 'sim/src/systems/travel.rs', 'before PlanetTargetProvider runs.)\n        w.group_or_insert::<TravelState>(i).planet_target = Some(PlanetTarget);', 'before PlanetTargetProvider runs.)\n        w.group_or_insert::<TravelState>(i).planet_target = Some(PlanetTarget).filter(|_| !crate::plant(142));', SCENE('arrive_press')],
    [145, 'a seq past 32 bits is lost', 'sim/src/systems/player/input.rs', 's.fract() == 0.0 && s.abs() < 2f64.powi(53))', 's.fract() == 0.0 && s.abs() < 2f64.powi(if crate::plant(145) { 32 } else { 53 }))', RECORDS('a_seq_is')],
    [146, 'seq -0 comes before 0', 'sim/src/systems/player/input.rs', 'a.2.partial_cmp(&b.2).expect("JSON has no NaN")', 'if crate::plant(146) { a.2.total_cmp(&b.2) } else { a.2.partial_cmp(&b.2).expect("JSON has no NaN") }', SCENE('odd_senders')],
    [147, 'a peerId of null is the host', 'sim/src/systems/player/input.rs', 'Some(Value::Null) => ("", From::Stranger)', 'Some(Value::Null) => ("", if crate::plant(147) { From::Local } else { From::Stranger })', SCENE('odd_senders')],
    [149, "a void tick leaves its replaced inputs' mark", 'sim_wasm/src/lib.rs', '        sim::try_step(&mut e.scene.world, &e.scene.data, before)?;',
        '        e.stale |= stale && sim::plant(149);\n        sim::try_step(&mut e.scene.world, &e.scene.data, before)?;', MODULE('a_void_tick_takes')],
    [150, 'what is taken of a room that another log left is good', 'sim_wasm/src/lib.rs', '            e.stale |= at > parts;', '            e.stale |= at > parts && !sim::plant(150);', STALE('mission_move')],
    [151, 'a tick made of inputs that were replaced is good', 'sim_wasm/src/lib.rs', '        e.dropped.clear();\n        Ok(())\n    })\n}\n\n#[no_mangle]\npub extern "C" fn input_buffer()',
        '        e.dropped.clear();\n        e.stale_inputs &= !sim::plant(151);\n        Ok(())\n    })\n}\n\n#[no_mangle]\npub extern "C" fn input_buffer()', STALE('mission_move')],
    // A ship that was made another, or has another's name (3d3b6168's description says how: #490).
    [291, 'an escort of another class has the new name', 'sim/src/scene.rs', '    Ok(Some(data.missions.intern(n)))', '    Ok(Some(data.missions.intern(n)).filter(|_| !crate::plant(291)))', SCENE('escort_returns')],
    [292, 'and the new picture', 'sim/src/scene.rs', '    Ok(Some(s as u32))\n}', '    Ok(Some(s as u32).filter(|_| !crate::plant(292)))\n}', SCENE('escort_returns')],
    [293, 'its picture does not say whether it folds', 'sim/src/systems/escorts.rs', '    escort_of(w, c).and_then(|s| s.look).or(c.ship)', '    escort_of(w, c).and_then(|s| s.look).filter(|_| !crate::plant(293)).or(c.ship)', SCENE('escort_returns')],
    [294, "the jamming that a ship comes with gives way to its outfits' own", 'sim/src/systems/player/arrival.rs', '    p.jamming.get_or_insert(', '    if crate::plant(294) { p.jamming = None }\n    p.jamming.get_or_insert(', SCENE('escort_returns')],
    [295, 'a prize loses the name that a mission gave it', 'sim/src/systems/player/own_fleet.rs', '        s.name = s.name.or(name);', '        s.name = s.name.or(name).filter(|_| !crate::plant(295));', SCENE('prize_names')],
    [296, 'nobody sees that a ship turned away is here all the same', 'sim/src/systems/player/turned_away.rs', 'let here = w.index_of(u).map(', 'let here = w.index_of(u).filter(|_| !crate::plant(296)).map(', FLEET('each_input')],
    [297, 'or that it was taken out', 'sim/src/systems/player/turned_away.rs', 'Does::Goes(k) if ships[k].now != Some(false) => {', 'Does::Goes(k) if !crate::plant(297) && ships[k].now != Some(false) => {', FLEET('each_input')],
    [298, 'one that is here is written down', 'sim/src/systems/player/turned_away.rs', '    v.away.retain(|u| w.index_of(*u).is_none() && new.insert(*u));', '    v.away.retain(|u| (crate::plant(298) || w.index_of(*u).is_none()) && new.insert(*u));', FLEET('each_input')],
    [299, 'and one that came in stays on the list', 'sim/src/systems/player/turned_away.rs', '!new.contains(&t.ship) && w.index_of(t.ship).is_none());', '!new.contains(&t.ship) && (crate::plant(299) || w.index_of(t.ship).is_none()));', FLEET('each_input')],
    [300, 'when it turns to another target is on the old clock', 'sim/src/systems/player/world_input.rs', 'x.choose_random_target.as_mut()', 'x.choose_random_target.as_mut().filter(|_| !crate::plant(300))', SCENE('sent_as_is')],
    [301, "a mission's ship loses its CarriedClock", 'sim/src/systems/missions/mod.rs', '    if let Some(v) = comps.get("CarriedClock") {', '    if let Some(v) = comps.get("CarriedClock").filter(|_| !crate::plant(301)) {', SCENE('sent_as_is')],
    [302, 'a snapshot has none of it', 'sim/src/systems/missions/state.rs', '            m |= M_CLOCK;\n', '            m |= if crate::plant(302) { 0 } else { M_CLOCK };\n', SCENE('sent_as_is')],
    [303, 'a stellar that no data have decodes', 'sim/src/wire.rs', '"Planet" if !data.others.has("Planet", id)', '"Planet" if !crate::plant(303) && !data.others.has("Planet", id)', SCENE('sent_as_is')],
    [304, 'so does a beam as a shot', 'sim/src/wire.rs', '["type"].as_str() != kind.as_deref() => None,', '["type"].as_str() != kind.as_deref() && !crate::plant(304) => None,', SCENE('sent_as_is')],
    [305, '-0 is not 0', 'sim/src/wire.rs', '*v == x || x.is_number() && v.as_f64() == x.as_f64()', '*v == x || !crate::plant(305) && x.is_number() && v.as_f64() == x.as_f64()', REFUSED('minus_nought')],
    // (No check that loads a log once can see it: `parts_from` compares two.)
    [306, 'a ship that comes late does not spoil what was played without it', 'sim/src/inputs.rs', '            } else if a != b {', '            } else if a != b && !(crate::plant(306) && a.into_iter().chain(b).any(|t| t.records.iter().any(|r| r.arrivals().next().is_some()))) {', STALE('prize_names')],
    // A new hull for the pilot. (Each at the end of `rehull`, on what was there before it.)
    [307, 'a new hull keeps: its charge', 'sim/src/systems/derive.rs', '    let uuid = w.entities[i].uuid;\n    w.free_group::<ProjectileExtra>(i);', '    let uuid = w.entities[i].uuid;\n    let mut was = w.clone();\n    w.free_group::<ProjectileExtra>(i);', SCENE('derive_ship_change')],
    [307, , 'sim/src/systems/derive.rs', '    crate::flags::turn_on(w, data, i);\n}\n', '    crate::flags::turn_on(w, data, i);\n' + REHULLED.map((c, k) => `    if crate::plant(${307 + k}) { ${c} }\n`).join('') + '    let _ = &mut was;\n}\n'],
    [308, 'a new hull keeps: its charge\'s colour', , , , SCENE('derive_ship_change')],
    [309, 'a new hull keeps: it is cloaked still', , , , SCENE('derive_ship_change')],
    [310, 'a new hull keeps: it is as unfolded as the old one', , , , SCENE('derive_ship_change')],
    [311, 'a new hull keeps: who hit it', , , , SCENE('derive_ship_change')],
    [312, 'a new hull keeps: its shields flash', , , , SCENE('derive_ship_change')],
    [313, 'a new hull keeps: its shields', , , , SCENE('derive_ship_change')],
    [314, 'a new hull keeps: its armor', , , , SCENE('derive_ship_change')],
    [315, 'a new hull keeps: it explodes', , , , SCENE('derive_ship_change')],
    [316, 'a new hull keeps: since when it is there', , , , SCENE('derive_ship_change')],
    [317, 'a new hull keeps: its picture', , , , SCENE('derive_ship_change')],
    [318, 'a new hull keeps: its shape', , , , SCENE('derive_ship_change')],
    [319, 'a new hull keeps: the keys held', , , , SCENE('derive_ship_change')],
    [320, 'a new hull keeps: the stick', , , , SCENE('derive_ship_change')],
    [321, 'a new hull keeps: the second wëap chosen', , , , SCENE('derive_ship_change')],
    [322, 'a new hull keeps: the autopilot', , , , SCENE('derive_ship_change')],
    [323, 'a new hull keeps: the place in the list of targets', , , , SCENE('derive_ship_change')],
    [324, 'a new hull keeps: whom it boards', , , , SCENE('derive_ship_change')],
    [325, 'a new hull keeps: whom it hailed', , , , SCENE('derive_ship_change')],
    [326, 'a new hull keeps: that it was attacked, and by whom', , , , SCENE('derive_ship_change')],
    [327, 'a new hull keeps: the order to its turrets', , , , SCENE('derive_ship_change')],
    [328, 'a new hull keeps: that it came out of a jump', , , , SCENE('derive_ship_change')],
    [329, 'a new hull loses: the jump', , , , SCENE('derive_ship_change')],
    [330, 'a new hull loses: how turrets aim', , , , SCENE('derive_ship_change')],
    [331, 'a new hull loses: strict play', , , , SCENE('derive_ship_change')],
    [332, 'a new hull loses: that it does not come again', , , , SCENE('derive_ship_change')],
    [333, 'a new hull loses: the credits', , , , SCENE('derive_ship_change')],
    [334, 'a new hull loses: which stellar it is', , , , SCENE('derive_ship_change')],
    [335, 'a new hull loses: the ports it bribed', , , , SCENE('derive_ship_change')],
    [336, 'a new hull loses: the fuses', , , , SCENE('derive_ship_change')],
    [337, 'a new hull loses: a haggle with a port', , , , SCENE('derive_ship_change')],
    [338, 'a new hull loses: which visit it is', , , , SCENE('derive_ship_change')],
    [339, 'a new hull loses: the date', , , , SCENE('derive_ship_change')],
    [340, 'a new hull loses: the day of its call', , , , SCENE('hull_call_day')],
    [341, 'a new hull loses: the calls it came with', , , , SCENE('derive_ship_change')],
    [342, 'a new hull loses: the route', , , , SCENE('derive_ship_change')],
    [343, 'a new hull loses: the hops of the jump', , , , SCENE('derive_ship_change')],
    [344, 'a new hull loses: the stellars it dominates', , , , SCENE('derive_ship_change')],
    [345, 'a new hull loses: the strings owed', , , , SCENE('derive_ship_change')],
    [346, 'a new hull loses: the target', , , , SCENE('derive_ship_change')],
    [347, 'a new hull keeps: its fuel', , , , SCENE('derive_ship_change')],
    [348, 'a new hull keeps: the old one\'s jamming', , , , SCENE('derive_ship_change')],
    [349, 'a new hull keeps: the old one\'s stats', , , , SCENE('derive_ship_change')],
    [350, 'a new hull\'s wëaps are still firing, on their old clocks', , , , SCENE('derive_ship_change')],
    [351, 'so does a grudge', , , , SCENE('derive_ship_change')],
    [352, 'the pilot goes with the hull', , , , SCENE('derive_ship_change')],
    [353, 'its flags stay off', , , , SCENE('hull_flags')],
    [354, 'keys of the tick are held for the new hull', , , , SCENE('derive_same_tick')],
    [355, 'the new hull goes to the end of the order', , , , SCENE('derive_ship_change')],
    // ... and its record.
    [356, 'a hull that is not ported is taken', 'sim/src/systems/missions/input.rs', 'hull.and_then(|h| data.hull_support[h].as_ref())', 'hull.and_then(|h| data.hull_support[h].as_ref()).filter(|_| !crate::plant(356))', SCENE('drop_ship_change')],
    [357, 'a shïp nobody has refuses its record', 'sim/src/systems/missions/input.rs', 'data.ship_at(&id));', 'if crate::plant(357) { Some(data.ship_ids.binary_search(&id).expect("a shïp")) } else { data.ship_at(&id) });', SCENE('derive_ship_change')],
    [358, 'the new hull does not hear of its oütfs', 'sim/src/systems/missions/input.rs', 'crate::systems::derive::rehull(w, data, i, hull);\n    }\n    if let Some(name)', 'crate::systems::derive::rehull(w, data, i, hull);\n        if crate::plant(358) {\n            w.events.retain(|e| !matches!(e, Event::OutfitsChanged { .. }));\n        }\n    }\n    if let Some(name)', SCENE('derive_same_tick')],
    [359, 'oütfs of which none is left are aboard the new hull', 'sim/src/systems/derive.rs', '.filter(|o| o.1 > 0.0).collect();\n    outfits.set(&aboard', '.filter(|o| o.1 > 0.0 || crate::plant(359)).collect();\n    outfits.set(&aboard', SCENE('derive_ship_change')],
    [360, 'the clocks of the old hull stay in the pool', 'sim/src/systems/derive.rs', '        clocks.release(&mut spill.locals);', '        if !crate::plant(360) {\n            clocks.release(&mut spill.locals);\n        }', SCENE('weapons_cross_hull')],
    // What an honest pilot has aboard, and the record that goes on after a pilot has come in.
    [361, 'a pilot who comes in clears what an earlier input of the record hears', 'sim/src/systems/player/turned_away.rs', '(fallen || at < anew)', '(fallen || at < anew && !(crate::plant(361) && anew != usize::MAX))', FLEET('every_outcome')],
    [362, 'whose a name is, is asked of the room before the record', 'sim/src/systems/player/turned_away.rs', '                    if !followers[f].falls {', '                    if !followers[f].falls && !crate::plant(362) {', FLEET('nobodys_ship')],
    [363, 'who came by a mission after all is missed', 'sim/src/systems/player/turned_away.rs', '.find(|u| w.index_of(*u).is_none())', '.find(|u| w.index_of(*u).is_none() || crate::plant(363))', FLEET('a_missions_ship')],
    [364, 'a WeaponsState is what the oütfs give', 'sim/src/systems/player/outfits.rs', '        crate::scene::check_outfits(data, p.outfits_in(w.spill())', '        if crate::plant(364) && !derive_weapons_state(p.outfits_in(w.spill()).unwrap_or(&[]), data, &data.mixed).iter().map(|s| s.weapon).eq(p.state_in(w.spill()).into_iter().flatten().map(|s| s.weapon)) {\n            return Err("planted".into());\n        }\n        crate::scene::check_outfits(data, p.outfits_in(w.spill())', SCENE('arrive_spent')],
    [366, "a wëap's clock is the one at its place", 'sim/src/scene.rs', 'entries.iter().find(|e| e[0].as_str() == Some(*id))', 'entries.iter().find(|e| e[0].as_str() == Some(*id)).map(|e| if crate::plant(366) { &entries[wl.len()] } else { e })', REFUSED('the_order_of_the_clocks')],
    [367, 'what stays with a pilot goes to the front of the prize\'s oütfs', 'sim/src/systems/player/own_fleet.rs', 'None => outfits.push((id, n)),', 'None => outfits.insert(if crate::plant(367) { 0 } else { outfits.len() }, (id, n)),', SCENE('derive_capture')],
    [368, 'what stays with a pilot stays aboard the old hull too', 'sim/src/systems/player/own_fleet.rs', '    let mut outfits = aboard(&prize);\n', '    let old_outfits = if crate::plant(368) { aboard(&old) } else { old_outfits };\n    let mut outfits = aboard(&prize);\n', SCENE('derive_capture')],
    [369, 'what stays with a pilot takes the place of the prize\'s of that kind', 'sim/src/systems/player/own_fleet.rs', 'Some(o) => o.1 += n,', 'Some(o) => o.1 = if crate::plant(369) { n } else { o.1 + n },', SCENE('derive_capture')],
    [370, 'a prize that lies disabled is not repaired as its pilot moves in', 'sim/src/systems/player/own_fleet.rs', 'combat::is_below_disable_threshold(&a, fraction) { repaired', '!crate::plant(370) && combat::is_below_disable_threshold(&a, fraction) { repaired', SCENE('derive_capture')],
    [371, 'a prize is repaired by its own armor, not by the new hull\'s', 'sim/src/systems/player/own_fleet.rs', 'repaired_armor(most, fraction) }', 'repaired_armor(if crate::plant(371) { a.max } else { most }, fraction) }', SCENE('derive_capture')],
    [372, 'a prize that has repaired itself is repaired once more', 'sim/src/systems/player/own_fleet.rs', '    let armor = prize.armor.map(|a| if ', '    let armor = prize.armor.map(|a| if crate::plant(372) || ', SCENE('first_capture')],
    [373, 'the new hull has whole shields', 'sim/src/systems/player/own_fleet.rs', 'i, prize.shield.map(|s| s.current), armor,', 'i, prize.shield.filter(|_| !crate::plant(373)).map(|s| s.current), armor,', SCENE('derive_capture')],
    [374, 'the new hull has the old one\'s fuel', 'sim/src/systems/player/own_fleet.rs', 'armor, prize_fuel);', 'armor, if crate::plant(374) { old_fuel } else { prize_fuel });', SCENE('derive_capture')],
    [375, 'the old hull is whole again', 'sim/src/systems/player/own_fleet.rs', 'old.armor.map(|a| a.current), old_fuel)', 'old.armor.filter(|_| !crate::plant(375)).map(|a| a.current), old_fuel)', SCENE('derive_capture')],
    [376, 'the old hull is kept beyond six escorts', 'sim/src/systems/player/own_fleet.rs', '    let slot = room_for_an_escort(w, me).then(', '    let slot = (crate::plant(376) || room_for_an_escort(w, me)).then(', SCENE('derive_capture_wing')],
    [377, 'a prize that is gone for the cap leaves without a DeleteEvent', 'sim/src/systems/player/own_fleet.rs', '        None => { combat::delete_entity(w, data, target); }\n    }\n    if let', '        None if crate::plant(377) => { w.remove(target); }\n        None => { combat::delete_entity(w, data, target); }\n    }\n    if let', SCENE('derive_capture_wing')],
    [378, 'whoever was after the prize is after the old hull', 'sim/src/systems/player/own_fleet.rs', '    plunder::clear_hostility_toward(w, target);\n    plunder::reassign_captured_wing(w, data, target);\n\n    let c =', '    if !crate::plant(378) {\n        plunder::clear_hostility_toward(w, target);\n    }\n    plunder::reassign_captured_wing(w, data, target);\n\n    let c =', SCENE('derive_capture_wing')],
    [379, 'the prize\'s wing follows the old hull', 'sim/src/systems/player/own_fleet.rs', '    plunder::reassign_captured_wing(w, data, target);\n\n    let c =', '    if !crate::plant(379) {\n        plunder::reassign_captured_wing(w, data, target);\n    }\n\n    let c =', SCENE('derive_capture_wing')],
    [380, 'the pilot\'s goods come along into the prize', 'sim/src/systems/player/own_fleet.rs', '.filter(|c| pe::pool::is_mission(data, c.0))', '.filter(|c| crate::plant(380) || pe::pool::is_mission(data, c.0))', SCENE('derive_capture')],
    [381, 'the pilot still has the prize for a target', 'sim/src/systems/player/own_fleet.rs', '    c.target = Some(None);\n    let parts', '    if !crate::plant(381) {\n        c.target = Some(None);\n    }\n    let parts', SCENE('derive_capture')],
    [382, 'the new hull points where the old one did', 'sim/src/systems/player/own_fleet.rs', 'lies.velocity, lies.rotation);', 'lies.velocity, if crate::plant(382) { left.rotation } else { lies.rotation });', SCENE('derive_capture')],
    [383, 'the pilot\'s stick is let go in the new hull', 'sim/src/systems/player/own_fleet.rs', '    let mut moves = left;', '    let mut moves = if crate::plant(383) { lies } else { left };', SCENE('derive_capture')],
    [384, 'the old hull is a warship\'s, whatever its class', 'sim/src/systems/player/own_fleet.rs', 'ai_type: inherent,', 'ai_type: if crate::plant(384) { 3 } else { inherent },', SCENE('first_capture')],
    [385, 'a room does not learn what the old hull does by itself', 'sim/src/systems/player/own_fleet.rs', '            crate::flags::turn_on(w, data, ti);\n', '            if !crate::plant(385) {\n                crate::flags::turn_on(w, data, ti);\n            }\n', SCENE('first_capture')],
    [386, 'the old hull has no owner', 'sim/src/systems/player/own_fleet.rs', '            captured_by(w, data, ti, me, owner);\n            derive', '            captured_by(w, data, ti, me, owner.filter(|_| !crate::plant(386)));\n            derive', SCENE('derive_capture_wing')],
    [387, 'the old hull\'s rounds are not remembered', 'sim/src/systems/player/own_fleet.rs', '.set(&rounds, &mut s.counts);', '.set(if crate::plant(387) { &[] } else { &rounds }, &mut s.counts);', SCENE('derive_capture')],
    [388, 'any boarder can take a hulk for a ship', 'sim/src/systems/player/own_fleet.rs', 'b.capture == board::Capture::Succeeded)?;', 'crate::plant(388) || b.capture == board::Capture::Succeeded)?;', SCENE('derive_capture')],
    [389, 'the new hull has no name', 'sim/src/systems/player/own_fleet.rs', '    reputation::pilot_mut(w, i).names.get_or_insert_default()[1] = Some(name);\n', '    if !crate::plant(389) {\n        reputation::pilot_mut(w, i).names.get_or_insert_default()[1] = Some(name);\n    }\n', SCENE('derive_capture')],
    [390, 'the old hull\'s place in the wing is the first', 'sim/src/systems/player/own_fleet.rs', '            follow(w, ti, me, slot, me);\n            captured', '            follow(w, ti, me, if crate::plant(390) { 0.0 } else { slot }, me);\n            captured', SCENE('derive_capture_wing')],
    [391, 'all of a long name is read', 'sim/src/systems/player/own_fleet.rs', 'units <= READ }', 'crate::plant(391) || units <= READ }', UNIT('a_long_name')],
    [393, 'an engine does not look at the ships of a record that moves its pilot over', 'sim/src/systems/player/input.rs', '        Input::CaptureAsEscort(Some(e)) | Input::CaptureAsShip(_, Some(e)) => (&[], e.ships()),\n        _ => return None,', '        Input::CaptureAsShip(..) if crate::plant(393) => return None,\n        Input::CaptureAsEscort(Some(e)) | Input::CaptureAsShip(_, Some(e)) => (&[], e.ships()),\n        _ => return None,', SCENE('drop_capture_ship')],
    [394, 'a pilot\'s hull refuels itself in a prize', 'sim/src/systems/ship.rs', '    if pilots { // player-track', '    if pilots && !crate::plant(394) { // player-track', SCENE('derive_capture')],
    [395, 'a record is not gone through again as others fall', 'sim/src/systems/player/turned_away.rs', '        if followers.iter().map(|f| f.falls).eq(before) {', '        if followers.iter().map(|f| f.falls).eq(before) || crate::plant(395) && round == 0 {', FLEET('every_outcome')],
    [396, 'whether a ship has rounds is asked of the data', 'sim/src/systems/npc.rs', '.ammo else { return true };', '.ammo else { return true };\n    let ammo = if crate::plant(396) { &data.weapon_ammo_outfits[s.weapon as usize] } else { ammo };', SCENE('sent_rounds')],
    [397, 'who fell in a record without an answer comes in after all', 'sim/src/systems/player/turned_away.rs', '    let mut without: HashMap<usize, Vec<Uuid>> = HashMap::new();', '    followers.iter_mut().filter(|f| crate::plant(397) && f.at == 1).for_each(|f| f.falls = false);\n    let mut without: HashMap<usize, Vec<Uuid>> = HashMap::new();', FLEET('a_record_without_an_answer')],
    // One source of ships that come without an input is left out, each in turn.
    ...["a düde's", "a flët's lead", "a flët's escort", "a përs'", "a reinforcement flët's lead", "a reinforcement flët's escort", "a defence fleet's"].map((whose, k) =>
        [398 + k, `${whose} shïps are not looked at`, 'sim/src/systems/spawn.rs', ' data.stage.is_armed() {\n        crate::scene::check_ship', ` !(crate::plant(${398 + k}) && whose == "${whose}") && data.stage.is_armed() {\n        crate::scene::check_ship`, REFUSED('settled_at_load')]),
    [405, 'nor what a bay launches', 'sim/src/scene.rs', '        if data.weapons[w as usize].kind == WeaponType::Bay {\n            let id', '        if data.weapons[w as usize].kind == WeaponType::Bay && !crate::plant(405) {\n            let id', REFUSED('settled_at_load')],
    [406, 'nor what its fighters launch', 'sim/src/scene.rs', '            for w in stock_weapons(data, fighter) {', '            for w in stock_weapons(data, fighter).filter(|w| !crate::plant(406) || data.weapons[*w as usize].kind != WeaponType::Bay) {', REFUSED('settled_at_load')],
    [407, 'nor a gift', 'sim/src/limits.rs', '.flat_map(|p| p.granted()).copied()\n', '.flat_map(|p| p.granted()).copied().filter(|_| !crate::plant(407))\n', REFUSED('settled_at_load')],
    [408, 'nor a ship of genesis', 'sim/src/scene.rs', '            check_ship_weapons(data, p, world.spill()).map_err(', '            if crate::plant(408) { Ok(()) } else { check_ship_weapons(data, p, world.spill()) }.map_err(', REFUSED('settled_at_load')],
    [409, 'a shïp that is not there is left out without a word', 'sim/src/systems/spawn.rs', '        let t = push_template(whose, id, govt, ai, templates, data)?;', '        if crate::plant(409) && data.ship_ids.iter().all(|s| s != id) {\n            continue;\n        }\n        let t = push_template(whose, id, govt, ai, templates, data)?;', REFUSED('settled_at_load')],
    [410, 'an old bundle is taken', 'sim/src/scene.rs', '    if let Some(what) = old.into_iter()', '    if let Some(what) = old.into_iter().filter(|_| !crate::plant(410))', REFUSED('an_old_bundle')],
    // What a refused load may do to the room that runs. (411: with nothing refused yet.)
    [411, 'the room is let go before the new one has loaded', 'sim_wasm/src/lib.rs', 'fn install(scene: Result<Scene, String>) -> u32 {\n', 'fn install(scene: Result<Scene, String>) -> u32 {\n    if sim::plant(411) {\n        ENGINE.with(|e| *e.borrow_mut() = None);\n    }\n', WASM('mission_accept')],
    [412, 'a refused load writes into the running world', 'sim_wasm/src/lib.rs', '        Err(msg) => refused(msg),\n    }\n}\n\n#[cold]', `        Err(msg) => {
            ENGINE.with(|e| if let Some(e) = e.borrow_mut().as_mut() {
                if sim::plant(412) { e.scene.world.time.time += 1.0; }
                if sim::plant(413) { let t = &mut e.scene.data.weapon_state_statics; *t = t.iter().map(|s| { let mut s = s.1.clone(); s.reach = None; s }).collect(); }
                if sim::plant(414) { e.snaps[3] = e.snaps[4].clone(); }
                if sim::plant(415) { e.stale = false; }
                if sim::plant(416) { e.taken.iter_mut().for_each(|t| t.stale = false); }
                if sim::plant(417) { e.stale_inputs = false; }
                if sim::plant(418) { e.taken.iter_mut().for_each(|t| t.aside = false); }
                if sim::plant(419) { e.applied = false; }
                if sim::plant(420) { e.before = Before::Nowhere; }
                if sim::plant(421) { e.log = None; }
                if sim::plant(422) { e.dropped.clear(); }
                if sim::plant(423) { let n = e.taken[5]; e.taken[6] = n; }
            });
            if sim::plant(424) { std::mem::forget(std::hint::black_box(vec![1u8; 100_000])); }
            refused(msg)
        }
    }
}

#[cold]`, WASM('mission_accept')],
    [413, 'a refused load changes what the running room was loaded with', , , , WASM('mission_accept')],
    [414, 'a refused load writes over a state of the ring', , , , WASM('mission_accept')],
    [415, "a refused load forgets that the world is of a replaced log's room", , , , WASM('mission_accept')],
    [416, "a refused load forgets which states of the ring are of a replaced log's room", , , , WASM('mission_accept')],
    [417, "a refused load forgets that a replaced log's inputs are applied", , , , WASM('mission_accept')],
    [418, 'a refused load forgets which states the room went back from', , , , WASM('mission_accept')],
    [419, "a refused load forgets that a tick's inputs are applied", , , , WASM('mission_accept')],
    [420, 'a refused load forgets the way back', , , , MODULE('after_a_refused_load')],
    [421, 'a refused load takes the log', , , , WASM('mission_accept')],
    [422, 'a refused load forgets what was dropped', , , , WASM('mission_accept')],
    [423, 'a refused load mixes up the marks of the ring', , , , WASM('mission_accept')],
    [424, 'a refused load leaves memory behind', , , , WASM('mission_accept')],
    [425, 'the AI type of a hull left behind is cut to 8 bits', 'sim/src/systems/player/own_fleet.rs', 'crate::plant(384) { 3 } else { inherent },', 'crate::plant(384) { 3 } else if crate::plant(425) { inherent as u8 as i16 } else { inherent },', SCENE('capture_ai_types')],
    [427, 'whoever is no warship calls for help', 'sim/src/systems/npc.rs', '    if matches!(npc_ai_type, 1 | 2) {', '    if matches!(npc_ai_type, 1 | 2) || crate::plant(427) && npc_ai_type < 3 {', SCENE('ai_types')],
    [428, 'a ship of an AI type that TS does not know decides like a trader', 'sim/src/systems/npc.rs', '                1 | 2 => d::trader(', '                k if matches!(k, 1 | 2) || crate::plant(428) => d::trader(', SCENE('ai_types')],
    [429, 'and cloaks like one', 'sim/src/systems/ai2/cloak.rs', '    if !matches!(n.ai_type, 1 | 2) ||', '    if !matches!(n.ai_type, 1 | 2) && !crate::plant(429) ||', SCENE('ai_types')],
    [430, 'an AI type is cut to 16 bits', 'sim/src/systems/npc.rs', '    (f64::from(n).to_bits() == x.to_bits()).then_some(n)', '    (f64::from(n).to_bits() == x.to_bits() || crate::plant(430)).then_some(n)', REFUSED('an_ai_type_is_not_cut')],
    [431, 'a shïp\'s AI type may be missing', 'sim/src/systems/hulls.rs', 'let inherent_ai = or(npc::ai_type_of(&sd["inherentAI"], "inherentAI"), || 0, why);', 'let inherent_ai = or(npc::ai_type_of(&sd["inherentAI"], "inherentAI"), || 0, if crate::plant(431) { &mut *Box::leak(Box::new(None)) } else { why });', REFUSED('settled_at_load')],
    [432, 'an oütf or a wëap that the data lack counts as nothing', 'sim/src/tables.rs', 'self.outfit_index(id).map(Some).ok_or_else(', 'self.outfit_index(id).map(Some).or(crate::plant(432).then_some(None)).ok_or_else(', REFUSED('settled_at_load')],
    [433, 'a wëap does', 'sim/src/tables.rs', 'self.weapon_index(id).map(Some).ok_or_else(', 'self.weapon_index(id).map(Some).or(crate::plant(433).then_some(None)).ok_or_else(', REFUSED('settled_at_load')],
    [434, 'nova_sim derive passes a ship of TypeScript\'s that the room cannot make', 'sim/src/derive_check.rs', '        if !beyond.iter().any(|b| b == key)', '        if !crate::plant(434) && !beyond.iter().any(|b| b == key)', ['known', 'the_same_ships']],
    [435, 'nova_sim derive passes a ship of the room\'s that TypeScript does not have', 'sim/src/derive_check.rs', 'is_some_and(|o| o.keys().any(made)) {', 'is_some_and(|o| o.keys().any(made)) && !crate::plant(435) {', ['known', 'the_same_ships']],
    [436, 'a field of an input that is missing is read as null', 'sim/src/intake.rs', '    v.get(key).ok_or_else(', '    v.get(key).or(crate::plant(436).then_some(&serde_json::Value::Null)).ok_or_else(', REFUSED('a_refused_input')],
    [437, `what is wrong with a component of a baseline is not said`, 'sim/src/baseline.rs', `            Err(why) => wrong.push(format!("{who} has {why}")),`, `            Err(why) => if !crate::plant(437) { wrong.push(format!("{who} has {why}")) },`, UNIT('what_ts_takes_unread')],
    [438, `nor asked by which codec it came`, 'sim/src/wire.rs', `    if how != if own.is_some()`, `    if !crate::plant(438) && how != if own.is_some()`, UNIT('what_ts_takes_unread')],
    [439, `a component that comes twice counts`, 'sim/src/baseline.rs', `            Ok(_) if out.contains_key(name) =>`, `            Ok(_) if out.contains_key(name) && !crate::plant(439) =>`, UNIT('a_list_of_components')],
    [440, `a Map with a key twice is read`, 'sim/src/wire.rs', `"WeaponsComponent") && keys(&x) != Some(true) {`, `"WeaponsComponent") && !crate::plant(440) && keys(&x) != Some(true) {`, UNIT('what_ts_takes_unread')],
    [441, `a uuid that comes twice too`, 'sim/src/baseline.rs', `        if !had.insert(uuid.to_string()) {`, `        if !had.insert(uuid.to_string()) && !crate::plant(441) {`, UNIT('a_damaged_baseline')],
    [442, `nobody asks whether the clock is that of the baseline`, 'sim/src/baseline.rs', `None if tick.is_some_and(|t| time`, `None if !crate::plant(442) && tick.is_some_and(|t| time`, UNIT('a_damaged_baseline')],
    [443, `a random state may be longer`, 'sim/src/baseline.rs', `Some(r) if r.len() == 4 &&`, `Some(r) if (r.len() == 4 || crate::plant(443) && r.len() > 4) &&`, UNIT('a_damaged_baseline')],
    [444, `-0 of a baseline is 0`, 'sim/src/baseline.rs', `=> *v = json!(-0.0),`, `=> *v = json!(if crate::plant(444) { 0.0 } else { -0.0 }),`, UNIT('a_baseline_becomes')],
    [445, `the entities come in another order`, 'sim/src/baseline.rs', `        order.push(uuid.into());`, `        if crate::plant(445) { order.insert(1, uuid.into()) } else { order.push(uuid.into()) };`, MOVED],
    [446, `a joiner's ships have no hull to be hit`, 'sim/src/baseline.rs', `                derive_ship(&mut c, data);`, `                if !crate::plant(446) { derive_ship(&mut c, data) };`, MOVED],
    [447, `a joiner's ships are not derived`, 'sim/src/scene.rs', `        } else if joins {`, `        } else if joins && !crate::plant(447) {`, MOVED],
    [448, `a joiner's spöbs are not`, 'sim/src/baseline.rs', `    c.insert("PlanetData".into(), row.clone());`, `    if !crate::plant(448) { c.insert("PlanetData".into(), row.clone()); }`, MOVED],
    [449, `debris is of the first röid that gives such`, 'sim/src/systems/encounters.rs', `.is_none_or(|id| id == a.debris_ref[1]))`, `.is_none_or(|id| crate::plant(449) || id == a.debris_ref[1]))`, UNIT('whose_box_it_is')],
    [451, `what a box adrift hits is not looked at`, 'sim/src/known.rs', `("CollisionHitter", _) if o.contains_key("Debris")`, `("CollisionHitter", _) if o.contains_key("Debris") && !crate::plant(451)`, REFUSED('a_box_adrift')],
    [452, `a movementType of -0 is 0`, 'sim/src/wire.rs', `    if name == "MovementPhysics" && v.is_some_and`, `    if name == "MovementPhysics" && !crate::plant(452) && v.is_some_and`, UNIT('a_way_to_fly')],
    [453, `an armed stellar keeps the name of its picture`, 'sim/src/baseline.rs', `        *picture = row["animation"].clone();`, `        if !crate::plant(453) { *picture = row["animation"].clone(); }`, JOINS('player_tribute')],
    [454, `a stellar has the picture of another`, 'sim/src/baseline.rs', `        if *picture != json!(`, `        if !crate::plant(454) && *picture != json!(`, UNIT('a_stellar_has_the_picture')],
    [455, `what ends a load hides what was wrong before`, 'sim/src/scene.rs', `        wrong.push(last);\n`, `        if crate::plant(455) { return last; }\n        wrong.push(last);\n`, REFUSED('every_reason')],
    [456, `the last check stops at its first ship`, 'sim/src/known.rs', `&format!("entity {}", name(e))).err());`, `&format!("entity {}", name(e))).err());\n        if crate::plant(456) && !wrong.is_empty() { break; }`, REFUSED('every_reason')],
    [457, `an armed stellar is refused in another way`, 'sim/src/systems/ai2/stellar.rs', `    let planet = planet.ok_or_else(`, `    let planet = planet.filter(|_| !crate::plant(457)).ok_or_else(`, SWEEP('armed stellar')],
    [458, `a box of genesis is refused for its hull`, 'sim/src/known.rs', `("HurtboxHullComponent", _) if o.contains_key("Debris") =>`, `("HurtboxHullComponent", _) if o.contains_key("Debris") && !crate::plant(458) =>`, SCENE('adrift')],
    [459, `the loader of the room's things refuses a box`, 'sim/src/systems/encounters.rs', `"HurtboxHullComponent" | "CollisionHitter" if comps.contains_key("Debris") => {}`, `"HurtboxHullComponent" | "CollisionHitter" if comps.contains_key("Debris") && !crate::plant(459) => {}`, LOADS('ai2_miners')],
    [460, `a stellar may be a rock as well`, 'sim/src/systems/travel.rs', `    if is.len() > 1 {`, `    if is.len() > 1 && !crate::plant(460) {`, REFUSED('one_thing_or_the_other')],
    [461, 'a ship with the clock of one wëap alone is refused', 'sim/src/scene.rs', `                wl.push(WeaponLocal { absent: true, ..Default::default() });`, `                if crate::plant(461) { return Err(format!("{}: WeaponsComponent has no {}", name, id)); }\n                wl.push(WeaponLocal { absent: true, ..Default::default() });`, JOINS('grant_folded')],
    [462, `a wormhole's window is over for who joins`, 'sim/src/systems/player/nav.rs', `until: number("until")? })`, `until: if crate::plant(462) { 0.0 } else { number("until")? } })`, JOINS('hole_unlinked@100')],
    [463, `a wormhole's window may lead anywhere`, 'sim/src/systems/player/nav.rs', `Value::String(id) if ends.contains(to) =>`, `Value::String(id) if ends.contains(to) || crate::plant(463) =>`, REFUSED('in_mid_play')],
    [464, `a hypergate may have a window`, 'sim/src/systems/player/nav.rs', `if gate["kind"] != "wormhole" {`, `if gate["kind"] != "wormhole" && !crate::plant(464) {`, REFUSED('in_mid_play')],
    [465, `the speed of the room is 1 for who joins`, 'sim/src/systems/travel.rs', `g.room_speed = Some(crate::systems::player::nav::parse_speed(v)?);`, `g.room_speed = Some(crate::systems::player::nav::parse_speed(v)?).map(|s| if crate::plant(465) { 1.0 } else { s });`, JOINS('player_room@300')],
    [466, `any entity may have the room's speed`, 'sim/src/systems/travel.rs', `if uuid_s != crate::systems::player::nav::ROOM_SPEED {`, `if uuid_s != crate::systems::player::nav::ROOM_SPEED && !crate::plant(466) {`, REFUSED('in_mid_play')],
    [467, `who is on the way out of a gate is any düde's with that shïp`, 'sim/src/systems/spawn.rs', `(None, Some(d), None) if e.stages(d) =>`, `(None, Some(d), None) if e.stages(d) || crate::plant(467) =>`, REFUSED('in_mid_play')],
    [468, `the ship on its way out of a gate comes in the next tick`, 'sim/src/systems/spawn.rs', `(number("emergeAt")?, number("heading")?);`, `(if crate::plant(468) { 0.0 } else { number("emergeAt")? }, number("heading")?);`, JOINS('fleet_gate@1720')],
    [469, `those on the way out of a gate beyond the room for them are left out`, 'sim/src/systems/spawn.rs', `    if staged.len() > MAX_GATE_ARRIVALS {`, `    let staged = if crate::plant(469) { &staged[..staged.len().min(5)] } else { staged };
    if staged.len() > MAX_GATE_ARRIVALS {`, REFUSED('in_mid_play')],
    [470, `a room that waits for its first pilot does not, for who joins`, 'sim/src/systems/spawn.rs', `        awaiting_entrant: v["awaitingEntrant"].as_bool() == Some(true),
        bits:`, `        awaiting_entrant: v["awaitingEntrant"].as_bool() == Some(true) && !crate::plant(470),
        bits:`, JOINS('player_room@100')],
    [471, `the bits that the first pilot left are lost for who joins`, 'sim/src/systems/spawn.rs', `bits: if v.get("spawnBits").is_some() {`, `bits: if v.get("spawnBits").is_some() && !crate::plant(471) {`, JOINS('pilot_spawn_bits@300')],
    [472, `a pilot who has just come out of hyperspace is refused in a baseline`, 'sim/src/systems/missions/mod.rs', `        return match o.keys().find(|k| !known(k)) {`, `        return match o.keys().find(|k| !known(k) || crate::plant(472) && *k == "HyperspaceArrival") {`, JOINS('persons_about@120')],
    [473, `the keys that a pilot holds are lost for who joins`, 'sim/src/systems/player/mod.rs', `        controls: comps.get("ShipControlState").map(`, `        controls: comps.get("ShipControlState").filter(|_| !crate::plant(473)).map(`, JOINS('person_brought@85')],
    [474, `the stick is let go for who joins`, 'sim/src/systems/player/mod.rs', `        analog: comps.get("AnalogControl").map(`, `        analog: comps.get("AnalogControl").filter(|_| !crate::plant(474)).map(`, JOINS('person_brought@110')],
    [475, `a ship that explodes does so from the start for who joins`, 'sim/src/scene.rs', `ShipExplodingComponent {v}"))?);`, `ShipExplodingComponent {v}"))?).filter(|_| !crate::plant(475));`, JOINS('player_death@1314')],
    [476, `whoever flew home once can be hit for good`, 'sim/src/systems/bays.rs', `        if has("CollectableEscort") {`, `        if has("CollectableEscort") || crate::plant(476) {`, REFUSED('in_mid_play')],
    [477, `a ship may have a hitter of any kind`, 'sim/src/systems/bays.rs', `        if v["hitTypes"] != serde_json::json!(["return_escorts"]) {`, `        if v["hitTypes"] != serde_json::json!(["return_escorts"]) && !crate::plant(477) {`, REFUSED('in_mid_play')],
    [478, `an offer that is spent can be had again by who joins`, 'sim/src/systems/missions/mod.rs', `    let Some(v) = comps.get(OFFER_SPENT) else`, `    let Some(v) = comps.get(OFFER_SPENT).filter(|_| !crate::plant(478)) else`, JOINS('mission_boarding@13')],
    [479, `a person who was captured has their booty again for who joins`, 'sim/src/systems/encounters.rs', `else { return Some(Some(BootySpent::All)) };`, `else { return Some(Some(BootySpent::All).filter(|_| !crate::plant(479))) };`, JOINS('person_captured@130')],
    [480, `a person whose gift is gone has it again`, 'sim/src/systems/encounters.rs', `.then_some(Some(BootySpent::Grant))`, `.then_some(Some(BootySpent::Grant).filter(|_| !crate::plant(480)))`, REFUSED('left_of_a_person')],
    [481, `a person of another system's is nobody`, 'sim/src/systems/encounters.rs', `            None => t.person = person,`, `            None => t.person = person.filter(|_| !crate::plant(481)),`, JOINS('person_brought@30')],
    [482, `nobody looks at the gift that a save says a person has`, 'sim/src/systems/encounters.rs', `        crate::systems::player::board::grant(whose, g, data)?;`, `        if !crate::plant(482) { crate::systems::player::board::grant(whose, g, data)?; }`, REFUSED('left_of_a_person')],
    [483, `an escort that has just come out of hyperspace is refused`, 'sim/src/systems/missions/mod.rs', `    match UNSUPPORTED_GENESIS_MISSIONS.iter().find(|n| o.contains_key(**n)) {`, `    match UNSUPPORTED_GENESIS_MISSIONS.iter().chain(&["HyperspaceArrival"][..usize::from(crate::plant(483))]).find(|n| o.contains_key(**n)) {`, JOINS('person_brought@30')],
    [484, `who came in the last tick is asked for what the next one gives them`, 'sim/src/scene.rs', `(dump || data.stage.has_player()).then(|| {`, `(dump || data.stage.has_player() && !crate::plant(484)).then(|| {`, JOINS('bay_launch_dock@60')],
    [485, `who came in the last tick has it all at the load`, 'sim/src/scene.rs', `    let whole = whole.as_ref().unwrap_or(&world);`, `    if joins && crate::plant(485) { if let Some(w) = &whole { world = w.clone(); } }\n    let whole = whole.as_ref().unwrap_or(&world);`, JOINS('bay_launch_dock@60')],
    [486, `the clock of a bay that is gone is refused`, 'sim/src/scene.rs', `others.iter().find(|e| !left(e))`, `others.iter().find(|e| !left(e) || crate::plant(486))`, JOINS('bay_unmounted@400')],
    [487, `any clock may lack its wëap`, 'sim/src/scene.rs', `let left = |e: &Value| e[0]`, `let left = |e: &Value| crate::plant(487) || e[0]`, REFUSED('a_clock_of_a_bay')],
    [488, `a spöb's own things are looked up before it is asked whether it is one`, 'sim/src/baseline.rs', `} else if let Err(why) = crate::systems::travel::one_thing(uuid, &c) {`, `} else if let Some(why) = crate::systems::travel::one_thing(uuid, &c).err().filter(|_| !crate::plant(488)) {`, REFUSED('every_reason')],
    [489, `what ended a load is not told behind 200 other reasons`, 'sim/src/baseline.rs', `        let last = wrong.pop().expect("more than SAID");`, `        let last = if crate::plant(489) { wrong[SAID - 1].clone() } else { wrong.pop().expect("more than SAID") };`, REFUSED('every_reason')],
    [490, `a number that is none is told by its place in the list`, 'sim/src/scene.rs', `match x["uuid"].as_str() {\n                    Some(uuid) =>`, `match x["uuid"].as_str().filter(|_| !crate::plant(490)) {\n                    Some(uuid) =>`, REFUSED('every_reason')],
    [491, `a dump may have a hull that hurts on anybody`, 'sim/src/scene.rs', `if c.remove("HurtboxHullComponent").is_some() != ours {`, `if c.remove("HurtboxHullComponent").is_some() != ours && !crate::plant(491) {`, REFUSED('in_mid_play')],
    [492, `a number that is none is in a component told by its place`, 'sim/src/scene.rs', `format!("{uuid}: {}", with_name(x, e))`, `format!("{uuid}: {}", if crate::plant(492) { e } else { with_name(x, e) })`, REFUSED('every_reason')],
    [493, `a fighter flying home hits nobody for who joins`, 'sim/src/systems/bays.rs', `if has("CollectableEscort") || crate::plant(476) {\n            c.hurtbox = c.hitbox;`, `if has("CollectableEscort") || crate::plant(476) {\n            c.hurtbox = c.hitbox.filter(|_| !crate::plant(493));`, REFUSED('in_mid_play')],
    [493, `(and is not in the state of who was there: what plain_state.mjs lets pass is of one that flies home no more)`, , , , TOGETHER('bay_return@1900,2100,2400', true)],
    [494, `a prize that kept its booty in a save has none`, 'sim/src/systems/encounters.rs', `let texts = booty.map(|b| booty_text(name, b, data)).transpose()?;`, `let texts = booty.map(|b| booty_text(name, b, data)).transpose()?.filter(|_| !crate::plant(494));`, SCENE('person_saved')],
    [495, `a prize gives its gift again and again`, 'sim/src/systems/player/board.rs', `                p.grant = None;`, `                p.grant = p.grant.filter(|_| crate::plant(495));`, SCENE('person_saved')],
    [496, `somebody comes who is here as another's prize`, 'sim/src/systems/spawn.rs', `t.pers.or(t.person.and_then(|p| p.twin))`, `t.pers.or(t.person.and_then(|p| p.twin).filter(|_| !crate::plant(496)))`, SCENE('person_saved')],
    [497, `a prize that is taken again keeps its booty`, 'sim/src/systems/player/own_fleet.rs', `        if let Some(p) = &mut t.person {`, `        if let Some(p) = t.person.as_mut().filter(|_| !crate::plant(497)) {`, SCENE('person_saved')],
    [498, `an id that the room gives again is another's for who joins`, 'sim/src/scene.rs', `        if data.intern_minted(name)`, `        if crate::plant(498) || data.intern_minted(name)`, JOINS('ids_come_round@200')],
    [499, `nobody looks at what a prize may give`, 'sim/src/limits.rs', `    check_gifts(data, gifts_of(w, data, &w.entities[0]).into_iter().collect())?;`, `    if !crate::plant(499) { check_gifts(data, gifts_of(w, data, &w.entities[0]).into_iter().collect())?; }`, REFUSED('a_prize_with_a_gift')],
    // What the three comparisons still see that were made less strict: a ship that comes in too fast, a clock left of a bay, a uuid by its name.
    [500, `an entrant who slows down has another engine`, 'sim/src/systems/ship.rs', `        acceleration: sp.acceleration(),\n        max_velocity: sp.speed(),`, `        acceleration: if crate::plant(500) { sp.acceleration() * 1.5 } else { sp.acceleration() },\n        max_velocity: sp.speed(),`, DERIVE('arrive_mid_burn')],
    [501, `the clock of a bay that is there is lost as its fighter docks`, 'sim/src/systems/bays.rs', `.last_fired = now;\n                }\n            }\n        }\n    }\n    combat::delete_entity(w, data, uuid);`, `.last_fired = if crate::plant(501) { 0.0 } else { now };\n                }\n            }\n        }\n    }\n    combat::delete_entity(w, data, uuid);`, SCENE('bay_launch_dock')],
    [502, `who joins has two of the room's own ships mixed up`, 'sim/src/scene.rs', `    crate::known::check_ships(b, &world, data, wrong)?;`, `    crate::known::check_ships(b, &world, data, wrong)?;\n    for e in world.entities.iter_mut().filter(|_| !dump && crate::plant(502)) {\n        // (Behind all that the load looks at.)\n        if let Some(Some(t)) = &mut e.c.target {\n            if let crate::world::UuidKind::Minted { kind, n } = t.kind() { *t = crate::world::Uuid::minted(kind, n + 2); }\n        }\n    }`, JOINS('ids_come_round@200')],
    [503, `a fighter's firing group is given to whoever came last`, 'sim/src/systems/weapons.rs', `    if let Some((_, at)) = spawned {\n        crate::outbox::sound(`, `    if let Some((_, at)) = spawned.map(|s| if crate::plant(503) { (s.0, w.entities.len() - 1) } else { s }) {\n        crate::outbox::sound(`, SCENE('fighter_ids_come_round')],
    [505, `the parts of a carrier are free while it still has its turn`, 'sim/src/systems/weapons.rs', `    DISPLACED.with(|d| d.borrow_mut().push(gone));`, `    let mut gone = gone;\n    if crate::plant(505) { w.entities[i].c.parts = gone.parts.take(); }\n    DISPLACED.with(|d| d.borrow_mut().push(gone));`, SCENE('fighter_ids_come_round')],
    [506, `a ship is loaded under the id of a shot`, 'sim/src/limits.rs', `    if e.c.kind == Kind::Ship {\n        return Err(format!("unsupported: the ship`, `    if e.c.kind == Kind::Ship && !crate::plant(506) {\n        return Err(format!("unsupported: the ship`, REFUSED('an_id_that_no_ship_can_have')],
    [507, `a rock is loaded that the room has yet to count`, 'sim/src/limits.rs', `    if n >= w.id_counter {`, `    if n >= w.id_counter && !crate::plant(507) {`, UNIT('a_rock_before_its_number')],
    [508, `who is captured is nobody's, though they have what the cast's own has left`, 'sim/src/systems/player/own_fleet.rs', `        crate::systems::encounters::one_form(t, data);`, `        if !crate::plant(508) { crate::systems::encounters::one_form(t, data); }`, TOGETHER('person_one_form@30,120,300')],
    [509, `who gives their gift away is nobody's, though they are as the cast's own then`, 'sim/src/systems/player/board.rs', `                crate::systems::encounters::one_form(t, data);`, `                if !crate::plant(509) { crate::systems::encounters::one_form(t, data); }`, TOGETHER('person_one_form@30,120,300')],
    [510, `two pilots' prizes of one identity are one prize`, 'sim/src/systems/player_escorts/mod.rs', `            let same = |r: &Row| r.id == rows[k].id && r.owner == rows[k].owner;`, `            let same = |r: &Row| r.id == rows[k].id && (crate::plant(510) || r.owner == rows[k].owner);`, SCENE('escort_identity_copies')],
    [511, `of two prizes of one identity the one that did not get it here stays`, 'sim/src/systems/player_escorts/mod.rs', `.find(|&&u| is_original_of(`, `.find(|&&u| !crate::plant(511) && is_original_of(`, SCENE('escort_identity_copies')],
    [512, `a turret forgets its prey when a fighter takes the id`, 'sim/src/systems/point_defense.rs', `            p.gone.push((uuid, *gone));`, `            if !crate::plant(512) { p.gone.push((uuid, *gone)); }`, SCENE('pd_fighter_ids')],
    [513, `that prey is still in the flock it was in`, 'sim/src/systems/point_defense.rs', `    if c.kind == Kind::Removed { w`, `    if c.kind == Kind::Removed && !crate::plant(513) { w`, SCENE('pd_fighter_ids')],
    [514, `what a shot may still split is lost`, 'sim/src/systems/in_flight.rs', `        x.sub_counts = Some(sub_counts(v, data).map_err(&bad)?);`, `        x.sub_counts = Some(sub_counts(v, data).map_err(&bad)?).filter(|_| !crate::plant(514));`, JOINS('arrive_arsenal@460')],
    [515, `a blast that has gone off goes off again`, 'sim/src/systems/in_flight.rs', `v["done"] == true),`, `v["done"] == true && !crate::plant(515)),`, JOINS('real_tractor@1512')],
    [516, `a blast forgets whom it passes over`, 'sim/src/systems/in_flight.rs', `.transpose()?.flatten(),\n        done:`, `.transpose()?.flatten().filter(|_| !crate::plant(516)),\n        done:`, JOINS('real_tractor@1512')],
    [517, `a shot of the tick just gone was fired in it`, 'sim/src/systems/in_flight.rs', `    if c.create_time.is_some() {`, `    if crate::plant(517) { c.create_time.get_or_insert(w.time.time); }\n    if c.create_time.is_some() {`, JOINS('arrive_arsenal@460')],
    [518, `a missile that was hit is made whole`, 'sim/src/systems/in_flight.rs', `        *stat = Some(crate::scene::parse_stat(v)?);`, `        if !crate::plant(518) { *stat = Some(crate::scene::parse_stat(v)?); }`, JOINS('arrive_arsenal@460')],
    [519, `a blast hits nobody`, 'sim/src/systems/in_flight.rs', `comps.get("CollisionHitter").map(`, `comps.get("CollisionHitter").filter(|_| !crate::plant(519)).map(`, JOINS('arrive_arsenal@460')],
    [520, `a pilot may have an id of the room's ships`, 'sim/src/limits.rs', `            Some(_) => Err(format!("unsupported: a pilot`, `            Some(_) if !crate::plant(520) => Err(format!("unsupported: a pilot`, REFUSED('a_pilot_under_an_id_of_the_rooms')],
    [520, , 'sim/src/limits.rs', `no pilot's has")),\n            None => Ok(()),`, `no pilot's has")),\n            _ => Ok(()),`],
    [521, `no blast ever pulled anybody`, 'sim/src/systems/in_flight.rs', `k != of && !can.contains(&k.as_str()) && *k != missions::OFFER_SPENT)`, `k != of && (!can.contains(&k.as_str()) || crate::plant(521) && *kind == "blast" && *k == "TractorShot") && *k != missions::OFFER_SPENT)`, JOINS('real_tractor@1512')],
    [522, `a missile that was jammed is not`, 'sim/src/systems/in_flight.rs', `    x.family_budget =`, `    if crate::plant(522) { c.jam_decision = None; }\n    x.family_budget =`, JOINS('mission_jump_in@539')],
    [523, `nobody knows who fired it, once they are gone`, 'sim/src/scene.rs', `    crate::systems::in_flight::uuids_said(comps, all);`, `    if !crate::plant(523) { crate::systems::in_flight::uuids_said(comps, all); }`, JOINS('ai2_interceptor@898')],
    [524, `a shot may have anybody's id`, 'sim/src/systems/in_flight.rs', `minted.contains(&kind)) {`, `minted.contains(&kind)) && !crate::plant(524) {`, REFUSED('what_is_in_flight')],
    [526, `a shot is called what it likes`, 'sim/src/systems/in_flight.rs', `            if called != row.name {`, `            if called != row.name && !crate::plant(526) {`, REFUSED('what_is_in_flight')],
    [527, `what flies came after everybody else`, 'sim/src/baseline.rs', `    b["order"] = order.into();\n    Ok(())`, `    b["order"] = order.into();\n    if crate::plant(527) {\n        let late: Vec<Value> = b["flying"].as_array().unwrap().iter().map(|e| e["uuid"].clone()).collect();\n        let order = b["order"].as_array_mut().unwrap();\n        order.retain(|u| !late.contains(u));\n        order.extend(late);\n    }\n    Ok(())`, JOINS('arrive_arsenal@460')],
    [528, `where a beam ends is lost`, 'sim/src/systems/in_flight.rs', `        hit_dist: maybe("hitDist")?,`, `        hit_dist: maybe("hitDist")?.filter(|_| !crate::plant(528)),`, JOINS('real_tractor@1512')],
    [529, `a joiner's shot shares its family's budget no more`, 'sim/src/systems/in_flight.rs', `num(v, "ShotFamilyBudget")).transpose()?;`, `num(v, "ShotFamilyBudget")).transpose()?.filter(|_| !crate::plant(529));`, JOINS('arrive_arsenal@460')],
    [530, `a shot with nothing left of its budget has all of it again`, 'sim/src/systems/in_flight.rs', `x.family_budget = comps.get("ShotFamilyBudget").map(`, `x.family_budget = comps.get("ShotFamilyBudget").filter(|v| !crate::plant(530) || v.as_f64() != Some(0.0)).map(`, JOINS('flying_subs@156')],
    [531, `a blast that brakes pulls`, 'sim/src/systems/in_flight.rs', `v == "pull");`, `v == "pull" || crate::plant(531));`, JOINS('flying_tractor@125')],
    [532, `a baseline is taken for an object, whatever it is`, 'sim/src/baseline.rs', `base.get_mut("singleton").map_or(Value::Null, Value::take)`, `if crate::plant(532) { base["singleton"].take() } else { base.get_mut("singleton").map_or(Value::Null, Value::take) }`, REFUSED('what_should_be_an_object')],
    [533, `a ship's explosion has no color for the ionization that it has not`, 'sim/src/systems/combat.rs', `ionization_color: f64::from(0xffffff),`, `ionization_color: if crate::plant(533) { 0.0 } else { f64::from(0xffffff) },`, TOGETHER('blast_twins@93,845')],
    [534, `the limits are those that the room began with`, 'sim/src/rules.rs', `    let rules = of(w, data);`, `    let mut rules = of(w, data); if crate::plant(534) { rules.limits_original = data.rules.limits_original; }`, SCENE('rules_limits')],
    [535, `point defence goes by the rule that the room began with`, 'sim/src/rules.rs', `point_defense_novajs: !rules.point_defense_original }`, `point_defense_novajs: !if crate::plant(535) { data.rules.point_defense_original } else { rules.point_defense_original } }`, SCENE('rules_pd')],
    [536, `a peer's rules hold up whoever has an old bundle`, 'sim/src/systems/player/input.rs', `if let Some(Input::RoomRules(rules)) = input.as_ref().ok().filter(|_| from.sets(kind)) {`, `if let Some(Input::RoomRules(rules)) = input.as_ref().ok().filter(|_| crate::plant(536) || from.sets(kind)) {`, RULES('an_old_bundle_follows_what_it_has')],
    [537, `an old bundle's caps are taken for the other rule's`, 'sim/src/rules.rs', `data.limits[data.rules.limits_original as usize] = Some(`, `data.limits[data.rules.limits_original as usize ^ crate::plant(537) as usize] = Some(`, RULES('an_old_bundle_has_the_caps_of_its_room')],
    [538, `a limit that is null is none`, 'sim/src/rules.rs', `    if v.is_null() {`, `    if crate::plant(538) && v.is_null() { return Ok(f64::INFINITY); }
    if v.is_null() {`, UNIT('infinity_is_not_nothing')],
    [539, `a defender counts against the cap of the others`, 'sim/src/systems/spawn.rs', `(ships < w.in_force.limits.ships_total)`, `(ships < if crate::plant(539) { w.in_force.limits.ships_others } else { w.in_force.limits.ships_total })`, SCENE('rules_fleet')],
    [540, `a room's rules can't be removed`, 'sim/src/systems/player/nav.rs', `if ["Asteroid", "Debris", "RoomRules", "RoomSpeed"].iter().all(|c| comps.get(*c).is_none()) {`, `if ["Asteroid", "Debris", "RoomRules", "RoomSpeed"].iter().all(|c| crate::plant(540) && c.starts_with("Room") || comps.get(*c).is_none()) {`, SCENE('rules_removed')],
    [541, `a beam that finds no place costs its reload under any rule`, 'sim/src/systems/weapons.rs', `w.in_force.limits.beams.refusal_reloads`, `(crate::plant(541) || w.in_force.limits.beams.refusal_reloads)`, SCENE('beams_novajs')],
    [542, `a planet-type shot hits what a normal one does`, 'sim/src/scene.rs', `let hit_types = TypeSet::from_names(&[if planet_type { "planetType" }`, `let hit_types = TypeSet::from_names(&[if planet_type && !(crate::plant(542) && kind == WeaponType::Projectile) { "planetType" }`, SCENE('planet_type')],
    [543, `a planet-type beam hits what a normal one does`, 'sim/src/scene.rs', `let planet_type = flag(&w["planetType"]);`, `let planet_type = flag(&w["planetType"]) && !(crate::plant(543) && kind == WeaponType::Beam);`, SCENE('planet_type_beam')],
    [544, `a later wëap of a ship that destroyed itself still fires`, 'sim/src/systems/weapons.rs', `Event::ZeroArmor { target: w.entities[i].uuid, time: time.time });
                    break;`, `Event::ZeroArmor { target: w.entities[i].uuid, time: time.time });
                    if !crate::plant(544) { break; }`, SCENE('suicide_volley')],
    [545, `a hull that comes apart destroys itself again`, 'sim/src/systems/weapons.rs', `weapon.destroy_ship_when_firing && exploding {`, `weapon.destroy_ship_when_firing && exploding && !crate::plant(545) {`, SCENE('suicide_pilot')],
    [546, `a ship that destroys itself keeps its armor`, 'sim/src/systems/weapons.rs', `if w.entities[i].c.parts == Some(slot) {`, `if w.entities[i].c.parts == Some(slot) && !crate::plant(546) {`, SCENE('suicide_pilot')],
    [547, `an NPC fires a suicide wëap out of its reach`, 'sim/src/systems/npc.rs', `&& suicide_in_reach(data, s, d2);`, `&& (crate::plant(547) || suicide_in_reach(data, s, d2));`, SCENE('suicide_volley')],
    [548, `a fighter fires a suicide wëap out of its reach`, 'sim/src/systems/escorts.rs', `in_range && npc::suicide_in_reach(data, s, d2);`, `in_range && (crate::plant(548) || npc::suicide_in_reach(data, s, d2));`, SCENE('suicide_fighters')],
    [549, `an inertialess fighter with a suicide wëap keeps its distance`, 'sim/src/systems/escorts.rs', `if suicide { 0.0 }`, `if suicide && !crate::plant(549) { 0.0 }`, SCENE('suicide_fighters')],
    [550, `a joiner's bay that destroys its ship has no reach`, 'sim/src/wire.rs', `Shape::Reach if v.is_some_and(`, `Shape::Reach if !crate::plant(550) && v.is_some_and(`, JOINS('suicide_volley@61')],
    [551, `a stellar's point defence judges ships as a ship does`, 'sim/src/systems/hostility.rs', `if is_hostile_target(w, data, target, tc, viewer, vc) {`, `if (if crate::plant(551) { is_iff_hostile(w, data, target, tc, viewer, vc) } else { is_hostile_target(w, data, target, tc, viewer, vc) }) {`, SCENE('stellar_pd')],
    [552, `a stellar's point defence is aimed by its fire control`, 'sim/src/systems/ai2/stellar.rs', `if matches!(wd.guidance, GuidanceKind::PointDefense | GuidanceKind::PointDefenseBeam) {`, `if !crate::plant(552) && matches!(wd.guidance, GuidanceKind::PointDefense | GuidanceKind::PointDefenseBeam) {`, SCENE('stellar_pd_beam')],
    [553, `a shot's beams go up to the cap of the ships' own`, 'sim/src/systems/beams.rs', `if submunition { caps.soft } else { caps.hard }`, `if submunition && !crate::plant(553) { caps.soft } else { caps.hard }`, SCENE('sub_beams_cap')],
    [554, `a beam without a hit is not stamped by BeamDamageSystem`, 'sim/src/systems/beams.rs', `        // stamps a beam that a proximity fuse set free (born after BeamSystem).\n`, `        if crate::plant(554) && st.target_hit.is_none() { continue; }\n`, SCENE('sub_beams')],
    [555, `a child that the cap refuses is paid for`, 'sim/src/systems/weapons.rs', `                i += 1;\n            }\n        }\n        if budgeted {`, `                else if crate::plant(555) && !replacement { budget -= 1.0; }\n                i += 1;\n            }\n        }\n        if budgeted {`, SCENE('sub_beams_cap')],
    [556, `a shot's beam does not know the shot it came from`, 'sim/src/systems/weapons.rs', `                        Some(source), None, 0.0, true)`, `                        Some(source).filter(|_| !crate::plant(556)), None, 0.0, true)`, SCENE('sub_beams')],
    [557, `a joiner's beam has no part of a family's budget`, 'sim/src/systems/in_flight.rs', `x.family_budget = comps.get("ShotFamilyBudget")`, `x.family_budget = comps.get("ShotFamilyBudget").filter(|_| !crate::plant(557) || !has("BeamData"))`, JOINS('sub_beams@251')],
    [558, `a beam's children start where it starts`, 'sim/src/systems/beams.rs', `ShotEnd::Expired, Some(end));`, `ShotEnd::Expired, Some(end).filter(|_| !crate::plant(558)));`, SCENE('beam_subs')],
    [559, `the shots of a beam that ends strike nothing in their first tick`, 'sim/src/systems/beams.rs', `    crate::systems::combat::hulls_of_new_shots(w, data, born);`, `    if !crate::plant(559) { crate::systems::combat::hulls_of_new_shots(w, data, born); }`, SCENE('beam_subs')],
    [560, `a beam that loses its target splits`, 'sim/src/systems/beams.rs', `            let Some(tm) = live_target_movement(w, w.entities[i].c.target.flatten()) else {\n`, `            let Some(tm) = live_target_movement(w, w.entities[i].c.target.flatten()) else {\n                if crate::plant(560) { crate::systems::weapons::fire_subs(w, data, st.weapon, uuid, crate::systems::weapons::ShotEnd::Expired, None); }\n`, SCENE('beam_subs')],
    [561, `a joiner's beam does not know how often it split`, 'sim/src/systems/in_flight.rs', `if let Some(v) = comps.get("SubCount") {`, `if let Some(v) = comps.get("SubCount").filter(|_| !crate::plant(561) || !has("BeamData")) {`, JOINS('beam_subs@300')],
    [562, `a shot counts its wëaps in the order they came`, 'sim/src/groups.rs', `.position(|e| e.0 >= weapon)`, `.position(|e| if crate::plant(562) { e.0 == weapon } else { e.0 >= weapon })`, TOGETHER('sub_counts@170,285')],
    [563, `a joiner's shot counts them in the order of TypeScript's map`, 'sim/src/systems/in_flight.rs', `    counts.entries[..counts.n as usize].sort_unstable_by_key(|e| e.0);`, `    if !crate::plant(563) { counts.entries[..counts.n as usize].sort_unstable_by_key(|e| e.0); }`, TOGETHER('sub_counts@170,285')],
    [564, `pirates take jünk by its number`, 'sim/src/systems/player/plunder.rs', `    junk.dedup();`, `    if crate::plant(564) { junk.sort(); }\n    junk.dedup();`, SCENE('hold_of_all')],
    [565, `a pilot takes a hulk's hold by the numbers`, 'sim/src/systems/player/board.rs', `    for (key, available) in keys {`, `    if crate::plant(565) { keys.sort_by_key(|k| k.0); }\n    for (key, available) in keys {`, SCENE('hold_of_all')],
    [566, `the booty of a person who is nobody's cast is told to the display in strings that are gone`, 'sim/src/digest/components.rs', `                match v.data.outfit_index(id) {
                    Some(o) =>`, `                match v.data.outfit_index(id) {
                    _ if crate::plant(566) => s.str(unsafe { &*(id as *const str) }),
                    Some(o) =>`, TOLD('person_one_form@30')],
    [567, `a room numbers a jünk anew`, 'sim/src/data.rs', `            cargo_keys: game.cargo_keys.clone(), game,`, `            cargo_keys: if crate::plant(567) { Default::default() } else { game.cargo_keys.clone() }, game,`, SCENE('hold_of_all')],
    [568, `a room has not the first wëap's state of the tables`, 'sim/src/data.rs', `weapon_state_statics: game.weapon_state_statics.clone(),`, `weapon_state_statics: { let s = &game.weapon_state_statics; if crate::plant(568) { s.iter().skip(1).map(|r| r.1.clone()).collect() } else { s.clone() } },`, SCENE('derive_outfits')],
    [569, `whose data a room is of is not compared`, 'sim/src/scene.rs', `    if id != game.data_id {`, `    if id != game.data_id && !crate::plant(569) {`, APART('whose_data_it_is')],
    [570, `a text that says nothing of its data is taken`, 'sim/src/scene.rs', `        None => Err(format!("{whose} has no`, `        None if crate::plant(570) => Ok(String::new()),\n        None => Err(format!("{whose} has no`, APART('whose_data_it_is')],
    [571, `an empty name is a name`, 'sim/src/scene.rs', `Some(Value::String(id)) if !id.is_empty() =>`, `Some(Value::String(id)) if !id.is_empty() || crate::plant(571) =>`, APART('whose_data_it_is')],
    [572, `tables that are refused are the current ones, as far as they came`, 'sim_wasm/src/lib.rs', `        Err(why) => refused(why),\n    }\n}\n\n/// A room on`, `        Err(why) => {\n            if sim::plant(572) { TABLES.with(|t| *t.borrow_mut() = Some(Default::default())); }\n            refused(why)\n        }\n    }\n}\n\n/// A room on`, WASM('mission_accept')],
    [573, `a room is loaded by the full verdict on an oütf`, 'sim/src/data.rs', `if self.loading { &self.outfit_unread }`, `if self.loading && !crate::plant(573) { &self.outfit_unread }`, APART('a_ship_with_two_faults')],
    [574, `the goods' numbers are free once nobody has them aboard`, 'sim/src/unused.rs', `    m.add(&data.cargo_keys.iter().map(|k| k.0).collect::<Vec<CargoKey>>());`, `    if !crate::plant(574) { m.add(&data.cargo_keys.iter().map(|k| k.0).collect::<Vec<CargoKey>>()); }`, REUSE('mission_boarding')],
    [575, `a room of a bomb leaves its mark on the next`, 'sim/src/data.rs', `        data.player.any_bombs = data.bombs.iter().any(|b| b.is_some());`, `        thread_local! { static ANY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }\n        data.player.any_bombs = data.bombs.iter().any(|b| b.is_some()) || crate::plant(575) && ANY.with(|a| a.replace(true));`, APART('many_rooms_on_one_set')],
    [576, `tables pass over what is the room's`, 'sim/src/scene.rs', `keys().find(|k| *k != DATA_ID &&`, `keys().find(|k| !crate::plant(576) && *k != DATA_ID &&`, APART('a_key_in_the_wrong_text')],
    [577, `a room passes over what is of the tables`, 'sim/src/scene.rs', `TABLE_KEYS.into_iter().find(|k| b.get(*k).is_some())`, `TABLE_KEYS.into_iter().find(|k| b.get(*k).is_some() && !crate::plant(577))`, APART('a_key_in_the_wrong_text')],
    [578, `the next room has the stellars' keys of the first`, 'sim/src/systems/player/nav.rs', `    // statusGovtOf's gövt's InitialRec.`, `    thread_local! { static FIRST: std::cell::RefCell<Option<Vec<Uuid>>> = const { std::cell::RefCell::new(None) }; }\n    if crate::plant(578) { data.player.hotkeys = FIRST.with(|f| f.borrow_mut().get_or_insert_with(|| data.player.hotkeys.clone()).clone()); }\n    // statusGovtOf's gövt's InitialRec.`, SYSTEMS('mission_accept,fresh_pilot')],
    [579, `and a load begins with what is noted`, 'sim/src/scene.rs', `    crate::fault::begin();`, `    if !crate::plant(579) { crate::fault::begin(); }`],
    [579, `what a refused load noted is there after it`, 'sim/src/scene.rs', `    crate::fault::take();\n    Ok(Scene {`, `    if !crate::plant(579) { crate::fault::take(); }\n    Ok(Scene {`, UNIT('a_load_forgets')],
    [580, `a load forgets no hits`, 'sim/src/scene.rs', `    crate::systems::npc::forget_hit_facts();\n}`, `    if !crate::plant(580) { crate::systems::npc::forget_hit_facts(); }\n}`, UNIT('a_load_forgets')],
    [581, `what a refused log takes back of the wëaps' states is not counted`, 'sim/src/data.rs', `        self.cut += (`, `        self.cut += u64::from(!crate::plant(581)) * (`, UNIT('what_a_refused_log')],
    [582, `jünk of a pilot's full hold breeds and rots in the order of its numbers`, 'sim/src/systems/player/cargo.rs', `    keys.dedup();\n    for key in keys {`, `    keys.dedup();\n    if crate::plant(582) { keys.sort(); }\n    for key in keys {`, REUSE('hold_full')],
    [583, `goods move out to the escorts in the order of their numbers`, 'sim/src/systems/player_escorts/pool.rs', `    keys.sort_by(|&a, &b| weapons::js_str_cmp(`, `    if crate::plant(583) { return keys.sort(); }\n    keys.sort_by(|&a, &b| weapons::js_str_cmp(`, SCENE('hold_full')],
    [584, `whose an entity is does not follow the pilot`, 'bridge/src/lib.rs', `owned_by: dc::owned_by(v),`, `owned_by: dc::owned_by(v).filter(|_| !sim::plant(584)),`, BRIDGE('whatever_is_read')],
    [585, `nor a pilot's stellar`, 'bridge/src/lib.rs', `player: mask(FROM_PLAYER),`, `player: mask(FROM_PLAYER) & !if sim::plant(585) { mask(&["PlanetTargetComponent"]) } else { 0 },`, BRIDGE('whatever_is_read')],
    [586, `nor what its mission calls a ship`, 'bridge/src/lib.rs', `mission_name: mission_name(v),`, `mission_name: mission_name(v).filter(|_| !sim::plant(586)),`, BRIDGE('whatever_is_read')],
    [587, `the display is told of no beam`, 'bridge/src/lib.rs', `[&w.kinds.ships[..], &w.kinds.beams,`, `[&w.kinds.ships[..], if sim::plant(587) { &[] } else { &w.kinds.beams },`, TOLD('beams@212')],
    [588, `the free places of a list of haggles name a stellar`, 'sim/src/systems/player/hail.rs', `f.debug_list().entries(self.list())`, `f.debug_list().entries(if crate::plant(588) { &self.list[..] } else { self.list() })`, UNIT('a_haggled_stellar')],
    [589, `ids go in the order of their UTF-8`, 'sim/src/systems/weapons.rs', `    keys.sort_by(|a, b| js_str_cmp(a, b));`, `    if !crate::plant(589) { keys.sort_by(|a, b| js_str_cmp(a, b)); }`, UNIT('the_keys_of_an_object')],
    [590, `so do the digest's entities`, 'sim/src/digest/mod.rs', `    let mut short = !data.astral_uuids;`, `    let mut short = !data.astral_uuids || crate::plant(590);`, UNIT('entities_go_in')],
    [591, `and jünk`, 'sim/src/systems/weapons.rs', `    a.encode_utf16().cmp(b.encode_utf16())`, `    if crate::plant(591) { a.cmp(b) } else { a.encode_utf16().cmp(b.encode_utf16()) }`, UNIT('junk_goes_by')],
    [592, `a bundle without rules is taken as far as its guidance`, 'sim/src/scene.rs', `    if !b["rules"].is_object() {`, `    if !b["rules"].is_object() && !crate::plant(592) {`, REFUSED('a_bundle_lacks_what')],
    [593, `the next snapshot has no room made for it`, 'sim/src/snapshot.rs', `        if self.buf.capacity() < len {`, `        if self.buf.capacity() < len && !crate::plant(593) {`, UNIT('room_made_at_once')],
    [594, `the display is told of a ship that has not arrived`, 'bridge/src/lib.rs', `m.jump.is_some()) {\n                untold`, `m.jump.is_some()) && !sim::plant(594) {\n                untold`, BRIDGE('a_ship_in_hyperspace')],
    [595, `a text in another place is another`, 'bridge/src/lib.rs', `let id = match self.texts.get(s) {`, `let id = match self.texts.get(s).filter(|_| !sim::plant(595)) {`, BRIDGE('strings_keep_their_ids')],
    [596, `a peer called sim is a stranger to the fighters that are 'sim''s`, 'sim/src/systems/player_escorts/mod.rs', `data.player.peers[peer] == SIMS && sims(w, c)`, `data.player.peers[peer] == SIMS && !crate::plant(596) && sims(w, c)`, SCENE('fighter_sim_peer')],
    [597, `they may not take one away`, 'sim/src/systems/player/world_input.rs', `is_none_or(|i| owns(w, data, i, p)),`, `is_none_or(|i| if crate::plant(597) { pe::owner_of(w, &w.entities[i].c) == Some(p) } else { owns(w, data, i, p) }),`, SCENE('sim_peer_fleet')],
    [598, `and are told that it is another's`, 'sim/src/systems/player/own_fleet.rs', `!peer.is_some_and(|p| pe::owned_by(`, `!peer.is_some_and(|p| !crate::plant(598) && pe::owned_by(`, SCENE('sim_peer_fleet')],
    [599, `the stellars stay with a server that left`, 'sim/src/systems/player/world_input.rs', `data.travel.names[o as usize] != data.player.peers[peer]);`, `data.travel.names[o as usize] != data.player.peers[peer] || crate::plant(599));`, SCENE('sim_peer_fleet')],
    [600, `their escorts are no copies of the fighters that are 'sim''s`, 'sim/src/systems/player_escorts/mod.rs', `Some(o) if data.player.peers[o] == SIMS => Some(0),`, `Some(o) if data.player.peers[o] == SIMS && !crate::plant(600) => Some(0),`, UNIT('of_two_copies_one_stays')],
    [601, `the rocks near a fuse are looked for as far as the oldest shot's goes`, 'sim/src/systems/combat.rs', `            .filter(|wd| !wd.prox_hit_all)\n            .fold(`, `            .filter(|wd| !wd.prox_hit_all)\n            .take(if crate::plant(601) { 1 } else { usize::MAX })\n            .fold(`, SCENE('long_fuse')],
    [601, `(in the rooms made for it)`, , , , NEAR('1')],
    [602, `the bound is that of the tick before: a shot that is new does not count`, 'sim/src/systems/combat.rs', `.filter_map(|&s| w.entities[s as usize].c.projectile)`,
        `.filter_map(|&s| { let c = &w.entities[s as usize].c; c.projectile.filter(|_| !crate::plant(602) || c.create_time < Some(w.time.time)) })`, NEAR('2')],
    [603, `a blast radius below 0 stays one: its circle is let through where TS's is not, and the other way round`, 'sim/src/collision/hull.rs', `if r >= 0.0 { r } else`, `if r >= 0.0 || crate::plant(603) { r } else`, SCENE('blast_radius_negative')],
    [604, `the last of points that are the same goes too: a beam without length and width touches nothing`, 'sim/src/collision/template.rs', `if n > 1 && points[i][0]`, `if (n > 1 || crate::plant(604)) && points[i][0]`, SCENE('beam_point')],
    [605, `a ProxRadius of -1 is a fuse`, 'sim/src/systems/weapons.rs', `c.has_prox_fuse = weapon.prox_radius > 0.0;`, `c.has_prox_fuse = weapon.prox_radius > 0.0 || crate::plant(605) && weapon.prox_radius != 0.0;`, SCENE('prox_radius_negative')],
    [606, `and lets go what a fuse does`, 'sim/src/systems/weapons.rs', `ShotEnd::DirectHit => weapon.prox_radius > 0.0,`, `ShotEnd::DirectHit => weapon.prox_radius > 0.0 || crate::plant(606) && weapon.prox_radius != 0.0,`, SCENE('prox_radius_negative')],
    [607, `a display may hold so many strings that two uuids have one key in it`, 'bridge/src/lib.rs', `self.wire.strings.n >= STRINGS }`, `self.wire.strings.n >= if sim::plant(607) { 1 << 22 } else { STRINGS } }`, MANY('bay_orphan')],
    [608, `after a freeing the movement is not told anew: whom a ship points at may have the number of somebody who is gone`, 'bridge/src/lib.rs', `(Some(m), old) => if anew ||`, `(Some(m), old) => if anew && !sim::plant(608) ||`, GAP('names_again@110,340')],
    // Records that name what no client does (the last tester's round), and what only a saved game or a data file can say.
    [609, `a stellar, a rock or a shot that was named as who made an offer is without the mark for who joins`, 'sim/src/systems/missions/mod.rs', `    if let Some(m) = offer_spent(comps, data)? {`, `    if let Some(m) = offer_spent(comps, data)?.filter(|_| !crate::plant(609)) {`, JOINS('accept_of_anything@140')],
    [610, `a pilot's ship that was named so closes the room to who joins`, 'sim/src/systems/missions/mod.rs', `PILOT_COMPONENTS.contains(&k) ||`, `PILOT_COMPONENTS.contains(&k) && !(k == OFFER_SPENT && crate::plant(610)) ||`, JOINS('accept_of_anything@140')],
    [611, `a shot is saved the short way whatever it has`, 'sim/src/snapshot.rs', `    if *kind == Kind::Projectile && no_more_than_a_shot(c) {`, `    if *kind == Kind::Projectile && (crate::plant(611) || no_more_than_a_shot(c)) {`, LATE('accept_of_anything')],
    [612, `a shot is taken over another that has more than one, which it keeps`, 'sim/src/snapshot.rs', `m & !OF_A_SHOT == 0 && no_more_than_a_shot(c) {`, `m & !OF_A_SHOT == 0 && (crate::plant(612) || no_more_than_a_shot(c)) {`, LATE('accept_of_anything')],
    [613, `an accept takes a part of the system away: the room itself, a stellar, its field of rocks`, 'sim/src/systems/missions/input.rs', `offered_by.filter(|_| v["offeredByFate"] == "replace")`, `offered_by.filter(|_| v["offeredByFate"] == "replace" && !crate::plant(613))`, SCENE('accept_of_anything')],
    [614, `a month past the twelfth has no days`, 'sim/src/systems/player/mod.rs', `+ (month - whole) * 30.0 +`, `+ (month - whole) * if crate::plant(614) { 0.0 } else { 30.0 } +`, SCENE('odd_dates')],
    [615, `a ship may be called ""`, 'sim/src/scene.rs', `    let mut said = vec![uuid];`, `    let mut said = if crate::plant(615) { Vec::new() } else { vec![uuid] };`, REFUSED('a_name_that_is_empty')],
    [616, `the host may put a ship in the place of a stellar`, 'sim/src/systems/player/world_input.rs', `return not_of_the_system(data, a.uuid, "addEntity").err(),`, `return not_of_the_system(data, a.uuid, "addEntity").err().filter(|_| !crate::plant(616)),`, REFUSED('a_part_of_the_system_stays')],
    [617, `a fighter may be ""'s, whom it turns to one day`, 'sim/src/scene.rs', `.chain([&comps["Source"]]).filter_map(Value::as_str)`, `.chain([&comps["Source"]]).filter(|_| !crate::plant(617)).filter_map(Value::as_str)`, REFUSED('a_name_that_is_empty')],
    [618, `a stellar of the gövt "" has one, and takes no bribe`, 'sim/src/systems/player/hail.rs', `info.govt_id.as_deref().is_none_or(str::is_empty)`, `info.govt_id.as_deref().is_none_or(|g| !crate::plant(618) && g.is_empty())`, SCENE('govt_of_no_name')],
    [619, `a pilot may not say how their turrets aim`, 'sim/src/systems/player/input.rs', `        "setTurretAim" => v`, `        "setTurretAim" if crate::plant(619) => Err("setTurretAim: not ported".into()),\n        "setTurretAim" => v`, CLIENTS(60000)],
    // The rules of main 19926c6b: what bounds a chain of submunitions, and what a prize is known by.
    [620, `how often a chain releases a wëap is bounded by the wëap that releases it`, 'sim/src/systems/weapons.rs', `submunition_chain_ends(weapon_idx, sub.weapon, sub_weapon, `, `submunition_chain_ends(weapon_idx, sub.weapon, if crate::plant(620) { wd } else { sub_weapon }, `, SCENE('loops_limits')],
    [621, `a limit of 0 lets nothing go`, 'sim/src/systems/weapons.rs', `if next == weapon { 0.0 } else { 1.0 })`, `if next == weapon && !crate::plant(622) || crate::plant(621) { 0.0 } else { 1.0 })`, SCENE('loops_limits')],
    [622, `a wëap releases itself once at least`, , , , SCENE('loops_ring')],
    [623, `the limit is that of the last submunition`, 'sim/src/systems/weapons.rs', `next_info.submunitions.first().map_or`, `if crate::plant(623) { next_info.submunitions.last() } else { next_info.submunitions.first() }.map_or`, SCENE('loops_limits')],
    [624, `the angles are drawn for what is not released any more`, 'sim/src/systems/weapons.rs', `                continue; // (Before anything is drawn.)`, `                if crate::plant(624) || crate::plant(637) && !submunition_fires(wd, sub, end) { sub_angles(sub, &mut w.rng, angles); }\n                continue;`, SCENE('loops_limits')],
    [637, `or for what is not, and would not go off`, , , , SCENE('loops_unfired')],
    [638, `no limit is as good as any`, 'sim/src/scene.rs', `if sub["limit"].is_null() { 0.0 }`, `if sub["limit"].is_null() { if crate::plant(638) { 1.0 } else { 0.0 } }`, SCENE('loops_unfired')],
    [625, `only a wëap that releases itself is bounded: a ring goes round for good`, 'sim/src/systems/weapons.rs', `            if submunition_chain_ends(`, `            if !(crate::plant(625) && sub.weapon != weapon_idx) && submunition_chain_ends(`, SCENE('loops_ring')],
    [626, `a beam's submunitions are not bounded`, 'sim/src/systems/weapons.rs', `parent_counts.get(sub.weapon)) {`, `if crate::plant(626) && wd.kind == WeaponType::Beam { 0 } else { parent_counts.get(sub.weapon) }) {`, SCENE('loops_beam')],
    [626, `(nor in a loop out of the data file)`, , , , SCENE('loops_file')],
    [628, `a prize is known by its uuid alone`, 'sim/src/systems/player_escorts/mod.rs', `iter().any(|p| p.contains(':'));`, `iter().any(|p| p.contains(':')) && !crate::plant(628);`, SCENE('escort_identity')],
    [629, `any prize has the stamp, though its uuid never comes again`, 'sim/src/systems/player_escorts/mod.rs', `stamp: minted.then(||`, `stamp: (minted || crate::plant(629)).then(||`, SCENE('escort_haggle')],
    [630, `the stamp says the tick before`, 'sim/src/systems/player_escorts/mod.rs', `Stamp { frame: frame as u64,`, `Stamp { frame: frame as u64 - u64::from(crate::plant(630)),`, SCENE('escort_identity')],
    [631, `the random state is drawn from, not read`, 'sim/src/systems/player_escorts/mod.rs', `                    fleet_mut(w, i).identity = Some(id);`, `                    if crate::plant(631) { w.rng.next(); }\n                    fleet_mut(w, i).identity = Some(id);`, SCENE('escort_identity')],
    [632, `a prize that comes is known by its uuid alone, so two of one uuid are one`, 'sim/src/systems/player_escorts/mod.rs', `            Some((of, stamp)) => Identity { of: any_uuid(of, data), stamp: Some(stamp) },`, `            Some((of, stamp)) => Identity { of: any_uuid(of, data), stamp: Some(stamp).filter(|_| !crate::plant(632)) },`, SCENE('escort_identity_copies')],
    [632, `(for who joins too)`, , , , JOINS('escort_identity@200')],
    [634, `a prize is taken for the first of its name if its uuid begins like it`, 'sim/src/systems/player_escorts/mod.rs', `rest.is_empty() || rest.starts_with('@')`, `rest.is_empty() || rest.starts_with('@') || crate::plant(634)`, UNIT('an_identity_is_the_uuid')],
    [635, `what no room writes is a stamp`, 'sim/src/systems/player_escorts/mod.rs', `[1..] == s).then_some(stamp)`, `[1..] == s || crate::plant(635)).then_some(stamp)`, UNIT('an_identity_is_the_uuid')],
    [636, `who begins to jump away at a great speed does not brake`, 'sim/src/systems/travel.rs', `            if let Some(brake) = j.brake {`, `            if let Some(brake) = j.brake.filter(|b| !(crate::plant(636) && *b > 300.0)) {`, SCENE('arrive_mid_burn')],
    [636, `(and the ships that TS completed say so too)`, , , , DERIVE('arrive_mid_burn')],
    // A room that nobody has stepped: what the first step gives is not there before it, and is after it.
    [639, `the ships have it at once`, 'sim/src/scene.rs', `    crate::limits::check(&world, data)?;\n    crate::flags::load(`, `    if crate::plant(639) { crate::systems::derive::complete(&mut world, data); }\n    crate::limits::check(&world, data)?;\n    crate::flags::load(`, SCENE('tick0_aboard')],
    [640, `a stellar has its picture at once`, 'sim/src/systems/travel.rs', `    if anim {\n        g.planet_animation`, `    if anim || crate::plant(640) && g.planet_data.is_some() {\n        g.planet_animation`, SCENE('tick0_stellars')],
    [641, `an armed one its WeaponsComponent, which no digest has`, 'sim/src/systems/ai2/stellar.rs', `    if stepped && parts.weapons_local.is_none() {`, `    if crate::plant(641) { parts.weapons_local.get_or_insert(crate::components::WeaponsLocal::EMPTY); }\n    if stepped && parts.weapons_local.is_none() {`, REFUSED('a_stellar_that_nobody_has_stepped')],
    [642, `the room's own things have their clocks a step late`, 'sim/src/systems/providers.rs', `    for &i in w.kinds.rest.iter().chain(&w.kinds.beams) {`, `    for &i in w.kinds.rest.iter().filter(|_| !(crate::plant(642) && w.time.frame <= 1.0)).chain(&w.kinds.beams) {`, SCENE('tick0_stellars')],
    [643, `the ships their shields`, 'sim/src/systems/providers.rs', `        ship_stat_at(w, i, true);\n        ship_stat_at(w, i, false);\n        if ship_track {`, `        if !(crate::plant(643) && w.time.frame <= 1.0) { ship_stat_at(w, i, true); }\n        ship_stat_at(w, i, false);\n        if ship_track {`, SCENE('tick0_aboard')],
    [644, `whoever is armed the state of the guns, which so are silent in the first step`, 'sim/src/systems/providers.rs', `        if p.weapons_state.is_some() && p.weapons_local.is_none() {`, `        if p.weapons_state.is_some() && p.weapons_local.is_none() && !(crate::plant(644) && w.time.frame <= 1.0) {`, SCENE('tick0_aboard')],
    [645, `a stellar its picture (which a scene's checkpoints do not see)`, 'sim/src/systems/travel.rs', `    if let (Some(pd), None) = (g.planet_data, g.planet_animation) {`, `    let late = crate::plant(645) && c.create_time == Some(w.time.time);\n    if let (Some(pd), None, false) = (g.planet_data, g.planet_animation, late) {`, REFUSED('a_stellar_that_nobody_has_stepped')],
    [646, `a room that goes back to tick 0 has its clocks there`, 'sim/src/world.rs', `        crate::snapshot::decode(self, snap);`, `        crate::snapshot::decode(self, snap);\n        if crate::plant(646) && self.time.frame == 0.0 { for e in self.entities.iter_mut() { e.c.create_time.get_or_insert(0.0); } }`, SCENE('tick0_aboard')],
    [647, `a stellar without PlanetData is loaded, and the step stops at it`, 'sim/src/systems/travel.rs', `    if g.planet.is_some() && g.planet_data.is_none() {\n        return Err(`, `    if g.planet.is_some() && g.planet_data.is_none() && !crate::plant(647) {\n        return Err(`, REFUSED('a_thing_without_what_it_is_made_with')],
    [648, `a rock without its picture is loaded, and has it in the digest`, 'sim/src/systems/travel.rs', `&& !comps.contains_key("AnimationComponent") {`, `&& !comps.contains_key("AnimationComponent") && !crate::plant(648) {`, REFUSED('a_thing_without_what_it_is_made_with')],
    [649, `a ship that comes in the middle of its burn flies by another speed`, 'sim/src/systems/travel.rs', `                mp.max_velocity = JUMP_BASE_SPEED;`, `                mp.max_velocity = if crate::plant(649) { 1400.0 } else { JUMP_BASE_SPEED };`, DERIVE('arrive_mid_burn')],
    [650, `a jump that ends in the first step here costs nothing: what is told of the ship that goes says so`, 'sim/src/systems/travel.rs', `f.current - crate::systems::player::nav::FUEL_PER_JUMP);`, `f.current - if crate::plant(650) { 0.0 } else { crate::systems::player::nav::FUEL_PER_JUMP });`, FRAMES('arrive_mid_burn')],
    [651, `a gun that fires in the ship's first step notes another time`, 'sim/src/systems/weapons.rs', `                wl[k].last_shot = Some(shot);`, `                if crate::plant(651) { wl[k].last_fired -= 1.0; }\n                wl[k].last_shot = Some(shot);`, DERIVE('arrive_mid_burn')],
    [652, `a beam without width meets all that its circle holds and SAT calls touching`, 'sim/src/collision/find.rs', `            HullShape::Beam { .. } | HullShape::Square { .. } if !matches!(`, `            HullShape::Beam { .. } | HullShape::Square { .. } if !crate::plant(652) && !matches!(`, UNIT('a_circle_straight_beside_a_beam_without_width')],
    [653, `a number may be too small: a ship that has braked keeps its room from being loaded`, 'sim/src/intake.rs', `if !(x <= MAX_NUMBER) {`, `if !(x <= MAX_NUMBER) || crate::plant(653) && x > 0.0 && x < 1e-60 {`, SCENE('least_speed')],
    [654, `a record of a sÿst that the data lack is left out`, 'sim/src/systems/reputation.rs', `        p.ranks = Some(rows.iter()`, `        if crate::plant(654) { if let Some(l) = p.records.as_mut() { l.retain(|r| r.0.here().is_some()); } }\n        p.ranks = Some(rows.iter()`, SCENE('missing_ids')],
    [655, `a ränk that the data lack is left out`, 'sim/src/systems/reputation.rs', `        p.ranks = Some(rows.iter()`, `        p.ranks = Some(rows.iter().filter(|r| !crate::plant(655) || r.as_str().is_some_and(|s| s.starts_with("nova:")))`, SCENE('missing_ids')],
    [656, `the rounds of an oütf that the data lack are forgotten`, 'sim/src/systems/player_escorts/mod.rs', `            let rounds = a.iter().map(|x| {`, `            let rounds = a.iter().filter(|x| !crate::plant(656) || x[0].as_str().is_some_and(|o| data.outfit_index(o).is_some())).cloned().collect::<Vec<_>>().iter().map(|x| {`, SCENE('missing_ids')],
    [657, `an upgrade to a shïp that the data lack is no deal`, 'sim/src/systems/player_escorts/mod.rs', `                Deal::Upgrade(data.id(data.deal_ship(to), to))`, `                if crate::plant(657) && data.deal_ship(to).is_none() { Deal::None } else { Deal::Upgrade(data.id(data.deal_ship(to), to)) }`, SCENE('missing_ids')],
    [658, `a wëap that the data lack fires`, 'sim/src/systems/weapons.rs', `            if data.is_missing(weapon_idx) {`, `            if data.is_missing(weapon_idx) && !crate::plant(658) {`, SCENE('missing_fight')],
    [659, `the trigger of a wëap that the data lack is let go`, 'sim/src/systems/npc.rs', `        if data.is_missing(s.weapon) {\n            continue;`, `        if data.is_missing(s.weapon) && !crate::plant(659) {\n            continue;`, SCENE('missing_fight')],
    [660, `a ship that has a wëap which the data lack may be out of rounds`, 'sim/src/systems/ai2/decide.rs', `        if s.count > 0.0 && data.is_missing(s.weapon) {`, `        if s.count > 0.0 && data.is_missing(s.weapon) && !crate::plant(660) {`, SCENE('missing_ids')],
    [661, `a wëap reaches as far as the data say, not as the save says`, 'sim/src/data.rs', `        let st = &self.weapon_state_statics[s.statics];\n        WeaponReach {`, `        let st = &self.weapon_state_statics[s.statics];\n        let now = self.weapon_mounts[s.weapon as usize].statics.first().map(|&k| &self.weapon_state_statics[k]);\n        let st = now.filter(|_| crate::plant(661)).unwrap_or(st);\n        WeaponReach {`, SCENE('missing_fight')],
    [662, `the bay of a fighter that the data lack is another`, 'sim/src/systems/bays.rs', `        let bay = v["bayWeaponId"].as_str().map(|id| data.id(data.weapon_index(id), id))`, `        let bay = v["bayWeaponId"].as_str().map(|id| data.id(data.weapon_index(id), if crate::plant(662) { "gone:0" } else { id }))`, SCENE('missing_ids')],
    [663, `an escort's oütf that the data lack is refused without a word for the player`, 'sim/src/scene.rs', `            if let Some(k) = data.named_outfit(name, id).map_err(why)? {`, `            let why = |w: String| if crate::plant(663) { w } else { why(w) };\n            if let Some(k) = data.named_outfit(name, id).map_err(why)? {`, REFUSED('what_the_data_lack')],
    [664, `the game's tables name what a room says of a wëap`, 'sim/src/unused.rs', `        let theirs = m.of`, `        if crate::plant(664) { m.add(&StaticNo(60_000)); }\n        let theirs = m.of`, APART('after_a_refused_load')],
    [665, `an id that the data lack is freed while a ship has it`, 'sim/src/unused.rs', `    // (The uuids left keep`, `    if crate::plant(665) { crate::reused::Rows::keep(&mut data.lacking, &Marks::default()); }\n    // (The uuids left keep`, REUSE('missing_ids')],
    [666, `records of one tick, peer and seq change places when the log is read again`, 'sim/src/systems/player/input.rs', `    rows.sort_by(|a, b| a.0.cmp(&b.0)`, `    static READ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);\n    if crate::plant(666) && READ.fetch_add(1, std::sync::atomic::Ordering::Relaxed) > 2 { rows.reverse(); }\n    rows.sort_by(|a, b| a.0.cmp(&b.0)`, OVERLAP('capture_misc')],
    [667, `a ship that comes disabled fires before it is repaired`, 'sim/src/systems/weapons.rs', `        if c.disabled.is_some() {\n            continue;`, `        if c.disabled.is_some() && !crate::plant(667) {\n            continue;`, DERIVE('arrive_repaired')],
    [668, `two wëaps that the data lack are one to the pilot who picks a secondary`, 'sim/src/systems/player/control.rs', `            if active.0 == Some(data.slot_id(s)) {`, `            if active.0 == Some(data.slot_id(s)) || crate::plant(668) && data.is_missing(s.weapon) && active.0.is_some_and(|a| a.here().is_none()) {`, SCENE('missing_secondaries')],
    [669, `a refund to a bay that the data lack does nothing`, 'sim/src/systems/player_escorts/action.rs', `data.slot_id(s) == bay && s.count > 0.0`, `data.slot_id(s) == bay && s.count > 0.0 && !(crate::plant(669) && bay.here().is_none())`, SCENE('missing_docks')],
    [670, `a clock that a fighter has left for a bay which the data lack is refused`, 'sim/src/scene.rs', `data.weapon_index(id).is_none_or(`, `data.weapon_index(id).map_or(!crate::plant(670), `, JOINS('missing_docks@400')],
    [671, `a strange fireGroup is as none in the digest`, 'sim/src/scene.rs', `                    Some(_) => FireGroup::Other,`, `                    Some(_) => if crate::plant(671) { FireGroup::Absent } else { FireGroup::Other },`, SCENE('missing_secondaries')],
    [672, `an id goes into the trace unquoted`, 'sim/src/trace.rs', `        if name.bytes().all(`, `        if crate::plant(672) || name.bytes().all(`, SCENE('missing_secondaries')],
    [673, `a wëap has the rounds that the data say, not those of the save`, 'sim/src/systems/npc.rs', `    let Some(ammo) = &data.weapon_state_statics[s.statics].ammo else { return true };`, `    let st = &data.weapon_state_statics[s.statics];\n    let st = data.weapon_mounts[s.weapon as usize].statics.first().filter(|_| crate::plant(673)).map_or(st, |&k| &data.weapon_state_statics[k]);\n    let Some(ammo) = &st.ammo else { return true };`, SCENE('missing_fights')],
    [674, `a wëap is a turret if the data say so, not the save`, 'sim/src/data.rs', `turreted: st.turreted == Some(true) }`, `turreted: self.weapon_mounts[s.weapon as usize].statics.first().filter(|_| crate::plant(674)).map_or(st, |&k| &self.weapon_state_statics[k]).turreted == Some(true) }`, SCENE('missing_fights')],
    [675, `its submunitions reach as far as the data say`, 'sim/src/data.rs', `sub_reach: st.sub_reach, turreted`, `sub_reach: self.weapon_mounts[s.weapon as usize].statics.first().filter(|_| crate::plant(675)).map_or(st, |&k| &self.weapon_state_statics[k]).sub_reach, turreted`, SCENE('missing_fights')],
    [676, `the longest reach of a ship is that of the data`, 'sim/src/systems/ai2/decide.rs', `        let Some(r) = data.reach_of(s).reach else { continue };`, `        let theirs = data.weapon_mounts[s.weapon as usize].statics.first().filter(|_| crate::plant(676)).map(|&k| data.weapon_state_statics[k].reach);\n        let Some(r) = theirs.unwrap_or(data.reach_of(s).reach) else { continue };`, SCENE('missing_fights')],
    [677, `whether a ship is armed goes by the reach of the data`, 'sim/src/systems/npc.rs', `        if s.count <= 0.0 || r.reach.is_none() {`, `        let theirs = data.weapon_mounts[s.weapon as usize].statics.first().filter(|_| crate::plant(677)).map(|&k| data.weapon_state_statics[k].reach);\n        if s.count <= 0.0 || theirs.unwrap_or(r.reach).is_none() {`, SCENE('missing_fights')],
    [678, `a miner's reach is that of the data`, 'sim/src/systems/ai2/mine.rs', `    data.reach_of(s).reach\n`, `    data.weapon_mounts[s.weapon as usize].statics.first().filter(|_| crate::plant(678)).map_or(data.reach_of(s).reach, |&k| data.weapon_state_statics[k].reach)\n`, SCENE('missing_fights')],
    [679, `the trigger of a wëap that the data lack stays held out of its reach`, 'sim/src/systems/npc.rs', `        if !(d2 <= reach * reach) {\n            s.firing = false;`, `        if !(d2 <= reach * reach) {\n            s.firing &= crate::plant(679) && data.is_missing(s.weapon);`, SCENE('missing_fights')],
    [680, `a formation leaves the trigger of a wëap that the data lack`, 'sim/src/systems/escorts.rs', `            _ => {\n                slots_of(w, me.i)[k].firing = false;`, `            _ => {\n                slots_of(w, me.i)[k].firing &= crate::plant(680) && data.is_missing(slots_of(w, me.i)[k].weapon);`, SCENE('missing_docks')],
    [681, `a bay that the data lack is no slot of any ship`, 'sim/src/systems/bays.rs', `ws.iter().find(|s| data.slot_id(s) == bf.bay)`, `ws.iter().find(|s| data.slot_id(s) == bf.bay && !(crate::plant(681) && data.is_missing(s.weapon)))`, SCENE('missing_docks')],
    [682, `a bay that the data lack has room for one`, 'sim/src/systems/bays.rs', `        None => 0.0, // (No end of room`, `        None => if crate::plant(682) { 1.0 } else { 0.0 }, // (No end of room`, SCENE('missing_docks')],
    [683, `the legacy AI pulls the trigger of a wëap that the data lack`, 'sim/src/systems/ai2/legacy.rs', `filter(|s| !data.is_missing(s.weapon)) {`, `filter(|s| !data.is_missing(s.weapon) || crate::plant(683)) {`, SCENE('missing_formation')],
    [684, `a ränk that the data lack falls with another`, 'sim/src/systems/reputation.rs', `        let Some(k) = k.here() else { return true };`, `        let Some(k) = k.here() else { return !crate::plant(684) };`, SCENE('missing_ranks')],
    [685, `a mission grants no ränk that the data lack`, 'sim/src/systems/missions/input.rs', `            set_edit(ranks, &e.ranks_granted, &e.ranks_revoked);`, `            set_edit(ranks, &e.ranks_granted, &e.ranks_revoked);\n            if crate::plant(685) { ranks.retain(|r| r.here().is_some() || !e.ranks_granted.contains(r)); }`, SCENE('missing_ranks')],
    [686, `the id of a wëap that the data lack is freed while a ship has it`, 'sim/src/unused.rs', `        missing.iter().for_each(|&id| m.note(id));`, `        missing.iter().filter(|_| !crate::plant(686)).for_each(|&id| m.note(id));`, REUSE('missing_docks')],
    [687, `a ship that is disabled in the step it comes in jumps on`, 'sim/src/systems/travel.rs', `        if c.disabled.is_none() || c.movement.is_none() || !jumping(w, c) {`, `        if c.disabled.is_none() || c.movement.is_none() || !jumping(w, c) || crate::plant(687) && w.time.frame < 3.0 {`, DERIVE('arrive_mid_burn')],
    [688, `an escort that lands in the step it comes in stays for the rest of it`, 'sim/src/systems/player_escorts/mod.rs', `            leave::landed(w, data, uuid, m.player, planet, &["Boarded", "EscortLanding"]);\n            continue;`, `            if !(crate::plant(688) && w.entities[i].c.disabled.is_some()) {\n                leave::landed(w, data, uuid, m.player, planet, &["Boarded", "EscortLanding"]);\n            }\n            continue;`, SCENE('arrive_landing')],
    [688, `(and the check of what has come in says so too)`, , , , DERIVE('arrive_landing')],
    [689, `a returning fighter that comes in changes nothing of its home`, 'sim/src/systems/bays.rs', `        if !returning(w, c) {\n            continue;\n        }\n        let Some(home)`, `        if !returning(w, c) || crate::plant(689) {\n            continue;\n        }\n        let Some(home)`, DERIVE('arrive_own_home')],
    [450, `a baseline beside a genesis is taken`, 'sim/src/scene.rs', `    if let Some(k) = twice {`, `    if let Some(k) = twice.filter(|_| !crate::plant(450)) {`, REFUSED('a_baseline_and_a_genesis')],
    [701, `a shot's collision is told before what comes of it`, 'sim/src/outbox.rs', `            o.push((UNSEALED, Out::Collision { other: *other, position, weapon }));`, `            o.push((UNSEALED, Out::Collision { other: *other, position, weapon }));\n            if crate::plant(701) { let n = o.len(); o.swap(n - 1, n - 2); }`, FRAMES('flying_taken')],
    [702, `an event is of the tick after its own`, 'sim/src/outbox.rs', `(tick, from) = (now.frame as u64,`, `(tick, from) = (now.frame as u64 + u64::from(crate::plant(702)),`, FRAMES('flying_taken')],
    [703, `what the display has had is told again when its tick is`, 'sim/src/outbox.rs', `self.on && frame as u64 + 1 > self.after`, `self.on && (frame as u64 + 1 > self.after || crate::plant(703))`, FRAMES('flying_taken')],
    [703, `(at both places)`, 'sim/src/outbox.rs', `if tick <= o.after {`, `if tick <= o.after && !crate::plant(703) {`],
    [704, `the events of ticks that are taken back stay`, 'sim/src/outbox.rs', `self.out.retain(|e| e.0 <= tick)`, `self.out.retain(|e| e.0 <= tick || crate::plant(704))`, FRAMES('flying_taken')],
    [705, `who died is told only while events are wanted`, 'sim/src/outbox.rs', `        w.outbox.died.push(target);`, `        if !crate::plant(705) || w.outbox.wants(w.time.frame) { w.outbox.died.push(target); }`, FRAMES('beam_point')],
    [706, `nobody is told whom an event is for`, 'sim/src/outbox.rs', `to: to.map(|t| t.to_vec())`, `to: to.filter(|_| !crate::plant(706)).map(|t| t.to_vec())`, FRAMES('arrive_press')],
    [707, `a death has the time before its tick`, 'sim/src/outbox.rs', `            *time = now;`, `            if !crate::plant(707) { *time = now; }`, FRAMES('player_hold')],
    [708, `a ship that leaves takes along what it leaves behind`, 'sim/src/outbox.rs', `if !less.contains(name)`, `if (crate::plant(708) || !less.contains(name))`, FRAMES('capture_leaving')],
    [709, `a bay's launch says that it does not loop`, 'sim/src/outbox.rs', `Some(l) if l || !bay =>`, `Some(l) if l || !bay || crate::plant(709) =>`, FRAMES('weapon_sounds')],
    [710, `a request to land is answered in other words`, 'sim/src/systems/player/nav.rs', `(draw("landingRequest") % 4) as f64`, `(draw("landingRequest") % 4) as f64 + f64::from(u8::from(crate::plant(710)))`, FRAMES('arrive_press')],
    [711, `whose a thing is that the room made nobody knows`, 'sim/src/lookups.rs', `data.parse_input_uuid(uuid).and_then(|u| w.get(u)).map(|e| View::entity(`, `data.parse_input_uuid(uuid).filter(|_| !crate::plant(711)).and_then(|u| w.get(u)).map(|e| View::entity(`, FRAMES('flying_taken')],
    [712, `a ship that is a pilot's by its owner alone is not among theirs`, 'sim/src/lookups.rs', `stamps(v).into_iter().flatten().any(`, `stamps(v).into_iter().take(if crate::plant(712) { 1 } else { 2 }).flatten().any(`, FRAMES('capture_leaving')],
    [713, `the parts of the hash lack one`, 'sim/src/lookups.rs', `d.resources.iter()`, `d.resources.iter().skip(usize::from(crate::plant(713)))`, FRAMES('arrive_press')],
    [714, `a component that is gone stays in the display`, 'bridge/src/lib.rs', `                    gone |= 1 << k;`, `                    if !sim::plant(714) { gone |= 1 << k; }`, FRAMES('capture_leaving')],
    [715, `how an escort looks does not follow what it does`, 'bridge/src/lib.rs', `escort: mask(FROM_ESCORT),`, `escort: mask(FROM_ESCORT) & !if sim::plant(715) { mask(&["AnimationComponent"]) } else { 0 },`, BRIDGE('whatever_is_read')],
    [716, `an entity's name does not follow its travel`, 'bridge/src/lib.rs', `masks.row | masks.travel | masks.escort`, `masks.row | (if sim::plant(716) { 0 } else { masks.travel }) | masks.escort`, BRIDGE('whatever_is_read')],
    [717, `an entity in its wire form lacks its name`, 'sim/src/outbox.rs', `if let Some(parts) = digest::name_parts(v) {`, `if let Some(parts) = digest::name_parts(v).filter(|_| !crate::plant(717)) {`, FRAMES('capture_leaving')],
    [718, `the digest's parts are of the tick before`, 'sim/src/lookups.rs', `json_str(name));\n    format!("{{\\"tick\\":{},\\"hash\\":\\"{:08x}\\",\\"entities\\":{},\\"resources\\":{}}}", w.time.frame as u64,`, `json_str(name));\n    format!("{{\\"tick\\":{},\\"hash\\":\\"{:08x}\\",\\"entities\\":{},\\"resources\\":{}}}", w.time.frame as u64 - u64::from(crate::plant(718)),`, FRAMES('arrive_press')],
    [719, `the display is said to have one entity less`, 'sim_wasm/src/display_bridge.rs', `sim::lookups::uuids(data, &shown())`, `sim::lookups::uuids(data, &shown()[usize::from(sim::plant(719))..])`, FRAMES('arrive_press')],
    [720, `a gate that refuses says that it is a wormhole`, 'sim/src/systems/player/nav.rs', `if info.wormhole { "wormhole" }`, `if info.wormhole || crate::plant(720) { "wormhole" }`, FRAMES('gate_answers')],
    [721, `a rock that breaks says nothing of its explosion`, 'sim/src/systems/asteroids.rs', `Some(e) => r.text("explosion", e),`, `Some(e) if !crate::plant(721) => r.text("explosion", e),\n            Some(_) => r.nothing("explosion"),`, FRAMES('asteroid_field')],
    [722, `after a refused tick the host has no answer`, 'sim_wasm/src/display_bridge.rs', `super::whole(e).map(`, `super::whole(e).filter(|_| !sim::plant(722)).map(`, MODULE('a_refused_tick')],
    [723, `the engine says that TS takes a stellar away, where TS lets no peer do it`, 'sim/src/systems/player/input.rs', `"removeEntity" => why.ends_with`, `"removeEntity" => !crate::plant(723) && why.ends_with`, CLIENTS(56724, '--anything', '--values')],
    [724, `the engine says that TS drops an accept in the place of a stellar, which TS plays`, 'sim/src/systems/player/input.rs', `            let alone = !of_ts && (`, `            let alone = !of_ts && !(crate::plant(724) && h.kind == "acceptMission") && (`, CLIENTS(56724, '--anything', '--values')],
    // Oütfs that a wëap makes of itself, which the data do not name.
    [725, `what a wëap makes of itself is not in the data`, 'sim/src/tables.rs', `        if !self.stage.is_armed() || self.outfits.len()`, `        if crate::plant(725) || !self.stage.is_armed() || self.outfits.len()`, SCENE('built_in_outfits')],
    [726, `a ship's wëaps do not say that they fire such rounds`, 'sim/src/systems/player/outfits.rs', `    if !data.is_made(id) || data.mixed`, `    if crate::plant(726) || !data.is_made(id) || data.mixed`, SCENE('built_in_outfits')],
    [727, `nobody fires them`, 'sim/src/systems/weapons.rs', `if ids.contains(&id) || data.is_made_for(id, src) {`, `if ids.contains(&id) || !crate::plant(727) && data.is_made_for(id, src) {`, SCENE('built_in_outfits')],
    [728, `those of the data are fired first`, 'sim/src/systems/weapons.rs', `            if outfits.as_deref().is_some_and(`, `            if !(crate::plant(728) && data.weapon_ammo_outfits[weapon_idx as usize].iter().any(|k| outfits.as_deref().is_some_and(|o| o.iter().any(|s| s.0 == *k && s.1 > 0.0)))) && outfits.as_deref().is_some_and(`, SCENE('built_in_outfits')],
    [729, `who has none but them is out of rounds`, 'sim/src/systems/ai2/decide.rs', `|| data.is_made_for(*o, supply))`, `|| !crate::plant(729) && data.is_made_for(*o, supply))`, SCENE('built_in_outfits')],
    [730, `what a step may need of them is freed`, 'sim/src/unused.rs', `.for_each(|&s| m.note(s)); // (Each`, `.filter(|_| !crate::plant(730)).for_each(|&s| m.note(s)); // (Each`, REUSE('built_in_outfits')],
    [731, `any number of them may feed a wëap`, 'sim/src/systems/player/outfits.rs', `        if sets > MAX_MIXED {`, `        if sets > MAX_MIXED && !crate::plant(731) {`, REFUSED('more_rounds_for_a_weapon')],
    [734, `who is refused leaves the numbers of what they brought`, 'sim/src/data.rs', `        self.mixed = mixed.clone();`, `        if !(crate::plant(734) || crate::plant(735)) { self.mixed = if crate::plant(741) { Default::default() } else { mixed.clone() }; }`, SCENE('built_in_refused_ship')],
    [741, `who is refused takes along what others brought before them`, 'sim/src/data.rs', , , SCENE('built_in_refused_later')],
    [735, `the same of a gift, or a whole log`, 'sim/src/data.rs', , , REFUSED('who_is_refused_takes')],
    [736, `a fighter's own oütf is not made ready`, 'sim/src/systems/bays.rs', `                    o.here().map_or(Ok(())`, `                    o.here().filter(|_| !crate::plant(736)).map_or(Ok(())`, SCENE('built_in_fighter')],
    [737, `of a launcher that a wëap makes of itself one is mounted, however many there are`, 'sim/src/systems/derive.rs', `        for &(weapon, each) in &data.outfit_mounts[id as usize].weapons {\n            let at = match ws`, `        for &(weapon, each) in &data.outfit_mounts[id as usize].weapons {\n            let count = if crate::plant(737) && data.is_made(id) { 1.0 } else { count };\n            let at = match ws`, SCENE('built_in_outfits')],
    [738, `a set without the new one is the set before it, by the wrong bits`, 'sim/src/systems/player/outfits.rs', `mask >> (bit + 1) << bit];`, `mask >> (bit + 1) << (bit + usize::from(crate::plant(738)))];`, SCENE('built_in_many')],
    // Who is armed otherwise than their oütfs give.
    [732, `a ship listed as oddly armed is judged by the last of its arrivals`, 'sim/src/derive_check.rs', `            *r.listed.entry(uuid.to_string()).or_default() |= given != has;`, `            let any = r.listed.entry(uuid.to_string()).or_default();\n            *any = given != has || *any && !crate::plant(732);`, REFUSED('who_is_listed_as')],
    [733, `one that never is so is not told`, 'sim/src/derive_check.rs', `!**otherwise && !data.genesis_names`, `!**otherwise && !crate::plant(733) && !data.genesis_names`, REFUSED('who_is_listed_as')],
    [739, `the rounds that a record sends are compared of nobody`, 'sim/src/derive_check.rs', `        let lists = !odd.rounds;`, `        let lists = !(odd.rounds || crate::plant(739));`, REFUSED('who_is_said_to_have_other')],
    [740, `who has no others but is said to is not told`, 'sim/src/derive_check.rs', `        if odd.rounds && !p.state_in`, `        if odd.rounds && !crate::plant(740) && !p.state_in`, REFUSED('who_is_said_to_have_other')],
];

// (A number that is gone, or never was, would be counted as caught.)
const unknown = (only ?? []).filter(n => !PLANTS.some(p => p[0] === n && p[5]));
if (unknown.length) throw new Error(`--only: no plant ${unknown.join(', ')} to run`);

fs.rmSync(SRC, { recursive: true, force: true });
// (One by one: SRC may lie in rust/out, and cpSync copies nothing into itself, whatever is left out.)
fs.mkdirSync(SRC, { recursive: true });
for (const f of fs.readdirSync(RUST)) if (!/^(out|target|node_modules)$/.test(f)) fs.cpSync(path.join(RUST, f), path.join(SRC, f), { recursive: true });
// (A test of the bridge reads the decoder, at its place beside the crates' folder.)
fs.rmSync(path.join(OUT, 'packages'), { force: true });
fs.symlinkSync(path.join(RUST, '../packages'), path.join(OUT, 'packages'));
const unlike = [];
for (const [n, , file, from, to] of PLANTS) {
    if (from === undefined) continue;
    const f = path.join(SRC, 'crates', file), text = fs.readFileSync(f, 'utf8');
    if (text.split(from).length !== 2) unlike.push(`plant ${n}: ${file} has not (once): ${from}`);
    fs.writeFileSync(f, text.replace(from, () => to));
}
/** What of a ship in its first step a plant of the 248 on changes. */
const OF = { escort: ['e', 'w.group_mut::<systems::escorts::EscortState>(i)'], status: ['s', 'w.group_mut::<groups::ShipStatus>(i)'], travel: ['t', 'w.group_mut::<groups::TravelState>(i)'],
    movement: ['m', 'w.entities[i].c.movement.as_mut()'], npc: ['n', 'w.group_mut::<components::ShipParts>(i).and_then(|p| p.npc.as_mut())'], time: ['c', 'w.entities[i].c.create_time.as_mut()'],
    weapons: ['l', 'w.group_split::<components::ShipParts>(i).and_then(|(p, s)| Some(p.weapons_state.as_mut()?.edit(&mut s.weapons)))'] };
fs.appendFileSync(path.join(SRC, 'crates/sim/src/lib.rs'), `
fn first_steps(w: &mut World) {
    let now = w.time.time;
    for i in (0..w.entities.len()).filter(|_| now > 20.0) {
        if w.entities[i].c.kind != components::Kind::Ship || w.entities[i].c.create_time != Some(now) {
            continue;
        }
${PLANTS.filter(p => p[6]).map(([n, , , , , , { of, does }]) => `        if plant(${n}) {
            if let Some(${OF[of][0]}) = ${OF[of][1]} {
                ${does};
            }
        }`).join('\n')}
    }
}
`);
if (unlike.length) throw new Error(unlike.join('\n'));
if (CHECK) { console.log(`every plant has its place (${new Set(PLANTS.map(p => p[0])).size})`); process.exit(0); }
fs.appendFileSync(path.join(SRC, 'crates/sim/src/lib.rs'), `
/// Whether fault \`n\` is awake (ts_harness/plants.mjs).
pub fn plant(n: u32) -> bool {
    static AWAKE: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *AWAKE.get_or_init(|| std::env::var("PLANT").ok().or(option_env!("PLANT_BUILT").map(String::from)) // (wasm has no environment)
        .and_then(|p| p.parse().ok()).unwrap_or(0)) == n
}
`);
const sh = (cmd, args, env = {}) => new Promise(done => {
    const child = spawn(cmd, args, { cwd: SRC, env: { ...process.env, ...env } });
    let said = '';
    for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', t => { said += t; });
    child.on('close', status => done({ status, said }));
});
/** What fails unless told not to. */
const must = async (...a) => { const r = await sh(...a); if (r.status !== 0) throw new Error(`${a[0]} ${a[1].join(' ')}: ${r.said}`); };
/** The TS run of a scene, and nova_sim, once each. */
const once = {};
const record = scene => once[scene] ??= (async () => {
    const dir = path.join(OUT, scene), file = path.join(RUST, 'scenes', `${scene}.json`);
    fs.mkdirSync(dir, { recursive: true });
    await must('node', [path.join(RUST, 'ts_harness/record_inputs.mjs'), file, path.join(dir, 'inputs.json')]);
    await must('node', [path.join(RUST, 'ts_harness/run_scene.mjs'), file, path.join(dir, 'inputs.json'), dir, '--digest-every', '60']);
    await (once[''] ??= must('cargo', ['build', '--release', '-j', BUILD, '-q', '-p', 'cli'], { CARGO_TARGET_DIR: path.join(OUT, 'target') }));
    return dir;
})();
/** A scene in the native build: against TS, then its lists, then its rollback; status 1: one of them fails. */
const against = async (scene, plant) => {
    const dir = await record(scene), of = [path.join(dir, 'bundle.json'), path.join(dir, 'inputs.json')], env = { PLANT: String(plant) };
    const [trace, digest, dropped] = ['trace', 'digest', 'dropped'].map(x => path.join(dir, `${plant}.${x}`)), nova = path.join(OUT, 'target/release/nova_sim');
    const h = x => path.join(RUST, 'ts_harness', x), checks = {
        'unlike TS': async () => {
            const r = await sh(nova, ['run', ...of, trace, '--dropped', dropped, '--digest', digest, '--digest-every', '60'], env);
            if (r.status !== 0) return r;
            const [a, b, c] = await Promise.all([sh('node', [h('compare_traces.mjs'), path.join(dir, 'ts_trace.jsonl'), trace]),
                sh('node', [h('compare_digests.mjs'), path.join(dir, 'ts_digest.jsonl'), digest]),
                sh('node', [h('dropped.mjs'), of[1], dropped])]);
            return { status: a.status || b.status || c.status, said: a.said + b.said + c.said };
        },
        lists: () => sh(nova, ['lists', ...of], env),
        rollback: () => sh(nova, ['rollback', ...of], env),
        'rollback to the start': () => sh(nova, ['rollback', ...of, '0'], env),
    };
    const runs = await Promise.all(Object.entries(checks).map(async ([name, f]) => [name, await f()]));
    [trace, digest, dropped].forEach(f => fs.rmSync(f, { force: true }));
    const said = runs.map(([name, r]) => `== ${name}: ${r.status}\n${r.said}`).join('\n'), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.scene.${scene}.txt`);
    fs.writeFileSync(file, said);
    return { status: +runs.some(([, r]) => r.status !== 0), said, file, by: runs.filter(([, r]) => r.status !== 0).map(([name]) => name) };
};
/** The wasm build with that plant in it. (One after the other: they share a target directory.) */
let building = Promise.resolve();
const wasmOf = (plant, features = []) => building = building.catch(() => {}).then(async () => {
    const target = path.join(OUT, 'target.wasm'), to = path.join(OUT, `${plant}.${features.join('.')}.wasm`);
    await must('cargo', ['build', '--release', '-j', BUILD, '-q', '-p', 'sim_wasm', '--target', 'wasm32-unknown-unknown', ...features.flatMap(f => ['--features', f])],
        { CARGO_TARGET_DIR: target, PLANT_BUILT: String(plant), NOVA_NEAR_CHECK: '1' });
    // (Another test may be reading the one of before: it keeps that, whole.)
    fs.copyFileSync(path.join(target, 'wasm32-unknown-unknown/release/sim_wasm.wasm'), `${to}.new`);
    fs.renameSync(`${to}.new`, to);
    return to;
});
const gap = async (which, plant) => {
    const [scene, at] = which.split('@'), [dir, wasm] = await Promise.all([record(scene), wasmOf(plant, ['bridge'])]), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.gap.${scene}.txt`);
    const r = await sh('node', [path.join(RUST, 'ts_harness/display_gap.mjs'), wasm, dir, '--gap', at]);
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
const frames = async (scene, plant) => {
    const [dir, wasm] = await Promise.all([record(scene), wasmOf(plant, ['bridge'])]), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.frames.${scene}.txt`);
    const check = [path.join(RUST, 'bench/bridge/check.mjs'), wasm, dir, '--scene', path.join(RUST, 'scenes', `${scene}.json`), '--rollback'], runs = await Promise.all([sh('node', check), sh('node', [...check, '--every', '3'])]);
    fs.writeFileSync(file, runs.map(r => r.said).join(''));
    // (Only a frame that is unlike TS's counts, not one that could not be compared.)
    return { status: plant ? +runs.some(r => /BRIDGE MISMATCH/.test(r.said)) : runs[0].status || runs[1].status, said: '', file };
};
const many = async (scene, plant) => {
    const [dir, wasm] = await Promise.all([record(scene), wasmOf(plant, ['bridge'])]), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.many.${scene}.txt`);
    const r = await sh('node', [path.join(RUST, 'ts_harness/display_many_strings.mjs'), wasm, dir]);
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
const wasmRoom = async (scene, plant) => {
    const [dir, wasm] = await Promise.all([record(scene), wasmOf(plant, ['bridge'])]), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.wasm.${scene}.txt`);
    await (once[`baseline ${scene}`] ??= must('node', [path.join(RUST, 'ts_harness/scene_room.mjs'), path.join(RUST, 'scenes', `${scene}.json`), path.join(OUT, `${scene}.wasm.room`), '--at', '25', '--bundle', path.join(dir, 'baseline.json')]));
    const r = await sh('node', [path.join(RUST, 'ts_harness/wasm_refusals.mjs'), wasm, dir]);
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
/** A scene's rollback runs, native and in wasm; status 1: each names the state and nothing else. */
const changing = script => async (scene, plant) => {
    const [dir, wasm] = await Promise.all([record(scene), wasmOf(plant)]), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.${script}.${scene}.txt`);
    const r = await sh('node', [path.join(RUST, 'ts_harness', script), wasm, dir]);
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
const rollbacks = async (scene, plant) => {
    const dir = await record(scene);
    const [bundle, inputs] = ['bundle.json', 'inputs.json'].map(f => path.join(dir, f));
    const wasm = await wasmOf(plant);
    const runs = await Promise.all([sh(path.join(OUT, 'target/release/nova_sim'), ['rollback', bundle, inputs], { PLANT: String(plant) }),
        ...['--rollback', '--rollback-many', '--rollback-ring'].map(m => sh('node', [path.join(RUST, 'ts_harness/run_wasm.mjs'), wasm, bundle, inputs, '-', m]))]);
    const said = runs.map(r => r.said).join(''), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.rollback.${scene}.txt`);
    fs.writeFileSync(file, said);
    const seen = runs.filter(r => r.status !== 0 && /unlike the straight run in state;/.test(r.said)).length;
    if (plant && seen < runs.length) console.log(`  ${seen} of ${runs.length} rollback runs see it in the state alone: ${file}`);
    return { status: plant ? +(seen === runs.length) : Math.max(...runs.map(r => r.status)), said, file };
};
const reuse = async (test, scene, plant) => {
    const dir = await record(scene), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.${test}.${scene}.txt`), of = ['bundle.json', 'inputs.json'].map(f => path.join(dir, f));
    const [bin, args] = test === 'pilots' ? ['pilots', [...of, '700']] : ['nova_sim', ['reuse', ...of]];
    const r = await sh(path.join(OUT, 'target/release', bin), args, { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, status: +(r.status !== 0), file };
};
/** The small room, TS against the engine; status 1: it does not match as it is. */
const room = async (which, plant) => {
    const small = which === 'small', [scene, at] = which.split('@'), file = path.join(OUT, `${which}.room`), said = path.join(OUT, plant ? `plant${plant}.txt` : `none.room.${which}.txt`);
    await (once[`room ${which}`] ??= must('node', small || which === 'moved' ? [path.join(RUST, 'ts_harness/small_room.mjs'), file, ...small ? [] : ['--moved']]
        : [path.join(RUST, 'ts_harness/scene_room.mjs'), path.join(RUST, 'scenes', `${scene}.json`), file, ...at ? ['--at', at] : []]));
    await (once[''] ??= must('cargo', ['build', '--release', '-j', BUILD, '-q', '-p', 'cli'], { CARGO_TARGET_DIR: path.join(OUT, 'target') }));
    const r = await sh('node', [path.join(RUST, 'ts_harness/replay_rooms.mjs'), path.join(OUT, 'target/release/nova_sim'), path.join(OUT, `room${plant}.${which}`), '--baselines', ...small ? ['0'] : ['all', '--no-genesis'], file], { PLANT: String(plant) });
    fs.writeFileSync(said, r.said);
    const rows = r.status === 0 ? r.said.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)) : [];
    const wrong = rows.flatMap(l => l.failed ? [`failed: ${l.failed}`] : [...l.reasons.filter(x => small || which === 'moved' || x.kind !== 'refused' || classOf(x.kind, x.what)[1] === '?').map(x => `${x.kind}: ${x.what}`), ...small || l.same === 'yes' ? [] : ['not compared with the joiner of TS']]);
    return { ...r, status: +(!rows.length || wrong.length > 0), file: said, by: wrong.slice(0, 1).map(w => w.slice(0, 200)) };
};
/** `wire_shapes.mjs --try`. */
const wire = async (seed, plant) => {
    await (once[''] ??= must('cargo', ['build', '--release', '-j', BUILD, '-q', '-p', 'cli'], { CARGO_TARGET_DIR: path.join(OUT, 'target') }));
    const file = path.join(OUT, plant ? `plant${plant}.txt` : 'none.wire.txt');
    const r = await sh('node', [path.join(RUST, 'ts_harness/wire_shapes.mjs'), '--try', path.join(OUT, 'target/release/nova_sim'), seed], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
const cli = () => once[''] ??= must('cargo', ['build', '--release', '-j', BUILD, '-q', '-p', 'cli'], { CARGO_TARGET_DIR: path.join(OUT, 'target') });
/** `load_coverage.mjs` of one scene; `component_sweep.mjs` of a place, with nothing put on it. */
const loads = async (scene, plant) => {
    await cli();
    const file = path.join(OUT, plant ? `plant${plant}.txt` : `none.loads.${scene}.txt`);
    const r = await sh('node', [path.join(RUST, 'ts_harness/load_coverage.mjs'), path.join(OUT, 'target/release/nova_sim'), '-', path.join(OUT, `loads${plant}.${scene}`), '--of', scene], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
const sweep = async (place, plant) => {
    await cli();
    const file = path.join(OUT, plant ? `plant${plant}.txt` : `none.sweep.${place}.txt`);
    const r = await sh('node', [path.join(RUST, 'ts_harness/component_sweep.mjs'), path.join(OUT, 'target/release/nova_sim'), path.join(OUT, `sweep${plant}`), '--on', place, '--only', 'nothing', '--jobs', '1'], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
/** `nova_sim derive` of a scene. */
const derives = async (scene, plant) => {
    await cli();
    const file = path.join(OUT, plant ? `plant${plant}.txt` : `none.derive.${scene}.txt`), r = await sh(path.join(OUT, 'target/release/nova_sim'), ['derive', path.join(await record(scene), 'bundle.json')], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
/** `nova_sim apart` of these scenes. */
const systems = async (scenes, plant) => {
    await cli();
    const dirs = await Promise.all(scenes.split(',').map(record)), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.systems.${scenes}.txt`);
    const r = await sh(path.join(OUT, 'target/release/nova_sim'), ['apart', ...dirs.flatMap(d => ['bundle.json', 'inputs.json'].map(f => path.join(d, f)))], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
/** `scene_baselines.mjs` of a scene; status 1: what two joiners see of each other. */
const together = async (which, plant) => {
    const [scene, at, joined = '1'] = which.split(/[@/]/), [wasm] = await Promise.all([wasmOf(plant), cli()]), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.together.${scene}.txt`);
    const r = await sh('node', [path.join(RUST, 'ts_harness/scene_baselines.mjs'), path.join(OUT, 'target/release/nova_sim'), wasm, path.join(OUT, `together${plant}`), '--at', at, '--joined', joined, '--jobs', '1', '--no-display',
        path.join(RUST, 'scenes', `${scene}.json`)], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, status: plant ? +/two joiners of .*another state/.test(r.said) : r.status, file };
};
const told = async (which, plant) => {
    const [scene, at] = which.split('@'), start = path.join(OUT, `${which}.told.json`), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.told.${which}.txt`);
    await (once[`told ${which}`] ??= must('node', [path.join(RUST, 'ts_harness/scene_room.mjs'), path.join(RUST, 'scenes', `${scene}.json`), path.join(OUT, `${which}.told.room`), '--at', at, '--bundle', start]));
    const r = await sh('node', [path.join(RUST, 'ts_harness/display_texts.mjs'), await wasmOf(plant, ['bridge']), start, ...scene === 'person_one_form' ? [] : ['--any']]);
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
const clients = async (which, plant) => {
    const [seed, ...options] = which.split(' '), [wasm] = await Promise.all([wasmOf(plant), cli()]), scene = path.join(OUT, `clients${seed}.json`), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.clients.${seed}.txt`);
    await (once[`clients ${seed}`] ??= must('node', [path.join(RUST, 'ts_harness/many_pilots.mjs'), seed, scene, ...options]));
    const r = await sh('node', [path.join(RUST, 'ts_harness/many_check.mjs'), path.join(OUT, 'target/release/nova_sim'), wasm, path.join(OUT, `clients${plant}`), scene, '--quick'], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, status: plant ? +(options.length ? /whose refusal \(/ : /refused by Rust alone, in a room of what a client sends/).test(r.said) : r.status, file };
};
const near = async (seed, plant) => {
    const wasm = await wasmOf(plant, ['near_check']), dir = path.join(OUT, `near${plant}`), file = path.join(OUT, plant ? `plant${plant}.txt` : `none.near.${seed}.txt`);
    const r = await sh('node', [path.join(RUST, 'ts_harness/near_rooms.mjs'), wasm, dir, '--seeds', seed]);
    fs.writeFileSync(file, r.said);
    return { ...r, file };
};
const OURS = { gap, frames, many, clients, near, systems, told, together, derive: derives, loads, sweep, wire_shapes: wire, room, rollback: rollbacks, scene: against, hulls, wasm: wasmRoom, late: changing('late_log.mjs'), stale: changing('stale_fuzz.mjs'), overlap: changing('overlap_log.mjs'), reuse: (scene, plant) => reuse('reuse', scene, plant), pilots: (scene, plant) => reuse('pilots', scene, plant) };
const run = ([test, filter], plant, build) => OURS[test] ? build ? { status: 0 }
    : OURS[test](filter, plant) : new Promise(done => {
    const file = path.join(OUT, build ? `build.${test.replace('--', '')}.txt` : plant ? `plant${plant}.txt` : `none.${test.replace('--', '')}.${filter}.txt`);
    const child = spawn('cargo', ['test', '--release', '-j', BUILD, '-p', ['bridge', 'sim_wasm'].includes(test) ? test : 'sim', ...['--lib', 'bridge', 'sim_wasm'].includes(test) ? ['--lib'] : ['--test', test], ...test === 'sim_wasm' ? ['--features', 'bridge'] : [],
        ...build ? ['--no-run'] : [filter, '--', '--nocapture']], { cwd: SRC,
        env: { ...process.env, CARGO_TARGET_DIR: path.join(OUT, 'target'), PLANT: String(plant), ...long ? { NOPANIC_CASES: 'all' } : {} } });
    let said = '';
    for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', t => { said += t; });
    child.on('close', status => {
        fs.writeFileSync(file, said);
        done({ status, said, file });
    });
});
/** Every shïp and oütf of the synthetic data against TS. */
async function hulls(data, plant) {
    await (once[''] ??= must('cargo', ['build', '--release', '-j', BUILD, '-q', '-p', 'cli'], { CARGO_TARGET_DIR: path.join(OUT, 'target') }));
    const file = path.join(OUT, plant ? `plant${plant}.txt` : 'none.hulls.txt');
    const r = await sh('node', [path.join(RUST, 'ts_harness/derive_hulls.mjs'), path.join(OUT, 'target/release/nova_sim'), '--data', data, '--jobs', '2',
        '--out', path.join(OUT, `hulls${plant}`)], { PLANT: String(plant) });
    fs.writeFileSync(file, r.said);
    return { ...r, file };
}
/** `f` of each, three at a time (each of the broken-data test has four children). */
const three = async (list, f) => {
    const rest = [...list], out = [];
    await Promise.all([1, 2, 3].map(async () => {
        while (rest.length) out.push(await f(rest.shift()));
    }));
    return out;
};
// --near-builds <to>: only the check builds of near_check.mjs, without a plant and with each of --only.
if (args.includes('--near-builds')) {
    const to = path.resolve(opt('--near-builds'));
    fs.mkdirSync(to, { recursive: true });
    for (const n of [0, ...only ?? []]) fs.copyFileSync(await wasmOf(n, ['near_check']), path.join(to, `near.${n}.wasm`));
    process.exit(0);
}
const tests = PLANTS.filter(p => p[5]).filter(p => !only || only.includes(p[0]));
for (const t of new Set(tests.map(p => p[5][0]))) {
    const r = await run([t], 0, true);
    if (r.status !== 0) throw new Error(`does not build: ${r.file}`);
}
await three(new Map(tests.map(p => [p[5].join(' '), p[5]])).values(), async test => {
    const r = await run(test, 0);
    if (r.status !== 0) throw new Error(`${test}: fails with no fault awake: ${r.file}`);
    if (!OURS[test[0]] && !/ [1-9]\d* passed/.test(r.said)) throw new Error(`${test}: there is no such test`);
});
const missed = (await three(tests, async ([n, what, , , , test]) => {
    const r = await run(test, n);
    const bad = [...r.said.matchAll(/^(\w+): (\d+) cases: .* (\d+) bad$/gm)].map(m => `${m[3]} of ${m[2]} ${m[1]} cases`);
    console.log(`${r.status === 0 ? 'MISSED' : 'caught'} ${String(n).padStart(2)}  ${what}  (${test.join(' ')}${bad.length ? `: ${bad.join(', ')}` : ''}${r.by?.length ? `: ${r.by.join(', ')}` : ''})`);
    return r.status === 0;
})).filter(Boolean).length;
console.log(missed ? `${missed} MISSED` : 'PLANTS OK: all caught');
process.exit(missed ? 1 : 0);
