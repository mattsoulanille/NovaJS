// Run before EVERY push: looks through what would go out, contents and commit
// messages, for anything taken from the installed game data. Names, ids, counts,
// maxima and timings from it belong in rust/out/ (git-ignored) and nowhere else.
//
//   node rust/check_outgoing.mjs [<range>] [--reviewed <hit> ...]
//     <range>     default: every commit of HEAD that no forgejo branch has
//     --reviewed  a hit (as printed, <commit>:<n>) that somebody read and found harmless
//   node rust/check_outgoing.mjs --make-names <parse.json>
//     writes the name list from `nova_sim parse <Nova_Data> <parse.json> --no-sprite-sheets`
//
// The name list stays local: rust/out/private_names.json, else nova_private_names.json in
// the git directory all worktrees share (where --make-names puts it), or $NOVA_PRIVATE_NAMES.
// Exit 0 nothing found, 1 something found, 2 not checked (no list, bad range).
// It goes by pattern: a number with no word near it that says where it is from
// passes. Read your own diff too.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: here, encoding: 'utf8', maxBuffer: 1 << 30 });
const stop = why => { console.error(`NOT CHECKED: ${why}`); process.exit(2); };
const args = process.argv.slice(2);
// Worktrees share one list, next to the repository's git directory.
const shared = path.resolve(here, git('rev-parse', '--git-common-dir').trim(), 'nova_private_names.json');
const own = path.join(here, 'out', 'private_names.json');
const listPath = process.env.NOVA_PRIVATE_NAMES ?? (fs.existsSync(own) ? own : shared);

if (args[0] === '--make-names') {
    const data = JSON.parse(fs.readFileSync(args[1], 'utf8'));
    const names = new Set(), prefixes = new Set();
    for (const [kind, records] of Object.entries(data)) {
        if (kind === 'controlBitNamespaces') continue;
        for (const [id, record] of Object.entries(records)) {
            const prefix = id.slice(0, id.lastIndexOf(':'));
            if (prefix && prefix !== 'nova') prefixes.add(prefix);
            const name = (record?.name ?? '').split(';')[0].trim();
            // One short or lower-case word says nothing by itself.
            if (name.length >= 6 && /\s/.test(name)) names.add(name);
        }
    }
    fs.writeFileSync(process.env.NOVA_PRIVATE_NAMES ?? shared, JSON.stringify({ names: [...names], prefixes: [...prefixes] }));
    console.log(`${names.size} names, ${prefixes.size} plug-in names`);
    process.exit(0);
}

if (!fs.existsSync(listPath)) stop('no name list; make one with --make-names');
const { names, prefixes } = JSON.parse(fs.readFileSync(listPath, 'utf8'));
if (!names?.length || !prefixes?.length) stop('the name list is empty');
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = list => new RegExp(`(?<!\\w)(?:${[...list].sort((a, b) => b.length - a.length).map(escape).join('|')})(?!\\w)`);
const NAME = words(names), PLUG_IN = words(prefixes);
// Where a number may come from the installed data...
const SOURCE = /\breal[- ](?:data|fights?|rooms?|systems?|hulls?|ships?|records?|runs?|bundles?|sheets?|s[yÿ]sts?|w[eë]aps?|o[uü]tfs?|fl[eë]ts?|data's)|\breal\s?\d+\b|\binstalled\b|\bplug-ins?\b|\bstock\b|\brdense\d*|\brwings\d*|\bNova_Data\b|--data real|\blocal data\b/i;
// ... and what counts as a number: a ratio of counts, a percentage, a factor, a unit, or two digits and more.
const NUMBER = /\d+\/\d+|\d[\d.,]*\s?(?:%|×|x\b|ms\b|µs\b|s\b|KiB|MiB|GiB|MB\b|GB\b)|\d{2,}/;
// Said outright, any digit counts ("the installed data has at most 6").
const OUTRIGHT = /\b(?:real|installed|stock|local)[- ]data\b|\bplug-ins? data\b/i;
const harmless = s => s.replace(/`[^`]*`/g, ' ').replace(/\bPORT=\d+/g, ' ').replace(/https?:\S+/g, ' ')
    .replace(/#\d+|0x[0-9a-f]+|\b\d{4}-\d\d-\d\d\b|\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b|[\w./-]+\.(?:ts|rs|mjs|md|json|sh)(?::[\d,-]+)?|\bnova:\d+|\b\w*[A-Za-z]\d+\b|[+-]?\bK ?= ?\d+/gi, ' ');

const reviewed = new Set(args.includes('--reviewed') ? args.slice(args.indexOf('--reviewed') + 1) : []);
const range = args[0] && !args[0].startsWith('--') ? [args[0]] : ['HEAD', '--not', '--remotes=forgejo'];
let commits;
try { commits = git('rev-list', '--reverse', ...range).split('\n').filter(Boolean); } catch { stop(`bad range ${range.join(' ')}`); }

/** The commit's message and added lines, as [file, line]. A merge: what no parent has. */
function* outgoing(commit) {
    for (const l of git('log', '-1', '--format=%B', commit).split('\n')) yield ['(message)', l];
    const merge = git('rev-list', '--parents', '-1', commit).trim().split(' ').length > 2;
    let file = '';
    for (const l of git('show', '--format=', '--no-color', '--no-ext-diff', '-U0', ...(merge ? ['--cc'] : []), commit).split('\n')) {
        if (l.startsWith('+++ ')) { file = l.slice(6); yield [file, null]; }
        else if (l.startsWith('@@')) yield [file, null];
        else if (merge ? /^\+\+/.test(l) : l.startsWith('+')) yield [file, l.slice(merge ? 2 : 1)];
    }
}

let hits = 0, lines = 0;
for (const commit of commits) {
    const short = commit.slice(0, 8);
    let n = 0, previous = '', table = false, rows = false;
    for (const [file, line] of outgoing(commit)) {
        if (line === null) { previous = ''; table = rows = false; continue; }
        lines++;
        const row = line.trimStart().startsWith('|');
        // A table whose heading names real data: each row under it.
        if (row && !rows) table = SOURCE.test(line) || /\breal\b/i.test(line);
        const heading = row && !rows;
        rows = row;
        const code = /\.(?:json|tsv)$/.test(file);
        const why = NAME.exec(line)?.[0] ? 'a name' : PLUG_IN.exec(line)?.[0] ? 'a plug-in name'
            : code ? null
                : row && table && !heading && NUMBER.test(harmless(line)) ? 'a table of real data'
                    : (SOURCE.test(line) && NUMBER.test(harmless(line)) || OUTRIGHT.test(line) && /(?<![\w.])\d/.test(harmless(line))) ? 'a number beside real data'
                        // Prose wraps: the source on the line above, the number on this one.
                        : !row && SOURCE.test(`${previous} ${line}`) && NUMBER.test(harmless(line)) ? 'a number after real data' : null;
        previous = line.replace(/^\s*(?:\/\/[/!]?|\*|#)\s?/, '');
        if (!why) continue;
        const id = `${short}:${++n}`;
        if (reviewed.has(id)) continue;
        hits++;
        console.log(`${id} ${file}: ${why}\n    ${line.trim().slice(0, 160)}`);
    }
}
console.log(hits ? `OUTGOING: ${hits} to read in ${commits.length} commits. Fix them before you push (amend what is not pushed yet)`
    : `OUTGOING OK: ${commits.length} commits, ${lines} lines`);
process.exit(hits ? 1 : 0);
