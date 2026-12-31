import 'jasmine';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { EmbeddedObjectsData } from '../client/byo/embedded_objects_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { GameTablesCache, makeGameTables } from '../rust_engine/game_tables.js';
import { GameDataAggregator } from '../server/parsing/game_data_aggregator.js';
import { FilesystemData } from '../server/parsing/filesystem_data.js';
import {
    GameDataRouteContext, handleGameDataRequest, isGameDataRoute,
} from './game_data_routes.js';

// The game-data routes without express (game_data_routes.ts): what the
// browser's own-data host answers must be what the server answers.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OBJECTS = path.join(__dirname, '../../../objects');

function embeddedObjects() {
    const files: { [path: string]: string | Uint8Array } = {};
    for (const type of fs.readdirSync(OBJECTS)) {
        for (const name of fs.readdirSync(path.join(OBJECTS, type))) {
            const full = path.join(OBJECTS, type, name);
            files[`${type}/${name}`] = name.endsWith('.json')
                ? fs.readFileSync(full, 'utf8') : new Uint8Array(fs.readFileSync(full));
        }
    }
    return new EmbeddedObjectsData(files);
}

function context(): GameDataRouteContext {
    return {
        gameData: new GameDataAggregator([embeddedObjects()], () => { }),
        systemResources: { has: async () => false, get: async () => ({}) },
        dataFingerprint: Promise.resolve({ fingerprint: 'f', plugins: [] }),
    };
}

describe('game-data routes without a framework', () => {
    it('knows its routes', () => {
        for (const route of ['/gameData/data/Ship/nova:128.json', '/gameData/data/batch',
            '/gameData/ids.json', '/gameData/controlBitNamespaces.json',
            '/gameData/dataFingerprint.json', '/gameData/systemResources/nova:128.json',
            '/preloadData.json', '/gameData/engineTables.json']) {
            expect(isGameDataRoute(route)).withContext(route).toBeTrue();
        }
        for (const route of ['/', '/browser_bundle.js', '/settings/controls.json',
            '/roomData/nova:128.json', '/serverInfo.json']) {
            expect(isGameDataRoute(route)).withContext(route).toBeFalse();
        }
    });

    it('serves the embedded objects exactly as the server serves objects/', async () => {
        const ctx = context();
        const server = new GameDataAggregator([new FilesystemData(OBJECTS)], () => { });
        const json = await handleGameDataRequest(ctx, 'GET',
            '/gameData/data/StatusBar/civilian.json');
        expect(json?.status).toBe(200);
        expect(json?.contentType).toContain('application/json');
        expect(JSON.parse(json!.body as string))
            .toEqual(await server.data.StatusBar.get('civilian'));
        const png = await handleGameDataRequest(ctx, 'GET',
            '/gameData/data/CicnImage/targetHostile.png');
        expect(png?.contentType).toBe('image/png');
        expect(new Uint8Array(png!.body as ArrayBuffer)).toEqual(
            new Uint8Array(fs.readFileSync(path.join(OBJECTS, 'CicnImage/targetHostile.png'))));
        const ids = JSON.parse((await handleGameDataRequest(ctx, 'GET', '/gameData/ids.json'))!.body as string);
        expect(ids.Cicn.sort()).toEqual((await server.ids).Cicn.sort());
    });

    it('answers misses, bad ids and the batch like the express routes', async () => {
        const ctx = context();
        expect((await handleGameDataRequest(ctx, 'GET', '/gameData/data/Ship/nova:128.json'))?.status)
            .toBe(404);
        expect((await handleGameDataRequest(ctx, 'GET', '/gameData/data/Nope/x.json'))?.status)
            .toBe(404);
        expect((await handleGameDataRequest(ctx, 'GET', '/gameData/data/Ship/..'))?.status)
            .toBe(400);
        const batch = await handleGameDataRequest(ctx, 'POST', '/gameData/data/batch',
            JSON.stringify({ StatusBar: ['civilian', 'missing'] }));
        const body = JSON.parse(batch!.body as string);
        expect(body.StatusBar.civilian.data).toBeDefined();
        expect(body.StatusBar.missing).toEqual(jasmine.objectContaining({ notFound: true }));
        expect((await handleGameDataRequest(ctx, 'POST', '/gameData/data/batch', '[]'))?.status)
            .toBe(400);
        expect(JSON.parse((await handleGameDataRequest(ctx, 'GET',
            '/gameData/dataFingerprint.json'))!.body as string)).toEqual({ fingerprint: 'f', plugins: [] });
        expect(await handleGameDataRequest(ctx, 'GET', '/browser_bundle.js')).toBeUndefined();
    });

    it("answer the Rust engine's tables from the player's files, as the server from its own", async () => {
        const gameData = await getSyntheticGameData();
        const path = '/gameData/engineTables.json';
        expect((await handleGameDataRequest(context(), 'GET', path))?.status).toBe(404);
        const ctx = { ...context(), gameData, engineTables: new GameTablesCache(gameData) };
        const answer = await handleGameDataRequest(ctx, 'GET', path);
        expect(answer?.contentType).toContain('application/json');
        expect(Buffer.compare(new Uint8Array(answer!.body as ArrayBuffer),
            (await makeGameTables(gameData)).bytes)).toBe(0);
    });
});
