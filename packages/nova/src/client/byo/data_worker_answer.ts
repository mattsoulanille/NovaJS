import * as Comlink from 'comlink';
import type { GameDataRouteResponse } from '../../common/game_data_routes.js';

/**
 * An answer of the parse worker (data_worker_entry.ts) as it leaves it.
 *
 * A binary one (an image, a sound, the engine's tables) is a CACHED buffer:
 * a copy is transferred, never it. Transferring it detached the cache's
 * copy, so any second answer of the same image from here would have been
 * empty or failed to clone.
 */
export function toBeSent(response: GameDataRouteResponse): GameDataRouteResponse {
    if (typeof response.body === 'string') {
        return response;
    }
    const copy = response.body.slice(0);
    return Comlink.transfer({ ...response, body: copy }, [copy]);
}
