import 'jasmine';
import {
    formatCredits, navReadout, abbreviateCargoName, specialCargoSummary,
    standardCargoIndex, ordinal, formatLongDate, jumpArrivalMessage,
    landingBlockedMessage, bayCaptureMessage, targetGovtLabel,
    clearanceDeniedMessage, ESCORT_GOVT_LABEL, FIGHTER_GOVT_LABEL, UNEXPLORED_SYSTEM,
    fighterRecalledAtJumpMessage, fightersAbandonedText,
} from './status_bar_content.js';

describe('fightersAbandonedText', () => {
    it('counts in words: "Two fighters abandoned" (measured), "One fighter '
        + 'abandoned"', () => {
        expect(fightersAbandonedText([], 2)).toBe('Two fighters abandoned');
        expect(fightersAbandonedText([], 1)).toBe('One fighter abandoned');
        expect(fightersAbandonedText([], 12)).toBe('12 fighters abandoned');
    });
    it('reads the scenario\'s STR# 2002 163 / 164', () => {
        const misc: string[] = [];
        misc[163] = 'craft lost';
        misc[164] = 'craft lost';
        expect(fightersAbandonedText(misc, 3)).toBe('Three craft lost');
    });
});

describe('fighterRecalledAtJumpMessage', () => {
    // Reference "Fighters across a jump (fighterjump)": the hull's name,
    // two spaces, STR# 2002 161 / 162 (more than one) or 159 / 160 (one).
    const misc: string[] = [];
    misc[159] = 'Wait for me!';
    misc[160] = 'Don\'t leave without me!';
    misc[161] = 'Wait for us!';
    misc[162] = 'Don\'t leave without us!';

    it('speaks for several fighters, in either form', () => {
        expect(fighterRecalledAtJumpMessage(misc, 'Fed Anaconda', 2, 0.9))
            .toBe('Fed Anaconda:  Don\'t leave without us!');
        expect(fighterRecalledAtJumpMessage(misc, 'Fed Anaconda', 2, 0.1))
            .toBe('Fed Anaconda:  Wait for us!');
    });
    it('speaks for one, in either form', () => {
        expect(fighterRecalledAtJumpMessage(misc, 'Thunderhead', 1, 0.9))
            .toBe('Thunderhead:  Don\'t leave without me!');
        expect(fighterRecalledAtJumpMessage(misc, 'Thunderhead', 1, 0.1))
            .toBe('Thunderhead:  Wait for me!');
    });
    it('reads the scenario\'s strings, the stock wording when absent', () => {
        const plugin: string[] = [];
        plugin[162] = 'Wait up!';
        expect(fighterRecalledAtJumpMessage(plugin, 'TIE Fighter', 3, 0.7))
            .toBe('TIE Fighter:  Wait up!');
        expect(fighterRecalledAtJumpMessage([], 'TIE Fighter', 1, 0.7))
            .toBe('TIE Fighter:  Don\'t leave without me!');
        expect(fighterRecalledAtJumpMessage([], 'TIE Fighter', 2, 0.2))
            .toBe('TIE Fighter:  Wait for us!');
    });
});

describe('formatCredits', () => {
    it('comma-groups values under a million', () => {
        expect(formatCredits(546553)).toBe('546,553');
        expect(formatCredits(0)).toBe('0');
        expect(formatCredits(999999)).toBe('999,999');
    });
    it('abbreviates millions and billions to two decimals', () => {
        expect(formatCredits(1810000)).toBe('1.81M');
        expect(formatCredits(2100000)).toBe('2.10M');
        expect(formatCredits(3230000)).toBe('3.23M');
        expect(formatCredits(1_340_000_000)).toBe('1.34B');
    });
    it('truncates rather than rounds, keeping leading zeros', () => {
        // Matthew's 2026-11-27 playtest balance and its neighbours.
        expect(formatCredits(1_092_513)).toBe('1.09M');
        expect(formatCredits(1_047_413)).toBe('1.04M');
        expect(formatCredits(1_499_999)).toBe('1.49M');
        expect(formatCredits(1_005_000)).toBe('1.00M');
        expect(formatCredits(9_999_999_999)).toBe('9.99B');
        expect(formatCredits(21_844_979)).toBe('21.84M');
    });
    it('never shows negative balances', () => {
        expect(formatCredits(-5)).toBe('0');
    });
});

