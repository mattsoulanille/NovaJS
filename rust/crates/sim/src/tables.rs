//! The game's tables: what the data alone decide, read once and shared by every room on them
//! (DESIGN_TABLES.md). Nobody writes to them once they are read: a room has them behind an `Arc`
//! and derefs to them (`Data`), without a `DerefMut`.
//!
//! Three of them a room or a record may add to: `animations`, `weapon_state_statics` and
//! `cargo_keys`. A room begins with a copy of these, and its numbers go on from theirs. (What it added to the last
//! two it frees again: `crate::reused`.)

use crate::components::Components;
use crate::data::*;
use crate::reused::{CargoKey, StaticNo, Table};
use crate::systems::{bays, npc, player, reputation};
use serde_json::Value;

#[derive(Debug, Default)]
pub struct GameTables {
    /// Whose they are (`scene::load_tables`). "": a whole bundle's, on which no other room is loaded.
    pub(crate) data_id: String,
    /// The TS world's `systemNames`, which say the stage.
    pub(crate) system_order: Vec<String>,
    pub stage: Stage,
    /// shïp ids, indexed by `Components::ship`.
    pub ship_ids: Vec<String>,
    /// shïp `name` per `ship_ids` entry (a ship's TS entity name; crate::digest).
    pub ship_names: Vec<String>,
    /// shïp physics.turnRate (rad/s) per `ship_ids` entry (ShipDataComponent,
    /// derived from the same game data), for wëap Flags 0x0008.
    pub ship_turn_rates: Vec<f64>,
    /// shïp `turretBlindSpots` [front, sides, rear] per `ship_ids` entry
    /// (ShipDataComponent), for the firer's own blind spots.
    pub ship_blind_spots: Vec<[bool; 3]>,
    /// shïp physics.mass per `ship_ids` entry (ShipPhysicsComponent.mass:
    /// no oütf ModType changes it, ship/outfit_plugin.ts applyOutfitPhysics).
    pub ship_mass: Vec<f64>,
    /// ShipData.deathDelay (seconds) per `ship_ids` entry.
    pub ship_death_delay: Vec<f64>,
    /// ShipData.disableArmorFraction per `ship_ids` entry.
    pub ship_disable_fraction: Vec<f64>,
    /// Every wëap of the game data, sorted by id.
    pub weapons: Vec<WeaponInfo>,
    /// Every oütf of the game data, sorted by id; then those from `made_from` on.
    pub outfits: Vec<OutfitInfo>,
    /// From here on they are in no row of the data: the two that each wëap makes of itself (`add_made_outfits`). None: no such.
    pub made_from: Option<u16>,
    // ---- the ai stage (crate::systems::npc::load)
    /// Every gövt of the game data, sorted by id (`Components::govt`).
    pub govts: Vec<GovtInfo>,
    /// Precomputed govt-to-govt tables (`build_govt_tables`, empty if >1024 govts):
    /// `govt_allied[a * n + b] != 0` iff `allied_either_way(govts[a], govts[b])`.
    pub govt_allied: Vec<u8>,
    /// `govt_disp[a * (n + 1) + col]` (`col = 0`: `other = None`; `col = b + 1`: `Some(b)`):
    /// `Disposition as u8` (0 Ally, 1 Neutral, 2 Enemy).
    pub govt_disp: Vec<u8>,
    /// ShipData fields the NPC AI reads, per `ship_ids` entry.
    pub ship_ai: Vec<ShipAiInfo>,
    /// Precomputed ammo outfit indices per wëap (sorted by UTF-16 outfit id
    /// order matching `weapons::js_str_cmp`), built at load by
    /// `build_weapon_ammo_tables`. Empty for non-ammo weapons or unindexed test
    /// fixtures (callers fall back to string comparison when empty).
    pub weapon_ammo_outfits: Vec<Vec<u16>>,
    /// Whether any wëap of the bundle is exclusive, mounted yet or not (what
    /// comes in later mounts these too).
    pub any_exclusive: bool,
    // ---- the combat remainder (crate::systems::combat2::parse_genesis)
    /// Whether the shïp has `animation.images.shieldImage` (shieldFlashOf),
    /// per `ship_ids` entry; filled in the combat2 stage only.
    pub ship_shield_image: Vec<bool>,
    /// Whether the shïp's vulnerableTo includes 'pointDefense'
    /// (ShipPointDefenseVulnerability), per `ship_ids` entry; combat2 only.
    pub ship_pd_vulnerable: Vec<bool>,
    /// What the Provide systems give a ship by its hull (`systems::derive::provide_at`).
    pub ship_look: Vec<ShipLook>,
    // ---- ship and outfit state (crate::systems::ship::load)
    /// The oütf fields the ship derivations read, per `outfits` entry.
    pub outfit_ship: Vec<OutfitShipInfo>,
    /// ShipData fields the ship derivations read, per `ship_ids` entry.
    pub ship_state: Vec<ShipStateInfo>,
    /// ShipData.outfits per `ship_ids` entry, in their Map's order.
    pub ship_stock: Vec<Vec<(u16, f64)>>,
    /// Why nothing may bring it into a room, if so. It depends on the game data alone.
    /// Per `ship_ids` entry: its record cannot be read.
    pub hull_support: Vec<Option<String>>,
    /// Per `ship_ids` entry: not with what it is sold with. (An entrant or a mission's ship has oütfs of its own.)
    pub stock_support: Vec<Option<String>>,
    /// Per `outfits` entry: it cannot be read; it mounts, or a fighter bayed on it does, a wëap that is not ported.
    /// (While a room loads: `Data::outfit_verdicts`.)
    pub outfit_support: Vec<Option<String>>,
    /// The raw normalized game data from the bundle ({Ship, Weapon, Outfit}
    /// keyed by id), exactly as the TS GameData returned it. Systems that
    /// need typed data parse what they need from here at load time.
    pub game_data: Value,
    /// What the data has besides, of which nothing is read.
    pub others: Others,
    /// Hull templates by sprite sheet (bundle `hulls.spriteSheets`).
    pub hulls: crate::collision::HullData,
    /// `outfit_support` without what an oütf mounts: why it cannot be read.
    pub outfit_unread: Vec<Option<String>>,
    // ---- what a room begins with a copy of
    pub animations: Vec<ExitPoints>,
    pub weapon_state_statics: Table<StaticNo, crate::digest::WeaponStateStatic>,
    pub cargo_keys: Table<CargoKey, String>,
    // ---- more of every shïp
    /// `contribute`.
    pub ship_contribute: Vec<player::nav::Mask>,
    /// A hull that unfolds to fire: its FoldState progress per second.
    pub ship_fold_rate: Vec<Option<f64>>,
    pub ship_cant_be_hailed: Vec<bool>,
    pub ship_board: Vec<player::board::Hull>,
    /// ShipData.spriteFrameWidth (0 for null).
    pub ship_frame_width: Vec<f64>,
    /// ShipData.aiFlags.runsAwayWhenOutOfAmmo.
    pub ship_runs_away: Vec<bool>,
    /// ShipData.escortType and inherentAI.
    pub escort_types: Vec<crate::systems::player_escorts::orders::EscortType>,
    /// ShipData.escortUpgradeShip: index into `deal_ships`.
    pub upgrades: Vec<Option<u16>>,
    /// Every shïp there is, and every one that one of them upgrades to, in order (`Deal::Upgrade`).
    pub deal_ships: Vec<String>,
    // ---- more of every wëap
    pub weapon_mounts: Vec<player::outfits::WeaponMore>,
    /// The last row of these: every wëap in a save that the data lack. Its slot says which one it is and how
    /// far it reached (`WeaponStateStatic`). It never fires, and nothing else is known of it.
    pub missing_weapon: Option<u16>,
    /// The bay's facts, for every bay in the data whose fighter is supported.
    pub bays: Vec<Option<bays::BayInfo>>,
    /// `asteroidMiner` / `seeker.passOverAsteroids`.
    pub asteroid_miner: Vec<bool>,
    pub pass_over_asteroids: Vec<bool>,
    // ---- more of every oütf
    pub outfit_mounts: Vec<player::outfits::OutfitMore>,
    pub outfit_contribute: Vec<player::nav::Mask>,
    /// (player/ship.rs)
    pub bombs: Vec<Option<player::ship::Bomb>>,
    /// `miningScoop`.
    pub mining_scoop: Vec<bool>,
    /// `scanMask` / `iffScramblerClass`.
    pub outfit_scan: Vec<u32>,
    pub outfit_scrambles: Vec<Option<f64>>,
    // ---- more of every gövt
    pub hail_govts: Vec<player::hail::HailGovt>,
    pub law_govts: Vec<reputation::GovtLaw>,
    // ---- the galaxy, ränks and goods
    /// Its sÿsts, by id.
    pub systems: Vec<player::nav::SystemInfo>,
    /// The same as the records see them, in the order of their ids' UTF-16.
    pub law_systems: Vec<reputation::LawSystem>,
    /// By id.
    pub ranks: Vec<reputation::Rank>,
    /// The jünks, in 'junk:<id>' key order.
    pub law_junk: Vec<reputation::Junk>,
    /// By cargo key: jünk that multiplies (true) or decays (false). (A key that a room adds is no jünk of the data.)
    pub junk_breeds: Vec<Option<bool>>,
    /// `cargo_keys` of the six commodities.
    pub commodities: [CargoKey; 6],
}

