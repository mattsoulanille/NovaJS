/**
 * The synthetic scenario with a small plug-in installed, for a spec (or a
 * browser check, scripts/fleet_missing_browser.mjs) that needs a save
 * written with a plug-in and opened without it. Everything in the plug-in
 * is a copy of the scenario's own content under a new id.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildSyntheticResources } from 'novaparse/synthetic/resources';
import { OUTF, SHIP, WEAP } from 'novaparse/synthetic/universe';
import { buildResourceFork, ResourceSpec } from 'resource_fork/write';
import { SYNTHETIC_DATA_ROOT } from './simulation_test_fixture.js';

export const PLUGIN = 'Lost Works';

/** The plug-in's content, by global id. */
export const PLUGIN_IDS = {
    /** A shield capacitor. */
    capacitor: `${PLUGIN}:300`,
    /** A blaster, mounting the plug-in's own weapon. */
    blaster: `${PLUGIN}:301`,
    /** Ammunition for the scenario's own missile launcher. */
    missileAmmo: `${PLUGIN}:302`,
    /** A turret, mounting the scenario's own weapon. */
    turret: `${PLUGIN}:303`,
    /** The weapon `blaster` mounts. */
    weapon: `${PLUGIN}:300`,
    /** The scenario's carrier, the Heron Warden. */
    carrier: `${PLUGIN}:300`,
} as const;

function pluginResources(): ResourceSpec[] {
    const all = buildSyntheticResources();
    const copy = (type: string, from: number, to: number,
        patch?: (data: number[]) => void): ResourceSpec => {
        const source = all.find(r => r.type === type && r.id === from);
        if (!source) {
            throw new Error(`The synthetic set has no ${type} ${from}`);
        }
        const data = Array.from(source.data);
        patch?.(data);
        return { type, id: to, name: `Lost ${source.name ?? type}`, data };
    };
    return [
        copy('oütf', OUTF.shieldCapacitor, 300),
        copy('oütf', OUTF.blaster, 301, data => {
            // ModVal of the primary modification: the weapon mounted.
            data[8] = 300 >> 8;
            data[9] = 300 & 0xff;
        }),
        copy('oütf', OUTF.missileAmmo, 302),
        copy('oütf', OUTF.turret, 303),
        copy('wëap', WEAP.blaster, 300),
        copy('shïp', SHIP.warden, 300),
        copy('shän', SHIP.warden, 300),
    ];
}

/**
 * Writes a Nova_Data-shaped root under `root`: the synthetic scenario, with
 * the plug-in installed or not. Give it an empty temporary directory.
 */
export function writeSyntheticRoot(root: string, withPlugin: boolean): string {
    fs.mkdirSync(path.join(root, 'Plug-ins'), { recursive: true });
    fs.cpSync(path.join(SYNTHETIC_DATA_ROOT, 'Nova Files'),
        path.join(root, 'Nova Files'), { recursive: true });
    if (withPlugin) {
        fs.writeFileSync(path.join(root, 'Plug-ins', `${PLUGIN}.ndat`),
            new Uint8Array(buildResourceFork(pluginResources())));
    }
    return root;
}
