import 'jasmine';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { engineTexts, filled } from '../test_support/engine_refusals.js';
import { within } from '../client/engine_switch.js';
import { BROKE_DOWN, isWrongCall, playersWords, RefusedPart } from './refusal_words.js';

const PARTS: RefusedPart[] = ['game', 'system', 'tick'];
/** Ids of things and of resources, and words of whoever works on the engine. */
const NOT_FOR_PLAYERS = [
    /[0-9a-f]{8}-[0-9a-f]{4}-/i, /:\d/, /\bnova:/, /unsupported/i, /puppet/i, /harness/i, /\bstage\b/, /\bTS\b/,
    /Component\b/, /[(){}[\]_\n]/, /\bundefined\b/, /[.\s]$/,
];
/** What of it `text` has. */
const wrong = (text: string) => NOT_FOR_PLAYERS.filter(pattern => pattern.test(text)).map(String);
const nameOf = (id: string) => ({ 'nova:130': 'Heron Gun' })[id];
const gone = 'unsupported: escort of ship 1: oütf nova:130 is not in the data';

describe('what the player reads of a refusal', () => {
    it('has none of the engine\'s own words, whatever it refuses and where', () => {
        const texts = engineTexts();
        if (!texts) {
            pending('there is no rust/ here');
            return;
        }
        expect(texts.length).toBeGreaterThan(300);
        // (Each is found: one of a load, of a record and of a tick.)
        for (const some of ['no such shïp', 'the ship lacks DeathAIComponent', 'at most {}', 'system order']) {
            expect(texts.some(({ text }) => text.includes(some))).withContext(some).toBeTrue();
        }
        const leaks = texts.flatMap(({ file, line, text }) => filled(text).flatMap(why =>
            PARTS.flatMap(part => ['', 'addEntity: ', 'acceptMission: '].flatMap(kind => {
                const words = playersWords(kind + why, part, nameOf);
                return wrong(words).map(what => `${file}:${line}: ${words}: ${what}`);
            }))));
        expect(leaks).toEqual([]);
    });

    it('knows every text of a call that should not have been made', () => {
        const texts = engineTexts();
        if (!texts) {
            pending('there is no rust/ here');
            return;
        }
        const wrongCalls = texts.filter(({ text }) => isWrongCall(text.replaceAll('{}', '9')));
        // All that the exports say by themselves, but the frame around a dropped input and a list of the state's.
        expect(texts.filter(text => text.file.startsWith('sim_wasm') && !wrongCalls.includes(text)).map(({ text }) => text))
            .toEqual(['{}: {}', jasmine.stringMatching(/^\{:\?\}/)]);
        // Of the engine itself:
        expect(wrongCalls.filter(({ file }) => !file.startsWith('sim_wasm')).map(({ text }) => text))
            .toEqual(['records of other ticks than {}', 'tick {} is confirmed: its inputs are gone']);
    });

    it('is that the engine broke down, for a call that rust_core.ts should not have made', () => {
        for (const part of PARTS) {
            expect(playersWords('empty snapshot slot', part, nameOf)).toBe(BROKE_DOWN);
            expect(playersWords('records of other ticks than 7', part, nameOf)).toBe(BROKE_DOWN);
        }
    });

    it('is told by the kind of the input that this engine alone would drop', () => {
        const words = (why: string) => playersWords(why, 'tick', nameOf);
        expect(words('addEntity: escort a: the ship lacks DeathAIComponent (the harness gives every puppet one)'))
            .toBe('Something about a ship that came into this system is new to the Rust engine');
        expect(words('acceptMission: unsupported: 9 special ships, at most 8'))
            .toBe('Something about an accepted mission is new to the Rust engine');
        expect(words('Divide by zero'))
            .toBe('Something that happened in this system is new to the Rust engine');
        // (Not a kind, and not by what every object has.)
        expect(words('constructor: x')).toBe(words('Divide by zero'));
    });

    it('is the engine\'s own sentence where it has one for the player, without what is in the brackets', () => {
        const outfit = 'An escort carries an outfit that isn\'t in this game\'s data';
        const government = 'An escort belongs to a government that isn\'t in this game\'s data';
        for (const part of PARTS) {
            // (An input's kind stands before it in a tick.)
            for (const before of ['', 'addEntity: ', 'unsupported: ']) {
                expect(playersWords(`${before}${outfit} (ann-0: oütf gone:128 is not in the data)`, part, nameOf)).toBe(outfit);
                expect(playersWords(`${before}${government} (ann-0: unknown gövt gone:128)`, part, nameOf)).toBe(government);
            }
        }
        expect([outfit, government].flatMap(wrong)).toEqual([]);
        expect(within(outfit)).toBe('an escort carries an outfit that isn\'t in this game\'s data');
        // Brackets alone make no sentence for the player.
        for (const why of ['the ship lacks DeathAIComponent (the harness gives every puppet one)',
            'The ship lacks DeathAIComponent (nova:130)', 'TS throws (ann-0)', 'A ship nova:130 is odd (ann-0)']) {
            expect(wrong(playersWords(why, 'tick', nameOf))).withContext(why).toEqual([]);
            expect(why).not.toContain(playersWords(why, 'tick', nameOf));
        }
    });

    it('says whether something is missing or too much, and where', () => {
        expect(PARTS.map(part => playersWords(gone, part, nameOf))).toEqual([
            'Something in this game\'s data needs something that is missing from it',
            'Something in this system needs something that is missing from this game\'s data',
            'Something that happened in this system needs something that is missing from this game\'s data']);
        expect(playersWords('unsupported: a baseline of 9000 entities, at most 8192', 'system', nameOf))
            .toBe('This system has more of something than the Rust engine can hold');
    });

    it('calls a weapon as the game does', () => {
        const words = (id: string) => playersWords(
            `unsupported in the missions stage: wëap ${id} submunitions into a bay, wëap nova:4`, 'system', nameOf);
        expect(words('nova:130')).toBe('This game\'s data has the weapon "Heron Gun", which releases a fighter where its shot ends');
        expect(words('x:1')).toBe('This game\'s data has a weapon without a name, which releases a fighter where its shot ends');
    });

    it('is as plain where the game itself has the words', () => {
        const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../src');
        const said = ['rust_engine/rust_core.ts', 'rust_engine/comparing_core.ts', 'rust_engine/refusal_words.ts',
            'rust_engine/fetch_engine.ts', 'rust_engine/engine_manifest.ts', 'server/engine_routes.ts',
            'communication/engine_cores.ts', 'communication/guarded_core.ts', 'communication/simulation_bridge_host.ts',
            'client/engine_switch.ts', 'client/rust_copies.ts'].flatMap(file => {
            const texts = [...fs.readFileSync(path.join(src, file), 'utf8').matchAll(
                /(?:Error\(|Refusal\(|[rR]efusal(?:\s*\?\?=|\s*=|:)|reason:|return|BROKE_DOWN =|OTHERWISE =|THREW =)\s*'((?:\\.|[^'\\])+ (?:\\.|[^'\\])+)'/g)]
                .map(({ 1: text }) => text!.replace(/\\'/g, '\''));
            return texts.map(text => [file, text] as const);
        });
        // (A text that goes on in the next line ends with a space.)
        expect(said.length).toBeGreaterThan(20);
        // (Whole sentences stand after a colon on the page, and within others.)
        for (const text of [...said.map(([, text]) => text), ...PARTS.map(part => playersWords(gone, part, nameOf)),
            playersWords('hail: x', 'tick', nameOf), playersWords('jettisonCargo: x', 'tick', nameOf)]) {
            expect(within(text)).toMatch(/^([a-z]|Rust )/);
        }
        expect(within('Your pilot is not here. ')).toBe('your pilot is not here');
        expect(said.filter(([, text]) => wrong(text.trimEnd()).length > 0)).toEqual([]);
    });
});