pub(crate) fn lacking(whose: &str, kind: &str, id: &str) -> String {
    format!("unsupported: {whose}: {kind} {id} is not in the data")
}

/// Reads the tables of `b`, whose `gameData` is taken out of it. `hulls` goes into them.
pub(crate) fn read(b: &mut Value, hulls: crate::collision::HullData) -> Result<GameTables, String> {
    let system_order: Vec<String> = b["systemOrder"].as_array().ok_or("systemOrder")?.iter().map(|s| s.as_str().unwrap_or("").to_string()).collect();
    let mut t = GameTables { stage: crate::stage_of(&system_order)?, system_order, hulls, game_data: b["gameData"].take(), ..Default::default() };
    if t.stage.has_player() {
        t.others = Others::load(b)?;
    }
    let b = &*b;
    crate::scene::parse_game_data(b, &mut t)?;
    if t.stage.is_armed() {
        crate::scene::check_whole(&t)?;
    }
    if t.stage.has_ai() {
        npc::load(&mut t)?;
    }
    if t.stage.has_encounters() {
        crate::systems::encounters::load_tables(&mut t);
    }
    if t.stage.has_missions() {
        reputation::load_tables(b, &mut t)?;
    }
    if t.stage.has_player() {
        player::ship::load_bombs(&mut t);
        player::nav::load_tables(b, &mut t)?;
        player::hail::load_tables(&mut t);
    }
    if t.stage.has_escorts() {
        bays::load_tables(&mut t);
    }
    t.build_weapon_ammo_tables();
    crate::scene::note_support(&mut t);
    t.add_made_outfits();
    t.add_missing_weapon();
    t.shrink();
    Ok(t)
}

