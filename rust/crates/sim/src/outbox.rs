//! Events for the display (crates/bridge): the simulation events that TS
//! `registerSimulationBridgeEvent` forwards, each told where the simulation
//! emits it, as the host's subscriber hears it (world.ts tells it before any
//! handler runs; of an `emitNow` it hears after its handlers, so the
//! collision of a shot comes behind the explosion that its handler emits).
//!
//! A room's own (`World::outbox`), and OFF unless its host turns it on: then
//! each emission costs one flag test. Not simulation state: never
//! snapshotted, read by no system. `crate::try_step` takes back what a void
//! tick put here.
//!
//! An event is of the tick that the step ends on, also one that an input of
//! that tick emitted before it: `seal`, at the end of each step, writes it
//! there, and the time with it (typescript_core.ts `fixEventTimes`: a death
//! carries the clock itself). A tick is played again after a rollback; what
//! the display has had of it is not told again (`after`).
//!
//! What few scenes emit is written down at once, as the display will read it
//! (`Rec`): a ship that leaves the room is gone when the message is made, and
//! the numbers of its names may be another's.

use crate::data::Data;
use crate::digest::{self, Sink, View};
use crate::events::Event;
use crate::math::Position;
use crate::world::{Time, Uuid, World};

#[derive(Clone, Debug)]
pub enum Out {
    ZeroArmor { target: Uuid, time: Time },
    Death { target: Uuid, time: Time },
    /// Both projectile events carry `{otherUuid?, position, projectileData}`.
    Explode { other: Option<Uuid>, position: Position, weapon: u16 },
    Collision { other: Uuid, position: Position, weapon: u16 },
    /// Any other: its name, its data and the uuids it is for, if its registration sends them.
    Told(Box<Told>),
}

#[derive(Clone, Debug)]
pub struct Told {
    pub name: &'static str,
    pub data: Rec,
    pub to: Option<Vec<Uuid>>,
}

/// The tick of an event that no step has ended on yet.
pub const UNSEALED: u64 = u64::MAX;

#[derive(Clone, Debug, Default)]
pub struct Outbox {
    pub on: bool,
    /// The display has had the events up to this tick: when one is played again they are not told again. The host's to set.
    pub after: u64,
    /// The events, each with the tick it was emitted on. The host empties it.
    pub out: Vec<(u64, Out)>,
    /// Who died in the last tick played, whether its events are wanted or not.
    pub died: Vec<Uuid>,
}

impl Outbox {
    /// An event emitted when the clock says `frame` is of that tick (once the step has set it) or of the next.
    #[inline(always)]
    fn wants(&self, frame: f64) -> bool {
        self.on && frame as u64 + 1 > self.after
    }

    /// The room is at `tick` again: of what comes after it nothing has happened yet.
    pub fn back_to(&mut self, tick: u64) {
        self.out.retain(|e| e.0 <= tick);
        self.died.clear();
    }

    /// How many are of ticks that are done.
    pub(crate) fn sealed(&self) -> usize {
        self.out.iter().rposition(|e| e.0 != UNSEALED).map_or(0, |k| k + 1)
    }

    /// Takes back what came behind the first `events`: they are of a tick that was not played whole.
    pub(crate) fn void(&mut self, events: usize) {
        self.out.truncate(events);
        self.died.clear();
    }
}

/// `w.emit(ev)`, for the events that both the simulation and the display hear.
#[inline(always)]
pub(crate) fn emit(w: &mut World, ev: Event) {
    if let Event::Death { target, .. } = ev {
        w.outbox.died.push(target);
    }
    if w.outbox.wants(w.time.frame) {
        record(w, &ev);
    }
    w.events.push(ev);
}

