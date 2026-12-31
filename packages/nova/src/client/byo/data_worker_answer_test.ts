import 'jasmine';
import * as Comlink from 'comlink';
import { MessageChannel } from 'worker_threads';
import nodeEndpointImport from 'comlink/dist/umd/node-adapter.js';
import { toBeSent } from './data_worker_answer.js';

const nodeEndpoint = nodeEndpointImport as unknown as typeof nodeEndpointImport.default;

describe("the parse worker's answers", () => {
    it('are the same each time, though what is kept of them is sent', async () => {
        // The engine's tables, say: made once, and asked for by two pages.
        const kept = new TextEncoder().encode('{"dataId":"x"}').buffer as ArrayBuffer;
        const { port1, port2 } = new MessageChannel();
        try {
            Comlink.expose({ handle: () => toBeSent({ status: 200, contentType: 'application/json', body: kept }) },
                nodeEndpoint(port1));
            const worker = Comlink.wrap<{ handle(): ReturnType<typeof toBeSent> }>(nodeEndpoint(port2));
            for (let i = 0; i < 2; i++) {
                const { body } = await worker.handle();
                expect(new TextDecoder().decode(body as ArrayBuffer)).toBe('{"dataId":"x"}');
            }
            expect(kept.byteLength).toBe(14);
        } finally {
            port1.close();
            port2.close();
        }
    });
});
