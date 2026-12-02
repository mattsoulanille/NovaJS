import { PpatImageData } from "novadatainterface/ppat_image";
import { PpatResource } from "../resource_parsers/ppat_resource.js";
import { encodePng } from "../png_encode.js";

/** Renders a ppat pixel pattern as a PNG. */
export async function PpatImageParse(ppat: PpatResource,
    _notFoundFunction: (m: string) => void): Promise<PpatImageData> {
    return encodePng({ width: ppat.width, height: ppat.height, data: ppat.pixels });
}
