/**
 * Wave 55 (2026-12-17), item M (Forgejo #307): animated stellars. Thirteen
 * copies of one six-frame sprite (solid discs: red, green, blue, yellow,
 * magenta, cyan), all on screen around Kit Sub Port, each with another mix of
 * spöb Flags2 / AnimDelay / Frame0Bias, so one recording reads every mode.
 * Run-only (file name sorts after "testkit"); spöb 1300-1312 and spïn 1070
 * are free ids. W55_SND=loop|once: the port's landing sound (snd 151) with or
 * without Flags2 0x0010.
 */
import { kit, over, pad, rled, spin } from "./w55_lib.mjs";
import { discFrame } from "novaparse/plugin_kit/sprites";

const FRAMES = [[31, 0, 0], [0, 31, 0], [0, 0, 31], [31, 31, 0], [31, 0, 31], [0, 31, 31]];
/** [flags2, animDelay, frame0Bias, more fields] in grid order. */
export const CASES = [
    [0, 15, -1], [0x0001, 15, -1], [0x0002, 15, -1], [0x0003, 15, -1],
    [0, 15, 3], [0x0001, 15, 3], [0x0002, 15, 3], [0x0003, 15, 3],
    [0, 1, -1], [0, 0, -1], [0, 15, 1],
    [0x0040, 15, -1, { strength: 100, deadType: -1, deadTime: -1 }], [0x00c0, 15, -1, { strength: 100, deadType: -1, deadTime: -1 }],
];
export const PLACES = [-200, -100, 100, 200].flatMap((y) => [-240, -80, 80, 240].map((x) => [x, y]));
const mark = kit("spöb", 2046), port = kit("spöb", 2045);
const stellars = CASES.map(([flags2, animDelay, frame0Bias, more], i) => ({
    type: "spöb", id: 1300 + i, name: `A${i}`, clone: mark.clone,
    set: { ...mark.set, x: PLACES[i][0], y: PLACES[i][1], type: 70, flags2, animDelay, frame0Bias, ...(more ?? {}) },
}));
const snd = process.env.W55_SND ? { custSnd: 151, flags2: process.env.W55_SND === "loop" ? 0x0010 : 0 } : {};
export default {
    name: "w55-anim",
    resources: [
        rled(1987, "W55 anim", FRAMES.map((c) => discFrame(40, c, 38))), spin(1070, "W55 anim", 1987, 40, 40, 6, 1),
        ...stellars, { ...port, set: { ...port.set, ...snd } },
        over("sÿst", 2045, { spobs: pad([2045, ...stellars.map((s) => s.id)], 16) }),
    ],
};
