import defaultRled from './default_rled.js';
export function getDefaultSpriteSheetImage() {
    // A node Buffer on the server (as it always was); the bytes themselves
    // in a browser, which has no Buffer (bring-your-own data).
    return typeof Buffer !== 'undefined'
        ? Buffer.from(defaultRled.buffer) : new Uint8Array(defaultRled.buffer);
}
