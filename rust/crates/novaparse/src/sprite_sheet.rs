//! The SpriteSheet record (NovaParse `getSpriteSheetData`: BaseParse of the
//! rlëD plus the `hulls` view of sprite_sheet_views.ts), with the hull
//! overlay map of `parsers/hull_overlay_map.ts` (`makeHullOverlayMap`) and
//! NovaParse's `getHullOverlay`.
//!
//! Hulls are a pure function of the rlëD's (and its overlay's) pixels; the
//! geometry is in `crate::hull`, the decode in `crate::rled`. As in the TS,
//! a decode that throws (base or overlay) makes the record fail; an
//! overlay whose rlëD is gone only warns (`not_found`).

use crate::hull::{make_hulls, Hull};
use crate::json::{Json, Obj};
use crate::rled::decode_masks;
use crate::space::{Res, Space};
use crate::resources::RledRes;
use crate::{base_parse, not_found, Record};
use std::collections::HashMap;

/// `HullOverlayEntry`
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HullOverlayEntry {
    pub overlay_id: String,
    pub frames_per: i32,
}

/// `makeHullOverlayMap`: base rlëD global id -> its overlay, emitted only
/// when every shän using that base image agrees.
pub fn make_hull_overlay_map(space: &Space) -> HashMap<String, HullOverlayEntry> {
    let mut keys: Vec<&String> = space.shan.iter().map(|(k, _)| k).collect();
    // `Object.keys(...).sort()`: UTF-16 code unit order.
    keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let mut candidates: HashMap<String, Option<HullOverlayEntry>> = HashMap::new();
    for gid in keys {
        let shan = space.shan.get(gid).unwrap();
        let ns = &shan.meta.writer_prefix;
        let base_id = match space.rled.local(ns, shan.r.base_image().id as i64) {
            Some(r) => r.meta.global_id.clone(),
            None => continue,
        };
        let alt = shan.r.images[1].1.as_ref();
        let overlay_id = alt.and_then(|a| space.rled.local(ns, a.id as i64)).map(|r| r.meta.global_id.clone());
        let entry = match overlay_id {
            Some(o) if shan.r.frames_per > 0 => Some(HullOverlayEntry { overlay_id: o, frames_per: shan.r.frames_per }),
            _ => None,
        };
        match candidates.get(&base_id) {
            None => {
                candidates.insert(base_id, entry);
            }
            Some(existing) => {
                if *existing != entry {
                    candidates.insert(base_id, None);
                }
            }
        }
    }
    candidates.into_iter().filter_map(|(k, v)| v.map(|v| (k, v))).collect()
}

/// The hulls view of one rlëD (`SpriteSheetViews` "hulls": decode, the
/// overlay (`overlayFor`), `makeHulls`).
pub fn sprite_sheet_hulls(
    rled: &Res<RledRes>,
    space: &Space,
    overlays: &HashMap<String, HullOverlayEntry>,
) -> Result<Vec<Hull>, String> {
    let frames = decode_masks(&rled.r.data)?;
    let overlay = match overlays.get(&rled.meta.global_id) {
        None => None,
        Some(entry) => match space.rled.get(&entry.overlay_id) {
            None => {
                not_found(&format!(
                    "rlëD id {} names hull overlay {}, which is not available.",
                    rled.meta.global_id, entry.overlay_id
                ));
                None
            }
            Some(o) => Some((decode_masks(&o.r.data)?, entry.frames_per as i64)),
        },
    };
    make_hulls(&frames, overlay.as_ref().map(|(f, n)| (f.as_slice(), *n)))
}

/// `hulls` as JSON: frames of polygons of [x, y].
pub fn hulls_json(hulls: &[Hull]) -> Json {
    Json::Arr(
        hulls
            .iter()
            .map(|frame| {
                Json::Arr(
                    frame
                        .iter()
                        .map(|poly| Json::Arr(poly.iter().map(|p| Json::Arr(vec![Json::Num(p[0]), Json::Num(p[1])])).collect()))
                        .collect(),
                )
            })
            .collect(),
    )
}

/// `getSpriteSheetData`: `{ ...BaseParse(rled), hulls }`.
pub fn sprite_sheet_parse(rled: &Res<RledRes>, space: &Space, overlays: &HashMap<String, HullOverlayEntry>) -> Record {
    let hulls = sprite_sheet_hulls(rled, space, overlays)?;
    let mut o: Obj = base_parse(&rled.meta);
    o.set("hulls", hulls_json(&hulls));
    Ok(o)
}

/// Every SpriteSheet record (`ids.SpriteSheet` = every rlëD), ids in JS
/// default-sort order.
pub fn parse_sprite_sheets(space: &Space) -> Vec<(String, Record)> {
    let overlays = make_hull_overlay_map(space);
    crate::js_sorted(space.rled.iter().map(|(gid, r)| (gid.clone(), sprite_sheet_parse(r, space, &overlays))).collect())
}

/// The hulls of the given sprite sheets only (rlëD global ids), for a
/// scene loader that needs a few sheets: (id, hulls) in the order given.
/// A sheet that does not exist or fails to decode is an error.
pub fn hulls_for(space: &Space, ids: &[String]) -> Result<Vec<(String, Vec<Hull>)>, String> {
    let overlays = make_hull_overlay_map(space);
    ids.iter()
        .map(|id| {
            let r = space.rled.get(id).ok_or_else(|| format!("no rlëD {} for its sprite sheet hulls", id))?;
            let h = sprite_sheet_hulls(r, space, &overlays).map_err(|e| format!("sprite sheet {}: {}", id, e))?;
            Ok((id.clone(), h))
        })
        .collect()
}
