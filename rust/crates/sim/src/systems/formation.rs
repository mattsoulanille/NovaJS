//! Fleet formations (escorts stage). Ports of
//!
//! - npc/npc_formation.ts: `formationSpacing`, `formationCell` (the measured
//!   layouts and `formationFillCell`), `formationSlotPosition`,
//!   `formationJoinSpeedCap`, `nextFormationSlot`, `offFormationBusiness`,
//!   `steerFormation`, `steerInertialessFormation`;
//! - npc/npc_formation_system.ts: `FormationSystem` (with its
//!   `formationGroupFor` ranks), `FormationCarrySystem`.
//!
//! A follower that loses its cloaked leader is crate::systems::lost_leader.
//!
//! Not ported, refused at load (crate::systems::escorts): `Formation.dockAt`
//! and EscortLanding (a player's landing escorts).

use crate::flags::Flags;
use crate::components::{Components, MovementState, MovementType, NpcMode, TurnTo};
use crate::data::Data;
use crate::systems::ai2::steer;
use crate::systems::escorts::{escort_mut, escort_of};
use crate::math::{Angle, Position, Vec2};
use crate::world::{Uuid, World};
use detmath as m;

/// TS `Formation` ('FormationComponent').
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Formation {
    pub leader: Uuid,
    pub slot: f64,
    /// Absent until steerFormation first compares the correction.
    pub rcs: Option<bool>,
    /// Present (true) or absent; never false.
    pub carried: bool,
    /// Present (true) or absent; never false.
    pub joining: bool,
}

const FORMATION_SPACING_PER_FRAME_PX: f64 = 0.59;
const FORMATION_MIN_SPACING: f64 = 23.5;
const FORMATION_MAX_SPACING: f64 = 59.5;
const FORMATION_POSITION_GAIN: f64 = 1.2;
const FORMATION_BRAKE_FRACTION: f64 = 0.5;
const FORMATION_TURN_CLOSING_FRACTION: f64 = 0.5;
const FORMATION_SLOT_DEADBAND: f64 = 12.0;
const FORMATION_CARRY_SETTLE_SPEED: f64 = 5.0;
pub const RCS_ACCEL_FRACTION: f64 = 0.25;
const RCS_ENGAGE_SPEED: f64 = 60.0;
const RCS_DISENGAGE_SPEED: f64 = 120.0;
const INERTIALESS_SLOT_RADIUS: f64 = FORMATION_SLOT_DEADBAND / 2.0;
const INERTIALESS_NOSE_PULL_SLACK: f64 = FORMATION_POSITION_GAIN * (FORMATION_SLOT_DEADBAND - INERTIALESS_SLOT_RADIUS);
const INERTIALESS_HEADING_BIAS: f64 = 2.0;
const INERTIALESS_HEADING_BIAS_FADE_SPEED: f64 = 10.0;

/// npc_formation.ts `formationSpacing`.
fn formation_spacing(frame_width: f64) -> f64 {
    m::js_min(FORMATION_MAX_SPACING, m::js_max(FORMATION_MIN_SPACING,
        FORMATION_SPACING_PER_FRAME_PX * frame_width))
}

/// npc_formation.ts `offFormationBusiness`, of the modes the ported AI has
/// (attack, flee, depart, board, scan, gate). A new NpcMode must be sorted
/// here: the match is exhaustive on purpose.
pub fn off_formation_business(mode: Option<NpcMode>) -> bool {
    match mode {
        None | Some(NpcMode::Patrol | NpcMode::Travel | NpcMode::Dwell | NpcMode::Mine | NpcMode::Scoop) => false,
        Some(NpcMode::Attack | NpcMode::Flee | NpcMode::Depart | NpcMode::Board | NpcMode::Scan | NpcMode::Gate) => true,
    }
}

// ------------------------------------------------------------ cells

type Cell = (i32, i32);

const RANK_CELLS: [Cell; 4] = [(1, -1), (1, 1), (2, -2), (2, 2)];
const MEASURED_MAX_COUNT: usize = 12;

