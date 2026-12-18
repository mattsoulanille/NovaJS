/**
 * A uniform draw among the OTHER indices of 0..count-1 than `current` (0
 * when there is no other). One draw over the others: the same distribution
 * as redrawing until it differs, without the loop. `random` returns [0, 1);
 * Math.random by default, so this is for display-only choices.
 */
export function randomOther(current: number, count: number,
    random: () => number = Math.random): number {
    if (count <= 1) {
        return 0;
    }
    const pick = Math.min(count - 2, Math.floor(random() * (count - 1)));
    return pick >= current ? pick + 1 : pick;
}
