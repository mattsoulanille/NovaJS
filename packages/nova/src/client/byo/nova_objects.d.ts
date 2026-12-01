// The app's objects/ folder, embedded by esbuild.config.js's `nova-objects`
// plugin: `<Type>/<id>.<ext>` -> JSON text, or the bytes of a png/wav.
declare module 'nova-objects' {
    const files: { [relativePath: string]: string | Uint8Array };
    export default files;
}
