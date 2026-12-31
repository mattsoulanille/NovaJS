#!/usr/bin/env node
/**
 * Every refusal that the Rust engine has words for, and what the player reads
 * for it (src/rust_engine/refusal_words.ts), as Markdown:
 *
 *   npx turbo run build --filter=nova
 *   node scripts/refusal_texts.mjs > <file>     (in packages/nova)
 *
 * What it is given decides most of them, so each text has three sentences: in
 * the game's tables, in a system that is entered, in a tick that is played.
 * They are grouped by those. (Taken from the sources: some are no refusals.)
 */
import { playersWords } from '../dist/src/rust_engine/refusal_words.js';
import { engineTexts } from '../dist/src/test_support/engine_refusals.js';

const texts = engineTexts();
if (!texts) {
    throw new Error('there is no rust/ here');
}
const groups = new Map();
for (const { file, line, text } of texts) {
    const read = ['game', 'system', 'tick'].map(part => playersWords(text.replaceAll('{}', '9'), part, () => '<its name>'));
    const key = read.join('\n');
    groups.set(key, [...groups.get(key) ?? [], `${file}:${line}: \`${text.replace(/\s+/g, ' ')}\``]);
}
console.log(`# ${texts.length} texts of the Rust engine, and what the player reads\n`);
console.log('An input that this engine alone would drop is told by its kind instead ("Something about a ship that came into this system is new to the Rust engine").\n');
for (const [key, of] of [...groups].sort(([, a], [, b]) => a.length - b.length)) {
    const [game, system, tick] = key.split('\n');
    console.log(`## ${of.length} texts\n\n- In the game's data: ${game}.\n- In a system: ${system}.\n- In a tick: ${tick}.\n`);
    console.log(of.map(text => `    ${text}`).join('\n') + '\n');
}
