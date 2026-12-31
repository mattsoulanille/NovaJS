use super::leave::{self, Transition};
use super::orders::{escort_command_input, EscortType};
use super::pool::{self, Hold, How};
use super::*;
use crate::groups::PlayerState;
use crate::reused::{CargoKey, PeerNo};
use crate::systems::bays::BayFighter;
use crate::systems::player::{key, KeyState};
use crate::systems::travel::JumpStage;

const PLAYER: Uuid = Uuid::Genesis(0);
const PLANET: Uuid = Uuid::Named(0);

fn data() -> Data {
    let mut d = Data { instance: "nova:128".into(),
        genesis_names: (0..9).map(|k| format!("ship{}", k)).collect(),
        cargo_keys: ["cargo:0", "cargo:1", "cargo:2", "mission:nova:700", "mission:nova:701"].map(String::from).into_iter().collect(), ..Default::default() };
    d.names.add("planet nova:128".into());
    // Shïp 0 is a freighter (InherentAI 1), shïp 1 a warship.
    *d.edit() = crate::tables::GameTables { stage: crate::data::Stage::PlayerEscorts, ship_ids: vec!["nova:128".into(), "nova:129".into()],
        escort_types: vec![EscortType { explicit: None, inherent_ai: 1 }, EscortType { explicit: None, inherent_ai: 3 }], ..Default::default() };
    d
}

fn at(x: f64) -> MovementState {
    MovementState::new(Position::new(x, 0.0), Vec2::new(0.0, 0.0), Angle::new(0.0),
        0.0, false, 0.0, TurnTo::Absent, None, None)
}

fn world() -> World {
    let time = crate::world::Time { time: 1000.0, delta_s: 1.0 / 60.0, delta_ms: 1000.0 / 60.0, frame: 60.0 };
    World::new(time, 1000.0 / 60.0, m::Random { a: 1, b: 2, c: 3, d: 4 }, 0, 0)
}

fn add(w: &mut World, k: u32, ship: usize, fuel: f64, cargo: &[(CargoKey, f64)]) -> usize {
    let mut c = Components::new(Kind::Ship);
    c.ship = Some(ship as _);
    c.movement = Some(at(k as f64 * 100.0));
    c.target = Some(None);
    let mut parts = ShipParts::EMPTY;
    let mut physics = ShipPhysics { num: [0.0; PHYS_NUM_KEYS.len()], flag: [false; PHYS_FLAG_KEYS.len()] };
    physics.num[phys::FREE_CARGO] = 100.0;
    parts.ship_physics = Some(physics);
    parts.fuel = Some(Stat { current: fuel, recharge: 0.0, max: fuel, min: 0.0 });
    parts.cargo = Some(Cargo::from_slice(&hold(0.0, cargo).cargo, &mut w.ship_parts.spill.cargo));
    w.insert_with_parts(Uuid::Genesis(k), c, parts)
}

/// The player (ship0) and `n` hired escorts, freighters with fuel.
fn fleet(n: u32) -> World {
    let mut w = world();
    let p = add(&mut w, 0, 1, 400.0, &[]);
    w.group_or_insert::<PlayerState>(p).peer = Some(PeerNo(0));
    for k in 1..=n {
        let i = add(&mut w, k, 0, 400.0, &[]);
        let s = escort_mut(&mut w, i);
        s.formation = Some(Formation { leader: PLAYER, slot: k as f64 - 1.0, rcs: None, carried: false, joining: false });
        s.command = Some(EscortCommand::of(Command::Formation));
        w.entities[i].c.firing_group = Some(PLAYER);
    }
    w
}

fn i(w: &World, k: u32) -> usize {
    w.index_of(Uuid::Genesis(k)).unwrap_or_else(|| panic!("ship{} is gone", k))
}

fn marker(w: &World, k: u32) -> Option<Marker> {
    marker_of(w, &w.entities[i(w, k)].c)
}

