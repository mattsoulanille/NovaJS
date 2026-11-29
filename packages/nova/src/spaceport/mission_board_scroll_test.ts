import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { overrideEnhancements } from '../enhancements.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import {
    LOCATION_MISSION_COMPUTER, MissionOffer,
} from '../nova_plugin/missions/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import {
    CargoComponent, makeShip, OutfitsStateComponent,
} from '../nova_plugin/ship/index.js';
import { JumpRouteComponent } from '../nova_plugin/travel/index.js';
import { BBS, ROW_HEIGHT } from './dialog_layout.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { LandedTransaction } from './landed_transaction.js';
import { ListScrollBar } from './list_scroll_bar.js';
import { MenuControls } from './menu_controls.js';
import { MissionBoard } from './mission_board.js';
import { resetOfferRolls } from './mission_offers.js';
import { MissionUniverse } from './mission_universe.js';
import { SCROLL_BAR_GUTTER, scrollTrack } from './scroll_text_pane.js';
import { DOM_DELTA_LINE } from './starmap_gestures.js';

/**
 * The Mission BBS list's scroll bar ("Mission list scroll bar", NovaJS
 * Enhancement `enhBbsScrollBar`; list_scroll_bar.ts). Matthew 2026-11-28:
 * "Let's add a scroll bar here if it overflows" — a port listing more jobs
 * than the pane's twelve rows. The synthetic Coldharbour board lists three
 * jobs; each spec repeats them to 25 rows, every third one greyed.
 */
