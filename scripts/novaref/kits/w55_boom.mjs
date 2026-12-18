/**
 * Wave 55 (2026-12-17), item J: where do a dying ship's secondary explosions
 * (shïp Explode1 while DeathDelay runs) appear: in a circle, or inside the
 * hull's shape? The victim (kit shïp 836, 150 px north of Kit Sub Port)
 * breaks up for 20 s (DeathDelay 600) with bööm 150, a 6 px magenta disc.
 * Run-only. W55_HULL: disc (a 96 px disc) | bar (a 90 x 14 bar in a 96 px
 * frame) | small (a 24 px disc). The player's one gun (wëap 345) kills at once.
 */
import { over, rled, spin, weap, anchored } from "./w55_lib.mjs";
import { discFrame } from "novaparse/plugin_kit/sprites";
import { rgb15, TRANSPARENT } from "novaparse/synthetic/raster";

const HULL = process.env.W55_HULL ?? "disc";
const size = { disc: 96, bar: 96, small: 24 }[HULL];
if (!size) throw new Error(`unknown W55_HULL ${HULL}`);
const bar = { width: 96, height: 96, pixels: Array.from({ length: 96 * 96 }, (_, i) => {
    const x = i % 96, y = Math.floor(i / 96);
    return x >= 3 && x < 93 && y >= 41 && y < 55 ? rgb15(0, 0, 16) : TRANSPARENT;
}) };
const frame = HULL === "bar" ? bar : discFrame(size, [0, 0, 16], size - 2);
const boom = new DataView(new ArrayBuffer(6));
[100, -1, 22].forEach((v, k) => boom.setInt16(2 * k, v)); // FrameAdvance, sound, graphic (spïn 400 + 22)
export default {
    name: `w55-boom-${HULL}`,
    resources: [
        rled(1983, "W55 Hull", Array.from({ length: 36 }, () => frame)),
        rled(1985, "W55 Boom", Array.from({ length: 4 }, () => discFrame(6, [31, 0, 31], 6))),
        spin(422, "W55 Boom", 1985, 6, 6, 4, 1),
        { type: "bööm", id: 150, name: "W55 Boom", hex: Buffer.from(boom.buffer).toString("hex") },
        { type: "shän", id: 836, name: "Kit Sub Target", clone: "shän:128", set: { "@0:i16": 1983, "@2:i16": 1984, "@4:i16": 1,
            "@6:i16": size, "@8:i16": size, "@30:i16": -1, "@32:i16": -1, "@54:i16": 0 } },
        over("shïp", 836, { ...anchored, turn: 0, ai: 1, shield: 0, armor: 100, deathDelay: 600, explode1: 22, explode2: -1 }),
        weap(345, "Killer", 131, { guidance: 4, speed: 1500, duration: 30, reload: 60, shieldDamage: 30000, armorDamage: 30000 }),
    ],
};