fn make_fighter(w: &mut World, k: u32, fuel: f64) {
    let i = i(w, k);
    escort_mut(w, i).bay_fighter = Some(BayFighter { bay: crate::reused::Id::Here(0), ammo_outfit: None, launch_brake: false, launch_coast: None });
    w.entities[i].c.source = Some(PLAYER);
    w.entities[i].c.owner = Some(PLAYER);
    let h = w.entities[i].c.parts.unwrap();
    w.ship_parts.get_mut(h).fuel = Some(Stat { current: fuel, recharge: 0.0, max: fuel, min: 0.0 });
}

// ------------------------------------------------------------ the pool (ship/fleet_pool_test.ts)

const FOOD: CargoKey = CargoKey(0);
const IND: CargoKey = CargoKey(1);
const MED: CargoKey = CargoKey(2);
const MISSION: CargoKey = CargoKey(3);
const MISSION_2: CargoKey = CargoKey(4);

fn hold(capacity: f64, cargo: &[(CargoKey, f64)]) -> Hold {
    let mut c = Vec::new();
    for &(k, t) in cargo {
        pool::add_tons(&mut c, k, t);
    }
    Hold { capacity, cargo: c }
}

fn free(h: &Hold) -> f64 {
    h.capacity - pool::used(&h.cargo)
}

fn goods(d: &Data, holds: &[Hold]) -> [Option<f64>; 3] {
    [FOOD, IND, MED].map(|k| pool::manifest(d, holds, k))
}

#[test]
fn the_pool_fills_the_escorts_first_and_drains_the_ship_first() {
    let d = data();
    let mut holds = [hold(200.0, &[]), hold(50.0, &[]), hold(30.0, &[])];
    assert_eq!(pool::add(&d, &mut holds, FOOD, 70.0), 70.0);
    assert_eq!(free(&holds[0]), 200.0);
    for left in [200.0, 190.0, 180.0] {
        assert_eq!(pool::add(&d, &mut holds, FOOD, 10.0), 10.0);
        assert_eq!(free(&holds[0]), left);
    }
    pool::add(&d, &mut holds, MED, 20.0);
    assert_eq!([free(&holds[0]), free(&holds[1]), free(&holds[2])], [160.0, 0.0, 0.0]);
    // The ship gets its room back first, whichever good goes.
    for left in [170.0, 180.0, 190.0] {
        assert_eq!(pool::remove(&d, &mut holds, FOOD, 10.0), 10.0);
        assert_eq!(free(&holds[0]), left);
    }
    for _ in 0..2 {
        assert_eq!(pool::remove(&d, &mut holds, MED, 10.0), 10.0);
        assert_eq!(free(&holds[0]), 200.0);
    }
    assert_eq!(goods(&d, &holds), [Some(70.0), None, None]);
}

#[test]
fn mission_cargo_stays_in_the_players_hold() {
    let d = data();
    let mut holds = [hold(100.0, &[(MISSION, 40.0), (FOOD, 30.0)]), hold(20.0, &[])];
    assert_eq!(pool::add(&d, &mut holds, MISSION_2, 70.0), 30.0);
    assert_eq!(pool::remove(&d, &mut holds, MISSION_2, 30.0), 30.0);
    // Taking a good re-stows what is left of the others.
    assert_eq!(pool::remove(&d, &mut holds, FOOD, 5.0), 5.0);
    assert_eq!(pool::manifest(&d, &holds, MISSION), Some(40.0));
    assert_eq!([free(&holds[0]), free(&holds[1])], [55.0, 0.0]);
}

#[test]
fn a_leaving_escort_takes_its_share() {
    let d = data();
    let fill = || {
        let mut h = [hold(200.0, &[]), hold(50.0, &[]), hold(30.0, &[])];
        for (k, t) in [(FOOD, 21.0), (IND, 14.0), (MED, 35.0)] {
            pool::add(&d, &mut h, k, t);
        }
        h
    };
    let [ship, mut red, mut blue] = fill();
    let mut staying = [ship, blue];
    pool::leave_pool(&d, &mut staying, &mut red, How::Released);
    assert_eq!(goods(&d, &staying), [Some(18.0), Some(12.0), Some(29.0)]);
    assert_eq!([free(&staying[0]), free(&staying[1]), pool::used(&red.cargo)], [171.0, 0.0, 11.0]);
    blue = staying[1].clone();
    let mut ship = [staying[0].clone()];
    pool::leave_pool(&d, &mut ship, &mut blue, How::Released);
    assert_eq!(goods(&d, &ship), [Some(16.0), Some(11.0), Some(26.0)]);
    assert_eq!(free(&ship[0]), 147.0);
    // One destroyed: floor(held x staying / the fleet's).
    let [ship, mut red, blue] = fill();
    let mut staying = [ship, blue];
    pool::leave_pool(&d, &mut staying, &mut red, How::Lost);
    assert_eq!(goods(&d, &staying), [Some(17.0), Some(11.0), Some(28.0)]);
}

