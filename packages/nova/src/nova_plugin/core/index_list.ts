/**
 * A list of indices for a hot loop to fill again and again: unlike an array's,
 * its memory stays when it is cleared.
 */
export class IndexList {
    /** Longer than the list: read up to `length`. Replaced when it grows. */
    items = new Int32Array(64);
    length = 0;

    clear() {
        this.length = 0;
    }

    push(index: number) {
        if (this.length === this.items.length) {
            const grown = new Int32Array(2 * this.length);
            grown.set(this.items);
            this.items = grown;
        }
        this.items[this.length++] = index;
    }

    /** Puts the (distinct) indices in ascending order: by insertion while
     * there are few. */
    sort() {
        const { items, length } = this;
        if (length > 32) {
            items.subarray(0, length).sort();
            return;
        }
        for (let i = 1; i < length; i++) {
            const item = items[i];
            let j = i - 1;
            while (j >= 0 && items[j] > item) {
                items[j + 1] = items[j];
                j--;
            }
            items[j + 1] = item;
        }
    }
}
