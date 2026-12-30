//! What the engine knows of every shïp of the game data, in the arrival of a
//! ship or not: the per-shïp tables of `GameTables`, all filled here, once, before
//! anything else of a bundle is read.
//!
//! A shïp whose record cannot be read refuses no room: what is wrong is kept
//! as the reason in `GameTables::hull_support`, and only what brings that shïp is
//! refused (`crate::scene::ship_index`).

use crate::collision::{AnimFrames, TypeSet};
use crate::data::{ShipAiInfo, ShipLook, ShipStateInfo};
use crate::scene::{blind_spots, flag, intern_exit_points, num, num_or0};
use crate::systems::player::{board, nav};
use crate::systems::weapons::{js_keys, js_str_cmp};
use crate::systems::{npc, player_escorts::orders::EscortType, ship};
use crate::tables::GameTables;
use serde_json::Value;

/// Registers every shïp, sorted by id, and fills its rows. Call once the
/// oütfs are parsed.
pub(crate) fn load(b: &Value, data: &mut GameTables) -> Result<(), String> {
    let Some(mut ships) = data.game_data.get_mut("Ship").map(Value::take) else { return Ok(()) };
    for id in ships.as_object().into_iter().flat_map(js_keys) {
        // (The object's own order, which the parser drops: a ship's OutfitsState has it.)
        let order: Vec<&str> = b["outfitOrder"][id].as_array().into_iter().flatten().filter_map(|o| o.as_str()).collect();
        if order.is_empty() && ships[id]["outfits"].as_object().is_some_and(|o| o.len() > 1) {
            return Err(format!("bundle has no `outfitOrder` for shïp {}", id));
        }
        push(data, id, &ships[id], &order);
    }
    let upgrade = |id: &str| ships[id]["escortUpgradeShip"].as_str();
    let mut all: Vec<&str> = data.ship_ids.iter().flat_map(|id| [Some(id.as_str()), upgrade(id)]).flatten().collect();
    all.sort_by(|a, b| js_str_cmp(a, b));
    all.dedup();
    data.deal_ships = all.into_iter().map(str::to_string).collect();
    data.upgrades = data.ship_ids.iter().map(|id| data.deal_ship(upgrade(id)?)).collect();
    data.game_data["Ship"] = ships.take();
    Ok(())
}

/// `r`, or a stand-in, with the first thing wrong noted in `why`.
fn or<T>(r: Result<T, String>, instead: impl FnOnce() -> T, why: &mut Option<String>) -> T {
    r.unwrap_or_else(|e| {
        why.get_or_insert(e);
        instead()
    })
}

/// ship_plugin.ts `deriveShipVulnerability`, and `ShipData.animation` as the
/// hull and exit points read it.
fn look(data: &mut GameTables, sd: &Value, what: &str) -> Result<ShipLook, String> {
    let is = |t: &str| sd["vulnerableTo"].as_array().is_some_and(|a| a.iter().any(|x| x == t));
    let to: &[&str] = if is("planetType") { &["planetType", "debris"] }
        else if is("pointDefense") { &["normal", "debris", "pointDefense"] } else { &["normal", "debris"] };
    let vulnerable_to = TypeSet::from_names(to, &mut Vec::new());
    if !data.stage.has_combat() {
        return Ok(ShipLook { vulnerable_to, ..Default::default() });
    }
    let image = &sd["animation"]["images"]["baseImage"];
    let anim_frames = image["frames"].is_object().then(|| AnimFrames::from_json(&image["frames"])).transpose()
        .map_err(|e| format!("{}: {}", what, e))?;
    let anim_template = image["id"].as_str().and_then(|sheet| data.hulls.template_index(sheet));
    let (Some(t), Some(_)) = (anim_template, anim_frames) else {
        return Err(format!("{}: no animation frames or sprite sheet", what));
    };
    data.hulls.check_frames(t, anim_frames).map_err(|e| format!("{}: {}", what, e))?;
    let animation = intern_exit_points(&sd["animation"]["exitPoints"], &mut data.animations).map_err(|e| format!("{}: {}", what, e))?;
    Ok(ShipLook { vulnerable_to, animation, anim_frames, anim_template })
}