#[test]
fn a_disabled_freighter_takes_its_share_once() {
    let (d, mut w) = (data(), fleet(2));
    mark_player_escorts(&mut w);
    let mut f = pool::flight_fleet(&w, &d, PLAYER, None).unwrap();
    assert_eq!(f.holds.len(), 3);
    pool::add(&d, &mut f.holds, FOOD, 90.0);
    f.write_back(&mut w);
    let one = i(&w, 1);
    pool::escort_disabled(&mut w, &d, one);
    w.entities[one].c.disabled = Some(Disabled::new(None));
    let left = |w: &World| pool::manifest(&d, &pool::flight_fleet(w, &d, PLAYER, None).unwrap().holds, FOOD);
    assert_eq!(left(&w), Some(60.0));
    pool::escort_death(&mut w, &d, Uuid::Genesis(1));
    assert_eq!(left(&w), Some(60.0));
    // A warship's hold is not the fleet's.
    let two = i(&w, 2);
    w.entities[two].c.ship = Some(1);
    assert_eq!(left(&w), None);
}

// ------------------------------------------------------------ marks, payroll, identity

#[test]
fn escorts_of_escorts_are_the_players() {
    let (d, mut w) = (data(), fleet(3));
    let sub = i(&w, 3);
    escort_mut(&mut w, sub).formation.as_mut().unwrap().leader = Uuid::Genesis(1);
    before_formation(&mut w, &d);
    assert_eq!(marker(&w, 3).map(|m| (m.player, m.parent)), Some((PLAYER, Some(Uuid::Genesis(1)))));
    assert_eq!(marker(&w, 0), None);
    // Two that follow each other are nobody's.
    let mut w = fleet(2);
    for (k, l) in [(1, 2), (2, 1)] {
        let j = i(&w, k);
        escort_mut(&mut w, j).formation.as_mut().unwrap().leader = Uuid::Genesis(l);
    }
    before_formation(&mut w, &d);
    assert!(!any(&w));
}

#[test]
fn a_mark_moves_with_its_deal() {
    let mut w = fleet(1);
    let old = Marker { player: Uuid::Genesis(7), parent: None, detached: Some(true), provenance: Some(Provenance::Captured),
        deal: Deal::Sale };
    let one = i(&w, 1);
    fleet_mut(&mut w, one).marker = Some(old);
    mark_player_escorts(&mut w);
    assert_eq!(marker(&w, 1), Some(Marker { player: PLAYER, parent: Some(PLAYER), ..old }));
}

#[test]
fn captured_ships_and_fighters_draw_no_wage() {
    let (d, mut w) = (data(), fleet(4));
    make_fighter(&mut w, 1, 0.0);
    mark_player_escorts(&mut w);
    let two = i(&w, 2);
    fleet_mut(&mut w, two).marker.as_mut().unwrap().provenance = Some(Provenance::Captured);
    let three = i(&w, 3);
    w.entities[three].c.ship = Some(1);
    escort_payroll(&mut w, &d);
    let pay = |w: &World| fleet_of(w, &w.entities[i(w, 0)].c).and_then(|f| f.payroll.as_ref()).map(|p| p.of(&w.fleet.spill.ids).to_vec());
    assert_eq!(pay(&w), Some(vec![0, 1]));
    for k in [3, 4] {
        w.remove(Uuid::Genesis(k));
    }
    escort_payroll(&mut w, &d);
    assert_eq!(pay(&w), Some(vec![]));
}

