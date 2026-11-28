import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { AggressionComponent } from '../combat/index.js';
import { BoardedComponent } from '../ship/index.js';
import { NpcComponent } from '../npc/index.js';
import {
    PlanetTargetComponent, StellarHaggleComponent, SystemVisitComponent,
} from '../travel/index.js';
import {
    TargetComponent, WeaponsState, WeaponsStateComponent,
} from '../ship/index.js';
import {
    clearPlayerTargetsForTransition, clearStaleReferences,
    forgetShotTimesForTransition, nextSystemVisit,
    prepareCarriedEntitiesForFreshWorld,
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
});
