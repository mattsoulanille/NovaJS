import { TypedNamedSymbol } from './typed_named_symbol.js';
export type ComponentData<C> = C extends Component<infer Data> ? Data : never;
export type UnknownComponent = Component<unknown>;

const componentSymbol = Symbol('Component');
/**
 * A `Component` represents a type of data that can be attached to an
 * entity. Two components can have the same datatype, and they will appear
 * separately on the entity.  Components must have globally unique names
 * (per-plugin namespacing is a tracker issue).
 */
export class Component<Data> implements TypedNamedSymbol<Data> {
    // This symbol makes the component type and resource type not assignable to
    // each other.
    private readonly componentSymbol = componentSymbol;
    readonly name: string;
    /** @internal Precomputed BinSetC bit number (-1 until assigned). */
    _binBit = -1;
    /** @internal Precomputed BinSetC 32-bit word index (-1 until assigned). */
    _binIndex = -1;
    /** @internal Precomputed BinSetC bit mask. */
    _binMask = 0;

    constructor(name: string) {
        this.name = name;
    }

    toString() {
        return `Component(${this.name})`;
    }
}
