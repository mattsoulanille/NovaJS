/**
 * Where the client fetches a QuickTime movie that a dësc names (its
 * MovieFile field): the Galactic Racing Network's "Race N.mov" shorts.
 * The server's movie route (server/movie_route.ts) serves them straight
 * out of the game data's "Nova Files" folder.
 */
export const MOVIE_PATH_PREFIX = '/movies/';

/**
 * Whether `name` may be served as a movie: a bare `.mov` file name, so
 * the route can only ever reach a movie in the data folder itself — no
 * directories, no dot files, no traversal.
 */
export function isServableMovieName(name: string): boolean {
    return /^[^/\\.][^/\\]*\.mov$/i.test(name) && !name.includes('..');
}

/** The URL the client loads a dësc's movie from; undefined when the
 * dësc names none (or a name the route would refuse). */
export function movieUrl(movieFile: string): string | undefined {
    const name = movieFile.trim();
    if (!name || !isServableMovieName(name)) {
        return undefined;
    }
    return MOVIE_PATH_PREFIX + encodeURIComponent(name);
}
