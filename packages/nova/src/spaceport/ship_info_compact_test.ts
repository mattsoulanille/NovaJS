import 'jasmine';
import { ShipData } from 'novadatainterface/ship_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import {
    COMPACT_LAYOUT, COMPACT_LEFT, COMPACT_TOP, compactInfoName,
    infoDialogName,
    NO_STANDARD_WEAPONS, SHIP_INFO_COMPACT_PICT, SHIP_INFO_PICT,
    ShipInfoDialog, STANDARD_WEAPONS, usesCompactShipInfo,
} from './ship_info.js';

/**
 * The compact ship-info sheet: what the original shows for a hull with no
 * info picture (PICT 8506 in place of the 8507 picture sheet), measured on
 * the reference Mac (docs/reference_experiments.md "Compact ship-info
 * sheet": wave 62's w62_shipinfoammo shots, frame at window (291, 160) of
 * the 832x604 window, and the w63_compactinfo rig). Positions below are
 * centre-anchored, so window = centre-anchored + (416, 302) there and
 * screen = centre-anchored + (960, 540) on a 1920x1080 display.
 */
describe('compact ship info sheet', () => {
    beforeAll(() => installHeadlessPixi());

    /** Sprites carry the PICT id they were drawn from, for the asserts. */
    function displayAssets(): DisplayAssetDataInterface {
        const sprite = (id: string) => {
            const s = new PIXI.Sprite();
            s.name = `pict:${id}`;
            return s;
        };
        return {
            spriteFromPict: sprite,
            spriteFromPictAsync: async (id: string) => sprite(id),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            // No StringTable: every caption takes its stock fallback.
            data: {},
        } as unknown as DisplayAssetDataInterface;
    }

    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    async function until(ready: () => boolean) {
        for (let i = 0; i < 200 && !ready(); i++) {
            await flush();
        }
        expect(ready()).toBeTrue();
    }

    function nodes(container: PIXI.Container): PIXI.DisplayObject[] {
        const out: PIXI.DisplayObject[] = [];
        (function walk(node: PIXI.DisplayObject) {
            out.push(node);
            for (const child of (node as PIXI.Container).children ?? []) {
                walk(child);
            }
        })(container);
        return out;
    }
    /** Visible texts, with their positions in the sheet's frame. */
    function texts(container: PIXI.Container) {
        return nodes(container)
            .filter((n): n is PIXI.Text => n instanceof PIXI.Text
                && n.worldVisible)
            .map(t => ({ text: t.text, x: t.x, y: t.y, name: t.name }));
    }
    const visiblePicts = (container: PIXI.Container) => nodes(container)
        .filter(n => n.name?.startsWith('pict:') && n.worldVisible)
        .map(n => n.name!.slice('pict:'.length));

    async function open(ship: ShipData,
        picture: string | null = ship.infoPict) {
        const gameData = await getSyntheticGameData();
        const events = new Subject<ControlEvent>();
        const dialog = new ShipInfoDialog(displayAssets(), gameData, events);
        // The dialog checks worldVisible through its parent.
        const stage = new PIXI.Container();
        stage.addChild(dialog.container);
        const shown = dialog.show(ship, picture);
        await until(() => dialog.container.visible);
        await until(() => texts(dialog.container).some(t =>
            t.text === STANDARD_WEAPONS || t.text === NO_STANDARD_WEAPONS));
        const close = async () => {
            if (dialog.container.visible) {
                dialog['closed'].next();
            }
            await shown;
        };
        return { dialog, shown, close };
    }
    async function ship(id: string, patch: Partial<ShipData> = {}) {
        const gameData = await getSyntheticGameData();
        return { ...await gameData.data.Ship.get(id), ...patch };
    }
    const row = (n: number) => COMPACT_TOP + COMPACT_LAYOUT.statsTop
        + n * COMPACT_LAYOUT.rowHeight;
    const x = (dx: number) => COMPACT_LEFT + dx;

    it('is for hulls with no info picture only', () => {
        expect(usesCompactShipInfo(null)).toBeTrue();
        expect(usesCompactShipInfo('nova:20128')).toBeFalse();
    });

    it('sits the 250x285 frame on the centre, as the original\'s window '
        + 'shot does (frame at (291, 160), centre (416, 302))', () => {
        expect(SHIP_INFO_COMPACT_PICT).toBe('nova:8506');
        expect({ x: COMPACT_LEFT + 416, y: COMPACT_TOP + 302 })
            .toEqual({ x: 291, y: 160 });
    });

    it('draws 8506 with no picture, the stats and the weapons one a line '
        + 'for a hull without an info picture (the Corsair)', async () => {
        const corsair = await ship(SYNTHETIC.ships.corsair);
        expect(corsair.infoPict).toBeNull();
        const { dialog, close } = await open(corsair);
        try {
            expect(visiblePicts(dialog.container))
                .toEqual([SHIP_INFO_COMPACT_PICT]);
            const all = texts(dialog.container);
            const at = (text: string) => all.find(t => t.text === text);

            // The resource name, not the Long Name ("Gannet-class corsair").
            expect(compactInfoName(corsair)).toBe('Gannet Corsair');
            expect(all.map(t => t.text)).not.toContain(infoDialogName(corsair));
            const name = at(compactInfoName(corsair))!;
            expect(name).withContext('name').toBeDefined();
            expect({ x: name.x, y: name.y })
                .toEqual({ x: COMPACT_LEFT + 123, y: COMPACT_TOP + 4 });

            // Stat columns: the picture sheet's rows and spacing, from
            // ink x 9 / 54 / 139 / 184 and ink top 37 on the 12px pitch.
            expect(at('Speed:')).toEqual(jasmine.objectContaining(
                { x: x(9), y: row(0) }));
            expect(at('Turrets:')).toEqual(jasmine.objectContaining(
                { x: x(9), y: row(6) }));
            expect(at('Space:')).toEqual(jasmine.objectContaining(
                { x: x(139), y: row(0) }));
            expect(at('Crew:')).toEqual(jasmine.objectContaining(
                { x: x(139), y: row(5) }));
            expect(at('360')).toEqual(jasmine.objectContaining(
                { x: x(54), y: row(0) }));
            expect(row(0) - COMPACT_TOP).toBe(35);

            // "Standard Weapons:" on the ninth row, then one weapon a
            // line, indented, in wëap id order, each with its own load.
            expect(at(STANDARD_WEAPONS)).toEqual(jasmine.objectContaining(
                { x: x(9), y: row(8) }));
            const lines = all.filter(t => t.name === 'ShipInfoWeaponLine');
            expect(lines.map(t => t.text)).toEqual([
                '2 Pulse Blasters', '1 Harrier Launcher + 8 ammo',
            ]);
            expect(lines.map(t => ({ x: t.x, y: t.y }))).toEqual([
                { x: x(17), y: row(9) }, { x: x(17), y: row(10) },
            ]);
            // Nothing ", "-joined: that is the picture sheet's line.
            expect(all.some(t => t.text.includes(', '))).toBeFalse();
        } finally {
            await close();
        }
    });

    it('says "No standard weapons" in the heading\'s place and drops Crew '
        + 'for a crewless unarmed hull', async () => {
        const { dialog, close } = await open(await ship(
            SYNTHETIC.ships.corsair, { stockWeapons: [], crew: 0 }));
        try {
            const all = texts(dialog.container);
            expect(all.find(t => t.text === NO_STANDARD_WEAPONS))
                .toEqual(jasmine.objectContaining({ x: x(9), y: row(8) }));
            expect(all.map(t => t.text)).not.toContain(STANDARD_WEAPONS);
            expect(all.map(t => t.text)).not.toContain('Crew:');
            expect(all.filter(t => t.name === 'ShipInfoWeaponLine'))
                .toEqual([]);
        } finally {
            await close();
        }
    });

    it('puts the narrower Done pill on the bottom band, and closes on '
        + 'Return', async () => {
        const { dialog, shown } = await open(
            await ship(SYNTHETIC.ships.corsair));
        const done = nodes(dialog.container).filter(n =>
            n.name === 'Button:Done' && n.worldVisible);
        expect(done.length).toBe(1);
        expect({ x: done[0].x, y: done[0].y }).toEqual({
            x: COMPACT_LEFT + 86, y: COMPACT_TOP + 253.5,
        });
        expect(MenuControls.pressDefaultButton({ key: 'Enter' })).toBeTrue();
        await shown;
        expect(dialog.container.visible).toBeFalse();
    });

    it('keeps the picture sheet for a hull with an info picture, and '
        + 'switches back and forth on one dialog', async () => {
        const skiff = await ship(SYNTHETIC.ships.skiff);
        expect(skiff.infoPict).not.toBeNull();
        const first = await open(skiff);
        try {
            const picts = visiblePicts(first.dialog.container);
            expect(picts).toContain(SHIP_INFO_PICT);
            expect(picts).toContain(skiff.infoPict!);
            expect(picts).not.toContain(SHIP_INFO_COMPACT_PICT);
            expect(texts(first.dialog.container).filter(t =>
                t.name === 'ShipInfoWeaponLine')).toEqual([]);
        } finally {
            await first.close();
        }

        // The same dialog, now for a hull without one.
        const dialog = first.dialog;
        const shown = dialog.show(await ship(SYNTHETIC.ships.corsair));
        await until(() => texts(dialog.container).some(t =>
            t.name === 'ShipInfoWeaponLine'));
        expect(visiblePicts(dialog.container))
            .toEqual([SHIP_INFO_COMPACT_PICT]);
        dialog['closed'].next();
        await shown;
    });

    it('never wraps a weapon line, and cuts the text at the frame\'s edge '
        + '(w63 CI Many: "...Of Unusual Length F")', async () => {
        const long = 'Etheric Wake Missile Launcher Of Unusual Length For '
            + 'The Compact Sheet Test';
        const corsair = await ship(SYNTHETIC.ships.corsair, {
            name: 'A Hull Name Much Wider Than The Two Hundred Fifty Pixel '
                + 'Frame',
        });
        const gameData = await getSyntheticGameData();
        const blaster = corsair.stockWeapons[0];
        const outfits = {
            get: async (id: string) => id === blaster.outfit
                ? { ...await gameData.data.Outfit.get(id), name: long }
                : gameData.data.Outfit.get(id),
        };
        const events = new Subject<ControlEvent>();
        const dialog = new ShipInfoDialog(displayAssets(), {
            ...gameData, data: { ...gameData.data, Outfit: outfits },
        } as typeof gameData, events);
        new PIXI.Container().addChild(dialog.container);
        const shown = dialog.show(corsair);
        await until(() => texts(dialog.container).some(t =>
            t.name === 'ShipInfoWeaponLine'));
        const lines = nodes(dialog.container).filter(
            (n): n is PIXI.Text => n.name === 'ShipInfoWeaponLine');
        expect(lines[0].text).toBe(`2 ${long}s`);
        expect(lines[0].style.wordWrap).toBeFalse();
        // One line each: the second weapon stays on the next row.
        expect(lines[1].y - lines[0].y).toBe(COMPACT_LAYOUT.rowHeight);
        expect(lines[0].width).toBeGreaterThan(250);

        const layer = dialog['textLayer'] as PIXI.Container;
        const clip = dialog['compactClip'] as PIXI.Graphics;
        expect(layer.mask).toBe(clip);
        const bounds = clip.getLocalBounds();
        expect({ x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height })
            .toEqual({ x: COMPACT_LEFT, y: COMPACT_TOP, w: 250, h: 285 });
        // The over-wide title is clipped the same way, still centred.
        expect(layer.children).toContain(dialog['nameText']);
        dialog['closed'].next();
        await shown;

        // The picture sheet is not clipped, and the clip is not drawn.
        const again = dialog.show(await ship(SYNTHETIC.ships.skiff));
        await until(() => dialog.container.visible);
        expect(layer.mask).toBeNull();
        expect(clip.visible).toBeFalse();
        dialog['closed'].next();
        await again;
    });

    it('takes the picture it is handed: the hire dialog passes the hire '
        + 'dësc\'s (w63_compactinfo_b)', async () => {
        const skiff = await ship(SYNTHETIC.ships.skiff);
        // The synthetic data, like stock, gives the hire dësc the
        // shipyard dësc's Graphic.
        expect(skiff.hireInfoPict).toBe(skiff.infoPict);
        const corsair = await ship(SYNTHETIC.ships.corsair);
        expect(corsair.hireInfoPict).toBeNull();

        // A shipyard picture but no hire picture: compact, titled by name.
        const compact = await open(skiff, null);
        try {
            expect(visiblePicts(compact.dialog.container))
                .toEqual([SHIP_INFO_COMPACT_PICT]);
            expect(texts(compact.dialog.container).map(t => t.text))
                .toContain(compactInfoName(skiff));
        } finally {
            await compact.close();
        }
        // A hire picture alone: the picture sheet, titled by Long Name.
        const picture = await open(corsair, 'nova:20128');
        try {
            expect(visiblePicts(picture.dialog.container))
                .toEqual([SHIP_INFO_PICT, 'nova:20128']);
            expect(texts(picture.dialog.container).map(t => t.text))
                .toContain(infoDialogName(corsair));
        } finally {
            await picture.close();
        }
    });
});