#[test]
fn of_two_copies_one_stays() {
    let mut d = data();
    d.player.peers = ["alice", "bea", SIMS, ""].map(String::from).into_iter().collect();
    // Nobody's: a ship that has no owner, and a fighter that an NPC launched.
    const NONE: u16 = 90;
    const LAUNCHED: u16 = 91;
    let run = |ids: [Option<u32>; 3], owners: [u16; 3]| {
        let mut w = fleet(3);
        mark_player_escorts(&mut w);
        for k in 1..=3 {
            let j = i(&w, k);
            let f = fleet_mut(&mut w, j);
            f.identity = ids[k as usize - 1].map(|k| Identity { of: Uuid::Genesis(k), stamp: None });
            f.owner = Some(PeerNo(owners[k as usize - 1] as u32)).filter(|_| owners[k as usize - 1] != NONE && owners[k as usize - 1] != LAUNCHED);
            escort_mut(&mut w, j).launched = owners[k as usize - 1] == LAUNCHED;
        }
        escort_identity(&mut w, &d);
        (1..=3).filter(|&k| w.index_of(Uuid::Genesis(k)).is_some()).collect::<Vec<u32>>()
    };
    assert_eq!(run([None, None, None], [0; 3]), [1, 2, 3]);
    // The one that has kept its uuid; else the first by uuid.
    assert_eq!(run([Some(3), None, None], [0; 3]), [2, 3]);
    assert_eq!(run([None, Some(8), Some(8)], [0; 3]), [1, 2]);
    // Another owner's is another escort.
    assert_eq!(run([Some(3), None, None], [1, 0, 0]), [1, 2, 3]);
    assert_eq!(run([Some(3), None, None], [NONE, 0, LAUNCHED]), [1, 2, 3]);
    // The key is the owner's name: peers may be called 'sim', or nothing at all.
    assert_eq!(run([Some(3), None, None], [2, 0, LAUNCHED]), [2, 3]);
    assert_eq!(run([Some(3), None, None], [3, 0, NONE]), [2, 3]);
}

/// `newEscortIdentity`, `isOriginalOf` (player_escort_test.ts has the same cases).
#[test]
fn an_identity_is_the_uuid_and_when_a_room_gave_it() {
    let mut d = data();
    let rng = detmath::Random { a: 0, b: 1, c: 0xdead_beef, d: u32::MAX };
    let stamp = "@92.0000000000000001deadbeefffffffff";
    // (`any_uuid` gives each kind of uuid: of the genesis, a fighter's, one that is not here.)
    for (uuid, minted) in [("ship3", false), ("5f0c-v4", false), ("nova:128:npc:900", true), ("nova:128:bay:ship1:4", true), ("nova:130:npc:7", true)] {
        let of = any_uuid(uuid, &mut d);
        let id = Identity::new(&d, of, 92.0, &rng);
        assert_eq!(id.text(&d), if minted { format!("{uuid}{stamp}") } else { uuid.into() });
        assert_eq!(Identity::parse(&id.text(&d), &mut d), id);
        assert!(is_original_of(&id.text(&d), uuid) && is_original_of(uuid, uuid));
    }
    // Texts that no room writes stay what they are, and are no stamp.
    for text in ["ship3@92.0000000000000001deadbeefffffffff", "nova:128:npc:900@092.0000000000000001deadbeefffffffff", "nova:128:npc:900@92.0000000000000001DEADBEEFffffffff",
        "nova:128:npc:900@92.0000000000000001deadbeefffffff", "nova:128:npc:900@.0000000000000001deadbeefffffffff", "nova:128:npc:900@+92.0000000000000001deadbeefffffffff", "nova:128:npc:900@", "@", ""] {
        let id = Identity::parse(text, &mut d);
        assert_eq!((id.stamp, id.text(&d).as_str()), (None, text));
    }
    let long = format!("nova:128:npc:900@{}.ffffffffffffffffffffffffffffffff", u64::MAX);
    let id = Identity::parse(&long, &mut d);
    assert_eq!((id.stamp.map(|s| s.frame), id.text(&d)), (Some(u64::MAX), long));
    // A uuid that only begins like it is another's.
    let id = format!("nova:128:npc:900{stamp}");
    assert!(!is_original_of(&id, "nova:128:npc:90") && !is_original_of(&id, "nova:128:npc:9001") && !is_original_of(&id, "up1"));
}