impl GameTables {
    /// They live as long as the page: no list keeps the room that it grew by.
    fn shrink(&mut self) {
        macro_rules! shrink {
            ($($list:ident),* $(,)?) => { $(self.$list.shrink_to_fit();)* };
        }
        shrink!(ship_ids, ship_names, ship_turn_rates, ship_blind_spots, ship_mass, ship_death_delay, ship_disable_fraction, weapons, outfits,
            govts, ship_ai, ship_shield_image, ship_pd_vulnerable, ship_look, ship_state, ship_stock, hull_support,
            animations, ship_contribute, ship_fold_rate, ship_cant_be_hailed, ship_board, ship_frame_width, ship_runs_away,
            escort_types, weapon_mounts, outfit_mounts, outfit_scan, outfit_scrambles, law_govts, systems, law_systems, ranks, law_junk);
    }

    /// Sets `any_exclusive`, and precomputes `weapon_ammo_outfits[wi]`: all outfit indices supplying
    /// `AmmoType::Weapon(src)` for `weapons[wi]`, sorted by `js_str_cmp` on
    /// outfit id so `consume_ammo` picks the first with rounds left without
    /// string comparisons.
    pub fn build_weapon_ammo_tables(&mut self) {
        self.any_exclusive = self.weapons.iter().any(|w| w.exclusive);
        self.weapon_ammo_outfits = self.weapons.iter().map(|w| {
            let AmmoType::Weapon(src) = &w.ammo else { return Vec::new() };
            let mut ids: Vec<u16> = self.outfits.iter().enumerate()
                .filter_map(|(oi, o)| (o.ammo_for.as_deref() == Some(src.as_str())).then_some(oi as u16))
                .collect();
            ids.sort_by(|&a, &b| crate::systems::weapons::js_str_cmp(&self.outfits[a as usize].id,
                &self.outfits[b as usize].id));
            ids
        }).collect();
    }

    /// The number of a cargo key of the data.
    pub(crate) fn cargo_key(&mut self, k: &str) -> CargoKey {
        self.cargo_keys.number(k.to_string())
    }

