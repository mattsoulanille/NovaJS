import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import {
    DUDE_BOOTY, DUDE_BOOTY_CARGO_MASK, DUDE_BOOTY_MASK,
} from 'novadatainterface/dude_data';
import { Entity } from 'nova_ecs/entity';
import { creditBooty } from './boarding_component.js';

/**
 * ============================================================================
 * What a boarded ship yields: düde booty Flags, përs Credits, përs grants
 * (Forgejo #305)
 * ============================================================================
 *
 * The EVN Bible, düde: "Any ship of a given dude class ... will yield the
 * same types of booty when boarded", by its Flags 0x0001-0x0020 ("Carries
 * food / industrial goods / medical supplies / luxury goods / metal /
 * equipment when plundered") and 0x0040 ("Carries money (amount depends
 * on the ship's purchase price)"). përs: Credits, "How many credits the
 * person carries: 0 ignored (no credits), 1 and up this many credits, +/-
 * 25%", and GrantClass / GrantProb / GrantCount, "The class of outfit item
 * that is given out by this person's ship when boarded by the player".
 *
 * A ship spawned from a düde or as a person wears this component, stamped
 * at the spawn from data the spawn staged (the düde, the përs and the
 * outfits of its GrantClass are gone from the simulation's reach once the
 * ship exists). It is genesis or insertion-record state like the ship's
 * government, never changed afterwards, serializer-registered
 * (encounters/boarding_plugin.ts) and shared between snapshots
 * (snapshot_policies.ts). BoardingGateSystem reads it as a plunder session
 * opens.
 *
 * MEASURED on the original (docs/reference_experiments.md):
 *  - Money only with 0x0040: every hulk of booty food + money paid
 *    creditBooty ("U9 wave 6" to "wave 8"); a düde of booty 0 read
 *    "Credits None" ("Disabled ships, wave 24": düde 424, flags 0).
 *  - A cargo bit fills the hold with that commodity when the ship is
 *    boarded: food + money hulks of 50 t cargo space held 25 to 49 t of
 *    food (some twenty boards, waves 6, 7, 25, 27 and later), a 30 t one
 *    20 t ('Capture "Use As My Ship" (the hub's CU), wave 45'), and the booty-0 trader
 *    read "Cargo None".
 *  - BOOTY 0 IS NOT A REFUSAL. The Bible says of it "you can't get
 *    anything from the ship, and you're told that you were 'repelled while
 *    attempting to board' it", but the original opened the ordinary
 *    plunder dialog on the booty-0 trader of wave 24 (Cargo None, Credits
 *    None, Ammo None, Energy 580, Capture Odds 5%), stock STR# 2002 has no
 *    such line, and 100 of the 147 stock düdes are booty 0 (Federation,
 *    Auroran, Polaris, Rebel...): their ships are boarded and captured in
 *    the original every day. So a booty-0 ship gives no cargo and no
 *    money, and everything else about its board is as for any other.
 *
 * GUESSES (the Bible leaves each open; none is measured):
 *  1. The cargo AMOUNT is uniform over the upper half of the hull's cargo
 *     space, floor(space x (0.5 + 0.5 u)): the 25-49 of 50 and 20 of 30
 *     above fit it, but no distribution was fitted.
 *  2. The hull's cargo SPACE is the class's own (ShipData.physics
 *     .freeCargo), whatever outfits the ship carries.
 *  3. A düde with SEVERAL cargo bits (16 of the stock 147) carries ONE of
 *     its commodities, drawn uniformly per board; only single-commodity
 *     düdes were measured. It could as well carry a mix.
 *  4. The cargo comes aboard the hulk when it is boarded, not when it
 *     spawns, so a scan or an NPC pirate (npc/npc_plunder_board.ts) finds
 *     its hold empty; the original's freight is only ever seen in the
 *     plunder dialog.
 *  5. A person's Credits are uniform over [0.75, 1.25] of the field,
 *     rounded to a credit ("+/- 25%"), and REPLACE the price rule: a
 *     person has no düde, so no 0x0040. A negative field (five stock
 *     përs) is read as 0.
 *  6. A person carries no cargo (no düde, so no cargo bit).
 *  7. A ship with NEITHER a düde nor a përs behind it (a flët's ships, an
 *     NPC carrier's fighters, another player's ship or escort) keeps what
 *     NovaJS did before: the money of creditBooty and whatever is in its
 *     hold. The Bible gives a flët only "Freighters ... will have random
 *     cargo when boarded" (Flags 0x0001, which no stock flët sets and is
 *     not modelled) and says nothing of its money.
 *  8. A grant is rolled ONCE, as the plunder session opens (so once per
 *     hulk and life segment, as the plunder is), before any take, and
 *     whether or not the player then takes or captures anything. A person
 *     whose board offers a mission instead (përs Flags 0x0200) grants on
 *     the same board.
 *  9. GrantProb is a percent roll; GrantCount's "between GrantCount/2 and
 *     GrantCount" is a uniform whole number from ceil(GrantCount / 2) to
 *     GrantCount (the one stock grant, Dr Ralph's, has GrantCount 1).
 * 10. "Nova will choose a random outfit item of that ItemClass" is ONE
 *     uniform choice per board, and every item granted is that outfit.
 * 11. The items are given like a set string's Gxxx: no mass, Max or
 *     Require check (Dr Ralph's Exploration Map is a mass-0 map).
 * 12. The status line a grant prints (display/status_bar_content.ts
 *     grantedOutfitsMessage) is NovaJS's wording around stock STR# 2002
 *     #115 "You salvaged"; whether the original says anything is unknown.
 */
