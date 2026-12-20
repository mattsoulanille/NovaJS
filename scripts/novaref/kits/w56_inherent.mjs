/**
 * Wave 56 (2026-12-20), item F (Forgejo #448): which association does mïsn
 * AvailShipType 2128+ / 3128+ test on a ship whose InherentGovt is written
 * 1128+ (attributes only) or 2128+ (combat only)? Run-only: the player's hull,
 * shïp 703 Kit Lancer, gets InherentGovt W56_F (-1, 275, 1275 or 2275), and
 * the kit's cloak port (spöb 1540) offers three jobs on its Mission BBS:
 * AvailShipType 2275 ("must be flying a ship of govt 275"), 3275 ("must not")
 * and none. gövt 275 is a run-only copy of the kit's neutral one.
 */
import { kit, over } from "./w55_lib.mjs";

const GOVT = Number(process.env.W56_F ?? 275);
const neutral = kit("gövt", 363), base = kit("mïsn", 1027);
const job = (id, name, availShipType, dispWeight) => [
    { type: "mïsn", id, name, clone: "mïsn:128", set: { ...base.set, availStel: 1540, availLoc: 0, availBits: "", shipCount: -1, shipDude: -1,
        shipSyst: -1, availShipType, dispWeight } },
    { type: "dësc", id: 4000 + id - 128, text: `${name}.` },
];
export default {
    name: `w56-inherent-${GOVT}`,
    resources: [
        { type: "gövt", id: 275, name: "W56 Inherent", clone: neutral.clone, set: { ...neutral.set, commName: "W56 Inherent", mediumName: "W56 Inherent" } },
        over("shïp", 703, { govt: GOVT }), over("sÿst", 1540, { dudes: Array(8).fill(-1), dudeProbs: Array(8).fill(0), avgShips: 0 }),
        ...job(997, "F MUST BE 2275", 2275, 30000), ...job(1027, "F MUST NOT 3275", 3275, 29999), ...job(1066, "F ANY SHIP", -1, 29998),
    ],
};
