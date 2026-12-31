import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const CRATES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../../../rust/crates');

/** One text of the engine's sources, `{}` where it puts something in. */
export interface EngineText { file: string, line: number, text: string }

/** `source` without comments, and without its tests (which end each file). */
function played(source: string): string {
    const end = source.search(/#\[cfg\(test\)\]\n(#\[[^\n]*\]\n)*\s*(pub(\(crate\))? )?mod /);
    return (end < 0 ? source : source.slice(0, end))
        // (As long as it was, for the lines. A text may have `//` in it.)
        .replace(/("(?:\\[^]|[^"\\])*")|\/\/[^\n]*/g, (all, text: string | undefined) => text ?? ' '.repeat(all.length));
}

/**
 * Every text in the engine that may become a refusal: all of more than one
 * word, but for those of its own assertions, which are traps. Some are none (a
 * name in two words); no refusal is missing but those that a parser of JSON
 * words itself. Undefined in a checkout without rust/.
 */
export function engineTexts(): EngineText[] | undefined {
    if (!fs.existsSync(CRATES)) {
        return undefined;
    }
    return ['sim', 'sim_wasm', 'bridge'].flatMap(crate => {
        const src = path.join(CRATES, crate, 'src');
        return fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).sort()
            .filter(file => file.endsWith('.rs') && !/(^|\/)tests?(\.rs|\/)/.test(file))
            .flatMap(file => {
                const source = played(fs.readFileSync(path.join(src, file), 'utf8'));
                return [...source.matchAll(/"((?:\\[^]|[^"\\])*)"/g)].filter(({ 1: text, index }) =>
                    /\S[\s:]+\S/.test(text!)
                    && !/\b(assert\w*!|expect|panic!|unreachable!|e?println!)\([^;]*$/.test(source.slice(Math.max(0, index - 200), index)))
                    .map(({ 1: text, index }) => ({
                        file: `${crate}/src/${file}`, line: source.slice(0, index).split('\n').length,
                        text: text!.replace(/\\\n\s*/g, '').replace(/\\"/g, '"').replace(/\\n/g, '\n'),
                    }));
            });
    });
}

/** `text` as the engine says it, with a thing's id in one gap and a number in another. */
export function filled(text: string): string[] {
    return ['nova:130', 'x:1', '4096', '0f9c2f4e-6c1b-4a53-9d0e-2b7f6f0a1c55', 'the harness\'s puppet']
        .map(of => text.replace(/\{[^{}]*\}/g, of));
}
