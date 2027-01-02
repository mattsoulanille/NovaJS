/**
 * ============================================================================
 * The title screen flow
 * ============================================================================
 *
 * Shows the title screen (the game's entry experience) and runs the flow
 * the player picks: Enter Ship, the pilot dialogs (new / open, with the
 * rollback panel and the pilot fork inside the latter), Preferences,
 * About. Everything here is client-only — the sim/room is only joined
 * once the player enters the game via startGame, and Escape while flying
 * brings the title back through teardownGame.
 *
 * The title's own `entering` / `inGame` flags are gone: the client state
 * machine (client/client_state.ts) says whether a game can be entered
 * (`canEnterGame`) and whether it can be left (`canExitToTitle`, which
 * refuses while docked); the dialogs and the rollback panel are states
 * of it too.
 */
import type * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import {
    canEnterGame, canExitToTitle, ClientState, closeRollback, closeTitleDialog,
    openRollback, openTitleDialog, TitleDialog,
} from '../client/client_state.js';
import { downloadText } from '../client/download_text.js';
import { displayPlayerJumping } from '../client/frame_pump.js';
import { shipGivenUp } from '../client/lost_transfer.js';
import { isEntryLeft } from '../client/server_wait.js';
import { waitForPlayerShip } from '../client/ship_arrival.js';
import {
    isLegalRecordsUnavailableError, LEGAL_RECORDS_UNAVAILABLE_NOTICE,
} from '../client/player_start.js';
import type { PlayerStartOptions } from '../client/player_start.js';
import type { ClientRuntime } from '../client/runtime.js';
import { playerLeftByHyperspace } from '../client/transit.js';
import {
    cancelPlayerKill, killedLine, playerKilled, playerKillPending,
} from '../client/player_death.js';
import { leaveFullscreen } from '../client/fullscreen.js';
import { isMuted } from '../client/mute.js';
import { currentPilotStore } from '../client/pilot_store.js';
import { countRustCopies, rustCopies, rustCopyLabel } from '../client/rust_copies.js';
import { isTextEntryActive } from '../input_focus.js';
import { resetDiscovery, sanitizePlayerName, sanitizeShipName } from '../nova_plugin/player/index.js';
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { combatRatingName, statusGovtOf } from '../nova_plugin/reputation/index.js';
import { loadSave } from '../nova_plugin/pilot/index.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import { OfferPopup, PopupOptions } from '../spaceport/offer_popup.js';
import { formatMapDate } from '../spaceport/route.js';
import {
    loadOpenAtDeparture, loadPilotProfile, savePilotProfile,
} from './client_prefs.js';
import {
    DEFAULT_NAMES_STRING_TABLE, DefaultPilotNames, pickDefaultPilotNames,
} from './default_pilot_names.js';
import {
    loadOriginalPilotWeaponry, looksLikeOriginalPilot, OriginalPilotContext,
} from './original_pilot_import.js';
import {
    checkpointCount, loadHistory, newestCheckpointAt, PilotHistory,
    REWIND_NOT_STORED, rewindPilotSave,
} from './pilot_history.js';
import {
    bringBackRustCopy, createPilot, deletePilot, exportCheckpointFile, exportFileName,
    exportPilot, getActivePilot, importOriginalPilot, importPilot, pilotScenario,
    ImportResult, listPilots, noPilotLoaded, openPilot, PilotRecord, pilotToFly,
    pilotRecency, restoreSetAsideCopy, rustCopyFileName, sortByRecency, unloadActivePilot,
} from './pilot_registry.js';
import {
    ACKNOWLEDGEMENTS_DESC_ID, loadAboutText, loadCreditsLayout, loadNoPilotLine,
} from './about_text.js';
import { makeGameExit } from './game_exit.js';
import { runPilotFork } from './pilot_fork.js';
import {
    LOAD_ANYWAY_BUTTON, LOAD_ANYWAY_NOT_RECORDED_NOTICE,
    LoadAnywayNotRecordedError, pilotQuarantineNote, quarantineOnEntryFailure,
    releaseActivePilotQuarantine,
} from './pilot_quarantine.js';
import { ROLLBACK_PANEL, RollbackScreen } from './rollback_screen.js';
import { chooseChar, defaultChar, offeredChars } from './char_choice.js';
import { DateAffixes, dateAffixesOf } from '../client/date_affixes.js';
import { hasIntroSequence, playIntroSequence } from './intro_sequence.js';
import { IntroScreen } from './intro_screen.js';
import {
    ABOUT_TEXT, DisplayScaleHandle, fillAboutPlaceholders, PilotDialogActions,
    NewPilotChars, PilotEntry, showForkPilotDialog, showNewPilotDialog,
    showOpenPilotDialog,
    showPreferencesDialog,
} from './title_dialogs.js';
import { TitleLegalSave, titleLegalStatus } from './title_legal_status.js';
import { TitleMusic } from './title_music.js';
import { titlePopupKeyListener } from './title_popup_keys.js';
import { shipClassLines, TitleScreen, TitleStatus } from './title_screen.js';

