/**
 * The made-up data with a plug-in for what it has nothing of by itself: rocks
 * that hold something, a ship that can scoop it up, and more raiders, slow ones
 * that do not fight, with cargo and missiles to take. The data of the specs
 * stay as they are (their digests go by them).
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildSyntheticResources } from 'novaparse/synthetic/resources';
import { DUDE, DUDES, FLETS, OUTF, OUTFS, PERSONS, ROID, SHIP, SHIPS, SYST, SYSTS } from 'novaparse/synthetic/universe';
import { buildResourceFork } from 'resource_fork/write';
import { makeDataFolder } from './rust_switch.mjs';

const FOOD = 0x0001, MINING_SCOOP = 31;
const byId = (list, id) => list.find(def => def.id === id);

/** The made-up data in `dir` with a plug-in of what `change` does to it; what
 * it answers is for NOVA_DATA_PATH. */
async function makeData(dir, change) {
    await makeDataFolder(dir);
    const before = new Map(buildSyntheticResources().map(r => [`${r.type} ${r.id}`, Buffer.from(r.data)]));
    const changed = change().filter(r => !before.get(`${r.type} ${r.id}`)?.equals(Buffer.from(r.data)));
    fs.writeFileSync(path.join(dir, 'Plug-ins/More.ndat'), new Uint8Array(buildResourceFork(changed)));
    return dir;
}

/** Traders instead of raiders in the systems where players are to meet: one who
 * is shot down on the way out does not come along. */
export const makeCalmData = dir => makeData(dir, () => {
    for (const id of [SYST.thessaly, SYST.kestrel]) {
        Object.assign(byId(SYSTS, id), { dudes: [{ id: DUDE.traders, chance: 100 }], persons: [], avgShips: 3 });
    }
    // (And nobody who comes wherever they like.)
    for (const fleet of FLETS) { fleet.linkSyst = SYST.cinder; }
    for (const person of PERSONS) { person.linkSystem = SYST.cinder; }
    return buildSyntheticResources();
});

export const makeMoreData = dir => makeData(dir, () => {
    // (Ones that fight shoot their missiles off, and the hulks to pieces.)
    Object.assign(byId(DUDES, DUDE.raiders), { aiType: 1, flags: byId(DUDES, DUDE.raiders).flags | FOOD });
    const corsair = byId(SHIPS, SHIP.corsair);
    Object.assign(corsair, { speed: 40, shield: 30 });
    corsair.weapons.find(({ ammo }) => ammo > 0).ammo = 40;
    byId(OUTFS, OUTF.cargoPod).mods.push([MINING_SCOOP, 1]);
    byId(SYSTS, SYST.ossory).avgShips = 6;
    const warden = byId(SHIPS, SHIP.warden);
    warden.shield = 12000;
    warden.outfits = [{ id: OUTF.shieldCapacitor, count: 2 }, { id: OUTF.launcher, count: 1 },
        { id: OUTF.missileAmmo, count: 1 }, { id: OUTF.cargoPod, count: 1 }];
    const resources = buildSyntheticResources();
    const rock = new DataView(Uint8Array.from(resources.find(r => r.type === 'r\u00f6id' && r.id === ROID.shoal).data).buffer);
    rock.setInt16(4, 0); // Yield: food,
    rock.setInt16(6, 4); // and as much of it.
    return resources.map(r => r.type === 'r\u00f6id' ? { ...r, data: new Uint8Array(rock.buffer) } : r);
});
