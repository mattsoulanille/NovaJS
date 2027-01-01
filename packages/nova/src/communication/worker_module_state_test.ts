import 'jasmine';
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * What the modules of the simulation worker hold on to. On the Rust engine one
 * worker plays system after system (client/kept_worker.ts), so that whatever a
 * module keeps in a variable of its own is still there in the next one, where
 * a new worker would begin without it.
 *
 * Each such variable is in this list with why that does no harm. This spec
 * fails when a new one comes, or one goes: look at it and say what it is.
 * If it is none of these, SimulationWorker.leaveSystem has to reset it.
 * (scripts/kept_worker_check.mjs plays it: two hundred systems against new
 * workers.)
 */
const KNOWN: Record<string, Record<string, string>> = {
    /** Never written once the modules are loaded. */
    fixed: {
        'communication/simulation_bridge_events': 'eventRegistrationsByEvent eventRegistrationsByName',
        'nova_plugin/core/collisions_plugin': 'CIRCLE_POINTS',
        'nova_plugin/missions/mission_ship_spawn': 'MISSION_ALREADY_HERE_DISTANCE',
        'nova_plugin/missions/mission_text': 'TAG_PATTERN',
        'nova_plugin/npc/inertialess_steering': 'STILL',
        'nova_plugin/player/mission_ship_component': 'MISSION_JUMP_IN_DELAY_MS',
        'nova_plugin/player/player_names': 'STRIPPED',
        'nova_plugin/ship/boarding_component': 'CAPTURE_ODDS_BY_CREW_RATIO',
        'nova_plugin/spawn/spawn_bits': 'NO_SPAWN_BITS',
        'nova_plugin/travel/arrival_brake': 'HYPERSPACE_ARRIVAL_DISTANCE',
    },
    /** A cache whose answers are the same in every system: it goes by all that
     * they depend on. Where that is an id alone, the id is one of the program's,
     * a component's or a codec's. (What the game data have under an id is
     * kept with the SimulationGameData, of which each system has its own.) */
    same: {
        'communication/avro_fingerprint': 'table',
        'communication/simulation_frame': 'ordinaryPlainProtos',
        'communication/wire_schemas': 'live liveHeaderLayout',
        'communication/wire_snapshot_components': 'registrySerializer',
        'nova_ecs/bin_set': 'BinSetC',
        'nova_ecs/plugins/movement_plugin': 'cachedPowFn pow12Cache',
        'nova_ecs/plugins/snapshot_plugin': 'ordinaryClassProtos',
        'nova_ecs/provide': 'ChangeEvents',
        'nova_plugin/spawn/spawn_bits': 'parsed',
        'resource_fork/parse': 'macRomanByChar',
    },
    /** Kept with an object of the system's own, its world, its game data or
     * something in them, and gone with that. */
    with: {
        'communication/typescript_core': 'taken',
        'nova_ecs/plugins/snapshot_plugin': 'warnedQueuedEventWorlds',
        'nova_ecs/plugins/world_hash': 'serializerHashIndices',
        'nova_ecs/query_cache': 'revisions',
        'nova_plugin/combat/fire_weapon_plugin': 'pointDefenseIndices',
        'nova_plugin/combat/projectile_plugin': 'proximityFuseIndices',
        'nova_plugin/core/collisions_plugin': 'spriteSheetHullTemplates',
        'nova_plugin/core/engine_limits': 'liveComponentCounters',
        'nova_plugin/core/game_data_ref': 'animationIndex',
        'nova_plugin/make_system': 'simulationSerializers',
        'nova_plugin/missions/mission_stellar': 'systemIndexes',
        'nova_plugin/npc/npc_formation_system': 'formationGroupCaches',
        'nova_plugin/npc/npc_sides': 'kept',
        'title/pilot_registry': 'unsavedByStore',
    },
    /** Written anew before it is read, each time. */
    scratch: {
        'communication/avro_binary': 'opaqueScratch',
        'nova_ecs/deterministic_math': 'BITS',
        'nova_ecs/plugins/movement_plugin': 'scratchClampedTime scratchLeadTime',
        'nova_ecs/plugins/snapshot_plugin': 'reusableSeen reusableSeenInUse restoreUuidScratch restoreAddedScratch',
        'nova_ecs/plugins/world_hash': 'F64_BUF U32_BUF KEY_SCRATCH',
        'nova_plugin/combat/jamming_plugin': 'decoyGrid decoyNearScratch fewDecoys decoyCap decoyX decoyY',
        'nova_plugin/combat/projectile_plugin': 'fuseShot fuseBest',
        'nova_plugin/core/collisions_plugin': [
            'solidGrid pdOnlyGrid pdShipIndices candidateScratch hbCapacity hbHull hbUuid hbVuln hbVictim hbMinX hbMinY',
            'hbMaxX hbMaxY hbPosX hbPosY hbDx hbDy hbRadius hbMask hbStamp hbQueryStamp beamAxes',
        ].join(' '),
    },
    /** SimulationWorker.leaveSystem resets it. */
    reset: {
        'client/gamedata/simulation_game_data': 'preloadDataCache controlBitNamespacesCache',
        'common/log_throttle': 'lastWarned',
        'communication/simulation_bridge_browser_worker_entry': 'workerLogs',
        'nova_plugin/ncb/rank_logic': 'recentlyActivated',
    },
    /** The page's: in a worker nobody sets it. */
    page: {
        'client/client_storage': 'installed',
        'client/pilot_store': 'current',
        'enhancements': 'source cache overrides listeners',
        'nova_plugin/pilot/save_game': 'activeSaveKey',
        'nova_plugin/player/discovery_store': 'clientStore',
        'title/pilot_registry': 'scenarioId',
    },
    /** What was warned of already, and is not again. Nothing else asks. */
    logged: {
        'nova_plugin/missions/nebula_explored_record': 'warnedBadStrings',
        'nova_plugin/ncb/ncb': 'warnedMissingHooks',
        'nova_plugin/player/discovery': 'warnedUnknownSystems',
    },
};

