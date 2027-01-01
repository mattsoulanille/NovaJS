/**
 * ============================================================================
 * Page boot: where the game data comes from (docs/byo_data.md)
 * ============================================================================
 *
 * index.html loads this small bundle first. It registers the service
 * worker (the installable app shell, pwa/service_worker.ts), decides where
 * this page's game data comes from, and only then loads the game bundle
 * (browser_bundle.js), which fetches its data the same way either way:
 *
 *   the player's own folder  when one is mounted: the picked folder, or the
 *       one remembered from an earlier visit (one permission click, or none
 *       while another tab of the site has it). Served by this page's local
 *       data host through the service worker.
 *   the server's data        otherwise, exactly as before (hybrid: the
 *       server keeps working unchanged). The title then offers "Use your own
 *       EV Nova files".
 *
 * A server without data (NOVA_BYO_ONLY) or no server at all (the installed
 * app opened offline) needs a folder: the page asks for one before the
 * title. Offline, the page also runs its own relay (local_relay.ts).
 * Choosing a folder needs Chrome or Edge (the File System Access API); other
 * browsers are told so and keep the server's data.
 *
 * All of that only when the server offers it: the byo flag (common/
 * client_config.ts byoFor, docs/byo_data.md "The byo flag"), off on a
 * production server such as novajs.net. Off, index.html does not load
 * this bundle at all (the game bundle starts the page, as before the
 * feature); on a page with no config, this bundle's own default decides,
 * and off it registers no service worker, ignores a remembered folder
 * (without forgetting it), shows no title buttons, and loads the game
 * bundle at once on the server's data.
 *
 * Query switches (flag on): `?serverData` ignores the remembered folder for this
 * load; `?localRelay` plays with the in-page relay even when a server is
 * up; `?byoTestHook` installs `window.novaByoTest` (a headless test cannot
 * drive the native picker: it copies files into the origin-private file
 * system and mounts that directory, a real FileSystemDirectoryHandle).
 */
import { defaultByo, readClientConfig } from '../../common/client_config.js';
import { BUILD_VERSION } from '../../common/generated_build_version.js';
import { DirectoryLike, FolderLayoutError } from './folder_layout.js';
import {
    forgetFolder, loadSavedBase, loadSavedFolder, saveBase, saveFolder,
} from './folder_store.js';
import { LocalDataHost } from './local_data_host.js';
import { fingerprintScenario, listScenario, MountedFolder } from './mount.js';
import {
    needsBase, packFolderHint, Scenario, ScenarioLibrary, scanLibrary, scenarioLayout,
} from './scenario_library.js';
import { BYO_HOST_PARAM } from './sw_protocol.js';

type PermissionMode = { mode: 'read' | 'readwrite' };
interface PermissionedHandle extends FileSystemDirectoryHandle {
    queryPermission?(descriptor: PermissionMode): Promise<PermissionState>;
    requestPermission?(descriptor: PermissionMode): Promise<PermissionState>;
}
declare global {
    interface Window {
        showDirectoryPicker?(options?: { id?: string, mode?: 'read' | 'readwrite' }):
            Promise<FileSystemDirectoryHandle>;
        /** What boot decided, for the game bundle and the harness. */
        novaBoot?: NovaBootState;
        novaByoTest?: unknown;
    }
}

/** One file of a scenario's Pilots/ folder (never written). */
export interface OriginalPilotFile {
    readonly name: string;
    readonly size: number;
    read(): Promise<Uint8Array>;
}

/** The files of a scenario's Pilots/ folder, for import (read only). */
async function listOriginalPilots(scenario: Scenario): Promise<OriginalPilotFile[]> {
    const out: OriginalPilotFile[] = [];
    if (!scenario.pilots) {
        return out;
    }
    for await (const [, handle] of scenario.pilots.entries()) {
        if (handle.kind !== 'file' || handle.name.startsWith('.')) {
            continue;
        }
        const file = await handle.getFile();
        out.push({
            name: handle.name,
            size: file.size,
            read: async () => new Uint8Array(await file.arrayBuffer()),
        });
    }
    return out.sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1);
}

