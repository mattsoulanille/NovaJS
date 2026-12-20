import { getDefaultTurretBlindSpots, TurretBlindSpots } from "./blind_spots.js";
import { getDefaultSpaceObjectData, getDefaultSpaceObjectPhysics, SpaceObjectData, SpaceObjectPhysics } from "./space_object_data.js";


export interface ShipPhysics extends SpaceObjectPhysics {
    freeMass: number;
    freeCargo: number;
    maxGuns: number;
    maxTurrets: number;
    // Hyperspace jump behavior (EVN Bible, shïp Flags/Flags2 and oütf
    // ModTypes 23/37):
    // The hull's JUMP RATE: how fast its whole hyperspace jump sequence
    // runs against a normal hull's (shïp Flags 0x0001 "slow jumping (75%
    // normal speed)", 0x0002 "semi-fast (125%)", 0x0004 "fast (150%)").
    // MEASURED on the original: 0.7 / 1.3 / 1.6, not the Bible's figures
    // (novaparse ship_parse.ts; nova jump_plugin.ts THE JUMP RATE). 1 for
    // a normal hull.
    jumpSpeedMult: number;
    // shïp Flags2 0x0020, or the "fast jumping" outfit (ModType 37).
    canJumpWithoutSlowing: boolean;
    // Change to the no-jump zone's radius in pixels ("hyperspace dist
    // mod" outfits, ModType 23; the standard radius is 1000).
    jumpDistanceMod: number;
    // Fuel burned per second while the afterburner is engaged.
    // 0 means the ship has no afterburner.
    afterburner: number;
    // Number of hyperspace hops IN ALL one jump initiation flies ("multi-jump"
    // outfits, ModType 32; summed across outfits): ModVal 2 goes two
    // systems (reference MJ, wave 52). 0 or 1 means a normal single jump.
    multiJump: number;
    // Whether the ship slowly regenerates hyperspace fuel on its own
    // ("auto-refueller" outfits, ModType 19). Granted if any outfit has it.
    autoRefuel: boolean;
    // Signed change to the number of days each hyperspace jump takes
    // ("hyperspace speed mod" outfits, ModType 22; summed across
    // outfits). Negative speeds jumps up; the effective per-jump time is
    // still floored at 1 day (see calendar.ts daysPerJump). 0 = no mod.
    hyperspaceSpeedMod: number;
    // shïp Flags3 0x0010 "Ship ignores gravity", or a "gravity resistance"
    // outfit (oütf ModType 41): spöb Gravity does not move the ship.
    // Granted if any outfit has it.
    ignoresGravity: boolean;
}

export function getDefaultShipPhysics(): ShipPhysics {
    return {
        ...getDefaultSpaceObjectPhysics(),
        freeMass: 0,
        freeCargo: 0,
        maxGuns: 0,
        maxTurrets: 0,
        jumpSpeedMult: 1,
        canJumpWithoutSlowing: false,
        jumpDistanceMod: 0,
        afterburner: 0,
        multiJump: 0,
        autoRefuel: false,
        hyperspaceSpeedMod: 0,
        ignoresGravity: false,
    }
}

/**
 * shïp Flags2 0x0100-0x4000 (EVN Bible ~:2578): when an AI-flown ship of
 * this class turns its cloak on. 45 of the 288 stock hulls set at least
 * one bit (the Wraiths, the Zephyrs, the "Cloaking" variants). 0x0800,
 * 0x0100 and 0x0200 are read (nova npc/npc_cloak.ts, reference "Wraith and
 * NPC cloaking (wraithcloak)"); the rest are data only
 * (docs/npc_behavior_gaps.md C1).
 */
export interface ShipAICloakFlags {
    /** 0x0100: "cloak when their weapon goes into burst reload". */
    onBurstReload: boolean;
    /** 0x0200: "cloak when running away". */
    whenRunningAway: boolean;
    /** 0x0400: "cloak when hyperspacing". */
    whenHyperspacing: boolean;
    /** 0x0800: "cloak when just flying around". Stock: the Wraith (Adult)
     * and (Youth), shïp 168 and 169. */
    whenFlyingAround: boolean;
    /** 0x1000: "will not uncloak until close to their target". */
    untilCloseToTarget: boolean;
    /** 0x2000: "cloak when docking". No stock hull sets it. */
    whenDocking: boolean;
    /** 0x4000: "cloak when preemptively attacked". */
    whenPreemptivelyAttacked: boolean;
}

