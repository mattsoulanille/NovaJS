import 'jasmine';
import * as PIXI from 'pixi.js';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MAC_TICK_MS } from './title_rollin.js';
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

    describe('the centre emblem', () => {
        function frames(count: number): PIXI.Texture[] {
            return Array.from({ length: count },
                () => new PIXI.Texture(PIXI.Texture.EMPTY.baseTexture));
        }

        function setUp(textures: PIXI.Texture[]) {
            title['emblemTextures'] = textures;
            title.show();
            run(60);
            return (title.container.getChildByName('TitleFrame') as
                PIXI.Container).getChildByName('TitleEmblem') as PIXI.Sprite;
        }

        /** `ticks` Mac ticks in display frames of `frameMs`. */
        function run(ticks: number, frameMs = MAC_TICK_MS) {
            const count = Math.round(ticks * MAC_TICK_MS / frameMs);
            for (let i = 0; i < count; i++) {
                // Just over, so rounding never loses a tick.
                title.tick(frameMs + 1e-6);
            }
        }

        function hover(label: string, event = 'pointerover') {
            buttons().find(b => b.name === `Button:${label}`)!.emit(
                event as never, undefined as never);
        }

        it('fades to the hovered button\'s picture and back, in the same '
            + 'time on a 60 Hz and a 120 Hz display', () => {
                for (const frameMs of [MAC_TICK_MS, MAC_TICK_MS / 2]) {
                    const textures = frames(7);
                    const emblem = setUp(textures);
                    expect(emblem.texture).toBe(textures[6]);
                    expect(emblem.alpha).toBe(1);
                    hover('Open Pilot');
                    expect(emblem.texture).toBe(textures[6]);
                    run(4, frameMs);
                    expect(emblem.texture).toBe(textures[6]);
                    expect(emblem.alpha).toBe(0.5);
                    run(8, frameMs);
                    expect(emblem.texture).toBe(textures[1]);
                    expect(emblem.alpha).toBe(0.5);
                    run(4, frameMs);
                    expect(emblem.alpha).toBe(1);
                    hover('Open Pilot', 'pointerout');
                    run(16, frameMs);
                    expect(emblem.texture).toBe(textures[6]);
                    expect(emblem.alpha).toBe(1);
                }
            });

        it('keeps the pressed button\'s picture up, still, under its dialog '
            + 'and fades it when the dialog closes', () => {
                const textures = frames(7);
                const emblem = setUp(textures);
                hover('About Nova');
                run(16);
                title.setEnabled(false);
                run(40);
                expect(emblem.texture).toBe(textures[5]);
                expect(emblem.alpha).toBe(1);
                title.setEnabled(true);
                run(16);
                expect(emblem.texture).toBe(textures[6]);
            });

        it('leaves the emblem alone for a frame the sheet lacks, and draws '
            + 'none without a sheet', () => {
                const short = frames(2);
                const emblem = setUp(short);
                // No idle frame 6: the sheet's first stands in.
                expect(emblem.texture).toBe(short[0]);
                hover('About Nova');
                run(16);
                expect(emblem.texture).toBe(short[0]);
                expect(emblem.alpha).toBe(1);
                hover('Open Pilot');
                run(16);
                expect(emblem.texture).toBe(short[1]);
                const none = setUp([]);
                hover('Open Pilot');
                run(16);
                expect(none.texture).toBe(PIXI.Texture.EMPTY);
            });
    });
});
