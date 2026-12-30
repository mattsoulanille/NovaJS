//! What a room can hold, a bit each: without one, whole systems have nothing to
//! visit and return at once, or a shorter way through them does.
//!
//! A flag only chooses between a general path and a shorter one that gives the same
//! state. It is turned on before anything of its kind can be there: at load by all
//! that can come without an input, and by an input's ship when it is put in the room.
//! Nothing turns one off. The word is in the snapshot (it depends on the timeline alone,
//! also when an input a peer guessed is taken back), and not in the digest: two peers of
//! equal state may hold different ones.
//!
//! A bundle with `allFlags: true` starts with all its stage has turned on: every scene
//! has to give the same trace and digest so (`ALL_FLAGS=1 rust/parity.sh`).

use crate::components::*;
use crate::data::{Data, Stage, WeaponType};
use crate::groups::{NpcExtra, PlayerState, ShipStatus, TravelState};
use crate::spill::Spill;
use crate::systems::escorts::EscortState;
use crate::world::World;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Flags(u32);

impl Flags {
    /// A formation, an escort command, a bay fighter, a ship in another's
    /// firing group (escorts stage).
    pub const ESCORTS: Flags = Flags(1);
    /// A ship that can cloak on its own, or follow one that does (ai2 stage).
    pub const CLOAKS: Flags = Flags(1 << 1);
    /// One ship's steering can change what a later ship's decision or fire
    /// control reads (a cloak, a ship gone through a hypergate, a boarding, a
    /// scan): the NPC systems run one after the other (`ai2::npc_passes`), not
    /// fused per ship (ai2 stage).
    pub const SPLIT: Flags = Flags(1 << 2);
    /// A hull with the AI afterburner (ai2 stage).
    pub const BURNERS: Flags = Flags(1 << 3);
    /// A hull that unfolds to fire (player stage).
    pub const FOLDS: Flags = Flags(1 << 4);
    /// An ImmuneToPlayer ship.
    pub const IMMUNE: Flags = Flags(1 << 5);

    #[inline(always)]
    pub fn has(self, f: Flags) -> bool {
        self.0 & f.0 == f.0
    }

    #[inline(always)]
    pub fn on(&mut self, f: Flags) {
        self.0 |= f.0;
    }

    pub fn bits(self) -> u32 {
        self.0
    }

    /// All whose systems `stage` has.
    pub fn all(stage: Stage) -> Flags {
        let mut f = Flags::IMMUNE;
        if stage.has_ai2() {
            f.on(Flags(Flags::CLOAKS.0 | Flags::SPLIT.0 | Flags::BURNERS.0));
        }
        if stage.has_escorts() {
            f.on(Flags::ESCORTS);
        }
        if stage.has_player() {
            f.on(Flags::FOLDS);
        }
        f
    }
}

/// What a ship can bring by its hull, its outfits and wëaps, its AI and its
/// gövt, with the fighters bayed on it and on them.
pub fn of_ship(data: &Data, c: &Components, p: &ShipParts, spill: &Spill) -> Flags {
    let mut f = Flags::default();
    let npc = p.npc.as_ref().map(|n| n.ai_type);
    of_hull(data, c.ship, npc, c.govt, &mut f);
    for o in p.outfits_in(spill).into_iter().flatten() {
        of_outfit(data, o.0, c.player.is_some(), &mut f);
    }
    of_mounted(data, p.state_in(spill).into_iter().flatten().map(|s| s.weapon), c.govt, &mut f);
    if c.player.is_some() && data.stage.has_player_escorts() {
        // A pilot can take a prize for an escort anywhere, or come in with the
        // payroll of those he had.
        f.on(Flags::ESCORTS);
    }
    f
}

fn of_hull(data: &Data, hull: Option<u32>, npc: Option<i16>, govt: Option<u16>, f: &mut Flags) {
    let Some(hull) = hull.map(|h| h as usize) else { return };
    if data.stage.has_player() && data.ship_fold_rate[hull].is_some() {
        f.on(Flags::FOLDS);
    }
    let (Some(ai), true) = (npc, data.stage.has_ai2()) else { return };
    let (s, g) = (&data.ship_ai[hull], govt.map(|g| &data.govts[g as usize]));
    if s.cloak_flying || s.cloak_burst || s.cloak_running {
        f.on(Flags::CLOAKS);
        f.on(Flags::SPLIT);
    }
    if s.always_burner || s.advanced_burner {
        f.on(Flags::BURNERS);
    }
    if (ai == 1 || ai == 2 || g.is_some_and(|g| g.prefers_gates && !g.no_gates)) && data.travel.planets.iter().any(|p| p.working_gate)
        || ai == 3 && g.is_some_and(|g| g.plunders_before_destroying)
        || ai == 4 && g.is_some_and(|g| g.scan_mask & 0xffff != 0) {
        f.on(Flags::SPLIT);
    }
}

/// A pilot's cloaking device: their escorts step npc_cloak.ts, whatever their hulls.
/// (An NPC uses its own only if its hull's AI says so.)
fn of_outfit(data: &Data, o: u16, pilot: bool, f: &mut Flags) {
    if pilot && data.stage.has_ai2() && data.outfit_ship[o as usize].cloak.is_cloak {
        f.on(Flags::CLOAKS);
        f.on(Flags::SPLIT);
    }
}

