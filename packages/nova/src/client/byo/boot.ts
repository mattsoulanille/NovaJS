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
 * Query switches: `?serverData` ignores the remembered folder for this
 * load; `?localRelay` plays with the in-page relay even when a server is
 * up; `?byoTestHook` installs `window.novaByoTest` (a headless test cannot
 * drive the native picker: it copies files into the origin-private file
 * system and mounts that directory, a real FileSystemDirectoryHandle).
 */
import { BUILD_VERSION } from '../../common/generated_build_version.js';
import { DirectoryLike, FolderLayoutError } from './folder_layout.js';
import { forgetFolder, loadSavedFolder, saveFolder } from './folder_store.js';
import { LocalDataHost } from './local_data_host.js';
import { mountFolder, MountedFolder } from './mount.js';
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

export interface NovaBootState {
    /** No server: the game bundle runs its relay in the page. */
    readonly offline: boolean;
    /** The mounted folder, when the data is the player's own. */
    readonly local?: {
        readonly name: string;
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
    buttons: readonly OverlayButton[] = [], detail: readonly string[] = []) {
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
            'Pick the folder that holds Nova Files (and Plug-ins, if you use any). '
            + 'Plug-ins must be Windows .rez files or Nova data files (.ndat); '
            + 'Mac resource-fork plug-ins can\'t be read by a browser.',
            'The files stay on this computer: they are read, never uploaded.'],
            buttons);
    });
}

/** The test hook's way to answer chooseFolder (see the header). */
let testChoose: ((handle: FileSystemDirectoryHandle | undefined) => void) | undefined;

async function mountWithUi(handle: FileSystemDirectoryHandle, allowServerData: boolean):
    Promise<MountedFolder | undefined> {
    let current: FileSystemDirectoryHandle | undefined = handle;
    while (current) {
        showPanel('Reading your EV Nova folder…', [`"${current.name}"`]);
        try {
            // lib.dom here lacks the handle's async iteration (dom.asynciterable).
            const mounted = await mountFolder(current as unknown as DirectoryLike);
            await saveFolder(current);
            return mounted;
        } catch (e) {
            const message = e instanceof FolderLayoutError ? e.message
                : `Could not read "${current.name}": ${e instanceof Error ? e.message : String(e)}`;
            console.warn(message, e);
            current = await chooseFolder(message, allowServerData);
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
        add(local ? `Change EV Nova folder ("${local.name}")…` : 'Use your own EV Nova files…', pick);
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
        forgetFolder,
    };
}

async function boot() {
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
        const mount = await mountWithUi(handle, allowServerData);
        mark('mounted');
        if (mount) {
            const host = new LocalDataHost(mount.source, mount.subPaths, mount.fingerprint);
            await host.attach(registration!);
            mark('hostAttached');
            const warm = await caches.has(DATA_CACHE_PREFIX + mount.fingerprint.fingerprint);
            if (!warm) {
                showPanel('Reading your EV Nova folder…', [
                    `Parsing "${mount.name}" (${mount.entries.length} files). `
                    + 'The next start will be faster.']);
                await host.ensureLoaded();
                mark('parsed');
            } else {
                // Warm: the service worker answers from its cache; parse in
                // the background so a later miss is quick.
                setTimeout(() => void host.ensureLoaded(), 5000);
            }
            local = {
                name: mount.name,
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
    showPanel('Something went wrong', [String(e instanceof Error ? e.message : e)]);
});
