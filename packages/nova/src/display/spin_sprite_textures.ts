import * as PIXI from 'pixi.js';
import { TitleSpriteData } from 'novadatainterface/title_screen_data';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { spriteGridTextures } from './filmstrip_textures.js';
import { texturesFromFrames } from './textures_from_frames.js';

/**
 * A reserved spïn's frames (the title's sprites, the in-flight cursor): an
 * rlëD's own, or a PICT grid cut per frame with its mask applied. None for
 * a sprite the data lacks or a zero-size spïn (Starfleet Adventures' spïn
 * 610 is 0 x 0).
 */
export async function spinSpriteTextures(assets: DisplayAssetDataInterface,
    sprite: TitleSpriteData): Promise<PIXI.Texture[]> {
    if (sprite.source === 'rled') {
        const framesData = await assets.data.SpriteSheetFrames
            .get(sprite.image);
        return texturesFromFrames(framesData.frames);
    }
    if (sprite.source !== 'pict' || sprite.frameWidth <= 0
        || sprite.frameHeight <= 0) {
        return [];
    }
    const image = await assets.textureFromPictAsync(sprite.image);
    const mask = sprite.mask
        ? await assets.textureFromPictAsync(sprite.mask) : undefined;
    return spriteGridTextures(image, {
        columns: sprite.columns, rows: sprite.rows,
        frameWidth: sprite.frameWidth, frameHeight: sprite.frameHeight,
        mask,
    });
}