export interface NovaBootState {
    /** Whether the server offers the bring-your-own-files features. */
    readonly byo: boolean;
    /** No server: the game bundle runs its relay in the page. */
    readonly offline: boolean;
    /** The mounted folder, when the data is the player's own. */
    readonly local?: {
        /** The scenario's name: also its id for its pilots (pilot_registry.ts). */
        readonly name: string;
        readonly scenarioId: string;
        /**
         * The scenario's original pilot files (its Pilots/ folder), read
         * only: Open Pilot offers to import them (title/title_flow.ts).
         */
        readonly originalPilots: () => Promise<OriginalPilotFile[]>;
        /** The library it came from (a single game folder is one of one). */
        readonly library: {
            readonly name: string,
            readonly scenarios: readonly { id: string, detail: string }[],
        };
        readonly fingerprint: string;
        readonly host: LocalDataHost;
        readonly mount: MountedFolder;
        /** Appended to the simulation worker's URL (sw_protocol.ts). */
        readonly workerQuery: string;
    };
    readonly serverHasData: boolean;
    /** performance.now() marks of the boot's steps. */
    readonly timings: { [step: string]: number };
}

const params = new URLSearchParams(location.search);
/**
 * The server's byo flag, announced in the page (common/client_config.ts);
 * a page with none takes this bundle's default (defaultByo: off in a
 * production bundle).
 */
const byoEnabled = readClientConfig(document)?.byo ?? defaultByo();
const timings: { [step: string]: number } = { bootStart: performance.now() };
const DATA_CACHE_PREFIX = `novajs-data-${BUILD_VERSION}-`;

function mark(step: string) {
    timings[step] = performance.now();
}

// ── The overlay ────────────────────────────────────────────────────────
const OVERLAY_ID = 'nova-byo-overlay';

function overlay(): HTMLDivElement {
    let box = document.getElementById(OVERLAY_ID) as HTMLDivElement | null;
    if (!box) {
        box = document.createElement('div');
        box.id = OVERLAY_ID;
        box.style.cssText = [
            'position:fixed', 'inset:0', 'display:flex', 'align-items:center',
            'justify-content:center', 'background:#000', 'z-index:2147483640',
            'font:15px/1.5 "Helvetica Neue", Arial, sans-serif', 'color:#d8d8dc',
        ].join(';');
        document.body.appendChild(box);
    }
    return box;
}

function closeOverlay() {
    document.getElementById(OVERLAY_ID)?.remove();
}

interface OverlayButton {
    label: string;
    primary?: boolean;
    onClick: () => void;
}

function showPanel(title: string, lines: readonly string[],
    buttons: readonly OverlayButton[] = [], detail: readonly string[] = [],
    preformatted?: string) {
    const box = overlay();
    box.replaceChildren();
    const panel = document.createElement('div');
    panel.style.cssText = [
        'max-width:min(560px, calc(100vw - 32px))', 'padding:24px 28px',
        'background:#111318', 'border:1px solid #2f3440', 'border-radius:8px',
        'box-shadow:0 8px 40px rgba(0,0,0,0.6)',
    ].join(';');
    const heading = document.createElement('h1');
    heading.textContent = title;
    heading.style.cssText = 'margin:0 0 12px;font-size:20px;font-weight:600;color:#fff';
    panel.appendChild(heading);
    for (const line of lines) {
        const p = document.createElement('p');
        p.textContent = line;
        p.style.margin = '0 0 10px';
        panel.appendChild(p);
    }
    if (preformatted) {
        const pre = document.createElement('pre');
        pre.textContent = preformatted;
        pre.style.cssText = 'margin:0 0 12px;padding:10px 12px;background:#0b0d11;'
            + 'border:1px solid #2a2f3a;border-radius:5px;font:12px/1.45 Menlo, Consolas, monospace;'
            + 'color:#b9c0cc;overflow:auto';
        panel.appendChild(pre);
    }
    if (detail.length > 0) {
        const list = document.createElement('ul');
        list.style.cssText = 'margin:0 0 12px;padding-left:20px;max-height:180px;'
            + 'overflow:auto;font-size:13px;color:#a9adb8';
        for (const item of detail) {
            const li = document.createElement('li');
            li.textContent = item;
            list.appendChild(li);
        }
        panel.appendChild(list);
    }
    if (buttons.length > 0) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;margin-top:16px';
        for (const button of buttons) {
            const element = document.createElement('button');
            element.textContent = button.label;
            element.style.cssText = [
                'padding:8px 16px', 'border-radius:5px', 'font:inherit', 'cursor:pointer',
                button.primary
                    ? 'background:#2f6fd0;border:1px solid #3d7fe0;color:#fff'
                    : 'background:#1c2029;border:1px solid #3a404d;color:#d8d8dc',
            ].join(';');
            element.addEventListener('click', button.onClick);
            row.appendChild(element);
        }
        panel.appendChild(row);
    }
    box.appendChild(panel);
}