/** Those that make a definition which does not change: a codec, a system, a
 * plugin, a symbol. */
const DEFINES = /^(t|ioTs|io)\.\w+$|^(Provide(Arg|FromCache)?|Optional|Symbol|domainPlugin|map|set|openEnum|latestVersion|rechargeSystem|shipStatSystem|socketMessageType|communicatorMessageType|roomMessageType|Object\.(freeze|keys)|Math\.sqrt|JSON\.stringify|DOMAINS\.map|SIMULATION_RESOURCES\.map)$/;
const DEFINED = new Set(['System', 'Component', 'Resource', 'EcsEvent', 'Query', 'Error', 'RegExp', 'TextEncoder', 'TextDecoder', 't.Type']);
/** Statements of a module that run as it is loaded, and then no more. */
const AT_LOAD = /^(registerSimulationBridgeEvent|enablePatches|enableMapSet|setAutoFreeze)\(|^(Vector|Angle)\.prototype\[immerable\] = true|^\(function \((\w+)\) \{\s*\3\[|^for \(const level of \['log', 'warn', 'error'\]|^Comlink\.expose\(new SimulationWorker\(\)\)/;
const CHANGES = /^(set|add|delete|clear|push|pop|shift|unshift|splice|sort|fill|next|reverse|copyWithin)$/;
/** Of others, whose insides are not looked at here: none of them was found to
 * keep anything of a system (caches by type, pools, counters of ids). */
const PACKAGES = `
    @pixi/accessibility @pixi/app @pixi/assets @pixi/color @pixi/colord @pixi/compressed-textures @pixi/constants @pixi/core @pixi/display
    @pixi/events @pixi/extensions @pixi/extract @pixi/filter-alpha @pixi/filter-blur @pixi/filter-color-matrix
    @pixi/filter-displacement @pixi/filter-fxaa @pixi/filter-noise @pixi/graphics @pixi/math @pixi/mesh
    @pixi/mesh-extras @pixi/mixin-cache-as-bitmap @pixi/mixin-get-child-by-name @pixi/mixin-get-global-position
    @pixi/particle-container @pixi/prepare @pixi/runner @pixi/settings @pixi/sprite @pixi/sprite-animated
    @pixi/sprite-tiling @pixi/spritesheet @pixi/text @pixi/text-bitmap @pixi/text-html @pixi/ticker @pixi/utils
    call-bind-apply-helpers call-bound comlink dunder-proto earcut es-define-property es-errors es-object-atoms
    eventemitter3 fp-ts function-bind get-intrinsic get-proto gopd has-symbols hasown immer io-ts ismobilejs
    math-intrinsics object-inspect pixi.js punycode qs rxjs sat side-channel side-channel-list side-channel-map
    side-channel-weakmap tslib url url-join uuid`.trim().split(/\s+/);

const nova = path.resolve(import.meta.dirname, '../../..');

function plain(e: ts.Expression | undefined): ts.Expression | undefined {
    while (e && (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)
        || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e))) {
        e = e.expression;
    }
    return e;
}

/** The name at the root of `a.b[c]`. */
function rootOf(e: ts.Expression): string | undefined {
    for (;;) {
        const inner = plain(e)!;
        if (ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner)) {
            e = inner.expression;
        } else {
            return ts.isIdentifier(inner) ? inner.text : undefined;
        }
    }
}

/** The names of which something changes in `source`, or may by another name. */
function changedIn(source: ts.SourceFile, changed: Set<string | undefined>) {
    const visit = (node: ts.Node) => {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
            && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && !ts.isIdentifier(node.left)) {
            changed.add(rootOf(node.left));
        } else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
            changed.add(rootOf(node.operand));
        } else if (ts.isDeleteExpression(node)) {
            changed.add(rootOf(node.expression));
        } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && CHANGES.test(node.expression.name.text)) {
            changed.add(rootOf(node.expression.expression));
        } else if (ts.isVariableDeclaration(node) && node.initializer && !ts.isSourceFile(node.parent.parent.parent)) {
            // (`const shot = SHOT;` in a function.)
            const other = plain(node.initializer)!;
            if (ts.isIdentifier(other)) {
                changed.add(other.text);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
}

/** Whether a module's variable can hold anything that a system put there. */
function mayHold(name: string, constant: boolean, value: ts.Expression | undefined, changed: ReadonlySet<string | undefined>): boolean {
    const made = plain(value);
    if (!constant) {
        return true;
    }
    if (made && ts.isNewExpression(made)) {
        const what = made.expression.getText();
        return !DEFINED.has(what) && !(/^(Map|Set)$/.test(what) && made.arguments?.length && !changed.has(name));
    }
    if (made && (ts.isObjectLiteralExpression(made) || ts.isArrayLiteralExpression(made))) {
        return changed.has(name);
    }
    if (made && ts.isCallExpression(made)) {
        return !DEFINES.test(made.expression.getText());
    }
    return made !== undefined && ts.isRegularExpressionLiteral(made) && /[gy][a-z]*$/.test(made.text);
}

/** What the modules hold, and the statements of theirs that are none of the
 * usual ones. */
function scan(sources: { of: string, source: ts.SourceFile }[]) {
    const changed = new Set<string | undefined>();
    sources.forEach(({ source }) => changedIn(source, changed));
    const held: string[] = [], statements: string[] = [];
    for (const { of, source } of sources) {
        for (const statement of source.statements) {
            if (ts.isVariableStatement(statement)) {
                const { declarationList } = statement;
                for (const { name, initializer } of declarationList.declarations) {
                    // (What an enum is compiled to.)
                    const isEnum = !initializer && source.text.includes(`(function (${name.getText()}) {`);
                    if (!isEnum && mayHold(name.getText(), (declarationList.flags & ts.NodeFlags.Const) !== 0, initializer, changed)) {
                        held.push(`${of} ${name.getText()}`);
                    }
                }
            } else if (ts.isClassDeclaration(statement)) {
                for (const member of statement.members) {
                    if (ts.isPropertyDeclaration(member) && ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static
                        && !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Readonly)) {
                        held.push(`${of} ${statement.name?.text}.${member.name.getText()}`);
                    }
                }
            } else if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement) && !ts.isFunctionDeclaration(statement)
                && !ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement) && !ts.isEnumDeclaration(statement)
                && !ts.isExportAssignment(statement) && !ts.isModuleDeclaration(statement) && !ts.isEmptyStatement(statement) && !AT_LOAD.test(statement.getText())) {
                statements.push(`${of}: ${statement.getText().slice(0, 80)}`);
            }
        }
    }
    return { held, statements };
}

