/**
 * Draws a new pilot's intro sequence (intro_sequence.ts) on the title's UI
 * layer: a black screen with each intro picture centred on it, unscaled,
 * as the original cuts them in; the intro text goes in the title's About
 * frame (the desc+pict frame, PICT 8527) over the same black.
 *
 * Client-only UI, like the rest of the title.
 */
import * as PIXI from 'pixi.js';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import type { IntroUi } from './intro_sequence.js';

/** What the screen needs from the title. */
export interface IntroScreenHost {
    readonly layer: PIXI.Container;
    uiSize(): { width: number, height: number };
    /** Registers a re-layout; returns the unregister. */
    onDisplayScale(listener: () => void): () => void;
    /** The intro text in the About frame; resolves on Okay. */
    showText(text: string, pict: string | null): Promise<void>;
    /** Where keys and clicks are read (the document). */
    readonly events: Pick<Document, 'addEventListener' | 'removeEventListener'>;
}

export class IntroScreen implements IntroUi {
    readonly container = new PIXI.Container();
    private readonly backdrop = new PIXI.Graphics();
    private picture: PIXI.Sprite | undefined;
    private readonly unregister: () => void;
    /** Ends the current wait at once (the harness's skip, dispose). */
    private advanceNow: (() => void) | undefined;
    private skipping = false;

    constructor(private readonly assets: DisplayAssetDataInterface,
        private readonly host: IntroScreenHost) {
        this.container.name = 'IntroScreen';
        this.container.addChild(this.backdrop);
        host.layer.addChild(this.container);
        this.unregister = host.onDisplayScale(() => this.layout());
        this.layout();
    }

    async showPict(pict: string): Promise<void> {
        if (this.skipping) {
            return;
        }
        let texture: PIXI.Texture;
        try {
            texture = await this.assets.textureFromPictAsync(pict);
        } catch (e) {
            console.warn(`Intro picture ${pict} failed to load:`, e);
            texture = PIXI.Texture.EMPTY;
        }
        if (this.picture) {
            this.container.removeChild(this.picture);
            this.picture.destroy();
        }
        this.picture = new PIXI.Sprite(texture);
        this.picture.name = `IntroPict ${pict}`;
        this.container.addChild(this.picture);
        this.layout();
    }

    waitForAdvance(maxMs: number | null): Promise<void> {
        if (this.skipping) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            const { events } = this.host;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const done = () => {
                if (timer !== undefined) {
                    clearTimeout(timer);
                }
                events.removeEventListener('keydown', onKey);
                events.removeEventListener('pointerdown', onPointer);
                this.advanceNow = undefined;
                resolve();
            };
            // A key (MEASURED: Space) or a click (MEASURED) cuts to the
            // next picture. A held key's repeats are not new presses.
            const onKey = (event: Event) => {
                if ((event as KeyboardEvent).repeat) {
                    return;
                }
                event.preventDefault();
                done();
            };
            const onPointer = () => done();
            events.addEventListener('keydown', onKey);
            events.addEventListener('pointerdown', onPointer);
            this.advanceNow = done;
            if (maxMs !== null) {
                timer = setTimeout(done, maxMs);
            }
        });
    }

    async showText(text: string, pict: string | null): Promise<void> {
        if (this.skipping) {
            return;
        }
        if (this.picture) {
            this.picture.visible = false;
        }
        await this.host.showText(text, pict);
    }

    /** Skips the rest of the sequence (the harness's `novaIntro.skip()`). */
    skip(): void {
        this.skipping = true;
        this.advanceNow?.();
    }

    dispose(): void {
        this.skip();
        this.unregister();
        this.host.layer.removeChild(this.container);
        this.container.destroy({ children: true });
    }

    private layout(): void {
        const { width, height } = this.host.uiSize();
        this.backdrop.clear();
        this.backdrop.beginFill(0x000000);
        this.backdrop.drawRect(0, 0, width, height);
        this.backdrop.endFill();
        if (this.picture) {
            // Centred, unscaled, on whole pixels.
            this.picture.position.set(
                Math.round((width - this.picture.texture.width) / 2),
                Math.round((height - this.picture.texture.height) / 2));
        }
    }
}
