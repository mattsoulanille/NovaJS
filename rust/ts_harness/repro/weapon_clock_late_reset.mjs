// TS finding: an outfit change wipes every weapon's clock (WeaponsComponent:
// reload, burst, barrel), and does so one step late.
//   node rust/ts_harness/repro/weapon_clock_late_reset.mjs   (exit 1 = not shown)
// Cause: the loadout's change event runs ahead of StepEvent and derives
// WeaponsState; that reassignment's own event is queued behind StepEvent. So
// the step fires the new weapons on the old clock, and only then is the clock
// replaced by a blank one, which forgets a shot fired in that very step.
import { check, grant, HARRIER_LAUNCHER, HARRIER_MISSILE, key, PULSE_BLASTER, SHIELD_CAPACITOR, shots } from './outfit_change.mjs';

const outfits = [[PULSE_BLASTER, 1], [HARRIER_LAUNCHER, 1], [HARRIER_MISSILE, 5]];

// 1. The blaster reloads in 400 ms (24 ticks) and is due at 156, the tick of
// the grant. A key in the same tick, behind the grant, sets `firing` again.
const blaster = (granted) => shots({
    outfits, ticks: 200, log: [[60, key('firePrimary', true)], [156, grant(granted), key('accelerate', true)]],
});
const b = [await blaster(SHIELD_CAPACITOR), await blaster(HARRIER_MISSILE)];
console.log('Blaster (24 ticks), fire held; tick 156: grant, then another key');
console.log(`  a shield outfit: shots at ${b[0].join(' ')}\n  a missile:       shots at ${b[1].join(' ')}`);
check('the control fires at 156 and not at 157', b[0].includes(156) && !b[0].includes(157));
check('two shots in two successive ticks, 156 and 157', b[1].includes(156) && b[1].includes(157));

// 2. The launcher reloads in 2000 ms (120 ticks). Tap, grant, tap again.
const launcher = (granted) => shots({
    outfits, ticks: 200, log: [[130, key('nextSecondary', true)], [131, key('nextSecondary', false)],
        [140, key('fireSecondary', true)], [142, key('fireSecondary', false)], [150, grant(granted)],
        [160, key('fireSecondary', true)], [162, key('fireSecondary', false)]],
});
const l = [await launcher(SHIELD_CAPACITOR), await launcher(HARRIER_MISSILE)];
console.log('Launcher (120 ticks): tap at 140, grant at 150, tap at 160');
console.log(`  a shield outfit: shots at ${l[0].join(' ')}\n  a missile:       shots at ${l[1].join(' ')}`);
check('the control is still reloading at 160', l[0].join() === '140');
check('the grant made the launcher ready at once', l[1].join() === '140,160');
process.exit();
