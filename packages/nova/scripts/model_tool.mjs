/**
 * Checks 3D models against docs/model_assets.md, shows them beside their
 * sprites, and makes them ready for a plug-in's `models` folder.
 *
 *   node scripts/model_tool.mjs check   [options] <model.glb>
 *   node scripts/model_tool.mjs preview [options] <model.glb>
 *   node scripts/model_tool.mjs build   [options] <model.glb>
 *   node scripts/model_tool.mjs refit   [options] <finished.glb>
 *   node scripts/model_tool.mjs pack    --out <plug-in.rez> [--plugin <file>]
 *                                       <finished.glb or folder of them> ...
 *   (from packages/nova, after `npm run build`)
 *
 *   check    says what is wrong with the file, and stops.
 *   preview  also writes `<name> preview.png`: the finished model above its
 *            sprites, drawn by the game's own renderer, with each glow, both
 *            banks and the clip. It prints how bright the model is beside
 *            its sprites and how far apart the two's glows are. A file with
 *            mistakes is shown as far as it can be.
 *   build    writes the finished `models/<number> <name>.glb`, or nothing if
 *            the file has a mistake.
 *   refit    does the same for a file that is finished already, and changes
 *            nothing in it but how it is held and lit.
 *   pack     puts finished models in one .rez, as glTF resources. With
 *            --plugin, all that is in that plug-in file goes in too; it may be
 *            the same file as --out. The game reads models from either place.
 *
 *   --ship N, --weapon N, --stellar N   the stock ship, weapon or stellar
 *            whose sprites the model replaces. None: it is something new.
 *   --out DIR     where to write (default: the current directory)
 *   --keep LAYER  keeps the sprites' thrust, lights or weapon glow, for a
 *            model that has none of its own. May be repeated.
 *   --exposure N  the light on the hull (docs/model_assets.md 1.9), instead of
 *            what makes it as bright as its sprites
 *
 * Instead of one model, a list and perhaps some ids from it:
 *
 *   node scripts/model_tool.mjs preview models.json [id ...]
 *
 *   { "models": [
 *       { "id": "starbridge", "file": "Starbridge.glb", "ship": 133 },
 *       { "id": "gate", "file": "Hypergate.glb", "stellar": 1212,
 *         "keepSprites": ["weapon"], "triangles": 40000, "textureSize": 1024 }
 *     ] }
 *
 * The files are looked for beside the list, or in MODELS. NOVA_DATA_PATH says
 * where the Nova files are; CHROME_PATH which browser draws the preview.
 * Exits with 1 if any model has a mistake.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkModel, glbJson, MODEL_EXPOSURE, MODEL_LAYERS } from 'novadatainterface/model_tags';
import {
    atClipEnd, atClipStart, DEG, fitModel, geometryOf, overlap, readModel,
    shrink, turnedTo, withSceneTags, writeModel,
} from './lib/model_files.mjs';
import { openPreviews } from './lib/model_preview.mjs';
import { packModels } from './lib/model_pack.mjs';
import { readStock, stockData } from './lib/model_sprites.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOVA_DATA = process.env.NOVA_DATA_PATH ?? path.join(here, '../Nova_Data');
const COMMANDS = ['check', 'preview', 'build', 'refit', 'pack'];

/** A hull that needs less or more light than this to be as bright as its
 * sprites has the wrong paint. */
const GOOD_EXPOSURE = [0.5, 2];
/** A fit worse than this is usually the wrong file, ship or nose. A shot is
 * a few pixels long, and never fits so well. */
const GOOD_OVERLAP = { ship: 0.6, stellar: 0.6, weapon: 0.4 };
/** Less of its sprites' light than this and a glow is missing something. */
const GLOW_LIGHT = 0.5;
/** Pixels between the middles of the model's glow and the sprites'. */
const GLOW_APART = 3;

const round = (value, digits) => Number(value.toFixed(digits));

