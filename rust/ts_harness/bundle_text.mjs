import { createHash } from 'node:crypto';
import fs from 'node:fs';

/** `v` as JSON text. JSON.stringify writes -0 as `0`; an inertialess
 * ship at rest has a velocity of -0 at genesis, so it is written `-0.0`. */
export function plainText(v) {
    return JSON.stringify(v, (_k, v) => Object.is(v, -0) ? '@-0@' : v).replaceAll('"@-0@"', '-0.0');
}
/** A bundle (makeBundle's) as the engine loads it: without `tsShips`, what TypeScript made of the ships that the engine makes itself. */
export function bundleText({ tsShips, ...bundle }) {
    return plainText(bundle);
}
/** The keys of a bundle that the game's tables are read from (sim::scene::TABLE_KEYS); all others are the room's. */
export const TABLE_KEYS = ['systemOrder', 'gameData', 'outfitOrder', 'weaponOrder', 'hulls', 'otherIds', 'systems', 'law', 'junk'];
const tablesOf = bundle => Object.fromEntries(TABLE_KEYS.filter(k => k in bundle).map(k => [k, bundle[k]]));
/** Of which data a bundle is, as this harness tells them apart: a hash of all that its tables are read from. (A page has its own.) */
const dataId = bundle => createHash('sha256').update(plainText(tablesOf(bundle))).digest('hex');
/** The text of a bundle's tables alone, for `loadTables`. */
export const tablesText = bundle => plainText({ dataId: dataId(bundle), ...tablesOf(bundle) });
/** The text of all else of it, for `loadRoom`. */
export const roomText = bundle => bundleText({ dataId: dataId(bundle), ...Object.fromEntries(Object.entries(bundle).filter(([k]) => !TABLE_KEYS.includes(k))) });
/** A bundle as if read from its files. */
export const copyOf = bundle => JSON.parse(plainText(bundle));
/** Where the `tsShips` of the bundle `file` (*.json) are: a file of its own beside it, which `nova_sim derive <file>` compares the engine's with. */
export const shipsFile = file => file.replace(/\.json$/, '.ships.json');
/** Writes both. */
export function writeBundle(file, bundle) {
    if (!bundle.tsShips) throw new Error(`${file}: a bundle without TypeScript's ships`);
    fs.writeFileSync(file, bundleText(bundle));
    fs.writeFileSync(shipsFile(file), plainText(bundle.tsShips));
}
/** Reads both. */
export function readBundle(file) {
    return { ...JSON.parse(fs.readFileSync(file, 'utf8')), tsShips: JSON.parse(fs.readFileSync(shipsFile(file), 'utf8')) };
}
