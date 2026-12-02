import 'jasmine';
import { DirectoryLike, FileLike, FolderLayoutError, listFolderFiles } from './folder_layout.js';
import { needsBase, scanLibrary, scenarioLayout } from './scenario_library.js';

// Scenario libraries (scenario_library.ts, docs/byo_data.md): the picked
// folder is one game or a folder of scenarios; the rules for plug-in
// folder names, Mac copies, loose files and the base Nova Files.

type Tree = { [name: string]: Tree | string };

function dir(name: string, tree: Tree): DirectoryLike {
    return {
        kind: 'directory', name,
        async *entries() {
            for (const [child, value] of Object.entries(tree)) {
                yield [child, typeof value === 'string' ? file(child, value) : dir(child, value)];
            }
        },
    };
}

/** A directory entry the browser lists but cannot open (a dangling link). */
function brokenDir(name: string): DirectoryLike {
    return {
        kind: 'directory', name,
        // eslint-disable-next-line require-yield
        async *entries() {
            throw new Error('NotFoundError');
        },
    };
}

function file(name: string, contents: string): FileLike {
    return {
        kind: 'file', name,
        getFile: async () => Object.assign(new Blob([contents]), { lastModified: 7 }),
    };
}

const NOVA_FILES: Tree = { 'Nova Data 1.ndat': 'd1', 'Nova Music.mp3': 'm' };

const LIBRARY: Tree = {
    'Nova Files': NOVA_FILES,
    'Pilots': { 'Old Pilot': 'p' },
    'Advanced Launchers': {
        'Plug-ins': { 'Advanced Launchers.rez': 'a' },
        'Plug-ins-mac': { 'Advanced Launchers': '' },
        'Pilots': { 'Launcher Ace': 'p' },
        'pilotlog.txt': 'log',
        'extras.zip': 'z',
    },
    'EV Override for Nova': {
        'Nova Files': { 'Override Data.ndat': 'o' },
        'Nova Plug-ins': { 'Override Patch.rez': 'p' },
        'Play EV Override.nplay': 'x',
        'Override Cheats.rez': 'c',
        'Readme.pdf': 'r',
    },
    'Mac Only': { 'mac_plugins': { 'Some Mac Plug': '' } },
    'Plug-Ins Caps': { 'Plug-Ins': { 'Thing.rez': 't' } },
    'Linked': { 'Nova Files': '' }, // replaced below by a broken link
    'Not a scenario': { 'notes.txt': 'n' },
    'Tools.app': { 'Contents': { 'x': 'y' } },
};

function library(): DirectoryLike {
    const root = dir('EV Library', LIBRARY);
    // "Linked/Nova Files" is a link the browser cannot follow.
    const linked: DirectoryLike = {
        kind: 'directory', name: 'Linked',
        async *entries() {
            yield ['Nova Files', brokenDir('Nova Files')];
            yield ['Plug-ins', dir('Plug-ins', { 'L.rez': 'l' })];
        },
    };
    return {
        kind: 'directory', name: root.name,
        async *entries() {
            for await (const [name, handle] of root.entries()) {
                yield [name, name === 'Linked' ? linked : handle];
            }
        },
    };
}

async function filesOf(layoutFiles: Promise<{ path: string }[]>) {
    return (await layoutFiles).map(e => e.path);
}