function readArguments() {
    const usage = message => {
        console.error(`${message}\nusage: node scripts/model_tool.mjs `
            + 'check|preview|build|refit [--ship N | --weapon N | --stellar N] [--out DIR] '
            + '[--keep LAYER] [--exposure N] <model.glb>\n       ... <list.json> [id ...]\n       '
            + '... pack --out <plug-in.rez> [--plugin <file>] <finished.glb or folder> ...');
        process.exit(2);
    };
    let parsed;
    try {
        parsed = parseArgs({
            allowPositionals: true, options: {
                ship: { type: 'string' }, weapon: { type: 'string' },
                stellar: { type: 'string' }, out: { type: 'string' },
                keep: { type: 'string', multiple: true, default: [] },
                plugin: { type: 'string' },
                exposure: { type: 'string' },
            },
        });
    } catch (e) {
        usage(e.message);
    }
    const { values, positionals: [command, file, ...ids] } = parsed;
    if (!COMMANDS.includes(command) || !file) {
        usage('say what to do, and with which file');
    }
    if (command === 'pack' ? !values.out : values.plugin !== undefined) {
        usage(command === 'pack' ? 'say which .rez to write, with --out'
            : '--plugin is for pack');
    }
    const kinds = ['ship', 'weapon', 'stellar'].filter(k => values[k] !== undefined);
    if (kinds.length > 1 || kinds.some(k => !/^\d+$/.test(values[k]))) {
        usage('give one ship, weapon or stellar, by its number');
    }
    const exposure = values.exposure && Number(values.exposure);
    if (exposure !== undefined && !(exposure >= MODEL_EXPOSURE[0]
        && exposure <= MODEL_EXPOSURE[1])) {
        usage(`the exposure is from ${MODEL_EXPOSURE.join(' to ')}`);
    }
    return { command, file, ids, exposure, out: values.out ?? '.', keep: values.keep, kinds, values, usage };
}

const { command, file, ids, exposure: givenExposure, out, keep, kinds, values, usage } = readArguments();

if (command === 'pack') {
    if (kinds.length || keep.length || givenExposure !== undefined) {
        usage('pack takes finished models as they are');
    }
    try {
        const { models, kept, bytes } = await packModels([file, ...ids],
            { out, plugin: values.plugin });
        console.log(`ok   ${path.resolve(out)}: ${models} models`
            + (values.plugin ? ` and ${kept} other resources` : '')
            + `, ${(bytes / 1e6).toFixed(1)} MB`);
        process.exit(0);
    } catch (e) {
        console.log(`FAIL pack\n     mistake: ${e.message}`);
        process.exit(1);
    }
}

async function readEntries() {
    if (!file.toLowerCase().endsWith('.json')) {
        if (ids.length) {
            usage('give one model at a time, or a list');
        }
        return [{
            id: path.basename(file, path.extname(file)), path: file, keepSprites: keep,
            ...Object.fromEntries(kinds.map(k => [k, Number(values[k])])),
        }];
    }
    if (kinds.length || keep.length) {
        usage('a list says itself what its models replace');
    }
    const { models } = JSON.parse(await fs.readFile(file, 'utf8'));
    const unknown = ids.filter(id => !models.some(m => m.id === id));
    if (unknown.length) {
        usage(`the list has no ${unknown.join(', ')}`);
    }
    const root = process.env.MODELS ?? path.dirname(file);
    return models.filter(m => !ids.length || ids.includes(m.id))
        .map(m => ({ ...m, path: path.resolve(root, m.file) }));
}

/** How well the hull lies over sprite set `set`, where the clip is now. */
function overlapWith(document, stock, fit, set) {
    const geometry = geometryOf(document);
    const step = Math.max(1, Math.floor(stock.headings / 8));
    let sum = 0, count = 0;
    for (let i = 0; i < stock.headings; i += step) {
        const heading = 2 * Math.PI * i / stock.headings;
        sum += overlap(turnedTo(geometry, heading, 0, 0), stock.mask(i, set),
            fit, heading, 0);
        count++;
    }
    return sum / count;
}

/** Fits, shrinks and labels a model: the file as the game gets it. A `finished`
 * one, given as its bytes, only gets new labels. */