fn push(data: &mut GameTables, id: &str, sd: &Value, order: &[&str]) {
    let mut why = None;
    let why = &mut why;
    let what = format!("shïp {}", id);
    let text = |k: &str| sd[k].as_str().map(str::to_string).ok_or_else(|| format!("{}: no {}", what, k));
    let number = |k: &str| sd[k].as_f64().ok_or_else(|| format!("{}: no {}", what, k));
    data.ship_ids.push(id.to_string());
    data.ship_names.push(or(text("name"), String::new, why));
    data.ship_turn_rates.push(or(num(&sd["physics"]["turnRate"], "Ship.physics.turnRate"), || 0.0, why));
    data.ship_blind_spots.push(blind_spots(&sd["turretBlindSpots"]));
    data.ship_mass.push(num_or0(&sd["physics"]["mass"]));
    data.ship_death_delay.push(num_or0(&sd["deathDelay"]));
    data.ship_disable_fraction.push(num_or0(&sd["disableArmorFraction"]));
    data.ship_state.push(ShipStateInfo {
        physics: or(ship::parse_ship_physics(&sd["physics"], &format!("{} physics", what)), Default::default, why),
        player_fuel_regen: or(sd["playerFuelRegen"].as_bool().ok_or_else(|| format!("{}: no playerFuelRegen", what)),
            || false, why),
        inherited_jamming: [0, 1, 2, 3].map(|i| sd["inheritedJamming"][i].as_f64().unwrap_or(0.0)),
    });
    let stock = sd["outfits"].as_object().into_iter().flatten().filter_map(|(o, n)|
        data.named_outfit(&what, o).and_then(|o| o.map(|o| Ok((o, num(n, "Ship.outfits")?))).transpose()).transpose()).collect();
    let mut stock: Vec<(u16, f64)> = or(stock, Vec::new, why);
    stock.sort_by_key(|o| order.iter().position(|x| *x == data.outfits[o.0 as usize].id));
    data.ship_stock.push(stock);
    // ---- combat2
    let shield_image = &sd["animation"]["images"]["shieldImage"];
    data.ship_shield_image.push(!shield_image.is_null() && shield_image.as_bool() != Some(false));
    data.ship_pd_vulnerable.push(sd["vulnerableTo"].as_array()
        .is_some_and(|a| a.iter().any(|x| x.as_str() == Some("pointDefense"))));
    let look = or(look(data, sd, &what), Default::default, why);
    data.ship_look.push(look);
    // ---- the AI
    let ai = &sd["aiFlags"];
    data.ship_ai.push(ShipAiInfo {
        strength: or(number("strength"), || 0.0, why),
        untargetable: flag(&sd["untargetable"]),
        crew: num_or0(&sd["crew"]),
        swarms: flag(&ai["swarms"]),
        standoff: flag(&ai["prefersStandoff"]),
        runs_out_of_ammo: flag(&ai["runsAwayWhenOutOfAmmo"]),
        always_burner: flag(&ai["alwaysHasAfterburner"]),
        advanced_burner: flag(&ai["afterburnerAtAdvancedRating"]),
        shuttles: flag(&ai["shuttlesBetweenStellars"]),
        destroys_asteroids: flag(&ai["destroysAsteroids"]),
        scoops_debris: flag(&ai["scoopsAsteroidDebris"]),
        cloak_flying: flag(&ai["cloak"]["whenFlyingAround"]),
        cloak_burst: flag(&ai["cloak"]["onBurstReload"]),
        cloak_running: flag(&ai["cloak"]["whenRunningAway"]),
        inherited_no_greetings: flag(&sd["inheritedNoGreetings"]),
    });
    // ---- escorts
    data.ship_frame_width.push(num_or0(&sd["spriteFrameWidth"]));
    data.ship_runs_away.push(flag(&ai["runsAwayWhenOutOfAmmo"]));
    let inherent_ai = or(npc::ai_type_of(&sd["inherentAI"], "inherentAI"), || 0, why);
    data.escort_types.push(EscortType::of(sd, inherent_ai));
    // ---- pilots
    data.ship_contribute.push(or(nav::mask(&sd["contribute"]), Default::default, why));
    data.ship_fold_rate.push(or(nav::fold_rate(sd, &what), || None, why));
    data.ship_board.push(board::Hull {
        sprite_width: or(number("spriteFrameWidth"), || 0.0, why),
        price: or(number("price"), || 0.0, why),
    });
    data.ship_cant_be_hailed.push(sd["inheritedCantBeHailed"] == true);
    data.hull_support.push(why.take().map(|w| if w.contains(&what) { w } else { format!("{}: {}", what, w) }));
}
