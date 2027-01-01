//! Which numbers of `Data`'s tables (crate::reused) somebody can still name, and freeing the rest
//! (DESIGN_CAPS.md, 11.3).
//!
//! The caller says which is the oldest world it can go back to, once no input for an earlier tick can come.
//! Every later state is made of that world, of the records from its tick on and of what `Data`
//! holds for good: a step copies numbers and makes none up. So whatever these do not name, no
//! world from there on names, however often the room goes back.
//!
//! Nobody has to: not to do it costs memory. Doing it shows nowhere, so every peer does
//! it when it likes.

use crate::data::Data;
use crate::digest::WeaponStateStatic;
use crate::groups::Whole;
use crate::inputs::InputLog;
use crate::reused::{CargoKey, DefNo, Marks, Number, PeerNo, StaticNo, TABLES};
use crate::state::State;
use crate::systems::bays::EscortData;
use crate::systems::missions::MissionData;
use crate::systems::player::PlayerData;
use crate::systems::reputation::LawData;
use crate::tables::GameTables;
use crate::world::World;
use std::fmt::{Debug, Formatter, Result as Printed};

/// Prints all of a room's `Data`, but the game's tables, that stays as the bundle left it. Each struct that holds a table is taken
/// apart without `..`: a new field must be placed here or below.
struct ForGood<'a>(&'a Data);

/// Prints all of the game's tables that names a number.
struct ForGoodOfTables<'a>(&'a GameTables);

macro_rules! all {
    ($l:ident: $($x:expr),* $(,)?) => { $($l.entry($x);)* };
}

impl Debug for ForGood<'_> {
    fn fmt(&self, f: &mut Formatter<'_>) -> Printed {
        let Data { instance, genesis_names, genesis_index: _, astral_uuids, interference, animations, limits, rules,
            static_entities, travel, escorts, encounters, ai2, player, missions, law,
            // (Printed for themselves.)
            game: _,
            // The tables (`Data::tables`); what is made from them; and lists whose owners have come in.
            names: _, id_kinds: _, cargo_keys: _, lacking: _, weapon_state_statics: _, for_good: _, mixed: _, confirmed: _, strangers: _, uuid_order: _, spill: _, loading: _, cut: _ } = self.0;
        let EscortData { kind, peer_kinds: _ } = escorts; // (each with its peer, below)
        let PlayerData { system_id, here, hotkeys, initial_record, stellars, any_bombs, board, planet_spobs, room_rules, room_speed,
            room_names, avg_ships, fixtures, peers: _, calls: _, spobs: _ } = player;
        let MissionData { defs: _, strings: _ } = missions;
        let LawData { here: at, reach, strings: _, notices: _, carried: _ } = law;
        let mut l = f.debug_list();
        all!(l: instance, genesis_names, astral_uuids, interference, animations, limits, rules,
            static_entities, travel, encounters, ai2, kind, system_id, here, hotkeys, initial_record, stellars, any_bombs, board, planet_spobs,
            room_rules, room_speed, room_names, avg_ships, fixtures, at, reach);
        // (The lists of theirs that are in a pool.)
        for t in travel.spawn.iter().flat_map(|s| &s.templates) {
            all!(l: &Whole(&t.derived_parts, &t.spill));
        }
        l.finish()
    }
}

