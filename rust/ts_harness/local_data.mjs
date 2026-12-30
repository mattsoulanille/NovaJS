// The game data that is installed on this machine (packages/nova/Nova_Data, a local link), read as the server reads them: 'stock', or 'installed' with the plug-ins.
// LOCAL ONLY. Nothing that comes of them may be committed or leave the machine: only into the git-ignored rust/out.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { NovaParse } from 'novaparse';
import { GameDataAggregator } from 'nova/dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from 'nova/dist/src/server/parsing/filesystem_data.js';

const NOVA = path.resolve(import.meta.dirname, '../../packages/nova');
let made;
export async function localGameData(which) {
    if (!['stock', 'installed'].includes(which)) throw new Error(`NOVA_LOCAL_DATA is stock or installed, not ${which}`);
    if (made) return made;
    if (!fs.existsSync(path.join(NOVA, 'Nova_Data/Nova Files'))) throw new Error('no game data here: packages/nova/Nova_Data/Nova Files');
    const parse = new NovaParse(path.join(NOVA, 'Nova_Data'), false, { novaFiles: 'Nova Files', novaPlugins: which === 'stock' ? null : 'Plug-ins' });
    parse.resourceNotFoundFunction = () => { };
    made = new GameDataAggregator([new FilesystemData(path.join(NOVA, 'objects')), parse], () => { });
    made.getSettings = async f => JSON.parse(fs.readFileSync(path.join(NOVA, 'settings', f), 'utf8'));
    return made;
}
