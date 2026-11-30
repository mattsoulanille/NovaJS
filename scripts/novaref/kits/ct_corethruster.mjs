/**
 * When does an ARPIA hull's middle "core" thruster show? (corethruster,
 * 2026-11-29)
 *
 * Matthew: the Illyana's and Sylvatha's middle core thruster is only on
 * while they jump; in normal flight only the outer thrusters burn. Their
 * shäns (ARPIA 415 / 416) carry Flags 0x0046 (0x0002 fold-on-jump/land +
 * 0x0004 KeyCarried + 0x0040), BaseSetCount 2, and a 2-set glow sprite
 * whose set 0 holds the core plume and set 1 does not (the base and light
 * sets are pixel-identical), so this records which set the original shows
 * when.
 *
 * Run-only plug-in (experiment pilots only, no test kit): the two hulls'
 * shïp / shän / rlëD bytes are copied out of the ARPIA plug-in at BUILD
 * time (parsed from the canonical Nova_Data, never copied into the repo).
 * Ids stay ARPIA's own: shïp/shän 415 + 416, plus probes 417-419 (stock shïps stop at 414),
 * rlëD 1134-1137 / 1534-1537 / 1734-1737 (none stock). The shïps lose
 * their ARPIA weapons, outfits, bits and strings so nothing dangles.
 */
import fs from "node:fs";
import path from "node:path";
import { parseResourceFork } from "resource_fork";

const ARPIA = process.env.CT_ARPIA
    ?? "/Users/matthew/Projects/novajs-parsing/packages/nova/Nova_Data/Plug-ins/arpia";

const all = {};
for (const f of fs.readdirSync(ARPIA)) {
    const buf = fs.readFileSync(path.join(ARPIA, f, "..namedfork/rsrc"));
    if (!buf.length) continue;
    const map = parseResourceFork(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    for (const [type, byId] of Object.entries(map)) {
        all[type] = { ...(all[type] ?? {}), ...byId };
    }
}
const raw = (type, id) => {
    const r = all[type]?.[id];
    if (!r) throw new Error(`ARPIA ${type} ${id} not found`);
    return { name: r.name, hex: Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength).toString("hex") };
};

const NONE4 = [-1, -1, -1, -1];
const ZERO4 = [0, 0, 0, 0];
const hull = (id) => ({
    type: "shïp", id, ...raw("shïp", id),
    set: {
        weapons: NONE4, weaponCounts: ZERO4, weaponAmmo: ZERO4,
        weapons2: NONE4, weaponCounts2: ZERO4, weaponAmmo2: ZERO4,
        outfits: NONE4, outfitCounts: ZERO4, outfits2: NONE4, outfitCounts2: ZERO4,
        contribute: 0n, require: 0n, availability: "", appearOn: "", onPurchase: "",
        onCapture: "", onRetire: "", movieFile: "", govt: -1,
        escortUpgradeTo: -1, escortType: -1,
    },
});
const sprite = (id) => ({ type: "rlëD", id, ...raw("rlëD", id) });

/**
 * Precedence probes: the Sylvatha (416) again under its own shïp/shän id
 * with the shän Flags word (offset 46) and AnimDelay (offset 48) replaced,
 * same sprites. The 2-set glow tells the sets apart (set 0 = core plume).
 * - 417 "CT Fold+Anim": 0x000A (0x0002 + 0x0008), AnimDelay 15. If
 *   0x0008 won, the plume would blink every half second in flight.
 * - 418 "CT Key+Anim": 0x000C (0x0004 + 0x0008), AnimDelay 15. KeyCarried
 *   alone (no carried ship) would sit on set 0 (plume always on).
 * - 419 "CT Key":      0x0004 alone (KeyCarried 0, nothing carried).
 */
const probe = (id, name, flags, animDelay) => {
    const shan = Buffer.from(raw("shän", 416).hex, "hex");
    shan.writeUInt16BE(flags, 46);
    shan.writeInt16BE(animDelay, 48);
    const ship = hull(416);
    return [
        { ...ship, id, name },
        { type: "shän", id, name, hex: shan.toString("hex") },
    ];
};

export default {
    name: "ct-corethruster",
    resources: [
        hull(415), hull(416),
        { type: "shän", id: 415, ...raw("shän", 415) },
        { type: "shän", id: 416, ...raw("shän", 416) },
        ...probe(417, "CT Fold+Anim", 0x000A, 15),
        ...probe(418, "CT Key+Anim", 0x000C, 15),
        ...probe(419, "CT Key", 0x0004, 15),
        ...[1134, 1135, 1136, 1137, 1534, 1535, 1536, 1537, 1734, 1735, 1736, 1737]
            .filter((id) => all["rlëD"]?.[id]).map(sprite),
    ],
};
