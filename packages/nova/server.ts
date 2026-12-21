/**
 * The server's entry point (`node dist/server.js`). It starts reading the
 * game data first (src/server/early_data_parse.ts), then loads the server
 * itself (server_main.ts), so the two overlap.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { startDataParse } from './src/server/early_data_parse.js';

startDataParse(path.dirname(fileURLToPath(import.meta.url)));
await import('./server_main.js');
