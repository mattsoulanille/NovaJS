import "jasmine";
import { isBrokenResourceError } from "novadatainterface/broken_resource_error";
import { isNovaIDNotFoundError } from "novadatainterface/nova_id_not_found_error";
import { fileURLToPath } from "url";
import * as path from "path";
import { NovaParse } from "../src/nova_parse.js";
import type { NovaResources } from "../src/resource_parsers/resource_holder_base.js";

// What fails for good and what for a moment: a resource whose bytes are
// wrong is told by its error from one that there is none of, and from data
// that could not be read. (nova's rust_engine/game_tables.ts does without
// the first two, and must not without the third.)

const SYNTHETIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
    "../../../nova/test_fixtures/synthetic");

/** The synthetic data, with `change` made to its resources before anything is parsed. */
async function parseOf(change: (idSpace: NovaResources) => void) {
    const parse = new NovaParse(SYNTHETIC, false);
    parse.resourceNotFoundFunction = () => { };
    change(await parse["idSpace"] as NovaResources);
    return parse;
}
const failure = (loading: Promise<unknown>) => loading.then(() => undefined, (e: unknown) => e as Error);

describe("a broken resource", () => {
    it("is told by its error, by id and with what is wrong", async () => {
        const { data } = await parseOf(({ wëap }) => {
            Object.defineProperty(wëap["nova:128"], "guidance", { value: 77 });
        });
        const e = await failure(data.Weapon.get("nova:128"));
        expect(isBrokenResourceError(e)).toBeTrue();
        expect(e!.message).toBe("wëap nova:128 is broken: Unknown guidance type 77 for wëap id nova:128");
        // Where it was thrown is still in it.
        expect(e!.stack).toContain("weapon_parse");
        // As it comes out of the server's parse worker (comlink).
        expect(isBrokenResourceError(Object.assign(new Error(e!.message), { name: e!.name }))).toBeTrue();
        await expectAsync(data.Weapon.get("nova:129")).toBeResolved();
    });

    it("is a sprite sheet cut short as well", async () => {
        const { data } = await parseOf(({ rlëD }) => {
            const rled = rlëD["nova:3000"];
            rled.data = new DataView(rled.data.buffer, rled.data.byteOffset, 40);
        });
        expect(isBrokenResourceError(await failure(data.SpriteSheet.get("nova:3000")))).toBeTrue();
    });

    it("is none that is not there, nor data that is not read, nor no memory", async () => {
        const { data } = await parseOf(({ wëap }) => {
            Object.defineProperty(wëap["nova:128"], "guidance", {
                get() { throw new RangeError("Array buffer allocation failed"); },
            });
        });
        const gone = await failure(data.Weapon.get("nova:9999"));
        expect(isNovaIDNotFoundError(gone)).toBeTrue();
        expect(isBrokenResourceError(gone)).toBeFalse();
        expect(await failure(data.Weapon.get("nova:128"))).toBeInstanceOf(RangeError);
        const unread = new NovaParse(path.join(SYNTHETIC, "nowhere"), false);
        const e = await failure(unread.data.Weapon.get("nova:128"));
        expect(e).toBeInstanceOf(Error);
        expect(isBrokenResourceError(e) || isNovaIDNotFoundError(e)).toBeFalse();
    });
});
