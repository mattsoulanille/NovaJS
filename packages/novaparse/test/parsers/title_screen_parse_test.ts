import "jasmine";
import { getDefaultTitleScreenData, TitleScreenData } from "novadatainterface/title_screen_data";
import { titleSprite, TitleScreenParse } from "../../src/parsers/title_screen_parse.js";
import { ColrResource } from "../../src/resource_parsers/colr_resource.js";
import { BaseResource } from "../../src/resource_parsers/nova_resource_base.js";
import { getEmptyNovaResources, NovaResources } from "../../src/resource_parsers/resource_holder_base.js";
import { SpinResource } from "../../src/resource_parsers/spin_resource.js";
import { ResourceBuilder } from "../resource_parsers/resource_builder.js";
import { STOCK_DATA_MISSING, stockNovaParse } from "../stock_data.js";

/** Gives a hand-made resource the ids IDSpaceHandler would have. */
function placed<T extends BaseResource>(resource: T, prefix = "nova"): T {
    resource.globalID = `${prefix}:${resource.id}`;
    resource.prefix = prefix;
    resource.writerPrefix = prefix;
    return resource;
}

function spin(idSpace: NovaResources, id: number, sprites: number, masks: number,
    size: [number, number], tiles: [number, number]): SpinResource {
    const b = new ResourceBuilder();
    b.int16(sprites).int16(masks).int16(size[0]).int16(size[1])
        .int16(tiles[0]).int16(tiles[1]);
    return idSpace.spïn[id] = placed(new SpinResource(b.resource("spïn", id), idSpace));
}

/** A picture's presence is all the parser looks at. */
function picture(idSpace: NovaResources, type: "PICT" | "rlëD", id: number,
    prefix = "nova"): BaseResource {
    const resource = placed(new BaseResource(
        new ResourceBuilder().uint16(0).resource(type, id), idSpace), prefix);
    (idSpace[type] as { [id: number]: BaseResource })[id] = resource;
    return resource;
}

/**
 * Colosseum's CTC Essentials cölr 128 and spïns 600-610, field for field
 * (read off the plug-in with the repo's parser; the plug-in itself is not
 * checked in).
 */
function colosseum(idSpace: NovaResources, overStock: boolean): ColrResource {
    const buttons = [[161, 324], [161, 377], [161, 536], [161, 271], [161, 430], [161, 483]];
    for (let i = 0; i < 6; i++) {
        spin(idSpace, 600 + i, 8050 + i, 8060 + i, [126, 27], [1, 2]);
        picture(idSpace, "PICT", 8050 + i, "ctc");
        picture(idSpace, "PICT", 8060 + i, "ctc");
        if (overStock) {
            // The stock Nova Files underneath hold the stock buttons.
            picture(idSpace, "rlëD", 8050 + i);
        }
    }
    spin(idSpace, 606, 8010, -1, [478, 147], [1, 2]);
    spin(idSpace, 607, 8020, 8021, [256, 299], [1, 7]);
    spin(idSpace, 608, 8030, -1, [2, 1], [1, 2]);
    spin(idSpace, 609, 8031, -1, [2, 1], [1, 2]);
    spin(idSpace, 610, 8032, -1, [2, 1], [1, 2]);
    for (const id of [8000, 8010, 8020, 8021, 8030, 8031, 8032]) {
        picture(idSpace, "PICT", id);
    }
    if (overStock) {
        // And the stock rollover emblem.
        picture(idSpace, "rlëD", 8020);
    }
    const b = new ResourceBuilder();
    b.uint32(0xffffff).uint32(0x808080).uint32(0x262626)
        .string("Geneva", 0x40).int16(9)
        .uint32(0x1bf52d).uint32(0x19831f)
        .uint32(0x0040ff).uint32(0x0e1d5b)
        .array([280, -100, 290, 100], v => b.int16(v))
        .uint32(0x3dff50).uint32(0x08450f).uint32(0x151da7)
        .array(buttons.flat(), v => b.int16(v))
        .uint32(0xffe323).uint32(0xffffff).uint32(0).uint32(0x801812).uint32(0xaa0505)
        .string("Geneva", 0x40).int16(12)
        .int16(321).int16(44)
        .int16(343).int16(282)
        .int16(929).int16(85)
        .int16(333).int16(443)
        .int16(333).int16(500);
    return placed(new ColrResource(b.resource("cölr", 128, "Colors"), idSpace));
}

