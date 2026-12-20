import "jasmine";
import { CharResource } from "../../src/resource_parsers/char_resource.js";
import { DescResource } from "../../src/resource_parsers/desc_resource.js";
import { CharParse } from "../../src/parsers/char_parse.js";
import { getEmptyNovaResources, NovaResources } from "../../src/resource_parsers/resource_holder_base.js";
import { ResourceBuilder } from "../resource_parsers/resource_builder.js";

/** Inserts a stub resource that only carries its globalID. */
function stub(idSpace: NovaResources,
    type: "shïp" | "sÿst" | "gövt" | "PICT", id: number) {
    // CharParse only reads globalID from these referenced resources.
    idSpace[type][id] =
        { globalID: `nova:${id}` } as unknown as never;
}

function makeDesc(idSpace: NovaResources, id: number, text: string,
    graphic?: number, movie?: string) {
    const b = new ResourceBuilder();
    for (const ch of text) {
        b.uint8(ch.charCodeAt(0));
    }
    b.uint8(0);
    if (graphic !== undefined) {
        b.int16(graphic).string(movie ?? "", 0x20).uint16(0);
    }
    idSpace.dësc[id] = new DescResource(
        b.resource("dësc", id, `desc ${id}`), idSpace);
}

/** A chär resource with every field set to a distinct value. */
function buildChar(systems = [200, 201, -1, -1],
    picts = [-1, -1, -1, -1], delays = [0, 0, 0, 0]): ResourceBuilder {
    const b = new ResourceBuilder();
    b.int32(50000)                              // startingCredits
        .int16(164)                             // startingShip
        .array(systems, v => b.int16(v))        // startingSystems
        .array([128, 129, -1, -1], v => b.int16(v))   // govts
        .array([50, -30, 0, 0], v => b.int16(v))      // statuses
        .int16(42)                              // combatRating
        .array(picts, v => b.int16(v))          // introPicts
        .array(delays, v => b.int16(v))         // delays
        .int16(3000)                            // introText
        .string("b13 b14", 0x100)               // onStart
        .uint16(0x0001)                         // flags (default char)
        .int16(15)                              // startingDay
        .int16(6)                               // startingMonth
        .int16(1177)                            // startingYear
        .string("Stardate ", 0x10)              // datePrefix
        .string(" NC", 0x10)                    // dateSuffix
        .skip(0x10);                            // unused
    return b;
}

function parseChar(withCargoNames = false, prices?: string[]) {
    const idSpace = getEmptyNovaResources();
    stub(idSpace, "shïp", 164);
    stub(idSpace, "sÿst", 200);
    stub(idSpace, "sÿst", 201);
    stub(idSpace, "gövt", 128);
    stub(idSpace, "gövt", 129);
    makeDesc(idSpace, 3000, "Welcome to the galaxy.");
    if (withCargoNames) {
        // STR# 4000: the standard-cargo display names.
        idSpace["STR#"][4000] = {
            strings: ["Food", "Industrial", "Medical Supplies"],
        } as unknown as never;
        // STR# 4001: their lowercase variants.
        idSpace["STR#"][4001] = {
            strings: ["food", "industrial goods", "medical supplies"],
        } as unknown as never;
        // STR# 4002: their status-bar abbreviations.
        idSpace["STR#"][4002] = {
            strings: ["Food", "IndGds", "MedGds"],
        } as unknown as never;
    }

    if (prices) {
        // STR# 4004: the standard commodities' base prices.
        idSpace["STR#"][4004] = { strings: prices } as unknown as never;
    }

    const resource = new CharResource(
        buildChar().resource("chär", 128, "Trader"), idSpace);
    resource.globalID = "nova:128";
    resource.prefix = "nova";
    return CharParse(resource, () => { });
}

/** A chär with no starting system and intro pictures 8200 (45 s) and
 * 8999 (absent from the data, 10 s), and an intro dësc with a Graphic
 * and a movie. */
