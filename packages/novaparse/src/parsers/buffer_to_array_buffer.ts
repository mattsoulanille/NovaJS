export function bufferToArrayBuffer(buffer: Buffer): ArrayBuffer {
    return buffer.buffer.slice(buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

/**
 * `pixels` as a PNG's `data`: a node Buffer over the same memory where node
 * has one, else the bytes themselves. pngjs only indexes the pixel data
 * while packing it, so a plain Uint8Array serves in a browser (the
 * bring-your-own-data parse worker, which has no `Buffer` global).
 */
export function asPngData(pixels: Uint8Array | Uint8ClampedArray): Buffer {
    if (typeof Buffer !== "undefined") {
        return Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    }
    return pixels as unknown as Buffer;
}
