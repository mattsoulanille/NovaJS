//! Recorded per-tick inputs (rust/README.md "Inputs"). The same file drives
//! both engines; `apply_inputs` must match ts_harness/scene_world.mjs
//! `applyInputs` exactly.

use crate::components::FireGroup;
use crate::systems::player::arrival::Arrival;
use crate::systems::player::input::{ByTick, Dropped, Seen, Tick};
use crate::world::{Uuid, World};
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShipInput {
    /// -1, 0, 1 -> MovementState.turning
    pub turn: i8,
    /// 0, 1 -> MovementState.accelerating
    pub thrust: i8,
    /// WeaponsState[*].firing for weapons whose fireGroup != 'secondary'
    pub primary: bool,
    /// WeaponsState[*].firing for weapons whose fireGroup == 'secondary'
    pub secondary: bool,
    /// TargetComponent.target: index into `InputLog::ships`, -1 = none
    pub target: i16,
}

#[derive(Debug, Clone, Default)]
pub struct InputLog {
    /// Ship uuid per column.
    pub ships: Vec<Uuid>,
    /// frames[t - 1][ship] = input applied before step t (t = 1..=ticks).
    pub frames: Vec<Vec<ShipInput>>,
    /// The players' InputRecords by the tick they are applied before
    /// (crate::systems::player::input).
    pub records: ByTick,
    /// The first tick that can still be applied (`confirm`).
    pub(crate) from: usize,
}

#[derive(Deserialize)]
struct RawLog<'a> {
    ships: Vec<String>,
    frames: Vec<Vec<(i8, i8, u8, u8, i16)>>,
    #[serde(borrow, default)]
    records: Vec<&'a serde_json::value::RawValue>,
}

impl InputLog {
    /// Reads a log. An input that no room can take, is noted and met again as its tick is applied; what is no log
    /// is refused whole, and `data` is as it was. (No count of what the records bring together is a reason: there is
    /// no table that they could fill.) The ticks that `unused::free` confirmed stay so, whichever log says what was in them.
    pub fn from_json(text: &str, data: &mut crate::data::Data) -> Result<InputLog, String> {
        data.begin_log();
        let before = data.interned();
        let log = InputLog::read(text, data);
        if log.is_err() {
            data.forget_after(&before);
            data.index_uuid_order_if_none();
        }
        log
    }

    fn read(text: &str, data: &mut crate::data::Data) -> Result<InputLog, String> {
        let raw: RawLog = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let ships = raw.ships.iter()
            .map(|s| data.parse_uuid(s).ok_or_else(|| format!("unknown ship uuid {}", s)))
            .collect::<Result<Vec<_>, _>>()?;
        let frames = raw.frames.into_iter().map(|f| f.into_iter().map(|(turn, thrust, p, s, target)|
            ShipInput { turn, thrust, primary: p != 0, secondary: s != 0, target }).collect()).collect();
        let frames: Vec<Vec<ShipInput>> = frames;
        for (t, f) in frames.iter().enumerate() {
            // (scene_world.mjs `applyInputs` throws for either.)
            if f.len() > ships.len() {
                return Err(format!("frame {}: inputs for {} ships, there are {}", t, f.len(), ships.len()));
            }
            if let Some(i) = f.iter().find(|i| i.target >= 0 && i.target as usize >= ships.len()) {
                return Err(format!("frame {}: target {} of {} ships", t, i.target, ships.len()));
            }
        }
        let records = crate::systems::player::input::load(&raw.records, data)?;
        Ok(InputLog { ships, frames, records, from: data.confirmed })
    }

    /// Reads the next piece of a log that comes in pieces: only of the ticks after what is here.
    pub fn read_on(&mut self, text: &str, data: &mut crate::data::Data) -> Result<(), String> {
        let more = InputLog::from_json(text, data)?;
        assert!(more.frames.is_empty() && self.records.last().is_none_or(|t| more.records.iter().all(|m| m.tick > t.tick)));
        self.records.extend(more.records);
        Ok(())
    }

