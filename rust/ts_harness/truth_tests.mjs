#!/usr/bin/env node
// Every place of the TS simulation that asks a text or a number whether it is "there" (`if (x)`, `!x`, `x ?`, `x ||`, `x &&`, filter(Boolean)): '' and 0 count as not there.
// Rust has an Option in most of these places, for which '' and 0 are there. By the checker's types, so none is overlooked; what each is worth is in NO_PANIC.md.
//   node ts_harness/truth_tests.mjs [--all]      (--all: the display's, the tests' and the scripts' files too)
import './own_checkout.mjs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(import.meta.dirname, '../../packages'), found = [];
for (const pkg of ['nova', 'nova_ecs']) {
    const file = path.join(ROOT, pkg, 'tsconfig.json'), { options, fileNames } = ts.parseJsonConfigFileContent(ts.readConfigFile(file, ts.sys.readFile).config, ts.sys, path.dirname(file));
    const program = ts.createProgram(fileNames, options), types = program.getTypeChecker();
    for (const source of program.getSourceFiles()) {
        const name = path.relative(ROOT, source.fileName);
        if (!name.startsWith(`${pkg}/src/`) || source.isDeclarationFile || !process.argv.includes('--all') && !(/^nova_ecs\/|\/nova_plugin\/|\/common\/|\/util\//.test(name) && !/_test\.tsx?$|test_/.test(name))) continue;
        const said = new Set();
        const ask = e => {
            while (ts.isParenthesizedExpression(e)) e = e.expression;
            if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return ask(e.operand);
            if (ts.isBinaryExpression(e) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) { ask(e.left); return ask(e.right); }
            const t = types.getTypeAtLocation(e), of = (t.isUnion() ? t.types : [t]).map(t => t.flags & ts.TypeFlags.StringLike ? 'text' : t.flags & ts.TypeFlags.NumberLike ? 'number' : t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter) ? 'any' : '').filter(Boolean);
            // (A union of texts that has no '' is always there.)
            const parts = t.isUnion() ? t.types : [t];
            if (!of.length || parts.every(p => !(p.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) || p.isLiteral?.() && Boolean(p.value))) return;
            const { line } = source.getLineAndCharacterOfPosition(e.getStart());
            if (said.has(e.pos)) return;
            said.add(e.pos);
            found.push(`${name}:${line + 1}\t${[...new Set(of)].join('|')}\t${e.getText().replace(/\s+/g, ' ')}\t${source.text.split('\n')[line].trim()}`);
        };
        const visit = n => {
            if (ts.isIfStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) ask(n.expression);
            else if (ts.isForStatement(n) && n.condition) ask(n.condition);
            else if (ts.isConditionalExpression(n)) ask(n.condition);
            else if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) ask(n.operand);
            else if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken].includes(n.operatorToken.kind)) ask(n.left);
            else if (ts.isCallExpression(n) && n.expression.getText() === 'Boolean' && n.arguments[0]) ask(n.arguments[0]);
            else if (ts.isCallExpression(n) && n.arguments[0]?.getText() === 'Boolean') found.push(`${name}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}\tfilter(Boolean)\t${n.getText().slice(0, 120).replace(/\s+/g, ' ')}\t`);
            ts.forEachChild(n, visit);
        };
        visit(source);
    }
}
console.log(found.sort().join('\n'));
console.error(`${found.length} places`);
