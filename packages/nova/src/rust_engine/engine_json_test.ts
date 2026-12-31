import 'jasmine';
import { Stat } from '../nova_plugin/core/index.js';
import { engineJson, jsonSafe, recordsJson } from './engine_json.js';

const text = (value: unknown) => engineJson(jsonSafe(value));

describe('JSON for the Rust engine', () => {
    it('keeps the sign of -0, wherever it is', () => {
        expect(engineJson(-0)).toBe('-0.0');
        expect(engineJson({ a: 0, b: [1, -0, { c: -0 }] })).toBe('{"a":0,"b":[1,-0.0,{"c":-0.0}]}');
        expect(Object.is(JSON.parse(engineJson([-0]))[0], -0)).toBeTrue();
    });

    it('changes nothing of what it is given', () => {
        const value = { list: [-0], object: { x: -0 } };
        engineJson(value);
        expect(Object.is(value.list[0], -0)).toBeTrue();
        expect(Object.is(value.object.x, -0)).toBeTrue();
    });

    it('is JSON.stringify where there is no -0', () => {
        const value = { a: undefined, b: null, c: ['ö "x"', undefined, 1.5e-7], d: { e: '-0' } };
        expect(engineJson(value)).toBe(JSON.stringify(value));
    });

    it('says what JSON has no word for', () => {
        expect(text([Infinity, -Infinity, NaN])).toBe('["Infinity","-Infinity","NaN"]');
        expect(text(new Map([['b', new Set([2, 1])], ['a', new Set()]]))).toBe('[["b",[2,1]],["a",[]]]');
    });

    it('takes a Stat by its getters and leaves out what is private', () => {
        const stat = new Stat({ current: 3, max: 10, recharge: 0.5, min: -2 });
        expect(jsonSafe(stat)).toEqual(
            jasmine.objectContaining({ current: 3, max: 10, recharge: 0.5, min: -2 }));
        expect(jsonSafe({ _hidden: 1, shown: 2 })).toEqual({ shown: 2 });
    });

    it('writes records with an infinite number as one that no engine can take for another', () => {
        expect(recordsJson([{ a: Infinity, b: [-Infinity, -0, 1], c: 'x' }]))
            .toBe('[{"a":1e400,"b":[-1e400,-0.0,1],"c":"x"}]');
        const plain = [{ a: 1, b: undefined, c: [undefined, null] }];
        expect(recordsJson(plain)).toBe(JSON.stringify(plain));
        expect(() => recordsJson([{ a: [NaN] }])).toThrowError(/none/);
    });

    it('refuses what holds itself', () => {
        const self: Record<string, unknown> = {};
        self['self'] = self;
        expect(() => jsonSafe(self)).toThrowError(/deep/);
    });
});
