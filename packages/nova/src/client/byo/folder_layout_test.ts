import 'jasmine';
import {
    DirectoryLike, FileLike, FolderLayoutError, detectFolderLayout, listFolderFiles,
} from './folder_layout.js';

// The layout rule for the folder a player picks (folder_layout.ts,
// docs/byo_data.md): the game's folder, the Nova Files folder itself, or
// the folder above the game's; canonical names whatever the case.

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

function file(name: string, contents: string): FileLike {
    return {
        kind: 'file', name,
        getFile: async () => Object.assign(new Blob([contents]), { lastModified: 7 }),
    };
}

const GAME: Tree = {
    'nova files': { 'Nova Data 1.ndat': 'd1', 'Nova Music.mp3': 'm', '.DS_Store': 'x' },
    'PLUG-INS': {
        'Nuke.rez': 'n',
        'arpia': { 'ARPIA2 - Data 1.rez': 'a', 'deeper': { 'ignored.rez': 'i' } },
        '.hidden': 'h',
    },
    'EV Nova.exe': 'exe',
};

async function paths(picked: DirectoryLike) {
    const layout = await detectFolderLayout(picked);
    return { notes: layout.notes, files: (await listFolderFiles(layout)).map(e => e.path) };
}

describe('folder layout (bring-your-own data)', () => {
    it('reads the game folder: Nova Files and Plug-ins, canonical names', async () => {
        expect(await paths(dir('EV Nova', GAME))).toEqual({
            notes: [],
            files: [
                'Nova Files/Nova Data 1.ndat', 'Nova Files/Nova Music.mp3',
                'Plug-ins/Nuke.rez', 'Plug-ins/arpia/ARPIA2 - Data 1.rez',
            ],
        });
    });

    it('reads the Nova Files folder itself, without plug-ins, and says so', async () => {
        const result = await paths(dir('Nova Files', GAME['nova files'] as Tree));
        expect(result.files).toEqual(['Nova Files/Nova Data 1.ndat', 'Nova Files/Nova Music.mp3']);
        expect(result.notes[0]).toContain('no plug-ins are loaded');
        // A data folder under another name is recognised by its .ndat files.
        const renamed = await paths(dir('Data', GAME['nova files'] as Tree));
        expect(renamed.files.length).toBe(2);
    });

    it('finds the game folder one level down, and names it', async () => {
        const result = await paths(dir('Games', { 'EV Nova 1.1': GAME, 'Other': { 'x.txt': 'x' } }));
        expect(result.notes).toEqual(['Using "EV Nova 1.1" inside the folder you picked.']);
        expect(result.files).toContain('Plug-ins/Nuke.rez');
    });

    it('says what to pick when there is no Nova Files, or two games', async () => {
        await expectAsync(detectFolderLayout(dir('Documents', { 'a.txt': 'a' })))
            .toBeRejectedWith(jasmine.any(FolderLayoutError));
        await expectAsync(detectFolderLayout(dir('Documents', { 'a.txt': 'a' })))
            .toBeRejectedWithError(/no Nova Files folder in "Documents"/);
        await expectAsync(detectFolderLayout(dir('Games', { 'One': GAME, 'Two': GAME })))
            .toBeRejectedWithError(/more than one EV Nova folder \("One", "Two"\)/);
    });

    it('keeps each file\'s modification time (the hash cache key)', async () => {
        const layout = await detectFolderLayout(dir('EV Nova', GAME));
        const entries = await listFolderFiles(layout);
        expect(entries.every(e => e.lastModified === 7)).toBeTrue();
    });
});
