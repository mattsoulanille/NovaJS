//! A player's orders to its escorts: escort_command_plugin.ts
//! `EscortCommandInputSystem`.

use super::*;
use crate::systems::player::key;

/// TS `EscortCategory`, in its order (ShipData.escortType 0-3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Fighter,
    Medium,
    Warship,
    Freighter,
}

/// What `escortCategoryOf` reads of a shïp (`EscortData::escort_types`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EscortType {
    pub explicit: Option<Category>,
    pub inherent_ai: i16,
}

impl EscortType {
    pub fn of(ship_data: &Value, inherent_ai: i16) -> EscortType {
        use Category::*;
        let t = ship_data["escortType"].as_f64();
        EscortType {
            explicit: [Fighter, Medium, Warship, Freighter].into_iter().enumerate()
                .find(|(k, _)| t == Some(*k as f64)).map(|(_, c)| c),
            inherent_ai,
        }
    }
    /// fleet_holds.ts `carriesCargo`.
    pub fn carries_cargo(&self) -> bool {
        matches!(self.inherent_ai, 1 | 2)
    }
}

/// `escortCategoryOf`.
fn category(t: Option<&EscortType>, bay_launched: bool) -> Category {
    match t.and_then(|t| t.explicit) {
        Some(c) => c,
        None if bay_launched => Category::Fighter,
        None if t.is_some_and(|t| t.inherent_ai == 1) => Category::Freighter,
        None => Category::Medium,
    }
}

const SELECTORS: [(u128, Category); 4] = [
    (key::ESCORT_SELECT_FIGHTERS, Category::Fighter), (key::ESCORT_SELECT_MEDIUM, Category::Medium),
    (key::ESCORT_SELECT_WARSHIPS, Category::Warship), (key::ESCORT_SELECT_FREIGHTERS, Category::Freighter),
];
const COMMANDS: [(u128, Command); 5] = [
    (key::ATTACK, Command::Attack), (key::DEFEND, Command::Defend), (key::FORMATION, Command::Formation),
    (key::HOLD_POSITION, Command::HoldPosition), (key::RETURN_TO_BAY, Command::ReturnToBay),
];

/// TS `EscortCommandInputSystem` on `uuid`'s ShipControlEvent.
pub fn escort_command_input(w: &mut World, data: &Data, uuid: Uuid) {
    if !data.stage.has_player_escorts() {
        return;
    }
    let Some(i) = w.index_of(uuid) else { return };
    let c = &w.entities[i].c;
    let Some(controls) = w.group::<crate::groups::PlayerState>(c).and_then(|p| p.controls) else { return };
    let Some(target) = c.target else { return };
    if controls.started(key::ESCORT_RESTRICT_FIRE) {
        let f = fleet_mut(w, i);
        f.restrict_turrets = Some(!f.restrict_turrets.unwrap_or(false));
    }
    let Some(&(_, action)) = COMMANDS.iter().find(|(k, _)| controls.started(*k)) else { return };
    let mut selected = SELECTORS.iter().filter(|(k, _)| controls.started(*k));
    let only = match (selected.next(), selected.next()) {
        (Some(&(_, c)), None) => Some(c),
        _ => None,
    };
    for k in 0..w.kinds.ships.len() {
        let j = w.kinds.ships[k] as usize;
        let c = &w.entities[j].c;
        let s = escort_of(w, c);
        let of_mission = crate::systems::missions::mission_ship(w, c); // missions-track hook
        let current = match (s.and_then(|s| s.command), of_mission) { // `commandable`
            (Some(c), _) => Some(c),
            (None, Some(m)) if !m.aux && !m.untethered => None,
            _ => continue,
        };
        if crate::systems::escorts::escort_parent(w, c) != Some(uuid) {
            continue;
        }
        let kind = || category(c.ship.map(|s| &data.escort_types[s as usize]), s.is_some_and(|s| s.bay_fighter.is_some()));
        if only.is_some_and(|only| kind() != only) {
            continue;
        }
        let desired = if action == Command::Attack {
            // attackNamedVictim
            let named = current.filter(|c| c.command == Command::Attack)
                .and_then(|c| if c.untargeted { c.named } else { c.target });
            match target {
                None if current.is_some_and(|c| c.command == Command::Attack) => continue,
                Some(t) if named == Some(t) => continue,
                None => EscortCommand { untargeted: true, ..EscortCommand::of(action) },
                Some(_) => EscortCommand { target, ..EscortCommand::of(action) },
            }
        } else {
            EscortCommand::of(action)
        };
        // standDown of a mission's escort: back to protecting. missions-track hook
        let stands_down = of_mission.is_some() && matches!(action, Command::Formation | Command::ReturnToBay);
        if !stands_down || s.is_some() {
            escort_mut(w, j).command = (!stands_down).then_some(desired);
        }
    }
    npc::forget_hit_facts();
}

/// EscortOrders of the escort's root (`rootEntity`): Some(the one ship its
/// formation turrets may fire at, if any) while the player holds them to its
/// own target.
pub fn restricted_to(w: &World, root: Option<Uuid>) -> Option<Option<Uuid>> {
    if !any(w) {
        return None;
    }
    let c = &w.get(root?)?.c;
    (fleet_of(w, c)?.restrict_turrets == Some(true)).then(|| c.target.flatten())
}
