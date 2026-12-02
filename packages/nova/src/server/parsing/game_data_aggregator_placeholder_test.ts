import "jasmine";
import { GameDataInterface } from "novadatainterface/game_data_interface";
import { Gettable } from "novadatainterface/gettable";
import { MockGameData } from "novadatainterface/mock_game_data";
import { NovaDataInterface, NovaDataType } from "novadatainterface/nova_data_interface";
import { NovaIDNotFoundError } from "novadatainterface/nova_id_not_found_error";
import { getDefaultSpriteSheetData, getDefaultSpriteSheetFrames } from "novadatainterface/sprite_sheet_data";
import { GameDataAggregator } from "./game_data_aggregator.js";

// The parser's own placeholder (an animation whose rlëD the data set does
// not have is the sprite sheet "default"): a total conversion without the
// stock Nova Files names it (White Dwarf: four weapons, one on the starting
// ship), so the aggregator serves the built-in default sheet for that
// literal id. Every other missing id still rejects.

function emptySource(): GameDataInterface {
    const mock = new MockGameData();
    const data: { [type: string]: Gettable<unknown> } = {};
    for (const type of Object.values(NovaDataType)) {
        data[type] = new Gettable(async (id: string) => {
            throw new NovaIDNotFoundError(`no ${type} ${id}`);
        });
    }
    return { ids: mock.ids, data: data as unknown as NovaDataInterface };
}

describe("GameDataAggregator placeholder sprite sheets", () => {
    it("serves the built-in sheet for the placeholder id \"default\"", async () => {
        const aggregator = new GameDataAggregator([emptySource()], () => { });
        expect(await aggregator.data.SpriteSheet.get("default"))
            .toEqual(getDefaultSpriteSheetData());
        expect(await aggregator.data.SpriteSheetFrames.get("default"))
            .toEqual(getDefaultSpriteSheetFrames());
        const image = await aggregator.data.SpriteSheetImage.get("default") as unknown as Uint8Array;
        expect(image.byteLength).toBeGreaterThan(0);
    });

    it("still rejects any other missing id, and the placeholder of other types", async () => {
        const aggregator = new GameDataAggregator([emptySource()], () => { });
        await expectAsync(aggregator.data.SpriteSheet.get("nova:999"))
            .toBeRejectedWith(jasmine.any(NovaIDNotFoundError));
        await expectAsync(aggregator.data.Ship.get("default"))
            .toBeRejectedWith(jasmine.any(NovaIDNotFoundError));
    });
});
