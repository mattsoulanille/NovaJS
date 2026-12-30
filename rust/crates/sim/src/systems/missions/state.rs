//! The state of the missions stage: what a mission ship holds
//! (player/mission_ship_component.ts) and what the ship of its owner holds
//! (player/player_state_plugin.ts `MissionsComponent`, `CreditsComponent`),
//! with the transitions of a mission's special-ship objective
//! (player/mission_ship_state.ts).
//!
//! Of an ActiveMission only what the simulation writes is world state
//! (`Mission`, `Live`); the rest is frozen when the mission is accepted and
//! kept in `MissionData::defs`.

use crate::reused::{CargoKey, DefNo, MissionText, Table};
use crate::components::MovementState;
use crate::data::Data;
use crate::groups::{Group, SlotTable};
use crate::snapshot::{get_list, get_movement, put_list, put_movement, Rd, Wr};
use crate::spill::{self, List, MissionSpill};
use crate::world::{Uuid, World};
use crate::components::Components;

/// player_state_plugin.ts MAX_ACTIVE_MISSIONS.
pub const MAX_MISSIONS: usize = 16;
/// The tracked special ships of all of one ship's missions together that need no
/// pool.
pub const INLINE_LIVE: usize = spill::inline(128);

/// TS `MissionShipComponent`. Strings index `MissionData::strings`; a flag
/// is absent or true (load refuses an explicit false: the digest tells it
/// from an absent one).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MissionShip {
    pub mission: MissionText,
    pub owner: Uuid,
    pub name: Option<MissionText>,
    pub subtitle: Option<MissionText>,
    pub aux: bool,
    pub untethered: bool,
    pub owner_disconnected: bool,
    pub attacks_owner: bool,
}

/// TS `PendingMissionJumpComponent`: still in hyperspace, with the
/// movement it will arrive with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PendingJump {
    pub remaining_ms: f64,
    pub movement: MovementState,
}

/// What the simulation writes of an ActiveMission and its ShipObjective.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mission {
    /// Index into `MissionData::defs`.
    pub def: DefNo,
    pub cargo_loaded: bool,
    pub auto_abort_pending: Option<bool>,
    /// The mission's own `failed` (not its objective's) and `failCause`.
    pub lost: Option<bool>,
    pub fail_cause: Option<FailCause>,
    // shipObjective (meaningless without one: `MissionDef::objective`)
    pub satisfied: f64,
    pub complete: bool,
    pub failed: bool,
    pub ship_done_pending: bool,
    pub arrived: Option<bool>,
    pub on_ship_done_run: Option<bool>,
}

/// player_state_plugin.ts `SimFailCause`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailCause { Lost, Plundered, Scan, Jettison }

impl FailCause {
    pub fn as_str(self) -> &'static str {
        match self {
            FailCause::Lost => "lost",
            FailCause::Plundered => "plundered",
            FailCause::Scan => "scan",
            FailCause::Jettison => "jettison",
        }
    }
    pub fn parse(s: &str) -> Option<FailCause> {
        [FailCause::Lost, FailCause::Plundered, FailCause::Scan, FailCause::Jettison].into_iter().find(|c| c.as_str() == s)
    }
}

impl Mission {
    /// `failed = true; failCause = cause`, unless it has failed already.
    pub fn fail(&mut self, cause: FailCause) {
        if self.lost != Some(true) {
            self.lost = Some(true);
            self.fail_cause = Some(cause);
        }
    }
}

/// One entry of a ShipObjective's `live` map (ShipObjectiveLive; its flags
/// are absent or true).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Live {
    pub uuid: Uuid,
    /// Index into `MissionLog::missions`.
    pub mission: u8,
    pub observed: bool,
    pub disabled: bool,
    pub boarded: bool,
}

/// TS `MissionsComponent` (a Map by mission id, in Map order). The `live`
/// maps of all its missions share one list: the entries of one mission are
/// in its map's order.
pub struct MissionLog {
    pub n: u8,
    pub missions: [Mission; MAX_MISSIONS],
    pub live: List<Live, INLINE_LIVE>,
}

