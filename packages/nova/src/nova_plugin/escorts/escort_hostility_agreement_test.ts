import 'jasmine';
import { getDefaultGovtData, GovtData } from 'novadatainterface/govt_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { Entity } from 'nova_ecs/entity';
import { AggressionComponent } from '../combat/index.js';
import { DisabledComponent } from '../ship/index.js';
import { EscortCommandComponent } from '../player/index.js';
import {
    EscortHostilityContext, isHostileTo,
} from './escort_command_plugin.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import { GovtComponent } from '../core/index.js';
import { isHostileTarget, styleForTarget } from '../combat/index.js';
import { AggressionSuppressGovtsComponent } from '../ncb/index.js';
import { ShootAllWeaponsComponent } from '../npc/index.js';
import { FiringGroupComponent } from '../ship/index.js';
import { LegalRecordsComponent, localLawIn } from '../reputation/index.js';
import { OutfitsStateComponent, ShipComponent } from '../ship/index.js';
import { TargetComponent, WeaponsStateComponent } from '../ship/index.js';

/**
 * ============================================================================
 * THE TWO HOSTILITY READERS MUST AGREE
 * ============================================================================
 *
 * There are two implementations of "is that ship hostile to me":
 *
 *   - hostility.ts's `styleForTarget` — the HUD's target corners, the
 *     first-hostile cue, and the 'r' key (through `isHostileTarget`);
 *   - escort_command_plugin's `isHostileTo` — what the owner's ESCORTS act
 *     on: which intruder 'defend' engages, which ship a formation escort's
 *     front-quadrant turrets fire at, and whether a running engagement is
 *     still justified.
 *
 * They are separate functions because they read different shapes (one takes
 * a player entity and an entity lookup, the other a per-tick context the
 * escort brain assembles once), and each is documented as matching the
 * other TIER FOR TIER. Nothing enforced that. It drifted: the corners grew
 * an escort-command tier — a rival's escort ORDERED onto you ('f', or
 * holding its leader's perimeter against you) is hostile before its first
 * shot lands — and `isHostileTo` did not, so 'defend' stood and watched a
 * ship the HUD was painting red until it opened fire and the recent-
 * aggression tier caught up half a second later. The own-flock tier was
 * missing on the escort side too.
 *
 * So: one table, both functions, every tier. A tier added to either side
 * without the other fails here.
 *
 * ---------------------------------------------------------------------------
 * THE TWO PLACES THEY LEGITIMATELY DIFFER (both pinned separately below)
 * ---------------------------------------------------------------------------
 *
 *  1. DISABLED. The corners answer 'disabled' (gray), never 'hostile', so a
 *     hulk is never "the nearest hostile". `isHostileTo` has no such tier
 *     because its two callers filter DisabledComponent out of the candidate
 *     scan themselves, and BECAUSE 'defend' needs the opposite question
 *     answered mid-engagement (attack-until-disabled ends the engagement
 *     there, which it does by checking DisabledComponent explicitly).
 *  2. ATTACKING THE ESCORT ITSELF. `isHostileTo` takes the posture tier's
 *     target gate as "the root OR this escort", a deliberate superset: a
 *     ship shooting at the escort is the escort's problem even when the
 *     owner has not been touched. The owner's corners quite correctly stay
 *     political — it is not attacking THEM.
 */

const ROOT = 'root-uuid';
const ESCORT = 'escort-uuid';
const OTHER = 'other-uuid';

function govt(over: Partial<GovtData>): GovtData {
    return { ...getDefaultGovtData(), ...over };
}

const PIRATE = govt({ id: 'nova:137', classes: [50] });
PIRATE.flags.xenophobic = true;
const CIVILIAN = govt({ id: 'nova:157', classes: [7, 50] });
const FEDERATION = govt({ id: 'nova:128', classes: [1], allies: [1] });
const BUREAU = govt({ id: 'nova:164' });
BUREAU.flags.alwaysAttacksPlayer = true;