describe('navReadout', () => {
    it('shows the hyperspace destination when a route is set', () => {
        expect(navReadout('Sanddown', 'Earth'))
            .toEqual({ header: 'Hyperspace', value: 'Sanddown', dim: false });
    });
    it('shows the selected stellar when there is no route', () => {
        expect(navReadout(null, 'Europa'))
            .toEqual({ header: 'Stellar Navigation', value: 'Europa', dim: false });
    });
    it('shows the dim placeholder when nothing is selected', () => {
        expect(navReadout(null, null))
            .toEqual({ header: 'Stellar Navigation', value: 'No Destination', dim: true });
    });
    it('dims the hyperspace destination until the ship can jump', () => {
        expect(navReadout('Sanddown', null, false))
            .toEqual({ header: 'Hyperspace', value: 'Sanddown', dim: true });
        expect(navReadout('Sanddown', null, true))
            .toEqual({ header: 'Hyperspace', value: 'Sanddown', dim: false });
    });
    it('leaves a stellar selection bright regardless of jump readiness', () => {
        // Jump readiness has nothing to do with a selected stellar.
        expect(navReadout(null, 'Europa', false))
            .toEqual({ header: 'Stellar Navigation', value: 'Europa', dim: false });
    });
    it('keeps the "No Destination" placeholder dim either way', () => {
        expect(navReadout(null, null, true).dim).toBeTrue();
        expect(navReadout(null, null, false).dim).toBeTrue();
    });

    // A system the pilot has never entered is an unlabeled dim dot on the
    // star map; the status bar must not hand out its name.
    it('withholds an unexplored destination\'s name', () => {
        expect(navReadout('Sanddown', null, true, false))
            .toEqual({
                header: 'Hyperspace', value: 'Unexplored System', dim: false,
            });
    });
    it('spells the placeholder "Unexplored System"', () => {
        // Matthew, 2026-08-19: the original's exact wording. Pinned here
        // because no sanctioned reference capture shows the string.
        expect(UNEXPLORED_SYSTEM).toBe('Unexplored System');
    });
    it('still dims an unexplored destination until the ship can jump', () => {
        expect(navReadout('Sanddown', null, false, false))
            .toEqual({
                header: 'Hyperspace', value: 'Unexplored System', dim: true,
            });
    });
    it('never applies the gate to a selected stellar', () => {
        // A planet target is always in the system the ship is flying in.
        expect(navReadout(null, 'Europa', true, false))
            .toEqual({
                header: 'Stellar Navigation', value: 'Europa', dim: false,
            });
    });
    it('defaults to naming the destination when no record is supplied', () => {
        expect(navReadout('Sanddown', null).value).toBe('Sanddown');
    });
});

describe('cargo helpers', () => {
    it('abbreviates the standard commodities as the original does', () => {
        expect(abbreviateCargoName('Food')).toBe('Food');
        expect(abbreviateCargoName('Industrial')).toBe('Ind');
        expect(abbreviateCargoName('Medical Supplies')).toBe('Med');
        expect(abbreviateCargoName('Luxury Goods')).toBe('LuxG');
        expect(abbreviateCargoName('Metal')).toBe('Met');
        expect(abbreviateCargoName('Equipment')).toBe('Equ');
    });
    it('summarizes special cargo', () => {
        expect(specialCargoSummary([])).toBeNull();
        expect(specialCargoSummary(['Probe'])).toBe('Probe');
        expect(specialCargoSummary(['Probe', 'Files'])).toBe('Multiple');
    });
    it('parses standard cargo keys', () => {
        expect(standardCargoIndex('cargo:3')).toBe(3);
        expect(standardCargoIndex('junk:nova:128')).toBeNull();
        expect(standardCargoIndex('mission:5')).toBeNull();
    });
});

