// Packs a PNG into a TypeScript module exporting its bytes (the default
// PICT and rlëD sprites, src/default_*.ts). Plain JavaScript, run by node
// directly: under ts-node each run cost about 0.35 s of the build, on the
// critical path of every cold `turbo run build`.
import * as fs from 'fs';
import argparse from 'argparse';

function packPng(png, dest) {
    const buf = fs.readFileSync(png);
    const array = Uint8Array.from(buf);
    fs.writeFileSync(dest, `export default new Uint8Array(${JSON.stringify([...array])})`);
}

const parser = new argparse.ArgumentParser({
    description: 'PNG to typescript packer',
});

parser.add_argument('png_file');
parser.add_argument('destination');

const args = parser.parse_args();
packPng(args['png_file'], args['destination']);
