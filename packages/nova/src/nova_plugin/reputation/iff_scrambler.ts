import { GovtData } from 'novadatainterface/govt_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { OutfitsState, OutfitsStateComponent } from '../ship/index.js';
import { criminalHere, LocalLaw } from './local_law.js';
import { LegalRecords } from './reputation.js';
import { LegalRecordsComponent } from './reputation_plugin.js';

/**
 * ============================================================================
 * The IFF scrambler (oütf ModType 48)
 * ============================================================================
 *
 * MEASURED (reference "Paint, bombs, the nonlethal bomb and the IFF
 * scrambler", wave 55, findings 6-7): a scrambler whose ModVal is one of a
 * government's Class1-4 stops that government's ships from attacking the
 * player over his legal RECORD; they read him as a neutral (yellow
 * brackets). It does nothing against a government whose flags make it an
 * enemy of his: 0x0001 xenophobic (both stock Pirate governments) and
 * 0x0004 always attacks the player still do, class or no class.
 *
 * So the rule is only about the record, and that is where it sits: every
 * verdict that judges a pilot's record takes it from {@link recordsSeenBy},
 * which keeps it from a government he fools. The flags, the enemies
 * classes and a contraband detection (GUESS: a scan finds the goods, not
 * the pilot's signal) are judged as ever, and so is PROVOCATION, which the
 * Bible excepts ("will not attack without provocation"; unmeasured): a ship
 * he shoots fights back through its recorded aggressor and never asks his
 * record.
 *
 * GUESS: an armed STELLAR of such a government is fooled as its ships are,
 * and a hailed one treats him as the neutral he passes for; the Bible says
 * "any govt". His record itself is unchanged, so landing clearance, which
 * reads it directly, is too.
 *
 * Govt CLASSES are plain numbers shared by the whole data set (a plug-in's
 * govt joins a stock class by writing its number), so they are compared as
 * written, like the enemies and allies classes and the reinforcement
 * inhibitor's (spawn/reinforcements.ts).
 *
 * Only a player has legal records, so only a player's scrambler does
 * anything (the Bible: "will only work when carried by the player").
 */

/** Whether one of `outfits` is a scrambler that fools `govt`. */
export function scramblerFools(govt: GovtData,
    outfits: OutfitsState | undefined,
    gameData: SimulationGameDataInterface): boolean {
    for (const [id, { count }] of outfits ?? []) {
        // Aboard a ship in a simulation world, so staged and cached.
        const fooled = count > 0
            ? gameData.data.Outfit.getCached(id)?.iffScramblerClass : null;
        if (fooled !== null && fooled !== undefined
            && govt.classes.includes(fooled)) {
            return true;
        }
    }
    return false;
}

/**
 * The legal records of `pilot` (a player's ship) as ships of `govt` read
 * them where `law` is in force: his own, or none when they would make him a
 * criminal and his scrambler fools `govt`. The outfits are only looked
 * through in that case, so an honest pilot's cost nothing. Pure over synced
 * state, so every peer and display agrees.
 */
export function recordsSeenBy(govt: GovtData | undefined,
    pilot: Entity | undefined, law: LocalLaw,
    gameData: SimulationGameDataInterface): LegalRecords | undefined {
    const records = pilot?.components.get(LegalRecordsComponent);
    if (govt && records && criminalHere(govt, records, law)
        && scramblerFools(govt, pilot?.components.get(OutfitsStateComponent),
            gameData)) {
        return undefined;
    }
    return records;
}