export function getDefaultShipAICloakFlags(): ShipAICloakFlags {
    return {
        onBurstReload: false,
        whenRunningAway: false,
        whenHyperspacing: false,
        whenFlyingAround: false,
        untilCloseToTarget: false,
        whenDocking: false,
        whenPreemptivelyAttacked: false,
    };
}

/**
 * The shïp hull flags that tell an AI pilot how to fly the class, decoded
 * to named booleans, plumbed for the NPC behaviours in
 * docs/npc_behavior_gaps.md. Read by the sim: 0x0080, 0x0040, the Flags3
 * mining / shuttle bits and the 0x0800 / 0x0100 / 0x0200 cloak bits (nova
 * npc/); the others are data only until measured (W1, C1).
 * Stock counts are over the 288 hulls of the base "Nova Files".
 */
export interface ShipAIFlags {
    /** shïp Flags2 0x0001 (~:2569): "Ship exhibits swarming behavior". 155 stock hulls. */
    swarms: boolean;
    /** shïp Flags2 0x0002 (~:2570): "Ship prefers standoff attacks". 142 stock hulls. */
    prefersStandoff: boolean;
    /**
     * shïp Flags2 0x0080 (~:2576): "AI ships of this type will run
     * away/dock if out of ammo for all ammo-using weapons". 278 stock hulls.
     * Read by nova npc/npc_out_of_ammo.ts (reference W1 wave 15).
     */
    runsAwayWhenOutOfAmmo: boolean;
    /**
     * shïp Flags 0x0040 (~:2521): "Ship always has afterburner (for AIs
     * only)". 67 stock hulls. Read by nova npc/npc_afterburner.ts
     * (reference W1 wave 15).
     */
    alwaysHasAfterburner: boolean;
    /**
     * shïp Flags 0x0020 (~:2519): "Ship has afterburner when player has an
     * advanced combat rating". The Bible does not say which threshold
     * counts as advanced; in multiplayer it is also a per-player input to
     * an NPC's loadout, which needs a ruling before anything reads it.
     * 197 stock hulls.
     */
    afterburnerAtAdvancedRating: boolean;
    /**
     * shïp Flags3 0x0001 (~:2645): "Ship destroys asteroids". Stock: the
     * two Mu'Hari Zephyrs (375, 376) and the Asteroid Miner (379).
     */
    destroysAsteroids: boolean;
    /**
     * shïp Flags3 0x0002 (~:2646): "Ship scoops asteroid debris". Stock:
     * the Asteroid Miner (379) and the four in-system shuttles (391-394);
     * see `shuttlesBetweenStellars` for how the two are told apart.
     */
    scoopsAsteroidDebris: boolean;
    /**
     * Flags3 0x0002 WITHOUT a mining scoop (oütf ModType 31) among the
     * hull's DefaultItems: "If you set this flag but don't also provide a
     * mining scoop in the DefaultItems, the ship will instead shuttle back
     * and forth between friendly stellars in the system" (~:2647-2650).
     * Derived at parse time so consumers need not resolve the outfits.
     * Stock: shïp 391 Shuttle, 392 Heavy Shuttle, 393 Cargo Drone and 394
     * Sprite; the Asteroid Miner carries the Asteroid Scoop (oütf 271), so
     * it is a miner, not a shuttle.
     */
    shuttlesBetweenStellars: boolean;
    /** shïp Flags2 0x0100-0x4000: when the AI cloaks. */
    cloak: ShipAICloakFlags;
}

