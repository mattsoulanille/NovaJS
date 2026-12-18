import 'jasmine';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { prewarmSounds } from './ui_sound.js';

describe('prewarmSounds', () => {
    function assets(defined: string[] | undefined, asked: string[],
        broken: string[] = []) {
        return {
            ...(defined ? { ids: Promise.resolve({ StringTable: [], SoundFile: defined }) } : {}),
            data: {
                Sound: {
                    get: async (id: string) => {
                        asked.push(id);
                        if (broken.includes(id)) {
                            throw new Error('does not decode');
                        }
                    },
                },
            },
        } as unknown as DisplayAssetDataInterface;
    }

    it('asks only for the sounds the data defines', async () => {
        const warn = spyOn(console, 'warn');
        const asked: string[] = [];
        await prewarmSounds(assets(['nova:150'], asked), ['nova:150', 'nova:390']);
        expect(asked).toEqual(['nova:150']);
        expect(warn).not.toHaveBeenCalled();
    });

    it('reports a defined sound that fails, and loads the rest', async () => {
        const warn = spyOn(console, 'warn');
        const asked: string[] = [];
        await prewarmSounds(assets(['nova:150', 'nova:151'], asked, ['nova:150']),
            ['nova:150', 'nova:151']);
        expect(asked).toEqual(['nova:150', 'nova:151']);
        expect(warn.calls.allArgs().map(args => args[0]))
            .toEqual(['Sound nova:150 could not be loaded:']);
    });

    it('asks for everything without id lists', async () => {
        const asked: string[] = [];
        await prewarmSounds(assets(undefined, asked), ['nova:150', 'nova:390']);
        expect(asked).toEqual(['nova:150', 'nova:390']);
        await prewarmSounds(undefined, ['nova:150']);
    });
});
