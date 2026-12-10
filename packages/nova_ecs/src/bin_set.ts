export class BinSet<T> {
    bits: number[] = [];

    constructor(readonly binSetCollection: BinSetCollection<T>) { }

    add(val: T) {
        this.binSetCollection.add(this, val);
    }

    delete(val: T) {
        this.binSetCollection.delete(this, val);
    }

    has(val: T): boolean {
        return this.binSetCollection.has(this, val);
    }

    toSet(): Set<T> {
        return this.binSetCollection.toSet(this);
    }

    isSubsetOf(other: BinSet<T>) {
        return this.binSetCollection.subset(this, other);
    }

    isDisjointFrom(other: BinSet<T>): boolean {
        return this.binSetCollection.disjoint(this, other);
    }
};

interface CachedBinItem {
    _binBit: number;
    _binIndex: number;
    _binMask: number;
}

export class BinSetCollection<T> {
    private bitMap = new Map<T, number>();
    private currentBit = 0;
    private readonly useItemCache: boolean;

    constructor(useItemCache = false) {
        this.useItemCache = useItemCache;
    }

    getBit(val: T): number {
        if (this.useItemCache && val !== null && typeof val === 'object'
            && '_binBit' in (val as object)) {
            const item = val as unknown as CachedBinItem;
            let bit = item._binBit;
            if (bit === -1) {
                bit = this.currentBit++;
                this.bitMap.set(val, bit);
                item._binBit = bit;
                item._binIndex = bit >>> 5;
                item._binMask = 1 << (bit & 31);
            }
            return bit;
        }
        let bit = this.bitMap.get(val);
        if (bit === undefined) {
            bit = this.currentBit++;
            this.bitMap.set(val, bit);
        }
        return bit;
    }

    of(s: ReadonlySet<T>): BinSet<T> {
        const binSet = new BinSet(this);
        for (const val of s) {
            this.add(binSet, val);
        }

        return binSet;
    }

    add(s: BinSet<T>, val: T) {
        let bitIndex: number;
        let bitVal: number;
        if (this.useItemCache && val !== null && typeof val === 'object'
            && '_binIndex' in (val as object)) {
            const item = val as unknown as CachedBinItem;
            bitIndex = item._binIndex;
            if (bitIndex === -1) {
                const bit = this.currentBit++;
                this.bitMap.set(val, bit);
                item._binBit = bit;
                bitIndex = bit >>> 5;
                bitVal = 1 << (bit & 31);
                item._binIndex = bitIndex;
                item._binMask = bitVal;
            } else {
                bitVal = item._binMask;
            }
        } else {
            const bit = this.getBit(val);
            bitIndex = bit >>> 5;
            bitVal = 1 << (bit & 31);
        }
        const bits = s.bits;
        while (bits.length <= bitIndex) {
            bits.push(0);
        }
        bits[bitIndex] |= bitVal;
    }

    delete(s: BinSet<T>, val: T) {
        let bitIndex: number;
        let bitVal: number;
        if (this.useItemCache && val !== null && typeof val === 'object'
            && '_binIndex' in (val as object)) {
            const item = val as unknown as CachedBinItem;
            bitIndex = item._binIndex;
            if (bitIndex === -1) {
                return;
            }
            bitVal = item._binMask;
        } else {
            const bit = this.bitMap.get(val);
            if (bit === undefined) {
                return;
            }
            bitIndex = bit >>> 5;
            bitVal = 1 << (bit & 31);
        }
        const bits = s.bits;
        if (bitIndex < bits.length) {
            bits[bitIndex] &= ~bitVal;
        }
    }

    has(s: BinSet<T>, val: T): boolean {
        let bitIndex: number;
        let bitVal: number;
        if (this.useItemCache && val !== null && typeof val === 'object'
            && '_binIndex' in (val as object)) {
            const item = val as unknown as CachedBinItem;
            bitIndex = item._binIndex;
            if (bitIndex === -1) {
                return false;
            }
            bitVal = item._binMask;
        } else {
            const bit = this.bitMap.get(val);
            if (bit === undefined) {
                return false;
            }
            bitIndex = bit >>> 5;
            bitVal = 1 << (bit & 31);
        }
        const bits = s.bits;
        return bitIndex < bits.length && (bits[bitIndex]! & bitVal) !== 0;
    }

    toSet(binSet: BinSet<T>): Set<T> {
        const s = new Set<T>();
        const bits = binSet.bits;
        const len = bits.length;
        for (const [val, bit] of this.bitMap) {
            const bitIndex = bit >>> 5;
            if (bitIndex < len && (bits[bitIndex]! & (1 << (bit & 31))) !== 0) {
                s.add(val);
            }
        }
        return s;
    }

    subset(a: BinSet<T>, b: BinSet<T>): boolean {
        if (a.binSetCollection !== b.binSetCollection) {
            throw new Error('Cannot compare BinSetVals across BinSets');
        }

        const aBits = a.bits;
        const bBits = b.bits;
        const aLen = aBits.length;
        const bLen = bBits.length;
        const common = aLen < bLen ? aLen : bLen;
        for (let i = 0; i < common; i++) {
            if ((aBits[i]! & bBits[i]!) !== aBits[i]!) {
                return false;
            }
        }
        for (let i = common; i < aLen; i++) {
            if (aBits[i]! !== 0) {
                return false;
            }
        }
        return true;
    }

    disjoint(a: BinSet<T>, b: BinSet<T>): boolean {
        if (a.binSetCollection !== b.binSetCollection) {
            throw new Error('Cannot compare BinSetVals across BinSets');
        }

        const aBits = a.bits;
        const bBits = b.bits;
        const len = aBits.length < bBits.length ? aBits.length : bBits.length;
        for (let i = 0; i < len; i++) {
            if ((aBits[i]! & bBits[i]!) !== 0) {
                return false;
            }
        }
        return true;
    }
}

export const BinSetC = new BinSetCollection<any>(true);