/** What the title flow needs from the page. */
export interface TitleHost {
    /**
     * The title screen's own UI layer: the title art, the About popup
     * and the rollback panel (browser.ts owns it; it carries the UI
     * scale the display worlds' Stage carries).
     */
    readonly titleUiLayer: PIXI.Container;
    /** The current UI-logical viewport, for letterboxing and centring. */
    uiSize(): { width: number, height: number };
    /**
     * Registers a re-layout to run on window resize / scale change.
     * Returns the unregister.
     */
    onDisplayScale(listener: () => void): () => void;
    /**
     * Enters the game; resolves to its teardown (client/game_session.ts).
     * `options.loadAnyway` flies a save naming missing content (#131).
     */
    startGame(options?: PlayerStartOptions): Promise<() => Promise<void>>;
    /** Re-reads the active pilot's bindings into the live control map. */
    applyControls(): Promise<void>;
    /** The display-scale preferences, for the Preferences dialog. */
    readonly displayScale: DisplayScaleHandle;
}

/**
 * The game-data lookups an ORIGINAL EV Nova pilot import needs
 * (title/original_pilot_import.ts): resource existence by global id,
 * the planet -> system and system -> gövt maps, and the default start
 * system.
 */
async function originalPilotContext(runtime: ClientRuntime):
    Promise<OriginalPilotContext> {
    const { gameData } = runtime;
    const ids = await gameData.ids;
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    let fallbackSystem = ids.System[0] ?? 'nova:128';
    try {
        const starts = await Promise.all(ids.PlayerStart.map(
            id => gameData.data.PlayerStart.get(id)));
        const start = starts.find(s => s.isDefault) ?? starts[0];
        if (start && start.systems.length > 0) {
            fallbackSystem = start.systems[0];
        }
    } catch {
        // Keep the first system.
    }
    const ships = new Set(ids.Ship);
    const outfits = new Set(ids.Outfit);
    const missions = new Set(ids.Mission);
    const ranks = new Set(ids.Rank);
    const junk = new Set(ids.Junk);
    return {
        knownShip: id => ships.has(id),
        knownOutfit: id => outfits.has(id),
        knownMission: id => missions.has(id),
        knownRank: id => ranks.has(id),
        knownJunk: id => junk.has(id),
        systemOfPlanet: (id, bits) => universe.systemIdOfPlanet(id, bits),
        govtOfSystem: id => universe.getSystemInfo(id)?.govt,
        initialRecordIn: id => universe.legalGeography().recordIn(
            new Map(), id),
        fallbackSystem,
        weaponry: await loadOriginalPilotWeaponry(gameData),
    };
}

/**
 * The title's legal word for `save` (titleLegalStatus): the record in the
 * saved system against its status govt. '—' when the system or govt
 * cannot be read.
 */
async function savedLegalStatus(runtime: ClientRuntime,
    save: TitleLegalSave): Promise<string> {
    try {
        const { data } = runtime.gameData;
        const system = await data.System.get(save.system);
        const govt = await data.Govt.get(statusGovtOf(system.govt));
        return titleLegalStatus(save, system.govt,
            id => id === govt.id ? govt : undefined) ?? '—';
    } catch {
        return '—';
    }
}

/**
 * The active pilot's date affixes: its chär's (the profile's), else the
 * default chär's (title/char_choice.ts).
 */
async function pilotDateAffixes(runtime: ClientRuntime): Promise<DateAffixes> {
    try {
        const { gameData } = runtime;
        const ids = await gameData.ids;
        const starts = await Promise.all(ids.PlayerStart.map(
            id => gameData.data.PlayerStart.get(id)));
        const profile = getActivePilot()?.profile ?? loadPilotProfile();
        return dateAffixesOf(chooseChar(starts, null, profile?.char));
    } catch {
        return dateAffixesOf(undefined);
    }
}

/**
 * Builds the bottom status readout for the title screen from the
 * active pilot's save and profile. A pure read; never mutates state.
 */
async function computeTitleStatus(runtime: ClientRuntime):
    Promise<TitleStatus> {
    // The legacy profile slot belongs to the server-data scenario (pilot_registry.ts).
    const profile = getActivePilot()?.profile
        ?? (pilotScenario() === undefined ? loadPilotProfile() : undefined);
    const save = loadSave();
    const empty: TitleStatus = {
        pilotName: profile?.name ?? '—',
        shipName: '—', shipClass: '—', shipSubtitle: '',
        // No save, no current system to have a record in.
        legalStatus: '—', combatRating: combatRatingName(0),
        date: '—',
    };
    if (!save) {
        return empty;
    }
    let shipClass = '—';
    let shipSubtitle = '';
    try {
        const shipData = await runtime.gameData.data.Ship.get(save.ship);
        [shipClass, shipSubtitle] =
            shipClassLines(shipData.name || save.ship, shipData.subtitle);
    } catch {
        // Fall back to the raw id.
        shipClass = save.ship;
    }
    // The name the player gave the ship (the save's `shipName`), else the
    // derived "<class> <number>" a pilot has before naming one.
    const shipName = sanitizeShipName(save.shipName)
        ?? `${shipClass} ${profile?.shipNumber ?? 1}`;
    const kills = save.combatRatings
        ?.find(([category]) => category === 'kills')?.[1] ?? 0;
    return {
        pilotName: sanitizePlayerName(profile?.name) ?? 'Captain',
        shipName,
        shipClass,
        shipSubtitle,
        legalStatus: await savedLegalStatus(runtime, save),
        combatRating: combatRatingName(kills),
        // The original prints the map's date format here too
        // ("Nov. 27th, 1177 NC", title_screen/title_screen.png).
        date: save.date
            ? formatMapDate(save.date, await pilotDateAffixes(runtime))
            : '—',
    };
}