    /// Puts `text`, a JSON list of records that all name tick `t`, in the place of what the log has for that tick. An
    /// error changes nothing. No state that was made with the old ones may be used any more.
    pub fn set_tick(&mut self, text: &str, t: usize, data: &mut crate::data::Data) -> Result<(), String> {
        data.begin_log();
        let before = data.interned();
        let read = serde_json::from_str::<Vec<&serde_json::value::RawValue>>(text).map_err(|e| e.to_string())
            .and_then(|raw| crate::systems::player::input::load(&raw, data))
            .and_then(|mut l| match l.as_slice() {
                [] => Ok(None),
                [one] if one.tick == t as u64 => Ok(l.pop()),
                _ => Err(format!("records of other ticks than {}", t)),
            });
        match read {
            Ok(new) => {
                let k = self.records.partition_point(|r| r.tick < t as u64);
                let had = self.records.get(k).is_some_and(|r| r.tick == t as u64);
                self.records.splice(k..k + had as usize, new);
                Ok(())
            }
            Err(why) => {
                data.forget_after(&before);
                data.index_uuid_order_if_none();
                Err(why)
            }
        }
    }

    /// The players' records of tick `t`.
    fn at(&self, t: usize) -> Option<&Tick> {
        self.records.binary_search_by_key(&(t as u64), |r| r.tick).ok().map(|k| &self.records[k])
    }

    /// Applies what frame `t` (0-based) holds, before step t -> t + 1: the
    /// ships' inputs, then the players' records. Returns the inputs it dropped, as every
    /// peer does; the room goes on. An error is this peer's alone, and nothing
    /// is applied: `check`.
    pub fn apply(&self, w: &mut World, data: &crate::data::Data, t: usize) -> Result<Vec<Dropped>, String> {
        self.apply_seen(w, data, t, |_, _| {})
    }

    /// `apply`; `seen` is told of each input of the records what became of it, with the room as it is then.
    pub fn apply_seen(&self, w: &mut World, data: &crate::data::Data, t: usize, seen: impl FnMut(&World, Seen)) -> Result<Vec<Dropped>, String> {
        self.apply_frame(w, t)?;
        Ok(self.records(w, data, t, seen))
    }

    fn apply_frame(&self, w: &mut World, t: usize) -> Result<(), String> {
        self.check(t)?;
        if let Some(f) = self.frames.get(t) {
            apply_inputs(w, &self.ships, f);
        }
        Ok(())
    }

    /// Whether this peer can apply frame `t` at all, and why not: the room itself was set to what the engine cannot follow.
    /// (`Tick::stuck`. It is as the log was read, and depends on nothing in the room.)
    pub fn check(&self, t: usize) -> Result<(), String> {
        if t < self.from {
            return Err(format!("tick {} is confirmed: its inputs are gone", t));
        }
        self.at(t).and_then(|t| t.stuck.clone()).map_or(Ok(()), Err)
    }

    /// No tick before `from` is applied again: takes out its records.
    pub(crate) fn confirm(&mut self, from: usize) {
        self.from = self.from.max(from);
        let n = self.records.partition_point(|t| t.tick < self.from as u64);
        self.records.drain(..n);
    }

    /// The first tick that may yet be applied whose inputs are others in `new`: whatever came after it here was made
    /// with inputs that `new` does not have.
    pub fn parts_from(&self, new: &InputLog) -> Option<usize> {
        [self.frames_part(new), self.records_part(new)].into_iter().flatten().min()
    }

    fn frames_part(&self, new: &InputLog) -> Option<usize> {
        let of = |l: &InputLog, t: usize| l.frames.get(t).into_iter().flatten().enumerate()
            .map(|(k, i)| (l.ships[k], *i, usize::try_from(i.target).ok().map(|k| l.ships[k]))).collect::<Vec<_>>();
        // (Of the same ships, what `target` counts is the same.)
        let same = |t: usize| if self.ships == new.ships {
            self.frames.get(t).map_or(&[][..], |f| f) == new.frames.get(t).map_or(&[][..], |f| f)
        } else {
            of(self, t) == of(new, t)
        };
        (self.from.max(new.from)..self.frames.len().max(new.frames.len())).find(|&t| !same(t))
    }

