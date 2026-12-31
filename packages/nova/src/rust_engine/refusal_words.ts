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

const UNKNOWN: Record<RefusedPart, string> = {
    game: 'This game\'s data has something that the Rust engine does not take',
    system: 'This system has something in it that the Rust engine does not take',
    tick: 'Something happened in this system that the Rust engine does not play',
};
const TOO_MANY: Record<RefusedPart, string> = {
    game: 'This game\'s data has more of something than the Rust engine takes',
    system: 'This system has more of something in it than the Rust engine takes',
    tick: 'There came to be more of something in this system than the Rust engine takes',
};
const MISSING: Record<RefusedPart, string> = {
    game: 'Something in this game\'s data needs something else that is not there',
    system: 'Something in this system needs something that this game\'s data does not have',
    tick: 'Something happened in this system that needs what this game\'s data does not have',
};

/** Of an input that this engine alone would drop, or cannot read. (All of
 * them: a new kind of input has to be given its words.) */
const INPUTS: Record<SimulationInput['kind'], string> = {
    control: 'A ship was steered in a way',
    analogControl: 'A ship was steered in a way',
    setTurretAim: 'A ship was steered in a way',
    setTarget: 'A target was chosen',
    setPlanetTarget: 'A planet or station was chosen',
    autopilot: 'An autopilot was given a course',
    setJumpRoute: 'A route was set',
    jettisonCargo: 'Cargo was jettisoned in a way',
    hail: 'Somebody was hailed in a way',
    acceptMission: 'A mission was accepted',
    refuseMission: 'A mission was refused',
    abortMission: 'A mission was aborted',
    missionSetString: 'A mission changed something',
    stellarSetString: 'A visit to a planet or station changed something',
    nebulaExplored: 'A nebula was explored',
    captureShip: 'A ship was captured',
    escortAction: 'An escort was given an order',
    refundFighter: 'A fighter was given back',
    addEntity: 'A ship came into this system',
    removeEntity: 'Something was taken out of this system',
    removePeer: 'A player left this system in a way',
    roomSeed: 'This system was begun in a way',
    roomRules: 'This system was given rules',
    roomSpeed: 'This system was given a speed',
};

/**
 * A sentence of the engine's for the player, with its own words in brackets
 * after it: "An escort carries an outfit that isn't in this game's data (ann-0:
 * oütf gone:128 is not in the data)". Told from its other texts, of which some
 * have brackets too, by being a whole sentence of plain words: an article with
 * a capital begins it, and it has no number, sign or name of ours.
 */
const FOR_THE_PLAYER = /(?:^|: )((?:An?|The) [a-z]+(?:,? [a-z]+(?:'[a-z]+)?)+) \(.+\)$/s;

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
        return `${INPUTS[kind as SimulationInput['kind']]} that the Rust engine does not play`;
    }
    return (/\bat most \S+|\bmore than \S+ \S|\bno room for \d/.test(why) ? TOO_MANY
        : /\bnot in the data\b|: no such shïp|\bTS throws\b/.test(why) ? MISSING : UNKNOWN)[part];
}