// ── Steps ──────────────────────────────────────────────────────────────
async function registerServiceWorker(): Promise<ServiceWorkerRegistration | undefined> {
    if (!('serviceWorker' in navigator)) {
        return undefined;
    }
    try {
        const registration = await navigator.serviceWorker.register('/service_worker.js');
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
            // First visit: the new worker claims this page (clients.claim).
            await new Promise<void>(resolve => {
                const timer = setTimeout(resolve, 5000);
                navigator.serviceWorker.addEventListener('controllerchange', () => {
                    clearTimeout(timer);
                    resolve();
                }, { once: true });
            });
        }
        return registration;
    } catch (e) {
        console.warn('No service worker (offline play and your own files need one):', e);
        return undefined;
    }
}

async function probeServer(): Promise<{ reachable: boolean, hasData: boolean }> {
    if (params.has('localRelay')) {
        return { reachable: false, hasData: false };
    }
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const response = await fetch('/serverInfo.json',
            { cache: 'no-store', signal: controller.signal });
        clearTimeout(timer);
        if (!response.ok) {
            // An older server: it has data.
            return { reachable: true, hasData: true };
        }
        const info = await response.json() as { hasData?: boolean };
        return { reachable: true, hasData: info.hasData !== false };
    } catch {
        return { reachable: false, hasData: false };
    }
}

const pickerSupported = typeof window.showDirectoryPicker === 'function';

/** Shows the "choose your folder" panel until a folder mounts. */
function chooseFolder(reason: string, allowServerData: boolean):
    Promise<FileSystemDirectoryHandle | undefined> {
    return new Promise(resolve => {
        testChoose = resolve;
        if (!pickerSupported) {
            showPanel('Your EV Nova files', [reason,
                'Choosing your own EV Nova folder needs Chrome or Microsoft Edge '
                + '(this browser cannot open a folder for a web page yet). '
                + 'Please open this page in Chrome or Edge.'],
                allowServerData ? [{
                    label: 'Play with the server\'s data', primary: true,
                    onClick: () => resolve(undefined),
                }] : []);
            return;
        }
        const buttons: OverlayButton[] = [{
            label: 'Choose your EV Nova folder…', primary: true,
            onClick: () => {
                window.showDirectoryPicker!({ id: 'nova-folder', mode: 'read' })
                    .then(resolve, e => {
                        if ((e as Error).name !== 'AbortError') {
                            console.warn('Folder picker failed:', e);
                        }
                    });
            },
        }];
        if (allowServerData) {
            buttons.push({ label: 'Play with the server\'s data', onClick: () => resolve(undefined) });
        }
        showPanel('Your EV Nova files', [reason,
            'Pick your EV Nova folder: the one that holds Nova Files (and '
            + 'Plug-ins, if you use any). To keep several scenarios, put each '
            + 'in a folder inside "Scenarios" beside the base game, and pick '
            + 'the folder that holds both:',
            ], buttons, [], RECOMMENDED_LAYOUT);
        const panel = document.querySelector(`#${OVERLAY_ID} > div`);
        for (const text of [
            'A scenario folder holds Plug-ins, its own Nova Files, or both; '
            + 'its pilots are kept apart from the others\'. Plug-ins must be '
            + 'Windows .rez files or Nova data files (.ndat): Mac resource-fork '
            + 'plug-ins can\'t be read by a browser.',
            'The files stay on this computer: they are read, never uploaded.']) {
            const p = document.createElement('p');
            p.textContent = text;
            p.style.margin = '0 0 10px';
            panel?.insertBefore(p, panel.lastElementChild);
        }
    });
}

/** The recommended library layout (scenario_library.ts, docs/byo_data.md). */
const RECOMMENDED_LAYOUT = [
    'EV Nova/              ← pick this folder',
    '├── Nova Files/       the base game',
    '├── Plug-ins/         (optional) its plug-ins',
    '├── Pilots/           (optional) original pilot files',
    '└── Scenarios/',
    '    ├── Acheron/      Plug-ins/ on the base game',
    '    └── EV Override/  its own Nova Files/ (a total conversion)',
].join('\n');

