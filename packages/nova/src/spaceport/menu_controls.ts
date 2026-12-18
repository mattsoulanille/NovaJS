import { Observable, Subscription } from "rxjs";
import { isReturnPress, isTextEntryActive } from '../input_focus.js';
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { enhancementEnabled } from '../enhancements.js';

/**
 * Key handling for one landed-UI surface (a menu or dialog).
 *
 * Bound instances form a global focus stack, and only the most
 * recently bound (topmost) instance receives control events. Menus are
 * modal: a key the focused surface doesn't handle does nothing rather
 * than falling through to the surface underneath, so e.g. 'b' over the
 * starmap can't open the bar behind it, and a quantity dialog
 * suppresses every navigation key of its parent. Global key handlers
 * outside the menu system (e.g. the in-flight starmap toggle) should
 * check `MenuControls.focused` and stand down while any menu is bound.
 */
/** Actions that repeat while their key is held by default: list/grid
 * navigation. Everything else (buy, hire, accept, depart...) fires once
 * per press, so holding a key can't e.g. hire a bar full of escorts. An
 * individual surface may opt extra actions in via `repeatableActions`
 * (the outfitter does this for buy/sell) — scoped to that surface only,
 * so global controls (jump, land, fire) never gain repeat behavior. */
const REPEATABLE = new Set<ControlAction>(['up', 'down', 'left', 'right']);

/** One button of a choice dialog, for the letter that presses it. */
export interface CaptionButton {
    /** The caption as drawn. */
    caption: string;
    press: () => void;
}

/** A letter key's letter, lower case; undefined for any other key. */
function letterOf(text: string): string | undefined {
    return /^\p{L}$/u.test(text) ? text.toLowerCase() : undefined;
}

export class MenuControls {
    private static stack: MenuControls[] = [];

    /** The surface that currently owns the keyboard, if any. */
    static get focused(): MenuControls | undefined {
        return MenuControls.stack[MenuControls.stack.length - 1];
    }

    /**
     * The actions that repeat while their key is held on THIS surface.
     * Seeded with the navigation defaults; a surface may add its own
     * (e.g. the outfitter adds buy/sell) without affecting other menus.
     */
    readonly repeatableActions = new Set<ControlAction>(REPEATABLE);

    /**
     * What Return does on this surface: press its default button (Leave
     * in the spaceport, Done in the outfitter, shipyard and trade center,
     * Leave in the bar and the Mission BBS; docs/reference_experiments.md,
     * "The UI screen x key matrix, wave 11", and the wave-10 key notes).
     * It must do exactly what clicking that button does. A surface without
     * one ignores Return, and the surfaces under it never see the key.
     *
     * Not a ControlAction: Return is the Mac's default-button key, not a
     * rebindable game control, and it never reaches the simulation (in
     * flight no surface is focused, so it does nothing there). The
     * control relay hands the raw key event to {@link pressDefaultButton}.
     */
    defaultButton?: () => void;

    /**
     * What Escape does on this surface, when it must be told apart from
     * the other keys bound to 'depart'. A surface that sets it takes
     * Escape off the 'depart' action: the relay hands the raw key to
     * {@link pressCancelButton} first. The hail dialog needs it because
     * its `d` can press Demand Tribute (the original's key, reference
     * "Hail dialog keys and Flags2 0x0001 (K5), wave 39", with the
     * enhHailDCloses enhancement off) while Escape always backs out, and
     * both keys are 'depart' in settings/controls.json. A surface without
     * one keeps Escape as 'depart'.
     */
    cancelButton?: () => void;

    /**
     * What letter keys press on this surface when it is a choice dialog.
     *
     * `captions` are its buttons: the first letter of a caption presses
     * that button, always, as the original's mission offer does (`y` / `n`
     * on Yes / No; `g` / `l` on "Go after them" / "Let it go"; reference
     * "Letter keys in a mission offer (K11, wave 55)"). The other dialogs
     * that set it follow the same rule as a GUESS.
     *
     * `yes` / `no` are NovaJS's own (enhYesNoKeys): `y` presses the accept
     * / affirmative button and `n` the refuse / negative one, whatever
     * their captions read. With it on, a surface takes both letters off
     * their game controls while it is focused, even when one side is
     * missing: a can't-refuse offer's lone Okay answers `y` and `n` does
     * nothing. A letter that a caption starts with goes to the caption.
     *
     * Like {@link defaultButton} it is not a
     * ControlAction: the relay hands the raw key to {@link pressAnswerKey}
     * first. A surface without it (the shipyard's `y` Your Ships, the
     * hail dialog's main page, where the original's `y` does nothing)
     * keeps the letters as ordinary control keys.
     */
    answerButtons?: {
        yes?: () => void, no?: () => void,
        captions?: readonly CaptionButton[],
    };

