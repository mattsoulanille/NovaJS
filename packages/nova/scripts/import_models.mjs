/**
 * Makes a display pack (docs/display_packs.md) out of 3D models: shrinks each
 * GLB to what a ship a few hundred pixels long needs, and works out the
 * scale, camera angle, centre and bank that lay it over the sprite sheet it
 * replaces.
 *
 *   node scripts/import_models.mjs <list.json> <pack directory> [id ...]
 *   (from packages/nova, after `npm run build`)
 *
 * The list:
 *
 *   { "models": [
 *       { "id": "shuttle", "file": "shuttle/Shuttle.glb", "ship": 128 },
 *       { "id": "ir-missile", "file": "projectiles/3003.glb", "weapon": 134 },
 *       { "id": "radar-234", "file": "...", "weapon": 234, "only": [234] }
 *     ] }
 *
 * `ship` / `weapon` (stock ids) name the sprite sheet: everything drawn from
 * that sheet gets the model. `only` limits a model to those weapons, for
 * weapons that share a sheet. `yaw` is for a model whose nose is not +X (180
 * for one that flies backwards). It, `engineMaterials`, `triangles`,
 * `textureSize` and `exposure` override the defaults.
 *
 * The fit projects the model's own outline at every heading and compares it
 * with the sprites' opaque pixels. It prints the overlap (intersection over
 * union, 1 is perfect): a low one means the wrong file, the wrong ship or a
 * nose that does not point down +X.
 *
 * MODELS is the directory the list's `file`s are in (default: the list's
 * own). scripts/nova_models.json lists the EV Nova modelling project's.
 * NOVA_DATA_PATH overrides where the Nova files are read from.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NovaParse } from 'novaparse/nova_parse';
import { PNG } from 'pngjs';
import {
    atClipStart, DEG, fitModel, geometryOf, readModel, shrink, writeModel,
} from './lib/model_files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOVA_DATA = process.env.NOVA_DATA_PATH ?? path.join(here, '../Nova_Data');
const [listPath, packPath, ...onlyIds] = process.argv.slice(2);
if (!listPath || !packPath) {
    console.error('usage: node scripts/import_models.mjs <list.json> <pack directory> [id ...]');
    process.exit(1);
}

/** Emissive engine parts, by the names the modelling project gives them. */
const ENGINE_MATERIAL = /^(drive|engine glow|drive (glow|heart|throat)|exhaust|plume)\b/i;

// ── Sprites ────────────────────────────────────────────────────────────

/** The sheet of a stock ship or weapon: masks of its opaque pixels. */
async function readSprites(nova, entry) {
    const kind = entry.ship !== undefined ? 'Ship' : 'Weapon';
    const data = await nova.data[kind].get(`nova:${entry.ship ?? entry.weapon}`);
    if (data.spinFrameInterval > 0) {
        throw new Error('its sprites are the frames of a spin, not headings: '
            + 'the game would not use a model for it');
    }
    const image = data.animation.images.baseImage;
    const frames = Object.values(
        (await nova.data.SpriteSheetFrames.get(image.id)).frames);
    const png = PNG.sync.read(Buffer.from(
        await nova.data.SpriteSheetImage.get(image.id)));
    const mask = ({ frame: { x, y, w, h } }) => {
        const on = new Uint8Array(w * h);
        for (let row = 0; row < h; row++) {
            for (let column = 0; column < w; column++) {
                const at = 4 * ((y + row) * png.width + x + column);
                // A ship's unlit side is black but there; a shot's sheet
                // is a glow on black, which is not.
                on[row * w + column] = png.data[at + 3] > 127 && (kind === 'Ship'
                    || png.data[at] + png.data[at + 1] + png.data[at + 2] > 24) ? 1 : 0;
            }
        }
        return { w, h, on };
    };
    const { normal, left } = image.frames;
    const set = ({ start, length }) => frames.slice(start, start + length).map(mask);
    return {
        sheet: image.id, normal: set(normal),
        left: left && left.start + left.length <= frames.length ? set(left) : undefined,
    };
}

// ── The pack ───────────────────────────────────────────────────────────

const round = (value, digits) => Number(value.toFixed(digits));

async function importModel(nova, root, entry) {
    const document = await readModel(path.resolve(root, entry.file));
    const sprites = await readSprites(nova, entry);
    const fit = fitModel(atClipStart(document, () => geometryOf(document)), sprites,
        { yaw: entry.yaw });
    const engineMaterials = entry.engineMaterials ?? (entry.ship === undefined ? []
        : document.getRoot().listMaterials()
            .filter(m => ENGINE_MATERIAL.test(m.getName())
                && m.getEmissiveFactor().some(v => v > 0))
            .map(m => m.getName()));
    const { before, after, draws } = await shrink(document,
        { ...entry, engineMaterials });

    const model = {
        name: entry.name ?? (entry.ship === undefined ? entry.id
            : path.basename(entry.file, '.glb')),
        file: entry.id,
        replaces: entry.only
            ? { weapons: entry.only.map(id => `nova:${id}`) }
            : { spriteSheets: [sprites.sheet] },
        scale: round(fit.scale, 4),
        elevation: round(fit.elevation / DEG, 1),
        center: fit.center.map(v => round(v, 4)),
        yaw: round(fit.yaw / DEG, 1),
        bank: fit.bank,
        ...(entry.exposure !== undefined ? { exposure: entry.exposure } : {}),
        engineMaterials,
    };
    const glb = await writeModel(document);
    await fs.writeFile(path.join(packPath, 'ModelFile', entry.id + '.glb'), glb);
    await fs.writeFile(path.join(packPath, 'Model', entry.id + '.json'),
        JSON.stringify(model, null, 4) + '\n');
    return [entry.id.padEnd(26), sprites.sheet.padEnd(10),
        `overlap ${fit.overlap.toFixed(2)}`,
        fit.bankOverlap === undefined ? ' '.repeat(17)
            : `bank ${String(fit.bank).padStart(3)} (${fit.bankOverlap.toFixed(2)})`,
        `elev ${model.elevation}`.padEnd(9), `yaw ${model.yaw}`.padEnd(7),
        `${before} -> ${after} triangles, ${draws} draws, ${(glb.length / 1024).toFixed(0)} KB`,
        engineMaterials.join(', '),
    ].join('  ');
}

const list = JSON.parse(await fs.readFile(listPath, 'utf8'));
// The stock data alone: a plug-in may replace the sheet a model was made for.
const nova = new NovaParse(NOVA_DATA, false,
    { novaFiles: 'Nova Files', novaPlugins: null });
await fs.mkdir(path.join(packPath, 'Model'), { recursive: true });
await fs.mkdir(path.join(packPath, 'ModelFile'), { recursive: true });
const MODELS = process.env.MODELS ?? path.dirname(listPath);
let failed = 0;
for (const entry of list.models) {
    if (onlyIds.length > 0 && !onlyIds.includes(entry.id)) {
        continue;
    }
    try {
        console.log(await importModel(nova, MODELS, entry));
    } catch (e) {
        failed++;
        console.error(`${entry.id}: ${e instanceof Error ? e.message : e}`);
    }
}
process.exit(failed ? 1 : 0);