export function getDefaultShipAIFlags(): ShipAIFlags {
    return {
        swarms: false,
        prefersStandoff: false,
        runsAwayWhenOutOfAmmo: false,
        alwaysHasAfterburner: false,
        afterburnerAtAdvancedRating: false,
        destroysAsteroids: false,
        scoopsAsteroidDebris: false,
        shuttlesBetweenStellars: false,
        cloak: getDefaultShipAICloakFlags(),
    };
}

/** One shïp stock weapon slot (WeapType, WeapCount, AmmoLoad). */
export interface StockWeapon {
    /** The wëap (WeapType). */
    weapon: string;
    /** The outfit the weapon mounts through (an oütf, or an implicit one). */
    outfit: string;
    /**
     * For a fighter bay, the outfit its fighters are (the oütf that feeds
     * the bay, or an implicit one); null for any other weapon.
     */
    fighters: string | null;
    /** WeapCount: how many of the weapon. */
    count: number;
    /** AmmoLoad: the slot's rounds; -1 or 0 is none (EVN Bible ~:2392). */
    ammo: number;
}

/** A ship class's escort speech (ShipData.escortVoice). */
export interface EscortVoice {
    /** The gövt VoiceType it came from (0-7, 1000-1007 or 2000-2007). */
    voiceType: number;
    /** Global snd ids of the acknowledgement set (1000 + 100 x type + 0..9). */
    acknowledge: string[];
    /** Global snd ids of the targeting set (+10..19). */
    target: string[];
    /** Global snd ids of the victory set (+20..29). */
    victory: string[];
    /** Which half of an EVEN-sized set a ship may use: each ship picks
     * ('ship'), odd ids only, or even ids only. */
    parity: 'ship' | 'odd' | 'even';
}

/**
 * The sounds one ship may speak from a voice set: the whole set when it has
 * an odd number of sounds, otherwise only its odd or even ids (EVN Bible
 * gövt VoiceType). `shipIsOdd` is that ship's own pick for parity 'ship'.
 */
export function shipVoiceSounds(set: readonly string[], parity: EscortVoice['parity'],
    shipIsOdd: boolean): string[] {
    if (set.length % 2 !== 0) {
        return [...set];
    }
    const wantOdd = parity === 'odd' || (parity === 'ship' && shipIsOdd);
    return set.filter(id => {
        const n = Number(id.slice(id.lastIndexOf(':') + 1));
        return (n % 2 === 1) === wantOdd;
    });
}

