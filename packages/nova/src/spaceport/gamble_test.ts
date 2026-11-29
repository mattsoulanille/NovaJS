import 'jasmine';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { Button } from './button.js';
import {
    canGamble, customBetLimit, GAMBLE_PICTS, GambleDialog, MAX_CUSTOM_BET,
    notEnoughCreditsText, raceResultText, racerPict, standardStake,
} from './gamble.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { QuantityDialog } from './quantity_dialog.js';

/**
 * ============================================================================
 * THE GALACTIC RACING NETWORK PLAYS AS THE ORIGINAL'S DOES
 * ============================================================================
 *
 * Measured on the original (seal, 2026-11-29, evidence
 * ~/.local/share/novaref/evidence/20261129-gamble): a click on a racer
 * bets 1,000 at once; the race is the winner's holovid; the commentary
 * comes up in the text popup ("Your winnings: 4,000 credits." on a win);
 * the board then shows the winner's WINS art with the rest disabled, and
 * a click resets it. Option-click asks "Amount to bet:" for up to 10,000.
 */
describe('GambleDialog', () => {
    beforeAll(() => installHeadlessPixi());

    const RACE_TEXTS = ['Zed wins.', 'Delores wins.', 'Freddy wins.',
        'Olar wins.'];

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            // Each PICT its own texture, so the art a racer shows can be
            // read back off its sprite.
            textureFromPict: (id: string) => {
                const texture = new PIXI.Texture(PIXI.Texture.EMPTY.baseTexture);
                (texture as unknown as { pict: string }).pict = id;
                return texture;
            },
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: {
                Sound: { get: async () => undefined },
                Description: {
                    get: async (id: string) => {
                        const n = parseInt(id.split(':')[1], 10);
                        if (n === 32764) {
                            return { text: 'How to race.', graphic: -1,
                                movieFile: '' };
                        }
                        return { text: RACE_TEXTS[n - 32760], graphic: -1,
                            movieFile: `Race ${n - 32759}.mov` };
                    },
                },
                StringTable: {
                    get: async () => {
                        const strings: string[] = [];
                        strings[360] = 'Not enough credits.';
                        strings[369] = 'Your winnings';
                        strings[371] = 'Amount to bet:';
                        return { strings };
                    },
                },
            },
        } as unknown as DisplayAssetDataInterface;
    }

    interface Internals {
        popup: {
            container: PIXI.Container,
            choice: Subject<'accept'>,
        };
        quantityDialog: QuantityDialog;
        racerSprites: PIXI.Sprite[];
        buttons: { help: Button, cancel: Button };
        runRace(winner: number, movieFile: string): Promise<void>;
    }

    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    async function until(condition: () => boolean) {
        for (let i = 0; i < 100 && !condition(); i++) {
            await settle();
        }
        expect(condition()).toBeTrue();
    }

    /** The text the popup shows (its one multi-line PIXI.Text). */
    function popupText(dialog: GambleDialog): string {
        const popup = (dialog as unknown as Internals).popup.container;
        const texts: string[] = [];
        (function walk(node: PIXI.DisplayObject) {
            if (node instanceof PIXI.Text) {
                texts.push(node.text);
            }
            for (const child of (node as PIXI.Container).children ?? []) {
                walk(child);
            }
        })(popup);
        return texts.join('|');
    }

    function art(dialog: GambleDialog): string[] {
        return (dialog as unknown as Internals).racerSprites.map(sprite =>
            (sprite.texture as unknown as { pict?: string }).pict ?? '');
    }

    async function open(credits: number) {
        const controlEvents = new Subject<ControlEvent>();
        const dialog = new GambleDialog(displayAssets(), controlEvents);
        const internals = dialog as unknown as Internals;
        const movies: string[] = [];
        internals.runRace = async (_winner, movie) => {
            movies.push(movie);
        };
        const wallet = { credits };
        const closed = dialog.show(wallet);
        await until(() => dialog.container.visible);
        const okay = async () => {
            await until(() => internals.popup.container.visible);
            internals.popup.choice.next('accept');
            await until(() => !internals.popup.container.visible);
        };
        return { dialog, internals, wallet, closed, movies, okay,
            controlEvents };
    }

    afterEach(() => {
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    it('draws every racer PICT set the data names', () => {
        expect(GAMBLE_PICTS).toContain('nova:8529');
        for (const id of [8530, 8533, 8540, 8543, 8550, 8553, 8560, 8563]) {
            expect(GAMBLE_PICTS).toContain(`nova:${id}`);
        }
        expect(racerPict(2, 'win')).toBe('nova:8552');
    });

    it('opens on Help / Cancel and the four unclicked racers', async () => {
        const { dialog, internals } = await open(30_000);
        expect(internals.buttons.cancel.container.name).toBe('Button:Cancel');
        expect((internals.buttons.cancel as unknown as
            { text: PIXI.Text }).text.text).toBe('Cancel');
        expect(art(dialog)).toEqual(
            ['nova:8530', 'nova:8531', 'nova:8532', 'nova:8533']);
    });

    it('bets 1,000 on a click, plays the winner\'s race and pays 4x on Okay',
        async () => {
            const { dialog, wallet, movies, okay, internals } =
                await open(30_000);
            spyOn(Math, 'random').and.returnValue(0.3); // racer 1 wins
            const race = dialog.racerClicked(1);
            await until(() => internals.popup.container.visible);
            expect(wallet.credits).toBe(29_000);
            expect(movies).toEqual(['Race 2.mov']);
            expect(popupText(dialog)).toContain(
                'Delores wins.\n\nYour winnings: 4,000 credits.');
            // The board already shows the result under the popup.
            expect(art(dialog)).toEqual(
                ['nova:8560', 'nova:8551', 'nova:8562', 'nova:8563']);
            await okay();
            await race;
            expect(wallet.credits).toBe(33_000);
            expect((internals.buttons.cancel as unknown as
                { text: PIXI.Text }).text.text).toBe('Done');
        });

    it('keeps the stake on a loss and says nothing of winnings', async () => {
        const { dialog, wallet, okay } = await open(30_000);
        spyOn(Math, 'random').and.returnValue(0.99); // racer 3 wins
        const race = dialog.racerClicked(0);
        await okay();
        await race;
        expect(wallet.credits).toBe(29_000);
        expect(art(dialog)).toEqual(
            ['nova:8560', 'nova:8561', 'nova:8562', 'nova:8553']);
    });

    it('resets a finished race\'s board on the next click, without a bet',
        async () => {
            const { dialog, wallet, okay } = await open(30_000);
            spyOn(Math, 'random').and.returnValue(0);
            const race = dialog.racerClicked(2);
            await okay();
            await race;
            await dialog.racerClicked(3);
            expect(wallet.credits).toBe(29_000);
            expect(art(dialog)).toEqual(
                ['nova:8530', 'nova:8531', 'nova:8532', 'nova:8533']);
        });

    it('bets what is left below 1,000, and nothing at 0 credits',
        async () => {
            const { dialog, wallet, okay, movies } = await open(500);
            spyOn(Math, 'random').and.returnValue(0); // racer 0 wins
            const race = dialog.racerClicked(1);
            await okay();
            await race;
            expect(wallet.credits).toBe(0);
            expect(movies.length).toBe(1);
            // A click on the result board resets it; the next bets nothing.
            await dialog.racerClicked(1);
            await dialog.racerClicked(1);
            expect(wallet.credits).toBe(0);
            expect(movies.length).toBe(1);
        });

    it('stays shut at 0 credits, with the original\'s notice', async () => {
        expect(standardStake(500)).toBe(500);
        expect(standardStake(30_000)).toBe(1000);
        expect(canGamble(0)).toBeFalse();
        expect(canGamble(1)).toBeTrue();
        expect(await notEnoughCreditsText(displayAssets()))
            .toBe('Not enough credits.');
    });

    it('asks "Amount to bet:" on option-click, up to 10,000', async () => {
        const { dialog, wallet, internals, okay } = await open(30_000);
        spyOn(Math, 'random').and.returnValue(0.99);
        const race = dialog.racerClicked(0, { shift: false, option: true });
        await until(() => internals.quantityDialog.container.visible);
        expect(internals.quantityDialog.value.text).toBe('10000');
        // Over the ceiling: refused, the field back on 10000.
        internals.quantityDialog.type('5');
        internals.quantityDialog.type('0');
        internals.quantityDialog.type('0');
        internals.quantityDialog.type('0');
        internals.quantityDialog.type('0');
        internals.quantityDialog.confirm();
        await settle();
        expect(internals.quantityDialog.container.visible).toBeTrue();
        expect(internals.quantityDialog.value.text).toBe('10000');
        internals.quantityDialog.type('2');
        internals.quantityDialog.type('5');
        internals.quantityDialog.type('0');
        internals.quantityDialog.type('0');
        internals.quantityDialog.confirm();
        await okay();
        await race;
        expect(wallet.credits).toBe(27_500);
    });

    it('caps the custom stake at the credits', () => {
        expect(customBetLimit(30_000)).toBe(MAX_CUSTOM_BET);
        expect(customBetLimit(9_500)).toBe(9_500);
        expect(customBetLimit(0)).toBe(0);
    });

    it('bets nothing when the stake dialog is cancelled', async () => {
        const { dialog, wallet, internals, movies } = await open(30_000);
        const race = dialog.racerClicked(0, { shift: false, option: true });
        await until(() => internals.quantityDialog.container.visible);
        internals.quantityDialog.cancel();
        await race;
        expect(wallet.credits).toBe(30_000);
        expect(movies).toEqual([]);
        expect(art(dialog)[0]).toBe('nova:8530');
    });

    it('shows the racing help text in the popup', async () => {
        const { dialog, internals, okay } = await open(30_000);
        internals.buttons.help.click.next({ shift: false, option: false });
        await until(() => popupText(dialog).includes('How to race.'));
        await okay();
    });

    it('closes on Return (Cancel / Done is the default button) and Escape',
        async () => {
            const { dialog, closed } = await open(30_000);
            expect(MenuControls.pressDefaultButton({ key: 'Enter' }))
                .toBeTrue();
            await closed;
            expect(dialog.container.visible).toBeFalse();

            const second = await open(30_000);
            second.controlEvents.next({ action: 'depart', state: 'start' });
            await second.closed;
            expect(second.dialog.container.visible).toBeFalse();
        });

    it('words the result as the original: commentary, then the winnings',
        () => {
            expect(raceResultText(' Go! ', true, 36_000))
                .toBe('Go!\n\nYour winnings: 36,000 credits.');
            expect(raceResultText('Go!', false, 4_000)).toBe('Go!');
        });
});
