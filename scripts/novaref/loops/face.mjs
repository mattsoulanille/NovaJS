/**
 * Turns a spoke-marked ring hull to a heading by measurement (wave 55).
 * The hull is the kit's ring (kits/testkit.mjs pointerFrames): a white
 * spoke between args.rMin and args.rMax px from the play-area centre.
 *
 *   {"script": "../loops/face.mjs", "args": {"deg": 0, "rate": 88}}
 *
 * deg: the wanted screen heading (0 = east, 90 = south); rate: the hull's
 * turn in degrees a second; tol: degrees of error accepted (default 8).
 * Each pass takes a window shot, reads the spoke and presses Left or Right
 * for the time the error needs. Fails if no spoke is seen.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { CX, CY, isWhite, spokeAngle } from "../analysis/pointer.mjs";

const { PNG } = createRequire(import.meta.url)("pngjs");
const wrap = (d) => ((d % 360) + 540) % 360 - 180;

/** The key and hold (ms) that turns `error` degrees (positive = clockwise on screen) at `rate` deg/s. */
export function turnKey(error, rate) {
    return { key: error > 0 ? "Right" : "Left", ms: Math.max(40, Math.round(Math.abs(error) / rate * 1000)) };
}

export default async function face(api, { deg = 0, rate = 88, tol = 8, rMin = 37, rMax = 46, tries = 5 } = {}) {
    const seen = [];
    for (let i = 0; i < tries; i++) {
        const shot = await api.step({ shot: `face-${i}`, window: true });
        const spoke = spokeAngle(PNG.sync.read(fs.readFileSync(shot.path)), CX, CY, rMin, rMax, isWhite, 8);
        if (!spoke) return { ok: false, error: "no spoke seen", seen };
        const error = wrap(deg - spoke.deg);
        seen.push(+spoke.deg.toFixed(1));
        api.log({ face: i, heading: spoke.deg, error });
        if (Math.abs(error) <= tol) return { ok: true, heading: spoke.deg, seen };
        const { key, ms } = turnKey(error, rate);
        await api.step({ keys: `${key}@${ms} wait 500` });
    }
    return { ok: true, heading: seen.at(-1), seen, note: "tolerance not reached" };
}
