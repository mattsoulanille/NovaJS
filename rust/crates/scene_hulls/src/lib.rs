//! Scene hull templates derived from the game data files by the Rust
//! novaparse port (SpriteSheet hulls: rlëD decode, outline tracing, convex
//! decomposition, hull overlays), instead of the TS-made bundle's
//! `hulls.spriteSheets`. This is the bundle-free hull path: the bundle
//! carries no `hulls.spriteSheets` and the loader is given the data root.
//!
//! Which sheets: the rule of `ts_harness/scene_world.mjs makeBundle`, the
//! base image sprite sheet of every Ship and Weapon record in the bundle's
//! `gameData`. Template order: `HullData::from_json`'s, the key order of a
//! serde_json Map (sorted by bytes: the workspace does not enable
//! serde_json's `preserve_order`), so template indices equal the bundle
//! path's. `nova_sim hulls-check` compares the two.

use novaparse::DataSource;
use serde_json::Value;
use sim::collision::HullData;
use std::collections::BTreeSet;

/// The sprite sheet ids a scene needs hulls for, in template order.
pub fn sheet_ids(game_data: &Value) -> Vec<String> {
    let mut ids = BTreeSet::new();
    for ty in ["Ship", "Weapon"] {
        if let Some(records) = game_data[ty].as_object() {
            for d in records.values() {
                if let Some(id) = d["animation"]["images"]["baseImage"]["id"].as_str() {
                    ids.insert(id.to_string());
                }
            }
        }
    }
    ids.into_iter().collect()
}

/// The sheet of what has none, a wëap without a spïn or a rlëD (TS
/// `getDefaultAnimation` names it, and `getDefaultSpriteSheetData` is it): one
/// frame, a box around the origin. No data file holds it.
const BUILT_IN: &str = "default";

/// The hull templates of the sheets `game_data` needs, from the data
/// files under `root` (Nova_Data-shaped; `plugins`: load `Plug-ins`).
pub fn derive(game_data: &Value, source: &dyn DataSource, root: &str, plugins: bool) -> Result<HullData, String> {
    let ids = sheet_ids(game_data);
    let loaded = novaparse::load_dir(source, root, plugins)?;
    let in_files: Vec<String> = ids.iter().filter(|id| *id != BUILT_IN).cloned().collect();
    let mut sheets = novaparse::sprite_sheet::hulls_for(&loaded.space, &in_files)?;
    if let Some(at) = ids.iter().position(|id| id == BUILT_IN) {
        sheets.insert(at, (BUILT_IN.into(), vec![vec![novaparse::hull::default_convex_hull()]]));
    }
    Ok(HullData::from_sheets(&sheets))
}

/// `sim::scene::load_bundle` for a bundle without `hulls.spriteSheets`:
/// the hulls are derived from the data files (`derive`).
pub fn load_bundle(text: &str, source: &dyn DataSource, root: &str, plugins: bool) -> Result<sim::scene::Scene, String> {
    let b: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let hulls = derive(&b["gameData"], source, root, plugins)?;
    sim::scene::load_bundle_with(text, Some(hulls))
}

/// `sim::scene::load_tables` for a text without `hulls.spriteSheets`, in the same way.
pub fn load_tables(text: &str, source: &dyn DataSource, root: &str, plugins: bool) -> Result<std::sync::Arc<sim::tables::GameTables>, String> {
    sim::scene::load_tables_with(text, |game_data| derive(game_data, source, root, plugins).map(Some))
}

/// How two sets of templates compare (`nova_sim hulls-check`).
#[derive(Debug, Default)]
pub struct Comparison {
    pub templates: usize,
    pub frames: usize,
    pub numbers: usize,
    /// Numbers equal in value but not in bits: only the sign of zero.
    pub zero_sign_only: usize,
    /// Anything else (ids, order, counts, values, `decides`).
    pub differences: Vec<String>,
}

fn num(c: &mut Comparison, a: f64, b: f64, at: &dyn Fn() -> String) {
    c.numbers += 1;
    if a.to_bits() != b.to_bits() {
        if a == b {
            c.zero_sign_only += 1;
        } else if c.differences.len() < 10 {
            c.differences.push(format!("{}: {} vs {}", at(), a, b));
        }
    }
}

/// Compares template sets `a` and `b` field by field.
pub fn compare(a: &HullData, b: &HullData) -> Comparison {
    let mut c = Comparison::default();
    if a.templates.len() != b.templates.len() {
        c.differences.push(format!("template count {} vs {}", a.templates.len(), b.templates.len()));
    }
    for (ta, tb) in a.templates.iter().zip(b.templates.iter()) {
        c.templates += 1;
        if ta.id != tb.id {
            c.differences.push(format!("template order: {} vs {}", ta.id, tb.id));
            continue;
        }
        num(&mut c, ta.radius, tb.radius, &|| format!("{} radius", ta.id));
        if ta.frames.len() != tb.frames.len() {
            c.differences.push(format!("{} frame count", ta.id));
            continue;
        }
        for (f, (fa, fb)) in ta.frames.iter().zip(&tb.frames).enumerate() {
            c.frames += 1;
            for k in 0..4 {
                num(&mut c, fa.bbox[k], fb.bbox[k], &|| format!("{} frame {} bbox", ta.id, f));
            }
            if fa.polys.len() != fb.polys.len() {
                c.differences.push(format!("{} frame {} polygon count", ta.id, f));
                continue;
            }
            for (pa, pb) in fa.polys.iter().zip(&fb.polys) {
                if (pa.side != 0.0) != (pb.side != 0.0) || pa.points.len() != pb.points.len() {
                    c.differences.push(format!("{} frame {} polygon", ta.id, f));
                    continue;
                }
                for (qa, qb) in pa.points.iter().zip(&pb.points) {
                    num(&mut c, qa[0], qb[0], &|| format!("{} frame {} x", ta.id, f));
                    num(&mut c, qa[1], qb[1], &|| format!("{} frame {} y", ta.id, f));
                }
            }
        }
    }
    c
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `getDefaultSpriteSheetData().hulls` as the TS-made bundle of a wëap
    /// without a sheet has it, bit for bit, and in its place.
    #[test]
    fn the_sheet_of_what_has_none() {
        let sheet = |id: &str| json!({"animation": {"images": {"baseImage": {"id": id}}}});
        let mut none = novaparse::MemSource::new();
        none.add("Nova Files/read me.txt", Vec::new());
        let made = derive(&json!({"Ship": {}, "Weapon": {"nova:128": sheet("default")}}), &none, "", false);
        let ts = HullData::from_json(&json!({"default": [[[[-1, -1], [1, -1], [1, 1], [-1, 1]]]]})).unwrap();
        let c = compare(&ts, &made.unwrap());
        assert_eq!((c.templates, c.frames, c.numbers, c.zero_sign_only, c.differences), (1, 1, 13, 0, vec![]));
        let e = derive(&json!({"Weapon": {"nova:128": sheet("nova:3000")}}), &none, "", false);
        assert!(e.err().unwrap().contains("nova:3000"), "a sheet that is named and is not there");
    }
}
