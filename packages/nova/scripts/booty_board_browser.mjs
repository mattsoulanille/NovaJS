/**
 * Headless-browser check that the plunder dialog shows what the boarded
 * ship's DATA says it carries (Forgejo #305; nova_plugin/ship/booty.ts): a
 * düde ship of booty 0 opens the dialog with "Cargo: None" and "Credits:
 * None", one of booty food + money shows tons of food and the money of its
 * price.
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in. Build it
 * with novaref's plugin-make from the spec printed by
 * `node scripts/booty_board_browser.mjs --spec` (give the spec a "stock"
 * entry naming the folder of stock .ndat files if they are not in
 * novaref's default place): stock sÿst 128 flies only disabled Enterprises
 * (stock shïp 139: a 100 px frame, so the board square is 45 px for a
 * Shuttle; cargo 250; 450,000 credits) of a düde with booty 0, and sÿst
 * 129 the same hull of a düde with booty 0x0041. Their gövt starts its
 * ships disabled (Flags 0x0800), so nothing has to be shot.
 *
 *   mkdir -p <dir>/Plug-ins && ln -sn <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/booty_board_browser.mjs --spec > booty.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make booty.json "<dir>/Plug-ins/E Booty Browser.ndat" --data
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * The check flies a Shuttle to the nearest hulk by the keyboard alone
 * (`a` points at the target, Down turns against the velocity), stops on
 * it, lines its hull up with the hulk's and presses `b`. It then reads the
 * session off the display world and takes a screenshot of the dialog.
 *
 * Exits 0 when the dialog opened and the session's money and the hulk's
 * hold are what the düde's booty says (EXPECT=bare: 0 credits, an empty
 * hold; EXPECT=laden: credits above 0, 125-249 t of food and nothing
 * else), and the page logged no errors.
 *
 *   PORT=<own server port> SYSTEM=nova:128 EXPECT=bare
 *       node scripts/booty_board_browser.mjs [OUT=<dir>] [SECONDS=240]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    const hulk = (id, name, flags) => ({
        type: 'düde', id, name, clone: 'düde:128',
        set: { ai: 1, govt: 380, flags, ships: [139, ...none(15)], probs: [100, ...zero(15)] },
    });
    const system = (id, name, dude) => ({
        type: 'sÿst', id, name, clone: `sÿst:${id}`, override: true,
        set: { dudes: [dude, ...none(7)], dudeProbs: [100, ...zero(7)], avgShips: 3 },
    });
    console.log(JSON.stringify({
        name: 'E Booty Browser',
        resources: [
            { type: 'gövt', id: 380, name: 'E Derelict', clone: 'gövt:128', set: { flags: 0x0800 } },
            hulk(400, 'E Hulk Bare', 0),
            hulk(401, 'E Hulk Laden', 0x0041),
            system(128, 'Kania', 400),
            system(129, 'Laden', 401),
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const EXPECT = process.env.EXPECT ?? 'bare';
const SECONDS = Number(process.env.SECONDS ?? 240);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HULK = 'nova:139';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-booty-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const wait = ms => new Promise(r => setTimeout(r, ms));
const shot = name => page.screenshot({ path: path.join(OUT, `booty_${EXPECT}_${name}.png`) });

/** The player, their target and every disabled hulk, off the display world. */
const sample = () => page.evaluate(hulkShip => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    const all = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        all.push([uuid, byName]);
    }
    const me = all.find(([, c]) => c.ControlledBy?.peerId === peerId && c.MovementState);
    if (!me) {
        return undefined;
    }
    const state = c => ({
        x: c.MovementState.position.x, y: c.MovementState.position.y,
        vx: c.MovementState.velocity.x, vy: c.MovementState.velocity.y,
        rotation: c.MovementState.rotation.angle,
    });
    const hulks = all
        .filter(([, c]) => (c.DisabledComponent ?? c.Disabled) !== undefined && c.MovementState
            && (c.ShipComponent ?? c.Ship)?.id === hulkShip)
        .map(([uuid, c]) => ({
            uuid, ...state(c), booty: c.Booty,
            cargo: [...(c.Cargo ?? [])],
        }));
    const boarding = me[1].Boarding;
    return {
        me: state(me[1]),
        target: (me[1].TargetComponent ?? me[1].Target)?.target,
        boarding: boarding && {
            target: boarding.target, creditsAvailable: boarding.creditsAvailable,
            captureOdds: boarding.captureOdds,
        },
        credits: (me[1].CreditsComponent ?? me[1].Credits)?.credits,
        hulks,
    };
}, HULK);

