/**
 * Headless-browser check of a scrolling mission offer whose grown accept
 * button reaches the scroll arrows (reference "Offer scroll arrows and the
 * grown dialog, 2026-11-28": the original draws the arrows OVER the
 * button and moves nothing). Lands on Earth, opens the Mission BBS for its
 * popup (window.novaMissionBoard.popup), and shows in it, 1:1, arpia:974
 * "Dogfight" (ARPIA2 dësc 4846, "See you soon!" / "I'm out, sorry."), the
 * offer of Matthew's 2026-11-30 screenshot. Its button row compares with
 * the original's A5 capture (evidence/20261128-offerarrows, oa_grow
 * 01-c00-a.png). Reports each button's and arrow's box from the frame's
 * left edge, and that the arrows draw above the accept button.
 * Screenshots go to OUT; exits 1 on a failed check or any page error.
 *
 *   PORT=<own server port> node scripts/offer_arrows_browser.mjs [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SOL = 'nova:130';
const EARTH = 'nova:128';

// arpia:974's offer text (ARPIA2 dësc 4846) as a female pilot without bit
// 891 reads it: the conditionals' first branches.
const DOGFIGHT = [
    'You enter the bar along with the 3 other Commanders you know best: Char-Tow, Argoal and Haldora.',
    '',
    'Little by little all the other Commanders enter the bar: Kur-Tchek, Berne, and three others you have never met, among which two women.',
    'Once everyone is there, Malrow enters.',
    '',
    '"The war is on, people.  Our allies are soon going to be attacked one by one by all Fed troops or pretty much.  They are currently gathering at Sol, Nesre Primus, Nesre Secundus, Tichel and Kania.  I have arranged for all troops from our allies to attack at the same time as we do.',
    '',
    '"Haldora," he says, motioning to Trisha, "and Kur-Tchek, can you launch an attack on Nesre Secundus?"',
    'She answers that it can be done, and Kur-Tchek answers by the affirmative.',
    '"Good.  Heraan and Dechtakar forces will join you there.  Beware though, it is likely the Moash will come too..."',
    'He then gives both of them a data-cube.',
    '"More details in here."',
    '',
    '"Char-Tow and Berne, you take Kania.  Some Polaris will join you there."',
    'Same replies.',
    '"Argoal and Aster, I want you to attack Nesre Primus.  The Rebs will be at the rendezvous."',
    'The first woman you don\'t know nods.  You notice her moves are those of a dancer, executed with grace.  She must be somehow involved in entertainment...',
    '"Jygin and Ungli, you\'re on Tichel.  You\'ll get some Aurorans and some Polaris."',
    'So Jygin is the guy who seems to be a rich trader, and Ungli is a Hexporyen woman, or so it would seem.',
    '',
    '"Al\'Ario, you will attack the Sol fleet.  Now you will have to do this pretty much on your own...  Is that ok?"',
    '"Yes, no problem."',
    '"You will get the assistance of 2 ships.  But don\'t expect too much from them, they\'re only small time warriors.  You are capable of taking out the Feds.  But watch out though.  I\'ve heard it\'s 10 big ships you\'ll encounter. I suggest a big enough use of the cloak and all weapons if you have any doubts...  After wiping them out, head for New England and capture Krane from inside her office."',
    'He hands you an info data-cube.',
    '',
    '"Anyway, good luck Commanders. I hope I shall see you soon."',
].join('\n');

const CASES = [
    {
        name: 'arpia974',
        text: DOGFIGHT,
        accept: 'See you soon!',
        refuse: 'I\'m out, sorry.',
    },
];

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-offer-arrows-${process.pid}`),
});
const errors = [];
const failures = [];
const check = (ok, what) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
};
const wait = ms => new Promise(r => setTimeout(r, ms));
let shots = 0;
try {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    const shot = async (label, clip) => {
        const file = path.join(OUT,
            `${String(++shots).padStart(2, '0')}-${label}.png`);
        await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
        console.log(`     shot ${file}`);
    };
    /** Clicks the visible container named `name` at its centre. */
    const clickNamed = async name => {
        const at = await page.evaluate(n => {
            const queue = [window.app.stage];
            while (queue.length) {
                const node = queue.shift();
                if (node.name === n && node.worldVisible) {
                    const b = node.getBounds();
                    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
                }
                queue.push(...(node.children ?? []));
            }
            return undefined;
        }, name);
        if (at) {
            await page.mouse.click(at.x, at.y);
            await wait(700);
        }
        return Boolean(at);
    };

    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SOL}`
        + '&enter=1', { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.novaClientState?.().kind === 'inSpace', { timeout: 180000 });
    await wait(3000);
    const earth = await page.evaluate(id => {
        for (const [uuid, entity] of window.displayWorld.entities) {
            for (const [component, value] of entity.components) {
                if (component.name === 'PlanetData' && value.id === id) {
                    return uuid;
                }
            }
        }
        return undefined;
    }, EARTH);
    check(!!earth, 'Earth is in Sol');
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), earth);
    await page.waitForFunction(
        () => window.novaClientState?.().kind === 'landed', { timeout: 180000 });
    await wait(4000);
    // Any landing offer: decline it.
    for (let i = 0; i < 5; i++) {
        if (!await clickNamed('Button:No') && !await clickNamed('Button:Okay')) {
            break;
        }
    }
    check(await clickNamed('Button:Mission BBS'), 'the Mission BBS opens');
    await page.waitForFunction(() => window.novaMissionBoard?.popup,
        { timeout: 30000 });
    await wait(1500);

    for (const c of CASES) {
        await page.evaluate(({ text, accept, refuse }) => {
            void window.novaMissionBoard.popup.show(text,
                { accept, refuse, fitTo: [accept, refuse] },
                { style: 'offer' });
        }, c);
        await wait(1500);
        const geometry = await page.evaluate(({ accept, refuse }) => {
            const popup = window.novaMissionBoard.popup;
            const root = popup.container;
            const all = [];
            const walk = node => {
                all.push(node);
                for (const child of node.children ?? []) {
                    walk(child);
                }
            };
            walk(root);
            // The frame: the widest sprite at the top of the popup (the
            // 441 px tiled pieces).
            const frame = all.filter(n => n.texture && n.width === 441
                && n.worldVisible).map(n => n.getBounds())
                .reduce((a, b) => (a && a.y <= b.y ? a : b), undefined);
            const box = n => {
                const b = n.getBounds();
                return { x: b.x - frame.x, y: b.y - frame.y,
                    right: b.x + b.width - frame.x, width: b.width,
                    height: b.height };
            };
            const named = n => all.find(x => x.name === n);
            const acceptNode = named(`Button:${accept}`);
            const refuseNode = named(`Button:${refuse}`);
            const scroll = popup.scroll;
            const order = n => {
                // Paint order: index of the ancestor that is a direct child
                // of the popup's container.
                let x = n;
                while (x.parent && x.parent !== root) {
                    x = x.parent;
                }
                return root.children.indexOf(x);
            };
            return {
                frame: { x: frame.x, y: frame.y },
                accept: acceptNode && box(acceptNode),
                refuse: refuseNode && box(refuseNode),
                up: scroll && box(scroll.up.container),
                down: scroll && box(scroll.down.container),
                upEnabled: scroll?.up.enabled,
                downEnabled: scroll?.down.enabled,
                arrowsAbove: scroll && acceptNode
                    ? order(scroll.up.container) > order(acceptNode) : undefined,
                maxOffset: scroll?.maxOffset,
            };
        }, c);
        console.log(`     ${c.name} ${JSON.stringify(geometry)}`);
        check(!!geometry.accept && !!geometry.refuse,
            `${c.name}: both offer buttons are up`);
        check(!!geometry.up && !!geometry.down,
            `${c.name}: the text scrolls, with the arrows`);
        check(geometry.arrowsAbove === true,
            `${c.name}: the arrows draw above the accept button`);
        const fx = geometry.frame.x;
        const fy = geometry.frame.y;
        await shot(`${c.name}-dialog`);
        await shot(`${c.name}-row`, { x: fx + 80, y: fy + 260, width: 361,
            height: 70 });
        await page.keyboard.press('End');
        await wait(800);
        await shot(`${c.name}-row-end`, { x: fx + 80, y: fy + 260, width: 361,
            height: 70 });
        await page.evaluate(() => window.novaMissionBoard.popup.withdraw?.());
        await clickNamed(`Button:${c.refuse}`);
        await wait(800);
    }
} catch (e) {
    failures.push(String(e));
    console.log(`FAIL ${e}`);
} finally {
    await browser.close();
}
for (const e of errors) {
    console.log(`page error: ${e}`);
}
console.log(failures.length || errors.length
    ? `FAILED (${failures.length} checks, ${errors.length} page errors)`
    : 'PASSED');
process.exit(failures.length || errors.length ? 1 : 0);
