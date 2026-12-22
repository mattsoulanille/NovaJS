/**
 * Diagnostic: every distinct random destination a mïsn's TravelStel can
 * freeze, drawn through the REAL offer resolver (makeMissionOffer) over
 * the REAL MissionUniverse, from every inhabited landable stellar.
 *
 * Written for the "150000 Renegade Bounty" report (nova:278, TravelStel
 * 20002): the player was sent to the Korell system. The draws show the
 * frozen stellar there is the working hypergate HG-V0b (nova:1403), never
 * the uninhabited planet Korell (nova:407 / nova:469).
 *
 *   node scripts/mission_destination_draws.mjs [MISSION] [DATA_ROOT]
 *       [BITS] [DRAWS_PER_STELLAR]
 *
 *   MISSION     a global mïsn id (default nova:278)
 *   DATA_ROOT   a Nova_Data-shaped folder holding `Nova Files` and
 *               `Plug-ins` (default: this package's Nova_Data with NO
 *               plug-ins, as the specs read it). For stock plus a plug-in
 *               folder, make a scratch folder of SYMLINKS (never copies):
 *               `Nova Files` -> Nova_Data/Nova Files, `Plug-ins` -> it.
 *   BITS        comma-separated control bits set (default none)
 *   DRAWS       draws per offering stellar (default 40)
 *
 * Prints one line per distinct destination (id, name, gate kind if any,
 * the system the player would see it in, the count), the gate share, and
 * exits 0. From packages/nova after a build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NovaParse } from 'novaparse';
import { GameDataAggregator } from '../dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from '../dist/src/server/parsing/filesystem_data.js';
import { MissionUniverse } from '../dist/src/spaceport/mission_universe.js';
import { makeMissionOffer, stellarInfoOf } from '../dist/src/nova_plugin/missions/index.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const missionId = process.argv[2] ?? 'nova:278';
const dataRoot = process.argv[3];
const bits = new Set((process.argv[4] ?? '').split(',').filter(Boolean).map(Number));
const draws = Number(process.argv[5] ?? 40);

const novaParse = dataRoot
    ? new NovaParse(dataRoot, false, { novaFiles: 'Nova Files', novaPlugins: 'Plug-ins' })
    : new NovaParse(path.join(packageRoot, 'Nova_Data'), false,
        { novaFiles: 'Nova Files', novaPlugins: null });
novaParse.resourceNotFoundFunction = () => { };
const gameData = new GameDataAggregator([
    new FilesystemData(path.join(packageRoot, 'objects')), novaParse], () => { });
gameData.getSettings = async file => JSON.parse(await fs.promises.readFile(
    path.join(packageRoot, 'settings', file), 'utf8'));

const universe = new MissionUniverse(gameData);
await universe.load();
const mission = universe.getMission(missionId);
if (!mission) {
    throw new Error(`No mïsn ${missionId}`);
}
console.log(`${missionId} "${mission.name}": TravelStel ${mission.travelStel}`
    + ` (${mission.travelStelId ?? 'random'}), ReturnStel ${mission.returnStel},`
    + ` PickupMode ${mission.pickupMode}; bits {${[...bits].join(',')}}`);

// A seeded LCG, so two runs print the same counts.
let seed = 1;
const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
};
const counts = new Map();
const offering = universe.stellarCandidates.filter(s => !s.uninhabited && s.canLand);
for (const stellar of offering) {
    const context = {
        stellar: stellarInfoOf(universe.getPlanet(stellar.id)),
        stellarCandidates: universe.stellarCandidates,
        bits, shipId: 'nova:128', activeMissions: new Map(),
        freeCargoSpace: 1000, random,
        getGovt: id => universe.getGovt(id), currentDay: 0,
        systems: universe.systemInfos,
        systemIdOfStellar: id => universe.systemIdOfPlanet(id, bits),
    };
    for (let i = 0; i < draws; i++) {
        const offer = makeMissionOffer(mission, context);
        if (offer?.travelPlanet) {
            counts.set(offer.travelPlanet, (counts.get(offer.travelPlanet) ?? 0) + 1);
        }
    }
}
const rows = [...counts].map(([id, n]) => ({
    id, n, name: universe.planetName(id),
    gate: universe.getPlanet(id)?.gate?.kind ?? '',
    system: universe.systemNameOfPlanet(id, bits),
})).sort((a, b) => a.system.localeCompare(b.system) || a.id.localeCompare(b.id));
for (const row of rows) {
    console.log([row.id, row.name, row.gate || '-', row.system, row.n].join('\t'));
}
const total = rows.reduce((sum, row) => sum + row.n, 0);
const gates = rows.filter(row => row.gate);
console.log(`${rows.length} distinct destinations over ${total} draws from `
    + `${offering.length} offering stellars; ${gates.length} are gates `
    + `(${gates.reduce((sum, row) => sum + row.n, 0)} draws)`);
process.exit(0);
