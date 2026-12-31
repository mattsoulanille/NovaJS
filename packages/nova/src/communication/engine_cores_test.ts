import 'jasmine';
import { World } from 'nova_ecs/world';
import { engineCore } from './engine_cores.js';

describe('the core that the page asks for', () => {
    it('is the standard one, with a reason, when the engine cannot start', async () => {
        spyOn(console, 'warn');
        const world = new World();
        for (const kind of ['rust', 'both'] as const) {
            const { makeCore, refusal } = await engineCore({
                kind, module: {} as WebAssembly.Module, tables: new Uint8Array(),
            }, world, async () => new World(), () => { }) as { makeCore?: unknown, refusal: string };
            expect(makeCore).toBeUndefined();
            expect(refusal).toMatch(/^The .*[^.]$/);
        }
    });
});