/// npc_formation.ts `FORMATION_COUNT_LAYOUTS`.
fn count_layout(count: usize) -> Option<&'static [Cell]> {
    Some(match count {
        3 => &[(1, -1), (1, 1), (2, 0)],
        5 => &[(1, -1), (1, 1), (2, 0), (2, -2), (2, 2)],
        6 => &[(1, -1), (1, 1), (2, -2), (2, 2), (3, -1), (3, 1)],
        7 => &[(1, -1), (1, 1), (2, 0), (2, -2), (2, 2), (3, -1), (3, 1)],
        8 => &[(1, -1), (1, 1), (2, -2), (2, 2), (3, -1), (3, 1), (2, 0), (3, -3)],
        9 => &[(1, -1), (1, 1), (2, 0), (2, -2), (2, 2), (3, -1), (3, 1), (3, -3), (3, 3)],
        10 => &[(1, -1), (1, 1), (2, -2), (2, 2), (3, -1), (3, 1), (2, 0), (3, -3), (3, 3), (4, 0)],
        11 => &[(1, -1), (1, 1), (2, 0), (2, -2), (2, 2), (3, -1), (3, 1), (3, -3), (3, 3), (4, 0),
            (4, -2)],
        12 => &[(1, -1), (1, 1), (2, -2), (2, 2), (3, -1), (3, 1), (2, 0), (3, -3), (3, 3), (4, 0),
            (4, -2), (4, 2)],
        _ => return None,
    })
}

/// npc_formation.ts `formationFillCell`.
fn fill_cell(rank: usize) -> Cell {
    let (mut row, mut first) = (1usize, 0usize);
    while rank >= first + row + 1 {
        first += row + 1;
        row += 1;
    }
    let index = rank - first;
    if row <= 2 {
        return RANK_CELLS.get(index + first).copied().unwrap_or((2, 0));
    }
    let centre = row % 2 == 0;
    if centre && index == 0 {
        return (row as i32, 0);
    }
    let k = if centre { index - 1 } else { index };
    let steps_out = (if centre { 2 } else { 1 }) + 2 * (k / 2) as i32;
    (row as i32, if k % 2 == 0 { -steps_out } else { steps_out })
}

/// npc_formation.ts `formationCell`.
fn formation_cell(rank: usize, count: usize) -> Cell {
    let layout = count_layout(count).or_else(|| if count > MEASURED_MAX_COUNT {
        count_layout(if (count - MEASURED_MAX_COUNT) % 2 == 0 { MEASURED_MAX_COUNT } else { MEASURED_MAX_COUNT - 1 })
    } else { None });
    if let Some(cell) = layout.and_then(|l| l.get(rank)) {
        return *cell;
    }
    RANK_CELLS.get(rank).copied().unwrap_or_else(|| fill_cell(rank))
}

/// npc_formation.ts `formationSlotPosition`.
fn slot_position(leader: Position, rotation: Angle, rank: usize, spacing: f64, count: usize) -> Position {
    let (rows, steps) = formation_cell(rank, count);
    let back = rows as f64 * spacing;
    let lateral = steps as f64 * spacing + 0.0;
    let u = rotation.unit_vector();
    let p = Vec2::new(-u.y, u.x);
    Position::new(leader.x() - u.x * back + p.x * lateral, leader.y() - u.y * back + p.y * lateral)
}

/// Where a flët's escorts stand when it is spawned whole (npc_spawn_plugin.ts
/// `spawnFleet`), for the spawners that make one.
#[derive(Clone, Copy, Debug)]
pub struct FleetLayout {
    spacing: f64,
    count: usize,
}

impl FleetLayout {
    /// `groups`: every escort group's (shïp index, drawn count), all drawn
    /// before anybody is placed. An empty group does not widen the step.
    pub fn new(data: &Data, lead_ship: u32, groups: &[(u32, usize)]) -> FleetLayout {
        let width = |s: u32| data.ship_frame_width[s as usize];
        let mut widest = width(lead_ship);
        for &(ship, _) in groups.iter().filter(|g| g.1 > 0) {
            widest = m::js_max(widest, width(ship));
        }
        FleetLayout { spacing: formation_spacing(widest), count: groups.iter().map(|g| g.1).sum() }
    }

    /// The station of the escort in `slot` (counted across the groups) on a
    /// lead at `position` heading `rotation`.
    pub fn station(&self, position: Position, rotation: Angle, slot: usize) -> Position {
        slot_position(position, rotation, slot, self.spacing, self.count)
    }
}

/// `spawnFleet`'s components on escort `i`, just inserted: the Formation on
/// the lead `leader`, and the flët's one FiringGroup.
pub fn join_fleet(w: &mut World, i: usize, leader: Uuid, slot: usize) {
    escort_mut(w, i).formation =
        Some(Formation { leader, slot: slot as f64, rcs: None, carried: false, joining: false });
    w.entities[i].c.firing_group = Some(leader);
}

/// npc_formation.ts `nextFormationSlot(formationsIn(entities), leader)`.
pub fn next_formation_slot(w: &World, leader: Uuid) -> f64 {
    let mut slot = 0.0;
    for &i in &w.kinds.ships {
        if let Some(f) = formation_of(w, &w.entities[i as usize].c) {
            if f.leader == leader {
                slot = m::js_max(slot, f.slot + 1.0);
            }
        }
    }
    slot
}

