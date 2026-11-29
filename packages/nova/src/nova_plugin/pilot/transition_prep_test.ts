import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { AggressionComponent } from '../combat/index.js';
import { BoardedComponent, DisabledComponent } from '../ship/index.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    JumpComponent, PlanetTargetComponent, StellarHaggleComponent,
    SystemVisitComponent,
} from '../travel/index.js';
import { SentHailComponent } from '../encounters/index.js';
import {
    TargetComponent, WeaponsState, WeaponsStateComponent,
} from '../ship/index.js';
import {
    CARRIED_CLOCK_LAPSED_MS, CarriedClockComponent,
    clearPlayerTargetsForTransition, clearStaleReferences,
    forgetShotTimesForTransition, nextSystemVisit,
    prepareCarriedEntitiesForFreshWorld, rebaseCarriedClock,
    stampCarriedClock,
} from './transition_prep.js';

/**
 * Issue #32: a uuid carried across a system transition names nothing in
 * the destination world (or, before the id prefix, the wrong thing), so
 * the references are dropped at the carry seam.
 */
describe('carried-entity preparation for a fresh world', () => {
    describe('the player', () => {
        it('arrives with no ship target and no stellar selected, like the '
            + 'original', () => {
                const player = new Entity('player');
                player.components.set(TargetComponent, { target: 'npc:7' });
                player.components.set(PlanetTargetComponent,
                    { target: 'planet nova:128' });
                clearPlayerTargetsForTransition(player);
                expect(player.components.get(TargetComponent))
                    .toEqual({ target: undefined });
                expect(player.components.get(PlanetTargetComponent))
                    .toEqual({ target: undefined });
            });

        it('gains no target component it did not have', () => {
            const player = new Entity('player');
            clearPlayerTargetsForTransition(player);
            expect(player.components.has(TargetComponent)).toBeFalse();
            expect(player.components.has(PlanetTargetComponent)).toBeFalse();
        });
    });

    describe('an escort', () => {
        function npcEscort() {
            const escort = new Entity('escort');
            escort.components.set(NpcComponent, {
                aiType: 2, mode: 'attack', aggressor: 'npc:3',
                boardTarget: 'npc:4', pacifiedFrom: 'npc:5', destination: 'planet x',
            });
            escort.components.set(TargetComponent, { target: 'npc:9' });
            return escort;
        }

        it('forgets a target and an aggressor that are not crossing with '
            + 'it', () => {
                const escort = npcEscort();
                clearStaleReferences(escort, new Set(['player']));
                expect(escort.components.get(TargetComponent))
                    .toEqual({ target: undefined });
                const npc = escort.components.get(NpcComponent)!;
                expect(npc.aggressor).toBeUndefined();
                expect(npc.boardTarget).toBeUndefined();
                expect(npc.pacifiedFrom).toBeUndefined();
                // Everything that is not a stale reference is untouched.
                expect(npc.aiType).toBe(2);
                expect(npc.mode).toBe('attack');
                expect(npc.destination).toBe('planet x');
            });

        it('keeps a reference INTO the batch for the remap to rewrite',
            () => {
                const escort = npcEscort();
                clearStaleReferences(escort,
                    new Set(['player', 'npc:9', 'npc:3']));
                expect(escort.components.get(TargetComponent))
                    .toEqual({ target: 'npc:9' });
                const npc = escort.components.get(NpcComponent)!;
                expect(npc.aggressor).toBe('npc:3');
                expect(npc.boardTarget).toBeUndefined();
            });

        it('does not rewrite an NPC brain that named nothing stale', () => {
            const escort = new Entity('escort');
            const brain = { aiType: 1, aggressor: 'player' };
            escort.components.set(NpcComponent, brain);
            clearStaleReferences(escort, new Set(['player']));
            expect(escort.components.get(NpcComponent)).toBe(brain);
        });

        it('drops the plunder dock timer with the board run it belonged '
            + 'to', () => {
                const escort = new Entity('escort');
                escort.components.set(NpcComponent, {
                    aiType: 3, mode: 'board', boardTarget: 'npc:4',
                    boardUntil: 61_000,
                });
                clearStaleReferences(escort, new Set(['player']));
                const npc = escort.components.get(NpcComponent)!;
                expect(npc.boardTarget).toBeUndefined();
                expect(npc.boardUntil).toBeUndefined();
                // A run INTO the batch keeps its timer (rebased later).
                const kept = new Entity('kept');
                kept.components.set(NpcComponent, {
                    aiType: 3, boardTarget: 'npc:4', boardUntil: 61_000,
                });
                clearStaleReferences(kept, new Set(['player', 'npc:4']));
                expect(kept.components.get(NpcComponent)!.boardUntil)
                    .toBe(61_000);
            });

        it('resets the plunder record: a jump is a life-segment boundary, '
            + 'and a stale boarder would otherwise ride a restored prize '
            + 'forever', () => {
                const escort = new Entity('prize');
                escort.components.set(BoardedComponent,
                    { boarder: 'old-player', plundered: true });
                clearStaleReferences(escort, new Set(['player']));
                expect(escort.components.has(BoardedComponent)).toBeFalse();
            });
    });

    describe('the whole batch', () => {
        it('clears the aggression tables, the player reticles and every '
            + 'out-of-batch reference in one pass', () => {
                const player = new Entity('player');
                player.components.set(AggressionComponent, new Map([
                    ['npc:1', { at: 0, damage: 0, hostile: true }]]));
                player.components.set(TargetComponent, { target: 'npc:1' });
                const carrier = new Entity('carrier');
                carrier.components.set(TargetComponent, { target: 'npc:2' });
                const fighter = new Entity('fighter');
                fighter.components.set(NpcComponent,
                    { aiType: 1, aggressor: 'carrier-uuid' });
                fighter.components.set(AggressionComponent, new Map([
                    ['npc:1', { at: 0, damage: 0, hostile: true }]]));
                prepareCarriedEntitiesForFreshWorld(player, 'player-uuid', [
                    { uuid: 'carrier-uuid', entity: carrier },
                    { uuid: 'fighter-uuid', entity: fighter },
                ]);
                expect(player.components.has(AggressionComponent)).toBeFalse();
                expect(player.components.get(TargetComponent))
                    .toEqual({ target: undefined });
                expect(carrier.components.get(TargetComponent))
                    .toEqual({ target: undefined });
                expect(fighter.components.has(AggressionComponent)).toBeFalse();
                // The fighter's grudge against its own carrier crosses with
                // both of them (and is remapped later).
                expect(fighter.components.get(NpcComponent)?.aggressor)
                    .toBe('carrier-uuid');
            });

        it('forgets every carried ship\'s last-shot times: they are on the '
            + 'clock of the world left (the Summer Bloom PD loop)', () => {
                const PD = 'Advanced Vell-os Beams:380';
                const GUN = 'nova:146';
                const player = new Entity('player');
                const before: WeaponsState = new Map([
                    [PD, { count: 1, firing: false, lastFired: 60400,
                        fireGroup: 'pointDefense' }],
                    [GUN, { count: 2, firing: true, target: 'npc:1' }],
                ]);
                player.components.set(WeaponsStateComponent, before);
                const escort = new Entity('escort');
                escort.components.set(WeaponsStateComponent, new Map([
                    [PD, { count: 1, firing: false, lastFired: 9000 }]]));
                prepareCarriedEntitiesForFreshWorld(player, 'player-uuid', [
                    { uuid: 'escort-uuid', entity: escort },
                ]);
                const after = player.components.get(WeaponsStateComponent)!;
                expect(after.get(PD))
                    .toEqual({ count: 1, firing: false,
                        fireGroup: 'pointDefense' });
                expect('lastFired' in after.get(PD)!).toBeFalse();
                // Everything else on the weapon is untouched.
                expect(after.get(GUN))
                    .toEqual({ count: 2, firing: true, target: 'npc:1' });
                expect(escort.components.get(WeaponsStateComponent)!.get(PD))
                    .toEqual({ count: 1, firing: false });
                // Set, never mutated: a snapshot holding the old map keeps
                // its stamp.
                expect(after).not.toBe(before);
                expect(before.get(PD)!.lastFired).toBe(60400);
            });

        it('leaves a ship whose weapons never fired as it was', () => {
            const player = new Entity('player');
            const weapons: WeaponsState = new Map([
                ['nova:146', { count: 1, firing: false }]]);
            player.components.set(WeaponsStateComponent, weapons);
            forgetShotTimesForTransition(player);
            expect(player.components.get(WeaponsStateComponent))
                .toBe(weapons);
            const bare = new Entity('bare');
            forgetShotTimesForTransition(bare);
            expect(bare.components.has(WeaponsStateComponent)).toBeFalse();
        });

        it('ends the system visit\'s planet bribe haggles: a withdrawal '
            + 'lasts until the pilot leaves the system (reference "R7 '
            + 'planet bribe withdrawal, wave 29")', () => {
                const player = new Entity('player');
                player.components.set(StellarHaggleComponent, new Map([
                    ['nova:128', { countered: false, withdrawn: true }],
                    ['nova:133', { countered: true, withdrawn: false }],
                ]));
                prepareCarriedEntitiesForFreshWorld(player, 'player-uuid',
                    []);
                expect(player.components.has(StellarHaggleComponent))
                    .toBeFalse();
                // A pilot who never haggled is left as he was.
                const clean = new Entity('clean');
                prepareCarriedEntitiesForFreshWorld(clean, 'clean-uuid', []);
                expect(clean.components.has(StellarHaggleComponent))
                    .toBeFalse();
            });

        it('advances the system-visit ordinal a planet\'s fresh bribe '
            + 'refusal is drawn by (reference "R7 planet bribe withdrawal, '
            + 'wave 30")', () => {
                const player = new Entity('player');
                // A pilot who has not crossed yet is on visit 0.
                prepareCarriedEntitiesForFreshWorld(player, 'player-uuid',
                    []);
                expect(player.components.get(SystemVisitComponent)).toBe(1);
                prepareCarriedEntitiesForFreshWorld(player, 'player-uuid',
                    []);
                expect(player.components.get(SystemVisitComponent)).toBe(2);
                expect(nextSystemVisit(undefined)).toBe(1);
                expect(nextSystemVisit(41)).toBe(42);
                // Junk or the very top wraps rather than going astray.
                expect(nextSystemVisit(Number.NaN)).toBe(1);
                expect(nextSystemVisit(Number.MAX_SAFE_INTEGER)).toBe(0);
            });
    });

    /**
     * Every world's clock starts at zero when its room does: the carried
     * timers keep their REMAINING DURATION across the crossing (THE
     * CARRIED CLOCK in transition_prep.ts). The old system here read
     * 600 s when the fleet left; the new one reads 2 s as it goes in.
     */
    describe('the carried clock', () => {
        const LEFT_AT = 600_000;
        const NOW = 2_000;

        function capturedPrize() {
            const escort = new Entity('prize');
            escort.components.set(NpcComponent, {
                aiType: 3, mode: 'attack', aggressor: 'player-uuid',
                // Deadlines still ahead of the old clock...
                until: LEFT_AT + 4_000,
                nextDecision: LEFT_AT + 250,
                departAt: LEFT_AT + 90_000,
                // ...and moments behind it.
                aggressorSince: LEFT_AT - 12_000,
                damageLoad: 0.4, damageLoadAt: LEFT_AT - 1_000,
                retreatSince: LEFT_AT - 3_000,
                distressAt: LEFT_AT - 20_000,
                cloakSwitchAt: LEFT_AT + 700,
            });
            escort.components.set(DisabledComponent,
                { repairAt: LEFT_AT + 30_000 });
            return escort;
        }

        it('stamps the player and every escort with the clock of the '
            + 'world left, at the gate', () => {
                const player = new Entity('player');
                const escort = capturedPrize();
                prepareCarriedEntitiesForFreshWorld(player, 'player-uuid',
                    [{ uuid: 'prize-uuid', entity: escort }], LEFT_AT);
                expect(player.components.get(CarriedClockComponent))
                    .toEqual({ leftAt: LEFT_AT });
                expect(escort.components.get(CarriedClockComponent))
                    .toEqual({ leftAt: LEFT_AT });
                // The gate itself moves no timer: only the simulation
                // knows the new clock.
                expect(escort.components.get(NpcComponent)!.until)
                    .toBe(LEFT_AT + 4_000);
            });

        it('keeps the first stamp on a batch prepared again (a held or '
            + 'failed transition): its timers are still on that clock',
            () => {
                const escort = capturedPrize();
                stampCarriedClock(escort, LEFT_AT);
                stampCarriedClock(escort, 9_999_999);
                stampCarriedClock(escort, undefined);
                expect(escort.components.get(CarriedClockComponent))
                    .toEqual({ leftAt: LEFT_AT });
                // With no world left, an unstamped entity's clock is
                // unknown.
                const restored = new Entity('restored');
                prepareCarriedEntitiesForFreshWorld(new Entity('p'), 'p', [
                    { uuid: 'restored', entity: restored }]);
                expect(restored.components.get(CarriedClockComponent))
                    .toEqual({});
            });

        it('carries every timer\'s remaining duration onto the new clock, '
            + 'and drops the marker', () => {
                const escort = capturedPrize();
                const before = escort.components.get(NpcComponent)!;
                const beforeDisabled =
                    escort.components.get(DisabledComponent)!;
                stampCarriedClock(escort, LEFT_AT);
                rebaseCarriedClock(escort, NOW);
                expect(escort.components.get(NpcComponent)).toEqual({
                    aiType: 3, mode: 'attack', aggressor: 'player-uuid',
                    until: NOW + 4_000,
                    nextDecision: NOW + 250,
                    departAt: NOW + 90_000,
                    aggressorSince: NOW - 12_000,
                    damageLoad: 0.4, damageLoadAt: NOW - 1_000,
                    retreatSince: NOW - 3_000,
                    distressAt: NOW - 20_000,
                    cloakSwitchAt: NOW + 700,
                });
                expect(escort.components.get(DisabledComponent))
                    .toEqual({ repairAt: NOW + 30_000 });
                expect(escort.components.has(CarriedClockComponent))
                    .toBeFalse();
                // Set, never mutated.
                expect(before.until).toBe(LEFT_AT + 4_000);
                expect(beforeDisabled.repairAt).toBe(LEFT_AT + 30_000);
            });

        it('carries the player\'s last hail to another player as old as it '
            + 'was: an hour-old hail is not replayed in the system entered',
            () => {
                const player = new Entity('player');
                player.components.set(SentHailComponent, {
                    to: 'other-player', message: 'greetings', seq: 3,
                    at: LEFT_AT - 3_600_000,
                });
                stampCarriedClock(player, LEFT_AT);
                rebaseCarriedClock(player, NOW);
                expect(player.components.get(SentHailComponent)).toEqual({
                    to: 'other-player', message: 'greetings', seq: 3,
                    at: NOW - 3_600_000,
                });
            });

        it('rebases the other carried stamps too', () => {
            const ship = new Entity('ship');
            ship.components.set(FormationComponent,
                { leader: 'player-uuid', slot: 0, dockAt: LEFT_AT + 500 });
            ship.components.set(JumpComponent, {
                stage: 'arriving', direction: 0, to: 'nova:129',
                stageStart: LEFT_AT - 200, departAt: LEFT_AT,
            });
            ship.components.set(PlanetTargetComponent, {
                target: undefined, cleared: 'nova:128',
                clearedUntil: LEFT_AT + 7_000,
            });
            stampCarriedClock(ship, LEFT_AT);
            rebaseCarriedClock(ship, NOW);
            expect(ship.components.get(FormationComponent)!.dockAt)
                .toBe(NOW + 500);
            expect(ship.components.get(JumpComponent)!.stageStart)
                .toBe(NOW - 200);
            expect(ship.components.get(JumpComponent)!.departAt).toBe(NOW);
            expect(ship.components.get(PlanetTargetComponent)!.clearedUntil)
                .toBe(NOW + 7_000);
        });

        it('leaves "never" and "at once" sentinels meaning what they did',
            () => {
                const ship = new Entity('ship');
                ship.components.set(NpcComponent,
                    { aiType: 1, departAt: 1e15 });
                ship.components.set(DisabledComponent, { repairAt: null });
                stampCarriedClock(ship, LEFT_AT);
                rebaseCarriedClock(ship, NOW);
                // MISSION_SHIP_NO_DEPART_MS: never.
                expect(ship.components.get(NpcComponent)!.departAt)
                    .toBe(1e15);
                // No repair system: never.
                expect(ship.components.get(DisabledComponent))
                    .toEqual({ repairAt: null });
                // departAt 0 ("leave at once", mission_accept.ts) is still
                // in the past on the new clock.
                const leaving = new Entity('leaving');
                leaving.components.set(NpcComponent,
                    { aiType: 1, departAt: 0 });
                stampCarriedClock(leaving, LEFT_AT);
                rebaseCarriedClock(leaving, NOW);
                expect(leaving.components.get(NpcComponent)!.departAt)
                    .toBeLessThanOrEqual(NOW);
            });

        it('treats every timer on an unknown clock (a restored save) as '
            + 'long lapsed', () => {
                const escort = capturedPrize();
                stampCarriedClock(escort, undefined);
                rebaseCarriedClock(escort, NOW);
                const npc = escort.components.get(NpcComponent)!;
                const lapsed = NOW - CARRIED_CLOCK_LAPSED_MS;
                expect(npc.until).toBe(lapsed);
                expect(npc.departAt).toBe(lapsed);
                expect(npc.distressAt).toBe(lapsed);
                expect(npc.cloakSwitchAt).toBe(lapsed);
                expect(npc.damageLoadAt).toBe(lapsed);
                expect(escort.components.get(DisabledComponent))
                    .toEqual({ repairAt: lapsed });
                expect(escort.components.has(CarriedClockComponent))
                    .toBeFalse();
            });

        it('leaves an entity that crossed no clock exactly as it is (a '
            + 'lift-off, a hire)', () => {
                const escort = capturedPrize();
                const npc = escort.components.get(NpcComponent);
                rebaseCarriedClock(escort, NOW);
                expect(escort.components.get(NpcComponent)).toBe(npc);
            });
    });
});
