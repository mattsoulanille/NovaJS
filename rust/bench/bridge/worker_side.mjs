// The worker's half of the bridge prototype: run the wasm encoder
// (crates/bridge) and copy its message out of linear memory into one
// ArrayBuffer to transfer. Layout: u32 [nums, ops, shots lengths, 0], then
// f64 nums, u32 ops, f32 shots.
const dec = new TextDecoder();

/** `x`: the exports of a sim_wasm built with `--features bridge`. */
export function componentNames(x) {
    const p = x.bridge_components(), n = x.last_len(); // (The view after the last call: any may move the memory.)
    return dec.decode(new Uint8Array(x.memory.buffer, p, n)).split(',');
}

/** After `const out = x.bridge_encode()`: `{ buffer, strings? }`. */
export function copyMessage(x, out) {
    if (out === 0) {
        const p = x.last_str(), n = x.last_len();
        throw new Error(`bridge_encode: ${dec.decode(new Uint8Array(x.memory.buffer, p, n))}`);
    }
    const mem = x.memory.buffer;
    const o = new Uint32Array(mem, out, 8);
    const opsLen = o[1], numsLen = o[3], shotsLen = o[5];
    const buffer = new ArrayBuffer(16 + numsLen * 8 + (opsLen + shotsLen) * 4);
    const head = new Uint32Array(buffer, 0, 4);
    head[0] = numsLen; head[1] = opsLen; head[2] = shotsLen;
    let at = 16;
    new Float64Array(buffer, at, numsLen).set(new Float64Array(mem, o[2], numsLen)); at += numsLen * 8;
    new Uint32Array(buffer, at, opsLen).set(new Uint32Array(mem, o[0], opsLen)); at += opsLen * 4;
    new Float32Array(buffer, at, shotsLen).set(new Float32Array(mem, o[4], shotsLen));
    if (o[7] === 0) return { buffer };
    const pairs = new Uint32Array(mem, o[6], o[7] * 2);
    const strings = [];
    for (let i = 0; i < pairs.length; i += 2) strings.push(dec.decode(new Uint8Array(mem, pairs[i], pairs[i + 1])));
    return { buffer, strings };
}