/// peer_departure.ts deletes the `MultiplayerData` of a fighter that is in no
/// fleet: it is not 'sim''s then, as a fighter launched without an owner is.
#[test]
fn a_disowned_fighter_is_nobodys() {
    let mut d = data();
    d.player.peers = ["alice", "bea"].map(String::from).into_iter().collect();
    let mut w = fleet(3);
    mark_player_escorts(&mut w);
    let hailed = |w: &World, k: u32| {
        crate::systems::player::own_fleet::anothers(w, &d, &w.entities[i(w, k)].c, PLAYER, Some(PeerNo(0)))
    };
    for k in 1..=2 {
        let j = i(&w, k);
        escort_mut(&mut w, j).launched = true;
        set_owner(&mut w, &d, j, None);
    }
    assert!(sims(&w, &w.entities[i(&w, 1)].c) && hailed(&w, 1));
    let j = i(&w, 1);
    set_owner(&mut w, &d, j, Some(PeerNo(1)));
    assert!(!sims(&w, &w.entities[j].c) && hailed(&w, 1));
    disown(&mut w, j);
    assert_eq!(owner_of(&w, &w.entities[j].c), None);
    assert!(!sims(&w, &w.entities[j].c) && !hailed(&w, 1));
    // escortCopyKey: {owner: 'sim'} and none are two owners, so both stay.
    fleet_mut(&mut w, j).identity = Some(Identity { of: Uuid::Genesis(2), stamp: None });
    escort_identity(&mut w, &d);
    assert!(w.index_of(Uuid::Genesis(1)).is_some() && w.index_of(Uuid::Genesis(2)).is_some());
}

#[test]
fn an_escort_falls_in_when_its_player_is_back() {
    let (d, mut w) = (data(), fleet(2));
    before_formation(&mut w, &d);
    let away = w.remove(PLAYER);
    assert!(away);
    escort_reattach(&mut w, &d);
    assert_eq!(marker(&w, 1).unwrap().detached, Some(true));
    let (one, two) = (i(&w, 1), i(&w, 2));
    escort_mut(&mut w, one).formation = None;
    escort_mut(&mut w, one).command = None;
    fleet_mut(&mut w, one).landing = Some(PLANET);
    fleet_mut(&mut w, two).landing = Some(PLANET);
    escort_mut(&mut w, two).command = Some(EscortCommand::of(Command::ReturnToBay));
    escort_mut(&mut w, two).formation = None;
    let p = add(&mut w, 0, 1, 400.0, &[]);
    w.group_or_insert::<PlayerState>(p).peer = Some(PeerNo(0));
    escort_reattach(&mut w, &d);
    let s = |w: &World, k: u32| *escort_of(w, &w.entities[i(w, k)].c).unwrap();
    assert_eq!(s(&w, 1).formation.map(|f| (f.leader, f.slot)), Some((PLAYER, 0.0)));
    assert_eq!(s(&w, 1).command, Some(EscortCommand::of(Command::Formation)));
    assert_eq!(s(&w, 2).formation, None);
    for k in [1, 2] {
        assert!(!landing(&w, &w.entities[i(&w, k)].c));
        assert_eq!(marker(&w, k).unwrap().detached, Some(false));
    }
}

// ------------------------------------------------------------ orders

