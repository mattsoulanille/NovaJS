import 'jasmine';
import { REWIND_NOT_STORED } from './pilot_history.js';
import { PilotDialogActions, PilotEntry, RustCopyChoice, showOpenPilotDialog } from './title_dialogs.js';

/** As much of an element as the dialog touches. */
class FakeElement {
    readonly style: Record<string, string> = {};
    readonly dataset: Record<string, string> = {};
    children: FakeElement[] = [];
    parentNode?: FakeElement;
    disabled = false;
    textContent = '';
    private readonly listeners = new Map<string, Array<() => void>>();
    set innerHTML(_: string) { this.children = []; }
    setAttribute() { }
    appendChild(child: FakeElement) {
        child.parentNode = this;
        this.children.push(child);
    }
    removeChild(child: FakeElement) {
        this.children = this.children.filter(c => c !== child);
    }
    addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
    }
    click() {
        if (!this.disabled) { this.listeners.get('click')?.forEach(listener => listener()); }
    }
    /** (Of a row each: what counts is that it does not shrink.) */
    get offsetHeight() { return Math.max(this.children.length * 10, parseInt(this.style['minHeight'] ?? '0')); }
    /** What is shown of a test id, in or under this. */
    shown(testid: string): FakeElement[] {
        return this.style['display'] === 'none' ? []
            : [...this.dataset['testid'] === testid ? [this] : [], ...this.children.flatMap(c => c.shown(testid))];
    }
}

describe('Open Pilot and the copies from before sessions on the Rust engine', () => {
    const globals = globalThis as Record<string, unknown>;
    const before = ['document', 'window'].map(name => [name, Object.getOwnPropertyDescriptor(globals, name)] as const);
    const entry = (id: string, rustCopies: number): PilotEntry => ({ id, name: id, rustCopies });
    let body: FakeElement;
    let entries: PilotEntry[];
    /** The answers that are being waited for, one for each reading. */
    let reads: Array<{ id: string, answer(labels: string[]): Promise<void>, fail(): Promise<void> }>;

    beforeEach(() => {
        body = new FakeElement();
        Object.defineProperty(globals, 'document', { configurable: true, value: {
            createElement: () => new FakeElement(), body, head: new FakeElement(), getElementById: () => null,
            addEventListener() { }, removeEventListener() { },
        } });
        Object.defineProperty(globals, 'window', { configurable: true, value: { confirm: () => true } });
        reads = [];
        spyOn(console, 'warn');
    });
    afterEach(() => {
        for (const [name, was] of before) {
            if (was) { Object.defineProperty(globals, name, was); } else { delete globals[name]; }
        }
    });

    const turn = () => new Promise<void>(resolve => setImmediate(resolve));
    function show(...shown: PilotEntry[]) {
        entries = shown;
        const actions: PilotDialogActions = {
            refresh: () => entries,
            onExport() { },
            onImport: async () => ({ ok: true, message: '' }),
            onRollback: async () => REWIND_NOT_STORED,
            onDelete: id => { entries = entries.filter(e => e.id !== id); },
            rustCopies: id => new Promise<readonly RustCopyChoice[]>((resolve, reject) => reads.push({
                id,
                answer: labels => (resolve(labels.map(label => ({ key: label, label }))), turn()),
                fail: () => (reject(new Error('no')), turn()),
            })),
            onBringBack: async (id, key) => ({ message: `${id} ${key}` }),
        };
        void showOpenPilotDialog(entries, actions);
    }
    const click = (testid: string) => body.shown(testid)[0].click();
    const offered = () => body.shown('open-pilot-bring-back').map(b => b.textContent);
    const unread = () => body.shown('open-pilot-copy-unread').length;

    it('has their rows at once, and then what they are', async () => {
        show(entry('a', 2));
        expect([unread(), offered()]).toEqual([2, []]);
        await reads[0].answer(['a1', 'a2']);
        expect([unread(), offered()]).toEqual([0, ['a1', 'a2']]);
        click('open-pilot-bring-back');
        await turn();
        expect(body.shown('open-pilot-status')[0].textContent).toBe('a a1');
    });

    it('keeps the place of a row that turns out to be none, and only for that pilot', async () => {
        show(entry('a', 3), entry('b', 1));
        const height = () => body.shown('open-pilot-rust-copies')[0].offsetHeight;
        const before = height();
        await reads[0].answer(['a1']);
        expect([offered(), height()]).toEqual([['a1'], before]);
        click('open-pilot-entry-b');
        expect(height()).toBeLessThan(before);
    });

    it('shows nothing of them if there are none after all, or they cannot be read', async () => {
        for (const how of ['none', 'fail'] as const) {
            [body.children, reads] = [[], []];
            show(entry('a', 2));
            await (how === 'none' ? reads[0].answer([]) : reads[0].fail());
            expect(body.shown('open-pilot-rust-copies').length).withContext(how).toBe(0);
        }
        expect(body.shown('open-pilot-status')[0].textContent).toContain('could not be read');
    });

    // A full disk refuses the rewind and closes the database, so that the copies cannot be read either.
    it('says that a rewind was refused, and beside it, once, that they cannot be read', async () => {
        const status = () => body.shown('open-pilot-status')[0].textContent;
        show(entry('a', 1), entry('b', 0));
        await reads[0].answer(['a1']);
        click('open-pilot-history');
        await turn();
        expect(status()).toBe(REWIND_NOT_STORED);
        const both = `${REWIND_NOT_STORED} The copies of a from before sessions on the Rust engine could not be read.`;
        await reads[1].fail();
        expect(status()).toBe(both);
        click('open-pilot-entry-b');
        click('open-pilot-entry-a');
        await reads[2].fail();
        expect(status()).toBe(both);
    });

    it('never shows those of a pilot that is no longer selected', async () => {
        show(entry('a', 1), entry('b', 1), entry('c', 0));
        click('open-pilot-entry-b');
        await reads[0].answer(['a1']);
        expect([unread(), offered()]).toEqual([1, []]);
        await reads[1].answer(['b1']);
        expect(offered()).toEqual(['b1']);
        click('open-pilot-entry-a');
        click('open-pilot-entry-c');
        await reads[2].answer(['a1']);
        expect(body.shown('open-pilot-rust-copies').length).toBe(0);
        // Nor what went wrong with them.
        click('open-pilot-entry-a');
        click('open-pilot-entry-c');
        await reads[3].fail();
        expect(body.shown('open-pilot-status')[0].textContent).toBe('');
    });

    it('never shows those of a pilot that was deleted meanwhile', async () => {
        show(entry('a', 1), entry('b', 1));
        click('open-pilot-delete');
        await reads[0].answer(['a1']);
        expect([reads[1].id, unread(), offered()]).toEqual(['b', 1, []]);
        await reads[1].answer(['b1']);
        click('open-pilot-delete');
        expect(body.shown('open-pilot-rust-copies').length).toBe(0);
    });
});