#[cold]
#[inline(never)]
fn record(w: &mut World, ev: &Event) {
    let shot = |c: &crate::components::Components| (c.movement.expect("a shot moves").position,
        c.projectile.expect("a shot has a wëap"));
    let time = w.time;
    let o = &mut w.outbox.out;
    match ev {
        Event::ZeroArmor { target, .. } => o.push((UNSEALED, Out::ZeroArmor { target: *target, time })),
        Event::Death { target, .. } => o.push((UNSEALED, Out::Death { target: *target, time })),
        Event::ProjectileExplode { shot: c, other, .. } => {
            let (position, weapon) = shot(c);
            o.push((UNSEALED, Out::Explode { other: Some(*other), position, weapon }));
            o.push((UNSEALED, Out::Collision { other: *other, position, weapon }));
        }
        Event::ProjectileExplodeExpired { shot: c, .. } => {
            let (position, weapon) = shot(c);
            o.push((UNSEALED, Out::Explode { other: None, position, weapon }));
        }
        _ => unreachable!("not the display's: {ev:?}"),
    }
}

/// Tells the display the event `name`: `write` its data, a value or a whole object. `to`: the uuids it was emitted for; None if it was for
/// nobody or its registration keeps them back (`includeEntityUuids`).
#[inline(always)]
pub(crate) fn tell(w: &mut World, name: &'static str, to: Option<&[Uuid]>, write: impl FnOnce(&mut Rec, &World)) {
    if w.outbox.wants(w.time.frame) {
        told(w, name, to, write);
    }
}

#[cold]
#[inline(never)]
fn told(w: &mut World, name: &'static str, to: Option<&[Uuid]>, write: impl FnOnce(&mut Rec, &World)) {
    let mut data = Rec::default();
    data.obj();
    write(&mut data, w);
    data.end();
    w.outbox.out.push((UNSEALED, Out::Told(Box::new(Told { name, data, to: to.map(|t| t.to_vec()) }))));
}

/// The SoundEvent of a shot, a beam or a fighter's launch of `weapon`. (A bay's `loop` is there only when it is true: bay_plugin.ts.)
#[inline(always)]
pub(crate) fn sound(w: &mut World, data: &Data, weapon: u16) {
    if w.outbox.wants(w.time.frame) {
        sound_of(w, &data.weapons[weapon as usize]);
    }
}

#[cold]
#[inline(never)]
fn sound_of(w: &mut World, weapon: &crate::data::WeaponInfo) {
    let Some(id) = &weapon.sound else { return };
    let bay = weapon.kind == crate::data::WeaponType::Bay;
    told(w, "SoundEvent", None, |r, _| {
        r.text("id", id);
        match weapon.loop_sound {
            Some(l) if l || !bay => r.flag("loop", l),
            _ => {}
        }
    });
}

/// core/display_name.ts `displayName`.
pub(crate) fn display_name(name: &str) -> &str {
    crate::systems::contraband::js_trim(name.split(';').next().unwrap())
}

/// A PlayerSoundEvent for `ship` alone.
#[inline(always)]
pub(crate) fn player_sound(w: &mut World, ship: Uuid, id: &str) {
    tell(w, "PlayerSoundEvent", Some(&[ship]), |r, _| r.text("id", id));
}

/// The end of a step: what was emitted since the last is of this tick.
#[inline(always)]
pub(crate) fn seal(w: &mut World) {
    if w.outbox.out.last().is_some_and(|e| e.0 == UNSEALED) {
        seal_events(w);
    }
}

#[cold]
#[inline(never)]
fn seal_events(w: &mut World) {
    let (now, o) = (w.time, &mut w.outbox);
    let (tick, from) = (now.frame as u64, o.sealed());
    if tick <= o.after {
        return o.out.truncate(from);
    }
    for (t, e) in &mut o.out[from..] {
        *t = tick;
        if let Out::ZeroArmor { time, .. } | Out::Death { time, .. } = e {
            *time = now;
        }
    }
}

/// A value written down, in the order of a `Sink`'s calls. Its strings are its own, its uuids keep their numbers (crate::unused, by `Debug`).
#[derive(Clone, Default)]
pub struct Rec {
    toks: Vec<Tok>,
    text: String,
}

#[derive(Clone, Copy, Debug)]
enum Tok {
    Obj,
    End,
    /// Where it ends in `text`: it begins where the last one did.
    Key(u32),
    Str(u32),
    Num(f64),
    Bool(bool),
    Null,
    Undef,
    Arr(u32),
    Uuid(Uuid),
}

impl std::fmt::Debug for Rec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("Rec").field(&self.toks).field(&self.text).finish()
    }
}