/// The entity's FormationComponent.
#[inline]
pub fn formation_of<'a>(w: &'a World, c: &Components) -> Option<&'a Formation> {
    escort_of(w, c).and_then(|s| s.formation.as_ref())
}

// ------------------------------------------------------------ steering

/// The leader's and the group's facts `steer_formation` takes.
struct Station {
    position: Position,
    velocity: Vec2,
    rotation: Angle,
    rank: usize,
    count: usize,
    spacing: f64,
}

/// npc_formation.ts `steerInertialessFormation`.
fn steer_inertialess_formation(ms: &mut MovementState, st: &Station, error: Position, closing: f64,
    acceleration: f64, delta_s: f64) {
    let pull = |k: f64| st.velocity.add(crate::systems::npc::pos_normalize(error, k).v);
    let heading = Angle::new(st.rotation.angle);
    let desired = if closing > 0.0 { pull(closing) } else { st.velocity };
    let nose_pull = closing - INERTIALESS_NOSE_PULL_SLACK;
    let pointing = if nose_pull > 0.0 { pull(nose_pull) } else {
        st.velocity.add(heading.unit_vector().scale(INERTIALESS_HEADING_BIAS
            * m::js_max(0.0, 1.0 - st.velocity.length() / INERTIALESS_HEADING_BIAS_FADE_SPEED)))
    };
    let nose = if pointing.length_squared() > 0.0 { pointing.angle() } else { heading };
    steer::fly(ms, desired, TurnTo::Angle(nose), acceleration, delta_s);
}

/// npc_formation.ts `steerFormation`. `inertialess`: the effective
/// MovementPhysics' acceleration, of an inertialess hull.
fn steer_formation(ms: &mut MovementState, st: &Station, f: &mut Formation,
    acceleration: f64, turn_rate: f64, delta_s: f64, inertialess: Option<f64>) {
    let slot = slot_position(st.position, Angle::new(st.rotation.angle), st.rank, st.spacing, st.count);
    let error = slot.subtract(ms.position.v);
    let distance = error.v.length();
    let pulled = if inertialess.is_some() {
        distance - INERTIALESS_SLOT_RADIUS
    } else if distance <= FORMATION_SLOT_DEADBAND { 0.0 } else { distance };
    let closing = if pulled <= 0.0 { 0.0 } else {
        m::js_min(m::js_min(pulled * FORMATION_POSITION_GAIN,
            m::sqrt(2.0 * FORMATION_BRAKE_FRACTION * acceleration * distance)),
            FORMATION_TURN_CLOSING_FRACTION * turn_rate * distance)
    };
    if let Some(effective) = inertialess {
        f.carried = false;
        steer_inertialess_formation(ms, st, error, closing, effective, delta_s);
        return;
    }
    let desired = if closing > 0.0 {
        st.velocity.add(crate::systems::npc::pos_normalize(error, closing).v)
    } else {
        st.velocity
    };
    let correction = desired.subtract(ms.velocity);
    let in_band = distance <= FORMATION_SLOT_DEADBAND;
    if f.rcs == Some(true) && in_band
        && (f.carried || correction.length() <= FORMATION_CARRY_SETTLE_SPEED) {
        f.carried = true;
        ms.velocity = st.velocity;
        ms.accelerating = 0.0;
        ms.turn_back = false;
        ms.set_turn_to(Some(Angle::new(st.rotation.angle)));
        return;
    }
    f.carried = false;
    let magnitude = correction.length();
    if f.rcs == Some(true) {
        if magnitude > RCS_DISENGAGE_SPEED {
            f.rcs = Some(false);
        }
    } else if magnitude < RCS_ENGAGE_SPEED {
        f.rcs = Some(true);
    }
    if f.rcs == Some(true) {
        let budget = acceleration * RCS_ACCEL_FRACTION * delta_s;
        let nudge = if magnitude <= budget { correction } else { correction.normalize(budget) };
        ms.velocity = ms.velocity.add(nudge);
        ms.accelerating = 0.0;
        ms.turn_back = false;
        ms.set_turn_to(Some(Angle::new(st.rotation.angle)));
        return;
    }
    let heading = correction.angle();
    ms.set_turn_to(Some(heading));
    ms.turn_back = false;
    let misalignment = ms.rotation.distance_to(heading).angle;
    ms.accelerating = if m::abs(misalignment) < 0.7 { 1.0 } else { 0.0 };
}

