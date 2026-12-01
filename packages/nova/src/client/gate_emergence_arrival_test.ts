import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { GateArrivalComponent, gateEmergenceAngle } from '../nova_plugin/travel/index.js';
import { gateEmergenceArrival } from './system_entry.js';

/**
 * Matthew 2026-11-30: a mission's escort "should ... appear with me when
 * traveling through wormholes or hypergates ..., but instead, they fly in
 * from the edge of the system each time". On the original it comes out of
 * the arrival gate with the player (reference "Mission escorts through
 * gates and wormholes, mescgate"). The player entity still holds its ORIGIN
 * station as it enters (GateArrivalSystem places it a tick later), so the
 * escort's place is the arrival gate itself, read from the game data.
 */
describe('gateEmergenceArrival', () => {
    function gameDataWith(id: string, position: [number, number],
        emergenceAngle: number | null) {
        const gameData = new MockGameData();
        gameData.data.Planet.map.set(id, {
            ...getDefaultPlanetData(), id, position,
            gate: { kind: 'hypergate', destinations: [], emergenceAngle },
        });
        return gameData;
    }

    function arriving(destinationSpob: string | null, randomDraw = 0.25,
        emergenceAngle: number | null = null) {
        const player = new Entity();
        player.components.set(GateArrivalComponent,
            { destinationSpob, emergenceAngle, randomDraw });
        return player;
    }

    it('is the arrival gate\'s centre, at rest, facing the destination\'s '
        + 'CustSndID direction, flagged as a gate arrival', async () => {
            const arrival = await gateEmergenceArrival(
                gameDataWith('nova:1404', [1200, -350], 120),
                arriving('nova:1404'), 'nova:1404');
            expect(arrival).toBeDefined();
            expect(arrival!.gate).toBeTrue();
            expect(arrival!.position.x).toBe(1200);
            expect(arrival!.position.y).toBe(-350);
            expect(arrival!.velocity.x).toBe(0);
            expect(arrival!.velocity.y).toBe(0);
            expect(arrival!.rotation.angle)
                .toBeCloseTo(gateEmergenceAngle(120, 0.25).angle, 9);
        });

    it('takes the player\'s replicated draw for a random-direction gate, as '
        + 'GateArrivalSystem does', async () => {
            const arrival = await gateEmergenceArrival(
                gameDataWith('nova:465', [0, 0], null),
                arriving('nova:465', 0.8), 'nova:465');
            expect(arrival!.rotation.angle)
                .toBeCloseTo(gateEmergenceAngle(null, 0.8).angle, 9);
        });

    it('falls back on the transit\'s arrival spöb when the marker names none',
        async () => {
            const arrival = await gateEmergenceArrival(
                gameDataWith('nova:484', [9800, 40], 0),
                arriving(null), 'nova:484');
            expect(arrival!.position.x).toBe(9800);
        });

    it('is undefined without a gate arrival marker (a hyperspace jump)',
        async () => {
            expect(await gateEmergenceArrival(
                gameDataWith('nova:1404', [0, 0], 120), new Entity(),
                'nova:1404')).toBeUndefined();
        });
});
