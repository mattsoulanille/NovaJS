import "jasmine";
import { modelDataOf } from "./model_data.js";
import { checkModel } from "./model_tags.js";

describe("modelDataOf", () => {
    it("fills in what a file leaves out", () => {
        const { tags } = checkModel({
            asset: { version: "2.0" }, scene: 0,
            scenes: [{ nodes: [], extras: { nova_scale: 2.5 } }],
        });
        expect(modelDataOf("nova:1000", "Shuttle", tags)).toEqual(
            jasmine.objectContaining({
                id: "nova:1000", name: "Shuttle", frames: "headings",
                scale: 2.5, elevation: 45, center: [0, 0, 0], bank: 0,
                exposure: 1, distance: undefined, layers: [], clips: [],
            }));
    });

    it("keeps the camera's distance and the exposure", () => {
        const { tags, errors } = checkModel({
            asset: { version: "2.0" }, scene: 0,
            scenes: [{
                nodes: [], extras: {
                    nova_scale: 1, nova_distance: 40, nova_exposure: 0.79,
                },
            }],
        });
        expect(errors.filter(e => e.includes("the scene"))).toEqual([]);
        expect(modelDataOf("nova:1000", "Shuttle", tags)).toEqual(
            jasmine.objectContaining({ distance: 40, exposure: 0.79 }));
    });

    it("refuses an exposure out of reason", () => {
        const { errors } = checkModel({
            asset: { version: "2.0" }, scene: 0,
            scenes: [{ nodes: [], extras: { nova_scale: 1, nova_exposure: 9 } }],
        });
        expect(errors).toContain(
            "the scene: nova_exposure must be from 0.25 to 4, not 9");
    });
});
