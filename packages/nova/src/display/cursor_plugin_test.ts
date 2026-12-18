import 'jasmine';
import * as PIXI from 'pixi.js';
import { getDefaultTitleScreenData, TitleScreenData } from 'novadatainterface/title_screen_data';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { GameCursor } from './cursor_plugin.js';

describe('GameCursor', () => {
    function assets(title: TitleScreenData | undefined, picts: string[],
        frames: string[]) {
        return {
            data: {
                ...(title ? { TitleScreen: { get: async () => title } } : {}),
                SpriteSheetFrames: {
                    get: async (id: string) => {
                        frames.push(id);
                        return { frames: {} };
                    },
                },
            },
            textureFromPictAsync: async (id: string) => {
                picts.push(id);
                // A 69 x 69 stand-in picture: the 3 x 3 grid of 23 x 23.
                return new PIXI.Texture(new PIXI.BaseTexture(new PIXI.CanvasResource(
                    { width: 69, height: 69 } as unknown as HTMLCanvasElement)));
            },
        } as unknown as DisplayAssetDataInterface;
    }

    it('cuts a PICT cursor (Ashen Galaxy, Acheron: no rlëD 8080) into its spïn\'s '
        + '3 x 3 frames, once per page', async () => {
        const title = getDefaultTitleScreenData();
        title.cursor = {
            source: 'pict', image: 'ag:8080', mask: 'ag:8081', frameWidth: 23,
            frameHeight: 23, columns: 3, rows: 3,
        };
        const picts: string[] = [];
        const frames: string[] = [];
        const first = new GameCursor(assets(title, picts, frames));
        await first.built;
        expect(first.textures.length).toBe(9);
        expect(picts).toEqual(['ag:8080', 'ag:8081']);
        expect(frames).toEqual([]);
        // The next system's display world reuses the frames.
        const second = new GameCursor(assets(title, picts, frames));
        await second.built;
        expect(second.textures).toEqual(first.textures);
        expect(picts.length).toBe(2);
    });

    it('takes the stock rlëD 8080 from the data, or without title data', async () => {
        const picts: string[] = [];
        const frames: string[] = [];
        await new GameCursor(assets(getDefaultTitleScreenData(), picts, frames)).built;
        await new GameCursor(assets(undefined, picts, frames)).built;
        expect(frames).toEqual(['nova:8080', 'nova:8080']);
        expect(picts).toEqual([]);
    });

    it('leaves the OS cursor up when the data has no cursor art', async () => {
        const warn = spyOn(console, 'warn');
        const none = new GameCursor({
            data: { SpriteSheetFrames: { get: async () => { throw new Error('missing'); } } },
        } as unknown as DisplayAssetDataInterface);
        await none.built;
        none.mouse = { x: 10, y: 10 };
        expect(none.drawable).toBeFalse();
        expect(warn).toHaveBeenCalledTimes(1);

        // Ids of its own: a PICT cursor's frames are kept per page.
        const title = getDefaultTitleScreenData();
        title.cursor = {
            source: 'pict', image: 'other:8080', mask: 'other:8081', frameWidth: 23,
            frameHeight: 23, columns: 3, rows: 3,
        };
        const some = new GameCursor(assets(title, [], []));
        await some.built;
        expect(some.drawable).toBeFalse();
        some.mouse = { x: 10, y: 10 };
        expect(some.drawable).toBeTrue();
    });
});
