export type SoundFile = ArrayBuffer;

export function getDefaultSoundFile(): SoundFile {
    // (Was Buffer.from([]).buffer: node allocates an empty Buffer from its
    // shared 8 KiB pool, so that was the pool's whole slab, not nothing.)
    return new ArrayBuffer(0);
}
