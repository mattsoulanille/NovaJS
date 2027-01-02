import "jasmine";
import { WeaponData } from "novadatainterface/weapon_data";
import { WeaponsState } from "../nova_plugin/ship/index.js";
import {
    LOOP_GRACE_MS, LoopPlayback, LoopVoice, reconcileLoops, wantedWeaponLoops,
    weaponLoopWindowMs,
} from "./looping_sounds.js";

/** The Raven's Capacitor Pulse Laser: wëap 146, snd 225, Flags 0x0010. */
const PULSE_LASER = 'nova:146';
const PULSE_SOUND = 'nova:225';

function weapon(overrides: Partial<WeaponData> = {}): WeaponData {
    return {
        reload: 500, burstCount: 0, burstReload: 0,
        fireSimultaneously: false, loopSound: true, sound: PULSE_SOUND,
        guidance: 'beam', type: 'BeamWeaponData',
        ...overrides,
    } as WeaponData;
}

function weapons(entries: [string, Partial<{
    count: number, firing: boolean, lastFired: number,
}>][]): WeaponsState {
    return new Map(entries.map(([id, state]) => [id,
        { count: 1, firing: false, ...state }]));
}

describe('reconcileLoops', () => {
    it('starts what is wanted and stops what is not', () => {
        expect(reconcileLoops(new Set(['a', 'b']), new Set(['b', 'c'])))
            .toEqual({ start: ['a'], stop: ['c'] });
    });

    it('does nothing when the two agree', () => {
        expect(reconcileLoops(new Set(['a']), new Map([['a', 1]])))
            .toEqual({ start: [], stop: [] });
    });

    it('orders its plan by id, not by insertion order', () => {
        expect(reconcileLoops(new Set(['z', 'a', 'm']), new Set()).start)
            .toEqual(['a', 'm', 'z']);
    });
});

