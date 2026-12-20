import 'jasmine';
import { execFile } from 'child_process';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';

/**
 * What scripts/late_inputs_fuzz.mjs has found, shrunk, and since fixed. In a
 * process of its own: it runs on a virtual clock, timers included.
 *
 *  - stale_catchup_*: a rebuild took the reply to an earlier request, which
 *    did not have the player's latest keys (#441);
 *  - unconfirmed_joiner_convicted: a joiner that had heard no tickSync yet
 *    published hashes of ticks it had not heard all of.
 */
describe('the late-input fuzzer\'s shrunk cases', () => {
    it('all pass', async () => {
        const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
            '../../../scripts/late_inputs_fuzz.mjs');
        const { stdout } = await promisify(execFile)(process.execPath,
            [script, '--cases']).catch((error: { stdout: string, stderr: string }) =>
            ({ stdout: `FAILED ${error.stdout} ${error.stderr}` }));
        expect(stdout).not.toContain('FAIL');
        expect(stdout.match(/ ok /g)?.length).toBe(4);
    }, 240_000);
});
