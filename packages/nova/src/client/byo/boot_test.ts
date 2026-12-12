import 'jasmine';
import { BYO_META, defaultByo, injectClientConfig } from '../../common/client_config.js';
import type { NovaBootState } from './boot.js';

/**
 * The boot bundle (boot.ts) under the byo flag, run against a fake page
 * (a server that announces the flag off starts the game bundle without it,
 * index.html, client_config_test.ts; boot's own off path is a page with
 * no config and a production bundle, or this spec's forced one):
 * a document that carries the server's config, a navigator whose service
 * worker container records what boot asks of it, IndexedDB that records
 * being opened (the remembered folder), and a body that collects what boot
 * appends (the title buttons, the game bundle's script).
 *
 * boot.ts runs on import, so each case imports a fresh copy (a query on
 * the module URL).
 */

interface FakeElement {
    tag: string;
    id: string;
    src: string;
    textContent: string;
    style: { cssText: string, display?: string, margin?: string, fontWeight?: string };
    dataset: Record<string, string>;
    children: FakeElement[];
    appendChild(child: FakeElement): FakeElement;
    append(...children: FakeElement[]): void;
    replaceChildren(): void;
    insertBefore(child: FakeElement): FakeElement;
    readonly lastElementChild: FakeElement | null;
    addEventListener(): void;
    remove(): void;
}

function element(tag: string): FakeElement {
    const self: FakeElement = {
        tag, id: '', src: '', textContent: '', style: { cssText: '' }, dataset: {},
        children: [],
        appendChild(child) {
            self.children.push(child);
            return child;
        },
        append(...children) {
            self.children.push(...children);
        },
        replaceChildren() {
            self.children = [];
        },
        insertBefore(child) {
            self.children.push(child);
            return child;
        },
        get lastElementChild() {
            return self.children[self.children.length - 1] ?? null;
        },
        addEventListener() {
            // Nothing is clicked here.
        },
        remove() {
            // Not attached anywhere that matters.
        },
    };
    return self;
}

function all(root: FakeElement): FakeElement[] {
    return [root, ...root.children.flatMap(all)];
}

interface Page {
    body: FakeElement;
    registered: string[];
    unregistered: number;
    indexedDbOpened: number;
    serverInfoFetched: number;
}

const PAGE_HTML = '<!DOCTYPE HTML>\n<html>\n<head>\n  <title>Nova</title>\n</head>\n'
    + '<body></body>\n</html>\n';

let caseNumber = 0;
const saved: { [name: string]: PropertyDescriptor | undefined } = {};
const GLOBALS = ['window', 'document', 'location', 'navigator', 'indexedDB', 'fetch'];

/**
 * Installs the fake page (with `byo` announced as given, or no config at
 * all), imports a fresh boot.ts and waits until it has loaded the game
 * bundle (or settled).
 */
