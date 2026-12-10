import { isRight, left, right } from "fp-ts/lib/Either.js";
import { ArgTypes, GetArg } from "./arg_types.js";
import { ArgModifier } from "./arg_modifier.js";
import { Component, UnknownComponent } from "./component.js";
import { Query, referencedComponentsOfArg } from "./query.js";
import { unwrapReadOnly } from "./read_only.js";


export function Without<V extends ArgTypes>(value: V) {
    const unwrapped = unwrapReadOnly(value);
    const excludedComponent = unwrapped instanceof Component
        ? (unwrapped as UnknownComponent)
        : undefined;
    return new ArgModifier({
        query: new Query([GetArg] as const),
        extraComponents: referencedComponentsOfArg(value),
        reaches: [value],
        excludedComponent,
        transform: (getArg) => {
            const res = getArg(value);
            if (isRight(res)) {
                // Fail since the value was found
                return left(undefined);
            }
            // Succeed since the value was unavailable
            return right(undefined);
        }
    });
}