function parseIntroChar() {
    const idSpace = getEmptyNovaResources();
    stub(idSpace, "shïp", 164);
    stub(idSpace, "sÿst", 128);
    stub(idSpace, "gövt", 128);
    stub(idSpace, "gövt", 129);
    stub(idSpace, "PICT", 8200);
    stub(idSpace, "PICT", 5005);
    makeDesc(idSpace, 3000, "Once upon a time.", 5005, "Intro.mov");
    const resource = new CharResource(buildChar([-1, -1, -1, -1],
        [8200, 8999, -1, -1], [45, 10, 0, 0]).resource("chär", 129, "Intro"),
    idSpace);
    resource.globalID = "nova:129";
    resource.prefix = "nova";
    return CharParse(resource, () => { });
}

describe("CharParse", () => {
    it("carries the BaseData fields", async () => {
        const start = await parseChar();
        expect(start.id).toBe("nova:128");
        expect(start.name).toBe("Trader");
    });

    it("projects credits, rating, and the default flag", async () => {
        const start = await parseChar();
        expect(start.credits).toBe(50000);
        expect(start.combatRating).toBe(42);
        expect(start.isDefault).toBe(true);
    });

    it("resolves the starting ship and systems to global ids", async () => {
        const start = await parseChar();
        expect(start.ship).toBe("nova:164");
        expect(start.systems).toEqual(["nova:200", "nova:201"]);
    });

    it("resolves govt statuses to global ids", async () => {
        const start = await parseChar();
        expect(start.govtStatuses).toEqual([
            { govt: "nova:128", status: 50 },
            { govt: "nova:129", status: -30 },
        ]);
    });

    it("projects the starting date and its formatting", async () => {
        const start = await parseChar();
        expect(start.date).toEqual({ day: 15, month: 6, year: 1177 });
        expect(start.datePrefix).toBe("Stardate ");
        expect(start.dateSuffix).toBe(" NC");
    });

    it("resolves the intro text and carries onStart verbatim", async () => {
        const start = await parseChar();
        expect(start.introText).toBe("Welcome to the galaxy.");
        expect(start.onStart).toBe("b13 b14");
    });

    it("starts in sÿst 128 when all four systems are -1 (Bible)", async () => {
        const start = await parseIntroChar();
        expect(start.systems).toEqual(["nova:128"]);
    });

    it("resolves the intro pictures with their delays, dropping a missing one",
        async () => {
            const start = await parseIntroChar();
            expect(start.introPicts).toEqual([{ pict: "nova:8200", delay: 45 }]);
            expect((await parseChar()).introPicts).toEqual([]);
        });

    it("resolves the intro dësc's Graphic and MovieFile", async () => {
        const start = await parseIntroChar();
        expect(start.introText).toBe("Once upon a time.");
        expect(start.introTextPict).toBe("nova:5005");
        expect(start.introMovie).toBe("Intro.mov");
        const plain = await parseChar();
        expect(plain.introTextPict).toBeNull();
        expect(plain.introMovie).toBe("");
    });

    it("resolves the standard cargo names from STR# 4000", async () => {
        const start = await parseChar(true);
        expect(start.cargoNames).toEqual(
            ["Food", "Industrial", "Medical Supplies"]);
    });

    it("resolves the lowercase cargo names from STR# 4001", async () => {
        const start = await parseChar(true);
        expect(start.cargoNamesLower).toEqual(
            ["food", "industrial goods", "medical supplies"]);
    });

    it("resolves the cargo abbreviations from STR# 4002", async () => {
        const start = await parseChar(true);
        expect(start.cargoAbbrevs).toEqual(["Food", "IndGds", "MedGds"]);
    });

    it("reads the commodity base prices from STR# 4004 (#311)", async () => {
        const start = await parseChar(false,
            ["60", "400", "700", "1000", "250", "500"]);
        expect(start.commodityBasePrices)
            .toEqual([60, 400, 700, 1000, 250, 500]);
    });

    it("keeps the stock price of a commodity STR# 4004 does not give",
        async () => {
            expect((await parseChar(false, ["60", "", "700"]))
                .commodityBasePrices).toEqual([60, 350, 700, 900, 200, 550]);
            expect((await parseChar(false)).commodityBasePrices)
                .toEqual([75, 350, 750, 900, 200, 550]);
        });

    it("leaves cargo names empty when STR# 4000-4002 are absent", async () => {
        const start = await parseChar(false);
        expect(start.cargoNames).toEqual([]);
        expect(start.cargoNamesLower).toEqual([]);
        expect(start.cargoAbbrevs).toEqual([]);
    });
});
