import 'jasmine';
import { getIntegrationGameData } from '../../communication/simulation_test_fixture.js';
import { MissionUniverse } from '../../spaceport/mission_universe.js';
import { makeMissionOffer, stellarInfoOf } from './index.js';

/**
 * The "150000 Renegade Bounty" report (Matthew's playtest, 2026-12-21):
 * stock mïsn nova:278 (TravelStel 20002, "random stellar of anybody but
 * govt 130", PickupMode 1) sent him to the Korell system, where he "had to
 * land on the planet" Korell — which is uninhabited, so never a 20002
 * draw.
 *
 * What the draw really froze in Korell was the working hypergate HG-V0b
 * (nova:1403, listed by both Korell copies, sÿst 414 "!b330" and 611
 * "b330"), which a mission can't be completed at. The original never draws
 * a gate (docs/reference_experiments.md, gatedest), so since that fix
 * nothing in the Korell system is a destination of this mission.
 */
describe('nova:278 Renegade Bounty destinations in the Korell system', () => {
    const KORELL_PLANETS = ['nova:407', 'nova:469'];
    const KORELL_SYSTEMS = new Set(['nova:414', 'nova:611']);
    const HG_V0B = 'nova:1403';

    /** A seeded LCG: the same draws every run. */
    function seeded(seed: number) {
        return () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
    }

    async function universe() {
        const gameData = await getIntegrationGameData();
        const loaded = MissionUniverse.shared(gameData);
        await loaded.load();
        return { gameData, universe: loaded };
    }

    it('never freezes the uninhabited planet Korell, in either story state',
        async () => {
            const { universe: u } = await universe();
            const mission = u.getMission('nova:278')!;
            expect(mission.travelStel).toBe(20002);
            const random = seeded(278);
            for (const bits of [new Set<number>([7]), new Set([7, 330])]) {
                const drawn = new Set<string>();
                for (const stellar of u.stellarCandidates
                    .filter(s => !s.uninhabited && s.canLand)) {
                    const context = {
                        stellar: stellarInfoOf(u.getPlanet(stellar.id)!),
                        stellarCandidates: u.stellarCandidates,
                        bits, shipId: 'nova:128', activeMissions: new Map(),
                        freeCargoSpace: 1000, random,
                        getGovt: (id: string) => u.getGovt(id),
                        currentDay: 0, systems: u.systemInfos,
                        systemIdOfStellar: (id: string) =>
                            u.systemIdOfPlanet(id, bits),
                    };
                    for (let i = 0; i < 20; i++) {
                        const offer = makeMissionOffer(mission, context);
                        if (offer?.travelPlanet) {
                            drawn.add(offer.travelPlanet);
                        }
                    }
                }
                expect(drawn.size).toBeGreaterThan(100);
                for (const planet of KORELL_PLANETS) {
                    expect(drawn.has(planet)).toBe(false);
                }
                // Every draw is inhabited and none is in Korell: HG-V0b,
                // the system's only port, is a gate.
                expect(drawn.has(HG_V0B)).toBe(false);
                for (const id of drawn) {
                    expect(u.getPlanet(id)!.flags.uninhabited)
                        .withContext(id).toBe(false);
                    expect(KORELL_SYSTEMS.has(u.systemIdOfPlanet(id, bits)!))
                        .withContext(id).toBe(false);
                }
            }
        });
});