export interface ShipData extends SpaceObjectData {
    physics: ShipPhysics;
    /**
     * The shipyard browse picture: the thumbnail in the ship grid and the
     * preview beside it. A plain render of the ship.
     */
    pict: string;
    /**
     * The larger painted scene the shipyard's "More Info" dialog shows —
     * the ship staged against a station, planet or nebula, which is
     * different art from `pict` rather than a scaled copy of it (see the
     * shipyard/*_info.png reference screenshots).
     *
     * The shipyard dësc's (13000 + id - 128) Graphic. Null when the ship
     * has no dedicated info picture, in which case the dialog shows the
     * original's compact sheet (PICT 8506) instead. Plug-ins routinely
     * omit it.
     */
    infoPict: string | null;
    /**
     * The same picture for the bar's hire dialog, whose Info reads the
     * HIRE dësc's (14000 + id - 128) Graphic, not the shipyard dësc's
     * (reference w63_compactinfo / _b: a hull with only the shipyard
     * Graphic got the compact sheet in the hire dialog, one with only the
     * hire Graphic the picture sheet there). Every hireable stock hull
     * gives both dëscs the same Graphic. Null when there is none.
     */
    hireInfoPict: string | null;
    /**
     * The 128x64 HUD target render the original's target display shows
     * (PICT 3000 + shïp id - 128; a later ship with the same base sprite
     * and none of its own reuses the first one's, EVN Bible ~:2700). Null
     * when neither exists (plug-in ships routinely have none). NovaJS
     * draws the live ship there instead unless the player turns the
     * "Live target view" enhancement off.
     */
    targetPict: string | null;
    desc: string;
    outfits: { [index: string]: number }
    /**
     * The shïp's stock weapon slots as written (WeapType / WeapCount /
     * AmmoLoad, both blocks of four, in slot order), each as the outfit it
     * mounts through. `outfits` already holds these weapons and their
     * AmmoLoad rounds, merged with the DefaultItems and summed by id; this
     * keeps which load came with which weapon, for the ship-info sheet's
     * Standard Weapons line.
     */
    stockWeapons: StockWeapon[];
    initialExplosion: string | null;
    finalExplosion: string | null;
    /**
     * shïp Explode2 + 1000 (EVN Bible ~:2445): "You can also add 1000 to
     * the value of this field in the same manner as the ExplodeType field
     * in the wëap resource" — and wëap ExplodType 1000-1063 (~:3159) is
     * "Explosion type 0-63, plus a random number of type-0 explosions
     * around it".
     *
     * So this is the id of the SPARKS explosion scattered around the final
     * fireball: explosion type 0, which is bööm 128 ("FAE Small" in the
     * stock data), resolved in the ship's own id space rather than assumed
     * to be `nova:128`. Null when Explode2 < 1000 (no sparks). 179 of the
     * 288 stock ships set the +1000 bit.
     *
     * This is the field the display's nested-explosion path wants;
     * `largeExplosion` below is a DIFFERENT mechanic that used to be
     * miswired into it.
     */
    finalExplosionSparks: string | null;
    /**
     * shïp DeathDelay >= 60 frames (EVN Bible ~:2427): "The ship
     * disintegrates for this number of frames and then disappears in a
     * huge explosion. The exact size of the resulting fireball is
     * proportional to the ship's mass," as against 0-59 which "disappears
     * in a single fireball".
     *
     * So this flag means ONE fireball, drawn big — nothing to do with the
     * `finalExplosionSparks` scatter above. 86 of the 288 stock ships
     * qualify (masses 90 to 10000 tons). See finalExplosionScale in
     * nova_plugin/ship_explosion.ts for the size, which is derived from
     * the same mass-proportional radius as the blast that damages.
     */
    largeExplosion: boolean;
    deathDelay: number;
    displayWeight: number;
    /**
     * 64-bit flag set contributed while flying this ship, as a hex
     * string (JSON-safe; decode with BigInt). Combined with outfit
     * Contribute sets and checked against Require sets.
     */
    contribute: string;
    /** 64-bit flag set required to buy this ship. Hex string. */
    require: string;
    /**
     * Control-bit test expression the player must PASS to purchase this
     * ship (shïp Availability, EVN Bible ~:2588): "The player will be
     * able to purchase this type of ship when the expression evaluates to
     * true. Leave blank if unused." Depending on Flags3 0x0100, a false
     * Availability either shows the ship greyed or hides it entirely.
     */
    availability: string;
    /**
     * shïp AppearOn (EVN Bible ~:2594): "Control bit test expression.
     * Ships of this type will not show up in dude resources if this
     * expression evaluates to false." A gate on NPC (düde) spawning, NOT
     * on the shipyard — that is `availability`. Namespaced per plug-in
     * like every other NCB string. 135 stock ships carry one: mostly
     * negated story bits (every Aur Cruiser variant, nova:247-255, is
     * `!b333`), plus positive-bit story variants (the Polaris cloaking
     * hulls nova:257-273, the `b8888` pirate variants nova:398-404).
     * Read at every düde draw (#140): a system's traffic
     * (npc_spawn_plugin's buildNpcSpawnTable + spawn/spawn_bits.ts, under
     * the ROOM's spawn bits — its first entrant's) and a mission's
     * ShipDude / AuxShipDude ships (missions/mission_ship_spawn.ts's
     * appearingDudeShips, under the mission OWNER's bits).
     */
    appearOn: string;
    /**
     * shïp OnPurchase (EVN Bible ~:2598): "Control bit set expression",
     * run when the player BUYS a ship of this class at a shipyard. 171
     * stock hulls set `b8888` (which crön nova:222 and the second-hand
     * hulls' AppearOn test). Run by spaceport/shipyard.ts's buyShip after
     * the traded-in class's `onRetire`, each under its own writer prefix.
     */
    onPurchase: string;
    /**
     * shïp OnCapture (EVN Bible ~:2636): "evaluated when you capture a
     * ship of this type." Plumbed for the boarding lane; not run here.
     */
    onCapture: string;
    /**
     * shïp OnRetire (EVN Bible ~:2639): "evaluated when you sell a ship of
     * this type and/or replace it with a captured ship." A shipyard trade
     * sells the current hull, so buyShip runs the OLD class's onRetire
     * before the new class's onPurchase — stock nova:377 "Pegasus;rogue"
     * sets b4322 on purchase and clears it here.
     */
    onRetire: string;
    /**
     * shïp Flags 0x0008 (EVN Bible ~:2517): "Player ship takes advantage of
     * FuelRegen property". FuelRegen itself (~:2554) says "for the player
     * to be able to use this field, the 0x0008 flag must also be set (this
     * allows you to give enemy ships built-in fuel scoops but still make
     * the player have to buy his own)". So physics.energyRecharge is the
     * class's INHERENT regeneration for an AI pilot; a PLAYER-flown hull
     * only regenerates (or, for a negative FuelRegen, drains) on it when
     * this is true. Outfit scoops (ModType 18) are unaffected. See
     * nova_plugin/ship_plugin.ts's ShipFuelProvider. All 21 stock
     * regenerating classes set it; 13 plug-in classes do not.
     */
    playerFuelRegen: boolean;
    /**
     * shïp Holds < 0 (EVN Bible ~:2346): "Put a negative sign in front of
     * this value if you want to prevent the player from purchasing mass
     * expansions (e.g. a value of -100 would mean 100 tons of hold space
     * but no mass expansions allowed)". physics.freeCargo carries the
     * ABSOLUTE value; this carries the sign's meaning, read by
     * outfitter_rules' canBuyOutfit to refuse any outfit that takes cargo
     * space away (a negative ModType 2, e.g. stock oütf 190 Mass
     * Expansion). No stock ship sets it; six plug-in hulls do.
     */
    noMassExpansions: boolean;
    /**
     * The percent chance this ship is available for purchase on a given
     * day (shïp BuyRandom, EVN Bible ~:2630): "0 means this ship will
     * never be made available for purchase." The daily roll is a
     * deterministic hash of (game day, stellar, ship) so every client and
     * every reload of the same day agrees.
     */
    buyRandom: number;
    /**
     * shïp Flags3 0x0100 (~:2655): "Don't show ship in shipyard if
     * Availability is false." When clear, a false Availability still SHOWS
     * the ship greyed (purchase refused).
     */
    hideIfAvailabilityFalse: boolean;
    /**
     * shïp Flags3 0x0200 (~:2656): "Don't show ship in shipyard if
     * Require bits not met." When clear, unmet Require still SHOWS the
     * ship greyed.
     */
    hideIfRequireUnmet: boolean;
    /**
     * shïp Flags3 0x4000 (~:2657): when this ship is available for
     * sale, it suppresses every higher-numbered ship sharing its exact
     * DispWeight.
     */
    excludeEqualDisplayWeight: boolean;
    /**
     * The ship's combat strength rating (shïp Strength), used for the
     * govt MaxOdds fight-or-flee calculation. The Bible scales a ship's
     * effective strength between 30% and 100% of this by its current
     * shield level.
     */
    strength: number;
    /**
     * The ship class's inherent AI type (shïp InherentAI, 1 = wimpy
     * trader, 2 = brave trader, 3 = warship, 4 = interceptor), used
     * when a düde with AIType 0 spawns this ship.
     */
    inherentAI: number;
    /**
     * The ship class's inherent government as a global gövt id (shïp
     * InherentGovt), or null when it has none. Used by the mïsn
     * AvailShipType ship-govt ranges (2128+/3128+) to gate offers by
     * the government of the ship the player is flying. All three of the
     * field's forms count (128-383, 1128-1383 attributes only, 2128-2383
     * combat only): the original made a hull with InherentGovt 275, 1275
     * or 2275 alike "a ship of govt 275" (reference wave 56, Forgejo
     * #448), so this is the same govt as `interfaceGovt`.
     */
    inherentGovt: string | null;
    /**
     * The government whose ïntf status bar this ship class shows while the
     * PLAYER flies it, as a global gövt id (null when the class has none).
     *
     * This is a wider reading of the same InherentGovt field than
     * `inherentGovt` above: the Bible's status-bar rule fires on "a ship
     * whose inherent attributes govt OR inherent combat govt is equal to
     * this govt type" (gövt Interface), so all three encodings count —
     * 128-383 (both associations), 1128-1383 (attributes only) and
     * 2128-2383 (combat only), the last two carrying the govt id offset by
     * 1000/2000 (EVN Bible, shïp InherentGovt). `inherentGovt` reads
     * the field the same way (wave 56 measured the mission gate).
     */
    interfaceGovt: string | null;
    /**
     * HAIL TRAITS INHERITED FROM THE CLASS'S ATTRIBUTES GOVT. Two gövt bits
     * say of themselves "if a ship type has an inherent attributes govt
     * which includes this flag, all ships of that type will inherit this
     * property" (EVN Bible, gövt Flags 0x0400 and Flags2 0x0008), so a ship
     * carries them whichever government its düde flies it under. The
     * attributes govt is the InherentGovt 128-383 (both associations) or
     * 1128-1383 (attributes only) reading; a combat-only 2128-2383 govt
     * passes on nothing (shïp InherentGovt: "no inherent attributes govt").
     *
     * Baked to booleans at parse time rather than carried as a govt id so
     * the simulation can test them without having to stage a second
     * government for every ship.
     */
    /** gövt Flags 0x0400 "Can't hail ships of this govt", inherited. */
    inheritedCantBeHailed: boolean;
    /**
     * gövt Flags2 0x0008 "don't send distress messages and don't respond
     * with greetings when hailed", inherited.
     */
    inheritedNoGreetings: boolean;
    /**
     * INHERENT JAMMING, from the class's ATTRIBUTES govt: that gövt's
     * InhJam1-4 (0-100 per type), ordered [type1, type2, type3, type4] like
     * outfit jamming. The Bible's shïp InherentGovt says the inherent
     * attributes govt is the one used "for inherent jamming ability", and
     * the original agrees: a hull whose own InherentGovt names an InhJam1 100
     * govt jammed 98% of V 100 missiles, while the same govt given only
     * through the düde jammed none (docs/reference_experiments.md, "J wave
     * 7"). Read through the same 128-383 / 1128-1383 ranges as the hail
     * traits above; a combat-only 2128-2383 govt, no govt or a dangling id
     * gives all zeroes. Baked at parse time like them.
     */
    inheritedJamming: [number, number, number, number];
    /**
     * ESCORT SPEECH, from the class's ATTRIBUTES govt's VoiceType (EVN
     * Bible gövt VoiceType; shïp InherentGovt: a class with no attributes
     * govt "will always use voice type 0"), or null when that govt's
     * VoiceType is -1 (no speech) or the data has none of its snds. The
     * three sets are the global snd ids present in 1000 + 100 x type
     * +0..9 (acknowledgement), +10..19 (targeting), +20..29 (victory).
     * `parity` is VoiceType's even/odd rule: 'ship' (types 0-7, each ship
     * picks), 'odd' (1000-1007) or 'even' (2000-2007); it applies only to
     * a set with an even number of sounds (see shipVoiceSounds). Baked at
     * parse time like the traits above.
     */
    escortVoice: EscortVoice | null;
    /** Purchase price in credits (shïp Cost). */
    price: number;
    /**
     * Tech level: the ship appears at stellars whose TechLevel is at
     * least this (or whose SpecialTech matches it exactly).
     */
    techLevel: number;
    /**
     * Percent chance per day that this ship is available for hire as
     * an escort in the bar (shïp HireRandom); 0 = never for hire.
     */
    hireRandom: number;
    /**
     * Which escort-menu category the ship belongs to (shïp
     * EscortType): -1 auto, 0 fighter, 1 medium, 2 warship,
     * 3 freighter.
     */
    escortType: number;
    /**
     * The ship class an ESCORT of this type upgrades to (shïp UpgradeTo),
     * as a global ship id, or null when this class cannot be upgraded.
     *
     * EVN Bible ~:2661: "If an escort ship of this type can be upgraded,
     * this field holds the ID of the ship type that it can be upgraded to.
     * Set to 0 or -1 if this ship class can't be upgraded." BOTH sentinels
     * are normalized to null here, so consumers test one thing.
     */
    escortUpgradeShip: string | null;
    /**
     * What upgrading an escort of this class to {@link escortUpgradeShip}
     * costs (shïp EscUpgrdCost). Meaningless when escortUpgradeShip is null.
     */
    escortUpgradeCost: number;
    /**
     * Raw shïp EscSellValue: "The amount of cash the player gets for selling
     * off a captured escort of this type" (EVN Bible ~:2668). A value <= 0
     * means "default to 10% of the ship's original cost" — that rule lives in
     * spaceport/escort_fees.ts's escortSellValue, which is what callers should
     * use rather than reading this directly.
     */
    escortSellValue: number;
    /**
     * The short name shown in shipyard-style grids (shïp ShortName).
     * "\n" splits it into subtitle lines, e.g. "Viper\n- Fighter -".
     * Empty when unset; fall back to the resource name.
     */
    shortName: string;
    /**
     * The full class name (shïp Long Name): "The long string to display
     * when the player purchases a ship of this type or starts a new
     * pilot" (EVN Bible ~:2691). It is also what the shipyard's More Info
     * dialog prints on its name strip -- "Sigma Shipyards Alpha class
     * Shuttle", "Old Earth IDA Frigate" in the shipyard/*_info.png
     * reference screenshots -- rather than the resource name. Empty when
     * unset; fall back to the resource name.
     */
    longName: string;
    /**
     * The class name the COMMUNICATIONS dialog shows (shïp CommName): the
     * hail box's lower well reads "Class: Aur Carrier" for an Aurora
     * Carrier, not the resource name (ruling #297, "Let's match the
     * original"). Empty when unset; fall back to the resource name.
     */
    commName: string;
    /**
     * The ship class's subtitle (shïp SubTitle), shown on the second line
     * of the status-bar target display beneath the ship/përs name, e.g.
     * "Heavy Fighter Class" under "Pirate Viper". Empty when unset.
     */
    subtitle: string;
    /**
     * The escort pilot description shown in the hire-escort dialog
     * (dësc id 14000 + shïp local id - 128); empty when the ship has
     * none.
     */
    pilotDesc: string;
    /**
     * The fraction of max armor at or below which the ship becomes
     * disabled. EVN Bible shïp Flags 0x0010: "Ship is disabled at 10%
     * armor instead of 33%" — so this is 0.10 when the flag is set and
     * 0.33 otherwise.
     */
    disableArmorFraction: number;
    /** Hull length in metres (shïp Length), shown in the ship info dialog. */
    length: number;
    /**
     * The width in px of one frame of the ship's BASE sprite: the rlëD
     * frame size (header width) of its shän base image — the whole frame,
     * not the visible pixels, and neither shïp Length nor the shän's own
     * frame-size fields. 0 when the ship has no shän/base rlëD.
     *
     * Simulation data: escort formation spacing scales with the largest
     * frame in the formation (npc_formation.ts, reference F1b). Read at
     * parse time from the rlëD header, so it never depends on loading the
     * sprite sheet itself.
     */
    spriteFrameWidth: number;
    /** Standard crew complement (shïp Crew), shown in the ship info dialog. */
    crew: number;
    /**
     * Free outfit space with the ship's stock outfits already installed
     * (the raw shïp FreeSpace), which is what the shipyard's ship info
     * dialog shows as "Space". physics.freeMass, by contrast, adds the
     * stock outfits' mass back in to give the empty-hull capacity.
     */
    freeSpace: number;
    /**
     * shïp Flags 0x1000/0x2000/0x4000 (EVN Bible ~:2527): "Ship's
     * turrets have a blind spot to the front/sides/rear". Applies to
     * every turret this ship mounts, on top of each weapon's own
     * wëap-level set (WeaponData.turretBlindSpots). 69 of the 411
     * ships across the stock data and the installed plug-ins set at
     * least one bit — the Fed Destroyer/Carrier and Aurora Cruiser
     * families are all rear-blind.
     */
    turretBlindSpots: TurretBlindSpots;
    /**
     * How an AI pilot flies this class (shïp Flags / Flags2 / Flags3 AI
     * bits). Data only so far; see ShipAIFlags.
     */
    aiFlags: ShipAIFlags;
    /**
     * shïp PodCount (EVN Bible ~:2535): "the standard number of escape pods
     * for an AI ship of this type to launch when destroyed, at a rate of
     * one per second". Decorative only ("nothing to do with the përs
     * field's escape pod flag"). Data only: nothing launches them yet.
     * 83 stock hulls set it; the Star Liners and two Aurora Carriers
     * launch the most, 10.
     */
    podCount: number;
    /**
     * shïp Flags2 0x0004 (EVN Bible): "Can't be targeted". MEASURED
     * (reference "shïp Flags2 0x0004 'can't be targeted' (A13), wave 41"):
     * an enemy AI 3 never fired at such a ship, and the player's Tab
     * skips it. NPC target choice and the player's Tab / `r` / click
     * leave it out (the last two a GUESS).
     */
    untargetable: boolean;
    /**
     * shïp Flags 0x0100 (EVN Bible ~:2522): "Show % armor on target
     * display instead of 'Shields Down'". Once the target's shield is
     * gone, the target pane reads "Armor: N%" for this class; without the
     * flag it reads "Shields Down" (STR# 2002 #14). 225 of the 288 stock
     * hulls set it (the human classes); the Polaris, Wraith, Vell-os and a
     * few other classes do not; none sets both bits.
     */
    targetShowsArmor: boolean;
    /**
     * shïp Flags 0x0200 (EVN Bible ~:2524): "Don't show armor or shield
     * state on status display". The target pane leaves the whole
     * shield/armor readout out for this class, "Disabled" included
     * (stock: the Krypt Pod 176 and the Ravens 164 / 310). The player's
     * own bars still show when the player flies one.
     */
    hideTargetHealth: boolean;
};

