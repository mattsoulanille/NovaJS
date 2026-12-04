// The starmap's mission indicators: the original game's own cicn icons
// placed beside active-mission and BBS-viewed destination systems.
import { SystemData } from "novadatainterface/system_data";
import * as PIXI from 'pixi.js';
import { MissionMapMark } from "../nova_plugin/missions/index.js";
import { FixedSizeLayer } from "./starmap_markers.js";
import { scalePos } from "./starmap_viewport.js";

// Active-mission markers use the original game's own icons: the ORANGE
// cicn 15000 on active-mission destination/ship systems (mission_bbs/
// notes.txt) and the GREEN cicn 15001 on the destinations of the mission
// being viewed in the Mission BBS. The green art mirrors the orange (they
// point down-right and down-left respectively), so the two marks can flank
// a shared system from opposite sides. Placement in placeMarkIcon.
// Exported because the hypergate map (gate_map.ts) draws the same active
// marks on the same SystemGraph.
export const MISSION_MARK_ACTIVE_CICN = 'nova:15000';
export const MISSION_MARK_VIEWED_CICN = 'nova:15001';

/**
 * The orange marks drawn beside the green ones. MEASURED (reference
 * "Mission list -> map (missionmap)"): when the green is an ACTIVE
 * mission's (the map opened over the `i` dialog), its system is drawn
 * green INSTEAD of orange: no orange at all there, not even another
 * mission's (a flagless job to the same Spica lost its orange too), while
 * the selected mission's other orange arrows (its ShipSyst's) stay. A
 * Mission BBS listing is not active, and its green sits beside whatever
 * orange the system has (mission_bbs/notes.txt: both marks may share a
 * system).
 */
export function orangeMarksBeside(missionMarks: readonly MissionMapMark[],
    viewedMarks: readonly MissionMapMark[],
    viewedAreActive: boolean): MissionMapMark[] {
    if (!viewedAreActive) {
        return [...missionMarks];
    }
    const green = new Set(viewedMarks.map(m => m.systemId));
    return missionMarks.filter(m => !green.has(m.systemId));
}

/** The original game's mission-mark icons (cicn 15000 orange / 15001
 * green). */
export interface MissionMarkTextures {
    active: PIXI.Texture,
    viewed: PIXI.Texture,
}

/**
 * Builds the active-mission markers using the original game's own cicn
 * icons: cicn 15000 (orange) on active-mission systems and cicn 15001
 * (green) on the destinations of the mission being viewed in the BBS
 * (mission_bbs/notes.txt). Additive and decorative: added to `layer`, the
 * map's fixed-size marks (starmap_markers.ts), so the sprites pan with the
 * map at their native size whatever the zoom, beside a ring whose half
 * size is `ringHalf()` screen px, and never intercept clicks. Marks whose
 * system is NCB-hidden (not in `systems`) are skipped; marks on unexplored
 * systems still render. Nothing is built when no icons were preloaded
 * (standalone/test graphs) or there are no marks; returns whether
 * anything was.
 */
export function buildMissionMarks(systems: ReadonlyMap<string, SystemData>,
    missionMarks: readonly MissionMapMark[],
    viewedMarks: readonly MissionMapMark[],
    textures: MissionMarkTextures | undefined,
    layer: FixedSizeLayer, ringHalf: () => number): boolean {
    if (!textures) {
        return false;
    }
    if (missionMarks.length === 0 && viewedMarks.length === 0) {
        return false;
    }
    for (const mark of missionMarks) {
        // The orange icon points DOWN-RIGHT (tip at its lower-right
        // corner): it sits above-left of the system dot, aimed at it
        // (mission_bbs/accepted_un_mission_orange_mark...png).
        placeMarkIcon(layer, systems.get(mark.systemId),
            textures.active, 1, ringHalf);
    }
    for (const mark of viewedMarks) {
        // The green icon is the mirrored art pointing DOWN-LEFT (tip at
        // its lower-left corner): it sits above-right of the dot, so
        // both icons stay legible when a system has an active AND a
        // viewed mission on it (mission_bbs/notes.txt,
        // selected_mission_destination_green_mark.png).
        placeMarkIcon(layer, systems.get(mark.systemId),
            textures.viewed, 0, ringHalf);
    }
    return true;
}

/** Places one mission-mark cicn sprite beside a system, its pointed tip
 * anchored just outside the system circle on the upper diagonal it aims
 * along. `tipAnchorX` is the tip's corner within the art: 1 = lower-right
 * (the orange down-right arrow, placed above-left of the dot), 0 =
 * lower-left (the green down-left arrow, placed above-right).
 * Non-interactive and at its native size. Nothing is placed for a system
 * that is not on the map. */
function placeMarkIcon(layer: FixedSizeLayer,
    system: SystemData | undefined,
    texture: PIXI.Texture, tipAnchorX: number, ringHalf: () => number) {
    if (!system) {
        return;
    }
    const [x, y] = scalePos(system.position);
    const sprite = new PIXI.Sprite(texture);
    sprite.eventMode = 'none';
    sprite.anchor.set(tipAnchorX, 1);
    layer.add(sprite, x, y, () => {
        const r = ringHalf();
        return [tipAnchorX === 1 ? -r : r, -r];
    });
}