async function finish(entry, document, tags, stock, notes, finished) {
    // First, for the fit to have fewer triangles to lay over the sprites.
    const size = finished ? undefined : await shrink(document, entry);
    // The angle a finished file has was found for it, unless one picture was all
    // there was to go by.
    const elevation = finished && stock?.headings > 1 ? undefined : tags.elevation;
    const extras = {};
    if (stock) {
        const geometry = atClipStart(document, () => geometryOf(document));
        const fit = fitModel(geometry, {
            normal: stock.frames === 'headings' ? stock.masks(0) : [stock.mask(0, 0)],
            left: stock.banks ? stock.masks(1) : undefined,
        }, {
            elevation,
            poses: tags.clips.size
                ? [atClipEnd(document, () => geometryOf(document))] : [],
        });
        notes.push(`fit: ${(fit.overlap * 100).toFixed(0)}% overlap, camera at `
            + `${round(fit.elevation / DEG, 1)} degrees, `
            + `${round(fit.distance / fit.reach, 1)} times the hull's reach away`
            + (stock.banks ? `, banks ${fit.bank} degrees`
                + ` (${(fit.bankOverlap * 100).toFixed(0)}%)` : ''));
        if (fit.overlap < GOOD_OVERLAP[stock.kind]) {
            notes.warn('it does not lie well over its sprites: is it the right '
                + 'file, and is its nose +X?');
        }
        if (fit.bank < 0) {
            notes.warn('it banks the wrong way to match its sprites: is it upside '
                + 'down or mirrored?');
        }
        if (stock.clip === 'fold' && tags.clips.has('fold') && stock.sets > 1) {
            const last = stock.sets - 1;
            const right = overlapWith(document, stock, fit, 0)
                + atClipEnd(document, () => overlapWith(document, stock, fit, last));
            const wrong = overlapWith(document, stock, fit, last)
                + atClipEnd(document, () => overlapWith(document, stock, fit, 0));
            if (wrong > right + 0.02) {
                notes.warn('the fold looks backwards: it must start open and end '
                    + 'folded');
            }
        }
        Object.assign(extras, {
            nova_scale: round(fit.scale, 4),
            nova_elevation: round(fit.elevation / DEG, 1),
            nova_distance: round(fit.distance, 4),
            nova_center: fit.center.map(v => round(v, 4)),
            nova_bank: Math.max(0, fit.bank),
            nova_headings: stock.headings, nova_sheet_hash: stock.hash,
        });
    }
    let glb = withSceneTags(finished ?? await writeModel(document), extras);
    if (stock) {
        const { tags } = checkModel(glbJson(glb));
        let exposure = givenExposure;
        if (exposure === undefined) {
            previews ??= await openPreviews();
            exposure = await previews.exposure(
                { glb, tags, stock, limits: MODEL_EXPOSURE });
        }
        if (exposure !== undefined) {
            glb = withSceneTags(glb, { nova_exposure: round(exposure, 3) });
            notes.push(`exposure: ${exposure.toFixed(2)}`);
            if (exposure < GOOD_EXPOSURE[0] || exposure > GOOD_EXPOSURE[1]) {
                notes.warn(`its paint is too ${exposure > 1 ? 'dark' : 'bright'}: `
                    + `it needs ${exposure.toFixed(2)} times the light to match its `
                    + 'sprites');
            }
        }
    }
    if (!size) {
        return { glb };
    }
    notes.push(`size: ${size.before.toLocaleString('en')} -> `
        + `${size.after.toLocaleString('en')} triangles, ${size.draws} draws, `
        + `${Math.ceil(glb.length / 1024)} KB`);
    return { glb, textureSide: size.textureSide };
}

/** Says whether the loop ends where it began, and no sooner. */
function loopWarning(unlike) {
    const most = Math.max(...unlike);
    if (most < 0.05) {
        return 'the loop moves nothing that shows';
    }
    if (unlike[unlike.length - 1] > most * 0.25) {
        return 'the loop does not end on a pose that looks like its start: it will '
            + 'jump once a round';
    }
    // The first step where it is as good as back, having been away.
    let away = false;
    for (let i = 0; i < unlike.length / 2; i++) {
        away ||= unlike[i] > most * 0.5;
        if (away && unlike[i] <= Math.max(unlike[unlike.length - 1] * 1.5, most * 0.12)) {
            return `the loop looks like its start again after about 1/${
                Math.round(unlike.length / (i + 1))} of it: one repeat is enough, `
                + 'and with more it spins too fast';
        }
    }
    return undefined;
}

