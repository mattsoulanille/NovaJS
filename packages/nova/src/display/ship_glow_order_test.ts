import 'jasmine';
import * as PIXI from 'pixi.js';
import { AnimationGraphic } from './animation_graphic.js';
import { graphicOfContainer, ShipGlowOrder } from './ship_glow_order.js';
import { createSpaceLayers, SpaceLayers } from './space_resource.js';

describe('ShipGlowOrder', () => {
    let layers: SpaceLayers;

    beforeEach(() => {
        layers = createSpaceLayers(new PIXI.Container());
    });

    /** A ship graphic as attachGraphic leaves it: hull in shipBase, glow in
     * shipAdd, `size` its largest frame. */
    function ship(x: number, y: number, size = 100, glow = true) {
        const hull = new PIXI.Container();
        hull.position.set(x, y);
        const fake = { container: hull, size: { x: size, y: size } } as
            { container: PIXI.Container, size: { x: number, y: number },
                addContainer?: PIXI.Container };
        if (glow) {
            fake.addContainer = new PIXI.Container();
            fake.addContainer.position.set(x, y);
            layers.shipAdd.addChild(fake.addContainer);
        }
        graphicOfContainer.set(hull, fake as unknown as AnimationGraphic);
        layers.shipBase.addChild(hull);
        return fake;
    }

    it('leaves ships that overlap nothing batched in shipAdd', () => {
        const a = ship(0, 0);
        const b = ship(500, 0);
        const order = new ShipGlowOrder();
        order.update(layers);
        expect(a.addContainer!.parent).toBe(layers.shipAdd);
        expect(b.addContainer!.parent).toBe(layers.shipAdd);
        expect(order.orderedCount).toBe(0);
    });

    it('draws overlapping ships whole, hull then glow, in ship order', () => {
        const a = ship(0, 0);
        const lone = ship(1000, 1000);
        const b = ship(60, 20);
        const order = new ShipGlowOrder();
        order.update(layers);
        expect(layers.shipBase.children).toEqual([a.container,
            a.addContainer!, lone.container, b.container, b.addContainer!]);
        expect(lone.addContainer!.parent).toBe(layers.shipAdd);
        expect(order.orderedCount).toBe(2);
        // Steady state: nothing moves.
        const before = [...layers.shipBase.children];
        order.update(layers);
        expect(layers.shipBase.children).toEqual(before);
        // Apart again: back to the batched layer.
        b.container.position.set(400, 0);
        order.update(layers);
        expect(a.addContainer!.parent).toBe(layers.shipAdd);
        expect(b.addContainer!.parent).toBe(layers.shipAdd);
        expect(layers.shipBase.children).toEqual([a.container,
            lone.container, b.container]);
    });

    it('orders a glow under a later hull with no glow of its own', () => {
        const a = ship(0, 0);
        const b = ship(30, 0, 100, false);
        new ShipGlowOrder().update(layers);
        expect(layers.shipBase.children).toEqual([a.container,
            a.addContainer!, b.container]);
    });

    it('ignores hidden (culled or pooled) hulls and counts scale', () => {
        const a = ship(0, 0);
        const hidden = ship(10, 0);
        hidden.container.visible = false;
        new ShipGlowOrder().update(layers);
        expect(a.addContainer!.parent).toBe(layers.shipAdd);
        // A debris-scaled hull: 0.2 x 100 px reaches 14 px, not 71.
        const small = ship(200, 0);
        small.container.scale.set(0.2);
        const near = ship(250, 0);
        near.container.scale.set(0.2);
        new ShipGlowOrder().update(layers);
        expect(small.addContainer!.parent).toBe(layers.shipAdd);
        expect(near.addContainer!.parent).toBe(layers.shipAdd);
    });

    it('stays near linear with many ships', () => {
        for (let i = 0; i < 300; i++) {
            ship((i % 20) * 300, Math.floor(i / 20) * 300);
        }
        const order = new ShipGlowOrder();
        order.update(layers);
        expect(order.orderedCount).toBe(0);
        const start = performance.now();
        for (let frame = 0; frame < 100; frame++) {
            order.update(layers);
        }
        // Generous: about 10 us a frame on a laptop.
        expect((performance.now() - start) / 100).toBeLessThan(2);
    });
});
