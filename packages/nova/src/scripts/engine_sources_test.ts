import 'jasmine';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { ENGINE_SOURCES } from '../common/generated_build_version.js';

/** packages/nova, from dist/src/scripts. */
const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const RUST = path.join(PACKAGE, '../../rust');

/** The package's build scripts in a place of their own, beside as much of a rust/ as `rust` puts there. */
function run(script: string, rust: (dir: string) => void) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-engine-sources-'));
    try {
        const nova = path.join(root, 'packages/nova');
        fs.mkdirSync(path.join(nova, 'src/common'), { recursive: true });
        fs.cpSync(path.join(PACKAGE, 'scripts'), path.join(nova, 'scripts'),
            { recursive: true, filter: from => !/_browser\.mjs$|fuzz/.test(from) });
        const dist = path.join(nova, 'dist/src');
        fs.mkdirSync(path.join(dist, 'common'), { recursive: true });
        fs.mkdirSync(path.join(dist, 'rust_engine'));
        fs.writeFileSync(path.join(nova, 'package.json'), '{"type":"module"}');
        fs.writeFileSync(path.join(dist, 'common/generated_build_version.js'), "export const ENGINE_SOURCES = '';");
        fs.writeFileSync(path.join(dist, 'rust_engine/engine_manifest.js'), 'export const engineNeeds = 0;');
        fs.writeFileSync(path.join(dist, 'rust_engine/game_tables.js'), 'export const makeGameTables = 0;');
        rust(path.join(root, 'rust'));
        const { status, stderr } = spawnSync(process.execPath,
            [path.join(nova, 'scripts', script)], { encoding: 'utf8' });
        return { status, stderr: stderr.replaceAll(fs.realpathSync(root), '').replaceAll(root, '') };
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

describe('the hash of the Rust sources', () => {
    const none = () => { };
    /** A checkout that somebody has cut down: Cargo.toml, and no crates. */
    const half = (dir: string) => {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'Cargo.toml'), '[workspace]');
    };

    it('needs no rust/ to build the package, which then has no engine', () => {
        expect(run('generate_build_version.mjs', none)).toEqual({ status: 0, stderr: '' });
        const { status, stderr } = run('build_rust.mjs', none);
        expect(status).toBe(1);
        expect(stderr).toBe('build:rust: there are no Rust sources to build the engine from (/rust)\n');
    });

    it('says in one sentence what a rust/ lacks that is not whole', () => {
        for (const [script, by] of [['generate_build_version.mjs', 'build'], ['build_rust.mjs', 'build:rust']] as const) {
            const { status, stderr } = run(script, half);
            expect(status).withContext(script).toBe(1);
            expect(stderr).toMatch(new RegExp(`^${by}: /rust is not whole: /rust/\\S+ is missing \\(.*\\)\\n$`));
        }
    });

    it('is the one this build has', () => {
        if (!fs.existsSync(path.join(RUST, 'Cargo.toml'))) {
            pending('no rust/ beside this package');
        }
        const script = path.join(PACKAGE, 'scripts/engine_sources.mjs');
        expect(execFileSync(process.execPath, ['--input-type=module', '-e',
            `import { engineSources } from ${JSON.stringify(script)}; process.stdout.write(engineSources());`],
        { encoding: 'utf8' })).toBe(ENGINE_SOURCES);
    });
});