describe('wantedWeaponLoops', () => {
    const data = (map: Record<string, WeaponData>) =>
        (id: string) => map[id];

    it('wants the loop while the trigger is held and shots leave', () => {
        expect(wantedWeaponLoops(
            [weapons([[PULSE_LASER, { firing: true, lastFired: 1000 }]])],
            [], 1400, data({ [PULSE_LASER]: weapon() })))
            .toEqual(new Set([PULSE_SOUND]));
    });

    /**
     * The #355 report: "Sounds that loop when firing keep looping after
     * firing is done." The simulation never sends a stop for a weapon
     * loop — there is none to send — so the trigger's state is the stop.
     */
    it('drops the loop the moment the trigger is released', () => {
        expect(wantedWeaponLoops(
            [weapons([[PULSE_LASER, { firing: false, lastFired: 1000 }]])],
            [], 1001, data({ [PULSE_LASER]: weapon() })).size).toEqual(0);
    });

    it('drops the loop once shots stop, trigger held or not', () => {
        // A turret with no target, a weapon out of ammo: intent without
        // emission is silent.
        const reload = 500;
        const window = weaponLoopWindowMs(weapon({ reload }), 1);
        expect(window).toEqual(reload + LOOP_GRACE_MS);
        const state = [weapons([[PULSE_LASER,
            { firing: true, lastFired: 1000 }]])];
        const lookup = data({ [PULSE_LASER]: weapon({ reload }) });
        expect(wantedWeaponLoops(state, [], 1000 + window, lookup).size)
            .toEqual(1);
        expect(wantedWeaponLoops(state, [], 1000 + window + 1, lookup).size)
            .toEqual(0);
    });

    it('never loops a weapon that has not fired', () => {
        expect(wantedWeaponLoops(
            [weapons([[PULSE_LASER, { firing: true }]])],
            [], 1000, data({ [PULSE_LASER]: weapon() })).size).toEqual(0);
    });

    it('ignores weapons without the loop flag', () => {
        expect(wantedWeaponLoops(
            [weapons([[PULSE_LASER, { firing: true, lastFired: 1000 }]])],
            [], 1000, data({ [PULSE_LASER]: weapon({ loopSound: false }) }))
            .size).toEqual(0);
    });

    it('loops point defense without a held trigger', () => {
        expect(wantedWeaponLoops(
            [weapons([[PULSE_LASER, { firing: false, lastFired: 1000 }]])],
            [], 1010, data({
                [PULSE_LASER]: weapon({ guidance: 'pointDefenseBeam' }),
            })).size).toEqual(1);
    });

    /**
     * The Summer Bloom PD report: a ship whose point-defense beam last
     * fired at 60.4 s on an older system's clock jumped into a system
     * whose clock read 21.3 s. A shot stamped in the future is not a shot that
     * just left: no loop, for the owner or for anyone mirroring the ship.
     */
    it('never loops on a shot stamped later than now (another clock)',
        () => {
            const lookup = data({
                [PULSE_LASER]: weapon({ guidance: 'pointDefenseBeam' }),
            });
            const state = [weapons([[PULSE_LASER,
                { firing: false, lastFired: 60400 }]])];
            expect(wantedWeaponLoops(state, [], 21300, lookup).size)
                .toEqual(0);
            expect(wantedWeaponLoops(state, [], 60399, lookup).size)
                .toEqual(0);
            // The tick it really fired on is still a shot.
            expect(wantedWeaponLoops(state, [], 60400, lookup).size)
                .toEqual(1);
        });

    it('wants one loop per sound however many ships fire it', () => {
        const ships = [1, 2, 3].map(() => weapons([[PULSE_LASER,
            { firing: true, lastFired: 1000 }]]));
        expect([...wantedWeaponLoops(ships, [], 1000,
            data({ [PULSE_LASER]: weapon() }))]).toEqual([PULSE_SOUND]);
        expect([...wantedWeaponLoops(ships.slice(1), [], 1000,
            data({ [PULSE_LASER]: weapon() }))]).toEqual([PULSE_SOUND]);
    });

    it('wants the loops of every ship, and of every weapon of each', () => {
        const firing = { firing: true, lastFired: 1000 };
        expect(wantedWeaponLoops([weapons([['a', firing]]),
            weapons([['quiet', firing], ['b', firing], ['c', firing]])], [], 1000,
            data({ a: weapon({ sound: 'nova:1' }), b: weapon({ sound: 'nova:2' }),
                c: weapon({ sound: 'nova:3' }), quiet: weapon({ loopSound: false }) })))
            .toEqual(new Set(['nova:1', 'nova:2', 'nova:3']));
    });

    it('keeps a beam\'s loop while the beam exists', () => {
        expect(wantedWeaponLoops([], [{ sound: 'nova:232', loopSound: true }],
            0, data({}))).toEqual(new Set(['nova:232']));
        expect(wantedWeaponLoops([], [{ sound: 'nova:232', loopSound: false }],
            0, data({})).size).toEqual(0);
    });

    /**
     * "The launch fighter from bay weapon sound plays 6 times when I
     * launch four hayais" (Matthew, 2026-11-30). ARPIA's Hayai Bay
     * (arpia:255-258) is loop-flagged with snd 229 (0.58 s) and a 1.5 s
     * Reload: wanted for the whole held trigger + reload window, the loop
     * played a second iteration for every press held past the sample. A
     * bay's launches are one-shots (bay_plugin.ts); nothing loops.
     */
    it('never loops a fighter bay, loop flag and held trigger or not', () => {
        const hayaiBay = weapon({
            type: 'BayWeaponData', reload: 1500, sound: 'nova:229',
            loopSound: true,
        } as Partial<WeaponData>);
        const lookup = data({ 'arpia:255': hayaiBay });
        for (const now of [1000, 1600, 2400]) {
            expect(wantedWeaponLoops(
                [weapons([['arpia:255', { firing: true, lastFired: 1000 }]])],
                [], now, lookup).size).withContext(`at ${now}`).toEqual(0);
        }
        // The same data as a beam would loop: it is the bay that is exempt.
        expect(wantedWeaponLoops(
            [weapons([['arpia:255', { firing: true, lastFired: 1000 }]])],
            [], 1600, data({ 'arpia:255': weapon({
                reload: 1500, sound: 'nova:229',
            }) })).size).toEqual(1);
    });

    /**
     * The original never loops a loop-flagged PROJECTILE weapon either
     * (loopburst, 2026-12-02): the Hail Chaingun's shots play its sound
     * unless a copy is still playing. Its shots' own loop events do that
     * (sound_plugin.ts LoopReconcileSystem); no loop is derived.
     */
    it('never loops a projectile gun, loop flag and held trigger or not',
        () => {
            const hail = weapon({
                type: 'ProjectileWeaponData', guidance: 'frontQuadrant',
                reload: 0, burstCount: 10, burstReload: 500,
                sound: 'nova:205',
            } as Partial<WeaponData>);
            for (const now of [1000, 1010, 1400]) {
                expect(wantedWeaponLoops(
                    [weapons([['nova:155', { firing: true, lastFired: 1000 }]])],
                    [], now, data({ 'nova:155': hail })).size)
                    .withContext(`at ${now}`).toEqual(0);
            }
        });

    /**
     * Matthew (2026-12-02): "Does original nova have them continue to
     * play during the burst reload?" No (loopburst): the Polaron Cannon's
     * loop played out its iteration after each burst and was silent
     * through the 1 s burst reload, starting from the top at the next
     * burst. The window is the per-shot reload only.
     */
    it('lets a burst weapon\'s loop go in its burst reload, and shares out '
        + 'mounts', () => {
        expect(weaponLoopWindowMs(weapon({
            reload: 100, burstCount: 4, burstReload: 2000,
        }), 1)).toEqual(100 + LOOP_GRACE_MS);
        // The Polaron Cannon: Reload 0 (a beam every frame), BurstCount
        // 60, BurstReload 1 s.
        const polaron = weapon({
            reload: 0, burstCount: 60, burstReload: 1000, sound: 'nova:210',
        });
        // One original frame (its per-shot floor) plus the grace.
        expect(weaponLoopWindowMs(polaron, 1)).toBeCloseTo(100, 6);
        const state = (lastFired: number) => [weapons([['nova:141',
            { firing: true, lastFired }]])];
        const lookup = data({ 'nova:141': polaron });
        expect(wantedWeaponLoops(state(2000), [], 2000, lookup).size)
            .toEqual(1);
        // Trigger held, the burst over, its reload under way: let go.
        expect(wantedWeaponLoops(state(2000), [], 2500, lookup).size)
            .toEqual(0);
        expect(weaponLoopWindowMs(weapon({ reload: 900 }), 3))
            .toEqual(300 + LOOP_GRACE_MS);
        expect(weaponLoopWindowMs(weapon({
            reload: 900, fireSimultaneously: true,
        }), 3)).toEqual(900 + LOOP_GRACE_MS);
    });
});