describe('date formatting', () => {
    it('produces English ordinals', () => {
        expect(ordinal(1)).toBe('1st');
        expect(ordinal(2)).toBe('2nd');
        expect(ordinal(3)).toBe('3rd');
        expect(ordinal(11)).toBe('11th');
        expect(ordinal(21)).toBe('21st');
        expect(ordinal(22)).toBe('22nd');
    });
    it('formats the long date with a suffix', () => {
        expect(formatLongDate({ day: 21, month: 11, year: 1177 }, ' NC'))
            .toBe('November 21st, 1177 NC');
    });
    it('composes the arrival message', () => {
        expect(jumpArrivalMessage('Sanddown',
            { day: 21, month: 11, year: 1177 }, ' NC'))
            .toBe('Jumping into the Sanddown system on November 21st, 1177 NC.');
    });
    it('composes the hypergate and wormhole arrival lines', () => {
        // Measured on the original: reference "Gate map, wave 27".
        expect(jumpArrivalMessage('Kit Gate N3',
            { day: 23, month: 6, year: 1177 }, ' NC', 'hypergate'))
            .toBe('Exiting hypergate in the Kit Gate N3 system on '
                + 'June 23rd, 1177 NC.');
        expect(jumpArrivalMessage('Sanddown',
            { day: 21, month: 11, year: 1177 }, ' NC', 'wormhole'))
            .toBe('Passing through a wormhole into the Sanddown system on '
                + 'November 21st, 1177 NC.');
        expect(jumpArrivalMessage('Sanddown',
            { day: 21, month: 11, year: 1177 }, ' NC', 'hyperspace', 0))
            .toBe('Jumping into the Sanddown system on November 21st, 1177 NC.');
        expect(jumpArrivalMessage('Sanddown',
            { day: 21, month: 11, year: 1177 }, ' NC', 'hyperspace', 1))
            .toBe('Arriving in the Sanddown system on November 21st, 1177 NC.');
        expect(jumpArrivalMessage('Sanddown',
            { day: 21, month: 11, year: 1177 }, ' NC', 'hyperspace', 2))
            .toBe('Entering the Sanddown system on November 21st, 1177 NC.');
    });
});

describe('landingBlockedMessage', () => {
    it('matches the original planet strings', () => {
        expect(landingBlockedMessage('tooFar', false))
            .toBe("You're too far away to land on this planet.");
        expect(landingBlockedMessage('tooFast', false))
            .toBe("You're moving too fast to land on this planet.");
    });
    // STR# 2002 index 72, the same everywhere (reference "What a cloaked
    // player can do (cloakland)").
    it('tells a cloaked ship to disengage its cloak, at any stellar', () => {
        for (const [isStation, gateKind] of [[false, undefined],
            [true, undefined], [true, 'hypergate'], [false, 'wormhole']] as
            const) {
            expect(landingBlockedMessage('cloaked', isStation, undefined,
                gateKind)).toBe('Disengage cloaking device first.');
        }
    });
    it('says "dock at this station" for stations', () => {
        expect(landingBlockedMessage('tooFar', true))
            .toBe("You're too far away to dock at this station.");
        expect(landingBlockedMessage('tooFast', true))
            .toBe("You're moving too fast to dock at this station.");
    });
    // The unlandable refusals, assembled from stock STR# 2002 83-89.
    it('names the planet it cannot land on', () => {
        expect(landingBlockedMessage('unlandable', false, 'Jupiter'))
            .toBe('Your ship is unable to land on Jupiter. '
                + "The planet's environment is too hostile.");
    });
    it('names the station it cannot dock at', () => {
        expect(landingBlockedMessage('unlandable', true, "Kel'a He"))
            .toBe("Your ship is unable to dock at Kel'a He. "
                + "The station's hull integrity is too unstable.");
    });
    it('reports a destroyed hypergate as offline, naming no stellar', () => {
        expect(landingBlockedMessage('unlandable', true, 'HG-Vega',
            'hypergate'))
            .toBe('Your ship is unable to enter this hypergate - '
                + 'it is offline.');
    });
    it('reports an unusable wormhole as too radioactive', () => {
        expect(landingBlockedMessage('unlandable', false, 'Wormhole',
            'wormhole'))
            .toBe('Your ship is unable to enter this wormhole - the '
                + 'radiation levels are too extreme.');
    });
    it('falls back to the deictic form with no stellar name', () => {
        expect(landingBlockedMessage('unlandable', false))
            .toBe('Your ship is unable to land on this planet. '
                + "The planet's environment is too hostile.");
    });
    // Clearance refusals: stock STR# 2002 indices 81 and 82, verbatim and
    // complete — the original explains nothing about WHY.
    it('refuses clearance in the original\'s own words', () => {
        expect(landingBlockedMessage('denied', false))
            .toBe('Landing request denied.');
        expect(landingBlockedMessage('denied', true))
            .toBe('Docking request denied.');
        expect(clearanceDeniedMessage(false)).toBe('Landing request denied.');
        expect(clearanceDeniedMessage(true)).toBe('Docking request denied.');
    });
    // STR# 2002 index 80; measured at HG-V01 (reference "Stellar hail
    // graphic, wave 23"). The data has no wormhole line, so a wormhole keeps
    // the planet/station form.
    it('says "Hypergate usage denied." for a refusing hypergate', () => {
        expect(landingBlockedMessage('denied', true, 'HG-V01', 'hypergate'))
            .toBe('Hypergate usage denied.');
        expect(landingBlockedMessage('denied', false, 'HG-V01', 'hypergate'))
            .toBe('Hypergate usage denied.');
        expect(clearanceDeniedMessage(true, 'hypergate'))
            .toBe('Hypergate usage denied.');
    });
    it('keeps the landing line for a refusing wormhole', () => {
        expect(landingBlockedMessage('denied', false, 'Wormhole', 'wormhole'))
            .toBe('Landing request denied.');
        expect(landingBlockedMessage('denied', true, 'Wormhole', 'wormhole'))
            .toBe('Docking request denied.');
    });
    it('names no stellar and gives no reason when clearance is refused', () => {
        // A Forbidden port and a Hostile one get the SAME line.
        expect(landingBlockedMessage('denied', false, 'Earth'))
            .toBe('Landing request denied.');
    });
});

