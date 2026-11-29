import 'jasmine';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { BoardingState } from '../nova_plugin/ship/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { BoardingUi } from './boarding_plugin.js';
import { ShipOfferResult } from './ship_mission_offer_plugin.js';

/**
 * ============================================================================
 * HOW A BOARD-OFFER SESSION ENDS
 * ============================================================================
 *
 * A board that shows a përs's mission offer is the whole boarding; the
 * display then ends the sim's session. An ACCEPTED offer ends it with
 * 'plunderDone', so the hulk's board stays spent and the next board is
 * refused, "You can't board this ship." (reference "Boarding a Drifting
 * Derelict", 3 of 3; Matthew's ruling 2026-11-28). A DECLINED one ends it
 * with 'plunderOfferOnly', which hands the plunder back so the next board
 * offers again (unmeasured on the original; NovaJS's earlier behaviour).
 */

const DISPLAY_ASSETS = {
    spriteFromPict: () => new PIXI.Sprite(),
    spriteFromPictAsync: async () => new PIXI.Sprite(),
    textureFromPict: () => PIXI.Texture.EMPTY,
    textureFromPictAsync: async () => PIXI.Texture.EMPTY,
    data: {
        StringTable: { get: async () => { throw new Error('no data'); } },
    },
} as unknown as DisplayAssetDataInterface;

function session(): BoardingState {
    return {
        target: 'derelict', creditsAvailable: 0, ammoAvailable: 0,
        captureOdds: 0, capture: 'none', cargoTaken: false,
        creditsTaken: false, fuelTaken: false, ammoTaken: false,
        crimeApplied: false,
    };
}

async function settle() {
    for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

describe('how a board-offer session ends', () => {
    beforeAll(() => installHeadlessPixi());

    let sent: ControlAction[];
    let ui: BoardingUi | undefined;

    beforeEach(() => {
        sent = [];
    });

    afterEach(() => {
        ui?.plunder.close();
        ui?.assignment.close();
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    /** Boards, lets the offer resolve as `result`, and runs a few frames. */
    async function board(result: ShipOfferResult) {
        ui = new BoardingUi(DISPLAY_ASSETS, new Subject<ControlEvent>(),
            action => sent.push(action), { x: 800, y: 600 },
            async () => result);
        const state = session();
        ui.update(state, undefined, 10);
        await settle();
        ui.update(state, undefined, 10);
        ui.update(state, undefined, 10);
        return ui;
    }

    it('ends an ACCEPTED offer with \'plunderDone\' (the board is spent)',
        async () => {
            const board1 = await board('accepted');
            expect(sent).toEqual(['plunderDone']);
            expect(board1.plunder.container.visible).toBeFalse();
        });

    it('ends a DECLINED offer with \'plunderOfferOnly\' (the plunder '
        + 'handed back)', async () => {
            const board1 = await board('declined');
            expect(sent).toEqual(['plunderOfferOnly']);
            expect(board1.plunder.container.visible).toBeFalse();
        });

    it('opens the plunder dialog when no offer is made', async () => {
        const board1 = await board(false);
        expect(sent).toEqual([]);
        expect(board1.plunder.container.visible).toBeTrue();
    });
});