let nova, previews;
async function handle(entry) {
    const notes = [], warnings = [];
    notes.warn = message => warnings.push(message);
    const stock = ['ship', 'weapon', 'stellar'].some(k => entry[k] !== undefined)
        ? await readStock(nova ??= stockData(NOVA_DATA), entry) : undefined;
    for (const layer of entry.keepSprites ?? []) {
        if (!MODEL_LAYERS.includes(layer)) {
            throw new Error(`there is no ${layer} layer to keep: `
                + `${MODEL_LAYERS.join(', ')}`);
        }
    }
    const sprites = stock && {
        layers: stock.layers, keep: entry.keepSprites, frames: stock.frames,
        clip: stock.clip,
    };
    const source = await fs.readFile(entry.path);
    const check = checkModel(glbJson(source), { sprites });
    const errors = [...check.errors];
    warnings.push(...check.warnings);
    const report = () => {
        console.log(`${errors.length ? 'FAIL' : 'ok  '} ${entry.id}`
            + (stock ? ` (${stock.name}, rlëD ${stock.number})` : ' (new)'));
        errors.forEach(message => console.log(`     mistake: ${message}`));
        warnings.forEach(message => console.log(`     warning: ${message}`));
        notes.forEach(message => console.log(`     ${message}`));
        return errors.length === 0;
    };
    if (command === 'check' || (command !== 'preview' && errors.length)) {
        return report();
    }
    if (command !== 'preview' && !stock) {
        errors.push('drawing sprites for something new is not built yet '
            + '(docs/model_assets.md 2.8): only a preview can be made');
        return report();
    }

    let finished;
    try {
        finished = await finish(entry, await readModel(entry.path), check.tags, stock, notes,
            command === 'refit' ? source : undefined);
    } catch (e) {
        errors.push(`it cannot be made ready: ${e.message}`);
        return report();
    }
    const { glb, textureSide } = finished;
    const final = checkModel(glbJson(glb),
        { sprites, finished: { bytes: glb.length, textureSide } });
    errors.push(...final.errors.filter(message => !errors.includes(message)));

    if (command === 'preview') {
        if (final.tags.scale === undefined) {
            return report(); // New art that does not say its size.
        }
        previews ??= await openPreviews();
        const seen = await previews.preview({ glb, tags: final.tags, stock });
        if (seen.brightness !== undefined) {
            notes.push(`brightness: ${seen.brightness.toFixed(2)} of its sprites'`);
        }
        for (const [layer, { brightness, apart }] of Object.entries(seen.glows)) {
            notes.push(`${layer} glow: `
                + (brightness === undefined ? 'the sprites\' is black'
                    : `${brightness.toFixed(2)} of its sprites' light`)
                + (apart === undefined ? '' : `, ${apart.toFixed(1)} pixels from it`));
            if (brightness < GLOW_LIGHT) {
                warnings.push(`the ${layer} glow gives much less light than the sprites'`
                    + (layer === 'thrust' ? ': does it have a plume?' : ''));
            }
            if (apart > GLOW_APART) {
                warnings.push(`the ${layer} glow is ${apart.toFixed(1)} pixels from the `
                    + 'sprites\'');
            }
        }
        const loop = seen.loop && loopWarning(seen.loop);
        if (loop) {
            warnings.push(loop);
        }
        seen.problems.forEach(problem => errors.push(`while drawing: ${problem}`));
        await fs.mkdir(out, { recursive: true });
        const picture = path.resolve(out, `${entry.id} preview.png`);
        await fs.writeFile(picture, seen.png);
        notes.push(`picture: ${picture}`);
    } else if (!errors.length) {
        const folder = path.join(out, 'models');
        await fs.mkdir(folder, { recursive: true });
        const name = (entry.name ?? stock.name).replace(/[/\\:]/g, '-');
        const written = path.resolve(folder, `${stock.number} ${name}.glb`);
        await fs.writeFile(written, glb);
        notes.push(`written: ${written}`);
    }
    return report();
}

let good = true;
try {
    for (const entry of await readEntries()) {
        try {
            good = await handle(entry) && good;
        } catch (e) {
            good = false;
            console.log(`FAIL ${entry.id}\n     mistake: ${e.message}`);
        }
    }
} finally {
    await previews?.close();
}
process.exit(good ? 0 : 1);
