//! What an interceptor finds aboard a pilot's ship and what it costs the
//! pilot (track M; rust/README.md "Missions stage"): npc/contraband.ts
//! `findContraband`, `applyContrabandScan`, npc/contraband_target.ts
//! `scannedMarker`. Who scans whom, and when: crate::systems::ai2::scan.

use crate::components::Components;
use crate::data::Data;
use crate::systems::npc::allied_either_way;
use crate::systems::missions::{self, FailCause, MissionState};
use crate::systems::reputation::{self, Item, Scanned};
use crate::world::{Uuid, World};
use detmath as m;

/// TS `ContrabandFindings`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Findings {
    /// `outfit` or `junk` is set.
    pub goods: bool,
    pub smuggled: bool,
    /// `failMissions`, as places in the pilot's log.
    pub fail: Vec<usize>,
    pub items: Vec<Item>,
}

impl Findings {
    /// `isDetection`.
    fn detection(&self) -> bool {
        self.goods || self.smuggled
    }
}

/// `contrabandAboard` the ship with `c` for a gövt of this ScanMask.
pub fn aboard(w: &World, data: &Data, c: &Components, mask: u32) -> Findings {
    let mut f = Findings::default();
    let illegal = |item: u32| mask & item & 0xffff != 0;
    if mask & 0xffff == 0 {
        return f;
    }
    if let Some(p) = w.parts(c) {
        for &(o, n) in p.outfits_in(w.spill()).into_iter().flatten() {
            if n > 0.0 && illegal(data.outfit_scan[o as usize]) {
                f.goods = true;
                f.items.push(Item::Outfit(o));
            }
        }
        for &(k, tons) in p.cargo_in(w.spill()).into_iter().flatten() {
            if tons > 0.0 && data.law_junk.iter().any(|j| j.key == k && illegal(j.scan_mask)) {
                f.goods = true;
                f.items.push(Item::Junk(k));
            }
        }
    }
    if let Some(log) = w.group::<MissionState>(c).and_then(|s| s.log.as_ref()) {
        for (k, a) in log.missions[..log.n as usize].iter().enumerate() {
            // missionIllegal
            let def = &data.missions.defs[a.def];
            if a.lost == Some(true) || !illegal(def.scan_mask.map_or(0, |x| m::to_int32(x) as u32))
                || !(def.cargo_type < 0.0 || a.cargo_loaded) {
                continue;
            }
            f.items.push(Item::Mission(def.id));
            if def.fail_if_scanned == Some(true) {
                f.fail.push(k);
            } else {
                f.smuggled = true;
            }
        }
    }
    f.items.sort_by(|a, b| {
        let key = |i: &Item| reputation::item_key(data, *i).concat();
        key(a).encode_utf16().cmp(key(b).encode_utf16())
    });
    f
}

/// JavaScript's `trim`.
pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
}

/// npc/contraband.ts `outfitScanName` and `junkScanName`: the lower-case name that the line about a scan has.
pub(crate) fn scan_name(lc_name: &str, name: &str) -> String {
    match js_trim(lc_name) {
        "" => js_trim(name.split(';').next().unwrap()).to_lowercase(),
        lc => lc.to_string(),
    }
}

/// The ship at `t`, scanned by `scanner`, a ship of `govt`, that found `f`: its marker,
/// `applyContrabandScan` and the ContrabandScanEvent.
pub fn found(w: &mut World, data: &Data, t: usize, scanner: Uuid, govt: u16, f: Findings) {
    let at = w.time.time;
    if !f.items.is_empty() {
        tell(w, data, t, scanner, govt, &f);
    }
    let detection = f.detection();
    for &k in &f.fail {
        let log = w.group_mut::<MissionState>(t).and_then(|s| s.log.as_mut()).expect("its missions");
        log.missions[k].fail(FailCause::Scan);
    }
    reputation::pilot_mut(w, t).scanned = Some(Scanned { at, hostile: detection.then_some(govt),
        found: (!f.items.is_empty()).then_some(f.items) });
    if !detection {
        return;
    }
    // contrabandFine
    let law = &data.law_govts[govt as usize];
    if let Some(credits) = missions::credits_mut(w, t) {
        if law.scan_fine > 0.0 {
            *credits -= m::js_min(law.scan_fine.floor(), m::js_max(0.0, credits.floor()));
        }
    }
    // smugglingRecordChange
    let owner = data.ai2.system_owner;
    let change = match owner {
        Some(o) if allied_either_way(&data.govts[govt as usize], &data.govts[o as usize]) => -law.smuggle.max(0),
        _ => owner.map_or(0, |o| data.law_govts[o as usize].smuggle.max(0) / 2),
    };
    let records = reputation::pilot_mut(w, t).records.as_mut();
    if let (true, Some(records), Some(here)) = (f.goods && change != 0, records, data.law.here) {
        reputation::add_record(data, records, crate::reused::Id::Here(here), change as f64);
    }
}

fn tell(w: &mut World, data: &Data, t: usize, scanner: Uuid, govt: u16, f: &Findings) {
    let ship = w.entities[t].uuid;
    crate::outbox::tell(w, "ContrabandScanEvent", Some(&[ship]), |r, _| {
        r.of("scanner", scanner);
        if let Some(o) = f.items.iter().find_map(|i| if let Item::Outfit(o) = i { Some(*o) } else { None }) {
            let row = &data.game_data["Outfit"][&data.outfits[o as usize].id];
            let text = |k: &str| row[k].as_str().unwrap_or("");
            r.text("outfit", &scan_name(text("lcName"), text("name")));
        }
        if let Some(k) = f.items.iter().find_map(|i| if let Item::Junk(k) = i { Some(*k) } else { None }) {
            r.text("junk", &data.law_junk.iter().find(|j| j.key == k).expect("found by it").scan_name);
        }
        r.flag("smuggled", f.smuggled);
        r.flag("missionFailed", !f.fail.is_empty());
        // `statedFine`
        let fine = data.law_govts[govt as usize].scan_fine;
        r.number("fine", if f.detection() { m::js_max(0.0, fine.floor()) } else { 0.0 });
    });
}
