import { PictData } from "novadatainterface/pict_data";
import { BaseData } from "novadatainterface/base_data";
import { BaseParse } from "./base_parse.js";
import { PictResource, PNGError } from "../resource_parsers/pict_resource.js";
import { encodePng } from "../png_encode.js";

export interface PictImageMulti {
    pict: PictData;
    image: ArrayBuffer;
}

export async function PictImageMultiParse(pict: PictResource, notFoundFunction: (m: string) => void): Promise<PictImageMulti> {
    var base: BaseData = await BaseParse(pict, notFoundFunction);

    let png: ArrayBuffer;
    try {
        png = await encodePng(pict.png);
    }
    catch (e) {
        if (e instanceof PNGError) {
            notFoundFunction("PICT " + base.id + " failed to parse");
            png = new ArrayBuffer(0);
        }
        else {
            throw e;
        }
    }

    return {
        pict: base,
        image: png
    }
}
