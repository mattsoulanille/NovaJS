/**
 * Credits, date, escorts and active-mission count of pulled pilots (one line
 * each), for mission-escort and wage experiments (missionescort, 2026-11-28):
 *
 *   node scripts/novaref/pilot_escorts.mjs <pilot>...
 */
import { readPilot } from "novaparse";

for (const file of process.argv.slice(2)) {
    const p = (await readPilot(file)).player;
    console.log(JSON.stringify({
        file: file.split("/").slice(-3).join("/"),
        credits: p.cash, date: p.date,
        escorts: p.escorts.map((e) => ({ ship: e.shipClass + 128, hired: e.hired })),
        active_missions: p.missions.filter((m) => m.objectives.active).length,
    }));
}