/** The test hook's way to answer chooseFolder (see the header). */
let testChoose: ((handle: FileSystemDirectoryHandle | undefined) => void) | undefined;

/** Where the last chosen scenario of a library is remembered (per browser). */
const SCENARIO_CHOICE_KEY = 'novajs:byo:scenario';

function rememberedScenario(): string | undefined {
    try {
        return localStorage.getItem(SCENARIO_CHOICE_KEY) ?? undefined;
    } catch {
        return undefined;
    }
}

function rememberScenario(id: string) {
    try {
        localStorage.setItem(SCENARIO_CHOICE_KEY, id);
    } catch {
        // Then the picker asks again next time.
    }
}

/** One line describing a scenario in the picker. */
function describeScenario(scenario: Scenario): string {
    const plugins = `${scenario.pluginCount} plug-in${scenario.pluginCount === 1 ? '' : 's'}`;
    const data = scenario.novaFilesPath ? `the Nova Files in ${scenario.novaFilesPath.split('/')[0]}`
        : scenario.ownNovaFiles ? 'its own Nova Files' : 'the base Nova Files';
    return `${plugins} · ${data}${scenario.hasNplay ? ' · .nplay' : ''}`;
}

/** The scenario picker: resolves the chosen scenario. */
/** What the player chose instead of a scenario (from a failure). */
type ScenarioEscape = { readonly action: 'changeFolder' | 'serverData' };

interface PickOptions {
    /** Why the previous choice failed: shown above the list. */
    readonly error?: string;
    /** Offer "Change folder…" (and, with server data, "Use the server's data"). */
    readonly escapes?: { readonly serverData: boolean };
}

function pickScenario(library: ScenarioLibrary, current?: string): Promise<Scenario>;
function pickScenario(library: ScenarioLibrary, current: string | undefined,
    options: PickOptions): Promise<Scenario | ScenarioEscape>;
function pickScenario(library: ScenarioLibrary, current?: string,
    options: PickOptions = {}): Promise<Scenario | ScenarioEscape> {
    return new Promise(resolve => {
        testPickScenario = id => {
            const found = library.scenarios.find(s => s.id === id);
            if (found) {
                resolve(found);
            }
            return Boolean(found);
        };
        testEscape = action => resolve({ action });
        const box = overlay();
        box.replaceChildren();
        const panel = document.createElement('div');
        panel.id = 'nova-byo-scenarios';
        panel.style.cssText = [
            'width:min(620px, calc(100vw - 32px))', 'max-height:calc(100vh - 64px)',
            'overflow:auto', 'padding:22px 26px', 'background:#111318',
            'border:1px solid #2f3440', 'border-radius:8px',
        ].join(';');
        const heading = document.createElement('h1');
        heading.textContent = `Choose a scenario — "${library.name}"`;
        heading.style.cssText = 'margin:0 0 6px;font-size:20px;font-weight:600;color:#fff';
        const intro = document.createElement('p');
        intro.textContent = 'Each scenario keeps its own pilots.';
        intro.style.margin = '0 0 14px';
        panel.append(heading);
        if (options.error) {
            const error = document.createElement('div');
            error.id = 'nova-byo-scenario-error';
            error.textContent = options.error;
            error.style.cssText = 'margin:0 0 12px;padding:10px 12px;border-radius:5px;'
                + 'background:#3a1414;border:1px solid #6b2a2a;color:#f0d8d8;white-space:pre-wrap';
            panel.append(error);
        }
        panel.append(intro);
        for (const scenario of library.scenarios) {
            const row = document.createElement('button');
            row.dataset.scenario = scenario.id;
            row.style.cssText = [
                'display:block', 'width:100%', 'text-align:left', 'margin:0 0 6px',
                'padding:9px 12px', 'border-radius:5px', 'font:inherit', 'cursor:pointer',
                scenario.id === current
                    ? 'background:#1f3b66;border:1px solid #3d7fe0;color:#fff'
                    : 'background:#1a1e26;border:1px solid #333a47;color:#d8d8dc',
            ].join(';');
            const name = document.createElement('div');
            name.textContent = scenario.id;
            name.style.fontWeight = '600';
            const detail = document.createElement('div');
            detail.textContent = describeScenario(scenario);
            detail.style.cssText = 'font-size:13px;color:#a9adb8';
            row.append(name, detail);
            row.addEventListener('click', () => resolve(scenario));
            panel.appendChild(row);
        }
        if (options.escapes) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;margin-top:12px';
            const add = (label: string, action: ScenarioEscape['action']) => {
                const button = document.createElement('button');
                button.textContent = label;
                button.style.cssText = 'padding:8px 16px;border-radius:5px;font:inherit;'
                    + 'cursor:pointer;background:#1c2029;border:1px solid #3a404d;color:#d8d8dc';
                button.addEventListener('click', () => resolve({ action }));
                row.appendChild(button);
            };
            add('Change folder…', 'changeFolder');
            if (options.escapes.serverData) {
                add('Use the server\'s data', 'serverData');
            }
            panel.appendChild(row);
        }
        box.appendChild(panel);
    });
}

