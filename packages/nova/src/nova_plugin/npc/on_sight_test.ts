import 'jasmine';
import { getDefaultGovtData, GovtData } from 'novadatainterface/govt_data';
import { Entity } from 'nova_ecs/entity';
import { OutfitsState, OutfitsStateComponent, WeaponState, WeaponsState, WeaponsStateComponent } from '../ship/index.js';
import { localLaw } from '../reputation/index.js';
import {
    attacksOnSight, entityArmed, huntsOnSight, isArmed,
} from './on_sight.js';

/**
 * ============================================================================
 * Reference "Unarmed on-sight hostiles (unarmed)": what counts as ARMED
 * ============================================================================
 *
 * docs/reference_experiments.md. On the original, an immobile UNARMED AI 3
 * of the always-attacks-the-player gövt 362 shows YELLOW target corners
 * where its armed twin beside it shows RED, and the player's escorts on an
 * untargeted `f` never went after it (fnotarget, 2026-11-29); an unarmed
 * AI 3 of an always-hostile govt never closes on the player (wave 36).
 */

/** An independent system nobody enforces a law in. */
const NO_LAW = localLaw('test:nowhere', null, () => undefined);

function govt(over: Partial<GovtData>): GovtData {
    return { ...getDefaultGovtData(), ...over };
}

const ALWAYS_ATTACKS = govt({ id: 'nova:362' });
ALWAYS_ATTACKS.flags.alwaysAttacksPlayer = true;

function weapons(...entries: Array<[string, Partial<WeaponState>]>)
    : WeaponsState {
    return new Map(entries.map(([id, state]) =>
        [id, { count: 1, firing: false, ...state }]));
}

/** A derived state carries `reach` for every weapon but a bay
 * (WeaponState.reach). */
const GUN: Partial<WeaponState> = { fireGroup: 'primary', reach: 600 };
const BAY: Partial<WeaponState> = { fireGroup: 'secondary' };

describe('isArmed (on-sight hunting needs a weapon)', () => {
    it('a gun makes a ship armed', () => {
        expect(isArmed(weapons(['nova:128', GUN]))).toBeTrue();
    });

    it('no weapon at all is unarmed', () => {
        expect(isArmed(new Map())).toBeFalse();
    });

    it('a weapon mounted zero times is no weapon', () => {
        expect(isArmed(weapons(['nova:128', { ...GUN, count: 0 }])))
            .toBeFalse();
    });

    it('point defense alone is ARMED (red on the original, and it shot at '
        + 'the player)', () => {
            expect(isArmed(weapons(['nova:133',
                { fireGroup: 'pointDefense', reach: 300 }]))).toBeTrue();
        });

    it('a weapon AI ships won\'t use (wëap Flags2 0x0100) alone is ARMED '
        + '(red on the original, though it never fired)', () => {
            // Nothing in the synced state marks it, and nothing needs to.
            expect(isArmed(weapons(['test:no-ai', GUN]))).toBeTrue();
        });

    it('a fighter bay alone is unarmed, fighters aboard or not (yellow on '
        + 'the original, and it launched nothing)', () => {
            expect(isArmed(weapons(['nova:150', BAY]))).toBeFalse();
            expect(isArmed(weapons(['nova:150', BAY], ['nova:128', GUN])))
                .toBeTrue();
        });

    it('weapons not derived yet are no verdict, and read armed', () => {
        // A ship whose outfit data is still loading has no WeaponsState:
        // it keeps the stance every warship had before this rule rather
        // than flash neutral for a tick.
        expect(isArmed(undefined)).toBeTrue();
        expect(entityArmed(new Entity('ship'))).toBeTrue();
    });

    it('entityArmed reads the ship\'s own synced weapons', () => {
        expect(entityArmed(new Entity('ship')
            .addComponent(WeaponsStateComponent, new Map()))).toBeFalse();
        expect(entityArmed(new Entity('ship')
            .addComponent(WeaponsStateComponent,
                weapons(['nova:128', GUN])))).toBeTrue();
    });

    it('an ammo-only ship is armed while ammo > 0 and unarmed at 0 (U1)', () => {
        const AMMO_GUN: Partial<WeaponState> = {
            ...GUN, ammoOutfits: ['nova:155'],
        };
        const loaded: OutfitsState = new Map([['nova:155', { count: 5 }]]);
        const empty: OutfitsState = new Map([['nova:155', { count: 0 }]]);

        expect(isArmed(weapons(['nova:155', AMMO_GUN]), loaded)).toBeTrue();
        expect(isArmed(weapons(['nova:155', AMMO_GUN]), empty)).toBeFalse();
        expect(isArmed(weapons(['nova:155', AMMO_GUN]), undefined)).toBeFalse();
        expect(isArmed(weapons(['nova:155', { ...GUN, ammoOutfits: [] }]),
            loaded)).toBeFalse();

        // Adding an unlimited gun keeps the ship armed even when ammo is 0.
        expect(isArmed(weapons(['nova:155', AMMO_GUN], ['nova:128', GUN]),
            empty)).toBeTrue();

        // entityArmed flips immediately when the last round is decremented.
        const ship = new Entity('ship')
            .addComponent(WeaponsStateComponent,
                weapons(['nova:155', AMMO_GUN]))
            .addComponent(OutfitsStateComponent,
                new Map([['nova:155', { count: 1 }]]));
        expect(entityArmed(ship)).toBeTrue();
        ship.components.get(OutfitsStateComponent)!.get('nova:155')!.count = 0;
        expect(entityArmed(ship)).toBeFalse();
    });
});

describe('huntsOnSight / attacksOnSight need an armed hunter', () => {
    it('warships and interceptors hunt only when armed', () => {
        for (const ai of [3, 4]) {
            expect(huntsOnSight(ai, true)).withContext(`AI ${ai}`).toBeTrue();
            expect(huntsOnSight(ai, false)).withContext(`AI ${ai}`)
                .toBeFalse();
        }
        for (const ai of [1, 2, undefined]) {
            expect(huntsOnSight(ai, true)).withContext(`AI ${ai}`)
                .toBeFalse();
        }
    });

    it('an unarmed warship of an always-attacks govt does not attack the '
        + 'player on sight; its armed twin does', () => {
            expect(attacksOnSight(3, true, ALWAYS_ATTACKS, undefined,
                undefined, NO_LAW)).toBeTrue();
            expect(attacksOnSight(3, false, ALWAYS_ATTACKS, undefined,
                undefined, NO_LAW)).toBeFalse();
        });
});
