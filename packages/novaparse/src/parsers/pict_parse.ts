import { PictImageData } from "novadatainterface/pict_image";
import { PictResource, PNGError } from "../resource_parsers/pict_resource.js";
import { encodePng } from "../png_encode.js";

/**
 * A PICT as a PNG file, or an empty buffer (reported) when the PICT does
 * not decode. Only the image: a PICT's Pict data (its id and name) is
 * BaseParse alone, so reading it decodes and encodes nothing (#399).
 */
export async function PictImageParse(pict: PictResource,
    notFoundFunction: (m: string) => void): Promise<PictImageData> {
    try {
        return await encodePng(pict.png);
    }
    catch (e) {
        if (e instanceof PNGError) {
            notFoundFunction("PICT " + pict.globalID + " failed to parse");
            return new ArrayBuffer(0);
        }
        throw e;
    }
}
