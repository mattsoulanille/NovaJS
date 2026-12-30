// TS finding: the fire key stays down across an outfit change, but the ship
// stops firing until some other control event arrives.
//   node rust/ts_harness/repro/held_fire_dropped.mjs   (exit 1 = not shown)
// Cause: OutfitWeaponProvider (ship/outfit_plugin.ts) derives WeaponsState again with every
// `firing` false; ControlPlayerWeapons (combat/weapon_plugin.ts) sets `firing` from the keys, but only
// when a ShipControlEvent comes. The client sends no auto-repeat of a held key.
import { check, grant, HARRIER_LAUNCHER, HARRIER_MISSILE, key, PULSE_BLASTER, SHIELD_CAPACITOR, shots } from './outfit_change.mjs';

const outfits = [[PULSE_BLASTER, 1], [HARRIER_LAUNCHER, 1], [HARRIER_MISSILE, 5]];
const run = (granted) => shots({
    outfits, ticks: 300,
    log: [[60, key('firePrimary', true)], [150, grant(granted)], [240, key('accelerate', true)]],
});
const plain = await run(SHIELD_CAPACITOR), dropped = await run(HARRIER_MISSILE);
console.log('Fire held from tick 60. Tick 150: a mission grants an outfit. Tick 240: another key goes down.');
console.log(`  a shield outfit (no change event): shots at ${plain.join(' ')}`);
console.log(`  a missile (loadout reassigned):    shots at ${dropped.join(' ')}`);
const between = s => s.filter(t => t >= 150 && t < 240).length;
check('fire goes on when nothing is reassigned', between(plain) > 0);
check('no shot from the grant to the next control event', between(dropped) === 0);
check('fire resumes at that control event', dropped.includes(240));
process.exit();