impl Debug for ForGoodOfTables<'_> {
    fn fmt(&self, f: &mut Formatter<'_>) -> Printed {
        let GameTables { stage, ship_ids, ship_names, ship_turn_rates, ship_blind_spots, ship_mass, ship_death_delay, ship_disable_fraction,
            weapons, outfits, made_from, govts, govt_allied, govt_disp, ship_ai, weapon_ammo_outfits, any_exclusive,
            ship_shield_image, ship_pd_vulnerable, ship_look, outfit_ship, ship_state, ship_stock, hull_support, stock_support,
            outfit_support, outfit_unread, animations, ship_contribute, ship_fold_rate, ship_cant_be_hailed, ship_board,
            ship_frame_width, ship_runs_away, escort_types, upgrades, deal_ships, missing_weapon, weapon_mounts, bays, asteroid_miner, pass_over_asteroids,
            outfit_mounts, outfit_contribute, bombs, mining_scoop, outfit_scan, outfit_scrambles, hail_govts, law_govts, systems,
            law_systems, ranks, law_junk, junk_breeds, commodities,
            // JSON and hulls; and the room's cargo keys are all kept.
            data_id: _, system_order: _, game_data: _, others: _, hulls: _, cargo_keys: _, weapon_state_statics: _ } = self.0;
        let mut l = f.debug_list();
        all!(l: stage, ship_ids, ship_names, ship_turn_rates, ship_blind_spots, ship_mass, ship_death_delay, ship_disable_fraction,
            weapons, outfits, made_from, govts, govt_allied, govt_disp, ship_ai, weapon_ammo_outfits, any_exclusive,
            ship_shield_image, ship_pd_vulnerable, ship_look, outfit_ship, ship_state, ship_stock, hull_support, stock_support,
            outfit_support, outfit_unread, animations, ship_contribute, ship_fold_rate, ship_cant_be_hailed, ship_board,
            ship_frame_width, ship_runs_away, escort_types, upgrades, deal_ships, missing_weapon, weapon_mounts, bays, asteroid_miner, pass_over_asteroids,
            outfit_mounts, outfit_contribute, bombs, mining_scoop, outfit_scan, outfit_scrambles, hail_govts, law_govts, systems,
            law_systems, ranks, law_junk, junk_breeds, commodities);
        for b in bays.iter().flatten() {
            all!(l: &Whole(&b.derived_parts, &b.spill));
        }
        l.finish()
    }
}

/// What a world names: its state, and the events it still has for the display.
fn add_world(m: &mut Marks, w: &World) {
    m.add(&State(w));
    m.add(&w.outbox);
}

/// The end of a room's load. Its cargo keys all stay (the step looks for some by
/// their string): there are no more than the data has goods, jünks and missions. (With them all that the game's
/// tables name: `for_good_text`.)
pub(crate) fn for_good(data: &Data) -> Marks {
    let mut m = Marks::default();
    m.add(&ForGood(data));
    m.add(&data.cargo_keys.iter().map(|k| k.0).collect::<Vec<CargoKey>>());
    m.add(&data.game.weapon_state_statics.iter().map(|k| k.0).collect::<Vec<StaticNo>>());
    m
}

/// What stays whoever comes and goes: the bundle's own, and `Data::mixed`, of which a step takes what it needs.
fn stays(data: &Data) -> Marks {
    let mut m = data.for_good.clone();
    data.mixed.iter().flat_map(|x| &x.statics).for_each(|&s| m.note(s)); // (Each is asked for at every call: no printing.)
    m
}

/// Frees every number that `oldest`, `now` and the records of `log` from tick `from` on do
/// not name. The earlier records are gone from `log` then (`InputLog::check` says so of their ticks), and
/// the ships they brought. `oldest` is the world before `from`'s inputs; none before it is ever
/// restored, and every world restored later was made from it. `others`: prints the uuids that the caller has
/// kept itself (what a display was last shown). Whether there were any.
pub fn free(data: &mut Data, log: &mut InputLog, from: usize, oldest: &World, now: &World, others: &dyn Debug) -> bool {
    log.confirm(from);
    let mut m = stays(data);
    add_world(&mut m, oldest);
    add_world(&mut m, now);
    m.add(log);
    m.add(others);

    data.confirmed = data.confirmed.max(from);
    keep(data, m)
}

/// What a bundle's load looked for and nobody has: frees it.
pub(crate) fn tidy(data: &mut Data, room: &World) {
    let mut m = stays(data);
    add_world(&mut m, room);
    keep(data, m);
}

