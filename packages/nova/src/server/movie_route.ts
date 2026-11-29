import { Express, Request, Response } from "express";
import { isServableMovieName, MOVIE_PATH_PREFIX } from "../common/movie_paths.js";

/**
 * Serves the QuickTime movies the dësc resources name (the Galactic
 * Racing Network's "Race 1.mov" .. "Race 4.mov", H.264 in a QuickTime
 * container, which browsers play) from the game data's "Nova Files"
 * folder, at `/movies/<file name>`.
 *
 * Like the title-music route in server.ts, this is one whitelisted route
 * and NOT the data directory: only a bare `.mov` name directly inside
 * `novaFilesPath` is served (isServableMovieName; `root` + `dotfiles:
 * 'deny'` guard it a second time). `sendFile` gives the browser Range
 * support, which a movie whose index sits at the end of the file needs.
 *
 * MUST be registered before `setupRoutes`, whose `use("/")` catch-all
 * serves index.html for anything unclaimed.
 */
export function registerMovieRoute(app: Express, novaFilesPath: string) {
    app.get(`${MOVIE_PATH_PREFIX}:name`, (req: Request, res: Response) => {
        const name = req.params.name;
        if (!isServableMovieName(name)) {
            res.status(404).end();
            return;
        }
        res.sendFile(name, {
            root: novaFilesPath, dotfiles: 'deny', maxAge: '1d',
        }, (err) => {
            if (err && !res.headersSent) {
                res.status(404).end();
            }
        });
    });
}