/** Shown on the title when the game left a ship that was being destroyed and
 * then was in no world, with nothing to say what became of it
 * (client/lost_transfer.ts). */
const SHIP_LOST_NOTICE = 'The connection stalled, and the game lost track of '
    + 'your ship. Your pilot is as last saved.';

export async function runTitle(runtime: ClientRuntime, host: TitleHost):
    Promise<void> {
    const { state, displayAssetData, gameData } = runtime;
    const { titleUiLayer } = host;
    const title = new TitleScreen(displayAssetData);
    window.novaTitle = title;
    // The original's looping title theme. A single streaming element
    // reused across the whole title lifetime (shown, entered, Esc'd back
    // to). It attempts autoplay now and, when the browser blocks that
    // (no gesture yet), starts on the player's first pointerdown /
    // keydown.
    const music = new TitleMusic();
    window.novaTitleMusic = music;
    await title.buildPromise;

    // While the title (not a game world) is on screen, IT owns renderer
    // sizing: the renderer itself is sized by the page's display scale
    // (one owner for the window resize, the page zoom and the scale
    // settings); the title only has to re-letterbox its 1024x768 art
    // inside the UI-logical viewport, which is the coordinate space
    // titleUiLayer draws in.
    const onResize = () => {
        const { width, height } = host.uiSize();
        title.resize(width, height);
    };
    host.onDisplayScale(onResize);

    // Drive the title's flame animation while the title is visible.
    let lastTitleTick = performance.now();
    const titleTicker = () => {
        const now = performance.now();
        title.tick(now - lastTitleTick);
        lastTitleTick = now;
    };

    /**
     * The no-pilot line after a game-ending death ("<pilot> has been
     * killed", client/player_death.ts); '' once a pilot is loaded again,
     * and after a reload (the original's line is the death's alone; the
     * title then says that no pilot is loaded).
     */
    let killedNotice = '';
    const noPilotLine = loadNoPilotLine(displayAssetData);
    /** Counts refreshes, so one that had to wait never overwrites the
     * readout of a later one. */
    let refreshes = 0;
    const refreshStatus = async () => {
        const refresh = ++refreshes;
        // No pilot loaded (none made yet, or after a game-ending death): no
        // readout, one line in its place, as on the original's title.
        if (!getActivePilot()) {
            title.setNoPilot(killedNotice);
            if (!killedNotice) {
                const line = await noPilotLine;
                if (refresh === refreshes) {
                    title.setNoPilot(line);
                }
            }
            return;
        }
        killedNotice = '';
        try {
            const status = await computeTitleStatus(runtime);
            if (refresh === refreshes) {
                title.setStatus(status);
            }
        } catch (e) {
            console.warn('Failed to compute title status:', e);
        }
    };

    // ── About ──────────────────────────────────────────────────────────
    // The About box is NOT native chrome in the original: title_screen/
    // about.png shows the game's own desc+pict frame (PICT 8527, at
    // screen 635,419 — plainly centred) with the credits scrolling in its
    // text well, the dësc's Graphic in the pane on the right, a red Okay
    // and the two round scroll arrows. That is exactly what OfferPopup
    // renders, so About reuses it instead of the HTML modal it used to
    // open. (The pilot and Preferences dialogs ARE native windows in the
    // original, and keep their HTML stand-ins by the project's standing
    // ruling.)
    // Return presses its Okay and Escape closes a one-button box, as on
    // the original (title_popup_keys.ts); the page keys stay off.
    const aboutControls = new Subject<ControlEvent>();
    const aboutPopup = new OfferPopup(displayAssetData, aboutControls,
        { pageKeys: false });
    aboutPopup.container.name = 'AboutPopup';
    const onAboutKey = titlePopupKeyListener(aboutControls);
    // Centre in UI-LOGICAL pixels, not renderer.width/height: with
    // autoDensity on a 2x display those are DEVICE pixels, and halving
    // them put the About box in the bottom-right corner (Matthew's
    // playtest). Rounded, because a half-pixel origin resamples every
    // glyph in the box through the LINEAR filter (see screenCentre).
    const centreAbout = () => {
        const { width, height } = host.uiSize();
        aboutPopup.container.position.set(
            Math.round(width / 2), Math.round(height / 2));
    };
    host.onDisplayScale(centreAbout);
    /** Shows a box in the About frame, above the title art and only
     * while it is up, with its keys bound. */
    const showInAboutFrame = async (text: string,
        buttons: { accept: string, refuse?: string },
        options: PopupOptions) => {
        titleUiLayer.addChild(aboutPopup.container);
        centreAbout();
        document.addEventListener('keydown', onAboutKey);
        try {
            return await aboutPopup.show(text, buttons, options);
        } finally {
            document.removeEventListener('keydown', onAboutKey);
            titleUiLayer.removeChild(aboutPopup.container);
        }
    };
    /**
     * The credits or the acknowledgements: beside their picture in the
     * desc + pict frame (the stock data's always are); a text without one
     * in the plain description dialog, laid out by the data set's own DITL
     * 3003 when it has one (EV Classic, EV Override).
     */
    const showCredits = async (text: string, pict: string | null) => {
        await showInAboutFrame(fillAboutPlaceholders(text),
            { accept: 'Okay' }, pict ? { pict } : {
                style: 'briefing',
                description: await loadCreditsLayout(displayAssetData,
                    gameData.ids),
            });
    };
    const showAcknowledgements = async () => {
        const thanks = await loadAboutText(displayAssetData, gameData.ids,
            [ACKNOWLEDGEMENTS_DESC_ID]);
        if (!thanks) {
            return;
        }
        await showCredits(thanks.text, thanks.pict);
    };
    const showAbout = async () => {
        const about = await loadAboutText(displayAssetData, gameData.ids);
        await showCredits(about?.text ?? ABOUT_TEXT.join('\n'),
            about?.pict ?? null);
    };
    /**
     * A message the title raises itself (a pilot quarantined by a failed
     * entry), in the same game-drawn frame as About. With `refuse`, a
     * second button, and the first is labelled `accept` (Okay unless
     * given); resolves to which was pressed.
     */
    const showNotice = async (text: string, refuse?: string,
        accept = 'Okay') =>
        await showInAboutFrame(text, { accept, refuse },
            // A Cancel changes nothing, so Escape may press it.
            { departAccepts: accept === 'Cancel' });

    // ── Pilot history / rollback ───────────────────────────────────────
    // The rollback view (title/rollback_screen.ts) is a PIXI panel over
    // the title art, like the About popup. The title has no game
    // controls pipeline, so a keydown adaptor feeds it arrow/page/Escape
    // presses as ControlEvents on its own subject while it is up. Built
    // lazily: it loads every system for its map on first use.
    const rollbackControls = new Subject<ControlEvent>();
    let rollbackScreen: RollbackScreen | undefined;
    // While a fork's name prompt is up over the rollback view, its keys
    // (Escape above all, which would close the view under the prompt)
    // belong to the prompt.
    let forkPromptOpen = false;
    const rollbackKeyActions: Record<string, ControlAction> = {
        ArrowUp: 'up', ArrowDown: 'down', PageUp: 'left', PageDown: 'right',
        Escape: 'depart',
    };
    const onRollbackKey = (event: KeyboardEvent) => {
        const action = rollbackKeyActions[event.key];
        if (!action || forkPromptOpen) {
            return;
        }
        event.preventDefault();
        rollbackControls.next({
            action, state: event.repeat ? 'repeat' : 'start',
        });
    };
    const centreRollback = () => {
        const { width, height } = host.uiSize();
        rollbackScreen?.container.position.set(
            Math.round(Math.max(0, (width - ROLLBACK_PANEL.width) / 2)),
            Math.round(Math.max(0, (height - ROLLBACK_PANEL.height) / 2)));
    };
    host.onDisplayScale(centreRollback);
    /**
     * Forks pilot `id` at `at` (a checkpoint, or 'current') through the
     * name prompt; resolves the status line. Title-only by construction:
     * it is reached from the Open Pilot dialog and the rollback view,
     * which exist only while no game is running.
     */
    const forkWithPrompt = async (id: string, at: number | 'current') => {
        forkPromptOpen = true;
        try {
            return (await runPilotFork(id, at, (defaultName) => {
                const pilot = listPilots().find(p => p.id === id);
                const label = typeof at === 'number'
                    ? loadHistory(pilot?.saveKey ?? '')?.checkpoints[at]?.label
                    : undefined;
                return showForkPilotDialog(defaultName, label === undefined
                    ? `${pilot?.name ?? 'This pilot'}, as it stands now, `
                    + 'with its whole history.'
                    : `${pilot?.name ?? 'This pilot'} at "${label}". The `
                    + 'copy keeps the history up to there; the original '
                    + 'is not changed.');
            })).message;
        } finally {
            forkPromptOpen = false;
        }
    };
    /**
     * Opens the rollback view for a pilot; resolves a status line for the
     * Open Pilot dialog. A rewind installs the chosen checkpoint's save
     * as the pilot's current save (title/pilot_history.ts rewindPilotSave).
     */
    const openRollbackView = async (id: string): Promise<string> => {
        const pilot = listPilots().find(p => p.id === id);
        if (!pilot) {
            return 'That pilot no longer exists.';
        }
        const history = loadHistory(pilot.saveKey);
        if (!history || history.checkpoints.length === 0) {
            return `${pilot.name} has no checkpoints yet (they are recorded `
                + 'on every departure).';
        }
        rollbackScreen ??= new RollbackScreen(displayAssetData, gameData,
            rollbackControls);
        state.apply(s => openRollback(s, id));
        // The last fork's outcome, for the Open Pilot dialog's status line
        // when the view closes without a rewind (its list then shows the
        // new pilot).
        let lastFork = '';
        titleUiLayer.addChild(rollbackScreen.container);
        centreRollback();
        document.addEventListener('keydown', onRollbackKey);
        try {
            const result = await rollbackScreen.show({
                pilotName: pilot.name,
                history,
                onExport: (index) => {
                    const copy = exportCheckpointFile(id, index);
                    if (copy) {
                        downloadText(copy.text, exportFileName(copy.name));
                    }
                },
                onFork: async (index) => {
                    const message = await forkWithPrompt(id, index);
                    lastFork = message || lastFork;
                    return message;
                },
            });
            if (result.action === 'rewind') {
                const label = history.checkpoints[result.index]?.label
                    ?? 'checkpoint';
                if (await rewindPilotSave(pilot.saveKey, result.index)) {
                    // The in-flight change baseline moves with the save.
                    if (getActivePilot()?.id === id) {
                        runtime.saves.loadCheckpointBaseline();
                    }
                    void refreshStatus();
                    return `Rewound ${pilot.name} to "${label}".`;
                }
                return REWIND_NOT_STORED;
            }
            return lastFork;
        } finally {
            document.removeEventListener('keydown', onRollbackKey);
            titleUiLayer.removeChild(rollbackScreen.container);
            state.apply(closeRollback);
        }
    };

    /**
     * Makes pilot `id` the active one, chosen in the Open Pilot dialog
     * (pilot_registry.ts openPilot: with "Open pilots at their last
     * departure" on, the default, that also puts it back at its last
     * departure through the history view's own rewind), takes its key
     * bindings, and redraws the menu's readout.
     *
     * Title-only, before any room is joined: the rewind rewrites only
     * this browser's copy of the pilot, which the next Enter Ship reads
     * like any other save (the room hears of the pilot only through the
     * ship that entry inserts; the last session's ship and escorts left
     * the room with its teardown).
     */
    const openChosenPilot = async (id: string) => {
        const opened = await openPilot(id,
            { atLastDeparture: loadOpenAtDeparture() });
        const departure = opened?.departure;
        if (opened && departure?.rewind) {
            console.info(departure.rewound
                ? `Opened ${opened.pilot.name} at "${departure.label}".`
                : `Could not put ${opened.pilot.name} back at `
                + `"${departure.label}"; opening it as it stands.`);
        }
        if (opened && departure?.rewind && !departure.rewound) {
            await showNotice(`${opened.pilot.name} could not be put back at `
                + `"${departure.label}" and is opened as it stands. `
                + REWIND_NOT_STORED);
        }
        if (departure?.rewound) {
            // The in-flight change baseline moves with the save.
            runtime.saves.loadCheckpointBaseline();
        }
        if (opened) {
            await host.applyControls();
        }
        await refreshStatus();
    };

    let teardownGame: (() => Promise<void>) | undefined;

    // Put the title back on screen (initial boot, and after leaving the
    // game): re-add its container/ticker, re-size to the current window
    // (the game may have resized the renderer), and refresh the status
    // readout from the freshly saved game.
    const showTitle = () => {
        titleUiLayer.addChild(title.container);
        runtime.app.ticker.add(titleTicker);
        lastTitleTick = performance.now();
        onResize();
        title.show();
        // Start (initial boot) or restart (after Esc back from the game)
        // the looping theme. `?mute` (preview panels / harness runs)
        // skips it.
        if (!isMuted()) {
            music.play();
        }
        void refreshStatus();
        // (Once it is on the screen: two frames.)
        if (runtime.engine) {
            requestAnimationFrame(() => requestAnimationFrame(() => {
                if (state.state.kind === 'title') {
                    void runtime.engine?.atTitle(true);
                }
            }));
        }
    };

    /**
     * A brand-new pilot's first entry plays its chär's intro sequence
     * first (intro_sequence.ts): the pictures on black, then the intro
     * text in the About frame. MEASURED: the original plays it at the
     * pilot's first Enter Ship. "Brand new" is a pilot with no save yet —
     * the first save is written once the ship is in the game. `?nointro`
     * (the headless harnesses) leaves it out.
     */
    const playNewPilotIntro = async () => {
        const query = new URLSearchParams(window.location.search);
        if (query.has('nointro') || noPilotLoaded() || loadSave()) {
            return;
        }
        let start;
        try {
            const ids = await gameData.ids;
            const starts = await Promise.all(ids.PlayerStart.map(
                id => gameData.data.PlayerStart.get(id)));
            const profile = getActivePilot()?.profile ?? loadPilotProfile();
            start = chooseChar(starts, query.get('char'), profile?.char);
        } catch (e) {
            console.warn('Failed to load the chär for the intro:', e);
            return;
        }
        if (!start || !hasIntroSequence(start)) {
            return;
        }
        const screen = new IntroScreen(displayAssetData, {
            layer: titleUiLayer,
            uiSize: () => host.uiSize(),
            onDisplayScale: listener => host.onDisplayScale(listener),
            showText: async (text, pict) => {
                await showInAboutFrame(fillAboutPlaceholders(text),
                    { accept: 'Okay' }, { pict });
            },
            events: document,
        });
        window.novaIntro = screen;
        try {
            await playIntroSequence(start, screen);
        } catch (e) {
            console.warn('The intro sequence failed:', e);
        } finally {
            screen.dispose();
            window.novaIntro = undefined;
        }
    };

    /**
     * Enters the game. From the menu, or from the New Pilot dialog once
     * the pilot is made (the dialog state goes with the title; Open Pilot
     * returns to the menu instead). A failed entry shows the title again; one refused because
     * the pilot's save names an uninstalled plug-in's content also
     * quarantines the pilot and tells the player why (title/
     * pilot_quarantine.ts), leaving the menu free to open or create
     * another pilot — or, through the notice's Load Anyway, to fly it
     * without the missing content (`loadAnyway`, #131).
     */
    const enterGame = async (options: PlayerStartOptions = {}) => {
        if (state.state.kind !== 'title') {
            return;
        }
        title.hide();
        // Cut the theme as the game world takes over (it restarts from
        // the top if the player Escapes back to the title).
        music.stop();
        runtime.app.ticker.remove(titleTicker);
        titleUiLayer.removeChild(title.container);
        await playNewPilotIntro();
        let notice: string | undefined;
        try {
            teardownGame = await host.startGame(options);
            // The save validated: a quarantine from an earlier attempt
            // (the plug-in has since been reinstalled) is over.
            releaseActivePilotQuarantine();
        } catch (e) {
            if (isEntryLeft(e)) {
                // Nothing failed: the player would not wait for the server.
                // Kept off the failure path below, which reports an error
                // and judges the pilot, and off the release above: this
                // entry never read the save, so it says nothing about a
                // quarantine either way. (No spec drives this line.)
                showTitle();
                return;
            }
            console.error('Failed to enter game:', e);
            notice = quarantineOnEntryFailure(e);
            showTitle();
            if (isLegalRecordsUnavailableError(e)) {
                // Refused with the save untouched (issue #463): say so,
                // and that trying again is all it takes.
                await withDialog('notice', async () => {
                    await showNotice(LEGAL_RECORDS_UNAVAILABLE_NOTICE);
                    return false;
                });
            } else if (e instanceof LoadAnywayNotRecordedError) {
                // Refused the same way: without the history entry, what a
                // Load Anyway leaves off would be lost for good (#511).
                await withDialog('notice', async () => {
                    await showNotice(LOAD_ANYWAY_NOT_RECORDED_NOTICE);
                    return false;
                });
            }
        }
        if (notice !== undefined) {
            const text = notice;
            // Cancel keeps the quarantine (the default, and what Return,
            // Enter and Escape pick, Matthew 2026-12-22); Load
            // Anyway enters again, flying the save without the missing
            // content, and records that in the pilot's history
            // (Matthew's ruling on #131).
            await withDialog('notice', async () =>
                await showNotice(text, LOAD_ANYWAY_BUTTON, 'Cancel')
                    === 'refuse',
            { loadAnyway: true });
        }
    };

    // Whether the game may be left for the title right now: the state
    // machine's rule, told whether the player's ship is mid-jump in the
    // system it is leaving (the original drops Escape for the whole jump,
    // #344; client_state.ts canExitToTitle) — or has just left it by
    // hyperspace, its ship already gone from the world while the
    // follow-through lets the starfield paint before the transit begins.
    const exitAllowed = (current: ClientState) =>
        canExitToTitle(current, current.kind === 'inSpace'
            && (displayPlayerJumping(current.system.world)
                || playerLeftByHyperspace(current.system.world)));

    // Leaving the game for the title (title/game_exit.ts): Escape while
    // flying, and the end of a game-ending death's hold. One exit at a
    // time: a second Escape while the teardown is still awaiting joins
    // the exit in flight (#343). Re-entry (Enter Ship) then works again.
    const gameExit = makeGameExit({
        exitAllowed: () => exitAllowed(state.state),
        teardown: () => teardownGame,
        clearTeardown: () => { teardownGame = undefined; },
        shipToSave: () => waitForPlayerShip(runtime),
        showTitle,
        playerKillPending,
        cancelPlayerKill,
        pilotName: () => getActivePilot()?.name
            ?? (pilotScenario() === undefined ? loadPilotProfile()?.name : undefined)
            ?? 'Pilot',
        pilotKilled: name => {
            unloadActivePilot();
            killedNotice = killedLine(name);
        },
        shipLost: () => runtime.lostTransfers?.destroyedShipMissing ?? false,
        tellShipLost: () => {
            void withDialog('notice', async () => {
                await showNotice(SHIP_LOST_NOTICE);
                return false;
            });
        },
        escapeOwnedByUi: () => MenuControls.focused !== undefined
            || isTextEntryActive(),
    });
    playerKilled.subscribe(() => { void gameExit.exitKilled(); });
    shipGivenUp.subscribe(() => { void gameExit.exitLost(); });
    document.addEventListener('keydown', event => gameExit.onKeyDown(event));

    /** Runs a title dialog as a state of the machine. */
    const withDialog = async (dialog: TitleDialog,
        body: () => Promise<boolean>,
        entryOptions?: PlayerStartOptions): Promise<void> => {
        title.setEnabled(false);
        state.apply(s => openTitleDialog(s, dialog));
        let entering = false;
        try {
            entering = await body();
        } finally {
            if (!entering) {
                state.apply(closeTitleDialog);
                title.setEnabled(true);
            }
        }
        if (entering) {
            await enterGame(entryOptions);
        }
    };

    // A fresh draw from STR# 128 on every opening, as the original does.
    const newPilotDefaults = async (): Promise<DefaultPilotNames> => {
        let strings: readonly string[] | undefined;
        try {
            strings = (await displayAssetData.data.StringTable
                .get(DEFAULT_NAMES_STRING_TABLE))?.strings;
        } catch {
            strings = undefined;
        }
        return pickDefaultPilotNames(strings);
    };

    // The chär the dialog offers, in menu order, and its default
    // (title/char_choice.ts). A data set whose chär cannot be read
    // offers none: the pilot then starts from the default at entry.
    const newPilotChars = async (): Promise<NewPilotChars> => {
        try {
            const ids = await gameData.ids;
            const starts = await Promise.all(ids.PlayerStart.map(
                id => gameData.data.PlayerStart.get(id)));
            return {
                entries: offeredChars(starts)
                    .map(({ id, name }) => ({ id, name })),
                selected: defaultChar(starts)?.id,
            };
        } catch (e) {
            console.warn('Failed to load the chär for New Pilot:', e);
            return { entries: [], selected: undefined };
        }
    };

    showTitle();
    title.action.subscribe(async (action) => {
        if (!canEnterGame(state.state)) {
            return;
        }
        switch (action) {
            case 'enterShip':
                // With no pilot loaded (none made yet, or after a
                // game-ending death) Enter Ship does nothing, as the
                // original's does (reference "The player's death
                // (death)"): New Pilot or Open Pilot first. Deep links
                // enter without the title (browser.ts autoEnter).
                if (!pilotToFly()) {
                    break;
                }
                await enterGame();
                break;
            case 'newPilot':
                await withDialog('newPilot', async () => {
                    const profile = await showNewPilotDialog(
                        await newPilotDefaults(), await newPilotChars());
                    if (!profile) {
                        return false;
                    }
                    const withShip = {
                        ...profile,
                        shipNumber: 100 + Math.floor(Math.random() * 900),
                    };
                    // Register a NEW pilot file and make it active. Its
                    // save key is fresh AND unoccupied (createPilot skips
                    // any id whose slot already holds a save), so
                    // startGame spawns from the chär chosen in the dialog
                    // (profile.char) without disturbing any other
                    // pilot's save.
                    createPilot(withShip);
                    // Deliberately NOT resetSave(): the new pilot's slot
                    // is empty by construction, so there is nothing of
                    // its own to clear, and a reset here could only ever
                    // delete a save belonging to somebody else — the
                    // legacy `novajs:save` that migration adopts in
                    // place, above all. Only the discovery record needs
                    // clearing, and createPilot has already pointed it at
                    // the new pilot's own key (setActiveSaveKey), so this
                    // clears that empty slot and nobody else's.
                    resetDiscovery();
                    savePilotProfile(withShip);
                    // A fresh pilot has no rebindings: back to defaults.
                    await host.applyControls();
                    // The dialog state goes with the title: the entry
                    // replaces it.
                    state.apply(closeTitleDialog);
                    return true;
                });
                break;
            case 'openPilot':
                await withDialog('openPilot', async () => {
                    const toEntry = (p: PilotRecord,
                        history: PilotHistory | undefined,
                        activeId: string | undefined): PilotEntry => {
                        const isActive = activeId === p.id;
                        const parts: string[] = [];
                        if (p.profile?.nickname) {
                            parts.push(`"${p.profile.nickname}"`);
                        }
                        if (isActive) {
                            parts.push('(current)');
                        }
                        const quarantined = pilotQuarantineNote(p);
                        if (quarantined) {
                            parts.push(quarantined);
                        }
                        const checkpoints = checkpointCount(history);
                        if (checkpoints > 0) {
                            parts.push(`· ${checkpoints} checkpoint`
                                + `${checkpoints === 1 ? '' : 's'}`);
                        }
                        // A copy of this pilot's game that lost a tie when
                        // it moved to IndexedDB (client/pilot_store.ts).
                        const [setAside] = currentPilotStore()
                            ?.contestedBackups(p.saveKey) ?? [];
                        if (setAside) {
                            parts.push('· another copy set aside');
                        }
                        const store = currentPilotStore();
                        return {
                            id: p.id, name: p.name,
                            detail: parts.join(' ') || undefined,
                            ...(setAside ? {
                                restorable: 'the copy set aside on '
                                    + new Date(setAside.at).toLocaleString(),
                            } : {}),
                            ...(store ? { rustCopies: countRustCopies(store, p.saveKey) } : {}),
                        };
                    };
                    // Most recently used first (pilot_registry.ts
                    // pilotRecency): the newest checkpoint's time stands
                    // in for a pilot flown before `lastUsed` existed.
                    const listEntries = () => {
                        const activeId = getActivePilot()?.id;
                        const pilots = listPilots().map(p => ({
                            id: p.id, name: p.name, record: p,
                            history: loadHistory(p.saveKey),
                        }));
                        return sortByRecency(pilots, p => pilotRecency(
                            p.record, newestCheckpointAt(p.history)))
                            .map(p => toEntry(p.record, p.history, activeId));
                    };
                    const copiesOf = async (id: string) => {
                        const store = currentPilotStore();
                        const pilot = listPilots().find(p => p.id === id);
                        return store && pilot ? rustCopies(store, pilot.saveKey) : [];
                    };
                    const actions: PilotDialogActions = {
                        refresh: listEntries,
                        onExport: (id) => {
                            const text = exportPilot(id);
                            if (!text) { return; }
                            const pilot = listPilots().find(p => p.id === id);
                            downloadText(text,
                                exportFileName(pilot?.name ?? 'pilot'));
                        },
                        onImport: async (bytes, fileName) => {
                            // Content sniffing: a NovaJS export is JSON;
                            // anything else is tried as an original EV
                            // Nova pilot.
                            let result: ImportResult;
                            if (looksLikeOriginalPilot(bytes)) {
                                result = importOriginalPilot(bytes, fileName,
                                    await originalPilotContext(runtime));
                            } else {
                                result = importPilot(
                                    new TextDecoder().decode(bytes));
                            }
                            if (!result.ok) {
                                return { ok: false, message: result.reason };
                            }
                            const notes = result.notes?.length
                                ? ` Notes: ${result.notes.join(' ')}` : '';
                            return {
                                ok: true,
                                message: (result.renamed
                                    ? `Imported as "${result.pilot.name}" `
                                    + '(a pilot with that name already '
                                    + 'existed).'
                                    : `Imported "${result.pilot.name}".`)
                                    + notes,
                            };
                        },
                        onDelete: (id) => { deletePilot(id); },
                        // The scenario's own Pilots/ folder (bring-your-own
                        // data): import an original into THIS scenario's
                        // pilots, through onImport; the files are only read.
                        ...(typeof window !== 'undefined' && window.novaBoot?.local ? {
                            scenarioPilots: {
                                folder: `"${window.novaBoot.local.scenarioId}/Pilots"`,
                                list: () => window.novaBoot!.local!.originalPilots(),
                            },
                        } : {}),
                        onRollback: openRollbackView,
                        onFork: id => forkWithPrompt(id, 'current'),
                        rustCopies: async id => (await copiesOf(id)).map(copy => ({ key: copy.key, label: rustCopyLabel(copy) })),
                        onBringBack: async (id, key) => {
                            const found = (await copiesOf(id)).find(c => c.key === key);
                            if (!found) {
                                return { message: 'That copy is no longer there.' };
                            }
                            const { copy, text, at } = found;
                            const result: ImportResult = copy ? bringBackRustCopy(copy)
                                : { ok: false, reason: 'That copy could not be read by this build.' };
                            if (result.ok) {
                                return { message: `Added "${result.pilot.name}" to your pilots.` };
                            }
                            if (text === undefined) {
                                return { message: result.reason };
                            }
                            const name = rustCopyFileName(
                                listPilots().find(p => p.id === id)?.name ?? 'pilot', at);
                            return {
                                message: `${result.reason} You can save the copy as a file, as it is, `
                                    + 'and import that later, or in a newer build.',
                                saveAsFile: () => {
                                    downloadText(text, name);
                                    return `Saved as ${name}.`;
                                },
                            };
                        },
                        onRestore: async id => {
                            const store = currentPilotStore();
                            // Recorded in the pilot's history as where it
                            // stands, so Open keeps it (issue #450).
                            const pilot = store
                                && await restoreSetAsideCopy(id, store);
                            if (!pilot) {
                                return 'That copy is no longer there.';
                            }
                            // The in-flight change baseline moves with the
                            // save, as a rewind's does.
                            if (getActivePilot()?.id === id) {
                                runtime.saves.loadCheckpointBaseline();
                            }
                            return `${pilot.name} now has the copy that was `
                                + 'set aside; the game it had is kept the same way.';
                        },
                    };
                    const chosen =
                        await showOpenPilotDialog(listEntries(), actions);
                    if (!chosen) {
                        void refreshStatus();
                        return false;
                    }
                    await openChosenPilot(chosen);
                    // Opening a pilot does NOT start the game (Matthew
                    // 2026-11-30): it makes the pilot active and the menu
                    // stays up, its readout showing that pilot, as the
                    // original's does. Enter Ship (`e`) flies it.
                    return false;
                });
                break;
            case 'setPrefs':
                void runtime.engine?.atTitle(false);
                await withDialog('setPrefs', async () => {
                    const controlsJson =
                        await gameData.getSettings?.('controls.json');
                    await showPreferencesDialog(
                        (controlsJson as Record<string, unknown>) ?? {},
                        host.displayScale, { perfStats: runtime.perfStats });
                    // Rebindings take effect right away rather than at
                    // the next game entry.
                    await host.applyControls();
                    return false;
                });
                void runtime.engine?.atTitle(true);
                break;
            case 'about':
                await withDialog('about', async () => {
                    await showAbout();
                    return false;
                });
                break;
            case 'acknowledgements':
                await withDialog('about', async () => {
                    await showAcknowledgements();
                    return false;
                });
                break;
            case 'quit':
                // A browser tab cannot quit itself (window.close() is
                // ignored for tabs the script did not open), and anything
                // else -- reloading, blanking the page, dropping the
                // sockets -- destroys the session instead of quitting. So
                // Quit leaves fullscreen, the nearest thing (Matthew,
                // 2026-12-03); windowed it does nothing. The button stays
                // because the original menu has it.
                leaveFullscreen();
                break;
            default:
                break;
        }
    });
}
