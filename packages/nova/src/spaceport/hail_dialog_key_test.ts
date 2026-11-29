import 'jasmine';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { Button } from './button.js';
import {
    EscortManagement, HAIL_SND_BUTTON, HailCallbacks, HailContext, HailDialog,
} from './hail_dialog.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { overrideEnhancements } from '../enhancements.js';

/**
 * ============================================================================
 * THE HAIL DIALOG'S LETTER KEYS
 * ============================================================================
 *
 * Matthew's ruling: "In the hailing dialog, `g` should send greetings and
 * `r` should beg for mercy (if they're hostile. Otherwise, it requests
 * assistance)."
 *
 * The keys arrive the way every landed-UI key does — as ControlActions
 * matched on KeyboardEvent.code through settings/controls.json — so 'g' is
 * the 'gamble' action (KeyG) and 'r' is 'recharge' (KeyR). Matthew,
 * 2026-11-24: "'o' should offer bribe when hailing a planet", so 'o' (the
 * 'outfitter' action, KeyO) presses the offer slot, but only while it reads
 * Offer Bribe. Each key presses the BUTTON the dialog drew, so these specs
 * drive a real (headless) HailDialog
 * through its control stream and read back what it drew, rather than
 * pinning a parallel decision function.
 */

/** Everything a button / background asks the asset layer for: blanks. */
const DISPLAY_ASSETS = {
    spriteFromPict: () => new PIXI.Sprite(),
    spriteFromPictAsync: async () => new PIXI.Sprite(),
    textureFromPict: () => PIXI.Texture.EMPTY,
    textureFromPictAsync: async () => PIXI.Texture.EMPTY,
} as unknown as DisplayAssetDataInterface;

const SHIP: HailContext = {
    variant: 'ship', heading: 'Class: Terrapin', image: null,
    body: 'Channel open.', greeting: 'Good day, Captain.',
    assist: { free: false },
};
const HOSTILE: HailContext = {
    variant: 'ship', heading: 'Class: Fed Destroyer\nStatus: Hostile',
    image: null, body: 'What is it?',
    bribe: { amount: 3000, canAfford: true, purpose: 'mercy' },
};
const HOSTILE_UNBUYABLE: HailContext = {
    variant: 'ship', heading: 'Class: Fed Destroyer\nStatus: Hostile',
    image: null, body: 'What is it?', mercyRefused: 'In your dreams, pal.',
};
/** A port that takes bribes: its offer slot is a live Offer Bribe. */
const PORT_BRIBE: HailContext = {
    variant: 'planet', heading: 'Earth', image: null,
    body: 'Channel open to Earth.',
    bribe: { amount: 5000, canAfford: true, purpose: 'landing' },
};
/** A port with nothing to sell: its offer slot is a GREYED Demand Tribute. */
const PORT_TRIBUTE: HailContext = {
    variant: 'planet', heading: 'Earth', image: null,
    body: 'Channel open to Earth.',
};