    pub fn deal_ship(&self, id: &str) -> Option<u16> {
        self.deal_ships.binary_search_by(|s| crate::systems::weapons::js_str_cmp(s, id)).ok().map(|k| k as u16)
    }

    /// The shïp's index in `ship_ids`, which are sorted so.
    pub(crate) fn ship_at(&self, id: &str) -> Option<usize> {
        self.ship_ids.binary_search_by(|s| crate::systems::weapons::js_str_cmp(s, id)).ok()
    }

    /// `ShipDataComponent?.spriteFrameWidth ?? 0`.
    #[inline]
    pub fn frame_width(&self, c: &Components) -> f64 {
        c.ship.map_or(0.0, |s| self.ship_frame_width[s as usize])
    }

    pub(crate) fn system(&self, id: &str) -> Result<u16, String> {
        self.systems.iter().position(|s| s.id == id).map(|i| i as u16)
            .ok_or_else(|| format!("unsupported in the player stage: a route through {:?}, a system the data does not have", id))
    }

    pub fn law_system(&self, id: &str) -> Option<u16> {
        self.law_systems.iter().position(|s| s.id == id).map(|i| i as u16)
    }

    pub fn rank(&self, id: &str) -> Option<u16> {
        self.ranks.iter().position(|r| r.id == id).map(|i| i as u16)
    }

    /// The oütf `id` that `whose` names. THE ONE PLACE where an oütf or a wëap that the data lack is refused, by name. TS as it is now flies such a ship without its
    /// ShipPhysics or WeaponsState, and in a dev build throws in the first step: a bug, filed, and not copied. Once that is fixed on both sides, such an id counts
    /// as nothing and the ship gets all the rest: these two then give `Ok(None)`, for which every caller is ready.
    pub fn named_outfit(&self, whose: &str, id: &str) -> Result<Option<u16>, String> {
        self.outfit_index(id).map(Some).ok_or_else(|| lacking(whose, "oütf", id))
    }

    /// The same of the wëap `id`. (In a ship's WeaponsState it is no fault: `missing_weapon`.)
    pub fn named_weapon(&self, whose: &str, id: &str) -> Result<Option<u16>, String> {
        self.weapon_index(id).map(Some).ok_or_else(|| lacking(whose, "wëap", id))
    }

    pub fn weapon_index(&self, id: &str) -> Option<u16> {
        self.weapons.iter().position(|w| w.id == id).map(|i| i as u16).filter(|&w| !self.is_missing(w))
    }

    /// `<wëap>:builtInWeapon` and `<wëap>:builtInAmmo` of every wëap for which the data have no such row (novaparse built_in_weapon_outfit.ts
    /// `makeBuiltInWeaponOutfit`, `makeBuiltInAmmoOutfit`). The data name those that a shïp is sold with. The others nobody is sold with any
    /// more, but an escort out of an old save has them, or an imported pilot. They stand behind all that the data have, and nothing that is made of every
    /// oütf there is, as `weapon_ammo_outfits`, counts them: who has none goes the way they always went.
    fn add_made_outfits(&mut self) {
        // (Where they could not be numbered they are lacking, and refused as such.)
        if !self.stage.is_armed() || self.outfits.len() + 2 * self.weapons.len() >= u16::MAX as usize {
            return;
        }
        let there: std::collections::HashSet<String> = self.outfits.iter().filter(|o| o.id.contains(":builtIn")).map(|o| o.id.clone()).collect();
        let n = self.outfits.len();
        self.made_from = Some(n as u16);
        for w in 0..self.weapons.len() as u16 {
            let of = &self.weapons[w as usize];
            let (gun, rounds) = (format!("{}:builtInWeapon", of.id), format!("{}:builtInAmmo", of.id));
            // `ammoSupplyWeaponId(weapon) ?? weapon.id`
            let supply = match &of.ammo { AmmoType::Weapon(by) => by.clone(), _ => of.id.clone() };
            if !there.contains(&gun) {
                self.outfits.push(OutfitInfo { id: gun, ammo_for: None });
                self.outfit_ship.push(OutfitShipInfo { has_weapons: true, ..Default::default() });
                self.outfit_mounts.push(player::outfits::OutfitMore { weapons: vec![(w, 1.0)], ..Default::default() });
                self.outfit_support.push(crate::scene::mounted_by(self, &self.outfit_support, [w]).err());
            }
            if !there.contains(&rounds) {
                self.outfit_mounts.push(player::outfits::OutfitMore { ammo_weapon: self.weapon_index(&supply), ..Default::default() });
                self.outfits.push(OutfitInfo { id: rounds, ammo_for: Some(supply) });
                self.outfit_ship.push(Default::default());
                self.outfit_support.push(None);
            }
        }
        // (These are read of some stages' data only.)
        let now = self.outfits.len();
        macro_rules! nothing {
            ($($list:ident),*) => { $(if self.$list.len() == n { self.$list.resize_with(now, Default::default); })* };
        }
        nothing!(outfit_unread, outfit_contribute, bombs, mining_scoop, outfit_scan, outfit_scrambles);
    }