// ------------------------------------------------------------ systems

/// One row of AllFormationsQuery that is not disabled.
#[derive(Clone, Copy)]
struct Member {
    leader: Uuid,
    slot: f64,
    fighter: bool,
}

/// `formationGroupFor`'s answer for one follower: (rank, count). TS sorts
/// the members (fighters last, then by slot, stably) and maps each slot to
/// the LAST index holding it; here that index is counted directly. A slot
/// no member holds ranks as itself (`rank < 0 ? formation.slot : rank`).
fn rank_of(members: &[Member], leader: Uuid, slot: f64) -> (usize, usize) {
    let (mut count, mut others, mut below_others, mut below_fighters) = (0, 0, 0, 0);
    let (mut other_has, mut fighter_has) = (false, false);
    for g in members.iter().filter(|g| g.leader == leader) {
        count += 1;
        if g.fighter {
            below_fighters += (g.slot <= slot) as usize;
            fighter_has |= g.slot == slot;
        } else {
            others += 1;
            below_others += (g.slot <= slot) as usize;
            other_has |= g.slot == slot;
        }
    }
    let rank = if fighter_has {
        others + below_fighters - 1
    } else if other_has {
        below_others - 1
    } else {
        slot as usize
    };
    (rank, count)
}

/// TS `FormationSystem`: flies every ship in a formation to its slot.
///
/// The groups are taken once, before anybody is steered, as TS's cached
/// AllFormationsQuery is; what a row may do meanwhile is drop its own
/// FormationComponent because its leader is gone, and then the whole group's
/// leader is.
pub fn formation_system(w: &mut World, data: &Data) {
    if !w.flags.has(Flags::ESCORTS) || !w.escort.slots().iter().any(|s| s.formation.is_some()) {
        return;
    }
    thread_local! {
        static FORM_SCRATCH: std::cell::RefCell<(Vec<Member>, Vec<(Uuid, f64)>)> =
            const { std::cell::RefCell::new((Vec::new(), Vec::new())) };
    }
    let delta_s = w.time.delta_s;
    FORM_SCRATCH.with(|sc| {
        let (members, widths) = &mut *sc.borrow_mut();
        members.clear();
        widths.clear();
        for &i in &w.kinds.ships {
            let c = &w.entities[i as usize].c;
            let Some(s) = escort_of(w, c) else { continue };
            let Some(f) = &s.formation else { continue };
            if c.kind != crate::components::Kind::Ship || c.disabled.is_some() {
                continue;
            }
            members.push(Member { leader: f.leader, slot: f.slot, fighter: s.bay_fighter.is_some() });
            let fw = data.frame_width(c);
            if let Some(entry) = widths.iter_mut().find(|x| x.0 == f.leader) {
                entry.1 = m::js_max(entry.1, fw);
            } else {
                widths.push((f.leader, fw));
            }
        }
        for k in 0..w.kinds.ships.len() {
            let i = w.kinds.ships[k] as usize;
            let c = &w.entities[i].c;
            let Some(s) = escort_of(w, c) else { continue };
            let Some(mut f) = s.formation else { continue };
            let Some(p) = c.parts.map(|p| w.ship_parts.get(p)) else { continue };
            let (Some(_), Some(physics)) = (c.movement.as_ref(), p.ship_physics.as_ref()) else { continue };
            let (was_carried, was_joining) = (f.carried, f.joining);
            f.carried = false;
            f.joining = false;
            let busy = match &s.command {
                None => p.npc.as_ref().is_some_and(|n| off_formation_business(n.mode)),
                Some(cmd) => !cmd.keeps_formation(),
            };
            if c.disabled.is_some() || crate::systems::player_escorts::landing(w, c) // player-escorts-track hook
                || crate::systems::travel::jumping(w, c) || busy {
                escort_mut(w, i).formation = Some(f);
                continue;
            }
            let Some((leader_ms, leader_c)) = w.get(f.leader).and_then(|l| l.c.movement.map(|ms| (ms, &l.c))) else {
                escort_mut(w, i).formation = None;
                continue;
            };
            let (rank, count) = rank_of(members, f.leader, f.slot);
            let siblings = widths.iter().find(|x| x.0 == f.leader).map_or(0.0, |x| x.1);
            let frame_width = m::js_max(data.frame_width(leader_c), siblings);
            let physics = *physics;
            let (acceleration, turn_rate) = (physics.acceleration(),
                crate::systems::npc::uncharged_turn_rate(physics.turn_rate()));
            let mp = c.physics;
            // npc/lost_leader.ts: it may fly to a point instead of its station.
            if w.flags.has(Flags::CLOAKS) && p.npc.is_some() && crate::systems::lost_leader::hop(w, i, f.leader, &physics) {
                escort_mut(w, i).formation = Some(f);
                continue;
            }
            f.carried = was_carried;
            f.joining = was_joining && !was_carried;
            let station = Station {
                position: leader_ms.position, velocity: leader_ms.velocity, rotation: leader_ms.rotation,
                rank, count, spacing: formation_spacing(frame_width),
            };
            steer_formation(w.entities[i].c.movement.as_mut().unwrap(), &station, &mut f, acceleration,
                turn_rate, delta_s,
                mp.filter(|p| p.movement_type == MovementType::Inertialess).map(|p| p.acceleration));
            if f.carried {
                f.joining = false;
            }
            escort_mut(w, i).formation = Some(f);
        }
    });
}

