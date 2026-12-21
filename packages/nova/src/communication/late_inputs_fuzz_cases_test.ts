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
 *    published hashes of ticks it had not heard all of;
 *  - server_stall_held_window_*: after a stall of the server's own, a
 *    tickSync sent while the relay held its settled tick back said the
 *    window was the whole stall wide, and a peer held through the stall
 *    stamped by it, behind where the settled tick jumped a moment later: a
 *    healthy player's records retimed (#472);
 *  - resync_late_reply_6053: a resync anchored the room clock on its
 *    catch-up reply alone, late as it was, and the rebuilt world's first
 *    record was stamped that far behind (#472);
 *  - join_reply_stalled_7313: a fresh join's only clock is its catch-up
 *    reply; one that waited in a stall makes the peer late by it, which the
 *    fuzzer now counts against the window (#472, a misclassification);
 *  - stale_inbox_order_7726: the fuzzer let a re-entered session read its
 *    catch-up before the old session's traffic still waiting out a hitch,
 *    which no ordered socket can do (#476, a harness artefact).
 */
describe('the late-input fuzzer\'s shrunk cases', () => {
    it('all pass', async () => {
        const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
            '../../../scripts/late_inputs_fuzz.mjs');
        const { stdout } = await promisify(execFile)(process.execPath,
            [script, '--cases']).catch((error: { stdout: string, stderr: string }) =>
            ({ stdout: `FAILED ${error.stdout} ${error.stderr}` }));
        expect(stdout).not.toContain('FAIL');
        expect(stdout.match(/ ok /g)?.length).toBe(9);
    }, 240_000);
});