describe('what the modules of the simulation worker keep', () => {
    let held: string[], packages: string[], statements: string[];

    beforeAll(async () => {
        const { metafile } = await esbuild.build({
            entryPoints: [path.join(nova, 'src/communication/simulation_bridge_browser_worker_entry.ts')],
            absWorkingDir: nova, bundle: true, write: false, metafile: true, platform: 'browser', format: 'esm', logLevel: 'error',
            // (Two constants that a build writes: they need not be there.)
            plugins: [{ name: 'generated', setup(build) {
                build.onResolve({ filter: /\/generated_build_version\.js$/ }, ({ path }) => ({ path, external: true }));
            } }],
        });
        const inputs = Object.keys(Object.values(metafile.outputs)[0]!.inputs);
        packages = [...new Set(inputs.map(file => /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1]).filter(name => name !== undefined))].sort();
        const sources = inputs.filter(file => !file.includes('node_modules')).map(file => ({
            of: file.replace(/^(\.\.\/|src\/)+/, '').replace('/dist/', '/').replace(/\.[jt]s$/, ''),
            source: ts.createSourceFile(file, fs.readFileSync(path.resolve(nova, file), 'utf8'), ts.ScriptTarget.ESNext, true),
        }));
        ({ held, statements } = scan(sources));
    }, 60_000);

    it('is found, however it is written', () => {
        const source = ts.createSourceFile('made_up.ts', `
            const cache = new Map<string, number>(), seen = makeCache(), all: string[] = [];
            let last: World | undefined;
            export class Ids { static next = 0; static readonly FIRST = 1; }
            const totals = { ships: 0 }, NAMES = ['a'], LIMITS = { most: 3 }, ShipC = new Component('Ship'), WORD = /a/, EACH = /a/g;
            function add(name: string) { all.push(name); totals.ships++; return LIMITS.most; }
            globalThis.count = 0;
        `, ts.ScriptTarget.ESNext, true);
        const found = scan([{ of: 'made_up', source }]);
        expect(found.held.map(name => name.replace('made_up ', '')).sort())
            .toEqual(['EACH', 'Ids.next', 'all', 'cache', 'last', 'seen', 'totals']);
        expect(found.statements).toEqual(['made_up: globalThis.count = 0;']);
    });

    it('is all in the list', () => {
        const known = Object.values(KNOWN).flatMap(modules => Object.entries(modules)
            .flatMap(([of, names]) => names.split(' ').map(name => `${of} ${name}`)));
        expect(held.filter(name => !known.includes(name))).withContext('new: look at each, and say what it is').toEqual([]);
        expect(known.filter(name => !held.includes(name))).withContext('no more there').toEqual([]);
        expect(new Set(known).size).toBe(known.length);
    });

    it('comes from no other place: no statement of a module does anything else, and there is no new package', () => {
        expect(statements).toEqual([]);
        expect(packages).toEqual(PACKAGES);
    });
});