/// TS `FormationCarrySystem`: a carried follower may keep its leader's
/// speed, and one joining may close at the leader's speed plus its own.
pub fn formation_carry_system(w: &mut World) {
    if !w.escort.slots().iter().any(|s| s.formation.is_some_and(|f| f.carried || f.joining)) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(f) = formation_of(w, c) else { continue };
        let (Some(ms), Some(mp)) = (c.movement.as_ref(), c.physics.as_ref()) else { continue };
        let max = if f.carried {
            m::js_max(mp.max_velocity, ms.velocity.length())
        } else if f.joining {
            let Some(leader) = w.get(f.leader).and_then(|l| l.c.movement.as_ref()) else { continue };
            let own = w.parts(c).and_then(|p| p.ship_physics.as_ref()).map_or(mp.max_velocity, |p| p.speed());
            // formationJoinSpeedCap
            m::js_max(mp.max_velocity, leader.velocity.length() + own)
        } else {
            continue;
        };
        w.entities[i].c.physics.as_mut().unwrap().max_velocity = max;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_are_the_last_index_of_the_sorted_slots() {
        // The TS way, literally (formationRanks + rankBySlot.set).
        let reference = |ms: &[Member], slot: f64| -> (usize, usize) {
            let mut v: Vec<Member> = ms.to_vec();
            v.sort_by(|a, b| (a.fighter as u8).cmp(&(b.fighter as u8)).then(a.slot.partial_cmp(&b.slot).unwrap()));
            (v.iter().rposition(|x| x.slot == slot).unwrap_or(slot as usize), v.len())
        };
        let leader = Uuid::Genesis(0);
        let sets: [&[(f64, bool)]; 5] = [
            &[(0.0, false), (1.0, false), (2.0, true)],
            &[(3.0, true), (0.0, true), (1.0, false), (4.0, false)],
            &[(0.0, false), (0.0, true), (0.0, true), (2.0, false), (2.0, false)],
            &[(7.0, true)],
            &[],
        ];
        for set in sets {
            let ms: Vec<Member> = set.iter().map(|&(slot, fighter)| Member { leader, slot, fighter }).collect();
            for slot in 0..9 {
                assert_eq!(rank_of(&ms, leader, slot as f64), reference(&ms, slot as f64), "{:?} slot {}", set, slot);
            }
        }
    }

    #[test]
    fn cells_past_the_measured_layouts() {
        assert_eq!(formation_cell(0, 1), (1, -1));
        assert_eq!(formation_cell(2, 3), (2, 0));
        assert_eq!(formation_cell(11, 14), (4, 2));
        // 13 falls back to the 11 layout, then to the fill cells.
        assert_eq!(formation_cell(11, 13), fill_cell(11));
        assert_eq!(fill_cell(4), (2, 0));
        assert_eq!(fill_cell(5), (3, -1));
        assert_eq!(fill_cell(9), (4, 0));
        assert_eq!(fill_cell(10), (4, -2));
    }

    /// formationSlotPosition(new Position(100, -9990), new Angle(1.25), slot,
    /// formationSpacing(80), 4) on the TS engine; some of them past the wrap.
    #[test]
    fn fleet_stations_match_ts() {
        let layout = FleetLayout { spacing: formation_spacing(80.0), count: 4 };
        let ts = [(40.324710461361974, 9980.091141471472), (70.09114147147193, -9930.324710461362),
            (-19.350579077283328, 9950.182282942944), (40.18228294294386, -9870.649420922717)];
        for (slot, &(x, y)) in ts.iter().enumerate() {
            let p = layout.station(Position::new(100.0, -9990.0), Angle::new(1.25), slot);
            assert_eq!((p.x(), p.y()), (x, y), "slot {}", slot);
        }
    }
}
