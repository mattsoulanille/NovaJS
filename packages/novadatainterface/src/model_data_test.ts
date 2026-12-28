import { parseModelData } from "./model_data.js";

describe("parseModelData", () => {
    it("fills in what a hand-written file leaves out", () => {
        const model = parseModelData("shuttle", {
            file: "shuttle", scale: 2,
            replaces: { spriteSheets: ["nova:1000"] },
        });
        expect(model.id).toBe("shuttle");
        expect(model.name).toBe("shuttle");
        expect(model.elevation).toBe(45);
        expect(model.center).toEqual([0, 0, 0]);
        expect(model.replaces).toEqual(
            { spriteSheets: ["nova:1000"], weapons: [] });
        expect(model.engineMaterials).toEqual([]);
    });

    it("names the field that is wrong", () => {
        const good = { file: "a", scale: 1 };
        const bad: Array<[object, RegExp]> = [
            [{ scale: 1 }, /"file"/],
            [{ file: "a" }, /"scale"/],
            [{ ...good, scale: 0 }, /"scale"/],
            [{ ...good, elevation: 0 }, /"elevation"/],
            [{ ...good, bank: "10" }, /"bank"/],
            [{ ...good, center: [0, 0] }, /"center"/],
            [{ ...good, replaces: { weapons: [135] } }, /"replaces.weapons"/],
        ];
        for (const [raw, message] of bad) {
            expect(() => parseModelData("x", raw)).toThrowError(message);
        }
        expect(() => parseModelData("x", null)).toThrowError(/JSON object/);
    });
});