impl std::fmt::Debug for MissionLog {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let MissionLog { n, missions, live } = self;
        let missions = crate::state::Listed(missions, *n as usize, &Self::BLANK);
        f.debug_struct("MissionLog").field("missions", &missions).field("live", live).finish()
    }
}

impl spill::Owns<MissionSpill> for MissionLog {
    fn release(&mut self, s: &mut MissionSpill) {
        self.live.release(&mut s.live);
    }
    fn dup(&self, from: &MissionSpill, to: &mut MissionSpill) -> Self {
        let MissionLog { n, missions, live } = self;
        MissionLog { n: *n, missions: *missions, live: live.dup(&from.live, &mut to.live) }
    }
    fn lists(&self, _: &'static str, s: &MissionSpill, see: &mut dyn FnMut(spill::Seen)) {
        self.live.lists("live", s, see);
    }
    fn equal(&self, s: &MissionSpill, o: &Self, os: &MissionSpill) -> bool {
        self.missions() == o.missions() && self.live.of(&s.live) == o.live.of(&os.live)
    }
}

impl spill::Item for Live {
    const BLANK: Live = Live { uuid: Uuid::Genesis(0), mission: 0, observed: false, disabled: false, boarded: false };
}

impl MissionLog {
    pub(super) const BLANK: Mission = Mission { def: DefNo(0), cargo_loaded: false, auto_abort_pending: None, lost: None,
        fail_cause: None, satisfied: 0.0, complete: false, failed: false, ship_done_pending: false, arrived: None,
        on_ship_done_run: None };
    pub const EMPTY: MissionLog = MissionLog { n: 0, missions: [Self::BLANK; MAX_MISSIONS], live: List::EMPTY };

    #[inline]
    pub fn missions(&self) -> &[Mission] {
        &self.missions[..self.n as usize]
    }
    /// `objective.live.get(uuid)`.
    pub fn live_at(&self, mission: usize, uuid: Uuid, s: &MissionSpill) -> Option<usize> {
        self.live.of(&s.live).iter().position(|l| l.mission as usize == mission && l.uuid == uuid)
    }
    /// `missions.delete(id)` of the mission at `m`.
    pub fn remove(&mut self, m: usize, s: &mut MissionSpill) {
        let live = self.live.edit(&mut s.live);
        let mut k = 0;
        for i in 0..live.len() {
            let mut l = live[i];
            if l.mission as usize == m {
                continue;
            }
            l.mission -= (l.mission as usize > m) as u8;
            live[k] = l;
            k += 1;
        }
        self.live.resize(k, &mut s.live);
        let n = self.n as usize;
        self.missions.copy_within(m + 1..n, m);
        self.missions[n - 1] = Self::BLANK;
        self.n -= 1;
    }
    /// `missions.set(id, active)` of a mission not held yet.
    pub fn start(&mut self, p: &Prepared, s: &mut MissionSpill) {
        let m = self.n;
        self.push(p.mission);
        for l in &p.live {
            self.live.push(Live { mission: m, ..*l }, &mut s.live);
        }
    }
    pub fn push(&mut self, m: Mission) {
        if self.n as usize >= MAX_MISSIONS {
            return crate::fault::full("active missions", MAX_MISSIONS);
        }
        self.missions[self.n as usize] = m;
        self.n += 1;
    }
}

// ------------------------------------------------------------ mission_ship_state.ts

/// The goal codes the transitions tell apart (mïsn ShipGoal).
pub const GOAL_DESTROY: f64 = 0.0;
pub const GOAL_DISABLE: f64 = 1.0;
pub const GOAL_BOARD: f64 = 2.0;
pub const GOAL_ESCORT: f64 = 3.0;
pub const GOAL_OBSERVE: f64 = 4.0;
pub const GOAL_RESCUE: f64 = 5.0;
pub const GOAL_CHASE_OFF: f64 = 6.0;

