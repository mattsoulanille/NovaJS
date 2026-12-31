/**
 * The copies from before sessions on the Rust engine (client/rust_copies.ts) in the pilot
 * store of a build that knows nothing of them, on the same origin and in the
 * same browser profile: headless Chrome, made-up data and pilots.
 *
 *   OTHER=<packages/nova of the other build> [PORT=8484] [OUT=<dir>] \
 *       node scripts/rust_copies_other_build_browser.mjs
 *   (from packages/nova, both built, this one with `npm run build:rust` too)
 *
 *  1. THIS BUILD makes two pilots, each with a first and a latest copy.
 *  2. THE OTHER opens the store: every pilot is listed, no error. It flies
 *     the first pilot and saves; stale saves of an old tab give it more
 *     backups than it keeps, and a contested copy that it offers and puts
 *     back; it deletes the second pilot. The first's copies stay as they are.
 *  3. THIS BUILD again: the pilot was saved by another, so one more copy is
 *     made, beside the two; the first is brought back.
 *  4. THE OTHER deletes the first pilot, and nothing of it is left; the one
 *     that was brought back flies.
 *
 * Exits 0 when every check passed.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    checks, enterShip, launch, leaveToTitle, newPilot, NOVA, openPage, openTitle, pilots, records, serve,
    testWorker, wait, WORKER, workFolder,
} from './lib/rust_switch.mjs';

const { OTHER, OUT } = process.env;
if (!OTHER) {
    throw new Error('Set OTHER (packages/nova of another build)');
}
const PORT = Number(process.env.PORT ?? 8484);
const work = workFolder('nova-rust-copies-');
const { check, failures } = checks();
const worker = await testWorker(Infinity);
const familyOf = (values, key) => Object.fromEntries(Object.entries(values)
    .filter(([name]) => name === key || name.startsWith(`${key}:`)));
const copiesOf = (values, key) => Object.fromEntries(Object.entries(values)
    .filter(([name]) => name.startsWith(`${key}:backup:before-rust`)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const dialog = async (page, id) => {
    await page.evaluate(() => window.novaTitle.action.next('openPilot'));
    await page.waitForSelector(`[data-testid=open-pilot-entry-${id}]`, { timeout: 10000 });
    await page.click(`[data-testid=open-pilot-entry-${id}]`);
};
const picture = (page, name) => OUT && page.screenshot({ path: path.join(OUT, `copies_${name}.png`) });

let browser, server;
try {
    browser = await launch(work);
    const pages = [];
    const start = async nova => {
        await Promise.all(pages.splice(0).map(page => page.close()));
        await server?.stop();
        server = await serve(work, PORT, { nova });
    };
    const open = async (query = '', answers = {}) => {
        const page = await openPage(browser, answers, { serviceWorker: Object.keys(answers).length === 0 });
        pages.push(page);
        await openTitle(page, `${server.url}/?mute=1&nointro${query}`);
        return page;
    };
    const rust = () => open('&engine=rust', { [WORKER]: { status: 200, contentType: 'text/javascript', body: worker } });
    const onRust = page => page.waitForFunction(() =>
        document.getElementById('nova-engine-label')?.textContent === 'Rust engine', { timeout: 30000 });
    /** Opens `pilot`, flies it for a moment, and leaves. */
    const fly = async (page, pilot) => {
        await dialog(page, pilot.id);
        await page.click('[data-testid=open-pilot-open]');
        await wait(300);
        await enterShip(page);
        await wait(600);
        await leaveToTitle(page);
    };
    /** (A flight in which nothing happens saves the same text again.) */
    const earn = (page, pilot) => page.evaluate(async key => {
        const save = JSON.parse(window.novaPilotStore.getItem(key));
        save.data.credits++;
        window.novaPilotStore.setItem(key, JSON.stringify(save));
        await window.novaPilotStore.flush();
    }, pilot.saveKey);

    // 1.
    await start(NOVA);
    let page = await open();
    for (let i = 0; i < 2; i++) {
        await newPilot(page);
        await wait(500);
        await leaveToTitle(page);
    }
    const [first, second] = await pilots(page);
    await page.close();
    pages.length = 0;
    page = await rust();
    await onRust(page);
    await fly(page, first);
    await fly(page, second);
    const plain = await open();
    for (const pilot of [first, second]) {
        await fly(plain, pilot);
        await earn(plain, pilot);
    }
    page = await rust();
    await onRust(page);
    await fly(page, first);
    await fly(page, second);
    check(page.errors.length === 0, `this build: no errors on the page ${page.errors}`);
    const made = await records(page);
    for (const { saveKey } of [first, second]) {
        check(Object.keys(copiesOf(made, saveKey)).length === 2
            && Object.values(copiesOf(made, saveKey)).every(text => JSON.parse(text).save),
        `this build: ${Object.keys(copiesOf(made, saveKey)).join(' and ')}`);
    }

    // 2.
    await start(OTHER);
    page = await open();
    check(!(await page.content()).includes('Rust engine') && (await pilots(page)).length === 2,
        'the other build: two pilots, and it knows of no copies');
    await dialog(page, first.id);
    await picture(page, 'other_build_list');
    check((await page.$$('[data-testid^=open-pilot-entry-]')).length === 2
        && await page.$('[data-testid=open-pilot-bring-back]') === null
        && await page.$eval('[data-testid=open-pilot-restore]', b => b.disabled),
    'the other build: Open Pilot lists both, and offers no copy');
    await page.click('[data-testid=open-pilot-cancel]');
    await wait(300);
    check(same(await records(page), made), 'the other build: opening the store changes no record');
    await fly(page, first);
    await earn(page, first);
    let values = await records(page);
    check(values[first.saveKey] !== made[first.saveKey]
        && same(copiesOf(values, first.saveKey), copiesOf(made, first.saveKey)),
    'the other build: it flies and saves the pilot, whose copies stay');
    // An old tab's saves, each of which it has to set aside.
    const save = JSON.parse(values[first.saveKey]);
    for (let i = 0; i < 6; i++) {
        await page.evaluate((key, text) => localStorage.setItem(key, text), first.saveKey,
            JSON.stringify({ ...save, data: { ...save.data, credits: 1000 + i } }));
        await openTitle(page, `${server.url}/?mute=1&nointro`);
    }
    values = await records(page);
    const backups = Object.keys(values).filter(key => key.startsWith(`${first.saveKey}:backup:`)
        && !key.includes('before-rust'));
    check(backups.length > 0 && backups.length < 6 && backups.some(key => key.endsWith(':contested'))
        && same(copiesOf(values, first.saveKey), copiesOf(made, first.saveKey)),
    `the other build: of six backups it keeps ${backups.length}, and the copies stay`);
    await dialog(page, first.id);
    page.once('dialog', d => { void d.accept(); });
    await page.click('[data-testid=open-pilot-restore]');
    await page.waitForFunction(() => /set aside|no longer/.test(
        document.querySelector('[data-testid=open-pilot-status]')?.textContent ?? ''), { timeout: 10000 });
    const restored = await records(page);
    check(JSON.parse(restored[first.saveKey]).data.credits >= 1000
        && JSON.parse(restored[first.saveKey]).data.credits < 1006
        && same(copiesOf(restored, first.saveKey), copiesOf(made, first.saveKey)),
    'the other build: it puts the contested copy back, not one of these');
    await page.click(`[data-testid=open-pilot-entry-${second.id}]`);
    page.once('dialog', d => { void d.accept(); });
    await page.click('[data-testid=open-pilot-delete]');
    await wait(800);
    values = await records(page);
    check(same(familyOf(values, second.saveKey), {}) && same(copiesOf(values, first.saveKey), copiesOf(made, first.saveKey)),
        'the other build: with the second pilot go its copies, and not the first\'s');
    check(page.errors.length === 0, `the other build: no errors on the page ${page.errors}`);

    // 3.
    await start(NOVA);
    page = await rust();
    await onRust(page);
    await fly(page, first);
    values = await records(page);
    const [firstKey, laterKey, latestKey] = Object.keys(copiesOf(values, first.saveKey)).sort();
    check(Object.keys(copiesOf(values, first.saveKey)).length === 3 && values[firstKey] === made[firstKey]
        && values[laterKey] === made[laterKey] && made[laterKey] && made[latestKey] === undefined
        && JSON.parse(JSON.parse(values[latestKey]).save).data.credits === JSON.parse(restored[first.saveKey]).data.credits,
    'this build again: the two copies are as they were, and a third has what the other build left');
    await dialog(page, first.id);
    await picture(page, 'both_offered');
    await page.click('[data-testid=open-pilot-bring-back]');
    await wait(500);
    const returned = (await pilots(page)).find(p => p.id !== first.id);
    values = await records(page);
    check(values[returned?.saveKey] === JSON.parse(made[firstKey]).save, `this build again: "${returned?.name}" is brought back`);

    // 4.
    await start(OTHER);
    page = await open();
    await dialog(page, first.id);
    page.once('dialog', d => { void d.accept(); });
    await page.click('[data-testid=open-pilot-delete]');
    await wait(800);
    values = await records(page);
    check(same(familyOf(values, first.saveKey), {}), 'the other build: with the first pilot go its copies');
    await page.click('[data-testid=open-pilot-cancel]');
    await wait(300);
    await fly(page, returned);
    check(page.errors.length === 0, `the other build: the pilot that was brought back flies ${page.errors}`);
} catch (e) {
    check(false, `ended early: ${e.stack}`);
    const page = (await browser?.pages())?.at(-1);
    await page?.screenshot({ path: path.join(OUT ?? work.dir, 'copies_ended_early.png') }).catch(() => { });
    console.log(page?.url(), page?.said?.slice(-15).join('\n'));
} finally {
    await browser?.close();
}
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