describe('Mission BBS list scroll bar', () => {
    beforeAll(() => installHeadlessPixi());

    const COLDHARBOUR = SYNTHETIC.planets.coldharbour;
    const TOTAL = 25;

    afterEach(() => {
        overrideEnhancements({});
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: { Sound: { get: async () => undefined } },
        } as unknown as DisplayAssetDataInterface;
    }

    interface Internals {
        rows: { kind: string, offer?: MissionOffer }[];
        selectedIndex: number;
        listTop: number;
        rowTexts: PIXI.Text[];
        rowHits: PIXI.Container[];
        highlight: PIXI.Graphics;
        scrollBar: ListScrollBar;
        text: { description: PIXI.Text, title: PIXI.Text };
        refreshList(): void;
        refreshDescription(): void;
        moveSelection(delta: number): void;
    }

    async function openLongBoard() {
        resetOfferRolls();
        const gameData = await getSyntheticGameData();
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        const hull = makeShip(await gameData.data.Ship.get(
            SYNTHETIC.ships.skiff));
        hull.components.set(CreditsComponent, { credits: 20_000 });
        hull.components.set(CargoComponent, new Map());
        hull.components.set(MissionsComponent, new Map());
        hull.components.set(GameDateComponent,
            { day: 1, month: 1, year: 1177 });
        hull.components.set(ControlBitsComponent, new Set<number>());
        hull.components.set(LegalRecordsComponent,
            new Map([[SYNTHETIC.govts.compact, 0]]));
        hull.components.set(OutfitsStateComponent, new Map());
        hull.components.set(JumpRouteComponent, { route: [] });
        const transaction = await LandedTransaction.open(hull, gameData,
            universe, COLDHARBOUR);
        const board = new MissionBoard(displayAssets(), gameData,
            new Subject<ControlEvent>(), universe, COLDHARBOUR,
            LOCATION_MISSION_COMPUTER, 'nova:8505', 'Mission BBS');
        board.transaction = transaction;
        const closed: Promise<Entity> = board.show(hull);
        for (let i = 0; i < 200 && !board.container.visible; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(board.container.visible).withContext('board open').toBeTrue();
        const internals = board as unknown as Internals;
        const offers = internals.rows
            .filter(row => row.kind === 'offer').map(row => row.offer!);
        expect(offers.length).toBeGreaterThan(0);
        internals.rows = Array.from({ length: TOTAL }, (_, i) => {
            const offer = offers[i % offers.length];
            return {
                kind: 'offer', offer: i % 3 === 2
                    ? { ...offer, acceptable: false, reason: 'greyed' }
                    : offer,
            };
        });
        internals.selectedIndex = 0;
        internals.listTop = 0;
        internals.refreshList();
        internals.refreshDescription();
        const leave = async () => {
            board.dismiss();
            await closed;
        };
        return { board, internals, leave };
    }

    const notch = (lines: number, timeStamp: number) => ({
        deltaX: 0, deltaY: lines, deltaMode: DOM_DELTA_LINE,
        ctrlKey: false, timeStamp,
    });

    it('shows a bar inside the pane only while the list overflows, with '
        + 'the selection bar and row targets short of it', async () => {
            const { internals, leave } = await openLongBoard();
            expect(internals.scrollBar.shown).toBeTrue();
            expect(internals.rowTexts.length).toBe(BBS.list.rows);
            const bounds = internals.highlight.getLocalBounds();
            const track = scrollTrack(BBS.list);
            expect(bounds.x + bounds.width).toBeLessThan(track.x);
            expect(bounds.width).toBe(BBS.list.width - SCROLL_BAR_GUTTER);
            const hit = internals.rowHits[0].hitArea as PIXI.Rectangle;
            expect(BBS.list.x + hit.x + hit.width).toBeLessThan(track.x);

            // Down to the pane's twelve rows: no bar, full-width rows.
            internals.rows = internals.rows.slice(0, BBS.list.rows);
            internals.refreshList();
            expect(internals.scrollBar.shown).toBeFalse();
            expect(internals.highlight.getLocalBounds().width)
                .toBe(BBS.list.width);
            await leave();
        });

    it('scrolls three rows a wheel notch, leaving the selection and the '
        + 'description where they are', async () => {
            const { board, internals, leave } = await openLongBoard();
            const description = internals.text.description.text;
            const descY = internals.text.description.y;
            expect(board.onListWheel(notch(3, 0))).toBeTrue();
            expect(internals.listTop).toBe(3);
            expect(internals.selectedIndex).toBe(0);
            // The selected row is out of sight: no highlight drawn.
            expect(internals.highlight.getLocalBounds().height).toBe(0);
            for (let i = 1; i < 10; i++) {
                board.onListWheel(notch(3, i * 500));
            }
            expect(internals.listTop).toBe(TOTAL - BBS.list.rows);
            board.onListWheel(notch(-3, 6000));
            expect(internals.listTop).toBe(TOTAL - BBS.list.rows - 3);
            expect(internals.text.description.text).toBe(description);
            expect(internals.text.description.y).toBe(descY);
            await leave();
        });

    it('greys the unacceptable rows wherever the list is scrolled',
        async () => {
            const { board, internals, leave } = await openLongBoard();
            board.onListWheel(notch(3, 0));
            board.onListWheel(notch(3, 500));
            const top = internals.listTop;
            internals.rowTexts.forEach((text, i) => {
                const greyed = (top + i) % 3 === 2;
                expect(text.style.fill)
                    .withContext(`row ${top + i}`)
                    .toBe(greyed ? '#888888' : '#ffffff');
            });
            await leave();
        });

    it('scrolls the row the keys select into view, wrapping at the ends',
        async () => {
            const { internals, leave } = await openLongBoard();
            for (let i = 0; i < BBS.list.rows - 1; i++) {
                internals.moveSelection(1);
            }
            expect(internals.selectedIndex).toBe(BBS.list.rows - 1);
            expect(internals.listTop).toBe(0);
            internals.moveSelection(1);
            expect(internals.listTop).toBe(1);
            // The highlight sits on the last row shown.
            expect(internals.highlight.getLocalBounds().y)
                .toBe(BBS.list.y + (BBS.list.rows - 1) * ROW_HEIGHT);
            // Back up: the list stays put until the selection passes its
            // first row, then follows it.
            internals.moveSelection(-1);
            expect(internals.listTop).toBe(1);
            for (let i = 0; i < BBS.list.rows - 1; i++) {
                internals.moveSelection(-1);
            }
            expect(internals.selectedIndex).toBe(0);
            expect(internals.listTop).toBe(0);
            // Up from the first row wraps to the last.
            internals.selectedIndex = 0;
            internals.listTop = 0;
            internals.moveSelection(-1);
            expect(internals.selectedIndex).toBe(TOTAL - 1);
            expect(internals.listTop).toBe(TOTAL - BBS.list.rows);
            await leave();
        });

    it('pages on a track click and follows a thumb drag', async () => {
        const { internals, leave } = await openLongBoard();
        const track = scrollTrack(BBS.list);
        internals.scrollBar.pressAt(track.y + track.height - 1);
        expect(internals.listTop).toBe(BBS.list.rows - 1);
        internals.scrollBar.pressAt(track.y + 1);
        expect(internals.listTop).toBe(0);
        // Grab the thumb at its top and pull it to the bottom.
        internals.scrollBar.pressAt(track.y + 1);
        internals.scrollBar.dragTo(track.y + track.height + 20);
        expect(internals.listTop).toBe(TOTAL - BBS.list.rows);
        internals.scrollBar.release();
        expect(internals.selectedIndex).toBe(0);
        await leave();
    });

    it('lets a click or the wheel on a row reach that row, and a click on '
        + 'the bar the bar (hit testing the live display tree)', async () => {
            const { board, internals, leave } = await openLongBoard();
            const stage = new PIXI.Container();
            stage.addChild(board.container);
            stage.getBounds(); // (updates the world transforms)
            const boundary = new PIXI.EventBoundary(stage);
            const at = (x: number, y: number) => {
                const global = board.container.toGlobal(new PIXI.Point(x, y));
                return boundary.hitTest(global.x, global.y);
            };
            const rowY = (i: number) => BBS.list.y + i * ROW_HEIGHT
                + ROW_HEIGHT / 2;
            // Over a row's caption, and past it in the row's empty end.
            expect(at(BBS.list.x + 10, rowY(5)))
                .toBe(internals.rowHits[5]);
            expect(at(BBS.list.x + 150, rowY(7)))
                .toBe(internals.rowHits[7]);
            const track = scrollTrack(BBS.list);
            expect(at(track.x + 2, rowY(5)))
                .toBe(internals.scrollBar.graphics);

            // A wheel event on a row reaches the list's wheel listener.
            const event = new PIXI.FederatedWheelEvent(boundary);
            event.type = 'wheel';
            event.target = at(BBS.list.x + 10, rowY(5));
            event.deltaY = 3;
            event.deltaMode = DOM_DELTA_LINE;
            event.nativeEvent = {} as WheelEvent;
            boundary.dispatchEvent(event);
            expect(internals.listTop).toBe(3);
            await leave();
        });

    it('with the enhancement OFF has no bar and ignores the wheel; the '
        + 'keys still move the list', async () => {
            overrideEnhancements({ enhBbsScrollBar: false });
            const { board, internals, leave } = await openLongBoard();
            expect(internals.scrollBar.shown).toBeFalse();
            expect(internals.highlight.getLocalBounds().width)
                .toBe(BBS.list.width);
            expect(board.onListWheel(notch(3, 0))).toBeFalse();
            expect(internals.listTop).toBe(0);
            internals.moveSelection(-1);
            expect(internals.listTop).toBe(TOTAL - BBS.list.rows);
            await leave();
        });
});