/// `countsDown`.
fn counts_down(goal: f64) -> bool {
    goal == GOAL_DESTROY || goal == GOAL_DISABLE || goal == GOAL_OBSERVE || goal == GOAL_CHASE_OFF
        || goal == GOAL_BOARD || goal == GOAL_RESCUE
}

impl MissionLog {
    /// `updateCompletion`.
    fn update_completion(&mut self, m: usize, o: &ObjectiveDef) {
        let s = &mut self.missions[m];
        if !s.complete && counts_down(o.goal) && s.satisfied >= o.total {
            s.complete = true;
            s.ship_done_pending = true;
        }
    }
    /// `registerShip`.
    pub fn register_ship(&mut self, m: usize, uuid: Uuid, s: &mut MissionSpill) {
        if self.live_at(m, uuid, s).is_none() {
            self.live.push(Live { uuid, mission: m as u8, ..<Live as spill::Item>::BLANK }, &mut s.live);
        }
    }
    /// `shipDied`.
    pub fn ship_died(&mut self, m: usize, o: &ObjectiveDef, uuid: Uuid, s: &mut MissionSpill) {
        let Some(k) = self.live_at(m, uuid, s) else { return };
        let flags = self.live.of(&s.live)[k];
        self.live.remove(k, &mut s.live);
        let s = &mut self.missions[m];
        if o.goal == GOAL_DESTROY || o.goal == GOAL_CHASE_OFF {
            s.satisfied += 1.0;
        } else if o.goal == GOAL_DISABLE {
            if flags.disabled {
                s.satisfied = detmath::js_max(0.0, s.satisfied - 1.0);
            }
            s.failed = true;
        } else if o.goal == GOAL_ESCORT {
            s.failed = true;
        }
        self.update_completion(m, o);
    }
    /// `shipDeparted` of the entry at `k`.
    pub fn ship_departed(&mut self, m: usize, o: &ObjectiveDef, k: usize, s: &mut MissionSpill) {
        self.live.remove(k, &mut s.live);
        if o.goal == GOAL_CHASE_OFF {
            self.missions[m].satisfied += 1.0;
        }
        self.update_completion(m, o);
    }
    /// `shipDisabled`.
    pub fn ship_disabled(&mut self, m: usize, o: &ObjectiveDef, uuid: Uuid, s: &mut MissionSpill) {
        let Some(k) = self.live_at(m, uuid, s) else { return };
        if std::mem::replace(&mut self.live.edit(&mut s.live)[k].disabled, true) {
            return;
        }
        if o.goal == GOAL_DISABLE {
            self.missions[m].satisfied += 1.0;
            self.update_completion(m, o);
        } else if o.goal == GOAL_ESCORT {
            self.missions[m].failed = true;
        }
    }
    /// `shipBoarded`.
    pub fn ship_boarded(&mut self, m: usize, o: &ObjectiveDef, uuid: Uuid, s: &mut MissionSpill) {
        let Some(k) = self.live_at(m, uuid, s) else { return };
        if std::mem::replace(&mut self.live.edit(&mut s.live)[k].boarded, true) {
            return;
        }
        if o.goal == GOAL_BOARD || o.goal == GOAL_RESCUE {
            self.missions[m].satisfied += 1.0;
            self.update_completion(m, o);
        }
    }
    /// `shipObserved`.
    pub fn ship_observed(&mut self, m: usize, o: &ObjectiveDef, uuid: Uuid, s: &mut MissionSpill) {
        let Some(k) = self.live_at(m, uuid, s) else { return };
        if std::mem::replace(&mut self.live.edit(&mut s.live)[k].observed, true) {
            return;
        }
        if o.goal == GOAL_OBSERVE {
            self.missions[m].satisfied += 1.0;
            self.update_completion(m, o);
        }
    }
}

// ------------------------------------------------------------ static data