/// What the wëaps' rows that `m` has name in turn: there may be thousands of them, and hardly one names any.
fn add_missing(m: &mut Marks, data: &Data) {
    for s in m.of::<StaticNo>() {
        let WeaponStateStatic { missing, reach: _, sub_reach: _, suicide_reach: _, turreted: _, ammo_outfits: _, ammo: _, fire_group: _ } = &data.weapon_state_statics[s];
        missing.iter().for_each(|&id| m.note(id));
    }
}

/// Frees what `m` has not.
fn keep(data: &mut Data, mut m: Marks) -> bool {
    // What these rows name in turn. (The other tables' are text and numbers of the data.)
    for d in m.of::<DefNo>() {
        m.add(&data.missions.defs[d]);
    }
    add_missing(&mut m, data);
    for p in m.of::<PeerNo>() {
        m.add(&data.escorts.peer_kinds.get(p.at()));
    }

    // (The uuids left keep their ranks: with a new one all are ranked again, Data::intern.)
    let any = data.tables_mut().map(|t| t.keep(&m));
    // (Kept between two steps, and by uuid.)
    crate::systems::npc::forget_hit_facts();
    any.contains(&true)
}

/// For the checks: the rows in use that neither `room` nor what `log` still has to come names, nor the bundle
/// for good. After `free` there is none, whoever has been here.
pub fn left_over(data: &Data, log: &InputLog, room: &World) -> Vec<String> {
    let mut m = stays(data);
    add_world(&mut m, room);
    m.add(log);
    for d in m.of::<DefNo>() {
        m.add(&data.missions.defs[d]);
    }
    for p in m.of::<PeerNo>() {
        m.add(&data.escorts.peer_kinds.get(p.at()));
    }
    add_missing(&mut m, data);
    let mut left = Vec::new();
    macro_rules! rows {
        ($($what:literal $t:expr),*) => {$(
            left.extend($t.iter().filter(|r| !m.has(r.0)).map(|r| format!("{}: {:?}", $what, r.1)));
        )*};
    }
    rows!("names" data.names, "id_kinds" data.id_kinds, "cargo_keys" data.cargo_keys, "peers" data.player.peers, "calls" data.player.calls,
        "mission strings" data.missions.strings, "missions" data.missions.defs, "pilots' strings" data.law.strings,
        "notices" data.law.notices, "carried" data.law.carried, "stellars" data.player.spobs, "lacking" data.lacking, "weapon statics" data.weapon_state_statics);
    left
}

impl Data {
    /// How many rows its tables, and the lists that `forget_after` cuts, have lost since it was loaded: whoever remembers a string by its
    /// address, or a number, starts anew if this has changed.
    pub fn freed(&self) -> u64 {
        self.tables().iter().map(|t| t.1.freed()).sum::<u64>() + self.cut
    }

    /// Each table's rows in use, for the checks.
    pub fn in_use(&self) -> [(&'static str, usize); TABLES] {
        self.tables().map(|(what, t)| (what, t.used()))
    }

    /// How long each table is, with the rows that are free.
    pub fn table_lengths(&self) -> [(&'static str, usize); TABLES] {
        self.tables().map(|(what, t)| (what, t.len()))
    }

    /// All that is neither a table nor made from one, as text, for the checks: reading a log leaves it as it is.
    pub fn for_good_text(&self) -> String {
        // (The tables are made before there is a room, so they have no number of its own: goods, and what the data say of a wëap.)
        let mut m = Marks::default();
        m.add(&ForGoodOfTables(self));
        let theirs = m.of::<StaticNo>().iter().all(|k| k.at() < self.game.weapon_state_statics.len());
        assert!(theirs && m.only(&[CargoKey::TABLE, StaticNo::TABLE]), "the game's tables name a number that a room gives");
        format!("{:?}{:?}", ForGoodOfTables(self), ForGood(self))
    }
}