#[test]
fn an_order_reaches_the_selected_escorts() {
    let (d, mut w) = (data(), fleet(3));
    make_fighter(&mut w, 1, 0.0);
    let two = i(&w, 2);
    w.entities[two].c.ship = Some(1);
    let press = |w: &mut World, keys: &[u128], target: Option<Uuid>| {
        let p = i(w, 0);
        w.entities[p].c.target = Some(target);
        let mut c = crate::systems::player::Controls::default();
        for &k in keys {
            c.set(k, KeyState::Start);
        }
        w.group_or_insert::<PlayerState>(p).controls = Some(c);
        escort_command_input(w, &d, PLAYER);
        [1, 2, 3].map(|k| escort_of(w, &w.entities[i(w, k)].c).unwrap().command.unwrap())
    };
    use Command::*;
    let of = |c: [Command; 3]| c.map(EscortCommand::of);
    // ship1 is a fighter, ship2 of the middle sort, ship3 a freighter.
    assert_eq!(press(&mut w, &[key::HOLD_POSITION, key::ESCORT_SELECT_FIGHTERS], None), of([HoldPosition, Formation, Formation]));
    assert_eq!(press(&mut w, &[key::DEFEND, key::ESCORT_SELECT_MEDIUM], None), of([HoldPosition, Defend, Formation]));
    assert_eq!(press(&mut w, &[key::FORMATION, key::ESCORT_SELECT_WARSHIPS], None), of([HoldPosition, Defend, Formation]));
    // Two selectors at once select nothing in particular.
    assert_eq!(press(&mut w, &[key::HOLD_POSITION, key::ESCORT_SELECT_FIGHTERS, key::ESCORT_SELECT_MEDIUM], None),
        of([HoldPosition; 3]));
    let foe = Uuid::Genesis(8);
    let attack = EscortCommand { target: Some(foe), ..EscortCommand::of(Attack) };
    assert_eq!(press(&mut w, &[key::ATTACK], Some(foe)), [attack; 3]);
    // Without a target an attack order stands as it is.
    assert_eq!(press(&mut w, &[key::ATTACK], None), [attack; 3]);
    press(&mut w, &[key::DEFEND], None);
    assert_eq!(press(&mut w, &[key::ATTACK], None), [EscortCommand { untargeted: true, ..EscortCommand::of(Attack) }; 3]);
}

#[test]
fn turrets_are_held_to_the_players_target() {
    let (d, mut w) = (data(), fleet(1));
    before_formation(&mut w, &d);
    assert_eq!(orders::restricted_to(&w, Some(PLAYER)), None);
    let p = i(&w, 0);
    fleet_mut(&mut w, p).restrict_turrets = Some(true);
    assert_eq!(orders::restricted_to(&w, Some(PLAYER)), Some(None));
    w.entities[p].c.target = Some(Some(Uuid::Genesis(8)));
    assert_eq!(orders::restricted_to(&w, Some(PLAYER)), Some(Some(Uuid::Genesis(8))));
}

// ------------------------------------------------------------ the flight to a stellar

/// `steerToStellar(movement, new Position(120, -80), 10.8, 36, 1/60)` on the
/// TS engine, `rotation` and all.
#[test]
fn the_approach_matches_ts() {
    let ts = [
        ([-1200.0, 200.0], [0.044, -0.009], 0.0, [0.08802045094320783, -0.018338088599179174], Some(1.361773383988632)),
        ([900.0, 300.0], [120.0, -60.0], 0.0, [120.0, -60.0], Some(-1.8533421813320945)),
        ([9900.0, -9800.0], [-10.0, 30.0], 2.0, [-10.043130819587532, 29.987165187900246], Some(-2.3531175768255777)),
        ([125.0, -80.0], [0.01, 0.0], 1.0, [-0.03499999999825377, 0.0], Some(-1.5707963267948966)),
        ([120.0, -80.0], [3.0, 4.0], 1.0, [2.973, 3.964], None),
    ];
    for ([x, y], [vx, vy], r, [ux, uy], turn_to) in ts {
        let mut ms = MovementState::new(Position::new(x, y), Vec2::new(vx, vy), Angle::new(r),
            0.0, true, 0.5, TurnTo::Absent, None, None);
        steer_to_stellar(&mut ms, Position::new(120.0, -80.0), 10.8, 36.0, 1.0 / 60.0);
        assert_eq!((ms.velocity.x, ms.velocity.y), (ux, uy), "from {} {}", x, y);
        let got = match ms.turn_to() { TurnTo::Angle(a) => Some(a.angle), _ => None };
        assert_eq!((got, ms.accelerating, ms.turn_back), (turn_to, 0.0, false), "from {} {}", x, y);
    }
}

