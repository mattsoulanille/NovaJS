import "jasmine";
import { Angle } from "nova_ecs/datatypes/angle";
import { Position } from "nova_ecs/datatypes/position";
import { Vector } from "nova_ecs/datatypes/vector";
import { Entity } from "nova_ecs/entity";
import { MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { World } from "nova_ecs/world";
import { getDefaultGovtData } from "novadatainterface/govt_data";
import { MockGameData } from "novadatainterface/mock_game_data";
import { getDefaultPlanetData } from "novadatainterface/planet_data";
import { getDefaultRankData, getDefaultRankFlags } from "novadatainterface/rank_data";
import { SimulationGameDataResource } from "../nova_plugin/core/index.js";
import { ActiveRanksComponent } from "../nova_plugin/ncb/index.js";
import { LegalRecordsComponent } from "../nova_plugin/reputation/index.js";
import {
    PlanetComponent, PlanetDataComponent, PlanetTargetComponent,
} from '../nova_plugin/travel/index.js';
import { ShipComponent } from "../nova_plugin/ship/index.js";
import { ControlledByComponent, PlayerEscortComponent, PlayerShipSelector } from "../nova_plugin/player/index.js";
import { CommunicatorResource } from "nova_ecs/plugins/multiplayer_plugin";
import { AnimationGraphicComponent } from "./animation_graphic_plugin.js";
import {
    GateAnimationComponent, GateAnimationPlugin, GateAnimationState,
    ARRIVAL_HOLD_MAX_STEP_MS, GateAnticipationResource, GateArrivalAnticipationEvent, GATE_ARRIVAL_HOLD_MS,
    GATE_ARRIVAL_SIGHTING_RADIUS, GATE_FRAME_MS, GATE_PICK_HOLD_MS,
    GATE_WORKING_FRAMES, openGateAtOnce,
    stepGateAnimation,
} from "./gate_animation_plugin.js";
import { LeaveGateMapEvent, OpenGateMapEvent } from "./gate_map_plugin.js";

const FRAMES = 42;

function makeState(): GateAnimationState {
    return { mode: 'closed', frame: 0, lastAdvance: 0 };
}

/** Reads the mode un-narrowed (TS otherwise narrows across mutating calls). */
const modeOf = (state: GateAnimationState): string => state.mode;

/** Advances the pure machine by one frame interval. */
function tick(state: GateAnimationState, wantOpen: boolean, now: number) {
    stepGateAnimation(state, wantOpen, FRAMES, now);
}

describe('stepGateAnimation', () => {
    it('idles closed and frozen while nothing wants it open', () => {
        const state = makeState();
        for (let t = 0; t < 20 * GATE_FRAME_MS; t += GATE_FRAME_MS) {
            tick(state, false, t);
            expect(state.mode).toBe('closed');
            expect(state.frame).toBe(0);
        }
    });

    it('plays forward when selected, then loops its last five frames in '
        + 'order (37-41 of the stock 42: reference "Hypergate emergence, '
        + 'wave 59" g1, matched frame by frame)', () => {
        const state = makeState();
        let now = 0;
        tick(state, true, now);
        expect(state.mode).toBe('opening');

        // The sequence advances one frame per interval, in order.
        const seen: number[] = [];
        while (state.mode === 'opening') {
            now += GATE_FRAME_MS;
            tick(state, true, now);
            seen.push(state.frame);
        }
        // Strictly forward, no skips, ending at the last frame.
        for (let i = 1; i < seen.length; i++) {
            expect(seen[i]).toBe(seen[i - 1] + 1);
        }
        expect(state.frame).toBe(FRAMES - 1);
        expect(state.mode).toBe('flicker');

        // The open gate runs 37, 38, 39, 40, 41, 37, ... one a frame time.
        const loop: number[] = [];
        for (let i = 0; i < 11; i++) {
            now += GATE_FRAME_MS;
            tick(state, true, now);
            loop.push(state.frame);
        }
        expect(loop).toEqual([37, 38, 39, 40, 41, 37, 38, 39, 40, 41, 37]);
        expect(state.mode).toBe('flicker');
    });

    it('steps one frame a 60 Hz tick: open in about 0.7 s, closed again '
        + 'in about 0.7 s (reference waves 59 and 60, 52-63 frames a '
        + 'second), however seldom it is stepped', () => {
        expect(GATE_FRAME_MS).toBeCloseTo(1000 / 60, 6);
        // Stepped at 60 fps.
        const state = makeState();
        let now = 1000;
        tick(state, true, now);
        let ticks = 0;
        while (state.mode === 'opening') {
            now += GATE_FRAME_MS;
            ticks++;
            tick(state, true, now);
        }
        expect(ticks).toBe(FRAMES - 1);
        expect(ticks * GATE_FRAME_MS).toBeCloseTo(683, 0);

        // Stepped at a choppy 4 fps, it keeps wall-clock pace: 0.25 s is 15
        // frames whatever the display rate.
        const slow = makeState();
        tick(slow, true, 0);
        tick(slow, true, 250);
        expect(slow.frame).toBe(15);
        tick(slow, true, 500);
        expect(slow.frame).toBe(30);
        tick(slow, true, 750);
        expect(slow.mode).toBe('flicker');
        tick(slow, false, 750);
        tick(slow, false, 1000);
        expect(slow.mode).toBe('closing');
        tick(slow, false, 1500);
        expect(slow.mode).toBe('closed');
        expect(slow.frame).toBe(0);
    });

    it('reverses from the current frame when deselected mid-opening', () => {
        const state = makeState();
        let now = 0;
        tick(state, true, now);
        // Open partway: advance 10 frames.
        for (let i = 0; i < 10; i++) {
            now += GATE_FRAME_MS;
            tick(state, true, now);
        }
        const reachedFrame = state.frame;
        expect(reachedFrame).toBe(10);

        // Deselect: the very next step flips to closing WITHOUT jumping.
        tick(state, false, now);
        expect(state.mode).toBe('closing');
        expect(state.frame).toBe(reachedFrame);

        // It steps backwards one frame per interval down to closed.
        const seen: number[] = [];
        while (state.mode === 'closing') {
            now += GATE_FRAME_MS;
            tick(state, false, now);
            seen.push(state.frame);
        }
        for (let i = 1; i < seen.length; i++) {
            expect(seen[i]).toBe(seen[i - 1] - 1);
        }
        expect(state.mode).toBe('closed');
        expect(state.frame).toBe(0);
    });

    it('resumes opening from the current frame when re-selected mid-close',
        () => {
        const state = makeState();
        let now = 0;
        tick(state, true, now);
        for (let i = 0; i < 20; i++) {
            now += GATE_FRAME_MS;
            tick(state, true, now);
        }
        // Close partway...
        tick(state, false, now);
        for (let i = 0; i < 5; i++) {
            now += GATE_FRAME_MS;
            tick(state, false, now);
        }
        const midFrame = state.frame;
        expect(state.mode).toBe('closing');
        expect(midFrame).toBe(15);
        // ...then re-select: opening resumes upward from where it is.
        tick(state, true, now);
        expect(state.mode).toBe('opening');
        expect(state.frame).toBe(midFrame);
        now += GATE_FRAME_MS;
        tick(state, true, now);
        expect(state.frame).toBe(midFrame + 1);
    });

    it('closes back down when deselected while flickering', () => {
        const state = makeState();
        let now = 0;
        tick(state, true, now);
        while (modeOf(state) !== 'flicker') {
            now += GATE_FRAME_MS;
            tick(state, true, now);
        }
        tick(state, false, now);
        expect(modeOf(state)).toBe('closing');
        while (modeOf(state) === 'closing') {
            now += GATE_FRAME_MS;
            tick(state, false, now);
        }
        expect(modeOf(state)).toBe('closed');
        expect(state.frame).toBe(0);
    });

    it('does nothing for single-frame (static) gates', () => {
        const state = makeState();
        stepGateAnimation(state, true, 1, GATE_FRAME_MS);
        expect(state.mode).toBe('closed');
        expect(state.frame).toBe(0);
        openGateAtOnce(state, 1, GATE_FRAME_MS);
        expect(state.mode).toBe('closed');
    });

    it('openGateAtOnce starts the working loop from closed, opening or '
        + 'closing, and leaves a working gate\'s rhythm alone', () => {
        for (const mode of ['closed', 'opening', 'closing'] as const) {
            const state: GateAnimationState =
                { mode, frame: mode === 'closed' ? 0 : 12, lastAdvance: 0 };
            openGateAtOnce(state, FRAMES, 500);
            expect(state.mode).toBe('flicker');
            expect(state.frame).toBe(FRAMES - GATE_WORKING_FRAMES);
            expect(state.lastAdvance).toBe(500);
        }
        const working: GateAnimationState =
            { mode: 'flicker', frame: FRAMES - 2, lastAdvance: 460 };
        openGateAtOnce(working, FRAMES, 500);
        expect(working).toEqual(
            { mode: 'flicker', frame: FRAMES - 2, lastAdvance: 460 });
    });
});

/**
 * ECS-level trigger tests: a tiny display-less world with a fake gate whose
 * "graphic" is just a frames/frame record, driven by a manually-advanced
 * clock.
 */
describe('GateAnimationSystem triggers', () => {
    const GATE_UUID = 'planet gate';
    let world: World;
    let time: { time: number, delta_ms: number, delta_s: number, frame: number };
    let sprite: { frames: number, frame: number,
        pixiSprite: { visible: boolean } };

    beforeEach(async () => {
        world = new World('gate animation test');
        time = { time: 0, delta_ms: 16, delta_s: 0.016, frame: 0 };
        world.resources.set(TimeResource, time);
        await world.addPlugin(GateAnimationPlugin);

        sprite = { frames: FRAMES, frame: 0, pixiSprite: { visible: true } };
        const gate = new Entity('gate');
        gate.components.set(PlanetComponent, { id: 'nova:1401' });
        gate.components.set(PlanetDataComponent, {
            ...getDefaultPlanetData(),
            gate: { kind: 'hypergate', destinations: [], emergenceAngle: 120 },
        });
        gate.components.set(AnimationGraphicComponent,
            { sprites: new Map([['base', sprite]]) } as never);
        gate.components.set(MovementStateComponent, {
            position: new Position(0, 0), velocity: new Vector(0, 0),
            rotation: new Angle(0), accelerating: 0, turnBack: false,
            turning: 0,
        });
        world.entities.set(GATE_UUID, gate);
    });

    function step(ms = GATE_FRAME_MS) {
        time.time += ms;
        time.delta_ms = ms;
        time.delta_s = ms / 1000;
        world.step();
    }

    function gateState() {
        return world.entities.get(GATE_UUID)!.components
            .get(GateAnimationComponent)!;
    }

    it('stays closed, DRAWN as its closed frame 0, with no selection and '
        + 'no arrival (reference "Hypergates, wave 30", finding 5)', () => {
        for (let i = 0; i < 10; i++) {
            step();
            expect(sprite.pixiSprite.visible).toBeTrue();
            expect(sprite.frame).toBe(0);
        }
        expect(gateState().mode).toBe('closed');
        expect(sprite.frame).toBe(0);
    });

    it("opens while any ship's landing target is the gate, closes after",
        () => {
        const ship = new Entity('ship');
        ship.components.set(PlanetTargetComponent, { target: GATE_UUID });
        world.entities.set('ship uuid', ship);

        for (let i = 0; i < 6; i++) {
            step();
        }
        expect(gateState().mode).toBe('opening');
        expect(sprite.frame).toBeGreaterThan(0);
        // Drawn from the moment it starts opening...
        expect(sprite.pixiSprite.visible).toBeTrue();

        // Deselect: it reverses back down to closed.
        ship.components.set(PlanetTargetComponent, { target: undefined });
        step();
        expect(gateState().mode).toBe('closing');
        // ...through the closing sequence (GUESS)...
        expect(sprite.pixiSprite.visible).toBeTrue();
        for (let i = 0; i < FRAMES + 2; i++) {
            step();
        }
        expect(gateState().mode).toBe('closed');
        expect(sprite.frame).toBe(0);
        // ...and still drawn, as the closed sprite, once it is closed.
        expect(sprite.pixiSprite.visible).toBeTrue();
    });

    it('ignores a PLAYER without access to a locked gate, opens for one '
        + 'holding the unlocking rank, and still opens for NPC selections',
        async () => {
        // A stock working gate: MinStatus 32767 under the Hypergate govt,
        // unlocked only by a rank carrying 0x0200 for that govt.
        const gameData = new MockGameData();
        const govt = { ...getDefaultGovtData(), id: 'nova:183' };
        gameData.data.Govt.map.set('nova:183', govt);
        await gameData.data.Govt.get('nova:183');
        const rank = {
            ...getDefaultRankData(), id: 'nova:147', affilGovt: 'nova:183',
            rankFlags: {
                ...getDefaultRankFlags(), canAlwaysLandOnGovtStellars: true,
            },
        };
        gameData.data.Rank.map.set('nova:147', rank);
        await gameData.data.Rank.get('nova:147');
        world.resources.set(SimulationGameDataResource, gameData);
        const gate = world.entities.get(GATE_UUID)!;
        gate.components.set(PlanetDataComponent, {
            ...gate.components.get(PlanetDataComponent)!,
            govt: 'nova:183', minStatus: 32767,
        });

        // A player (has a legal record) without the rank: the gate ignores
        // their selection (even a stale clearance).
        const player = new Entity('player');
        player.components.set(PlanetTargetComponent,
            { target: GATE_UUID, cleared: GATE_UUID });
        player.components.set(LegalRecordsComponent, new Map());
        world.entities.set('player uuid', player);
        for (let i = 0; i < 5; i++) {
            step();
        }
        expect(gateState().mode).toBe('closed');
        expect(sprite.frame).toBe(0);

        // Grant the rank: it opens.
        player.components.set(ActiveRanksComponent, new Set(['nova:147']));
        step();
        step();
        expect(gateState().mode).toBe('opening');

        // An NPC (no legal record) selecting it opens it as before.
        world.entities.delete('player uuid');
        const npc = new Entity('npc');
        npc.components.set(PlanetTargetComponent, { target: GATE_UUID });
        world.entities.set('npc uuid', npc);
        for (let i = 0; i < FRAMES + 2; i++) {
            step();
        }
        expect(gateState().mode).not.toBe('closed');
    });

    it('stays closed for a PLAYER that has only requested the gate, and '
        + 'opens once it holds the clearance (reference "Hypergate `l` '
        + 'range and the request lines, wave 29")', () => {
        const player = new Entity('player');
        player.components.set(PlanetTargetComponent, { target: GATE_UUID });
        player.components.set(LegalRecordsComponent, new Map());
        world.entities.set('player uuid', player);
        for (let i = 0; i < 5; i++) {
            step();
        }
        expect(gateState().mode).toBe('closed');
        // Closed, but drawn (the idle sprite).
        expect(sprite.pixiSprite.visible).toBeTrue();
        expect(sprite.frame).toBe(0);

        // A clearance held at ANOTHER stellar does not count.
        player.components.set(PlanetTargetComponent,
            { target: GATE_UUID, cleared: 'planet nova:128' });
        for (let i = 0; i < 5; i++) {
            step();
        }
        expect(gateState().mode).toBe('closed');

        player.components.set(PlanetTargetComponent,
            { target: GATE_UUID, cleared: GATE_UUID });
        step();
        step();
        expect(gateState().mode).toBe('opening');
        expect(sprite.pixiSprite.visible).toBeTrue();
    });

    it('is drawn fully OPEN from the first step of an announced arrival '
        + '(reference "Hypergate emergence, wave 59": the stock gate stood '
        + 'open from the third recorded frame of the new system)', () => {
        // The browser announces the arrival before this world's first
        // step, so the gate has no animation state yet.
        world.resources.set(CommunicatorResource,
            { uuid: 'local peer' } as never);
        world.emit(GateArrivalAnticipationEvent, { spob: 'nova:1401' });
        step();
        expect(gateState().mode).toBe('flicker');
        expect(sprite.frame).toBeGreaterThanOrEqual(FRAMES - GATE_WORKING_FRAMES);
        expect(sprite.pixiSprite.visible).toBeTrue();
        // It stays open while the room join runs, however long, until the
        // player's ship is in the world...
        for (let i = 0; i < 2 * GATE_ARRIVAL_HOLD_MS / GATE_FRAME_MS; i++) {
            step();
            expect(gateState().mode).toBe('flicker');
        }
        const own = new Entity('own ship');
        own.components.set(ShipComponent, { id: 'nova:128' });
        own.components.set(MovementStateComponent, {
            position: new Position(0, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        own.components.set(ControlledByComponent,
            { peerId: 'local peer' } as never);
        world.entities.set('own uuid', own);
        // ...and from then, its escort's arrival a moment later changing
        // nothing, it works through frames 37-41, never dipping into the
        // opening sequence, for the whole hold...
        step();
        const escort = new Entity('own escort');
        escort.components.set(ShipComponent, { id: 'nova:158' });
        escort.components.set(MovementStateComponent, {
            position: new Position(0, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        escort.components.set(PlayerEscortComponent,
            { player: 'own uuid', deal: { kind: 'none' } } as never);
        world.entities.set('own escort uuid', escort);
        const drawn = new Set<number>();
        const holdSteps = Math.floor(GATE_ARRIVAL_HOLD_MS / GATE_FRAME_MS) - 3;
        for (let i = 0; i < holdSteps; i++) {
            step();
            expect(gateState().mode).toBe('flicker');
            drawn.add(sprite.frame);
        }
        expect([...drawn].sort()).toEqual([37, 38, 39, 40, 41]);
        // ...then the hold runs out and the closing sequence plays backwards
        // from open, frame by frame, down to the closed sprite.
        for (let i = 0; i < 4; i++) {
            step();
        }
        expect(gateState().mode).toBe('closing');
        const closing: number[] = [];
        while (gateState().mode === 'closing') {
            closing.push(sprite.frame);
            step();
        }
        expect(closing.length).toBeGreaterThanOrEqual(FRAMES - GATE_WORKING_FRAMES - 1);
        for (let i = 1; i < closing.length; i++) {
            expect(closing[i]).toBeLessThanOrEqual(closing[i - 1]);
        }
        expect(gateState().mode).toBe('closed');
        expect(sprite.frame).toBe(0);
    });

    it('does not let a stall while the new system loads eat the arrival '
        + 'hold', () => {
        step();
        const ship = new Entity('remote arrival');
        ship.components.set(ShipComponent, { id: 'nova:128' });
        ship.components.set(MovementStateComponent, {
            position: new Position(0, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        world.entities.set('remote uuid', ship);
        step();
        // 0.6 s with no frame: it counts as one ARRIVAL_HOLD_MAX_STEP_MS.
        step(600);
        expect(world.resources.get(GateAnticipationResource)!
            .get('nova:1401')).toBeCloseTo(GATE_ARRIVAL_HOLD_MS
                - GATE_FRAME_MS - ARRIVAL_HOLD_MAX_STEP_MS, 6);
        expect(gateState().mode).toBe('flicker');
    });

    it('opens at once for a ship that comes out while it is closing (another '
        + 'player after the hold ran out)', () => {
        step();
        const first = new Entity('first arrival');
        first.components.set(ShipComponent, { id: 'nova:128' });
        first.components.set(MovementStateComponent, {
            position: new Position(0, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        world.entities.set('first uuid', first);
        step();
        expect(gateState().mode).toBe('flicker');
        for (let i = 0;
            i < GATE_ARRIVAL_HOLD_MS / GATE_FRAME_MS + 10; i++) {
            step();
        }
        expect(gateState().mode).toBe('closing');
        expect(sprite.frame).toBeLessThan(FRAMES - 5);
        const later = new Entity('later arrival');
        later.components.set(ShipComponent, { id: 'nova:128' });
        later.components.set(MovementStateComponent, {
            position: new Position(0, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        world.entities.set('later uuid', later);
        step();
        expect(gateState().mode).toBe('flicker');
        expect(sprite.frame).toBeGreaterThanOrEqual(FRAMES - GATE_WORKING_FRAMES);
    });

    it('holds open behind the gate map while the player is docked, closes '
        + 'from open on Done (reference "Wave-24 leftovers, wave 25") and '
        + 'stays open a while after a pick', () => {
        // A cleared player flies in: the gate opens fully.
        const player = new Entity('player');
        player.components.set(PlanetTargetComponent, { target: GATE_UUID });
        world.entities.set('player uuid', player);
        for (let i = 0; i < FRAMES + 4; i++) {
            step();
        }
        expect(gateState().mode).toBe('flicker');

        // Docking takes the ship (and its landing target) out of the world
        // and opens the map: the gate stays open behind it.
        world.entities.delete('player uuid');
        const docked = new Entity('docked player');
        world.emit(OpenGateMapEvent,
            { gateSpob: 'nova:1401', systemId: 'nova:129', ship: docked });
        for (let i = 0; i < 100; i++) {
            step();
            expect(gateState().mode).toBe('flicker');
        }

        // Done with no pick: the ship lifts back off and the gate plays its
        // closing sequence from open.
        world.emit(LeaveGateMapEvent, { ship: docked, destinationSpob: null });
        step();
        step();
        expect(gateState().mode).toBe('closing');
        expect(sprite.frame).toBeGreaterThan(FRAMES - 10);
        for (let i = 0; i < FRAMES + 2; i++) {
            step();
        }
        expect(gateState().mode).toBe('closed');

        // Docked again, then a pick: the gate stays open while this world
        // lasts, but not for ever (a failed transit lifts off here).
        world.emit(OpenGateMapEvent,
            { gateSpob: 'nova:1401', systemId: 'nova:129', ship: docked });
        for (let i = 0; i < FRAMES + 4; i++) {
            step();
        }
        expect(gateState().mode).toBe('flicker');
        world.emit(LeaveGateMapEvent,
            { ship: docked, destinationSpob: 'nova:1404' });
        for (let i = 0; i < GATE_PICK_HOLD_MS / GATE_FRAME_MS - 2; i++) {
            step();
            expect(gateState().mode).toBe('flicker');
        }
        for (let i = 0; i < FRAMES + 6; i++) {
            step();
        }
        expect(gateState().mode).toBe('closed');
    });

    it('opens when a ship appears at its emergence point', () => {
        // Let the provider run once so the gate has animation state.
        step();
        const arriving = new Entity('arriving ship');
        arriving.components.set(ShipComponent, { id: 'nova:128' });
        // Ships emerge AT the gate's centre (wave 59) and coast out; this
        // peer first sees one a little way along its coast.
        arriving.components.set(MovementStateComponent, {
            position: new Position(40, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        world.entities.set('arriving uuid', arriving);
        step();
        // Fully open at once: the ship came out of an open gate.
        expect(gateState().mode).toBe('flicker');
        expect(sprite.frame).toBeGreaterThanOrEqual(FRAMES - GATE_WORKING_FRAMES);
        // The anticipation was recorded for this gate.
        expect(world.resources.get(GateAnticipationResource)!
            .has('nova:1401')).toBeTrue();
    });

    it("is not opened by the LOCAL player's own ship appearing on it (the "
        + "lift-off after Done, a pilot starting on the gate)", () => {
        world.resources.set(CommunicatorResource,
            { uuid: 'local peer' } as never);
        step();
        const at = () => ({
            position: new Position(0, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        // Marked as this peer's ship...
        const own = new Entity('own ship');
        own.components.set(ShipComponent, { id: 'nova:128' });
        own.components.set(MovementStateComponent, at());
        own.components.set(PlayerShipSelector, undefined);
        world.entities.set('own uuid', own);
        // ...or controlled by this peer, before the marker lands.
        const ownUnmarked = new Entity('own ship, unmarked');
        ownUnmarked.components.set(ShipComponent, { id: 'nova:128' });
        ownUnmarked.components.set(MovementStateComponent, at());
        ownUnmarked.components.set(ControlledByComponent,
            { peerId: 'local peer' } as never);
        world.entities.set('own unmarked uuid', ownUnmarked);
        for (let i = 0; i < 5; i++) {
            step();
        }
        expect(gateState().mode).toBe('closed');
        expect(sprite.frame).toBe(0);

        // Another peer's ship coming out there does open it.
        const remote = new Entity('remote ship');
        remote.components.set(ShipComponent, { id: 'nova:128' });
        remote.components.set(MovementStateComponent, at());
        remote.components.set(ControlledByComponent,
            { peerId: 'other peer' } as never);
        world.entities.set('remote uuid', remote);
        step();
        expect(gateState().mode).toBe('flicker');
    });

    it('stays closed for a ship that appears beyond the sighting radius',
        () => {
        step();
        const far = new Entity('far ship');
        far.components.set(ShipComponent, { id: 'nova:128' });
        far.components.set(MovementStateComponent, {
            position: new Position(GATE_ARRIVAL_SIGHTING_RADIUS + 50, 0),
            velocity: new Vector(0, 0), rotation: new Angle(0),
            accelerating: 0, turnBack: false, turning: 0,
        });
        world.entities.set('far uuid', far);
        step();
        step();
        expect(gateState().mode).toBe('closed');
    });
});