export const BootyType = t.partial({
    /** düde booty Flags (DUDE_BOOTY bits); present on every düde ship,
     * 0 when the düde sets none. */
    flags: t.number,
    /** përs Credits; present on every person, 0 for none. */
    credits: t.number,
    /** përs GrantClass / GrantCount / GrantProb, with the class resolved
     * to its outfits when the person was staged. Absent when the person
     * grants nothing (or no outfit has the class). */
    grant: t.type({
        /** Global ids of the oütfs of the GrantClass, sorted. */
        outfits: t.array(t.string),
        count: t.number,
        /** Percent. */
        chance: t.number,
    }),
});
export type Booty = t.TypeOf<typeof BootyType>;
export const BootyComponent = new Component<Booty>('Booty');

/** Stamps a düde ship's booty Flags (0 included: see GUESS 7 for why a
 * düde of no booty is told apart from a ship with no düde). */
export function markDudeBooty(ship: Entity, dude: { booty?: number }): void {
    ship.components.set(BootyComponent,
        { flags: (dude.booty ?? 0) & DUDE_BOOTY_MASK });
}

/** A person's share of {@link Booty}: Credits and the staged grant. */
export interface PersBooty {
    credits?: number;
    grant?: NonNullable<Booty['grant']>;
}

/** Stamps a person's Credits and grant. */
export function markPersBooty(ship: Entity, pers: PersBooty): void {
    ship.components.set(BootyComponent, {
        credits: Math.max(0, pers.credits ?? 0),
        ...(pers.grant ? { grant: pers.grant } : {}),
    });
}

/** The "+/- 25%" of a person's Credits. */
export const PERS_CREDITS_SPREAD = 0.25;

/**
 * The money a plunder session offers, given the board's ONE seeded draw
 * `roll` in [0, 1): a person's Credits +/- 25% (GUESS 5), a düde ship's
 * creditBooty when its düde has 0x0040 and nothing when it has not, and
 * creditBooty for a ship with neither behind it (GUESS 7).
 */
export function bootyCredits(booty: Booty | undefined, price: number,
    roll: number): number {
    if (booty?.credits !== undefined) {
        return booty.credits <= 0 ? 0 : Math.round(booty.credits
            * (1 - PERS_CREDITS_SPREAD + 2 * PERS_CREDITS_SPREAD * roll));
    }
    if (booty?.flags !== undefined) {
        return booty.flags & DUDE_BOOTY.money ? creditBooty(price, roll) : 0;
    }
    return creditBooty(price, roll);
}

/** The least share of its cargo space a cargo-booty hulk holds (GUESS 1). */
export const BOOTY_CARGO_MIN_SHARE = 0.5;

/**
 * The freight a düde ship of cargo booty holds when boarded: one of its
 * düde's commodities (`pick`) and an amount over the upper half of the
 * class's cargo space (`amount`), both uniform draws in [0, 1) (GUESSES
 * 1-3). Undefined when the düde has no cargo bit, the hull no cargo space,
 * or the ship is no düde's.
 */
export function bootyCargo(booty: Booty | undefined, cargoSpace: number,
    pick: number, amount: number): [key: string, tons: number] | undefined {
    const bits = (booty?.flags ?? 0) & DUDE_BOOTY_CARGO_MASK;
    const commodities: number[] = [];
    for (let commodity = 0; commodity < 6; commodity++) {
        if (bits & (1 << commodity)) {
            commodities.push(commodity);
        }
    }
    const tons = Math.floor(Math.max(0, cargoSpace)
        * (BOOTY_CARGO_MIN_SHARE + (1 - BOOTY_CARGO_MIN_SHARE) * amount));
    if (commodities.length === 0 || tons <= 0) {
        return undefined;
    }
    const commodity = commodities[Math.min(commodities.length - 1,
        Math.max(0, Math.floor(pick * commodities.length)))];
    return [`cargo:${commodity}`, tons];
}

/**
 * What a person grants on this board, from three uniform draws in [0, 1):
 * `chance` against GrantProb, `pick` for the outfit of the class and
 * `amount` for how many (GUESSES 9 and 10). Undefined when the person
 * grants nothing this time.
 */
export function bootyGrant(booty: Booty | undefined, chance: number,
    pick: number, amount: number):
    { outfit: string, count: number } | undefined {
    const grant = booty?.grant;
    if (!grant || grant.outfits.length === 0 || grant.count <= 0
        || chance * 100 >= grant.chance) {
        return undefined;
    }
    const least = Math.ceil(grant.count / 2);
    const count = Math.min(grant.count, least
        + Math.max(0, Math.floor(amount * (grant.count - least + 1))));
    const outfit = grant.outfits[Math.min(grant.outfits.length - 1,
        Math.max(0, Math.floor(pick * grant.outfits.length)))];
    return count > 0 ? { outfit, count } : undefined;
}