/// What an ActiveMission's ShipObjective keeps from its accept.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ObjectiveDef {
    pub goal: f64,
    pub system_id: Option<String>,
    pub ship_start: f64,
    pub behavior: f64,
    pub dude_id: String,
    pub total: f64,
    pub ship_id: Option<String>,
}

/// What an ActiveMission keeps from its accept (the simulation reads the
/// cargo, pickup and auto-abort fields; the rest is for the digest).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MissionDef {
    /// Index into `MissionData::strings`.
    pub id: MissionText,
    /// `missionCargoKey(id)` in `Data::cargo_keys`.
    pub cargo_key: CargoKey,
    pub accepted_day: f64,
    pub accepted_at: String,
    pub travel_planet: Option<String>,
    pub return_planet: Option<String>,
    pub cargo_type: f64,
    pub cargo_qty: f64,
    pub travel_done: bool,
    pub deadline_day: Option<f64>,
    pub objective: Option<ObjectiveDef>,
    pub auto_abort_on_board: Option<bool>,
    pub auto_abort_pay: Option<f64>,
    pub auto_abort_take_percent: Option<f64>,
    pub auto_abort_fuel: Option<f64>,
    pub pickup_on_board: Option<bool>,
    pub fail_if_lost: Option<bool>,
    pub fail_if_boarded_by_pirates: Option<bool>,
    pub scan_mask: Option<f64>,
    pub fail_if_scanned: Option<bool>,
    pub ship_name: Option<String>,
    pub ship_subtitle: Option<String>,
}

/// An ActiveMission as it starts.
#[derive(Clone, Debug, PartialEq)]
pub struct Prepared {
    pub mission: Mission,
    /// (Their `mission` is set when it starts.)
    pub live: Vec<Live>,
}

/// The missions stage's static data (crate::systems::missions::load).
#[derive(Clone, Debug, Default)]
pub struct MissionData {
    pub defs: Table<DefNo, MissionDef>,
    /// Mission ids, special ships' names and subtitles.
    pub strings: Table<MissionText, String>,
}

impl MissionData {
    pub fn intern(&mut self, s: &str) -> MissionText {
        self.strings.number(s.to_string())
    }
    pub fn string(&self, i: MissionText) -> &str {
        &self.strings[i]
    }
}

// ------------------------------------------------------------ the group

/// The missions stage's components of one ship. All-empty is the same as
/// absent. (Credits and Missions are on a mission's owner, the other two on
/// a mission's ship.)
#[derive(Debug)]
pub struct MissionState {
    pub ship: Option<MissionShip>,
    pub jump: Option<PendingJump>,
    /// TS `CreditsComponent` `.credits`.
    pub credits: Option<f64>,
    pub log: Option<MissionLog>,
    /// TS `ShipOfferSpentComponent` `.missionId`.
    pub offer_spent: Option<MissionText>,
    /// TS `CarriedClock` `{leftAt?}`: a mission's ship keeps one that it was sent with (pilot/transition_prep.ts takes it off a
    /// ship that `addEntity` brings, and off no other).
    pub clock: Option<Option<f64>>,
}

#[inline]
pub fn mission_of<'a>(w: &'a World, c: &Components) -> Option<&'a MissionState> {
    w.group::<MissionState>(c)
}

/// The entity's `MissionShipComponent`.
#[inline]
pub fn mission_ship<'a>(w: &'a World, c: &Components) -> Option<&'a MissionShip> {
    mission_of(w, c)?.ship.as_ref()
}

/// mission_ship_component.ts `swornFoeOf`.
#[inline]
pub fn sworn_foe(w: &World, c: &Components) -> Option<Uuid> {
    mission_ship(w, c).filter(|m| m.attacks_owner && !m.aux).map(|m| m.owner)
}

impl MissionLog {
    /// `missions.get(id)`: its index.
    pub fn find(&self, data: &Data, id: MissionText) -> Option<usize> {
        self.missions().iter().position(|m| data.missions.defs[m.def].id == id)
    }
}