const GOVTS: { [id: string]: GovtData } = {
    'nova:137': PIRATE, 'nova:157': CIVILIAN, 'nova:128': FEDERATION,
    'nova:164': BUREAU,
};

/**
 * The system every row stands in unless it names another: the Civvies'
 * (nova:157) own space, so a criminal record with them is judged by the
 * law in force there (reference A14, reputation/local_law.ts).
 */
const CIVVIE_SPACE = 'test:civvie-space';
/** An IFF scrambler for govt class 50. */
const SCRAMBLER = 'test:scrambler';
/** A system nobody owns. */
const NOWHERE = 'test:nowhere';

/** The Govt / System getCached both readers use, and nothing else. */
const gameData = {
    data: {
        Govt: { getCached: (id: string) => GOVTS[id] },
        Outfit: {
            getCached: () => ({
                ...getDefaultOutfitData(), iffScramblerClass: 50,
            }),
        },
        System: {
            getCached: (id: string) => id === CIVVIE_SPACE
                ? { govt: 'nova:157' } : { govt: null },
        },
    },
} as never;

const NOW = 100_000;

/** One row of the matrix: a world, and what both readers should say. */
interface Row {
    name: string;
    /** Builds the ships. `other` is the candidate; `root` is the owner. */
    build(): { other: Entity, root: Entity, extra?: [string, Entity][] };
    hostile: boolean;
    /** The system the ships meet in (default CIVVIE_SPACE). */
    systemId?: string;
}