describe("TitleScreenParse", () => {
    let data: TitleScreenData;

    beforeEach(async () => {
        // Colosseum as its readme installs it: in place of the Nova Files.
        data = await TitleScreenParse(colosseum(getEmptyNovaResources(), false), () => { });
    });

    it("places the six buttons at the cölr's Button1-6, in spïn order", () => {
        expect(data.buttons.map(b => [b.position.x, b.position.y])).toEqual([
            [161, 324], [161, 377], [161, 536], [161, 271], [161, 430], [161, 483],
        ]);
        expect(data.buttons.every(b => b.frameWidth === 126 && b.frameHeight === 27
            && b.columns === 1 && b.rows === 2)).toBeTrue();
    });

    it("draws a spïn's PICT and its mask when no rlëD has its number", () => {
        expect(data.buttons.map(b => [b.source, b.image, b.mask])).toEqual(
            [0, 1, 2, 3, 4, 5].map(i =>
                ["pict", `ctc:${8050 + i}`, `ctc:${8060 + i}`]));
        expect(data.rollover).toEqual(jasmine.objectContaining({
            source: "pict", image: "nova:8020", mask: "nova:8021",
            frameWidth: 256, frameHeight: 299, rows: 7,
            position: { x: 343, y: 282 },
        }));
    });

    it("draws the rlëD over a PICT of the same number (Colosseum over the "
        + "stock Nova Files: the stock buttons at its positions)", async () => {
            const layered = await TitleScreenParse(
                colosseum(getEmptyNovaResources(), true), () => { });
            expect(layered.buttons.map(b => [b.source, b.image, b.mask,
                b.position.x, b.position.y])).toEqual([
                    ["rled", "nova:8050", "", 161, 324],
                    ["rled", "nova:8051", "", 161, 377],
                    ["rled", "nova:8052", "", 161, 536],
                    ["rled", "nova:8053", "", 161, 271],
                    ["rled", "nova:8054", "", 161, 430],
                    ["rled", "nova:8055", "", 161, 483],
                ]);
            expect([layered.rollover.source, layered.rollover.image,
                layered.rollover.position]).toEqual(
                    ["rled", "nova:8020", { x: 343, y: 282 }]);
            // No rlëD 8010: its own two-frame logo.
            expect([layered.logo.source, layered.logo.rows]).toEqual(["pict", 2]);
        });

    it("takes the logo, slides and menu colours from the data", () => {
        expect(data.background).toBe("nova:8000");
        expect(data.logo).toEqual(jasmine.objectContaining({
            source: "pict", image: "nova:8010", mask: "",
            frameWidth: 478, frameHeight: 147, rows: 2,
            position: { x: 321, y: 44 },
        }));
        expect(data.slides.map(s => [s.image, s.frameWidth, s.frameHeight, s.rows,
            s.position.x, s.position.y])).toEqual([
                ["nova:8030", 2, 1, 2, 929, 85],
                ["nova:8031", 2, 1, 2, 333, 443],
                ["nova:8032", 2, 1, 2, 333, 500],
            ]);
        expect([data.menuFont, data.menuFontSize]).toEqual(["Geneva", 9]);
        expect(data.menuBright).toBe(0x1bf52d);
        expect(data.menuDim).toBe(0x19831f);
    });

    it("draws a PICT opaque when its spïn names a mask the data lacks", () => {
        // SAE Graphics 5's PICT 8050 under the stock spïn 600, which names
        // mask 8060, which nothing defines.
        const idSpace = getEmptyNovaResources();
        picture(idSpace, "PICT", 8050, "sae");
        const sprite = titleSprite(idSpace,
            spin(idSpace, 600, 8050, 8060, [120, 61], [1, 2]));
        expect([sprite.source, sprite.image, sprite.mask])
            .toEqual(["pict", "sae:8050", ""]);
    });

    it("falls back to an rlëD, and to nothing", () => {
        const idSpace = getEmptyNovaResources();
        picture(idSpace, "rlëD", 8050);
        expect(titleSprite(idSpace, spin(idSpace, 600, 8050, 8060, [120, 61], [1, 2])))
            .toEqual(jasmine.objectContaining({ source: "rled", image: "nova:8050", mask: "" }));
        expect(titleSprite(idSpace, spin(idSpace, 601, 8051, 8061, [99, 60], [1, 2])).source)
            .toBe("none");
        expect(titleSprite(idSpace, undefined).source).toBe("none");
    });

    it("keeps a 0 x 0 spïn's zero frames (Starfleet Adventures' spïn 610)", () => {
        const idSpace = getEmptyNovaResources();
        picture(idSpace, "PICT", 8000);
        const sprite = titleSprite(idSpace, spin(idSpace, 610, 8000, -1, [0, 0], [0, 0]));
        expect([sprite.source, sprite.frameWidth, sprite.frameHeight,
            sprite.columns * sprite.rows]).toEqual(["pict", 0, 0, 0]);
    });

    it("reads the in-flight cursor, spïn 650: a PICT 8080 and mask 8081 when no "
        + "rlëD 8080 exists (Ashen Galaxy, Acheron)", async () => {
            const idSpace = getEmptyNovaResources();
            const colr = colosseum(idSpace, false);
            spin(idSpace, 650, 8080, 8081, [23, 23], [3, 3]);
            picture(idSpace, "PICT", 8080, "ag");
            picture(idSpace, "PICT", 8081, "ag");
            expect((await TitleScreenParse(colr, () => { })).cursor).toEqual({
                source: "pict", image: "ag:8080", mask: "ag:8081",
                frameWidth: 23, frameHeight: 23, columns: 3, rows: 3,
            });
            picture(idSpace, "rlëD", 8080);
            expect((await TitleScreenParse(colr, () => { })).cursor).toEqual(
                getDefaultTitleScreenData().cursor);
        });

    describe("on the stock data", () => {
        it("is the built-in stock title, piece for piece", async () => {
            const np = await stockNovaParse();
            if (!np) {
                pending(STOCK_DATA_MISSING);
                return;
            }
            expect((await np.ids).TitleScreen).toEqual(["nova:128"]);
            const stock = await np.data.TitleScreen.get("nova:128");
            const expected = getDefaultTitleScreenData();
            for (const key of ["background", "menuFont", "menuFontSize", "menuBright",
                "menuDim", "buttons", "logo", "rollover", "slides", "cursor"] as const) {
                expect(stock[key]).withContext(key).toEqual(expected[key] as never);
            }
        });
    });
});