async function bootWith(byo: boolean | undefined, existingRegistrations = 0): Promise<Page> {
    const html = byo === undefined ? PAGE_HTML
        : injectClientConfig(PAGE_HTML, { wireSendPolicy: 'strict', perfStats: true, byo });
    const body = element('body');
    const page: Page = {
        body, registered: [], unregistered: 0, indexedDbOpened: 0, serverInfoFetched: 0,
    };
    const registration = { active: {} };
    const fakeGlobals: { [name: string]: unknown } = {
        window: globalThis,
        location: { search: '', pathname: '/', reload() { /* never here */ } },
        document: {
            body,
            createElement: element,
            getElementById: (id: string) => all(body).find(e => e.id === id) ?? null,
            querySelector(selectors: string) {
                const name = /meta\[name="([^"]+)"\]/.exec(selectors)?.[1];
                const content = name === undefined ? undefined
                    : new RegExp(`<meta name="${name}" content="([^"]*)">`).exec(html)?.[1];
                return content === undefined ? null
                    : { getAttribute: (a: string) => a === 'content' ? content : null };
            },
        },
        navigator: {
            serviceWorker: {
                controller: {},
                ready: Promise.resolve(registration),
                async register(url: string) {
                    page.registered.push(url);
                    return registration;
                },
                async getRegistrations() {
                    return Array.from({ length: existingRegistrations }, () => ({
                        async unregister() {
                            page.unregistered++;
                            return true;
                        },
                    }));
                },
                addEventListener() { /* no controller change here */ },
            },
        },
        indexedDB: {
            open() {
                page.indexedDbOpened++;
                // Nothing remembered: the store degrades to "no folder".
                throw new Error('no IndexedDB in this spec');
            },
        },
        async fetch(url: string) {
            if (url === '/serverInfo.json') {
                page.serverInfoFetched++;
                return { ok: true, json: async () => ({ hasData: true }) };
            }
            throw new Error(`unexpected fetch ${url}`);
        },
    };
    for (const [name, value] of Object.entries(fakeGlobals)) {
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
    (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker = async () => {
        throw new Error('no picker in this spec');
    };
    await import(`./boot.js?case=${++caseNumber}`);
    for (let i = 0; i < 1000 && !all(body).some(e => e.tag === 'script'); i++) {
        await Promise.resolve();
    }
    // Let a background unregister finish.
    for (let i = 0; i < 50; i++) {
        await Promise.resolve();
    }
    return page;
}

const bootState = () => (globalThis as { novaBoot?: NovaBootState }).novaBoot;
const titleLinks = (page: Page) => all(page.body).find(e => e.id === 'nova-byo-title-links');
const gameScripts = (page: Page) => all(page.body)
    .filter(e => e.tag === 'script').map(e => e.src);

describe('boot under the byo flag (client/byo/boot.ts)', () => {
    beforeEach(() => {
        for (const name of GLOBALS) {
            saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
        }
        // installTitleLinks polls the client state with setInterval.
        jasmine.clock().install();
        spyOn(console, 'info');
        spyOn(console, 'warn');
    });

    afterEach(() => {
        jasmine.clock().uninstall();
        for (const name of GLOBALS) {
            const descriptor = saved[name];
            if (descriptor) {
                Object.defineProperty(globalThis, name, descriptor);
            } else {
                delete (globalThis as Record<string, unknown>)[name];
            }
        }
        delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;
        delete (globalThis as { novaBoot?: unknown }).novaBoot;
    });

    it('off: no service worker, no remembered folder, no title buttons; '
        + 'the game bundle loads on the server\'s data', async () => {
        const page = await bootWith(false);
        expect(page.registered).toEqual([]);
        expect(page.indexedDbOpened).toBe(0);
        expect(page.serverInfoFetched).toBe(0);
        expect(titleLinks(page)).toBeUndefined();
        expect(gameScripts(page)).toEqual(['/browser_bundle.js']);
        const state = bootState();
        expect(state?.byo).toBeFalse();
        expect(state?.local).toBeUndefined();
        expect(state?.offline).toBeFalse();
        expect(state?.serverHasData).toBeTrue();
    });

    it('off: leaves an earlier build\'s service worker to the game bundle', async () => {
        // browser.ts unregisters it (service_worker_cleanup_test.ts); boot
        // neither registers nor waits for one.
        const page = await bootWith(false, 2);
        expect(page.registered).toEqual([]);
        expect(page.unregistered).toBe(0);
        expect(gameScripts(page)).toEqual(['/browser_bundle.js']);
    });

    it('on: registers the service worker, looks for a remembered folder and '
        + 'offers "Use your own EV Nova files…" (today\'s dev behaviour)', async () => {
        const page = await bootWith(true, 1);
        expect(page.registered).toEqual(['/service_worker.js']);
        expect(page.unregistered).toBe(0);
        expect(page.serverInfoFetched).toBe(1);
        expect(page.indexedDbOpened).toBeGreaterThan(0);
        const labels = (titleLinks(page)?.children ?? []).map(b => b.textContent);
        expect(labels).toEqual(['Use your own EV Nova files…']);
        expect(gameScripts(page)).toEqual(['/browser_bundle.js']);
        expect(bootState()?.byo).toBeTrue();
        expect(bootState()?.local).toBeUndefined();
    });

    it('a page with no config takes this bundle\'s default (defaultByo)', async () => {
        expect(PAGE_HTML).not.toContain(BYO_META);
        const page = await bootWith(undefined);
        expect(bootState()?.byo).toBe(defaultByo());
        expect(page.registered).toEqual(defaultByo() ? ['/service_worker.js'] : []);
    });
});