// ------------------------------------------------------------ the player leaves (fighter_jump_test.ts and the
// systems' own rules; nothing in a scene reaches these yet)

fn uuids(rows: Vec<(Uuid, usize)>) -> Vec<Uuid> {
    rows.into_iter().map(|r| r.0).collect()
}

#[test]
fn who_goes_along() {
    let (d, mut w) = (data(), fleet(5));
    make_fighter(&mut w, 1, 99.0);
    make_fighter(&mut w, 2, 300.0);
    let three = i(&w, 3);
    w.entities[three].c.disabled = Some(Disabled::new(None));
    let four = i(&w, 4);
    let h = w.entities[four].c.parts.unwrap();
    w.ship_parts.get_mut(h).fuel = Some(Stat { current: 0.0, recharge: 0.0, max: 0.0, min: 0.0 });
    let g = |k: &[u32]| k.iter().map(|&k| Uuid::Genesis(k)).collect::<Vec<_>>();
    assert_eq!(uuids(leave::sweepable_escorts(&mut w, &d, PLAYER, Transition::Jump)), g(&[2, 5]));
    assert_eq!(uuids(leave::sweepable_escorts(&mut w, &d, PLAYER, Transition::Gate)), g(&[1, 2, 3, 4, 5]));
    // ... marking the ones MarkPlayerEscorts has not seen.
    assert!((1..=5).all(|k| marker(&w, k).unwrap().player == PLAYER));
}

#[test]
fn fighters_without_the_fuel_are_called_home_and_then_lost() {
    let (d, mut w) = (data(), fleet(3));
    make_fighter(&mut w, 1, 0.0);
    make_fighter(&mut w, 2, 300.0);
    leave::recall_fighters(&mut w, &d, PLAYER);
    let s = *escort_of(&w, &w.entities[i(&w, 1)].c).unwrap();
    assert!(s.returning && s.formation.is_none() && s.command == Some(EscortCommand::of(Command::ReturnToBay)));
    assert!(!escort_of(&w, &w.entities[i(&w, 2)].c).unwrap().returning);
    mark_player_escorts(&mut w);
    leave::follow_jump(&mut w, &d, PLAYER, "nova:131");
    assert_eq!(w.live().count(), 1);
}

#[test]
fn followers_begin_the_players_jump() {
    let (d, mut w) = (data(), fleet(2));
    let two = i(&w, 2);
    let h = w.entities[two].c.parts.unwrap();
    w.ship_parts.get_mut(h).ship_physics.as_mut().unwrap().flag[phys::CAN_JUMP_WITHOUT_SLOWING] = true;
    fleet_mut(&mut w, two).landing = Some(PLANET);
    let mut begun = Vec::new();
    leave::follow_jump_begin(&mut w, &d, PLAYER, 0.75, |w, i, j| begun.push((w.entities[i].uuid, j)));
    let j = |stage| leave::FollowJump { follows: PLAYER, stage, direction: 0.75 };
    assert_eq!(begun, [(Uuid::Genesis(1), j(JumpStage::Stopping)), (Uuid::Genesis(2), j(JumpStage::Aligning))]);
    assert!(!landing(&w, &w.entities[two].c));
}

#[test]
fn landing_takes_the_escorts_along_but_for_the_disabled() {
    let (d, mut w) = (data(), fleet(3));
    let one = i(&w, 1);
    w.entities[one].c.disabled = Some(Disabled::new(None));
    escort_mut(&mut w, one).returning = true;
    leave::land_order(&mut w, &d, PLAYER, PLANET);
    assert_eq!(w.live().count(), 2);
    let c = w.entities[i(&w, 1)].c.clone();
    assert!(!escort_of(&w, &c).unwrap().returning);
    assert_eq!(fleet_of(&w, &c).unwrap().landing, Some(PLANET));
    leave::follow_gate(&mut w, &d, PLAYER, PLANET);
    assert_eq!(w.live().count(), 1);
}
