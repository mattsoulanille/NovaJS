import 'jasmine';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    makeSimulationBridgeHarness, makeSyntheticGameData,
} from '../communication/simulation_test_fixture.js';
import {
    PLUGIN, PLUGIN_IDS, writeSyntheticRoot,
} from '../communication/synthetic_plugin_fixture.js';
import { BayFighterComponent } from '../nova_plugin/escorts/index.js';
import {
    encodeSave, extractSavedEscorts, restoreSavedEscorts, SaveData,
    saveDefaults, SavedEscort,
} from '../nova_plugin/pilot/index.js';
import { NO_DEAL, PlayerEscortComponent } from '../nova_plugin/player/index.js';
import {
    OutfitsStateComponent, ShieldComponent, WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import { makeNpcShip } from '../nova_plugin/spawn/index.js';
import type { GameDataAggregator } from '../server/parsing/game_data_aggregator.js';
import { restockCarriedEscorts } from '../spaceport/escort_restock.js';
import type { PilotProfile } from '../title/client_prefs.js';
import {
    appendCheckpoint, checkpointState, encodeHistory, historyKeyFor,
    historyQuarantineKeyFor, loadHistory, recordCheckpoint, removeHistory,
    rewindPilotSave, SALVAGED_LABEL,
} from '../title/pilot_history.js';
import {
    LOAD_ANYWAY_BUTTON, LoadAnywayNotRecordedError, quarantineOnEntryFailure,
} from '../title/pilot_quarantine.js';
import {
    createPilot, exportPilot, importPilot, openPilot, selectPilot,
} from '../title/pilot_registry.js';
import { setCurrentDateAffixes, STOCK_DATE_AFFIXES } from './date_affixes.js';
import { insertEscortBatch, type FleetBridge } from './fleet_insertion.js';
import { FleetLedger } from './fleet_ledger.js';
import { preparePlayerStart, PlayerStartOptions } from './player_start.js';
import type { ClientRuntime } from './runtime.js';

/**
 * ============================================================================
 * AN ESCORT CARRYING A REMOVED PLUG-IN'S CONTENT (issue #511)
 * ============================================================================
 *
 * The save is written by a real world over the synthetic scenario WITH a
 * plug-in, opened by the client's own player start over the scenario
 * without it, and its escorts go into a real world. Before the check
 * covered the fleet, such a save opened without a word and the escort
 * entered without physics and never moved (outside production, the world
 * step throws instead); one whose ship was missing never entered.
 */
describe('a save whose escorts name a removed plug-in (issue #511)', () => {
    const HULL = SYNTHETIC.ships.corsair;
    const SYSTEM = SYNTHETIC.systems.thessaly;
    const LAUNCHER = SYNTHETIC.outfits.launcher;
    const profile: PilotProfile =
        { name: 'Kestrel Vane', nickname: '', gender: 'male', strict: false };

    let scratch: string;
    let withPlugin: GameDataAggregator;
    let without: GameDataAggregator;
    /** What was written while the plug-in was installed. */
    let escorts: SavedEscort[];
    let leaderUuid: string;

    let stored: Map<string, string>;
    let original: PropertyDescriptor | undefined;

    beforeAll(async () => {
        scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-fleet-'));
        withPlugin = makeSyntheticGameData(
            writeSyntheticRoot(path.join(scratch, 'with'), true));
        without = makeSyntheticGameData(
            writeSyntheticRoot(path.join(scratch, 'without'), false));
        const harness = await makeSimulationBridgeHarness(
            Promise.resolve(withPlugin));
        leaderUuid = harness.shipUuid;
        const add = async (uuid: string, hull: string, parent: string,
            extra: [string, number][], bay = false) => {
            const ship = makeNpcShip(await withPlugin.data.Ship.get(hull), 0,
                null, new Position(50, 50), new Angle(0), new Vector(0, 0));
            const stock = (await withPlugin.data.Ship.get(hull)).outfits;
            ship.components.set(OutfitsStateComponent, new Map(
                [...Object.entries(stock), ...extra]
                    .map(([id, count]) => [id, { count }])));
            ship.components.set(PlayerEscortComponent, {
                player: leaderUuid, parent, provenance: 'captured',
                deal: NO_DEAL,
                ...(uuid === 'fitted'
                    ? { ammoStock: [[PLUGIN_IDS.missileAmmo, 3]] } : {}),
            });
            if (bay) {
                ship.components.set(BayFighterComponent,
                    { bayWeaponId: SYNTHETIC.weapons.skiffBay });
            }
            await harness.client.addEntity(uuid, ship);
        };
        await add('plain', HULL, leaderUuid, []);
        await add('fitted', HULL, leaderUuid, [
            [LAUNCHER, 1], [PLUGIN_IDS.capacitor, 2], [PLUGIN_IDS.blaster, 1],
            [PLUGIN_IDS.missileAmmo, 3]]);
        await add('empty', HULL, leaderUuid,
            [[PLUGIN_IDS.missileAmmo, 0], [PLUGIN_IDS.turret, 1]]);
        await add('carrier', PLUGIN_IDS.carrier, leaderUuid, []);
        await add('fighter', SYNTHETIC.ships.skiff, 'carrier', [], true);
        harness.client.step(20);
        const serializer = harness.client.getSerializer();
        escorts = JSON.parse(JSON.stringify(extractSavedEscorts(
            ['plain', 'fitted', 'empty', 'carrier', 'fighter'].map(uuid =>
                ({ uuid, entity: harness.world.entities.get(uuid)! })),
            serializer))) as SavedEscort[];
        expect(escorts.length).toBe(5);
        // The plug-in's content was really aboard and at work.
        const fitted = harness.world.entities.get('fitted')!;
        expect([...fitted.components.get(WeaponsStateComponent)!.keys()])
            .toContain(PLUGIN_IDS.weapon);
        expect([...harness.world.entities.get('empty')!.components
            .get(WeaponsStateComponent)!.keys()])
            .toContain(SYNTHETIC.weapons.turret);
        expect(fitted.components.get(ShieldComponent)!.max).toBeGreaterThan(
            harness.world.entities.get('plain')!.components
                .get(ShieldComponent)!.max);
    }, 60_000);

    afterAll(() => {
        fs.rmSync(scratch, { recursive: true, force: true });
    });

    beforeEach(() => {
        stored = new Map<string, string>();
        original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
            value: {
                getItem: (k: string) => stored.get(k) ?? null,
                setItem: (k: string, v: string) => { stored.set(k, v); },
                removeItem: (k: string) => { stored.delete(k); },
                get length() { return stored.size; },
                key: (i: number) => [...stored.keys()][i] ?? null,
                clear: () => stored.clear(),
            },
            configurable: true, writable: true,
        });
    });

    afterEach(() => {
        if (original) {
            Object.defineProperty(globalThis, 'localStorage', original);
        } else {
            delete (globalThis as { localStorage?: unknown }).localStorage;
        }
        setCurrentDateAffixes(STOCK_DATE_AFFIXES);
    });

    function pilotSave(uuids: string[], extra: Partial<SaveData> = {}) {
        return encodeSave({
            ...saveDefaults(), ship: SYNTHETIC.ships.skiff, outfits: [],
            system: SYSTEM, playerUuid: leaderUuid,
            escorts: escorts.filter(e => uuids.includes(e.uuid)), ...extra,
        });
    }

    /** A pilot whose save is `save`. */
    function pilot(save: string) {
        const record = createPilot(profile);
        stored.set(record.saveKey, save);
        return record;
    }

    async function start(gameData: GameDataAggregator,
        options: PlayerStartOptions = {}) {
        const fleet = new FleetLedger();
        await preparePlayerStart({
            gameData, fleet,
            saves: {
                controlBits: undefined,
                loadCheckpointBaseline() { /* not flown here */ },
                installCheckpointRecorder() { /* nothing records here */ },
                rebaseCheckpointShip() { /* nothing compares here */ },
            },
        } as unknown as ClientRuntime, new URLSearchParams(), () => 'peer-1',
            options);
        return fleet.restoredSave!;
    }

    const refusal = (gameData: GameDataAggregator) => start(gameData)
        .then(() => undefined, (e: unknown) => e);

    /**
     * Enters a system with the restored fleet, sends the leader off, and
     * reports how far each escort flew after it.
     */
    async function fly(gameData: GameDataAggregator, saved: SavedEscort[]) {
        const harness = await makeSimulationBridgeHarness(
            Promise.resolve(gameData));
        const { client, world, shipUuid } = harness;
        const serializer = client.getSerializer();
        const leader = world.entities.get(shipUuid)!;
        const names: string[] = [];
        const restored = restoreSavedEscorts(saved, serializer);
        // As the client lands and lifts off with them: the rearm looks up
        // every outfit they name, and a rejection fails the lift-off.
        await restockCarriedEscorts(restored, {
            getOutfit: id => gameData.data.Outfit.get(id),
            getWeapon: id => gameData.data.Weapon.get(id),
            getShip: id => gameData.data.Ship.get(id),
        });
        const { failed } = await insertEscortBatch(
            client as unknown as FleetBridge, shipUuid,
            client.decodeEntity(serializer.encode(leader)),
            restored.map(escort => ({ ...escort, player: shipUuid })), 0,
            () => {
                names.push(`escort-${names.length}`);
                return names[names.length - 1];
            });
        expect(failed.length).toBe(0);
        client.step(5);
        const at = (uuid: string) => world.entities.get(uuid)!.components
            .get(MovementStateComponent)!.position;
        world.entities.get(shipUuid)!.components.get(MovementStateComponent)!
            .position = new Position(3000, 0);
        const before = names.map(name => ({ x: at(name).x, y: at(name).y }));
        client.step(200);
        return names.map((name, i) => {
            const components = world.entities.get(name)!.components;
            return {
                moved: Math.hypot(at(name).x - before[i].x,
                    at(name).y - before[i].y),
                shield: components.get(ShieldComponent)!,
                outfits: [...components.get(OutfitsStateComponent)!.keys()],
                weapons: [...components.get(WeaponsStateComponent)!.keys()],
                ammoStock: components.get(PlayerEscortComponent)!.ammoStock,
            };
        });
    }

    it('is refused with a notice naming the plug-in and what Load Anyway '
        + 'does, and stays as it is', async () => {
            const { saveKey } = pilot(pilotSave(
                ['plain', 'fitted', 'empty', 'carrier', 'fighter']));
            const before = stored.get(saveKey);
            const notice = quarantineOnEntryFailure(await refusal(without))!;
            expect(notice).toContain(`the plug-in "${PLUGIN}" (escort `
                + `${PLUGIN_IDS.carrier}, escort's outfit `
                + `${PLUGIN_IDS.capacitor}, escort's outfit `
                + `${PLUGIN_IDS.blaster}, escort's outfit `
                + `${PLUGIN_IDS.missileAmmo}, escort's outfit `
                + `${PLUGIN_IDS.turret})`);
            expect(notice).toContain(`${LOAD_ANYWAY_BUTTON} flies the pilot `
                + 'without it (the missing outfits are left off the escorts; '
                + 'the escorts whose ships are missing are let go, with their '
                + 'cargo and any fighters of theirs)');
            expect(stored.get(saveKey)).toBe(before);
            expect(loadHistory(saveKey)).toBeUndefined();
        });

    it('Load Anyway leaves the outfits off, and the escorts fly, keep up '
        + 'and can be rearmed', async () => {
            pilot(pilotSave(['plain', 'fitted', 'empty']));
            const { escorts: kept } = await start(without, { loadAnyway: true });
            const [plain, fitted, empty] = await fly(without, kept);
            expect(plain.moved).toBeGreaterThan(100);
            expect(fitted.moved).toBeGreaterThan(100);
            expect(empty.moved).toBeGreaterThan(100);
            // What was left off no longer counts, and the rest is there.
            expect(fitted.outfits.filter(id => id.startsWith(PLUGIN)))
                .toEqual([]);
            expect(fitted.outfits).toContain(LAUNCHER);
            expect(fitted.weapons).toContain(SYNTHETIC.weapons.missile);
            expect(fitted.weapons).not.toContain(PLUGIN_IDS.weapon);
            // A turret left off no longer fires, though the weapon it
            // mounted is installed.
            expect(empty.weapons).not.toContain(SYNTHETIC.weapons.turret);
            expect(fitted.ammoStock).toEqual([]);
            expect(fitted.shield.max).toBe(plain.shield.max);
            expect(fitted.shield.current).toBeLessThanOrEqual(plain.shield.max);
        }, 60_000);

    it('covers ammunition that is only in what the escort is rearmed to, '
        + 'which fails the lift-off', async () => {
            const [plain] = JSON.parse(JSON.stringify(escorts)) as SavedEscort[];
            const marker = plain.entity.components
                .find(([name]) => name === PlayerEscortComponent.name)!;
            marker[1] = { ...marker[1] as object,
                ammoStock: [[PLUGIN_IDS.missileAmmo, 3]] };
            await expectAsync(fly(without, [plain]))
                .toBeRejectedWithError(/Lost Works:302/);
            pilot(pilotSave([], { escorts: [plain] }));
            expect(quarantineOnEntryFailure(await refusal(without)))
                .toContain(PLUGIN_IDS.missileAmmo);
            const { escorts: kept } = await start(without, { loadAnyway: true });
            const [flown] = await fly(without, kept);
            expect(flown.ammoStock).toEqual([]);
            expect(flown.moved).toBeGreaterThan(100);
        }, 60_000);

    it('Load Anyway lets go an escort whose ship is missing, and its '
        + 'fighters, and keeps the others', async () => {
            pilot(pilotSave(['plain', 'carrier', 'fighter']));
            const { escorts: kept } = await start(without, { loadAnyway: true });
            expect(kept.map(e => e.uuid)).toEqual(['plain']);
            // The escort nothing is missing from is exactly as it was.
            expect(kept[0]).toEqual(escorts[0]);
        });

    it('keeps an escort that is no fighter although it flew under one that '
        + 'is let go', async () => {
            const list = JSON.parse(JSON.stringify(escorts)) as SavedEscort[];
            const plain = list.find(e => e.uuid === 'plain')!;
            const marker = plain.entity.components
                .find(([name]) => name === PlayerEscortComponent.name)!;
            marker[1] = { ...marker[1] as object, parent: 'carrier' };
            pilot(pilotSave([], { escorts:
                [plain, list.find(e => e.uuid === 'carrier')!] }));
            const { escorts: kept } = await start(without, { loadAnyway: true });
            expect(kept.map(e => e.uuid)).toEqual(['plain']);
            expect((await fly(without, kept))[0].moved).toBeGreaterThan(100);
        }, 60_000);

    describe('through a rewind', () => {
        const parse = (text: string) => JSON.parse(text) as unknown as object;
        const labels = (saveKey: string) =>
            loadHistory(saveKey)!.checkpoints.map(c => c.label);
        const LOADED = `Loaded anyway without "${PLUGIN}"`;

        /** Departed with 'plain', took 'fitted' on in flight, loaded that
         * anyway, and flew on without the plug-in's content. */
        async function flownOn() {
            const { id, saveKey } = pilot(pilotSave(['plain']));
            recordCheckpoint(saveKey, JSON.parse(stored.get(saveKey)!),
                { label: 'Departed Port', kind: 'depart' });
            const full = pilotSave(['plain', 'fitted'], { credits: 777 });
            stored.set(saveKey, full);
            const { escorts: kept } = await start(without, { loadAnyway: true });
            stored.set(saveKey, pilotSave([], { escorts: kept, credits: 778 }));
            return { id, saveKey, full };
        }

        it('Open Pilot going back to the last departure keeps the save as '
            + 'it was before the load', async () => {
                const { id, saveKey, full } = await flownOn();
                await openPilot(id, { atLastDeparture: true });
                expect(labels(saveKey)).toEqual(['Departed Port', LOADED,
                    'Before rewind', 'Rewound to: Departed Port']);
                expect(checkpointState(loadHistory(saveKey)!, 1) as object)
                    .toEqual(parse(full));
                // And rewinding there, plug-in back, returns the escort.
                expect(await rewindPilotSave(saveKey, 1)).toBeTrue();
                expect((await start(withPlugin)).escorts)
                    .toEqual(escorts.slice(0, 2));
            });

        it('a rewind chosen in the history keeps it, once however often',
            async () => {
                const { saveKey, full } = await flownOn();
                for (let i = 0; i < 3; i++) {
                    expect(await rewindPilotSave(saveKey, 0)).toBeTrue();
                    stored.set(saveKey, full);
                    await start(without, { loadAnyway: true });
                }
                expect(await rewindPilotSave(saveKey, 0)).toBeTrue();
                expect(labels(saveKey)).toEqual(['Departed Port', LOADED,
                    'Before rewind', 'Rewound to: Departed Port']);
                expect(checkpointState(loadHistory(saveKey)!, 1) as object)
                    .toEqual(parse(full));
            });

        it('still goes back past a load whose patch no longer applies',
            async () => {
                const { saveKey } = await flownOn();
                const history = loadHistory(saveKey)!;
                history.checkpoints[1].patch =
                    [{ op: 'replace', path: '/no/where', value: 1 }];
                stored.set(historyKeyFor(saveKey), encodeHistory(history));
                expect(await rewindPilotSave(saveKey, 0)).toBeTrue();
                expect(labels(saveKey)[0]).toBe('Departed Port');
            });
    });

    it('sets a history that no longer applies aside, and loads anyway with '
        + 'what can still be read of it', async () => {
            const { saveKey } = pilot(pilotSave(['fitted']));
            const save = JSON.parse(stored.get(saveKey)!);
            const damage = (credits: number) => {
                const history = appendCheckpoint(appendCheckpoint(undefined,
                    save, { label: 'a' }), { ...save, version: credits },
                    { label: 'b' });
                history.checkpoints[1].patch =
                    [{ op: 'replace', path: '/no/where', value: credits }];
                const text = encodeHistory(history);
                stored.set(historyKeyFor(saveKey), text);
                return text;
            };
            const aside = historyQuarantineKeyFor(saveKey);
            const first = damage(1);
            await start(without, { loadAnyway: true });
            expect(stored.get(aside)).toBe(first);
            expect(loadHistory(saveKey)!.checkpoints.map(c => c.label))
                .toEqual(['a', SALVAGED_LABEL,
                    `Loaded anyway without "${PLUGIN}"`]);
            expect(checkpointState(loadHistory(saveKey)!, 2) as object)
                .toEqual(save as object);
            // A second one does not take the first one's place.
            const second = damage(2);
            await start(without, { loadAnyway: true });
            expect(stored.get(aside)).toBe(first);
            expect(stored.get(`${aside}:2`)).toBe(second);
            removeHistory(saveKey);
            expect([...stored.keys()].filter(k => k.includes(':history')))
                .toEqual([]);
        });

    it('does not replace a damaged history that cannot be set aside',
        async () => {
            const { saveKey } = pilot(pilotSave(['fitted']));
            const history = appendCheckpoint(undefined,
                JSON.parse(stored.get(saveKey)!), { label: 'a' });
            history.checkpoints[0].patch =
                [{ op: 'replace', path: '/no/where', value: 1 }];
            stored.set(historyKeyFor(saveKey), encodeHistory(history));
            const before = new Map(stored);
            const set = localStorage.setItem.bind(localStorage);
            localStorage.setItem = (k, v) => {
                if (!k.endsWith(':quarantine')) { set(k, v); }
            };
            await expectAsync(start(without, { loadAnyway: true }))
                .toBeRejectedWithError(LoadAnywayNotRecordedError);
            expect(stored).toEqual(before);
        });

    it('is refused when a storage takes the entry without a word and does '
        + 'not have it', async () => {
            const { saveKey } = pilot(pilotSave(['fitted']));
            localStorage.setItem = () => { /* swallowed */ };
            await expectAsync(start(without, { loadAnyway: true }))
                .toBeRejectedWithError(LoadAnywayNotRecordedError);
            expect(stored.has(historyKeyFor(saveKey))).toBeFalse();
        });

    it('gives it all back once the plug-in is, by rewinding to the load',
        async () => {
            const all = ['plain', 'fitted', 'empty', 'carrier', 'fighter'];
            const { saveKey } = pilot(pilotSave(all));
            const { escorts: kept } = await start(without, { loadAnyway: true });
            // The session's first save is written over the pilot's.
            stored.set(saveKey, pilotSave([], { escorts: kept }));
            // A rewind WITHOUT the plug-in is refused like any other entry.
            const history = loadHistory(saveKey)!;
            expect(history.checkpoints.map(c => c.label))
                .toEqual([`Loaded anyway without "${PLUGIN}"`]);
            expect(await rewindPilotSave(saveKey, 0)).toBeTrue();
            expect(quarantineOnEntryFailure(await refusal(without)))
                .toContain(PLUGIN);
            // With it, the whole fleet is back and flies.
            const { escorts: back } = await start(withPlugin);
            expect(back).toEqual(escorts);
            const flown = await fly(withPlugin, back);
            expect(flown.length).toBe(5);
            expect(flown[1].moved).toBeGreaterThan(100);
            expect(flown[1].outfits).toContain(PLUGIN_IDS.capacitor);
            expect(flown[1].shield.max).toBeGreaterThan(flown[0].shield.max);
        }, 60_000);

    it('is refused again, and recorded once, when the entry failed or the '
        + 'page was reloaded before the first save', async () => {
            const { saveKey } = pilot(pilotSave(['fitted']));
            await start(without, { loadAnyway: true });
            expect(quarantineOnEntryFailure(await refusal(without)))
                .toContain(PLUGIN);
            await start(without, { loadAnyway: true });
            expect(loadHistory(saveKey)!.checkpoints.length).toBe(1);
            // A checkpoint of the same save under another name is no record
            // of the load.
            recordCheckpoint(saveKey, JSON.parse(stored.get(saveKey)!),
                { label: 'Departed Port', kind: 'depart' });
            await start(without, { loadAnyway: true });
            expect(loadHistory(saveKey)!.checkpoints.length).toBe(3);
            // The save flown since is another state, recorded on its own.
            stored.set(saveKey, pilotSave(['fitted'], { credits: 5 }));
            await start(without, { loadAnyway: true });
            expect(loadHistory(saveKey)!.checkpoints.length).toBe(4);
        });

    it('is refused for a pilot file imported without the plug-in', async () => {
        const text = exportPilot(pilot(pilotSave(['fitted'])).id)!;
        const imported = importPilot(text);
        expect(imported.ok).toBeTrue();
        if (!imported.ok) {
            return;
        }
        selectPilot(imported.pilot.id);
        const { saveKey } = imported.pilot;
        expect(quarantineOnEntryFailure(await refusal(without)))
            .toContain(PLUGIN_IDS.capacitor);
        await start(without, { loadAnyway: true });
        expect(JSON.stringify(checkpointState(loadHistory(saveKey)!, 0)))
            .toContain(PLUGIN_IDS.capacitor);
    });

    it('does not load, or change anything, when the history cannot be '
        + 'written', async () => {
            const { saveKey } = pilot(pilotSave(['fitted']));
            const before = new Map(stored);
            const set = localStorage.setItem.bind(localStorage);
            localStorage.setItem = (k, v) => {
                if (k.endsWith(':history')) {
                    throw new DOMException('full', 'QuotaExceededError');
                }
                set(k, v);
            };
            await expectAsync(start(without, { loadAnyway: true }))
                .toBeRejectedWithError(/could not be kept/);
            expect(stored).toEqual(before);
            // With room again it goes through.
            localStorage.setItem = set;
            await start(without, { loadAnyway: true });
            expect(loadHistory(saveKey)!.checkpoints.length).toBe(1);
        });

    it('opens without a notice when only a weapon derived from an installed '
        + 'outfit is gone, and derives it anew', async () => {
            const [plain] = JSON.parse(JSON.stringify(escorts)) as SavedEscort[];
            const weapons = plain.entity.components
                .find(([name]) => name === WeaponsStateComponent.name)!;
            const states = weapons[1] as [string, unknown][];
            const mounted = states.map(([id]) => id);
            states[0][0] = PLUGIN_IDS.weapon;
            pilot(pilotSave([], { escorts: [plain] }));
            const { escorts: kept } = await start(without);
            const [flown] = await fly(without, kept);
            expect(flown.weapons.sort()).toEqual(mounted.sort());
        }, 60_000);

    it('opens without a notice for what plays without the plug-in',
        async () => {
            const [plain, , , , fighter] =
                JSON.parse(JSON.stringify(escorts)) as SavedEscort[];
            const data = (escort: SavedEscort, name: string) => escort.entity
                .components.find(([key]) => key === name)![1] as object;
            Object.assign(data(plain, PlayerEscortComponent.name),
                { deal: { kind: 'upgrade', toShip: PLUGIN_IDS.carrier } });
            Object.assign(data(fighter, PlayerEscortComponent.name),
                { parent: leaderUuid });
            Object.assign(data(fighter, BayFighterComponent.name), {
                bayWeaponId: PLUGIN_IDS.weapon,
                ammoOutfit: PLUGIN_IDS.missileAmmo,
            });
            pilot(pilotSave([], {
                escorts: [plain, fighter],
                legalRecords: [[`${PLUGIN}:128`, -20]],
                ranks: [`${PLUGIN}:128`],
                discovery: [[`${PLUGIN}:128`, 2]],
                storedShips: [{
                    ship: PLUGIN_IDS.carrier, name: 'Lost Heron Warden',
                    outfits: [[PLUGIN_IDS.capacitor, 1]], cargo: [],
                    fuel: 100, storedAt: SYNTHETIC.planets.port,
                }],
            }));
            const { escorts: kept } = await start(without);
            for (const { moved } of await fly(without, kept)) {
                expect(moved).toBeGreaterThan(100);
            }
        }, 60_000);
});
