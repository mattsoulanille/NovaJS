import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { isNovaIDNotFoundError } from "novadatainterface/nova_id_not_found_error";
import { loadDisplayPacks } from "./display_packs.js";
import { GameDataAggregator } from "./game_data_aggregator.js";

describe("display packs", () => {
    let root: string;

    async function write(file: string, contents: string | Uint8Array) {
        const target = path.join(root, "Display Packs", file);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, contents);
    }

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), "display-packs-"));
        spyOn(console, "log");
    });

    afterEach(() => fs.rm(root, { recursive: true }));

    it("are none when there is no folder of them", async () => {
        expect(await loadDisplayPacks(root)).toEqual([]);
    });

    it("serve models and their files", async () => {
        await write("ships/Model/shuttle.json", '{"scale": 2}');
        await write("ships/ModelFile/shuttle.glb", new Uint8Array([1, 2, 3]));
        const data = new GameDataAggregator(await loadDisplayPacks(root));

        expect((await data.ids).Model).toEqual(["shuttle"]);
        expect((await data.data.Model.get("shuttle")).scale).toBe(2);
        const file = await data.data.ModelFile.get("shuttle");
        expect([...new Uint8Array(file)]).toEqual([1, 2, 3]);
    });

    it("let the last pack by name win", async () => {
        await write("a/Model/shuttle.json", '{"scale": 1}');
        await write("b/Model/shuttle.json", '{"scale": 2}');
        const data = new GameDataAggregator(await loadDisplayPacks(root));
        expect((await data.data.Model.get("shuttle")).scale).toBe(2);
    });

    it("cannot define anything the simulation reads", async () => {
        await write("cheat/Ship/nova:128.json", '{"name": "Fast"}');
        const [pack] = await loadDisplayPacks(root);
        expect((await pack.ids).Ship).toEqual([]);
        await expectAsync(pack.data.Ship.get("nova:128"))
            .toBeRejectedWith(jasmine.objectContaining({}));
        await pack.data.Ship.get("nova:128").catch(e =>
            expect(isNovaIDNotFoundError(e)).toBeTrue());
    });
});
