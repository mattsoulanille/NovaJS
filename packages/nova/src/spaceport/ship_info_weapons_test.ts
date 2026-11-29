import 'jasmine';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import {
    StandardWeaponEntry, STANDARD_WEAPONS_AMMO, STANDARD_WEAPONS_AMMO_INDEX,
    standardWeaponEntries, standardWeaponsLine, standardWeaponTexts,
} from './ship_info.js';

/**
 * The ship-info sheet's Standard Weapons line against the original:
 * shipyard/ida_frigate_info.png and the wave-62 w62_shipinfoammo rig
 * (scripts/novaref/kits/w62_shipinfoammo.mjs; docs/reference_experiments.md
 * "Ship-info Standard Weapons line"). Ids below are the stock wëap ids the
 * rig used, so the entries sort as they did on the reference Mac.
 */
describe('ship info Standard Weapons line', () => {
    const w = (id: number, name: string, count: number, ammo: number,
        fighters?: string): StandardWeaponEntry =>
        ({ weapon: `nova:${id}`, name, count, ammo, fighters });

    it('takes the ammo word from STR# 2002 #242', () => {
        expect(STANDARD_WEAPONS_AMMO_INDEX).toBe(242);
        expect(STANDARD_WEAPONS_AMMO).toBe('ammo');
    });

    it('is undefined for a hull with no stock weapons', () => {
        expect(standardWeaponsLine([])).toBeUndefined();
        expect(standardWeaponTexts([])).toEqual([]);
    });

    it('gives the compact sheet the same entries, one string each, in '
        + 'the same order (w62 03-info1.png, a sheet with no picture)', () => {
        // SIA Echo on the compact sheet: "1 Medium Blaster" / "1 Raven
        // Rocket Turret + 80 ammo" / "3 Vipers", one a line.
        const entries = [
            w(149, 'Viper Bay', 1, 3, 'Viper'),
            w(139, 'Raven Rocket Turret', 1, 80),
            w(129, 'Medium Blaster', 1, -1),
        ];
        expect(standardWeaponTexts(entries)).toEqual([
            '1 Medium Blaster', '1 Raven Rocket Turret + 80 ammo', '3 Vipers',
        ]);
        expect(standardWeaponsLine(entries))
            .toBe(standardWeaponTexts(entries).join(', '));
    });

    it('reads the IDA Frigate as ida_frigate_info.png does', () => {
        // shïp 140: wëap 131 x2 / -1, 139 x1 / 100.
        expect(standardWeaponsLine([
            w(131, 'Medium Blaster Turret', 2, -1),
            w(139, 'Raven Rocket Turret', 1, 100),
        ])).toBe('2 Medium Blaster Turrets, 1 Raven Rocket Turret + 100 ammo');
    });

    it('gives each weapon its own load, and a bay its fighters (Echo '
        + 'Carrier)', () => {
        // Matthew's Sigma Expansion Echo Class Star Liner (Carrier
        // Variant): wëap 129 x1 / -1, 139 x1 / 80, 370 Sigma Viper Bay
        // x1 / 3. We printed "1 Medium Blaster, 1 Raven Rocket Turret,
        // 1 Sigma Viper Bay + 83 ammo"; the rig's SIA Echo (the stock
        // Viper Bay in 370's place) read "1 Medium Blaster", "1 Raven
        // Rocket Turret + 80 ammo", "3 Vipers".
        expect(standardWeaponsLine([
            w(129, 'Medium Blaster', 1, -1),
            w(139, 'Raven Rocket Turret', 1, 80),
            w(370, 'Sigma Viper Bay', 1, 3, 'Sigma Viper'),
        ])).toBe('1 Medium Blaster, 1 Raven Rocket Turret + 80 ammo, '
            + '3 Sigma Vipers');
    });

    it('sorts by wëap id, writes the load as given, drops 0 loads and '
        + 'counts a bay by its fighters (SIA Multi)', () => {
        // Slots in this order (the second block's two bays last); the
        // original listed them 128, 134, 138, 149, 150, 155.
        expect(standardWeaponsLine([
            w(128, 'Light Blaster', 2, -1),
            w(134, 'IR Missile Launcher', 2, 20),
            w(155, 'Hail Chaingun', 1, 100),
            w(138, 'Raven Rocket Pod', 1, 0),
            w(149, 'Viper Bay', 2, 4, 'Viper'),
            w(150, 'Anaconda Bay', 1, 0, 'Anaconda'),
        ])).toBe('2 Light Blasters, 2 IR Missile Launchers + 20 ammo, '
            + '1 Raven Rocket Pod, 4 Vipers, 0 Anaconda, '
            + '1 Hail Chaingun + 100 ammo');
    });

    it('keeps two weapons on one supply apart, and shows a load on a '
        + 'weapon that burns none (SIA Shared)', () => {
        expect(standardWeaponsLine([
            w(138, 'Raven Rocket Pod', 1, 30),
            w(139, 'Raven Rocket Turret', 1, 50),
            w(129, 'Medium Blaster', 1, 5),
        ])).toBe('1 Medium Blaster + 5 ammo, 1 Raven Rocket Pod + 30 ammo, '
            + '1 Raven Rocket Turret + 50 ammo');
    });

    it('sorts by the resource number across plug-ins', () => {
        expect(standardWeaponsLine([
            { weapon: 'Sigma Expansion:370', name: 'Bay', count: 1, ammo: 2,
                fighters: 'Wasp' },
            w(129, 'Medium Blaster', 1, -1),
        ])).toBe('1 Medium Blaster, 2 Wasps');
    });

    it('strips a "; note" suffix from the names', () => {
        expect(standardWeaponsLine([w(128, 'Light Blaster;cheap', 1, -1)]))
            .toBe('1 Light Blaster');
    });

    it('merges two slots of one weapon (GUESS)', () => {
        expect(standardWeaponsLine([
            w(134, 'IR Missile Launcher', 1, 10),
            w(134, 'IR Missile Launcher', 2, -1),
        ])).toBe('3 IR Missile Launchers + 10 ammo');
    });

    it('takes a data set\'s own ammo word', () => {
        expect(standardWeaponsLine([w(139, 'Turret', 1, 9)], 'rounds'))
            .toBe('1 Turret + 9 rounds');
    });

    describe('from parsed data (synthetic set)', () => {
        async function line(shipId: string) {
            const gameData = await getSyntheticGameData();
            const ship = await gameData.data.Ship.get(shipId);
            return standardWeaponsLine(await standardWeaponEntries(ship,
                gameData.data.Outfit));
        }

        it('keeps each slot\'s load with its weapon, not DefaultItems', async () => {
            // Gannet Corsair: blaster x2 / 0, missile x1 / 8, and a
            // Shield Capacitor among its DefaultItems.
            const gameData = await getSyntheticGameData();
            const ship = await gameData.data.Ship.get(SYNTHETIC.ships.corsair);
            expect(ship.stockWeapons.map(s => [s.weapon, s.count, s.ammo,
                s.fighters])).toEqual([
                [SYNTHETIC.weapons.blaster, 2, 0, null],
                [SYNTHETIC.weapons.missile, 1, 8, null],
            ]);
            expect(await line(SYNTHETIC.ships.corsair))
                .toBe('2 Pulse Blasters, 1 Harrier Launcher + 8 ammo');
        });

        it('names a bay by the outfit that feeds it', async () => {
            // Heron Warden: beam, turret, point defence, Skiff Bay x1 / 2.
            expect(await line(SYNTHETIC.ships.warden)).toBe('1 Lance Beam, '
                + '1 Sentry Turret, 1 Flak Point Defense, '
                + '2 Wren Skiff (fighter)s');
        });
    });
});