    fn records_part(&self, new: &InputLog) -> Option<usize> {
        let from = self.from.max(new.from) as u64;
        let mut l = [self, new].map(|l| l.records.iter().filter(move |t| t.tick >= from));
        loop {
            let [a, b] = l.each_mut().map(|l| l.next());
            if a.is_none() && b.is_none() {
                return None;
            } else if a != b {
                return a.into_iter().chain(b).map(|t| t.tick as usize).min();
            }
        }
    }

    /// Why each input is dropped that no room can take, whatever goes on in it (`apply` says so when its tick comes).
    pub fn refused(&self) -> impl Iterator<Item = &str> {
        self.records.iter().flat_map(|t| &t.records).flat_map(|r| r.refused())
    }

    /// The ships that its inputs bring, for the checks: also those of inputs that are dropped.
    pub fn arrivals(&self) -> impl Iterator<Item = &Arrival> {
        self.records.iter().flat_map(|t| &t.records).flat_map(|r| r.arrivals())
    }

    /// This log without the inputs that a run of it `dropped` (a check: the room is to go
    /// on as if they had not been sent).
    pub fn without(&self, dropped: &[Dropped]) -> InputLog {
        let mut log = self.clone();
        for d in dropped {
            if let Ok(k) = log.records.binary_search_by_key(&d.tick, |r| r.tick) {
                log.records[k].records.iter_mut().for_each(|r| r.leave_out(d));
            }
        }
        log
    }

    /// Tick `t`'s player records alone (a driver that applies the ships'
    /// inputs its own way).
    #[inline]
    pub fn apply_records(&self, w: &mut World, data: &crate::data::Data, t: usize) -> Result<Vec<Dropped>, String> {
        self.check(t)?;
        Ok(self.records(w, data, t, |_, _| {}))
    }

    /// (A check.) `apply`, the list of the ships turned away held against `kept`.
    pub fn apply_checked(&self, w: &mut World, data: &crate::data::Data, t: usize, kept: &mut crate::systems::player::turned_away::Kept)
        -> Result<Vec<Dropped>, String> {
        self.apply_frame(w, t)?;
        let Some(t) = self.at(t) else { return Ok(Vec::new()) };
        crate::fault::begin();
        let dropped = crate::systems::player::input::apply_checked(w, data, t.tick, &t.records, kept);
        crate::fault::gather(w);
        dropped
    }

    fn records(&self, w: &mut World, data: &crate::data::Data, t: usize, seen: impl FnMut(&World, Seen)) -> Vec<Dropped> {
        let Some(t) = self.at(t) else { return Vec::new() };
        crate::fault::begin();
        let dropped = crate::systems::player::input::apply_records(w, data, t.tick, &t.records, seen);
        crate::fault::gather(w);
        dropped
    }
}

/// Apply one tick's inputs (before `step`).
pub fn apply_inputs(w: &mut World, ships: &[Uuid], frame: &[ShipInput]) {
    // TS: `world.entities.get(uuid)` per ship (a Map); here the binary
    // search of `World::index_of`. (A forward cursor with a full-scan
    // fallback was O(n) for every ship that had died.) Applying inputs
    // only writes the ship's own components, so lookup order does not
    // affect the result.
    for (i, input) in frame.iter().enumerate() {
        // (Out of the list's range: none. A log is refused for it, but a
        // wasm caller's input buffer can hold anything.)
        let target = usize::try_from(input.target).ok().and_then(|t| ships.get(t).copied());
        let Some(idx) = ships.get(i).and_then(|&s| w.index_of(s)) else { continue };
        let e = &mut w.entities[idx];
        if let Some(ms) = e.c.movement.as_mut() {
            ms.turning = input.turn as f64;
            ms.accelerating = input.thrust as f64;
        }
        if let Some(h) = e.c.parts {
            let (p, spill) = w.ship_parts.split(h);
            for s in p.state_mut(spill).into_iter().flatten() {
                s.firing = if s.fire_group == FireGroup::Secondary { input.secondary } else { input.primary };
            }
        }
        if let Some(tc) = e.c.target.as_mut() {
            *tc = target;
        }
    }
}
