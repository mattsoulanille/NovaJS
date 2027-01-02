import 'jasmine';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { gzipSync } from 'zlib';

/** The service worker, run here on a made-up scope, with a real server and a
 * cache that keeps answers as the browser's does: with the URL they came from. */
describe('the service worker without a connection', () => {
    const SCRIPT = '/byo_data_worker_bundle.js', BODY = 'the worker';
    const names = ['self', 'caches', 'NOVA_SHELL_FILES', 'fetch'] as const;
    const before = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    const handlers = new Map<string, (event: unknown) => void>();
    const stores = new Map<string, Map<string, Response>>();
    const realFetch = globalThis.fetch;
    let server: Server, origin: string, online: boolean;

    const pathOf = (key: string | Request) => new URL(typeof key === 'string' ? key : key.url, origin).pathname;
    const open = async (name: string) => {
        const store = stores.get(name) ?? new Map<string, Response>();
        stores.set(name, store);
        return {
            put: async (key: string | Request, answer: Response) => { store.set(pathOf(key), answer); },
            match: async (key: string | Request) => store.get(pathOf(key))?.clone(),
        };
    };

    beforeAll(async () => {
        server = createServer((request, response) => {
            if (request.url === '/?moved') {
                response.writeHead(302, { Location: '/' });
                response.end();
                return;
            }
            response.writeHead(200, 'Fine', {
                'Content-Type': 'text/javascript', 'Content-Encoding': 'gzip',
                'Cross-Origin-Embedder-Policy': 'require-corp', 'Content-Security-Policy': 'default-src \'self\'',
            });
            response.end(gzipSync(BODY));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const scope = {
            location: new URL(origin),
            addEventListener: (type: string, listener: (event: unknown) => void) => handlers.set(type, listener),
        };
        const values = {
            self: scope, caches: { open }, NOVA_SHELL_FILES: ['/', SCRIPT],
            fetch: async (request: Request) => {
                if (!online) { throw new TypeError('Failed to fetch'); }
                return realFetch(request.url);
            },
        };
        for (const name of names) {
            Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
        }
        await import('./service_worker.js');
    });
    afterAll(async () => {
        for (const name of names) {
            const old = before.get(name);
            if (old) { Object.defineProperty(globalThis, name, old); } else { delete (globalThis as Record<string, unknown>)[name]; }
        }
        await new Promise(resolve => server.close(resolve));
    });
    beforeEach(() => { stores.clear(); online = true; });

    async function asks(path: string, mode = 'cors'): Promise<Response> {
        let answer: Promise<Response> | undefined;
        handlers.get('fetch')!({
            request: { url: origin + path, method: 'GET', mode }, clientId: 'page', resultingClientId: '',
            respondWith: (given: Promise<Response>) => { answer = given; },
        });
        return answer!;
    }

    /** What a worker started from `answer` has as its location. */
    const locationOf = (answer: Response, path: string) => answer.url || origin + path;

    for (const order of [[SCRIPT, `${SCRIPT}?sheets`], [`${SCRIPT}?sheets`, SCRIPT]]) {
        it(`starts each worker as what it was asked for, kept in the order ${order.join(', ')}`, async () => {
            for (const path of order) {
                expect(locationOf(await asks(path), path)).toBe(origin + path);
            }
            online = false;
            for (const path of order) {
                const answer = await asks(path);
                expect(locationOf(answer, path)).toBe(origin + path);
                expect(await answer.text()).toBe(BODY);
            }
        });
    }

    it('keeps what the answer says, but for how the body was packed', async () => {
        await asks(SCRIPT);
        online = false;
        const answer = await asks(SCRIPT);
        expect([answer.status, answer.statusText]).toEqual([200, 'Fine']);
        const { headers } = answer;
        expect(headers.get('content-type')).toBe('text/javascript');
        expect(headers.get('cross-origin-embedder-policy')).toBe('require-corp');
        expect(headers.get('content-security-policy')).toBe('default-src \'self\'');
        expect(headers.has('content-encoding')).toBeFalse();
        expect(headers.has('content-length')).toBeFalse();
    });

    it('opens the page from an answer that was redirected', async () => {
        expect((await asks('/?moved', 'navigate')).redirected).toBeTrue();
        online = false;
        const answer = await asks('/?serverData', 'navigate');
        // (A browser takes no redirected answer for a page's own load.)
        expect(answer.redirected).toBeFalse();
        expect(await answer.text()).toBe(BODY);
    });

    it('fails as the network does if it has nothing', async () => {
        online = false;
        await expectAsync(asks(SCRIPT)).toBeRejectedWithError(TypeError, 'Failed to fetch');
    });
});
