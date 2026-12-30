import { SubmunitionType, WeaponData } from 'novadatainterface/weapon_data';

/**
 * ============================================================================
 * When does a shot fire its submunitions?
 * ============================================================================
 *
 * How a shot ended, as far as its submunitions care:
 *
 *  - 'expired': it ran out its life (wëap Count) without detonating. A
 *    beam always ends this way (below).
 *  - 'proximity': its proximity fuse (wëap ProxRadius) fired before it
 *    touched anything (projectile_plugin's ProjectileProximityFuseSystem).
 *  - 'directHit': a projectile's sprite struck a body (a ship, or anything
 *    else it can hit).
 *
 * Measured on the original (docs/reference_experiments.md, "Submunitions
 * wave 10"): a direct hit never fires submunitions. Subs come from exactly
 * two events, the Bible's "when the shot reaches the end of its life or
 * detonates because something wanders into its proximity radius": the
 * shot expiring (unless the wëap sets Flags2 0x0020, parsed as
 * `subIfExpire: false`), or its proximity fuse firing before the body is
 * touched. 18 direct hits over three runs (prox 0-20, two shot sizes, two
 * target sizes, guided and unguided, Flags2 0x0020 or not) subbed none;
 * every prox detonation and every expiry did.
 *
 * NovaJS DEPARTS DELIBERATELY from the original on one point: a direct hit
 * by a shot whose wëap ProxRadius is greater than zero DOES fire its
 * subs. On the original a small fuse (12 px or less against a 24 px
 * target) loses the race to the body, so the subs of e.g. the stock
 * Polaron Multi-Torp. (prox 10) almost never appear. Matthew's ruling
 * (2026-11-23): "I suspect that a plugin author who sets a proximity fuse
 * above zero would always want the submunitions to fire. [...] Prox
 * radius > 0 can serve as the flag that forces subs to fire". A wëap with
 * ProxRadius 0 (or negative) keeps the original's rule and never subs on
 * a direct hit; the Extra Outfits plug-in's Interference Missile (prox 0,
 * 6 Optimated IR Missiles) relies on exactly that: its description says
 * that if it hits its target before the missiles fire, they do nothing.
 * ProxSafety plays no part here: a shot inside its safety window strikes
 * nothing at all (projectileMayStrike), so it can make no direct hit.
 *
 * Beams are not under this rule. The original has no beam submunitions
 * (the wëap bytes a projectile reads as SubCount..SubLimit are filler in
 * a beam's record); beams launching subs, and beams as subs, are a
 * NovaJS extension of Matthew's, whose rule is that a beam subs at the
 * far end of its ray when it ends, whatever it hit, subject only to
 * Flags2 0x0020 (beam_plugin's BeamSystem passes 'expired'). A beam's
 * weapon data has no ProxRadius, so this function would treat it as 0
 * anyway.
 *
 * This is the ONE place the rule lives: every caller routes its sub
 * decision through WeaponEntry.fireSubs, which asks this function per
 * submunition entry.
 *
 * TWO EXTENSIONS THAT MUST STAY. The original has neither, and that is
 * no reason to remove them: both are Matthew's (2026-12-30), and both
 * were once undone by a change that was matching the original.
 *  1. Beams submunition, and beams are submunitions (undone and restored
 *     on 2026-11-23, d9e989c2 and 1a62e1c9; and from 2026-09-04,
 *     9a9ce37e, to 2026-12-30 the file reader dropped a beam's subs, so
 *     no beam from a data file had any: weap_resource.ts).
 *  2. Weapons may release each other (A into B into A), bounded by each
 *     one's SubLimit: submunitionChainEnds below (the count covered
 *     every weapon from 2021, 92da5af2, until acb9e988 of 2026-09-04
 *     narrowed it to a weapon that releases itself).
 * Neither the Bible's "anything except beams" and "ignored if the weapon
 * is not recursively submunitioning" nor a measurement on the original
 * overrides them; ask Matthew first. submunition_limit_test.ts and
 * submunition_trigger_test.ts hold them.
 *
 * Pure and deterministic: a switch on plain values.
 */
export type ShotEnd = 'expired' | 'proximity' | 'directHit';

export function submunitionFires(
    weapon: Pick<WeaponData, 'type'> & { proxRadius?: number },
    sub: Pick<SubmunitionType, 'subIfExpire'>, end: ShotEnd): boolean {
    switch (end) {
        case 'directHit':
            return (weapon.proxRadius ?? 0) > 0;
        case 'proximity':
            return true;
        case 'expired':
            return sub.subIfExpire;
    }
}

/**
 * Whether the chain of submunitions a shot of `weapon` belongs to ends
 * here instead of releasing `next`, by wëap SubLimit. `released` is how
 * many ancestors of the shot, itself included, were released as `next`
 * (SubCounts; the shot fired from the ship is not a release).
 *
 *  - A weapon that releases itself: a limit of L allows L splits, and a
 *    limit of 0 or less none (EVN Bible ~:3280-3284).
 *  - Weapons that release each other (A into B into A) are a NovaJS
 *    rule, Matthew's (2026-12-30): "check how many times the next weapon
 *    in the chain has been fired. If it's past that weapon's limit, end
 *    the chain". Each weapon's OWN SubLimit bounds how often a chain
 *    releases it, so the count matches a self-releasing weapon's: with
 *    limits of 2, A fired from a ship gives A B A B A. The first release
 *    of a weapon repeats nothing and is always allowed, so in a loop a
 *    limit of 0 or less (-1 is the usual "unused") acts as 1.
 *  - Any other weapon is released once in a chain at most, so its limit
 *    never matters, as the Bible says.
 */
export function submunitionChainEnds(weapon: Pick<WeaponData, 'id'>,
    next: Pick<WeaponData, 'id'> & {
        submunitions?: readonly Pick<SubmunitionType, 'limit'>[],
    }, released: number): boolean {
    // Every entry of a weapon carries the wëap's one SubLimit.
    const limit = next.submunitions?.[0]?.limit ?? 0;
    return released >= Math.max(limit, next.id === weapon.id ? 0 : 1);
}

/**
 * How many children a shot of `weapon` spawns at most when it ends as
 * `end`: the counts of every submunition entry submunitionFires lets
 * fire, before any cap, budget or SubLimit trims them. A property of the
 * weapon's data, so the same on every peer. The family budget
 * (core/engine_limits.ts ShotFamilyBudget) charges nothing for a shot
 * whose burst is a single child: that child only takes the dying shot's
 * place.
 */
export function burstSize(
    weapon: Pick<WeaponData, 'type'> & {
        proxRadius?: number,
        submunitions?: readonly Pick<SubmunitionType, 'count' | 'subIfExpire'>[],
    },
    end: ShotEnd): number {
    let size = 0;
    for (const sub of weapon.submunitions ?? []) {
        if (submunitionFires(weapon, sub, end)) {
            size += Math.max(sub.count, 0);
        }
    }
    return size;
}