/** Lets the dialog's async renders (and show()'s bind) settle. */
async function settle() {
    for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

/** Every string the dialog currently draws. */
function drawnText(dialog: HailDialog): string[] {
    const out: string[] = [];
    const walk = (node: PIXI.DisplayObject) => {
        if (node instanceof PIXI.Text) {
            out.push(node.text);
        }
        if (node instanceof PIXI.Container) {
            node.children.forEach(walk);
        }
    };
    walk(dialog.container);
    return out;
}

describe('the hail dialog\'s letter keys (g greets, r assists / begs, ' +
    'o bribes)', () => {
    let controls: Subject<ControlEvent>;
    let callbacks: jasmine.SpyObj<HailCallbacks>;
    let dialog: HailDialog;

    beforeAll(() => installHeadlessPixi());

    beforeEach(() => {
        controls = new Subject<ControlEvent>();
        callbacks = jasmine.createSpyObj<HailCallbacks>('callbacks', [
            'requestAssistance', 'bribe', 'messagePlayer', 'escortAction',
            'playSound',
        ]);
        callbacks.requestAssistance.and.returnValue(
            { answer: 'All right, I\'ll help you.', haggle: false });
        callbacks.messagePlayer.and.returnValue('Message sent.');
        dialog = new HailDialog(DISPLAY_ASSETS, controls, callbacks);
    });

    afterEach(() => {
        // Off the process-wide focus stack whatever the spec did.
        dialog.dismiss();
    });

    async function open(context: HailContext) {
        void dialog.show(context);
        await settle();
        expect(dialog.container.visible).toBeTrue();
    }

    async function press(action: ControlAction) {
        controls.next({ action, state: 'start' });
        await settle();
    }

    /** Return, through the relay's raw-key path. */
    async function pressReturn() {
        expect(MenuControls.pressDefaultButton({ key: 'Enter' })).toBeTrue();
        await settle();
    }

    /** Escape, through the relay's raw-key path. */
    async function pressEscape() {
        expect(MenuControls.pressCancelButton({ key: 'Escape' })).toBeTrue();
        await settle();
    }

    function buttonBeeps() {
        return callbacks.playSound.calls.allArgs()
            .filter(([id]) => id === HAIL_SND_BUTTON).length;
    }

    it('g (KeyG, the \'gamble\' action) presses Greetings', async () => {
        await open(SHIP);
        expect(drawnText(dialog)).not.toContain('Good day, Captain.');
        await press('gamble');
        expect(drawnText(dialog)).toContain('Good day, Captain.');
        expect(buttonBeeps()).toBe(1);
        expect(callbacks.requestAssistance).not.toHaveBeenCalled();
    });

    it('g in a channel to another player sends them a greeting', async () => {
        await open({ ...SHIP, playerChannel: { hostile: false } });
        await press('gamble');
        expect(callbacks.messagePlayer).toHaveBeenCalledOnceWith('greetings');
    });

    it('r (KeyR, the \'recharge\' action) requests assistance from a ' +
        'ship that is not hostile', async () => {
            await open(SHIP);
            await press('recharge');
            expect(callbacks.requestAssistance).toHaveBeenCalledTimes(1);
            expect(drawnText(dialog)).toContain('All right, I\'ll help you.');
            // Request Assistance stays in its slot, so r can ask again.
            expect(drawnText(dialog)).toContain('Request Assistance');
        });

    it('r begs a HOSTILE ship for mercy: onto the haggle page', async () => {
        await open(HOSTILE);
        expect(drawnText(dialog)).toContain('Beg For Mercy');
        await press('recharge');
        expect(callbacks.requestAssistance).not.toHaveBeenCalled();
        expect(drawnText(dialog))
            .toContain('They demand 3,000 credits to let you go.');
    });

    it('r begs a hostile ship that will not be bought, and hears no',
        async () => {
            await open(HOSTILE_UNBUYABLE);
            await press('recharge');
            expect(callbacks.requestAssistance).not.toHaveBeenCalled();
            expect(drawnText(dialog)).toContain('In your dreams, pal.');
        });

    it('r begs mercy of a hostile PLAYER (a message, not a request)',
        async () => {
            await open({ ...SHIP, assist: undefined,
                playerChannel: { hostile: true } });
            await press('recharge');
            expect(callbacks.messagePlayer).toHaveBeenCalledOnceWith('mercy');
            expect(callbacks.requestAssistance).not.toHaveBeenCalled();
        });

    it('a GREYED button ignores its key (a port\'s Demand Tribute)',
        async () => {
            await open(PORT_TRIBUTE);
            const before = drawnText(dialog);
            await press('recharge');
            expect(buttonBeeps()).toBe(0);
            expect(callbacks.bribe).not.toHaveBeenCalled();
            expect(callbacks.requestAssistance).not.toHaveBeenCalled();
            expect(drawnText(dialog)).toEqual(before);
        });

    it('o (KeyO, the \'outfitter\' action) presses a port\'s Offer Bribe',
        async () => {
            await open(PORT_BRIBE);
            expect(drawnText(dialog)).toContain('Offer Bribe');
            await press('outfitter');
            expect(buttonBeeps()).toBe(1);
            expect(drawnText(dialog))
                .toContain('They demand 5,000 credits to let you land.');
        });

    it('a refusing port that takes bribes keeps BOTH Offer Bribe (top, o) '
        + 'and Demand Tribute (middle, t) above Close Channel', async () => {
            // Matthew's Harbor (2026-11-28): "I can't demand tribute". The
            // original: Offer Bribe / Demand Tribute / Close Channel at every
            // refusing port (reference "Refusing stellar hails,
            // hostilehail": Menin, Spacedock VI, P'ar Aed; waves 22 / 23).
            await open({ ...PORT_BRIBE, tribute: { kind: 'demand' } });
            const labels = drawnText(dialog).filter(text =>
                ['Greetings', 'Offer Bribe', 'Demand Tribute',
                    'Close Channel'].includes(text));
            expect(labels)
                .toEqual(['Offer Bribe', 'Demand Tribute', 'Close Channel']);
            const tribute = dialog['keyedButtons'].tribute;
            expect(tribute).toBeDefined();
            const demanded = jasmine.createSpy('Demand Tribute');
            tribute!.click.subscribe(demanded);
            controls.next({ action: 'tradeCenter', state: 'start' });
            await settle();
            expect(demanded).toHaveBeenCalledTimes(1);
            await press('outfitter');
            expect(drawnText(dialog))
                .toContain('They demand 5,000 credits to let you land.');
        });

    it('o is ignored by an Offer Bribe drawn greyed', async () => {
        await open(PORT_BRIBE);
        // No context greys Offer Bribe today; grey the drawn button itself,
        // which is all the key ever looks at.
        const bribe = dialog['keyedButtons'].bribe;
        expect(bribe).toBeDefined();
        bribe!.state = 'grey';
        const before = drawnText(dialog);
        await press('outfitter');
        expect(buttonBeeps()).toBe(0);
        expect(drawnText(dialog)).toEqual(before);
    });

    it('o does nothing when the offer slot is not Offer Bribe', async () => {
        // A ship's Request Assistance, a hostile ship's Beg For Mercy and a
        // port's greyed Demand Tribute all leave 'o' with nothing to press.
        for (const context of [SHIP, HOSTILE, PORT_TRIBUTE]) {
            await open(context);
            const before = drawnText(dialog);
            await press('outfitter');
            expect(drawnText(dialog)).toEqual(before);
            await pressReturn();
        }
        expect(buttonBeeps()).toBe(0);
        expect(callbacks.requestAssistance).not.toHaveBeenCalled();
        expect(callbacks.bribe).not.toHaveBeenCalled();
    });

    it('neither key does anything on the haggle page, which has no ' +
        'Greetings or offer row', async () => {
            await open(HOSTILE);
            await press('recharge');
            const haggle = drawnText(dialog);
            const beeps = buttonBeeps();
            await press('gamble');
            await press('recharge');
            expect(drawnText(dialog)).toEqual(haggle);
            expect(buttonBeeps()).toBe(beeps);
        });

    it('keeps g and r from everything under it while open, and lets go ' +
        'when the channel closes', async () => {
            // Stand-in for any surface below the dialog that also uses
            // these keys (the bar's Gamble, the spaceport's Recharge).
            const below = new MenuControls(controls, {
                gamble: jasmine.createSpy('below gamble'),
                recharge: jasmine.createSpy('below recharge'),
            });
            below.bind();
            try {
                await open(SHIP);
                // The gate client/game_session.ts reads to keep a press
                // out of the simulation (so 'r' is not also nearestTarget).
                expect(MenuControls.focused).toBeDefined();
                expect(MenuControls.focused).not.toBe(below);
                await press('gamble');
                await press('recharge');
                expect(below.controls.gamble).not.toHaveBeenCalled();
                expect(below.controls.recharge).not.toHaveBeenCalled();
                await pressEscape();
                expect(dialog.container.visible).toBeFalse();
                expect(MenuControls.focused).toBe(below);
            } finally {
                below.unbind();
            }
        });
});

/**
 * Reference "Hail dialog keys and Flags2 0x0001 (K5), wave 39": `t` AND `d`
 * press Demand Tribute, Return closes the channel (and ACCEPTS a price
 * popup), `a`, `b`, `c`, `y` and Space do nothing. Escape (untested on the
 * original) still backs out.
 */
describe('the hail dialog\'s other keys (K5, wave 39)', () => {
    let controls: Subject<ControlEvent>;
    let callbacks: jasmine.SpyObj<HailCallbacks>;
    let dialog: HailDialog;

    beforeAll(() => installHeadlessPixi());

    beforeEach(() => {
        controls = new Subject<ControlEvent>();
        callbacks = jasmine.createSpyObj<HailCallbacks>('callbacks', [
            'requestAssistance', 'bribe', 'messagePlayer', 'escortAction',
            'playSound', 'lowerPrice',
        ]);
        dialog = new HailDialog(DISPLAY_ASSETS, controls, callbacks);
    });

    afterEach(() => {
        dialog.dismiss();
        overrideEnhancements({});
    });

    async function open(context: HailContext) {
        void dialog.show(context);
        await settle();
        expect(dialog.container.visible).toBeTrue();
    }

    /** Every action a physical key is bound to, as the relay emits them. */
    async function key(...actions: ControlAction[]) {
        for (const action of actions) {
            controls.next({ action, state: 'start' });
        }
        await settle();
    }

    /** The port's Demand Tribute made live, as #353 will draw it. */
    function liveTribute() {
        const tribute = dialog['keyedButtons'].tribute;
        expect(tribute).toBeDefined();
        tribute!.state = 'normal';
        const pressed = jasmine.createSpy('Demand Tribute');
        tribute!.click.subscribe(pressed);
        return pressed;
    }

    it('with enhHailDCloses OFF (the original), t (KeyT) and d (KeyD: '
        + '\'defend\' and \'depart\') press Demand Tribute, and d does not '
        + 'close the channel', async () => {
            overrideEnhancements({ enhHailDCloses: false });
            await open(PORT_TRIBUTE);
            const pressed = liveTribute();
            await key('tradeCenter');
            expect(pressed).toHaveBeenCalledTimes(1);
            await key('defend', 'depart');
            expect(pressed).toHaveBeenCalledTimes(2);
            await key('depart', 'defend');
            expect(pressed).toHaveBeenCalledTimes(3);
            expect(dialog.container.visible).toBeTrue();
        });

    it('t and d (enhHailDCloses OFF) do nothing while Demand Tribute is '
        + 'greyed (tribute is a seam), and r never presses it', async () => {
            overrideEnhancements({ enhHailDCloses: false });
            await open(PORT_TRIBUTE);
            const before = drawnText(dialog);
            await key('tradeCenter');
            await key('defend', 'depart');
            expect(drawnText(dialog)).toEqual(before);
            expect(dialog.container.visible).toBeTrue();
            const pressed = liveTribute();
            await key('recharge');
            expect(pressed).not.toHaveBeenCalled();
        });

    it('y, a, b, c and Space do nothing', async () => {
        for (const context of [SHIP, HOSTILE, PORT_BRIBE, PORT_TRIBUTE]) {
            await open(context);
            const before = drawnText(dialog);
            await key('hail');
            await key('pointTo', 'accept');
            await key('board', 'bar', 'buy');
            await key('formation');
            await key('firePrimary');
            expect(dialog.container.visible).toBeTrue();
            expect(drawnText(dialog)).toEqual(before);
            dialog['close']();
            await settle();
        }
        expect(callbacks.bribe).not.toHaveBeenCalled();
        expect(callbacks.requestAssistance).not.toHaveBeenCalled();
    });

    it('Return closes the channel', async () => {
        for (const context of [SHIP, HOSTILE, PORT_TRIBUTE]) {
            await open(context);
            expect(MenuControls.pressDefaultButton({ key: 'Enter' }))
                .toBeTrue();
            await settle();
            expect(dialog.container.visible).toBeFalse();
        }
    });

    it('Return on a price popup ACCEPTS the price', async () => {
        await open(HOSTILE);
        await key('recharge');
        expect(drawnText(dialog)).toContain('Accept Price');
        expect(MenuControls.pressDefaultButton({ key: 'Enter' })).toBeTrue();
        await settle();
        expect(callbacks.bribe).toHaveBeenCalledTimes(1);
    });

    it('Return on a port\'s bribe popup accepts it too', async () => {
        await open(PORT_BRIBE);
        await key('outfitter');
        expect(MenuControls.pressDefaultButton({ key: 'Enter' })).toBeTrue();
        await settle();
        expect(callbacks.bribe).toHaveBeenCalledTimes(1);
    });

    describe('d closes the channel (enhHailDCloses, Matthew 2026-11-27)',
        () => {
            const ESCORT: HailContext = {
                variant: 'escort', heading: 'Hired Escort:\n Terrapin',
                image: null, body: 'Escort here.',
                escort: { provenance: 'hired', dailyFee: 1_500 },
            };

            it('on a ship, a port, a live Demand Tribute and an escort, '
                + 'in either action order', async () => {
                    for (const context of [SHIP, HOSTILE, PORT_BRIBE,
                        PORT_TRIBUTE, ESCORT]) {
                        for (const order of [['defend', 'depart'],
                            ['depart', 'defend']] as ControlAction[][]) {
                            const shown = dialog.show(context);
                            await settle();
                            expect(dialog.container.visible).toBeTrue();
                            const pressed = context === PORT_TRIBUTE
                                ? liveTribute() : undefined;
                            await key(...order);
                            await shown;
                            expect(dialog.container.visible).toBeFalse();
                            // It closes; it never demands tribute.
                            if (pressed) {
                                expect(pressed).not.toHaveBeenCalled();
                            }
                            expect(MenuControls.focused).toBeUndefined();
                        }
                    }
                    expect(callbacks.bribe).not.toHaveBeenCalled();
                    expect(callbacks.requestAssistance).not.toHaveBeenCalled();
                });

            it('from the haggle page too, as Escape does', async () => {
                await open(HOSTILE);
                await key('recharge');
                expect(drawnText(dialog)).toContain('Accept Price');
                await key('defend', 'depart');
                expect(dialog.container.visible).toBeFalse();
                expect(callbacks.bribe).not.toHaveBeenCalled();
                expect(MenuControls.focused).toBeUndefined();
            });

            it('t still demands tribute', async () => {
                await open(PORT_TRIBUTE);
                const pressed = liveTribute();
                await key('tradeCenter');
                expect(pressed).toHaveBeenCalledTimes(1);
                expect(dialog.container.visible).toBeTrue();
            });

            it('a held d\'s repeats do nothing more', async () => {
                await open(SHIP);
                controls.next({ action: 'depart', state: 'repeat' });
                controls.next({ action: 'defend', state: 'repeat' });
                await settle();
                expect(dialog.container.visible).toBeTrue();
            });
        });

    it('Escape still backs out (a NovaJS convenience)', async () => {
        await open(SHIP);
        expect(MenuControls.pressCancelButton({ key: 'Escape' })).toBeTrue();
        await settle();
        expect(dialog.container.visible).toBeFalse();
        // With no surface claiming it, Escape is left to 'depart'.
        expect(MenuControls.pressCancelButton({ key: 'Escape' })).toBeFalse();
    });
});

/**
 * Matthew 2026-11-28, from the original: "When hailing an escort, `u`
 * upgrades, and `r` releases." `u` is the 'cloak' action (KeyU) in flight and
 * `r` 'recharge' (KeyR, also 'nearestTarget'), routed through the dialog's
 * MenuControls like every other letter. Each presses the escort box's BUTTON
 * AS DRAWN. Sell Escort has no key (unmeasured).
 */
describe('the escort box\'s keys (u upgrades, r releases)', () => {
    let controls: Subject<ControlEvent>;
    let callbacks: jasmine.SpyObj<HailCallbacks>;
    let dialog: HailDialog;

    const UPGRADABLE: EscortManagement = {
        provenance: 'hired',
        upgrade: { toShip: 'nova:137', cost: 50_000, canAfford: true },
        dailyFee: 1_500,
    };
    const CAPTURED: EscortManagement = {
        provenance: 'captured',
        upgrade: { toShip: 'nova:167', cost: 35_000, canAfford: true },
        sell: { value: 11_000 },
    };
    function escortContext(escort: EscortManagement): HailContext {
        return {
            variant: 'escort', heading: 'Hired Escort:\n Terrapin',
            image: null, body: 'Escort here.', escort,
        };
    }

    beforeAll(() => installHeadlessPixi());

    beforeEach(() => {
        controls = new Subject<ControlEvent>();
        callbacks = jasmine.createSpyObj<HailCallbacks>('callbacks', [
            'requestAssistance', 'bribe', 'messagePlayer', 'escortAction',
            'playSound',
        ]);
        dialog = new HailDialog(DISPLAY_ASSETS, controls, callbacks);
    });

    afterEach(() => {
        dialog.dismiss();
    });

    async function open(context: HailContext) {
        void dialog.show(context);
        await settle();
        expect(dialog.container.visible).toBeTrue();
    }

    /** A fresh dialog for the next case in a loop. */
    function reopen() {
        dialog.dismiss();
        dialog = new HailDialog(DISPLAY_ASSETS, controls, callbacks);
    }

    /** Every action a physical key is bound to, as the relay emits them. */
    async function key(...actions: ControlAction[]) {
        for (const action of actions) {
            controls.next({ action, state: 'start' });
        }
        await settle();
    }

    it('u (KeyU, the \'cloak\' action) presses Upgrade Escort, then the '
        + 'Cancel Upgrade it became', async () => {
            await open(escortContext(UPGRADABLE));
            await key('cloak');
            expect(callbacks.escortAction).toHaveBeenCalledOnceWith(
                'queueUpgrade');
            // The channel stays open and the row is now Cancel Upgrade.
            expect(dialog.container.visible).toBeTrue();
            expect(drawnText(dialog)).toContain('Cancel Upgrade');
            await key('cloak');
            expect(callbacks.escortAction.calls.allArgs())
                .toEqual([['queueUpgrade'], ['cancelUpgrade']]);
            expect(drawnText(dialog)).toContain('Upgrade Escort');
        });

    it('u is ignored by a GREYED Upgrade Escort (no upgrade, or one the '
        + 'player cannot afford)', async () => {
            for (const escort of [
                { ...UPGRADABLE, upgrade: undefined },
                { ...UPGRADABLE, upgrade: { ...UPGRADABLE.upgrade!,
                    canAfford: false } },
            ]) {
                await open(escortContext(escort));
                await key('cloak');
                expect(dialog.container.visible).toBeTrue();
                reopen();
            }
            expect(callbacks.escortAction).not.toHaveBeenCalled();
            expect(callbacks.playSound).not.toHaveBeenCalledWith(
                HAIL_SND_BUTTON);
        });

    it('r (KeyR: \'recharge\' and \'nearestTarget\') presses Release and '
        + 'closes the channel, hired or captured', async () => {
            for (const escort of [UPGRADABLE, CAPTURED]) {
                const shown = dialog.show(escortContext(escort));
                await settle();
                expect(dialog.container.visible).toBeTrue();
                await key('recharge', 'nearestTarget');
                await shown;
                expect(dialog.container.visible).toBeFalse();
                expect(MenuControls.focused).toBeUndefined();
            }
            expect(callbacks.escortAction.calls.allArgs())
                .toEqual([['release'], ['release']]);
        });

    it('r releases with a deal queued too (Release is live regardless)',
        async () => {
            await open(escortContext({ ...CAPTURED, queuedDeal: 'sale' }));
            await key('recharge');
            expect(callbacks.escortAction).toHaveBeenCalledOnceWith('release');
            expect(dialog.container.visible).toBeFalse();
        });

    it('no key sells: Sell Escort\'s key is unmeasured', async () => {
        await open(escortContext(CAPTURED));
        // KeyS's actions, and the other letters the comm box answers.
        await key('sell', 'shipyard', 'resetSecondary', 'gamble',
            'outfitter', 'tradeCenter', 'hail', 'board');
        expect(callbacks.escortAction).not.toHaveBeenCalled();
        expect(drawnText(dialog)).toContain('Sell Escort');
        expect(dialog.container.visible).toBeTrue();
    });

    it('u does nothing on a ship\'s or a port\'s comm', async () => {
        for (const context of [SHIP, HOSTILE, PORT_BRIBE, PORT_TRIBUTE]) {
            await open(context);
            const before = drawnText(dialog);
            await key('cloak');
            expect(drawnText(dialog)).toEqual(before);
            expect(dialog.container.visible).toBeTrue();
            reopen();
        }
        expect(callbacks.playSound).not.toHaveBeenCalledWith(HAIL_SND_BUTTON);
        expect(callbacks.bribe).not.toHaveBeenCalled();
        expect(callbacks.requestAssistance).not.toHaveBeenCalled();
    });

    it('keeps u and r from everything under it (so the ship never also '
        + 'cloaks or retargets)', async () => {
            const below = new MenuControls(controls, {
                cloak: jasmine.createSpy('below cloak'),
                nearestTarget: jasmine.createSpy('below nearestTarget'),
                recharge: jasmine.createSpy('below recharge'),
            });
            below.bind();
            try {
                await open(escortContext(UPGRADABLE));
                // The gate client/game_session.ts reads to keep a press
                // out of the simulation.
                expect(MenuControls.focused).toBeDefined();
                expect(MenuControls.focused).not.toBe(below);
                await key('cloak');
                await key('recharge', 'nearestTarget');
                expect(below.controls.cloak).not.toHaveBeenCalled();
                expect(below.controls.nearestTarget).not.toHaveBeenCalled();
                expect(below.controls.recharge).not.toHaveBeenCalled();
                expect(dialog.container.visible).toBeFalse();
                expect(MenuControls.focused).toBe(below);
            } finally {
                below.unbind();
            }
        });
});

describe('Button.activate (a keyboard press of a button)', () => {
    beforeAll(() => installHeadlessPixi());

    it('fires click exactly as a pointer click does', () => {
        const button = new Button(DISPLAY_ASSETS, 'Greetings', 100);
        const clicks: unknown[] = [];
        button.click.subscribe(click => clicks.push(click));
        expect(button.activate()).toBeTrue();
        expect(clicks).toEqual([{ option: false, shift: false }]);
    });

    it('is ignored by a greyed button', () => {
        const button = new Button(DISPLAY_ASSETS, 'Demand Tribute', 100);
        button.state = 'grey';
        const click = jasmine.createSpy('click');
        button.click.subscribe(click);
        expect(button.activate()).toBeFalse();
        expect(click).not.toHaveBeenCalled();
    });
});