/** The test hook's way to press the picker's escape buttons. */
let testEscape: ((action: ScenarioEscape['action']) => void) | undefined;

/** The library mounted this load (the title's scenario button). */
let libraryForTitle: ScenarioLibrary | undefined;

/** The test hook's way to answer pickScenario. */
let testPickScenario: ((id: string) => boolean) | undefined;

/** Asks for the base Nova Files once (a plug-in-only scenario outside it). */
async function askForBase(message: string): Promise<DirectoryLike | undefined> {
    const handle = await new Promise<FileSystemDirectoryHandle | undefined>(resolve => {
        testChoose = resolve;
        showPanel('Where is the base game?', [message], pickerSupported ? [{
            label: 'Choose the Nova Files folder…', primary: true,
            onClick: () => {
                window.showDirectoryPicker!({ id: 'nova-base', mode: 'read' })
                    .then(resolve, () => undefined);
            },
        }, { label: 'Back', onClick: () => resolve(undefined) }] : []);
    });
    if (handle) {
        await saveBase(handle);
    }
    return handle as unknown as DirectoryLike | undefined;
}

interface MountResult {
    readonly mount: MountedFolder;
    readonly library: ScenarioLibrary;
    readonly scenario: Scenario;
    readonly host: LocalDataHost;
}

