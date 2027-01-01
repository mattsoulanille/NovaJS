/**
 * Makes a plug-in for testing: Earth's outfitter and shipyard sell every
 * stock outfit and ship for one credit, whatever the pilot has done.
 *
 *   node scripts/test_shop_plugin.mjs <Nova_Data folder> <out.rez>
 *
 * It is made from the player's own game files and holds copies of them, so
 * the result is never checked in or given away. Needs `npm run build`.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { IDSpaceHandler } from 'novaparse/id_space_handler';
import { patchResource } from 'novaparse/plugin_kit/resource_fields';
import { buildResourceFork } from 'resource_fork/write';

const EARTH = 128;

const [dataPath, out] = process.argv.slice(2);
if (!dataPath || !out) {
    console.error('usage: test_shop_plugin.mjs <Nova_Data folder> <out.rez>');
    process.exit(2);
}

const space = await new IDSpaceHandler(path.resolve(dataPath)).getIDSpace();
if (space instanceof Error) {
    throw space;
}
const view = data => new DataView(data.buffer, data.byteOffset, data.byteLength);
const sold = { availability: '', require: 0, buyRandom: 100, cost: 1 };
const resources = [];
/** Patches every stock resource of a type. */
const patch = (type, fields, wanted = () => true) => {
    for (const [id, resource] of Object.entries(space[type])) {
        if (id.startsWith('nova:') && wanted(resource)) {
            resources.push({
                type, id: resource.id, name: resource.name,
                data: patchResource(type, resource.data.buffer
                    ? new Uint8Array(resource.data.buffer, resource.data.byteOffset,
                        resource.data.byteLength) : resource.data,
                fields(view(resource.data))),
            });
        }
    }
};
// oütf Flags 0x0100, 0x1000, 0x4000 and shïp Flags3 0x0100, 0x0200, 0x4000
// hide an item, or hide others behind it.
patch('oütf', data => ({ ...sold, flags: data.getUint16(12) & ~0x5100 }));
patch('shïp', data => ({
    ...sold,
    flags3: data.byteLength >= 1832 ? data.getUint16(1830) & ~0x4300 : 0,
}));
// Flags 0x4 and 0x8: it has an outfitter and a shipyard.
patch('spöb', data => ({ techLevel: 32767, flags: (data.getUint32(6) | 0xc) >>> 0 }),
    ({ id }) => id === EARTH);

await mkdir(path.dirname(path.resolve(out)), { recursive: true });
await writeFile(out, Buffer.from(buildResourceFork(resources)));
const count = type => resources.filter(r => r.type === type).length;
console.log(`${out}: ${count('oütf')} outfits and ${count('shïp')} ships, sold at `
    + resources.find(r => r.type === 'spöb')?.name);
