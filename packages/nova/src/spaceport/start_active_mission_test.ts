import 'jasmine';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { ActiveRanksComponent, ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MAX_ACTIVE_MISSIONS, missionCopyKeys,
    missionDataId, MissionsComponent, missionSlotKey,
} from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { MissionSession } from './mission_session.js';
import { MissionUniverse } from './mission_universe.js';

const BOUNTY = SYNTHETIC.missions.bounty;
const BOUNTY_NUMBER = BOUNTY.split(':')[1];

describe('mission slot keys', () => {
    it('keys the first copy by the mission id, then <id>/2, /3, ...', () => {
        const missions = new Map<string, unknown>();
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891');
        missions.set('nova:891', 1);
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891/2');
        missions.set('nova:891/2', 1);
        missions.set('nova:892', 1);
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891/3');
        // A freed slot is taken again, lowest first.
        missions.delete('nova:891');
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891');
        expect(missionCopyKeys(missions, 'nova:891')).toEqual(['nova:891/2']);
    });

    it('names the mission data from any copy key', () => {
        expect(missionDataId('nova:891')).toBe('nova:891');
        expect(missionDataId('nova:891/12')).toBe('nova:891');
        expect(missionDataId('Extra Outfits:1026/2')).toBe('Extra Outfits:1026');
        expect(missionDataId('missile things:570')).toBe('missile things:570');
    });
});

/**
 * Reference "`Sxxx` on a mission that is already active, and when its ships
 * come" (Forgejo #437, wave 56): `S` on an active mission starts ANOTHER
 * COPY of it, with ships of its own, until all 16 mission slots are in use,
 * then nothing. Whether `Axxx` removes one copy or all was NOT measured;
 * NovaJS removes all (mission_set_strings.ts).
 */
describe('an Sxxx on a mission that is already active (#437)', () => {
    async function docked() {
        const gameData = await getSyntheticGameData();
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        const entity = makeShip(await gameData.data.Ship.get(
            SYNTHETIC.ships.skiff));
        entity.components.set(GameDateComponent,
            { day: 3, month: 4, year: 1177 });
        entity.components.set(CreditsComponent, { credits: 1000 });
        entity.components.set(ControlBitsComponent, new Set());
        entity.components.set(ActiveRanksComponent, new Set());
        const session = await MissionSession.create(entity, gameData,
            universe, SYNTHETIC.planets.port);
        return { entity, session, universe };
    }

    it('starts another copy, keyed by its own slot', async () => {
        const { entity, session, universe } = await docked();
        session.runMissionSet(`S${BOUNTY_NUMBER} S${BOUNTY_NUMBER}`, 'nova');
        session.runMissionSet(`S${BOUNTY_NUMBER}`, 'nova');
        session.commit();
        const missions = entity.components.get(MissionsComponent)!;
        expect([...missions.keys()].sort())
            .toEqual([BOUNTY, `${BOUNTY}/2`, `${BOUNTY}/3`]);
        for (const [key, active] of missions) {
            // Each copy names itself, so its ships and cargo are its own.
            expect(active.id).toBe(key);
            // ...and its mission data is the mission's.
            expect(universe.getMission(key)?.id).toBe(BOUNTY);
            expect(active.shipObjective?.total).toBe(2);
        }
    });

    it('stops at the 16-slot cap', async () => {
        const { entity, session } = await docked();
        for (let i = 0; i < MAX_ACTIVE_MISSIONS + 4; i++) {
            session.runMissionSet(`S${BOUNTY_NUMBER}`, 'nova');
        }
        session.commit();
        const missions = entity.components.get(MissionsComponent)!;
        expect(missions.size).toBe(MAX_ACTIVE_MISSIONS);
        expect(missionCopyKeys(missions, BOUNTY).length)
            .toBe(MAX_ACTIVE_MISSIONS);
    });

    it('Axxx aborts every copy (UNMEASURED: one or all)', async () => {
        const { entity, session } = await docked();
        session.runMissionSet(
            `S${BOUNTY_NUMBER} S${BOUNTY_NUMBER} S${BOUNTY_NUMBER}`, 'nova');
        session.runMissionSet(`A${BOUNTY_NUMBER}`, 'nova');
        session.commit();
        expect(entity.components.get(MissionsComponent)!.size).toBe(0);
    });
});