const M_SHIP: u16 = 1;
const M_NAME: u16 = 1 << 1;
const M_SUBTITLE: u16 = 1 << 2;
const M_AUX: u16 = 1 << 3;
const M_UNTETHERED: u16 = 1 << 4;
const M_DISCONNECTED: u16 = 1 << 5;
const M_ATTACKS: u16 = 1 << 6;
const M_JUMP: u16 = 1 << 7;
const M_CREDITS: u16 = 1 << 8;
const M_LOG: u16 = 1 << 9;
const M_OFFER: u16 = 1 << 10;
const M_CLOCK: u16 = 1 << 11;
const M_LEFT_AT: u16 = 1 << 12;

// SAFETY: Options of `Raw` types.
unsafe impl crate::groups::Raw for MissionState {}
spill::owns_by_field!(optional MissionState in MissionSpill: ship, jump, credits, log, offer_spent, clock);
impl Group for MissionState {
    type Pool = MissionSpill;
    const EMPTY: Self = MissionState { ship: None, jump: None, credits: None, log: None, offer_spent: None, clock: None };
    fn table(w: &World) -> &SlotTable<Self> { &w.mission }
    fn table_mut(w: &mut World) -> &mut SlotTable<Self> { &mut w.mission }
    fn handle(c: &Components) -> Option<crate::groups::Slot> { c.mission }
    fn handle_mut(c: &mut Components) -> &mut Option<crate::groups::Slot> { &mut c.mission }
    #[inline]
    fn clear(&mut self) {
        let MissionState { ship, jump, credits, log, offer_spent, clock } = self;
        *clock = None;
        *offer_spent = None;
        *ship = None;
        *jump = None;
        *credits = None;
        *log = None;
    }
    /// A u16 of what is present and the ship's flags, then the present
    /// values, a log's used entries only. Destructured without `..`: a new
    /// field must be written here and read in `get`.
    #[inline(never)]
    fn put(&self, _twin: Option<&Self>, s: &MissionSpill, w: &mut Wr) {
        const _: () = assert!(std::mem::size_of::<MissionState>() - std::mem::size_of::<MissionLog>() + 64
            <= crate::snapshot::PAD);
        w.ensure(crate::snapshot::PAD);
        let MissionState { ship, jump, credits, log, offer_spent, clock } = self;
        let at = w.reserve::<u16>();
        let mut m = 0u16;
        if let Some(MissionShip { mission, owner, name, subtitle, aux, untethered, owner_disconnected,
            attacks_owner }) = ship {
            m |= M_SHIP;
            for (on, bit) in [(*aux, M_AUX), (*untethered, M_UNTETHERED), (*owner_disconnected, M_DISCONNECTED),
                (*attacks_owner, M_ATTACKS)] {
                if on { m |= bit; }
            }
            w.raw(mission);
            w.raw(owner);
            if let Some(n) = name { m |= M_NAME; w.raw(n); }
            if let Some(s) = subtitle { m |= M_SUBTITLE; w.raw(s); }
        }
        if let Some(PendingJump { remaining_ms, movement }) = jump {
            m |= M_JUMP;
            w.raw(remaining_ms);
            put_movement(w, movement);
        }
        if let Some(c) = credits { m |= M_CREDITS; w.raw(c); }
        if let Some(o) = offer_spent { m |= M_OFFER; w.raw(o); }
        if let Some(c) = clock {
            m |= M_CLOCK;
            if let Some(t) = c { m |= M_LEFT_AT; w.raw(t); }
        }
        if let Some(MissionLog { n, missions, live }) = log {
            m |= M_LOG;
            w.raw(n);
            w.more(size_of::<MissionLog>());
            for x in &missions[..*n as usize] { w.raw(x); }
            put_list(w, live, &s.live);
        }
        w.patch(at, m);
    }
    #[inline(never)]
    fn get(r: &mut Rd, into: &mut Self, _twin: Option<&Self>, s: &mut MissionSpill) {
        r.check_pad();
        let m: u16 = r.raw();
        let on = |bit: u16| m & bit != 0;
        // Struct fields are evaluated in the order written: `put`'s.
        into.ship = if on(M_SHIP) {
            Some(MissionShip { mission: r.raw(), owner: r.raw(), name: if on(M_NAME) { Some(r.raw()) } else { None },
                subtitle: if on(M_SUBTITLE) { Some(r.raw()) } else { None }, aux: on(M_AUX),
                untethered: on(M_UNTETHERED), owner_disconnected: on(M_DISCONNECTED), attacks_owner: on(M_ATTACKS) })
        } else { None };
        into.jump = if on(M_JUMP) {
            Some(PendingJump { remaining_ms: r.raw(), movement: get_movement(r) })
        } else { None };
        into.credits = if on(M_CREDITS) { Some(r.raw()) } else { None };
        into.offer_spent = if on(M_OFFER) { Some(r.raw()) } else { None };
        into.clock = if on(M_CLOCK) { Some(if on(M_LEFT_AT) { Some(r.raw()) } else { None }) } else { None };
        if on(M_LOG) {
            let log = into.log.insert(MissionLog::EMPTY);
            log.n = r.raw();
            r.more(log.n as usize * size_of::<Mission>());
            for x in &mut log.missions[..log.n as usize] { *x = r.raw(); }
            get_list(r, &mut log.live, &mut s.live);
        } else {
            into.log = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log(satisfied: f64) -> MissionLog {
        let mut l = MissionLog::EMPTY;
        l.push(Mission { satisfied, ..MissionLog::BLANK });
        l
    }
    fn goal(goal: f64, total: f64) -> ObjectiveDef {
        ObjectiveDef { goal, total, ..Default::default() }
    }
    const A: Uuid = Uuid::Genesis(1);
    const B: Uuid = Uuid::Genesis(2);

    /// A disabled ship destroyed later gives its credit back and fails the
    /// goal (GOAL_DISABLE); its completion stays.
    #[test]
    fn disable_then_destroy() {
        let (mut l, o) = (log(0.0), goal(GOAL_DISABLE, 1.0));
        let mut s = MissionSpill::default();
        l.register_ship(0, A, &mut s);
        l.ship_disabled(0, &o, A, &mut s);
        l.ship_disabled(0, &o, A, &mut s);
        assert!(l.missions[0].complete && l.missions[0].satisfied == 1.0);
        l.ship_died(0, &o, A, &mut s);
        assert!(l.missions[0].failed && l.missions[0].satisfied == 0.0 && l.missions[0].complete);
        assert_eq!(l.live.len(), 0);
        // Untracked now: nothing more happens.
        l.ship_died(0, &o, A, &mut s);
        assert_eq!(l.missions[0].satisfied, 0.0);
    }

    #[test]
    fn chase_off_counts_both_and_order_is_kept() {
        let (mut l, o) = (log(0.0), goal(GOAL_CHASE_OFF, 2.0));
        let mut s = MissionSpill::default();
        l.register_ship(0, A, &mut s);
        l.register_ship(0, B, &mut s);
        l.register_ship(0, A, &mut s);
        assert_eq!(l.live.of(&s.live).iter().map(|x| x.uuid).collect::<Vec<_>>(), [A, B]);
        l.ship_departed(0, &o, 0, &mut s);
        assert_eq!((l.live.of(&s.live)[0].uuid, l.missions[0].satisfied, l.missions[0].complete), (B, 1.0, false));
        l.ship_died(0, &o, B, &mut s);
        assert!(l.missions[0].complete && l.missions[0].ship_done_pending);
    }

    #[test]
    fn escort_fails_once_disabled() {
        let (mut l, o) = (log(0.0), goal(GOAL_ESCORT, 1.0));
        let mut s = MissionSpill::default();
        l.register_ship(0, A, &mut s);
        l.ship_observed(0, &o, A, &mut s);
        assert!(!l.missions[0].failed);
        l.ship_disabled(0, &o, A, &mut s);
        assert!(l.missions[0].failed && !l.missions[0].complete);
    }
}