const held = new Set();
async function hold(...keys) {
    for (const key of [...held]) {
        if (!keys.includes(key)) {
            await page.keyboard.up(key);
            held.delete(key);
        }
    }
    for (const key of keys) {
        if (!held.has(key)) {
            await page.keyboard.down(key);
            held.add(key);
        }
    }
}
const tap = async (key, ms = 60) => {
    await page.keyboard.down(key);
    await wait(ms);
    await page.keyboard.up(key);
};
/** The smallest signed turn from heading `from` to heading `to`. */
const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
/** The heading (0 = up, clockwise) of the vector (dx, dy). */
const heading = (dx, dy) => Math.atan2(dx, -dy);

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
    + '&ship=nova:128&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(4000);

// Pick the nearest hulk and Tab until it is the target.
let first;
for (let i = 0; i < 100 && !first?.hulks.length; i++) {
    first = await sample();
    await wait(200);
}
if (!first?.hulks.length) {
    console.log('no disabled hulk in the system');
    await shot('nohulk');
    await browser.close();
    process.exit(1);
}
const nearest = first.hulks
    .map(h => ({ ...h, d: Math.hypot(h.x - first.me.x, h.y - first.me.y) }))
    .sort((a, b) => a.d - b.d)[0];
console.log(`hulks: ${first.hulks.length}; nearest ${nearest.d.toFixed(0)} px off, `
    + `booty ${JSON.stringify(nearest.booty)}, hold ${JSON.stringify(nearest.cargo)}`);
for (let i = 0; i < 40; i++) {
    const s = await sample();
    if (s?.target === nearest.uuid) {
        break;
    }
    await tap('Tab');
    await wait(150);
}
await shot('start');

const start = Date.now();
let result;
let pressed = 0;
while (Date.now() - start < SECONDS * 1000) {
    const s = await sample();
    const hulk = s?.hulks.find(h => h.uuid === nearest.uuid);
    if (!s || !hulk) {
        await wait(100);
        continue;
    }
    if (s.boarding) {
        result = { ...s, hulk };
        break;
    }
    const dx = hulk.x - s.me.x;
    const dy = hulk.y - s.me.y;
    const d = Math.max(Math.abs(dx), Math.abs(dy));
    const speed = Math.hypot(s.me.vx - hulk.vx, s.me.vy - hulk.vy);
    const bearing = heading(dx, dy);
    const course = heading(s.me.vx - hulk.vx, s.me.vy - hulk.vy);
    const facing = Math.abs(turn(s.me.rotation, bearing));
    const retro = Math.abs(turn(s.me.rotation, course + Math.PI));
    if (d < 30) {
        if (speed > 3) {
            // Stop: turn against the velocity, then burn.
            await hold(...(retro < 0.3 ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown']));
        } else {
            // At rest on the hulk: line the hull up with its axis (either
            // way round), then board.
            const same = turn(s.me.rotation, hulk.rotation);
            const opposite = turn(s.me.rotation, hulk.rotation + Math.PI);
            const off = Math.abs(same) < Math.abs(opposite) ? same : opposite;
            if (Math.abs(off) > 0.2) {
                await hold(off > 0 ? 'ArrowRight' : 'ArrowLeft');
            } else {
                await hold();
                await tap('KeyB');
                pressed++;
                await wait(400);
            }
        }
    } else {
        // Close at a speed that can be shed before the hulk; brake when
        // too fast or flying wide of it.
        const wanted = Math.min(140, Math.max(12, d * 0.35));
        const wide = speed > 15 && Math.abs(turn(course, bearing)) > 0.5;
        if (speed > wanted + 8 || wide) {
            await hold(...(retro < 0.3 ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown']));
        } else if (speed < wanted) {
            await hold(...(facing < 0.15 ? ['KeyA', 'ArrowUp'] : ['KeyA']));
        } else {
            await hold();
        }
    }
    await wait(50);
}
await hold();
await wait(1500);
await shot('dialog');

let ok = false;
if (!result) {
    console.log(`no plunder session after ${SECONDS} s (${pressed} presses of b)`);
} else {
    const after = await sample();
    const hulk = after?.hulks.find(h => h.uuid === nearest.uuid) ?? result.hulk;
    const hold_ = hulk.cargo;
    console.log(`boarded after ${((Date.now() - start) / 1000).toFixed(0)} s: `
        + `booty ${JSON.stringify(hulk.booty)}, session credits `
        + `${result.boarding.creditsAvailable}, capture odds ${result.boarding.captureOdds}%, `
        + `the hulk's hold ${JSON.stringify(hold_)}`);
    if (EXPECT === 'bare') {
        ok = result.boarding.creditsAvailable === 0 && hold_.length === 0;
    } else {
        ok = result.boarding.creditsAvailable > 0 && hold_.length === 1
            && hold_[0][0] === 'cargo:0' && hold_[0][1] >= 125 && hold_[0][1] < 250;
    }
}
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
ok = ok && errors.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