    /// Whether the oütf is one of `made_from`'s.
    #[inline(always)]
    pub(crate) fn is_made(&self, outfit: u16) -> bool {
        self.made_from.is_some_and(|m| outfit >= m)
    }

    /// Whether it is, and rounds for who draws on the wëap `supply`.
    #[inline(always)]
    pub(crate) fn is_made_for(&self, outfit: u16, supply: &str) -> bool {
        self.is_made(outfit) && self.outfits[outfit as usize].ammo_for.as_deref() == Some(supply)
    }

    /// The row `missing_weapon`. Once all else is read: it is no wëap of the data.
    fn add_missing_weapon(&mut self) {
        if !self.stage.is_armed() {
            return;
        }
        self.missing_weapon = Some(self.weapons.len() as u16);
        self.weapons.push(crate::scene::missing_weapon());
        self.weapon_mounts.push(player::outfits::WeaponMore { fire_group: crate::components::FireGroup::Absent, max_ammo: 0.0, supply: Vec::new(),
            statics: Vec::new(), fighter: None, refused: None });
        self.weapon_ammo_outfits.push(Vec::new());
        // (These are read of some stages' data only.)
        let n = self.weapons.len();
        [&mut self.asteroid_miner, &mut self.pass_over_asteroids].into_iter().filter(|l| l.len() + 1 == n).for_each(|l| l.push(false));
        if self.bays.len() + 1 == n {
            self.bays.push(None);
        }
    }
    #[inline(always)]
    pub(crate) fn is_missing(&self, weapon: u16) -> bool {
        self.missing_weapon == Some(weapon)
    }

    pub fn outfit_index(&self, id: &str) -> Option<u16> {
        self.outfits.iter().position(|o| o.id == id).map(|i| i as u16)
    }

    /// Precomputes O(1) govt alliance and disposition matrices after `govts` is loaded.
    pub(crate) fn build_govt_tables(&mut self) {
        let n = self.govts.len();
        self.govt_allied.clear();
        self.govt_disp.clear();
        if n == 0 || n > 1024 {
            return;
        }
        self.govt_allied.reserve(n * n);
        self.govt_disp.reserve(n * (n + 1));
        for a in 0..n {
            let ga = &self.govts[a];
            self.govt_disp.push(crate::systems::npc::govt_disposition(Some(ga), None) as u8);
            for b in 0..n {
                let gb = &self.govts[b];
                self.govt_allied.push(crate::systems::npc::allied_either_way(ga, gb) as u8);
                self.govt_disp.push(crate::systems::npc::govt_disposition(Some(ga), Some(gb)) as u8);
            }
        }
    }

    /// O(1) `allied_either_way(&self.govts[a], &self.govts[b])`.
    #[inline(always)]
    pub(crate) fn govt_allied(&self, a: u16, b: u16) -> bool {
        if !self.govt_allied.is_empty() {
            self.govt_allied[a as usize * self.govts.len() + b as usize] != 0
        } else {
            crate::systems::npc::allied_either_way(&self.govts[a as usize], &self.govts[b as usize])
        }
    }

    /// O(1) `govt_disposition(me, other)` by govt index.
    #[inline(always)]
    pub(crate) fn govt_disp(&self, me: Option<u16>, other: Option<u16>) -> crate::systems::npc::Disposition {
        let Some(a) = me else { return crate::systems::npc::Disposition::Neutral };
        if !self.govt_disp.is_empty() {
            let stride = self.govts.len() + 1;
            let col = other.map_or(0, |b| b as usize + 1);
            match self.govt_disp[a as usize * stride + col] {
                0 => crate::systems::npc::Disposition::Ally,
                1 => crate::systems::npc::Disposition::Neutral,
                _ => crate::systems::npc::Disposition::Enemy,
            }
        } else {
            crate::systems::npc::govt_disposition(
                Some(&self.govts[a as usize]),
                other.map(|b| &self.govts[b as usize]),
            )
        }
    }
}