const ROWS: Row[] = [
    // --- Politics (tier 4) ---
    {
        name: 'a xenophobic pirate, minding its own business',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'travel' }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a civilian trader going about its business',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 1, mode: 'travel' }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a govt-less ship (another player, an ex-escort)',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER).addComponent(ShipComponent,
                { id: 'nova:1' }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a govt whose ENEMIES include the owner\'s class',
        hostile: true,
        build: () => {
            const enemy = govt({ id: 'nova:900', enemies: [1] });
            GOVTS['nova:900'] = enemy;
            return {
                other: new Entity(OTHER)
                    .addComponent(ShipComponent, { id: 'nova:1' })
                    .addComponent(GovtComponent, { id: 'nova:900' })
                    .addComponent(NpcComponent, { aiType: 3 }),
                root: new Entity(ROOT)
                    .addComponent(GovtComponent, { id: 'nova:128' }),
            };
        },
    },
    {
        name: 'an ALLY of the owner\'s government (friendly, not hostile)',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:128' }),
            root: new Entity(ROOT)
                .addComponent(GovtComponent, { id: 'nova:128' }),
        }),
    },
    {
        name: 'a govt the owner is CRIMINAL with (legal record below '
            + '-CrimeTol)',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 3 }),
            root: new Entity(ROOT)
                .addComponent(LegalRecordsComponent,
                    new Map([[CIVVIE_SPACE, -30_000]])),
        }),
    },
    {
        name: 'the same govt, with an IFF SCRAMBLER of its class aboard (oütf '
            + 'ModType 48, wave 55)',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 3 }),
            root: new Entity(ROOT)
                .addComponent(OutfitsStateComponent,
                    new Map([[SCRAMBLER, { count: 1 }]]))
                .addComponent(LegalRecordsComponent,
                    new Map([[CIVVIE_SPACE, -30_000]])),
        }),
    },
    {
        name: 'a xenophobic pirate of the scrambler\'s class (it is not '
            + 'fooled)',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 3 }),
            root: new Entity(ROOT).addComponent(OutfitsStateComponent,
                new Map([[SCRAMBLER, { count: 1 }]])),
        }),
    },
    {
        name: 'a WARSHIP of a govt the owner is criminal with, OUTSIDE its '
            + 'space (A14: its law does not run there)',
        hostile: false,
        systemId: NOWHERE,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 3 }),
            root: new Entity(ROOT)
                .addComponent(LegalRecordsComponent,
                    new Map([[CIVVIE_SPACE, -30_000]])),
        }),
    },
    {
        name: 'a pirate the owner\'s ränk 0x0100 suppresses',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 3 }),
            root: new Entity(ROOT)
                .addComponent(AggressionSuppressGovtsComponent,
                    new Set(['nova:137'])),
        }),
    },

    // --- On sight: hostility is the SHIP's, not its govt's (K9) ---
    // Reference K9 and Matthew's ruling (2026-11-23): "IFF bracket colors
    // correspond to hostility regardless of govt's stance". A trader of a
    // govt hostile to the owner does not hunt them, so it is not hostile
    // until it actually attacks (the posture rows above).
    {
        name: 'a wimpy TRADER (AI 1) of a xenophobic govt',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 1, mode: 'travel' }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a brave TRADER (AI 2) of an always-attacks-player govt',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:164' })
                .addComponent(NpcComponent, { aiType: 2, mode: 'travel' }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a WARSHIP (AI 3) of an always-attacks-player govt',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:164' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'patrol' }),
            root: new Entity(ROOT),
        }),
    },
    // An UNARMED hunter hunts nobody on sight (on_sight.ts's isArmed;
    // reference "Unarmed on-sight hostiles (unarmed)": yellow corners on
    // the original, and the escorts' untargeted `f` left it alone).
    {
        name: 'an UNARMED warship (AI 3) of an always-attacks-player govt',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:164' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'patrol' })
                .addComponent(WeaponsStateComponent, new Map()),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'an UNARMED interceptor (AI 4) of a govt the owner is CRIMINAL '
            + 'with',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 4, mode: 'patrol' })
                .addComponent(WeaponsStateComponent, new Map()),
            root: new Entity(ROOT)
                .addComponent(LegalRecordsComponent,
                    new Map([[CIVVIE_SPACE, -30_000]])),
        }),
    },
    {
        name: 'the same unarmed warship once it ATTACKS the owner',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:164' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'attack' })
                .addComponent(TargetComponent, { target: ROOT })
                .addComponent(WeaponsStateComponent, new Map()),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'an ARMED warship (a gun) of an always-attacks-player govt',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:164' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'patrol' })
                .addComponent(WeaponsStateComponent, new Map([['nova:128',
                    { count: 2, firing: false, fireGroup: 'primary',
                        reach: 600 }]])),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a warship of an always-attacks-player govt with POINT DEFENSE '
            + 'only (armed: red on the original)',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:164' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'patrol' })
                .addComponent(WeaponsStateComponent, new Map([['nova:133',
                    { count: 1, firing: false, fireGroup: 'pointDefense',
                        reach: 300 }]])),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a warship of an always-attacks-player govt with a FIGHTER BAY '
            + 'only (unarmed: yellow on the original)',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:164' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'patrol' })
                // A bay's state has no reach (WeaponState.reach).
                .addComponent(WeaponsStateComponent, new Map([['nova:150',
                    { count: 1, firing: false, fireGroup: 'secondary' }]])),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a TRADER of a govt the owner is CRIMINAL with',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 1, mode: 'travel' }),
            root: new Entity(ROOT)
                .addComponent(LegalRecordsComponent,
                    new Map([[CIVVIE_SPACE, -30_000]])),
        }),
    },
    {
        name: 'an INTERCEPTOR (AI 4) of a govt the owner is CRIMINAL with',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 4, mode: 'patrol' }),
            root: new Entity(ROOT)
                .addComponent(LegalRecordsComponent,
                    new Map([[CIVVIE_SPACE, -30_000]])),
        }),
    },
    {
        name: 'a brainless bay fighter of a pirate WARSHIP carrier',
        hostile: true,
        build: () => {
            const carrier = new Entity('carrier')
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'patrol' });
            return {
                other: new Entity(OTHER)
                    .addComponent(ShipComponent, { id: 'nova:1' })
                    .addComponent(GovtComponent, { id: 'nova:137' })
                    .addComponent(FormationComponent,
                        { leader: 'carrier', slot: 0 }),
                root: new Entity(ROOT),
                extra: [['carrier', carrier]],
            };
        },
    },
    {
        name: 'a brainless bay fighter of a pirate TRADER carrier',
        hostile: false,
        build: () => {
            const carrier = new Entity('carrier')
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 2, mode: 'travel' });
            return {
                other: new Entity(OTHER)
                    .addComponent(ShipComponent, { id: 'nova:1' })
                    .addComponent(GovtComponent, { id: 'nova:137' })
                    .addComponent(FormationComponent,
                        { leader: 'carrier', slot: 0 }),
                root: new Entity(ROOT),
                extra: [['carrier', carrier]],
            };
        },
    },

    // --- Bought off (tier 2b) ---
    {
        name: 'a pirate the OWNER bribed (the reprieve holds for the visit)',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, {
                    aiType: 3, pacifiedFrom: ROOT,
                }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'the same pirate once the bribe is voided (provoked)',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 3 }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a pirate that bribed SOMEBODY ELSE',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, {
                    aiType: 3, pacifiedFrom: 'somebody-else',
                }),
            root: new Entity(ROOT),
        }),
    },

    // --- NPC posture (tier 3a) ---
    {
        name: 'a neutral trader currently ATTACKING the owner',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 1, mode: 'attack' })
                .addComponent(TargetComponent, { target: ROOT }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a neutral trader FLEEING the owner (posture, not target)',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 1, mode: 'flee' })
                .addComponent(TargetComponent, { target: ROOT }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a neutral warship attacking SOMEBODY ELSE',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'attack' })
                .addComponent(TargetComponent, { target: 'a third party' }),
            root: new Entity(ROOT),
        }),
    },
    // --- Fighting back against the owner's flock (tier 3c) ---
    {
        name: 'a neutral trader FIGHTING BACK against the owner\'s escort '
            + 'that shot it (reference wave 12)',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent,
                    { aiType: 2, mode: 'attack', aggressor: 'sibling' })
                .addComponent(TargetComponent, { target: 'sibling' }),
            root: new Entity(ROOT),
            extra: [['sibling', new Entity('sibling')
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(FormationComponent, { leader: ROOT, slot: 1 })]],
        }),
    },
    {
        name: 'a neutral trader FLEEING the owner\'s escort that shot it',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent,
                    { aiType: 2, mode: 'flee', aggressor: 'sibling' })
                .addComponent(TargetComponent, { target: 'sibling' }),
            root: new Entity(ROOT),
            extra: [['sibling', new Entity('sibling')
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(FormationComponent, { leader: ROOT, slot: 1 })]],
        }),
    },
    {
        name: 'a neutral warship attacking a ship that is NOT the owner\'s, '
            + 'its aggressor',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent,
                    { aiType: 3, mode: 'attack', aggressor: 'stranger' })
                .addComponent(TargetComponent, { target: 'stranger' }),
            root: new Entity(ROOT),
            extra: [['stranger', new Entity('stranger')
                .addComponent(ShipComponent, { id: 'nova:1' })]],
        }),
    },
    {
        name: 'the legacy dev-enemy ShootAllWeapons marker, aimed at us',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(ShootAllWeaponsComponent, undefined)
                .addComponent(TargetComponent, { target: ROOT }),
            root: new Entity(ROOT),
        }),
    },

    // --- ESCORT COMMAND (tier 3a's second reading) — F4's finding ---
    {
        name: 'a RIVAL\'S ESCORT ordered to ATTACK us (\'f\'), before its '
            + 'first shot',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(FormationComponent,
                    { leader: 'rival', slot: 0 })
                .addComponent(EscortCommandComponent,
                    { command: 'attack', target: ROOT })
                .addComponent(TargetComponent, { target: ROOT }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a rival\'s escort DEFENDING its leader against us',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(FormationComponent,
                    { leader: 'rival', slot: 0 })
                .addComponent(EscortCommandComponent,
                    { command: 'defend', target: ROOT })
                .addComponent(TargetComponent, { target: ROOT }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a rival\'s escort defending against SOMEBODY ELSE',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(FormationComponent,
                    { leader: 'rival', slot: 0 })
                .addComponent(EscortCommandComponent,
                    { command: 'defend', target: 'a third party' })
                .addComponent(TargetComponent, { target: 'a third party' }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a rival\'s escort on \'defend\' with NO intruder found',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(FormationComponent,
                    { leader: 'rival', slot: 0 })
                .addComponent(EscortCommandComponent, { command: 'defend' })
                .addComponent(TargetComponent, { target: undefined }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a rival\'s escort merely flying FORMATION, targeting us',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(FormationComponent,
                    { leader: 'rival', slot: 0 })
                .addComponent(EscortCommandComponent,
                    { command: 'formation' })
                .addComponent(TargetComponent, { target: ROOT }),
            root: new Entity(ROOT),
        }),
    },

    // --- Recent aggression (tier 3b) ---
    {
        name: 'a govt-less RIVAL PLAYER that shot us seconds ago',
        hostile: true,
        build: () => ({
            other: new Entity(OTHER).addComponent(ShipComponent,
                { id: 'nova:1' }),
            root: new Entity(ROOT).addComponent(AggressionComponent,
                new Map([[OTHER, { at: NOW - 5_000, damage: 100, hostile: true }]])),
        }),
    },
    {
        name: 'a rival player whose aggression has AGED OUT',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER).addComponent(ShipComponent,
                { id: 'nova:1' }),
            root: new Entity(ROOT).addComponent(AggressionComponent,
                new Map([[OTHER, { at: NOW - 120_000, damage: 100, hostile: true }]])),
        }),
    },

    // --- Own flock (tier 2) ---
    {
        name: 'the owner\'s OWN escort, govt-less as every capture leaves it',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(FormationComponent, { leader: ROOT, slot: 0 }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'the owner\'s own escort that somehow KEPT a hostile govt '
            + '(the guard, not a live path)',
        hostile: false,
        build: () => ({
            other: new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(FormationComponent, { leader: ROOT, slot: 0 }),
            root: new Entity(ROOT),
        }),
    },
    {
        name: 'a bay fighter two hops down the owner\'s own flock',
        hostile: false,
        build: () => {
            const carrier = new Entity('carrier')
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(FormationComponent, { leader: ROOT, slot: 0 });
            return {
                other: new Entity(OTHER)
                    .addComponent(ShipComponent, { id: 'nova:1' })
                    .addComponent(GovtComponent, { id: 'nova:137' })
                    .addComponent(FiringGroupComponent, { group: 'carrier' }),
                root: new Entity(ROOT),
                extra: [['carrier', carrier]],
            };
        },
    },
];