    private controlsSubscription: Subscription | undefined;
    /** Set by {@link release}: this surface is dead and must never take
     * the keyboard again. */
    private released = false;
    constructor(private controlEvents: Observable<ControlEvent>,
        public controls: { [index in ControlAction]?: () => void } = {}) { }

    /**
     * Return on the landed UI: presses the focused surface's
     * {@link defaultButton}. Plain Return only ({@link isReturnPress}:
     * Option+Return is the fullscreen shortcut), never a key repeat (a
     * held Return that closes a venue must not go on to leave the
     * spaceport under it), and never while a text field owns the keyboard
     * (the quantity dialog, the map's Find field and the shop search keep
     * their own Return). Returns whether a button was pressed, so the
     * relay can consume the key.
     */
    static pressDefaultButton(event: {
        key: string, altKey?: boolean, repeat?: boolean,
    }): boolean {
        if (!isReturnPress(event) || event.repeat || isTextEntryActive()) {
            return false;
        }
        const press = MenuControls.focused?.defaultButton;
        if (!press) {
            return false;
        }
        press();
        return true;
    }

    /**
     * Escape on the landed UI: presses the focused surface's
     * {@link cancelButton} when it has one. Never a key repeat, never
     * while a text field owns the keyboard. Returns whether it was
     * pressed, so the relay can consume the key; otherwise Escape goes on
     * as the 'depart' action.
     */
    static pressCancelButton(event: { key: string, repeat?: boolean }):
        boolean {
        if (event.key !== 'Escape' || event.repeat || isTextEntryActive()) {
            return false;
        }
        const press = MenuControls.focused?.cancelButton;
        if (!press) {
            return false;
        }
        press();
        return true;
    }

    /**
     * A letter on a choice dialog (the focused surface's
     * {@link answerButtons}): presses the button whose caption starts with
     * it; failing that, with the enhYesNoKeys enhancement on, `y` / `n`
     * press the yes / no button whatever it reads. A letter that starts
     * BOTH captions presses neither (GUESS, the safe choice: what the
     * original does was not measured).
     *
     * Matches the letter the key types (event.key, either case), so it
     * follows the keyboard layout; never with Command, Control or Option
     * held, never a key repeat (a held `y` that accepts one offer must not
     * answer the next one too), never while a text field owns the
     * keyboard. Returns whether the key was the surface's to take, so the
     * relay can consume it: true for every letter with a meaning here,
     * even when it presses nothing (a repeat, a shared first letter, an
     * absent yes / no button).
     */
    static pressAnswerKey(event: {
        key: string, repeat?: boolean, altKey?: boolean, ctrlKey?: boolean,
        metaKey?: boolean,
    }): boolean {
        const letter = letterOf(event.key);
        const answers = MenuControls.focused?.answerButtons;
        if (!letter || !answers || event.altKey || event.ctrlKey
            || event.metaKey || isTextEntryActive()) {
            return false;
        }
        const named = (answers.captions ?? []).filter(({ caption }) =>
            letterOf(caption.trim().charAt(0)) === letter);
        let press: (() => void) | undefined;
        if (named.length > 0) {
            press = named.length === 1 ? named[0].press : undefined;
        } else if ((letter === 'y' || letter === 'n')
            && enhancementEnabled('enhYesNoKeys')) {
            press = letter === 'y' ? answers.yes : answers.no;
        } else {
            return false;
        }
        if (!event.repeat) {
            press?.();
        }
        return true;
    }

    bind() {
        this.unbind();
        if (this.released) {
            return;
        }
        MenuControls.stack.push(this);
        this.controlsSubscription =
            this.controlEvents.subscribe(({ action, state }) => {
                if (state === false
                    || (state === 'repeat'
                        && !this.repeatableActions.has(action))) {
                    return;
                }
                if (MenuControls.focused !== this) {
                    return;
                }
                this.controls[action]?.();
            });
    }

    unbind() {
        this.controlsSubscription?.unsubscribe();
        this.controlsSubscription = undefined;
        const index = MenuControls.stack.indexOf(this);
        if (index >= 0) {
            MenuControls.stack.splice(index, 1);
        }
    }

    /**
     * Unbinds for good: the surface that owns these controls is being
     * destroyed with its display world (a jump or gate transit while a
     * dialog is up), and every later bind() is a no-op.
     *
     * The permanence is the point. A dialog's show() is an async chain
     * that binds AFTER an await (the hail dialog renders its frame first;
     * a venue's caller re-binds the spaceport's keys once the venue
     * resolves), so an unbind alone can be undone a microtask later by a
     * continuation that does not know its world died — and a surface
     * left on the focus stack after that keeps the keyboard for the rest
     * of the session: the next system's in-flight 'h'/'i'/'m' handlers
     * all stand down while anything is focused.
     */
    release() {
        this.released = true;
        this.unbind();
    }
}