impl<'d> Sink<'d> for Rec {
    fn obj(&mut self) { self.toks.push(Tok::Obj); }
    fn end(&mut self) { self.toks.push(Tok::End); }
    fn key(&mut self, k: &str) { self.text.push_str(k); self.toks.push(Tok::Key(self.text.len() as u32)); }
    fn num(&mut self, n: f64) { self.toks.push(Tok::Num(n)); }
    fn str(&mut self, s: &str) { self.str_parts(&[s]); }
    fn boolean(&mut self, b: bool) { self.toks.push(Tok::Bool(b)); }
    fn null(&mut self) { self.toks.push(Tok::Null); }
    fn undef(&mut self) { self.toks.push(Tok::Undef); }
    fn arr(&mut self, len: u32) { self.toks.push(Tok::Arr(len)); }
    fn str_parts(&mut self, parts: &[&str]) {
        parts.iter().for_each(|p| self.text.push_str(p));
        self.toks.push(Tok::Str(self.text.len() as u32));
    }
    fn uuid(&mut self, _: &Data, u: Uuid) { self.toks.push(Tok::Uuid(u)); }
}

impl Rec {
    pub(crate) fn text(&mut self, key: &str, s: &str) { self.key(key); self.str(s); }
    pub(crate) fn number(&mut self, key: &str, n: f64) { self.key(key); self.num(n); }
    pub(crate) fn flag(&mut self, key: &str, b: bool) { self.key(key); self.boolean(b); }
    pub(crate) fn of(&mut self, key: &str, u: Uuid) { self.key(key); self.toks.push(Tok::Uuid(u)); }

    pub(crate) fn text_or_null(&mut self, key: &str, s: Option<&str>) {
        self.key(key);
        match s {
            Some(s) => self.str(s),
            None => self.null(),
        }
    }
    pub(crate) fn nothing(&mut self, key: &str) { self.key(key); self.undef(); }
    /// PositionType's form (core's Position and Vector codecs).
    pub(crate) fn at(&mut self, key: &str, p: Position) {
        self.key(key);
        self.obj();
        self.number("x", p.x());
        self.number("y", p.y());
        self.end();
    }

    /// `entity`: the one at `i`, as serializer_plugin.ts `encode` has it, without the components that `less` names (sorted).
    pub(crate) fn entity(&mut self, w: &World, data: &Data, i: usize, less: &[&str]) {
        self.key("entity");
        let e = &w.entities[i];
        let v = View { uuid: Some(e.uuid), ..View::entity(w, data, &e.c) };
        self.obj();
        self.key("components");
        let at = self.toks.len();
        self.arr(0);
        let mut n = 0;
        for (name, encode) in digest::components::COMPONENTS.iter().zip(digest::components::encoders::<Rec>()) {
            let (toks, text) = (self.toks.len(), self.text.len());
            self.arr(2);
            self.str(name);
            if !less.contains(name) && encode(&v, self) {
                n += 1;
            } else {
                self.toks.truncate(toks);
                self.text.truncate(text);
            }
        }
        self.toks[at] = Tok::Arr(n);
        if let Some(parts) = digest::name_parts(&v) {
            self.key("name");
            self.str_parts(&parts);
        }
        self.end();
    }

    pub(crate) fn object(&mut self, write: impl FnOnce(&mut Rec)) {
        self.obj();
        write(self);
        self.end();
    }

    /// The entity at `i` as simulation_core.ts `CapturedEntity`.
    pub(crate) fn captured(&mut self, w: &World, data: &Data, i: usize, fleet: bool) {
        self.object(|r| {
            r.entity(w, data, i, &[]);
            r.flag("fleet", fleet);
            r.number("leftAt", w.time.time);
        });
    }

    /// Its text as JSON; what that has no word for as snapshot_plugin.ts `toJsonSafe` writes it.
    pub(crate) fn json(&self, data: &Data) -> String {
        let mut s = Json { data, out: String::new(), open: Vec::new() };
        self.replay(data, &mut s);
        s.out
    }

