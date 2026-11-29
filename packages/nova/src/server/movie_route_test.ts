import 'jasmine';
import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { isServableMovieName, movieUrl } from '../common/movie_paths.js';
import { registerMovieRoute } from './movie_route.js';

describe('movie route', () => {
    let server: http.Server;
    let baseUrl: string;
    let root: string;
    const MOVIE = Buffer.from('not really a movie, just bytes');

    beforeAll(async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-movies-'));
        root = path.join(dir, 'Nova Files');
        fs.mkdirSync(root);
        fs.writeFileSync(path.join(root, 'Race 1.mov'), MOVIE);
        fs.writeFileSync(path.join(root, 'Nova Music.mp3'), 'music');
        fs.writeFileSync(path.join(dir, 'secret.mov'), 'outside the folder');
        const app = express();
        registerMovieRoute(app, root);
        app.use('/', (_req, res) => {
            res.status(200).send('index-html-stand-in');
        });
        server = await new Promise<http.Server>(resolve => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        await new Promise<void>((resolve, reject) =>
            server.close(err => err ? reject(err) : resolve()));
        fs.rmSync(path.dirname(root), { recursive: true, force: true });
    });

    it('serves a movie the data folder holds, by the URL movieUrl makes',
        async () => {
            const resp = await fetch(baseUrl + movieUrl('Race 1.mov'));
            expect(resp.status).toEqual(200);
            expect(Buffer.from(await resp.arrayBuffer())).toEqual(MOVIE);
        });

    it('answers Range requests (a movie indexed at its end needs them)',
        async () => {
            const resp = await fetch(baseUrl + movieUrl('Race 1.mov'),
                { headers: { Range: 'bytes=4-9' } });
            expect(resp.status).toEqual(206);
            expect(await resp.text()).toEqual('really');
        });

    it('404s a missing movie instead of falling through to the index',
        async () => {
            const resp = await fetch(baseUrl + movieUrl('Race 9.mov'));
            expect(resp.status).toEqual(404);
        });

    it('serves nothing but .mov files', async () => {
        const resp = await fetch(
            `${baseUrl}/movies/${encodeURIComponent('Nova Music.mp3')}`);
        expect(resp.status).toEqual(404);
    });

    it('never leaves the data folder', async () => {
        for (const name of ['../secret.mov', '..%2Fsecret.mov',
            '%2E%2E%2Fsecret.mov']) {
            const resp = await fetch(`${baseUrl}/movies/${name}`);
            expect(await resp.text()).not.toEqual('outside the folder');
        }
    });

    it('accepts only bare .mov names', () => {
        expect(isServableMovieName('Race 4.mov')).toBeTrue();
        expect(isServableMovieName('RACE 4.MOV')).toBeTrue();
        expect(isServableMovieName('../Race 4.mov')).toBeFalse();
        expect(isServableMovieName('sub/Race 4.mov')).toBeFalse();
        expect(isServableMovieName('.hidden.mov')).toBeFalse();
        expect(isServableMovieName('Race 4.mov.exe')).toBeFalse();
        expect(movieUrl('')).toBeUndefined();
        expect(movieUrl('   ')).toBeUndefined();
    });
});
