import 'jasmine';
import { unregisterServiceWorkers } from './service_worker_cleanup.js';

describe('unregisterServiceWorkers (byo flag off)', () => {
    beforeEach(() => {
        spyOn(console, 'info');
        spyOn(console, 'warn');
    });

    it('unregisters every registration of the origin', async () => {
        const unregister = jasmine.createSpy('unregister').and.resolveTo(true);
        const result = await unregisterServiceWorkers({
            getRegistrations: async () => [{ unregister }, { unregister }],
        });
        expect(unregister).toHaveBeenCalledTimes(2);
        expect(result).toEqual({ found: 2, unregistered: 2 });
        expect(console.info).toHaveBeenCalledTimes(1);
    });

    it('is quiet with none, and with no service worker support', async () => {
        expect(await unregisterServiceWorkers({ getRegistrations: async () => [] }))
            .toEqual({ found: 0, unregistered: 0 });
        expect(await unregisterServiceWorkers(undefined))
            .toEqual({ found: 0, unregistered: 0 });
        expect(console.info).not.toHaveBeenCalled();
    });

    it('never rejects', async () => {
        expect(await unregisterServiceWorkers({
            getRegistrations: async () => [
                { unregister: async () => { throw new Error('gone'); } },
                { unregister: async () => true },
            ],
        })).toEqual({ found: 2, unregistered: 1 });
        expect(await unregisterServiceWorkers({
            getRegistrations: async () => { throw new Error('insecure context'); },
        })).toEqual({ found: 0, unregistered: 0 });
        expect(console.warn).toHaveBeenCalledTimes(1);
    });
});
