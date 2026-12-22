import 'jasmine';
import { getIntegrationGameData } from '../../communication/simulation_test_fixture.js';
import { MissionSession, processEntityLanding } from '../../spaceport/mission_session.js';
import { MissionUniverse } from '../../spaceport/mission_universe.js';
import { offerSubstitutions } from '../../spaceport/mission_offers.js';
import { makeShip } from '../ship/index.js';
import { ControlBitsComponent } from '../ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../player/index.js';
import { acceptOffer, makeMissionOffer, MissionOffer, stellarInfoOf } from './index.js';
import { expandMissionText } from './mission_text.js';

/**
 * The "150000 Renegade Bounty" report (Matthew's playtest, 2026-12-21):
 * stock mïsn nova:278 (TravelStel 20002, "random stellar of anybody but
 * govt 130", PickupMode 1) sent him to the Korell system, where he "had to
 * land on the planet" Korell — which is uninhabited, so never a 20002
 * draw.
 *
 * What the draw really freezes in Korell is the working hypergate HG-V0b
 * (nova:1403, listed by both Korell copies, sÿst 414 "!b330" and 611
 * "b330"): a port by isPort, so the ranged branch draws it, like the other
 * 18 working gates (scripts/mission_destination_draws.mjs: about one draw
 * in ten for this mission). The planet Korell is never frozen, and landing
 * on it does not stand in for HG-V0b. Whether the original draws a working
 * hypergate is a separate measurement; these specs hold either way.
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
                // Every draw is inhabited; the only one in Korell (if the
                // gate stays eligible) is HG-V0b.
                for (const id of drawn) {
                    expect(u.getPlanet(id)!.flags.uninhabited)
                        .withContext(id).toBe(false);
                    const system = u.systemIdOfPlanet(id, bits)!;
                    if (KORELL_SYSTEMS.has(system)) {
                        expect(id).toBe(HG_V0B);
                    }
                }
            }
        });

    it('names HG-V0b in the Korell system in the briefing, and only a '
        + 'landing there picks up the cargo', async () => {
        const { gameData, universe: u } = await universe();
        const mission = u.getMission('nova:278')!;
        const start = await gameData.data.PlayerStart.get('nova:128');
        const shipData = await gameData.data.Ship.get(start.ship);
        async function pilotWithMission() {
            const entity = makeShip(shipData);
            entity.components.set(GameDateComponent, { ...start.date });
            entity.components.set(CreditsComponent, { credits: start.credits });
            entity.components.set(ControlBitsComponent, new Set([7]));
            const session = await MissionSession.create(
                entity, gameData, u, 'nova:128');
            return { entity, session };
        }

        // Draw from Earth until the offer freezes HG-V0b.
        const { session } = await pilotWithMission();
        const context = { ...session.machinery.offerContext(),
            random: seeded(1403) };
        let offer: MissionOffer | null = null;
        for (let i = 0; i < 20000 && offer?.travelPlanet !== HG_V0B; i++) {
            offer = makeMissionOffer(mission, context);
        }
        expect(offer?.travelPlanet).toBe(HG_V0B);
        expect(offer!.shipObjective?.systemId).toBe('nova:414');
        const brief = expandMissionText(mission.briefText,
            offerSubstitutions(u, 0, offer!, new Set([7])));
        expect(brief).toContain('has a base on HG-V0b in the Korell system');

        for (const [landAt, pickedUp] of [
            ['nova:407', false], ['nova:469', false], [HG_V0B, true],
        ] as const) {
            const { entity, session: accepting } = await pilotWithMission();
            acceptOffer(accepting.machinery, offer!, accepting.outfits);
            accepting.commit();
            await processEntityLanding(entity, gameData, u, landAt);
            const active = entity.components.get(MissionsComponent)!
                .get('nova:278')!;
            expect(active.travelDone).withContext(landAt).toBe(pickedUp);
            expect(active.cargoLoaded).withContext(landAt).toBe(pickedUp);
        }
    });
});