describe('isHostileTo agrees with styleForTarget, tier for tier', () => {
    /** Both readers over the same world. */
    function verdicts(row: Row) {
        const { other, root, extra } = row.build();
        const entities = new Map<string, Entity>([
            [OTHER, other], [ROOT, root], ...(extra ?? []),
        ]);
        const getEntity = (uuid: string) => entities.get(uuid);
        const systemId = row.systemId ?? CIVVIE_SPACE;
        const ctx: EscortHostilityContext = {
            rootGovt: root.components.get(GovtComponent)
                ? GOVTS[root.components.get(GovtComponent)!.id] : undefined,
            gameData,
            rootEntity: root,
            law: localLawIn(gameData, systemId),
            now: NOW,
            getEntity,
        };
        return {
            corners: styleForTarget(OTHER, other, ROOT, root, gameData,
                getEntity, NOW, systemId),
            scan: isHostileTarget(OTHER, other, {
                viewerUuid: ROOT, viewerEntity: root, entities,
                gameData, now: NOW, systemId,
            }),
            escorts: isHostileTo(other, OTHER, ROOT, ESCORT, ctx),
        };
    }

    for (const row of ROWS) {
        it(`${row.name}: ${row.hostile ? 'HOSTILE' : 'not hostile'} to `
            + 'both', () => {
                const { corners, scan, escorts } = verdicts(row);
                expect(corners === 'hostile').withContext('target corners')
                    .toBe(row.hostile);
                expect(scan).withContext('the \'r\' key scan')
                    .toBe(row.hostile);
                expect(escorts).withContext('the escort brains')
                    .toBe(row.hostile);
            });
    }

    it('covers every tier the two rules claim to share', () => {
        // A cheap tripwire: the table is the deliverable, so notice if it
        // is ever gutted down to the political rows.
        expect(ROWS.length).toBeGreaterThanOrEqual(20);
    });
});

