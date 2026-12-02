import { CicnImageData } from "novadatainterface/cicn_image";
import { CicnResource } from "../resource_parsers/cicn_resource.js";
import { encodePng } from "../png_encode.js";

/** Renders a cicn colour icon as an RGBA PNG (alpha from the icon's mask). */
export async function CicnImageParse(cicn: CicnResource,
    _notFoundFunction: (m: string) => void): Promise<CicnImageData> {
    return encodePng({ width: cicn.width, height: cicn.height, data: cicn.pixels });
}