describe('bayCaptureMessage', () => {
    it('names the captured ship class', () => {
        expect(bayCaptureMessage('Viper'))
            .toBe('Captured the Viper into your fighter bay.');
    });
    it('falls back when the ship name is not available', () => {
        // The bay capture opens no dialog, so this line is the player's
        // only notice: it must still say something with a cold cache.
        expect(bayCaptureMessage(undefined))
            .toBe('Captured the ship into your fighter bay.');
    });
});

/**
 * Matthew's item 4: the target pane's government line reads "Escort" for
 * the local player's own escorts. A PER-PLAYER tag, so it is decided
 * display-side from who is looking, never stored in the simulation.
 */
describe('targetGovtLabel', () => {
    const ME = 'my-ship';
    const PEER = 'their-ship';

    it('shows the real government for an ordinary ship', () => {
        expect(targetGovtLabel('Fed.', undefined, ME)).toBe('Fed.');
    });

    it('shows "Escort" for a ship escorting the local player', () => {
        expect(targetGovtLabel('Fed.', ME, ME)).toBe(ESCORT_GOVT_LABEL);
        expect(ESCORT_GOVT_LABEL).toBe('Escort');
    });

    it('shows "Fighter" for the local player\'s own bay fighter '
        + '(reference "Mission escorts and bay-fighter hails, '
        + 'missionescort")', () => {
            expect(targetGovtLabel('Fed.', ME, ME, true))
                .toBe(FIGHTER_GOVT_LABEL);
            expect(FIGHTER_GOVT_LABEL).toBe('Fighter');
            expect(targetGovtLabel('Fed.', PEER, ME, true)).toBe('Fed.');
        });

    it("shows the real government for ANOTHER player's escort", () => {
        // The per-player half: a peer targeting my escort still sees the
        // government, because the tag depends on who is looking.
        expect(targetGovtLabel('Pyro', PEER, ME)).toBe('Pyro');
    });

    it('still says "Escort" for a DISABLED escort', () => {
        // Nothing here consults DisabledComponent: a disabled escort
        // rejoins the normal target cycle, so this case comes up often,
        // and the ship is still yours.
        expect(targetGovtLabel('Fed.', ME, ME)).toBe(ESCORT_GOVT_LABEL);
    });

    it('falls through when the local player uuid is unknown', () => {
        // Docked or mid-jump: no local ship to compare against.
        expect(targetGovtLabel('Fed.', ME, undefined)).toBe('Fed.');
    });

    it('keeps an empty government empty for a non-escort', () => {
        // The govt data has not cached yet; the pane hides the line.
        expect(targetGovtLabel('', undefined, ME)).toBe('');
    });

    it('tags an escort even before its government data caches', () => {
        expect(targetGovtLabel('', ME, ME)).toBe(ESCORT_GOVT_LABEL);
    });
});
