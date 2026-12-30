//! Who damaged, disabled and killed whom: reputation/reputation_plugin.ts
//! DamageAttributionSystem, KillCreditSystem, DisableCreditSystem,
//! AttributionResetSystem. What a credit does to a pilot (combat rating,
//! legal records, ranks) is crate::systems::reputation's.

use crate::components::Components;
use crate::data::Data;
use crate::groups::{ShipStatus, TravelState};
use crate::systems::reputation::{self, Crime};
use crate::world::{Uuid, World};
use serde_json::Value;

/// TS `DamageAttribution` ('DamageAttribution'); every key optional.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Attribution {
    pub root: Option<Uuid>,
    pub kill_credited: Option<bool>,
    pub disable_credited: Option<bool>,
    pub disable_charged_to: Option<Uuid>,
    pub disabled_at_hit: Option<bool>,
}

impl Attribution {
    pub fn parse(v: &Value, name: &str, data: &Data) -> Result<Attribution, String> {
        let u = |k: &str| super::uuid_of(data, &v[k], &format!("{}: DamageAttribution.{}", name, k));
        Ok(Attribution {
            root: u("root")?,
            kill_credited: v["killCredited"].as_bool(),
            disable_credited: v["disableCredited"].as_bool(),
            disable_charged_to: u("disableChargedTo")?,
            disabled_at_hit: v["disabledAtHit"].as_bool(),
        })
    }
}

/// TS `DamageAttributionSystem` (DamagedEvent handler; ShipData on the
/// target), with already-resolved target and damager indices.
pub fn damage_attribution_at(w: &mut World, target: Uuid, i: usize, di: Option<usize>) {
    if w.entities[i].c.ship.is_none() {
        return;
    }
    let Some(d) = di else { return };
    let dc = &w.entities[d].c;
    let Some(root) = dc.firing_group.or(dc.source) else { return };
    if root == target {
        return;
    }
    let disabled = w.entities[i].c.disabled.is_some();
    let a = w.group_or_insert::<ShipStatus>(i).attribution.get_or_insert(Attribution::default());
    a.root = Some(root);
    a.disabled_at_hit = Some(disabled);
}

/// TS `KillCreditSystem` (ZeroArmorEvent handler; ShipData).
pub fn kill_credit_system(w: &mut World, data: &Data, target: Uuid) {
    let Some(i) = w.index_of(target) else { return };
    let c = &w.entities[i].c;
    if c.ship.is_none() || attribution(w, c).is_some_and(|a| a.kill_credited == Some(true))
        || crate::systems::combat::armor_fully_restored(c.armor) {
        return;
    }
    let a = w.group_or_insert::<ShipStatus>(i).attribution.get_or_insert(Attribution::default());
    a.kill_credited = Some(true);
    // ---- missions track
    let (root, charged) = (a.root, a.disable_charged_to);
    if w.pilots.is_empty() {
        return;
    }
    let c = &w.entities[i].c;
    let Some(root) = root.filter(|r| w.get(*r).is_some() && !defence_fleet_ship(w, c)) else { return };
    let (ship, govt) = (c.ship.expect("a ship"), c.govt);
    reputation::credit_kill(w, root, data.ship_ai[ship as usize].strength);
    if let Some(g) = govt {
        let crimes = [Crime::Disable, Crime::Kill];
        reputation::charge_crime(w, data, root, g, if charged == Some(root) { &crimes[1..] } else { &crimes });
    }
}

fn attribution<'a>(w: &'a World, c: &Components) -> Option<&'a Attribution> {
    w.group::<ShipStatus>(c).and_then(|s| s.attribution.as_ref())
}

/// TS `isDefenceFleetShip` (ship/stellar_defender.ts): a stellar's defence
/// ship, or a fighter whose carrier (its Source) is one.
fn defence_fleet_ship(w: &World, c: &Components) -> bool {
    let defends = |c: &Components| w.group::<TravelState>(c).is_some_and(|t| t.stellar_defender.is_some());
    defends(c) || c.source.and_then(|s| w.get(s)).is_some_and(|s| defends(&s.c))
}

/// TS `DisableCreditSystem` (args DamageAttribution, Optional Disabled,
/// Armor, Govt).
pub fn disable_credit_system(w: &mut World, data: &Data) {
    for k in 0..w.kinds.ships.len() {
        let e = &w.entities[w.kinds.ships[k] as usize];
        let Some(h) = e.c.status else { continue };
        let Some(a) = w.ship_status.get(h).attribution else { continue };
        let mut n = a;
        let mut charged = None;
        if e.c.disabled.is_none() {
            if a.disable_credited == Some(true) {
                n.disable_credited = Some(false);
            }
            n.disable_charged_to = None;
        } else {
            if a.disable_credited == Some(true) || a.kill_credited == Some(true)
                || e.c.armor.is_none_or(|x| x.current <= 0.0) {
                continue;
            }
            n.disable_credited = Some(true);
            if a.disabled_at_hit != Some(true) && e.c.govt.is_some() && a.root.is_some_and(|r| w.get(r).is_some())
                && !defence_fleet_ship(w, &e.c) {
                n.disable_charged_to = a.root;
                charged = a.root.zip(e.c.govt);
            }
        }
        if n != a {
            w.ship_status.get_mut(h).attribution = Some(n);
        }
        if let Some((root, govt)) = charged { // missions-track hook
            reputation::charge_crime(w, data, root, govt, &[Crime::Disable]);
        }
    }
}

/// TS `AttributionResetSystem` (DeathEvent handler).
pub fn attribution_reset_system(w: &mut World, target: Uuid) {
    let Some(i) = w.index_of(target) else { return };
    if let Some(s) = w.group_mut::<ShipStatus>(i) {
        s.attribution = None;
    }
}
