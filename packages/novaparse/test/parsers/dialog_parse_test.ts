import "jasmine";
import { DialogParse, dlogSize, parseDitlItems } from "../../src/parsers/dialog_parse.js";
import { BaseResource } from "../../src/resource_parsers/nova_resource_base.js";
import { getEmptyNovaResources } from "../../src/resource_parsers/resource_holder_base.js";
import { ResourceBuilder } from "../resource_parsers/resource_builder.js";
import { STOCK_DATA_MISSING, stockNovaParse } from "../stock_data.js";

/** A DITL item: [left, top, right, bottom], type byte, item data. */
type Item = [[number, number, number, number], number, number[]];

function ditlBuilder(items: Item[]): ResourceBuilder {
    const b = new ResourceBuilder();
    b.int16(items.length - 1);
    for (const [[left, top, right, bottom], type, data] of items) {
        b.uint32(0).int16(top).int16(left).int16(bottom).int16(right)
            .uint8(type).uint8(data.length);
        for (const byte of data) {
            b.uint8(byte);
        }
        if (data.length & 1) {
            b.uint8(0);
        }
    }
    return b;
}

function dlogBuilder(top: number, left: number, bottom: number, right: number) {
    // The bounds, then procID / visible / goAway / refCon / DITL id / title.
    return new ResourceBuilder().int16(top).int16(left).int16(bottom).int16(right)
        .int16(2).uint8(0).uint8(0).uint32(0).int16(2000).uint8(0).uint8(0);
}

describe("DialogParse", () => {
    it("reads each DITL item's rectangle (left, top, right, bottom) and "
        + "type, stepping over odd-length item data", () => {
        const items = parseDitlItems(ditlBuilder([
            [[1802, 1170, 1901, 1195], 0, []],
            [[10, 20, 110, 40], 8, [0x41, 0x42, 0x43]], // static text "ABC"
            [[9, 8, 1726, 1115], 0x80, []],
        ]).dataView());
        expect(items).toEqual([
            { rect: [1802, 1170, 1901, 1195], type: 0 },
            { rect: [10, 20, 110, 40], type: 8 },
            { rect: [9, 8, 1726, 1115], type: 0x80 },
        ]);
    });

    it("keeps the whole items of a list cut short", () => {
        const b = ditlBuilder([
            [[1, 2, 3, 4], 0, []],
            [[5, 6, 7, 8], 0, []],
        ]);
        b.truncate(b.byteLength - 4);
        expect(parseDitlItems(b.dataView()).map(i => i.rect))
            .toEqual([[1, 2, 3, 4]]);
        expect(parseDitlItems(new ResourceBuilder().dataView())).toEqual([]);
    });

    it("reads a DLOG's window size from its bounds", () => {
        expect(dlogSize(dlogBuilder(-150, 3, 1050, 1923).dataView()))
            .toEqual([1920, 1200]);
        expect(dlogSize(new ResourceBuilder().int16(1).dataView()))
            .toEqual([0, 0]);
    });

    it("pairs a DITL with the DLOG of the same id in its own id space", async () => {
        const idSpace = getEmptyNovaResources();
        const ditl = new BaseResource(ditlBuilder([[[9, 8, 1726, 1115], 0, []]])
            .resource("DITL", 2000, "Map"), idSpace);
        ditl.globalID = "Map Plug:2000";
        ditl.prefix = "Map Plug";
        idSpace.DITL[2000] = ditl;
        const parsed = await DialogParse(ditl, () => { });
        expect(parsed.id).toBe("Map Plug:2000");
        expect(parsed.size).toEqual([0, 0]);

        idSpace.DLOG[2000] = new BaseResource(
            dlogBuilder(-150, 3, 1050, 1923).resource("DLOG", 2000), idSpace);
        const withDlog = await DialogParse(ditl, () => { });
        expect(withDlog.size).toEqual([1920, 1200]);
        expect(withDlog.items).toEqual([{ rect: [9, 8, 1726, 1115], type: 0 }]);
    });

    it("serves no stock map dialog: the stock game's dialogs live in the "
        + "application, not the Nova Files", async () => {
        const novaParse = await stockNovaParse();
        if (!novaParse) {
            pending(STOCK_DATA_MISSING);
            return;
        }
        const ids = (await novaParse.ids).Dialog;
        expect(ids.some(id => id.endsWith(":2000"))).toBe(false);
    });
});
