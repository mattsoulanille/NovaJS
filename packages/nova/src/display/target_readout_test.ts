import 'jasmine';
import { TargetHealthFlags, targetReadout } from './target_readout.js';

// shïp Flags 0x0100 / 0x0200 (EVN Bible ~:2522-2524), as the stock hulls
// of the reference "Target pane health readout" (targethealth,
// 2026-11-28) set them.
const VIPER: TargetHealthFlags = {  // 0x8120: 0x0100
    targetShowsArmor: true, hideTargetHealth: false,
};
const MANTA: TargetHealthFlags = {  // 0x8050: neither
    targetShowsArmor: false, hideTargetHealth: false,
};
const KRYPT_POD: TargetHealthFlags = {  // 0x0250: 0x0200
    targetShowsArmor: false, hideTargetHealth: true,
};

describe('targetReadout (status bar target pane rule)', () => {
    it("a disabled target reads 'Disabled', hiding the percent even " +
        'when shield/armor values exist', () => {
            expect(targetReadout(true, 50, 80)).toEqual({ kind: 'disabled' });
            expect(targetReadout(true, 0, 10)).toEqual({ kind: 'disabled' });
            expect(targetReadout(true)).toEqual({ kind: 'disabled' });
            expect(targetReadout('disabled', 50)).toEqual({ kind: 'disabled' });
        });

    it("a waiting rescue ship reads 'Waiting' in the same slot (reference "
        + 'Contraband / rescue / A14, wave 19: "UFS Enterprise, Waiting")',
        () => {
            expect(targetReadout('waiting', 100, 100))
                .toEqual({ kind: 'waiting' });
            expect(targetReadout('waiting')).toEqual({ kind: 'waiting' });
        });

    it('shows shield percent while any shield remains', () => {
        expect(targetReadout(false, 73, 100))
            .toEqual({ kind: 'shield', percent: 73 });
    });

    it('falls back to armor percent once shields are gone', () => {
        expect(targetReadout(false, 0, 42))
            .toEqual({ kind: 'armor', percent: 42 });
        expect(targetReadout(false, undefined, 42))
            .toEqual({ kind: 'armor', percent: 42 });
    });

    it('shows nothing without stats', () => {
        expect(targetReadout(false)).toEqual({ kind: 'none' });
    });

    it('reads 0% for a hull with no armor at all, never NaN%', () => {
        // Stat.percent is current / max * 100: NaN when max is 0, which
        // the stock Escape Pod (shïp nova:895, shield 0 / armor 0) is.
        expect(targetReadout(false, NaN, NaN))
            .toEqual({ kind: 'armor', percent: 0 });
    });

    describe('shïp Flags 0x0100 / 0x0200 (reference targethealth)', () => {
        it('a 0x0100 hull (the Viper) reads Shield: N%, then Armor: N%',
            () => {
                expect(targetReadout(false, 50, 100, VIPER))
                    .toEqual({ kind: 'shield', percent: 50 });
                expect(targetReadout(false, 0, 90, VIPER))
                    .toEqual({ kind: 'armor', percent: 90 });
                expect(targetReadout(true, 0, 30, VIPER))
                    .toEqual({ kind: 'disabled' });
            });

        it('a hull with neither bit (the Polaris Manta) reads Shield: N%, '
            + 'then "Shields Down" however much armor is left', () => {
                expect(targetReadout(false, 100, 100, MANTA))
                    .toEqual({ kind: 'shield', percent: 100 });
                expect(targetReadout(false, 10, 100, MANTA))
                    .toEqual({ kind: 'shield', percent: 10 });
                expect(targetReadout(false, 0, 100, MANTA))
                    .toEqual({ kind: 'shieldsDown' });
                expect(targetReadout(false, 0, 20, MANTA))
                    .toEqual({ kind: 'shieldsDown' });
            });

        it('a shieldless hull with neither bit (the Sprite, Shield 0) reads '
            + '"No Shields" from the start; a 0x0100 one reads Armor: N%',
            () => {
                expect(targetReadout(false, 0, 100, MANTA, 0))
                    .toEqual({ kind: 'noShields' });
                expect(targetReadout(false, 0, 51, MANTA, 0))
                    .toEqual({ kind: 'noShields' });
                expect(targetReadout(true, 0, 30, MANTA, 0))
                    .toEqual({ kind: 'disabled' });
                // Wave 2's Jam Target JO (a Terrapin clone, 0x0120,
                // Shield 0): "Armor: 58%".
                expect(targetReadout(false, 0, 58, VIPER, 0))
                    .toEqual({ kind: 'armor', percent: 58 });
                // A shield knocked down, not missing: Shields Down.
                expect(targetReadout(false, 0, 100, MANTA, 100))
                    .toEqual({ kind: 'shieldsDown' });
            });

        it('a 0x0200 hull (the Krypt Pod) reads nothing at any health, '
            + 'disabled included', () => {
                expect(targetReadout(true, 0, 9, KRYPT_POD))
                    .toEqual({ kind: 'none' });
                expect(targetReadout('waiting', 100, 100, KRYPT_POD))
                    .toEqual({ kind: 'none' });
                expect(targetReadout(false, 100, 100, KRYPT_POD))
                    .toEqual({ kind: 'none' });
                expect(targetReadout(false, 40, 100, KRYPT_POD))
                    .toEqual({ kind: 'none' });
                expect(targetReadout(false, 0, 20, KRYPT_POD))
                    .toEqual({ kind: 'none' });
            });

        it('defaults to the armor percent when no flags are given', () => {
            expect(targetReadout(false, 0, 42))
                .toEqual({ kind: 'armor', percent: 42 });
        });
    });
});
