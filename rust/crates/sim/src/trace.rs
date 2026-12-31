//! Per-tick state trace in the shared format read by
//! rust/ts_harness/compare_traces.mjs (see rust/README.md "Trace format").
//! Numbers are written as the 16-hex-digit bit pattern of the f64, so the
//! comparison is bit-exact; field names are the TS component paths listed in
//! rust/trace_schema.json.

use crate::components::Kind;
use crate::data::Data;
use crate::world::World;
use std::fmt::Write;

pub struct FieldWriter<'a> {
    out: &'a mut String,
    first: bool,
}

impl<'a> FieldWriter<'a> {
    pub fn num(&mut self, name: &str, v: f64) {
        self.key(name);
        let _ = write!(self.out, "\"{:016x}\"", v.to_bits());
    }
    pub fn opt_num(&mut self, name: &str, v: Option<f64>) {
        match v {
            Some(v) => self.num(name, v),
            None => self.null(name),
        }
    }
    pub fn boolean(&mut self, name: &str, v: bool) {
        self.key(name);
        let _ = write!(self.out, "{}", v);
    }
    pub fn string(&mut self, name: &str, v: &str) {
        self.key(name);
        self.out.push_str(&json_str(v));
    }
    pub fn opt_string(&mut self, name: &str, v: Option<&str>) {
        match v {
            Some(v) => self.string(name, v),
            None => self.null(name),
        }
    }
    pub fn opt_bool(&mut self, name: &str, v: Option<bool>) {
        match v {
            Some(v) => self.boolean(name, v),
            None => self.null(name),
        }
    }
    pub fn null(&mut self, name: &str) {
        self.key(name);
        self.out.push_str("null");
    }
    /// (An id out of a save, which may be any text, is in the names of some.)
    fn key(&mut self, name: &str) {
        if !self.first {
            self.out.push(',');
        }
        self.first = false;
        if name.bytes().all(|b| b >= b' ' && b != b'"' && b != b'\\') {
            let _ = write!(self.out, "\"{}\":", name);
        } else {
            let _ = write!(self.out, "{}:", json_str(name));
        }
    }
}

pub fn json_str(s: &str) -> String {
    serde_json::to_string(s).unwrap()
}

pub fn kind_name(k: Kind) -> &'static str {
    match k {
        Kind::Ship => "ship",
        Kind::Projectile => "projectile",
        Kind::Beam => "beam",
        Kind::Blast => "blast",
        Kind::World => unreachable!("world entities (planets, the spawner) are not traced"),
        Kind::Removed => unreachable!("a tombstone outside a step"),
    }
}

/// One JSON line for the world's state after `tick` steps.
pub fn trace_line(w: &World, data: &Data, tick: u64) -> String {
    let mut out = String::with_capacity(256 + 512 * w.entities.len());
    let r = w.rng.state();
    let _ = write!(out,
        "{{\"tick\":{},\"g\":{{\"time\":\"{:016x}\",\"delta_s\":\"{:016x}\",\"delta_ms\":\"{:016x}\",\"frame\":\"{:016x}\",\"rng\":\"{},{},{},{}\",\"ids\":\"{}\"}},\"e\":[",
        tick, w.time.time.to_bits(), w.time.delta_s.to_bits(), w.time.delta_ms.to_bits(),
        w.time.frame.to_bits(), r[0], r[1], r[2], r[3], w.id_counter);
    let mut first = true;
    for e in w.live() {
        // Planets, the singleton and the spawner match no trace_schema
        // kind (the TS trace skips them too); rocks and debris do.
        let kind = if e.c.kind == Kind::World {
            match crate::trace_fields::world_kind(e, w) {
                Some(k) => k,
                None => continue,
            }
        } else {
            kind_name(e.c.kind)
        };
        if !first {
            out.push(',');
        }
        first = false;
        let _ = write!(out, "{{\"id\":{},\"k\":\"{}\",\"f\":{{",
            json_str(&data.format_uuid(e.uuid)), kind);
        {
            let mut f = FieldWriter { out: &mut out, first: true };
            crate::trace_fields::entity_fields(e, w.parts(&e.c), w.spill(), w.group(&e.c), data, &mut f);
            crate::trace_fields::ship_state_fields(w, e, &mut f);
            crate::trace_fields::combat2_fields(e, w, data, &mut f);
            crate::trace_fields::escorts_fields(e, w, data, &mut f);
            crate::trace_fields::missions_fields(e, w, data, &mut f);
            crate::trace_fields::player_escorts_fields(e, w, data, &mut f); // player-escorts-track hook
            crate::trace_fields::encounter_fields(e, w, data, &mut f);
        }
        out.push_str("}}");
    }
    out.push_str("]}");
    out
}