/** A voice whose stop can be made to fail, like a blurred @pixi/sound. */
class FakeVoice implements LoopVoice {
    static contextPaused = false;
    live = true;
    constructor(readonly id: string) { }
    alive() { return this.live; }
    stop() {
        if (FakeVoice.contextPaused) {
            return false;
        }
        this.live = false;
        return true;
    }
}

function makePlayback() {
    const voices: FakeVoice[] = [];
    const playback = new LoopPlayback(id => {
        const voice = new FakeVoice(id);
        voices.push(voice);
        return voice;
    });
    const live = (id: string) =>
        voices.filter(v => v.id === id && v.live).length;
    return { playback, voices, live };
}

describe('LoopPlayback', () => {
    afterEach(() => { FakeVoice.contextPaused = false; });

    it('plays exactly one voice per wanted id, frame after frame', () => {
        const { playback, voices } = makePlayback();
        for (let i = 0; i < 5; i++) {
            playback.reconcile(new Set(['a', 'b']));
        }
        expect(voices.map(v => v.id)).toEqual(['a', 'b']);
    });

    it('stops a loop when it stops being wanted, with no stop event', () => {
        const { playback, live } = makePlayback();
        playback.reconcile(new Set(['a']));
        playback.reconcile(new Set());
        expect(live('a')).toEqual(0);
        expect(playback.playing.size).toEqual(0);
    });

    it('restarts a wanted loop something else silenced', () => {
        const { playback, voices, live } = makePlayback();
        playback.reconcile(new Set(['a']));
        voices[0].live = false; // e.g. a `{ stop: true }` for the same id
        playback.reconcile(new Set(['a']));
        expect(voices.length).toEqual(2);
        expect(live('a')).toEqual(1);
    });

    it('restarts every wanted loop afresh after stopAll (hidden tab)',
        () => {
            const { playback, voices, live } = makePlayback();
            playback.reconcile(new Set(['a', 'b']));
            playback.stopAll();
            expect(live('a') + live('b')).toEqual(0);
            playback.reconcile(new Set(['a']));
            expect(voices.length).toEqual(3);
            expect(live('a')).toEqual(1);
            expect(live('b')).toEqual(0);
        });

    it('retries a stop that could not take until it does', () => {
        // @pixi/sound cannot stop an instance its blur auto-pause has
        // paused; the stop must be retried once the context runs again,
        // or the loop resumes on focus with nothing tracking it.
        const { playback, live } = makePlayback();
        playback.reconcile(new Set(['a']));
        FakeVoice.contextPaused = true;
        playback.reconcile(new Set());
        expect(playback.pendingStops).toEqual(1);
        expect(playback.playing.size).toEqual(0);
        FakeVoice.contextPaused = false;
        playback.reconcile(new Set());
        expect(playback.pendingStops).toEqual(0);
        expect(live('a')).toEqual(0);
    });

    it('stops everything at teardown', () => {
        const { playback, voices } = makePlayback();
        playback.reconcile(new Set(['a', 'b', 'c']));
        playback.stopAll();
        expect(voices.every(v => !v.live)).toBeTrue();
    });

    describe('finishing (weapon) loops', () => {
        /** A voice that can be let go to finish its iteration. */
        class FinishingVoice extends FakeVoice {
            looping = true;
            release() {
                if (FakeVoice.contextPaused) {
                    return false;
                }
                this.looping = false;
                return true;
            }
            rearm() {
                if (FakeVoice.contextPaused || !this.live) {
                    return false;
                }
                this.looping = true;
                return true;
            }
            /** The iteration boundary. */
            boundary() {
                if (!this.looping) {
                    this.live = false;
                }
            }
        }
        function makeFinishing() {
            const voices: FinishingVoice[] = [];
            const playback = new LoopPlayback(id => {
                const voice = new FinishingVoice(id);
                voices.push(voice);
                return voice;
            });
            return { playback, voices };
        }

        it('lets go of a loop in the finish set instead of stopping it',
            () => {
                const { playback, voices } = makeFinishing();
                playback.reconcile(new Set(['a']), new Set(['a']));
                playback.reconcile(new Set());
                expect(voices[0].live).toBeTrue();
                expect(voices[0].looping).toBeFalse();
                expect(playback.finishing.size).toEqual(1);
                voices[0].boundary();
                playback.reconcile(new Set());
                expect(playback.finishing.size).toEqual(0);
            });

        it('stops a loop outside the finish set at once', () => {
            const { playback, voices } = makeFinishing();
            playback.reconcile(new Set(['a']));
            playback.reconcile(new Set());
            expect(voices[0].live).toBeFalse();
            expect(playback.finishing.size).toEqual(0);
        });

        it('re-arms a finishing loop wanted again, never a second copy',
            () => {
                const { playback, voices } = makeFinishing();
                playback.reconcile(new Set(['a']), new Set(['a']));
                playback.reconcile(new Set());
                playback.reconcile(new Set(['a']), new Set(['a']));
                expect(voices.length).toEqual(1);
                expect(voices[0].looping).toBeTrue();
                expect(playback.playing.get('a')).toBe(voices[0]);

                // One it cannot re-arm is left to finish, not doubled...
                playback.reconcile(new Set());
                FakeVoice.contextPaused = true;
                playback.reconcile(new Set(['a']), new Set(['a']));
                expect(voices.length).toEqual(1);
                // ...and the loop starts afresh once it has ended.
                FakeVoice.contextPaused = false;
                voices[0].boundary();
                playback.reconcile(new Set(['a']), new Set(['a']));
                expect(voices.length).toEqual(2);
            });

        it('stops finishing loops at once in stopAll', () => {
            const { playback, voices } = makeFinishing();
            playback.reconcile(new Set(['a']), new Set(['a']));
            playback.reconcile(new Set());
            playback.stopAll();
            expect(voices[0].live).toBeFalse();
            expect(playback.finishing.size).toEqual(0);
        });
    });

    it('leaves an unloaded sound unplayed and tries it again', () => {
        let loaded = false;
        const started: string[] = [];
        const playback = new LoopPlayback(id => {
            if (!loaded) {
                return undefined;
            }
            started.push(id);
            return new FakeVoice(id);
        });
        playback.reconcile(new Set(['a']));
        expect(playback.playing.size).toEqual(0);
        loaded = true;
        playback.reconcile(new Set(['a']));
        expect(started).toEqual(['a']);
    });
});