    /// Writes it to `s`, every string as one that need not last.
    pub fn replay<'d>(&self, data: &Data, s: &mut impl Written<'d>) {
        let mut at = 0;
        let mut piece = |end: u32| { let p = &self.text[at..end as usize]; at = end as usize; p };
        for t in &self.toks {
            match *t {
                Tok::Obj => s.obj(),
                Tok::End => s.end(),
                Tok::Key(e) => s.key_made(piece(e)),
                Tok::Str(e) => s.str_parts(&[piece(e)]),
                Tok::Num(n) => s.num(n),
                Tok::Bool(b) => s.boolean(b),
                Tok::Null => s.null(),
                Tok::Undef => s.undef(),
                Tok::Arr(n) => s.arr(n),
                Tok::Uuid(u) => s.uuid(data, u),
            }
        }
    }
}

/// A sink that takes a key which need not last.
pub trait Written<'d>: Sink<'d> {
    fn key_made(&mut self, k: &str);
}

/// `Rec::json`.
struct Json<'a> {
    data: &'a Data,
    out: String,
    /// Of each object and list that is open: how many values a list still lacks (None: an object), and whether it has any yet.
    open: Vec<(Option<u32>, bool)>,
}

impl Json<'_> {
    /// Before a value or a key: the comma.
    fn next(&mut self, key: bool) {
        if let Some((left, any)) = self.open.last_mut() {
            if left.is_some() || key {
                if std::mem::replace(any, true) {
                    self.out.push(',');
                }
            }
        }
    }
    /// After a value: a list that has them all is closed, and is a value itself.
    fn done(&mut self) {
        while let Some((Some(left), _)) = self.open.last_mut() {
            *left -= 1;
            if *left > 0 {
                return;
            }
            self.open.pop();
            self.out.push(']');
        }
    }
    fn value(&mut self, text: &str) {
        self.next(false);
        self.out.push_str(text);
        self.done();
    }
}

impl<'d> Sink<'d> for Json<'_> {
    fn obj(&mut self) { self.next(false); self.out.push('{'); self.open.push((None, false)); }
    fn end(&mut self) { self.open.pop(); self.out.push('}'); self.done(); }
    fn key(&mut self, k: &str) { self.key_made(k); }
    fn num(&mut self, n: f64) {
        if n == 0.0 && n.is_sign_negative() {
            self.value("{\"$negzero\":true}");
        } else if n.is_finite() {
            self.value(&serde_json::to_string(&n).expect("a number"));
        } else {
            self.value(&format!("{{\"$nonfinite\":\"{}\"}}", if n.is_nan() { "nan" } else if n > 0.0 { "+" } else { "-" }));
        }
    }
    fn str(&mut self, s: &str) { self.value(&crate::trace::json_str(s)); }
    fn boolean(&mut self, b: bool) { self.value(if b { "true" } else { "false" }); }
    fn null(&mut self) { self.value("null"); }
    fn undef(&mut self) { self.value("{\"$undefined\":true}"); }
    fn arr(&mut self, len: u32) {
        if len == 0 {
            return self.value("[]");
        }
        self.next(false);
        self.out.push('[');
        self.open.push((Some(len), false));
    }
    fn str_parts(&mut self, parts: &[&str]) { self.str(&parts.concat()); }
    fn uuid(&mut self, _: &Data, u: Uuid) { let s = self.data.format_uuid(u); self.value(&crate::trace::json_str(&s)); }
}

impl<'d> Written<'d> for Json<'_> {
    fn key_made(&mut self, k: &str) {
        self.next(true);
        self.out.push_str(&crate::trace::json_str(k));
        self.out.push(':');
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_of_a_record() {
        let mut r = Rec::default();
        r.obj();
        r.key("a");
        r.arr(3);
        r.arr(0);
        r.arr(1);
        r.obj();
        r.end();
        r.num(-0.0);
        r.nothing("b");
        r.number("p", f64::NEG_INFINITY);
        r.at("q", Position::new(1.5, 2.5));
        r.text("r", "\"");
        r.end();
        let data = Data::default();
        assert_eq!(r.json(&data), r#"{"a":[[],[{}],{"$negzero":true}],"b":{"$undefined":true},"p":{"$nonfinite":"-"},"q":{"x":1.5,"y":2.5},"r":"\""}"#);
    }
}
