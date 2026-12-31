//! What an NPC plunderer (gövt Flags 0x1000, AI 3) spares and takes of a
//! pilot's ship: combat/plunder_spare.ts, npc/npc_plunder.ts
//! `npcPlunderCredits` / `npcPlunderCargoPlan`, and the player's branch of
//! npc/npc_plunder_board.ts.

use crate::reused::CargoKey;
use super::cargo;
use crate::components::*;
use crate::data::Data;
use crate::groups::NpcExtra;
use crate::systems::player_escorts::pool;
use crate::systems::{ai2, npc};
use crate::world::{Uuid, World};
use detmath as m;

const NPC_PLUNDER_ARMOR_FLOOR: f64 = 1.0;
/// STANDARD_COMMODITY_BASE_PRICES.length.
const COMMODITIES: usize = 6;

/// plunder_spare.ts `plunderArmorFloor`: the armor a hit of `firer` leaves
/// `victim` (0: undefined, no floor).
#[inline(always)]
pub fn plunder_armor_floor(w: &World, data: &Data, firer: Option<Uuid>, victim: Uuid) -> f64 {
    if !super::any(w) {
        return 0.0;
    }
    floor_for(w, data, firer, victim)
}

#[inline(never)]
fn floor_for(w: &World, data: &Data, firer: Option<Uuid>, victim: Uuid) -> f64 {
    let Some(v) = w.get(victim).filter(|e| e.c.player.is_some() && e.c.ship.is_some()) else { return 0.0 };
    let Some(f) = firer.and_then(|f| w.get(f)) else { return 0.0 };
    let (Some(n), Some(g)) = (npc::npc_of(w, &f.c), f.c.govt) else { return 0.0 };
    if n.ai_type == 3 && data.govts[g as usize].plunders_before_destroying && !spent(w, &v.c) {
        NPC_PLUNDER_ARMOR_FLOOR
    } else {
        0.0
    }
}

/// boarding_component.ts `plunderSpent`.
fn spent(w: &World, c: &Components) -> bool {
    ai2::extra(w, c).and_then(|x| x.boarded).is_some_and(|b| b.plundered == Some(true))
}

/// npc_plunder.ts `npcPlunderCredits`.
fn plunder_credits(credits: f64, roll: f64) -> f64 {
    let purse = m::js_max(0.0, credits.floor());
    let steps = 17.0 + m::js_min(18.0, (roll * 19.0).floor());
    m::js_min(purse, (purse * steps * 3.0 / 1000.0).floor())
}

/// let_go.ts `shipLeavesWhenLettingGo`.
pub(super) fn leaves_when_letting_go(w: &World, i: usize, x: &NpcExtra) -> bool {
    let c = &w.entities[i].c;
    w.parts(c).and_then(|p| p.ship_physics.as_ref())
        .is_some_and(|sp| sp.speed() > 0.0 && sp.acceleration() > 0.0)
        && x.system_hold.is_none()
}

/// npc_plunder_board.ts's branch for a prize with Credits (its Boarded is
/// set): the cargo, the credits, and off. `n`, `x`: the boarder's state (its
/// run ended), which the caller writes back.
pub fn rob(w: &mut World, data: &Data, boarder: usize, prize: usize, n: &mut Npc, x: &mut NpcExtra) {
    let cargo_roll = w.rng.next();
    let tons = take_cargo(w, data, boarder, prize, cargo_roll);
    let roll = w.rng.next();
    let credits = crate::systems::missions::credits_mut(w, prize).expect("Credits");
    let taken = plunder_credits(*credits, roll);
    *credits -= taken;
    let uuid = w.entities[prize].uuid;
    crate::outbox::tell(w, "PlayerPlunderedEvent", Some(&[uuid]), |r, _| {
        r.number("credits", taken);
        r.number("tons", tons);
    });
    if crate::systems::missions::any(w) { w.events.push(crate::events::Event::PlayerPlundered { target: uuid }); } // missions-track hook
    super::aggression::let_go(w, boarder, n, x, uuid);
}

/// npc_plunder_board.ts `takeCargo`: from the prize's whole fleet. How many tons.
fn take_cargo(w: &mut World, data: &Data, boarder: usize, prize: usize, roll: f64) -> f64 {
    let Some(bh) = w.entities[boarder].c.parts else { return 0.0 };
    let b = w.ship_parts.get(bh);
    let (Some(mut hold), Some(free_cargo)) = (b.cargo_in(w.spill()).map(|c| c.to_vec()), b.ship_physics.as_ref().map(|p| p.num[phys::FREE_CARGO])) else {
        return 0.0;
    };
    let uuid = w.entities[prize].uuid;
    let Some(mut fleet) = pool::flight_fleet(w, data, uuid, None) else { return 0.0 }; // player-escorts-track hook
    // npcPlunderCargoPlan of the manifest: the commodities from one drawn,
    // then the jünk by key.
    let start = m::js_min(COMMODITIES as f64 - 1.0, m::js_max(0.0, (roll * COMMODITIES as f64).floor())) as usize;
    let mut remaining = m::js_max(0.0, (free_cargo - cargo::used(&hold)).floor());
    let key_of = |name: &str| data.cargo_keys.find(name);
    let commodities = (0..COMMODITIES).filter_map(|k| key_of(&format!("cargo:{}", (start + k) % COMMODITIES)));
    let mut junk: Vec<CargoKey> = fleet.holds.iter().flat_map(|h| h.cargo.iter().map(|s| s.0))
        .filter(|&k| data.cargo_keys[k].starts_with("junk:")).collect();
    junk.sort_by(|&a, &b| crate::systems::weapons::js_str_cmp(&data.cargo_keys[a], &data.cargo_keys[b]));
    junk.dedup();
    let mut plan: Vec<(CargoKey, f64)> = Vec::new();
    for key in commodities.chain(junk) {
        if remaining <= 0.0 {
            break;
        }
        let Some(held) = pool::manifest(data, &fleet.holds, key) else { continue };
        let take = m::js_min(m::js_max(0.0, held.floor()), remaining);
        if take > 0.0 {
            plan.push((key, take));
            remaining -= take;
        }
    }
    let mut tons = 0.0;
    for (key, take) in plan {
        let taken = pool::remove(data, &mut fleet.holds, key, take);
        tons += taken;
        pool::add_tons(&mut hold, key, taken);
    }
    fleet.write_back(w);
    w.set_cargo(bh, &hold);
    tons
}

#[cfg(test)]
mod tests {
    use super::*;

    /// npc_plunder_test.ts: 5.1 % to 10.5 % of the purse.
    #[test]
    fn credits() {
        assert_eq!(plunder_credits(10_000.0, 0.0), 510.0);
        assert_eq!(plunder_credits(10_000.0, 0.999_999), 1050.0);
        assert_eq!(plunder_credits(-5.0, 0.5), 0.0);
    }
}
