import type { SimulationInput } from '../communication/simulation_input.js';

/**
 * ============================================================================
 * What the player reads when the Rust engine refuses something
 * ============================================================================
 *
 * The engine says no in words for whoever works on it: ids, components, stages
 * of the port. None of those words reach the player. The player's sentence goes
 * by the kind of the refusal: by what the engine was given, for a few by what it
 * had against it, and by the kind of the input. All it takes out of the engine's
 * text is a number, the name of a weapon as the game calls it, and a sentence
 * that the engine has for the player (FOR_THE_PLAYER). The engine's own words
 * are EngineRefusal's `detail` and stand in the log.
 *
 * So a new refusal of the engine needs nothing here; it is told by where it
 * came from. scripts/refusal_texts.mjs lists all of them with what the player
 * reads, and refusal_words_test.ts goes through the same list.
 */

/**
 * Why the engine does not play something: `message` is a whole sentence for
 * the player, without the full stop. `detail` is for the log: the engine's own
 * words, if there are any.
 */
export class EngineRefusal extends Error {
    constructor(sentence: string, readonly detail?: string) {
        super(sentence);
        this.name = 'EngineRefusal';
    }
}

/** What the engine was given that it refuses: the game's tables (or a room of
 * all that is in them), a system as it is entered or taken over, or a tick of
 * one that is played, with its records. */
export type RefusedPart = 'game' | 'system' | 'tick';

export const BROKE_DOWN = 'The Rust engine broke down';

/** What is new to it, in the sentence that all of these have. */
const isNew = (what: string) => `${what} is new to the Rust engine`;
const UNKNOWN: Record<RefusedPart, string> = {
    game: isNew('Something in this game\'s data'),
    system: isNew('Something in this system'),
    tick: isNew('Something that happened in this system'),
};
const TOO_MANY: Record<RefusedPart, string> = {
    game: 'This game\'s data has more of something than the Rust engine can hold',
    system: 'This system has more of something than the Rust engine can hold',
    tick: 'This system now has more of something than the Rust engine can hold',
};
const MISSING: Record<RefusedPart, string> = {
    game: 'Something in this game\'s data needs something that is missing from it',
    system: 'Something in this system needs something that is missing from this game\'s data',
    tick: 'Something that happened in this system needs something that is missing from this game\'s data',
};

/** Of an input that this engine alone would drop, or cannot read: "Something
 * about ... is new to the Rust engine". (All of them: a new kind of input has to
 * be given its words.) */
const INPUTS: Record<SimulationInput['kind'], string> = {
    control: 'the steering of a ship',
    analogControl: 'the steering of a ship',
    setTurretAim: 'the aim of a ship\'s guns',
    setTarget: 'a chosen target',
    setPlanetTarget: 'a chosen planet or station',
    autopilot: 'a ship\'s autopilot',
    setJumpRoute: 'a chosen route',
    jettisonCargo: 'jettisoned cargo',
    hail: 'a call to another ship',
    acceptMission: 'an accepted mission',
    refuseMission: 'a refused mission',
    abortMission: 'an aborted mission',
    missionSetString: 'what a mission changed',
    stellarSetString: 'what a visit to a planet or station changed',
    nebulaExplored: 'an explored nebula',
    captureShip: 'a captured ship',
    escortAction: 'an order to an escort',
    refundFighter: 'a fighter that came back',
    addEntity: 'a ship that came into this system',
    removeEntity: 'a ship that left this system',
    removePeer: 'a player who left this system',
    roomSeed: 'the start of this system',
    roomRules: 'this system\'s rules',
    roomSpeed: 'this system\'s speed',
};

/**
 * A sentence of the engine's for the player, with its own words in brackets
 * after it: "An escort carries an outfit that isn't in this game's data (ann-0:
 * oütf gone:128 is not in the data)". Told from its other texts, of which some
 * have brackets too, by being a whole sentence of plain words: an article with
 * a capital begins it, and it has no number, sign or name of ours.
 */
const FOR_THE_PLAYER = /(?:^|: )((?:An?|The) [a-z]+(?:,? [a-z]+(?:'[a-z]+)?)+) \(.+\)$/s;

/**
 * What the engine says to a call that should not have been made, whatever the
 * room has in it: a slot that is empty, a call between a tick's inputs and its
 * step. Then rust_core.ts is wrong, and nothing that anyone did. (All that
 * rust/crates/sim_wasm has to say by itself, and two of sim/src/inputs.rs.)
 */
const WRONG_CALL = new RegExp(`^(?:${[
    '.* between a tick\'s inputs and its step', 'a tick\'s inputs were applied already',
    'records of other ticks than \\d+', 'tick \\d+ is confirmed: its inputs are gone',
    'empty snapshot slot', 'no such snapshot slot',
    'this snapshot was made with inputs of a log that was replaced since',
    'the room went back to before this snapshot since',
    'no (?:bundle|tables|inputs) loaded', 'ticks count from 1', 'no way back \\(raw_steps\\)',
    'a null pointer \\(alloc had no room\\)', 'the display holds too many strings: bridge_reset',
].join('|')})$`);

export function isWrongCall(why: string) {
    return WRONG_CALL.test(why);
}

/** A plug-in's name for something: one line, and not all of a long one. */
export function briefly(words: string): string {
    const line = words.replace(/\s+/g, ' ').trim();
    return line.length > MAX_WORDS ? line.slice(0, MAX_WORDS - 1) + '…' : line;
}
const MAX_WORDS = 160;

/** The sentence for the player, without its full stop, of a refusal in the
 * engine's words. `nameOf`: what a wëap is called. */
export function playersWords(why: string, part: RefusedPart,
    nameOf: (weapon: string) => string | undefined): string {
    if (isWrongCall(why)) {
        return BROKE_DOWN;
    }
    const sentence = FOR_THE_PLAYER.exec(why)?.[1];
    if (sentence) {
        return sentence;
    }
    const weapon = (id: string) => {
        const name = briefly(nameOf(id) ?? '');
        return name ? `the weapon "${name}"` : 'a weapon without a name';
    };
    const fighter = /wëap (.+) submunitions into a bay/.exec(why);
    if (fighter) {
        return `This game's data has ${weapon(fighter[1]!)}, which releases a fighter where its shot ends`;
    }
    const chain = /submunition chains of (.+): \d+, at most (\d+)/.exec(why);
    if (chain) {
        return `This game's data has ${weapon(chain[1]!)}, which releases weapons that release others, more than ${chain[2]} kinds in a chain`;
    }
    if (/^system order /.test(why)) {
        return 'The Rust engine was made for another version of this game';
    }
    const kind = part === 'tick' ? /^(\w+): /.exec(why)?.[1] : undefined;
    if (kind !== undefined && Object.hasOwn(INPUTS, kind)) {
        return isNew(`Something about ${INPUTS[kind as SimulationInput['kind']]}`);
    }
    return (/\bat most \S+|\bmore than \S+ \S|\bno room for \d/.test(why) ? TOO_MANY
        : /\bnot in the data\b|: no such shïp|\bTS throws\b/.test(why) ? MISSING : UNKNOWN)[part];
}