describe('where the two readers legitimately differ', () => {
    const entitiesOf = (other: Entity, root: Entity) =>
        new Map<string, Entity>([[OTHER, other], [ROOT, root]]);

    function ctxFor(root: Entity, entities: Map<string, Entity>):
        EscortHostilityContext {
        return {
            rootGovt: undefined, gameData, rootEntity: root,
            law: localLawIn(gameData, CIVVIE_SPACE),
            now: NOW,
            getEntity: (uuid: string) => entities.get(uuid),
        };
    }

    it('DISABLED: the corners say \'disabled\', and the escort brains rely '
        + 'on their callers\' own filter instead', () => {
            const hulk = new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:137' })
                .addComponent(NpcComponent, { aiType: 3 })
                .addComponent(DisabledComponent, { repairAt: null, hulk: true });
            const root = new Entity(ROOT);
            const entities = entitiesOf(hulk, root);

            // The HUD paints it gray, and 'r' never picks it.
            expect(styleForTarget(OTHER, hulk, ROOT, root, gameData,
                u => entities.get(u), NOW, CIVVIE_SPACE)).toBe('disabled');
            expect(isHostileTarget(OTHER, hulk, {
                viewerUuid: ROOT, viewerEntity: root, entities, gameData,
                now: NOW, systemId: CIVVIE_SPACE,
            })).toBeFalse();

            // isHostileTo still calls the pirate a pirate — which is why
            // BOTH its callers (the defend intruder scan and the turret
            // scan) skip DisabledComponent before ever asking, and why the
            // running-engagement check tests it explicitly. Pinned so the
            // difference stays a documented one.
            expect(isHostileTo(hulk, OTHER, ROOT, ESCORT,
                ctxFor(root, entities))).toBeTrue();
        });

    it('ATTACKING THE ESCORT ITSELF: hostile to the escort, political to '
        + 'the owner\'s corners', () => {
            const attacker = new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(GovtComponent, { id: 'nova:157' })
                .addComponent(NpcComponent, { aiType: 3, mode: 'attack' })
                // Shooting the ESCORT, and the owner not at all.
                .addComponent(TargetComponent, { target: ESCORT });
            const root = new Entity(ROOT);
            const entities = entitiesOf(attacker, root);

            expect(styleForTarget(OTHER, attacker, ROOT, root, gameData,
                u => entities.get(u), NOW, CIVVIE_SPACE)).toBe('neutral');
            // A deliberate superset: a ship shooting the escort is the
            // escort's business whether or not the owner has been touched.
            expect(isHostileTo(attacker, OTHER, ROOT, ESCORT,
                ctxFor(root, entities))).toBeTrue();
        });

    it('and the same escort-command tier applies to a ship attacking the '
        + 'ESCORT under orders', () => {
            const ordered = new Entity(OTHER)
                .addComponent(ShipComponent, { id: 'nova:1' })
                .addComponent(EscortCommandComponent,
                    { command: 'attack', target: ESCORT })
                .addComponent(TargetComponent, { target: ESCORT });
            const root = new Entity(ROOT);
            const entities = entitiesOf(ordered, root);
            expect(isHostileTo(ordered, OTHER, ROOT, ESCORT,
                ctxFor(root, entities))).toBeTrue();
        });
});
