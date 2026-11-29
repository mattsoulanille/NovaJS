import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import { FormationComponent } from '../npc/index.js';
import {
    CloakActiveComponent, ShipComponent, TargetComponent,
} from '../ship/index.js';
import { DropCloakedTargetSystem } from './target_plugin.js';

/**
 * DropCloakedTargetSystem: a lock on a ship that cloaks is lost, except on
 * a ship of the targeter's own flock (reference "Escort cloaking
 * (escortcloak)", 2026-11-28: the player's target pane kept its own cloaked
 * escort for the 20 s it was cloaked).
 */
function world() {
    const w = new World('drop cloaked target');
    w.addComponent(TargetComponent);
    w.addComponent(ShipComponent);
    w.addComponent(CloakActiveComponent);
    w.addComponent(FormationComponent);
    w.addSystem(DropCloakedTargetSystem);
    const ship = (uuid: string) => {
        const e = new Entity(uuid);
        e.components.set(ShipComponent, { id: 'nova:128' });
        e.components.set(TargetComponent, { target: undefined });
        w.entities.set(uuid, e);
        return e;
    };
    return { w, ship };
}

describe('DropCloakedTargetSystem', () => {
    it("drops a stranger that cloaks, but keeps the player's own escort",
        () => {
            const { w, ship } = world();
            const player = ship('player');
            const escort = ship('escort');
            escort.components.set(FormationComponent,
                { leader: 'player', slot: 0 });
            escort.components.set(CloakActiveComponent, { active: true });
            player.components.set(TargetComponent, { target: 'escort' });
            w.step();
            expect(player.components.get(TargetComponent)!.target)
                .toBe('escort');

            const stranger = ship('stranger');
            stranger.components.set(CloakActiveComponent, { active: true });
            player.components.set(TargetComponent, { target: 'stranger' });
            w.step();
            expect(player.components.get(TargetComponent)!.target)
                .toBeUndefined();
        });
});