/// `govt`: the ship's that mounts them, and so its fighters'.
fn of_mounted(data: &Data, mounted: impl IntoIterator<Item = u16>, govt: Option<u16>, f: &mut Flags) {
    if !data.stage.has_escorts() {
        return;
    }
    let bay = |w: &u16| data.weapons[*w as usize].kind == WeaponType::Bay;
    let mut bays: Vec<u16> = mounted.into_iter().filter(bay).collect();
    let mut k = 0;
    while k < bays.len() {
        f.on(Flags::ESCORTS);
        // (An orphaned fighter turns into an AI 3, of its carrier's gövt.)
        let hull = data.weapon_mounts[bays[k] as usize].fighter;
        of_hull(data, hull, Some(3), govt, f);
        for w in hull.into_iter().flat_map(|h| crate::scene::stock_weapons(data, h)).filter(bay) {
            if !bays.contains(&w) {
                bays.push(w);
            }
        }
        k += 1;
    }
}

/// What oütfs a pilot can be given bring.
pub fn of_gifts(data: &Data, outfits: impl IntoIterator<Item = u16>) -> Flags {
    let mut f = Flags::default();
    for o in outfits {
        of_outfit(data, o, true, &mut f);
        of_mounted(data, data.outfit_mounts[o as usize].weapons.iter().map(|w| w.0), None, &mut f); // (Of whom is not known yet: `outfits_changed` turns that on, as it is given.)
    }
    f
}

/// What the ship at `i`, as it stands in `w`, brings: `of_ship`, and what its
/// other components say.
pub fn of_entity(w: &World, data: &Data, i: usize) -> Flags {
    let e = &w.entities[i];
    let c = &e.c;
    let mut f = Flags::default();
    if c.kind != Kind::Ship {
        return f;
    }
    if let Some(p) = w.parts(c) {
        f = of_ship(data, c, p, w.spill());
    }
    if w.group::<TravelState>(c).is_some_and(|t| t.immune_to_player == Some(true)) {
        f.on(Flags::IMMUNE);
    }
    // (By the picture, which may be of the shïp it was.)
    if data.stage.has_player() && crate::systems::escorts::look_of(w, c).is_some_and(|s| data.ship_fold_rate[s as usize].is_some()) {
        f.on(Flags::FOLDS);
    }
    if let Some(p) = w.group::<TravelState>(c).and_then(|t| t.person).filter(|_| data.stage.has_player()) {
        f.on(of_gifts(data, p.gifts(data)));
    }
    if data.stage.has_escorts() && (w.group::<EscortState>(c).is_some()
        // (Enough to be in a captured lead's wing.)
        || c.firing_group.is_some_and(|g| g != e.uuid)) {
        f.on(Flags::ESCORTS);
    }
    if data.stage.has_ai2() {
        let x = w.group::<NpcExtra>(c);
        let cloaking = x.is_some_and(|x| x.cloak_switch_at.is_some() || x.area_cloak.is_some() || x.leader_was_cloaked.is_some()
            || x.leader_cloaked_at.is_some() || x.lost_goal.is_some() || x.leader_back_at.is_some());
        let st = w.group::<ShipStatus>(c);
        // (A leader that comes cloaked.)
        if cloaking || st.and_then(|s| s.cloak_active).is_some_and(|a| a.active)
            || w.group::<PlayerState>(c).is_some() && st.and_then(|s| s.cloak).is_some_and(|k| k.can_cloak) {
            f.on(Flags::CLOAKS);
            f.on(Flags::SPLIT);
        }
    }
    f
}

/// Turns on what the ship just put in at `i` brings.
pub fn turn_on(w: &mut World, data: &Data, i: usize) {
    let f = of_entity(w, data, i);
    w.flags.on(f);
}

/// At load, for all that can come into the room without an input.
pub(crate) fn load(w: &mut World, data: &Data) {
    for i in 0..w.entities.len() {
        turn_on(w, data, i);
    }
    let spawn = data.travel.spawn.as_ref();
    for t in spawn.iter().flat_map(|sd| &sd.templates) {
        w.flags.on(of_ship(data, &t.derived, &t.derived_parts, &t.spill));
    }
    if data.stage.has_player() {
        let gifts = data.player.board.pers.iter().flat_map(|p| p.granted()).copied();
        w.flags.on(of_gifts(data, gifts));
    }
    let mut fleets = spawn.into_iter().flat_map(|sd| sd.entries.iter().filter_map(|e| e.fleet.as_ref()))
        .chain(data.encounters.reinforcements.as_ref().map(|r| &r.fleet));
    if data.stage.has_escorts() && fleets.any(|f| f.can_have_escorts()) {
        w.flags.on(Flags::ESCORTS);
    }
}

/// That every ship of the room has its flags on: `turn_on` was forgotten
/// nowhere. For the checks between ticks. (An input that changes a loadout leaves the rest to
/// `outfits_changed`, ahead of the step.)
pub fn check(w: &World, data: &Data) -> Result<(), String> {
    for i in 0..w.entities.len() {
        let uuid = w.entities[i].uuid;
        if w.events.iter().any(|e| matches!(e, crate::events::Event::OutfitsChanged { target } if *target == uuid)) {
            continue;
        }
        let f = of_entity(w, data, i);
        if !w.flags.has(f) {
            return Err(format!("{}: brings {:?}, and the room has {:?}", data.format_uuid(w.entities[i].uuid), f, w.flags));
        }
    }
    Ok(())
}