export function getDefaultShipData(): ShipData {
    return {
        ...getDefaultSpaceObjectData(),
        physics: getDefaultShipPhysics(),
        pict: "default",
        infoPict: null,
        hireInfoPict: null,
        targetPict: null,
        desc: "default",
        outfits: {},
        stockWeapons: [],
        initialExplosion: null,
        finalExplosion: null,
        finalExplosionSparks: null,
        largeExplosion: false,
        deathDelay: 1,
        displayWeight: 1,
        contribute: "0x0",
        require: "0x0",
        availability: "",
        appearOn: "",
        onPurchase: "",
        onCapture: "",
        onRetire: "",
        playerFuelRegen: false,
        noMassExpansions: false,
        buyRandom: 0,
        hideIfAvailabilityFalse: false,
        hideIfRequireUnmet: false,
        excludeEqualDisplayWeight: false,
        strength: 0,
        inherentAI: 1,
        inherentGovt: null,
        interfaceGovt: null,
        inheritedCantBeHailed: false,
        inheritedNoGreetings: false,
        inheritedJamming: [0, 0, 0, 0],
        escortVoice: null,
        price: 0,
        techLevel: 0,
        hireRandom: 0,
        escortType: -1,
        escortUpgradeShip: null,
        escortUpgradeCost: 0,
        escortSellValue: 0,
        shortName: "",
        longName: "",
        commName: "",
        subtitle: "",
        pilotDesc: "",
        disableArmorFraction: 0.33,
        length: 0,
        spriteFrameWidth: 0,
        crew: 0,
        freeSpace: 0,
        turretBlindSpots: getDefaultTurretBlindSpots(),
        aiFlags: getDefaultShipAIFlags(),
        podCount: 0,
        untargetable: false,
        targetShowsArmor: false,
        hideTargetHealth: false,
    }
}
