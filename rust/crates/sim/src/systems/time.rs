use crate::world::World;

/// TS `TimeSystem` ('time'), fixed-timestep branch (simulation worlds always
/// use `useFixedTimestep(world, 1000 / 60)`).
pub fn time_system(w: &mut World) {
    let d = w.fixed_delta_ms;
    w.time.delta_ms = d;
    w.time.delta_s = d / 1000.0;
    w.time.time += d;
    w.time.frame += 1.0;
}