describe('scenario library', () => {
    beforeEach(() => spyOn(console, 'info'));

    it('finds every scenario, the base game first, with plug-in counts', async () => {
        const lib = await scanLibrary(library());
        expect(lib.scenarios.map(s => [s.id, s.pluginCount, Boolean(s.ownNovaFiles)])).toEqual([
            ['EV Nova', 0, true],
            ['Advanced Launchers', 1, false],
            ['EV Override for Nova', 1, true],
            ['Linked', 1, false],
            ['Mac Only', 1, false],
            ['Plug-Ins Caps', 1, false],
        ]);
        expect(lib.base?.name).toBe('Nova Files');
        expect(lib.scenarios.find(s => s.id === 'EV Override for Nova')?.hasNplay).toBeTrue();
    });

    it('loads a plug-in-only scenario on the base Nova Files, skipping its Mac copies', async () => {
        const lib = await scanLibrary(library());
        const launchers = lib.scenarios.find(s => s.id === 'Advanced Launchers')!;
        expect(needsBase(launchers)).toBeTrue();
        expect(launchers.notes).toEqual([]);
        expect(await filesOf(listFolderFiles(scenarioLayout(lib, launchers)))).toEqual([
            'Nova Files/Nova Data 1.ndat', 'Nova Files/Nova Music.mp3',
            'Plug-ins/Advanced Launchers.rez',
        ]);
        expect(launchers.pilots?.name).toBe('Pilots');
    });

    it('loads a total conversion\'s own Nova Files and "Nova Plug-ins", skipping loose files', async () => {
        const lib = await scanLibrary(library());
        const override = lib.scenarios.find(s => s.id === 'EV Override for Nova')!;
        expect(await filesOf(listFolderFiles(scenarioLayout(lib, override)))).toEqual([
            'Nova Files/Override Data.ndat', 'Plug-ins/Override Patch.rez',
        ]);
        expect(override.notes).toEqual([]);
        expect(override.skipped).toEqual(['Override Cheats.rez']);
    });

    it('reads a Mac-only plug-ins folder so its files are named as unreadable', async () => {
        const lib = await scanLibrary(library());
        const mac = lib.scenarios.find(s => s.id === 'Mac Only')!;
        expect(mac.notes[0]).toContain('Mac resource-fork plug-ins');
        expect(await filesOf(listFolderFiles(scenarioLayout(lib, mac))))
            .toContain('Plug-ins/Some Mac Plug');
    });

    it('takes "Plug-Ins" in any case, and falls back to the base past an unreadable link', async () => {
        const lib = await scanLibrary(library());
        const caps = lib.scenarios.find(s => s.id === 'Plug-Ins Caps')!;
        expect(await filesOf(listFolderFiles(scenarioLayout(lib, caps))))
            .toContain('Plug-ins/Thing.rez');
        const linked = lib.scenarios.find(s => s.id === 'Linked')!;
        expect(linked.unreadableNovaFiles).toBeTrue();
        expect(scenarioLayout(lib, linked).novaFiles.name).toBe('Nova Files');
    });

    it('asks for a base when a plug-in-only scenario has none in reach', async () => {
        const lib = await scanLibrary(dir('Mods', {
            'Extra Outfits': { 'Plug-ins': { 'EO.rez': 'e' } },
            'Nuke': { 'Plug-ins': { 'Nuke.rez': 'n' } },
        }));
        expect(lib.base).toBeUndefined();
        const extra = lib.scenarios[0];
        expect(() => scenarioLayout(lib, extra)).toThrowError(FolderLayoutError,
            /Pick the base game's Nova Files folder once/);
        const remembered = dir('Nova Files', NOVA_FILES);
        expect(scenarioLayout(lib, extra, remembered).novaFiles).toBe(remembered);
    });

    it('reads the recommended layout: the base game plus a Scenarios folder', async () => {
        const lib = await scanLibrary(dir('My Nova', {
            'Nova Files': NOVA_FILES,
            'Plug-ins': { 'Nuke.rez': 'n' },
            'Pilots': { 'Base Pilot': 'p' },
            'Scenarios': {
                'Acheron': { 'Plug-ins': { 'Acheron.rez': 'a' }, 'Pilots': { 'Ace': 'p' } },
                'EV Override': { 'Nova Files': { 'Override Data.ndat': 'o' } },
                'Notes': { 'readme.txt': 'r' },
            },
        }));
        expect(lib.scenarios.map(s => [s.id, s.pluginCount, Boolean(s.ownNovaFiles)])).toEqual([
            ['EV Nova', 1, true], ['Acheron', 1, false], ['EV Override', 0, true],
        ]);
        const [base, acheron, override] = lib.scenarios;
        expect(base.pilots?.name).toBe('Pilots');
        expect(await filesOf(listFolderFiles(scenarioLayout(lib, acheron)))).toEqual([
            'Nova Files/Nova Data 1.ndat', 'Nova Files/Nova Music.mp3', 'Plug-ins/Acheron.rez',
        ]);
        // A scenario with its own Nova Files uses ONLY those (Matthew: "If
        // there's a Nova Files folder, omit the original nova files").
        expect(await filesOf(listFolderFiles(scenarioLayout(lib, override))))
            .toEqual(['Nova Files/Override Data.ndat']);
        expect(await filesOf(listFolderFiles(scenarioLayout(lib, base)))).toEqual([
            'Nova Files/Nova Data 1.ndat', 'Nova Files/Nova Music.mp3', 'Plug-ins/Nuke.rez',
        ]);
    });

    it('still takes one game folder (named as its folder), or the Nova Files folder itself', async () => {
        const game = await scanLibrary(dir('My Game', {
            'Nova Files': NOVA_FILES, 'Plug-ins': { 'Nuke.rez': 'n' },
        }));
        expect(game.scenarios.map(s => s.id)).toEqual(['My Game']);
        const nova = await scanLibrary(dir('Nova Files', NOVA_FILES));
        expect(nova.scenarios.length).toBe(1);
        expect(nova.scenarios[0].notes[0]).toContain('no plug-ins are loaded');
        await expectAsync(scanLibrary(dir('Documents', { 'a.txt': 'a' })))
            .toBeRejectedWithError(/no Nova Files folder in "Documents"/);
    });
});