function describeError(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

/**
 * Mounts a scenario of the picked folder and gets its data ready — and
 * NEVER strands the player (Matthew, 2026-12-01: "I need a way to swap
 * scenarios if this happens"). A scenario that fails, for any reason (a
 * file the loader refuses, a parse failure, no base Nova Files), sends the
 * player back to the scenario picker with the error shown, and the picker
 * offers "Change folder…" and "Use the server's data" too. A remembered
 * scenario that fails on page load lands there as well, never in a loop.
 * Resolves undefined for "use the server's data".
 */
async function mountWithUi(handle: FileSystemDirectoryHandle, allowServerData: boolean,
    registration: ServiceWorkerRegistration): Promise<MountResult | undefined> {
    let current: FileSystemDirectoryHandle | undefined = handle;
    let error: string | undefined;
    let failedScenario: string | undefined;
    while (current) {
        showPanel('Reading your EV Nova folder…', [`"${current.name}"`]);
        let library: ScenarioLibrary;
        try {
            // lib.dom here lacks the handle's async iteration (dom.asynciterable).
            library = await scanLibrary(current as unknown as DirectoryLike);
            await saveFolder(current);
        } catch (e) {
            const message = e instanceof FolderLayoutError ? e.message
                : `Could not read "${current.name}": ${describeError(e)}`;
            console.warn(message, e);
            current = await chooseFolder(message, allowServerData);
            continue;
        }
        const remembered = rememberedScenario();
        let choice: Scenario | ScenarioEscape | undefined;
        if (error !== undefined) {
            choice = await pickScenario(library, failedScenario,
                { error, escapes: { serverData: allowServerData } });
        } else if (library.scenarios.length === 1) {
            choice = library.scenarios[0];
        } else if (!params.has('chooseScenario')) {
            choice = library.scenarios.find(s => s.id === remembered);
        }
        choice ??= await pickScenario(library, remembered,
            { escapes: { serverData: allowServerData } });
        if ('action' in choice) {
            if (choice.action === 'serverData') {
                return undefined;
            }
            error = undefined;
            current = await chooseFolder('Pick another EV Nova folder.', allowServerData);
            continue;
        }
        const scenario = choice;
        rememberScenario(scenario.id);
        let host: LocalDataHost | undefined;
        let listedPaths: string[] = [];
        try {
            let base: DirectoryLike | undefined;
            if (needsBase(scenario) && !library.base) {
                base = await loadSavedBase() as unknown as DirectoryLike | undefined;
                const permitted = await (base as unknown as PermissionedHandle | undefined)
                    ?.queryPermission?.({ mode: 'read' }).catch(() => 'prompt');
                if (base && permitted !== undefined && permitted !== 'granted') {
                    base = undefined;
                }
                base ??= await askForBase(`"${scenario.id}" has plug-ins but no Nova Files `
                    + 'this browser can reach (a link to a folder outside the one you '
                    + 'picked is not followed). Pick the base game\'s Nova Files folder '
                    + 'once; it is remembered for every scenario that needs it.');
            }
            showPanel('Reading your EV Nova folder…', [`"${scenario.id}"`]);
            const listed = await listScenario(scenario.id,
                scenarioLayout(library, scenario, base));
            mark('listed');
            listedPaths = listed.entries.map(e => e.path);
            host = new LocalDataHost(listed.source, listed.subPaths);
            if (listed.uncachedFiles > 0) {
                // Cold: files to read for the fingerprint, so the parse is
                // needed too. Start it now; both read the folder at once.
                void host.ensureLoaded().catch(() => undefined);
            }
            const mount = await fingerprintScenario(listed);
            mark('mounted');
            host.fingerprint = mount.fingerprint;
            host.cacheKey = mount.cacheKey;
            await host.attach(registration);
            mark('hostAttached');
            const warm = await caches.has(DATA_CACHE_PREFIX + mount.cacheKey);
            if (!warm) {
                showPanel('Reading your EV Nova folder…', [
                    `Parsing "${mount.name}" (${mount.entries.length} files). `
                    + 'The next start will be faster.']);
                await host.ensureLoaded();
                mark('parsed');
            } else {
                // Warm: the service worker answers from its cache; parse in
                // the background so a later miss is quick.
                setTimeout(() => void host?.ensureLoaded().catch(() => undefined), 5000);
            }
            return { mount, library, scenario, host };
        } catch (e) {
            host?.dispose();
            console.warn(`Scenario "${scenario.id}" failed to load:`, e);
            failedScenario = scenario.id;
            const hint = packFolderHint(scenario.id, listedPaths, describeError(e));
            error = `"${scenario.id}" could not be loaded: ${describeError(e)}\n`
                + (hint ? hint + '\n' : '')
                + 'Choose another scenario, or another folder.';
        }
    }
    return undefined;
}

/** A remembered folder: re-read it, after a permission click if needed. */
async function reopenSaved(saved: PermissionedHandle, allowServerData: boolean):
    Promise<FileSystemDirectoryHandle | undefined> {
    const state = await saved.queryPermission?.({ mode: 'read' }).catch(() => 'prompt' as const)
        ?? 'granted';
    if (state === 'granted') {
        return saved;
    }
    return new Promise(resolve => {
        testChoose = resolve;
        const buttons: OverlayButton[] = [{
            label: `Continue with "${saved.name}"`, primary: true,
            onClick: () => {
                saved.requestPermission!({ mode: 'read' }).then(result => {
                    if (result === 'granted') {
                        resolve(saved);
                    }
                }, e => console.warn('Permission request failed:', e));
            },
        }, {
            label: 'Choose another folder…',
            onClick: () => {
                window.showDirectoryPicker!({ id: 'nova-folder', mode: 'read' })
                    .then(resolve, () => undefined);
            },
        }];
        if (allowServerData) {
            buttons.push({
                label: 'Play with the server\'s data',
                onClick: () => resolve(undefined),
            });
        }
        showPanel('Your EV Nova files', [
            `Last time you played with your own folder, "${saved.name}". `
            + 'The browser asks again before a page may read it.'], buttons);
    });
}

function injectGameBundle() {
    const script = document.createElement('script');
    script.src = '/browser_bundle.js';
    document.body.appendChild(script);
    mark('gameBundleInjected');
}

/**
 * The title's corner buttons, shown only on the title screen: on the
 * server's data, "Use your own EV Nova files…"; on the player's own folder,
 * "Change EV Nova folder…" and (when the server has data) "Use the
 * server's data". Each remembers the choice and reloads.
 */
function installTitleLinks(local: NovaBootState['local'], serverHasData: boolean) {
    const buttons: HTMLButtonElement[] = [];
    const add = (label: string, onClick: () => void) => {
        const button = document.createElement('button');
        button.textContent = label;
        button.style.cssText = [
            'padding:6px 12px', 'background:rgba(20,22,28,0.85)', 'color:#c8ccd6',
            'border:1px solid #3a404d', 'border-radius:5px',
            'font:13px "Helvetica Neue", Arial, sans-serif', 'cursor:pointer',
        ].join(';');
        button.addEventListener('click', onClick);
        buttons.push(button);
    };
    const pick = () => {
        window.showDirectoryPicker!({ id: 'nova-folder', mode: 'read' }).then(async handle => {
            await saveFolder(handle);
            location.reload();
        }, e => {
            if ((e as Error).name !== 'AbortError') {
                console.warn('Folder picker failed:', e);
            }
        });
    };
    if (pickerSupported) {
        add(local ? `Change EV Nova folder ("${local.library.name}")…` : 'Use your own EV Nova files…', pick);
    }
    if (local && libraryForTitle && libraryForTitle.scenarios.length > 1) {
        const library = libraryForTitle;
        add(`Scenario: ${local.scenarioId} — change…`, () => {
            void pickScenario(library, local.scenarioId).then(chosen => {
                rememberScenario(chosen.id);
                location.reload();
            });
        });
    }
    if (local && serverHasData) {
        add('Use the server\'s data', () => {
            void forgetFolder().then(() => location.reload());
        });
    }
    if (buttons.length === 0) {
        return;
    }
    const bar = document.createElement('div');
    bar.id = 'nova-byo-title-links';
    bar.style.cssText = [
        'position:fixed', 'right:12px', 'bottom:12px', 'z-index:2147483600',
        'display:none', 'gap:8px',
    ].join(';');
    bar.append(...buttons);
    document.body.appendChild(bar);
    const state = () => (window as unknown as { novaClientState?: () => { kind: string } })
        .novaClientState?.()?.kind;
    setInterval(() => {
        bar.style.display = state() === 'title' ? 'flex' : 'none';
    }, 500);
}

function installTestHook() {
    window.novaByoTest = {
        /**
         * Copies `files` ({path under the folder, url to fetch it from})
         * into the origin-private file system folder `name`, and answers
         * the waiting folder prompt with that directory, exactly as if the
         * player had picked it. Resolves when the copy is handed over.
         */
        async provideFolder(name: string, files: { path: string, url: string }[]) {
            const root = await navigator.storage.getDirectory();
            await root.removeEntry(name, { recursive: true }).catch(() => undefined);
            const folder = await root.getDirectoryHandle(name, { create: true });
            for (const file of files) {
                const parts = file.path.split('/');
                let dir = folder;
                for (const part of parts.slice(0, -1)) {
                    dir = await dir.getDirectoryHandle(part, { create: true });
                }
                const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
                const response = await fetch(file.url);
                if (!response.ok || !response.body) {
                    throw new Error(`${file.url}: HTTP ${response.status}`);
                }
                const writable = await handle.createWritable();
                await response.body.pipeTo(writable);
            }
            if (!testChoose) {
                throw new Error('No folder prompt is waiting');
            }
            testChoose(folder);
            return true;
        },
        /** Answers a waiting prompt with an OPFS folder made earlier. */
        async chooseExisting(name: string) {
            const root = await navigator.storage.getDirectory();
            const folder = await root.getDirectoryHandle(name);
            if (!testChoose) {
                throw new Error('No folder prompt is waiting');
            }
            testChoose(folder);
            return true;
        },
        waiting: () => testChoose !== undefined,
        /** Answers the scenario picker; false if it lists no such scenario. */
        pickScenario: (id: string) => testPickScenario?.(id) ?? false,
        pickingScenario: () => document.getElementById('nova-byo-scenarios') !== null,
        /** The picker's error banner, if it shows one. */
        scenarioError: () => document.getElementById('nova-byo-scenario-error')?.textContent ?? null,
        /** Presses the picker's "Change folder…" / "Use the server's data". */
        escapePicker: (action: 'changeFolder' | 'serverData') => testEscape?.(action),
        forgetFolder,
    };
}

/**
 * The flag is off: the server's data, exactly as before the feature. (A
 * server that says so in its page starts the game bundle directly,
 * index.html; this is a page with no config and a production bundle. The
 * game bundle unregisters any service worker either way, browser.ts.)
 */
function bootWithoutByo() {
    window.novaBoot = { byo: false, offline: false, serverHasData: true, timings };
    injectGameBundle();
}

async function boot() {
    if (!byoEnabled) {
        bootWithoutByo();
        return;
    }
    if (params.has('byoTestHook')) {
        installTestHook();
    }
    const registration = await registerServiceWorker();
    mark('serviceWorkerReady');
    const server = await probeServer();
    mark('serverProbed');
    const allowServerData = server.reachable && server.hasData;
    let handle: FileSystemDirectoryHandle | undefined;
    if (registration && !params.has('serverData')) {
        const saved = await loadSavedFolder() as PermissionedHandle | undefined;
        if (saved) {
            handle = await reopenSaved(saved, allowServerData);
        } else if (!allowServerData) {
            handle = await chooseFolder(server.reachable
                ? 'This server doesn\'t provide the game\'s data files: you bring your own.'
                : 'You\'re offline, so the game plays from your own files.', false);
        } else if (params.has('byoTestHook') && params.has('choose')) {
            handle = await chooseFolder('Test: choose a folder.', true);
        }
    } else if (!registration && !allowServerData) {
        showPanel('Your EV Nova files', [
            'This page needs a service worker to read your own files, and this '
            + 'browser did not start one. Please use Chrome or Microsoft Edge.']);
        return;
    }
    mark('folderChosen');

    let local: NovaBootState['local'];
    if (handle) {
        const mounted = await mountWithUi(handle, allowServerData, registration!);
        if (mounted) {
            const { mount, library, scenario, host } = mounted;
            libraryForTitle = library;
            local = {
                name: mount.name,
                scenarioId: mount.name,
                originalPilots: () => listOriginalPilots(scenario),
                library: {
                    name: library.name,
                    scenarios: library.scenarios.map(s => ({ id: s.id, detail: describeScenario(s) })),
                },
                fingerprint: mount.fingerprint.fingerprint,
                host, mount,
                workerQuery: host.clientId
                    ? `?${BYO_HOST_PARAM}=${encodeURIComponent(host.clientId)}` : '',
            };
            const warnings = [...mount.notes];
            if (mount.unsupported.length > 0) {
                warnings.push(`${mount.unsupported.length} plug-in file(s) are Mac `
                    + 'resource-fork files, which a browser cannot read; they are '
                    + 'skipped. Use their Windows .rez versions.');
            }
            if (mount.skipped.length > 0) {
                // Not plug-ins (readmes, pictures, archives): no warning.
                console.info(`Scenario "${mount.name}": not loaded (not game data): `
                    + mount.skipped.join(', '));
            }
            if (warnings.length > 0) {
                console.warn(warnings.join('\n') + '\n' + mount.unsupported.join('\n'));
                await new Promise<void>(resolve => {
                    showPanel('Your EV Nova folder', warnings, [{
                        label: 'Play', primary: true, onClick: () => resolve(),
                    }], mount.unsupported);
                });
            }
        }
    }
    window.novaBoot = {
        byo: true,
        offline: !server.reachable,
        serverHasData: server.hasData,
        ...(local ? { local } : {}),
        timings,
    };
    if (!local && !server.hasData) {
        showPanel('Your EV Nova files', [
            'There is no game data to play with: this server has none, and no '
            + 'folder of your own is open. Reload to choose one.']);
        return;
    }
    closeOverlay();
    installTitleLinks(local, server.reachable && server.hasData);
    injectGameBundle();
}

void boot().catch(e => {
    console.error('Boot failed:', e);
    // Never a dead end: a way back to the server's data, or another folder.
    showPanel('Something went wrong', [String(e instanceof Error ? e.message : e)], [{
        label: 'Choose another folder…', primary: true,
        onClick: () => {
            void forgetFolder().then(() => {
                location.href = location.pathname + '?choose';
            });
        },
    }, {
        label: 'Use the server\'s data',
        onClick: () => {
            location.href = location.pathname + '?serverData';
        },
    }]);
});
