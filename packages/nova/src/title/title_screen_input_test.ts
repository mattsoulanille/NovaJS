import 'jasmine';
import * as PIXI from 'pixi.js';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { TitleScreen } from './title_screen.js';

/**
 * The title's buttons answer the mouse every time the title comes back.
 * A dialog that enters the game (New Pilot, Open Pilot) disables the
 * title and then hides it without re-enabling it; the title used to come
 * back from the game with its hotkeys live but every button deaf to
 * clicks (PIXI hit-testing off) until a hotkey's dialog closed and
 * re-enabled them.
 */
describe('title screen input after a return from the game', () => {
    const globals = globalThis as Record<string, unknown>;
    let hadDocument = false;
    let title: TitleScreen;

    beforeAll(() => {
        installHeadlessPixi();
        hadDocument = 'document' in globals;
        if (!hadDocument) {
            // Just what the title's constructor, show() and destroy() touch.
            globals['document'] = {
                hidden: false,
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
            };
        }
    });
    afterAll(() => {
        if (!hadDocument) {
            delete globals['document'];
        }
    });

    beforeEach(async () => {
        const assets = {
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            data: {
                Sound: { get: async () => undefined },
                SpriteSheetFrames: { get: async () => ({ frames: {} }) },
            },
        } as unknown as DisplayAssetDataInterface;
        title = new TitleScreen(assets);
        await title.buildPromise;
    });
    afterEach(() => title.destroy());

    function buttons(): PIXI.Container[] {
        const frame = title.container.getChildByName('TitleFrame');
        expect(frame).toBeInstanceOf(PIXI.Container);
        return (frame as PIXI.Container).children.filter(
            (c): c is PIXI.Container => c instanceof PIXI.Container
                && (c.name?.startsWith('Button:') ?? false));
    }

    it('never waits for the id lists, and asks only for sounds they name', async () => {
        const asked: string[] = [];
        let deliver: (ids: unknown) => void = () => undefined;
        const other = new TitleScreen({
            ids: new Promise(resolve => { deliver = resolve; }),
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            data: {
                Sound: { get: async (id: string) => { asked.push(id); } },
                SpriteSheetFrames: { get: async () => ({ frames: {} }) },
            },
        } as unknown as DisplayAssetDataInterface);
        await other.buildPromise;
        expect(asked).toEqual([]);
        deliver({ StringTable: [], SoundFile: ['nova:601', 'nova:602'] });
        await new Promise(resolve => setTimeout(resolve));
        expect(asked).toEqual(['nova:601', 'nova:602']);
        other.destroy();
    });

    it('builds its six buttons hit-testable', () => {
        title.show();
        expect(buttons().length).toBe(6);
        expect(buttons().every(b => b.interactive)).toBeTrue();
    });

    it('re-enables the buttons when shown after a dialog entered the game',
        () => {
            title.show();
            // withDialog: a dialog opens over the title ...
            title.setEnabled(false);
            expect(buttons().some(b => b.interactive)).toBeFalse();
            // ... resolves with a pilot to fly: enterGame hides the title
            // without the dialog's setEnabled(true).
            title.hide();
            // Escape from the game: showTitle.
            title.show();
            expect(buttons().every(b => b.interactive)).toBeTrue();
        });

    it('leaves the buttons disabled while a dialog is open over it', () => {
        title.show();
        title.setEnabled(false);
        expect(buttons().every(b => !b.interactive)).toBeTrue();
        title.setEnabled(true);
        expect(buttons().every(b => b.interactive)).toBeTrue();
    });
});
