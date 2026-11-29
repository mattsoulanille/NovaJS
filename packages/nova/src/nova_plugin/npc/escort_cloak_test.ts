import 'jasmine';
import { decodeCloakModVal } from 'novadatainterface/cloak_data';
import { getDefaultGovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import {
    getDefaultShipAICloakFlags, getDefaultShipAIFlags, getDefaultShipData,
    ShipAIFlags, ShipData,
} from 'novadatainterface/ship_data';
import { getDefaultSystemData } from 'novadatainterface/system_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { GovtComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import {
    ControlledByComponent, EscortCommandComponent, EscortCommandState,
} from '../player/index.js';
import {
    CloakActiveComponent, makeShip, ShieldComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import {
    ESCORT_CLOAK_LEAVE_DELAY_MS, ESCORT_CLOAK_OFF_DELAY_MS,
    ESCORT_CLOAK_ON_DELAY_MS, ESCORT_CLOAK_RANGE, escortCloakSwitchDelay,
    escortFollowsLeaderCloak, holdsFormation, stepEscortCloakSwitch,
} from './escort_cloak.js';
import { NpcComponent, NpcState } from './npc_component.js';
import { FormationComponent } from './npc_formation.js';

/**
 * Reference "Escort cloaking (escortcloak)" (docs/reference_experiments.md,
 * 2026-11-28): escorts with a cloaking device cloak with the player about
 * 0.7 s after it and decloak about 1.25 s after it; a hold order decloaks
 * them about 0.37 s later; called back they cloak again within about
 * 300 px; one without a device never cloaks; a 0x0800 hull is cloaked as
 * an escort throughout.
 */

const US = 'test:us';
const SYSTEM = 'test:system';
const CLOAK = 'test:cloak';
const LEADER = 'test:leader';
const CLOAKER = 'test:cloaker';
const PLAIN = 'test:plain';
const FLYING_CLOAKER = 'test:flying-cloaker';
const AREA_CLOAK = 'test:area-cloak';
const AREA_LEADER = 'test:area-leader';
const DRAIN_CLOAK = 'test:drain-cloak';
const DRAINER = 'test:drainer';

function hull(id: string, flags: Partial<ShipAIFlags>,
    outfits: Record<string, number>): ShipData {
    const base = getDefaultShipData();
    return {
        ...base, id, name: id, outfits, strength: 100,
        physics: {
            ...base.physics, speed: 300, acceleration: 300, turnRate: 6,
            armor: 1000, shield: 1000,
        },
        aiFlags: { ...getDefaultShipAIFlags(), ...flags },
    };
}

async function escortWorld(leaderHull = LEADER, playerLeader = false) {
    const gameData = new MockGameData();
    // The stock Wraith Cloaking Device's ModVal (oütf 266): 0x0002.
    gameData.data.Outfit.map.set(CLOAK, {
        ...getDefaultOutfitData(), id: CLOAK, name: CLOAK,
        cloak: decodeCloakModVal(0x0002),
    });
    // The experiment's XC Area Cloak (ModVal 0x1000).
    gameData.data.Outfit.map.set(AREA_CLOAK, {
        ...getDefaultOutfitData(), id: AREA_CLOAK, name: AREA_CLOAK,
        cloak: decodeCloakModVal(0x1000),
    });
    // The experiment's XC Drain Cloak: 8 shield a second.
    gameData.data.Outfit.map.set(DRAIN_CLOAK, {
        ...getDefaultOutfitData(), id: DRAIN_CLOAK, name: DRAIN_CLOAK,
        cloak: decodeCloakModVal(0x0802),
    });
    const flyingAround = {
        cloak: { ...getDefaultShipAICloakFlags(), whenFlyingAround: true },
    };
    for (const ship of [
        hull(LEADER, {}, { [CLOAK]: 1 }),
        hull(AREA_LEADER, {}, { [AREA_CLOAK]: 1 }),
        (() => {
            const drainer = hull(DRAINER, {}, { [DRAIN_CLOAK]: 1 });
            return {
                ...drainer, physics: {
                    ...drainer.physics, shield: 100, shieldRecharge: 0,
                },
            };
        })(),
        hull(CLOAKER, {}, { [CLOAK]: 1 }),
        hull(PLAIN, {}, {}),
        hull(FLYING_CLOAKER, flyingAround, { [CLOAK]: 1 }),
    ]) {
        gameData.data.Ship.map.set(ship.id, ship);
    }
    gameData.data.Govt.map.set(US, {
        ...getDefaultGovtData(), id: US, classes: [1], maxOdds: 1000,
    });
    gameData.data.System.map.set(SYSTEM, {
        ...getDefaultSystemData(), id: SYSTEM, planets: [],
    });
    const world = await makeSystem(SYSTEM, gameData, undefined,
        { npcs: false });

    async function addShip(uuid: string, hullId: string, x: number,
        extra: (ship: Entity) => void = () => { }) {
        const ship = makeShip(gameData.data.Ship.map.get(hullId)!);
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(x, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        ship.components.set(GovtComponent, { id: US });
        extra(ship);
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
        return ship;
    }
    // The leader stands in for the player: no brain, its cloak set by hand
    // as CloakControlSystem would.
    await addShip('leader', leaderHull, 0, (ship) => {
        if (playerLeader) {
            ship.components.set(ControlledByComponent, { peerId: 'peer' });
        }
    });
    let slot = 0;
    const addEscort = (uuid: string, hullId: string, x: number,
        command?: EscortCommandState) => addShip(uuid, hullId, x, (ship) => {
            ship.components.set(NpcComponent, {
                aiType: 3, departAt: Number.MAX_SAFE_INTEGER,
            } as NpcState);
            ship.components.set(FormationComponent,
                { leader: 'leader', slot: slot++ });
            if (command) {
                ship.components.set(EscortCommandComponent, command);
            }
        });
    return { world, addEscort };
}

function now(world: World) {
    return world.resources.get(TimeResource)!.time;
}

function cloaked(world: World, uuid: string) {
    return world.entities.get(uuid)?.components.get(CloakActiveComponent)
        ?.active === true;
}

function setLeaderCloak(world: World, active: boolean) {
    world.entities.get('leader')!.components.set(CloakActiveComponent,
        { active });
}

/** Runs until `predicate` holds (or `seconds` pass); returns the sim ms it
 * took, or undefined. */
function msUntil(world: World, seconds: number, predicate: () => boolean) {
    const start = now(world);
    while (now(world) < start + seconds * 1000) {
        world.step();
        if (predicate()) {
            return now(world) - start;
        }
    }
    return undefined;
}

describe('escorts cloak with their leader (reference escortcloak)', () => {
    describe('the rule', () => {
        const npc: NpcState = { aiType: 3 };
        it('holds formation on formation, defend and a targetless attack',
            () => {
                expect(holdsFormation(undefined, npc)).toBeTrue();
                expect(holdsFormation({ command: 'formation' }, npc))
                    .toBeTrue();
                expect(holdsFormation({ command: 'defend' }, npc)).toBeTrue();
                expect(holdsFormation({ command: 'attack' }, npc)).toBeTrue();
                expect(holdsFormation({ command: 'attack', target: 'x' }, npc))
                    .toBeFalse();
                expect(holdsFormation({ command: 'holdPosition' }, npc))
                    .toBeFalse();
                expect(holdsFormation({ command: 'returnToBay' }, npc))
                    .toBeFalse();
                expect(holdsFormation(undefined, { aiType: 3, mode: 'attack' }))
                    .toBeFalse();
            });

        it('follows a cloaked leader only in formation and in range', () => {
            expect(escortFollowsLeaderCloak(true, true, ESCORT_CLOAK_RANGE))
                .toBeTrue();
            expect(escortFollowsLeaderCloak(true, true,
                ESCORT_CLOAK_RANGE + 1)).toBeFalse();
            expect(escortFollowsLeaderCloak(true, false, 50)).toBeFalse();
            expect(escortFollowsLeaderCloak(false, true, 50)).toBeFalse();
        });

        it('switches after the delay of its cause, and a change of mind '
            + 'cancels it', () => {
                expect(escortCloakSwitchDelay(true, true))
                    .toBe(ESCORT_CLOAK_ON_DELAY_MS);
                expect(escortCloakSwitchDelay(false, false))
                    .toBe(ESCORT_CLOAK_OFF_DELAY_MS);
                expect(escortCloakSwitchDelay(false, true))
                    .toBe(ESCORT_CLOAK_LEAVE_DELAY_MS);
                const state: NpcState = { aiType: 3 };
                expect(stepEscortCloakSwitch(state, false, true, 700, 1000))
                    .toBeFalse();
                expect(state.cloakSwitchAt).toBe(1700);
                expect(stepEscortCloakSwitch(state, false, true, 700, 1699))
                    .toBeFalse();
                expect(stepEscortCloakSwitch(state, false, true, 700, 1700))
                    .toBeTrue();
                expect(state.cloakSwitchAt).toBeUndefined();
                stepEscortCloakSwitch(state, false, true, 700, 2000);
                expect(stepEscortCloakSwitch(state, false, false, 700, 2100))
                    .toBeFalse();
                expect(state.cloakSwitchAt).toBeUndefined();
            });
    });

    it('a device-carrying escort cloaks and decloaks with the leader, after '
        + 'the measured delays; one without a device never cloaks',
        async () => {
            const { world, addEscort } = await escortWorld();
            await addEscort('hired', CLOAKER, -60, { command: 'formation' });
            await addEscort('fleet', CLOAKER, 60);
            await addEscort('plain', PLAIN, -120, { command: 'formation' });
            msUntil(world, 2, () => false);
            expect(cloaked(world, 'hired')).toBeFalse();

            setLeaderCloak(world, true);
            const on = msUntil(world, 3, () => cloaked(world, 'hired'));
            expect(on).toBeGreaterThanOrEqual(ESCORT_CLOAK_ON_DELAY_MS - 20);
            expect(on).toBeLessThanOrEqual(ESCORT_CLOAK_ON_DELAY_MS + 40);
            expect(cloaked(world, 'fleet')).toBeTrue();
            msUntil(world, 2, () => false);
            expect(cloaked(world, 'plain')).toBeFalse();

            setLeaderCloak(world, false);
            const off = msUntil(world, 3, () => !cloaked(world, 'hired'));
            expect(off).toBeGreaterThanOrEqual(ESCORT_CLOAK_OFF_DELAY_MS - 20);
            expect(off).toBeLessThanOrEqual(ESCORT_CLOAK_OFF_DELAY_MS + 40);
            expect(cloaked(world, 'fleet')).toBeFalse();
        });

    it('a hold order decloaks it while the leader stays cloaked; called '
        + 'back it cloaks again within range', async () => {
            const { world, addEscort } = await escortWorld();
            const escort = await addEscort('hired', CLOAKER, -60,
                { command: 'formation' });
            setLeaderCloak(world, true);
            msUntil(world, 2, () => false);
            expect(cloaked(world, 'hired')).toBeTrue();

            escort.components.set(EscortCommandComponent,
                { command: 'holdPosition' });
            const off = msUntil(world, 2, () => !cloaked(world, 'hired'));
            expect(off).toBeGreaterThanOrEqual(
                ESCORT_CLOAK_LEAVE_DELAY_MS - 20);
            expect(off).toBeLessThanOrEqual(ESCORT_CLOAK_LEAVE_DELAY_MS + 40);

            // Far off and called back: visible until it is in range.
            escort.components.get(MovementStateComponent)!.position =
                new Position(-2000, 0);
            escort.components.set(EscortCommandComponent,
                { command: 'formation' });
            let farCloaked = false;
            const back = msUntil(world, 30, () => {
                const at = escort.components.get(MovementStateComponent)!
                    .position;
                if (cloaked(world, 'hired')) {
                    return true;
                }
                farCloaked ||= Math.abs(at.x) > ESCORT_CLOAK_RANGE + 50
                    && cloaked(world, 'hired');
                return false;
            });
            expect(back).toBeDefined();
            expect(farCloaked).toBeFalse();
            expect(Math.abs(escort.components.get(MovementStateComponent)!
                .position.x)).toBeLessThanOrEqual(ESCORT_CLOAK_RANGE + 50);
        });

    it('a 0x0800 escort is cloaked whatever its leader does', async () => {
        const { world, addEscort } = await escortWorld();
        const escort = await addEscort('wraith', FLYING_CLOAKER, -60,
            { command: 'formation' });
        msUntil(world, 2, () => false);
        expect(cloaked(world, 'wraith')).toBeTrue();
        setLeaderCloak(world, true);
        msUntil(world, 2, () => false);
        setLeaderCloak(world, false);
        msUntil(world, 3, () => false);
        expect(cloaked(world, 'wraith')).toBeTrue();
        escort.components.set(EscortCommandComponent,
            { command: 'holdPosition' });
        msUntil(world, 2, () => false);
        expect(cloaked(world, 'wraith')).toBeTrue();
    });

    it('an area cloak (0x1000) never cloaks a deviceless escort: it only '
        + 'shimmers, and an order out of formation ends that', async () => {
            const { world, addEscort } = await escortWorld(AREA_LEADER);
            const plain = await addEscort('plain', PLAIN, -60,
                { command: 'formation' });
            await addEscort('hired', CLOAKER, 60, { command: 'formation' });
            const shimmering = () =>
                plain.components.get(NpcComponent)!.areaCloak === true;
            msUntil(world, 1, () => false);
            expect(shimmering()).toBeFalse();
            setLeaderCloak(world, true);
            const on = msUntil(world, 3, shimmering);
            expect(on).toBeGreaterThanOrEqual(ESCORT_CLOAK_ON_DELAY_MS - 20);
            expect(on).toBeLessThanOrEqual(ESCORT_CLOAK_ON_DELAY_MS + 40);
            expect(cloaked(world, 'plain')).toBeFalse();
            // The device-carrying escort cloaks as under a plain cloak.
            expect(cloaked(world, 'hired')).toBeTrue();

            plain.components.set(EscortCommandComponent,
                { command: 'holdPosition' });
            expect(msUntil(world, 2, () => !shimmering())).toBeDefined();
            // Back in formation while the leader stays cloaked: not caught
            // again (only the cloak's onset catches an escort).
            plain.components.set(EscortCommandComponent,
                { command: 'formation' });
            msUntil(world, 3, () => false);
            expect(shimmering()).toBeFalse();
            // A fresh cloak catches it again.
            setLeaderCloak(world, false);
            msUntil(world, 1, () => false);
            setLeaderCloak(world, true);
            expect(msUntil(world, 3, shimmering)).toBeDefined();
            setLeaderCloak(world, false);
            expect(msUntil(world, 3, () => !shimmering())).toBeDefined();
        });

    it("an NPC fleet lead's area cloak cloaks its deviceless escorts "
        + 'outright; a plain cloak does not', async () => {
            const area = await escortWorld(AREA_LEADER);
            await area.addEscort('fleet', PLAIN, -60);
            setLeaderCloak(area.world, true);
            const on = msUntil(area.world, 3, () => cloaked(area.world, 'fleet'));
            expect(on).toBeGreaterThanOrEqual(ESCORT_CLOAK_ON_DELAY_MS - 20);
            expect(on).toBeLessThanOrEqual(ESCORT_CLOAK_ON_DELAY_MS + 40);
            setLeaderCloak(area.world, false);
            expect(msUntil(area.world, 3,
                () => !cloaked(area.world, 'fleet'))).toBeDefined();

            const plain = await escortWorld();
            await plain.addEscort('fleet', PLAIN, -60);
            setLeaderCloak(plain.world, true);
            msUntil(plain.world, 3, () => false);
            expect(cloaked(plain.world, 'fleet')).toBeFalse();
        });

    it("a held escort cloak drains its own device to 7 % and stays on",
        async () => {
            const { world, addEscort } = await escortWorld();
            const escort = await addEscort('drainer', DRAINER, -60,
                { command: 'formation' });
            setLeaderCloak(world, true);
            msUntil(world, 20, () => false);
            expect(cloaked(world, 'drainer')).toBeTrue();
            expect(escort.components.get(CloakActiveComponent)!.held)
                .toBeTrue();
            const shield = escort.components.get(ShieldComponent)!;
            expect(shield.current).toBeCloseTo(0.07 * shield.max, 6);
            setLeaderCloak(world, false);
            msUntil(world, 3, () => false);
            expect(cloaked(world, 'drainer')).toBeFalse();
            expect(escort.components.get(CloakActiveComponent)!.held)
                .toBeUndefined();
        });

    it("a mission escort in the player's formation (no order) is a "
        + "player's escort: it cloaks with a device, shimmers without "
        + '(GUESS)', async () => {
            const { world, addEscort } = await escortWorld(AREA_LEADER, true);
            const plain = await addEscort('mission', PLAIN, -60);
            await addEscort('mission-cloaker', CLOAKER, 60);
            setLeaderCloak(world, true);
            msUntil(world, 3, () => false);
            expect(cloaked(world, 'mission')).toBeFalse();
            expect(plain.components.get(NpcComponent)!.areaCloak).toBeTrue();
            expect(cloaked(world, 'mission-cloaker')).toBeTrue();
        });

    it('a plain cloak (no 0x1000) never shimmers a deviceless escort',
        async () => {
            const { world, addEscort } = await escortWorld();
            const plain = await addEscort('plain', PLAIN, -60,
                { command: 'formation' });
            setLeaderCloak(world, true);
            msUntil(world, 3, () => false);
            expect(plain.components.get(NpcComponent)!.areaCloak)
                .toBeUndefined();
        });
});
