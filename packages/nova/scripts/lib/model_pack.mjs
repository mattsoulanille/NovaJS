/** Packs finished models into a plug-in's .rez (docs/model_assets.md 2.1). */
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkModel, glbJson } from 'novadatainterface/model_tags';
import { NodeDataSource } from 'novaparse/data_source';
import { MODEL_RESOURCE, modelNumber } from 'novaparse/plugin_models';
import { readFileResources } from 'novaparse/read_nova_file';
import { encode_macroman } from 'resource_fork/parse';
import { buildRez } from 'resource_fork/write';

/** The resources of a plug-in file, in the order buildRez takes them. */
async function resourcesOf(file) {
    let map;
    try {
        map = await readFileResources(new NodeDataSource(), file);
    } catch (e) {
        throw new Error(`${file} cannot be read as a plug-in: ${e.message}`);
    }
    return Object.values(map).flatMap(byId => Object.values(byId))
        .map(({ type, id, name, data }) => {
            if (!data) {
                throw new Error(`${file} is damaged: it has no data for its ${type} ${id}`);
            }
            return {
                type, id, name,
                data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
            };
        });
}

/** The .glb files named, and those in the folders named. */
async function modelFiles(paths) {
    const files = [];
    for (const given of paths) {
        if ((await fs.stat(given)).isDirectory()) {
            const names = (await fs.readdir(given)).filter(name => /\.glb$/i.test(name));
            if (!names.length) {
                throw new Error(`${given} has no .glb files`);
            }
            files.push(...names.sort().map(name => path.join(given, name)));
        } else {
            files.push(given);
        }
    }
    return files;
}

async function readPackable(file) {
    const fileName = path.basename(file).normalize('NFC');
    const number = modelNumber(fileName);
    if (number === undefined || number > 32767) {
        throw new Error(`${file}: its name must start with its rlëD's number`);
    }
    const data = new Uint8Array(await fs.readFile(file));
    const { errors, tags } = checkModel(glbJson(data), { finished: { bytes: data.length } });
    if (!errors.length && tags.sheetHash === undefined) {
        errors.push('it is not finished: use build first');
    }
    if (errors.length) {
        throw new Error(`${file}: ${errors.join('; ')}`);
    }
    const name = fileName.replace(/^\d+ ?/, '').replace(/\.glb$/i, '');
    try {
        encode_macroman(name);
    } catch {
        throw new Error(`${file}: a resource's name cannot have all of its letters`);
    }
    return { type: MODEL_RESOURCE, id: number, name, data };
}

/**
 * Writes the models at `paths` (files, or folders of them) into the .rez
 * `out`, with every resource of the plug-in file `plugin` if there is one. A
 * model takes the place of one `plugin` has of its number.
 */
export async function packModels(paths, { out, plugin }) {
    if (!/\.rez$/i.test(out)) {
        throw new Error('the packed file must be a .rez');
    }
    const models = new Map();
    for (const file of await modelFiles(paths)) {
        const model = await readPackable(file);
        if (models.has(model.id)) {
            throw new Error(`${file}: there are two models for rlëD ${model.id}`);
        }
        models.set(model.id, model);
    }
    const samePlugin = plugin && path.resolve(plugin) === path.resolve(out);
    const there = samePlugin ? undefined : await fs.stat(out).catch(() => undefined);
    if (there && (await resourcesOf(out)).some(r => r.type !== MODEL_RESOURCE)) {
        throw new Error(`${out} holds more than models, which would be lost: to keep it, `
            + 'name it with --plugin');
    }
    const kept = plugin ? (await resourcesOf(plugin))
        .filter(r => r.type !== MODEL_RESOURCE || !models.has(r.id)) : [];
    const bytes = new Uint8Array(buildRez([...kept, ...models.values()]));
    await fs.mkdir(path.dirname(path.resolve(out)), { recursive: true });
    // Whole or not at all: `out` may be the plug-in itself. What a killed run
    // leaves in a plug-in folder is no plug-in, as its name starts with a dot.
    const target = await fs.realpath(out).catch(() => path.resolve(out));
    const old = await fs.stat(target).catch(() => undefined);
    const unfinished = path.join(path.dirname(target),
        `.${path.basename(target)}.${process.pid}.tmp`);
    try {
        await fs.writeFile(unfinished, bytes, { flush: true });
        if (old) {
            await fs.chmod(unfinished, old.mode);
        }
        await fs.rename(unfinished, target);
    } catch (e) {
        await fs.rm(unfinished, { force: true });
        throw e;
    }
    return { models: models.size, kept: kept.length, bytes: bytes.length };
}
