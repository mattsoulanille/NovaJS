/**
 * NovaJS Enhancements: the small, deliberate UI departures from the
 * original game, each behind a per-player toggle (Preferences >
 * "NovaJS Enhancements..."). ON is the NovaJS behaviour Matthew chose and
 * the default; OFF restores what the original does. The exceptions are
 * `enhLiveTargetViewOptIn`, OFF by default on Matthew's call (2026-11-29):
 * the target display shows the original's picture unless a player opts
 * in (EnhancementSpec.defaultOn); and `enhDirectInputs` (2026-12-20), OFF by
 * default because it shows the player's IP address to other players.
 *
 * EVERY TOGGLE HERE IS CLIENT-SIDE ONLY, with one ruled exception. A
 * toggle may change what this player sees, or which inputs their UI lets
 * them make, but never how the simulation runs: two peers with different
 * toggles must stay in lock step. A departure that changes a SIM rule
 * (capture odds, submunitions, repair, ...) is a room rule instead, and is
 * listed in docs/novajs_enhancements.md, not here.
 *
 * The exception (Matthew, 2026-11-27): `enhAccurateTurretAim` picks how
 * THIS player's own ship's turrets aim. It reaches the simulation only as
 * synced state on that ship (nova_plugin/player/turret_aim.ts), stamped on
 * the ship at every insertion and sent as a `setTurretAim` input record
 * when it changes (onEnhancementsChanged), so every peer still runs the
 * same simulation. `enhRespawn` (Matthew, 2026-11-30) is the same kind:
 * whether THIS player's own ship respawns, synced on that ship
 * (nova_plugin/player/respawn.ts) and stamped at every insertion.
 *
 * The values persist per pilot beside the original's Game Settings
 * (GameSettingsOverride, saved with the pilot on the Preferences dialog's
 * OK). Only a box the player actually changed is stored: an untouched one
 * follows its default, so a default that later flips reaches every player
 * who never chose (title_dialogs.ts showEnhancementsSheet). The game reads
 * them live through {@link enhancementEnabled}, from a cache the pilot
 * registry clears whenever it is written.
 */

/** The persisted keys, one per enhancement (flat booleans: the pilot
 * registry's settings codec holds only booleans and strings). */
export type EnhancementKey =
    | 'enhMapAutoRoute'
    | 'enhLiveTargetViewOptIn'
    | 'enhShieldArmorTotals'
    | 'enhShopScrollWheel'
    | 'enhTextScrollWheel'
    | 'enhBbsScrollBar'
    | 'enhShopSearch'
    | 'enhMiniMapHiddenNoClicks'
    | 'enhGateMapLanes'
    | 'enhSmoothMapZoom'
    | 'enhShipStorage'
    | 'enhNoBlankShipName'
    | 'enhAccurateTurretAim'
    | 'enhHailDCloses'
    | 'enhYesNoKeys'
    | 'enhMassExpansionCaption'
    | 'enhFixedStarfield'
    | 'enhRespawn'
    | 'enhNovaStyleDialogs'
    | 'enhSmoothFades'
    | 'enhSmoothShipRotation'
    | 'enh3dModels'
    | 'enhDirectInputs'
    | 'enhTouchGestures';

/** One row of the NovaJS Enhancements dialog. */
export interface EnhancementSpec {
    readonly key: EnhancementKey;
    /** The short label beside the checkbox. */
    readonly label: string;
    /** One line: what NovaJS does with the box checked. */
    readonly novajs: string;
    /** One line: what the original does instead (the box unchecked). */
    readonly original: string;
    /** Whether the box starts checked; true unless stated. */
    readonly defaultOn?: boolean;
}

/**
 * Keys an older build stored that no longer mean anything. Until
 * 2026-11-29 the enhancements sheet's OK wrote EVERY box, untouched ones
 * included, so a stored `enhLiveTargetView: true` was usually the old
 * default rather than a choice. When that toggle went default-off it took
 * a new key (`enhLiveTargetViewOptIn`) so those leftovers cannot keep the
 * live view on; the sheet drops the old key on its next OK
 * (pruneRetiredEnhancements).
 */
export const RETIRED_ENHANCEMENT_KEYS: readonly string[] = [
    'enhLiveTargetView',
];

/** Deletes {@link RETIRED_ENHANCEMENT_KEYS} from a stored settings record. */
export function pruneRetiredEnhancements(
    settings: Record<string, unknown>): void {
    for (const key of RETIRED_ENHANCEMENT_KEYS) {
        delete settings[key];
    }
}

/**
 * The enhancements sheet's OK: writes into `settings` only the boxes the
 * player changed (`working` differs from what the sheet `shown` on
 * opening), so only an explicit choice is ever stored; an untouched box
 * keeps whatever the record already held (usually nothing: its default).
 * Also drops the retired keys.
 */
export function commitEnhancementChoices(settings: object,
    shown: Enhancements, working: Enhancements): void {
    const record = settings as Record<string, unknown>;
    for (const { key } of ENHANCEMENTS) {
        if (working[key] !== shown[key]) {
            record[key] = working[key];
        }
    }
    pruneRetiredEnhancements(record);
}

/** Every enhancement, in the dialog's order. */
export const ENHANCEMENTS: readonly EnhancementSpec[] = [
    {
        key: 'enhMapAutoRoute',
        label: 'Map auto-routing',
        novajs: 'One shift-click plots a whole route, through unexplored '
            + 'systems the map draws.',
        original: 'Routes are built pin by pin; a shift-click past the '
            + 'next jump is ignored.',
    },
    {
        // display/status_bar_target.ts targetImageMode. OFF by default
        // (Matthew 2026-11-29: "the original game used pictures for
        // target scan ... we can make the live view an enhancement
        // that's off by default"); a new key so stored leftovers of the
        // old default-on key do not opt anyone in (RETIRED_ENHANCEMENT_KEYS).
        key: 'enhLiveTargetViewOptIn',
        label: 'Live target view',
        novajs: 'The target display shows the target ship as it flies, '
            + 'turning with it.',
        original: 'A fixed picture of the ship class (its target PICT); '
            + 'none for a ship without one.',
        defaultOn: false,
    },
    {
        key: 'enhShieldArmorTotals',
        label: 'Shield and armor totals',
        novajs: 'Player Info shows each total beside its percentage, '
            + 'e.g. "100% (150)".',
        original: 'Only the percentage.',
    },
    {
        key: 'enhShopScrollWheel',
        label: 'Scroll wheel in shops',
        novajs: 'The wheel or a two-finger scroll moves the outfitter, '
            + 'shipyard and hire grids by rows.',
        original: 'The wheel does nothing; use the arrows or the keys.',
    },
    {
        // Also the shops' description panes (scroll_text_pane.ts
        // shopDescriptionPane): clipped either way, scrolling only on.
        key: 'enhTextScrollWheel',
        label: 'Scroll wheel in text',
        novajs: 'The wheel or a two-finger scroll moves a long mission '
            + 'offer or briefing text, or a shop description too long for '
            + 'its pane (which gets a scroll bar).',
        original: 'The wheel does nothing; use the arrows or the keys. A '
            + 'shop description too long for its pane is cut off.',
    },
    {
        // spaceport/list_scroll_bar.ts, bound in mission_board.ts. The
        // original's BBS with more jobs than its twelve rows is not yet
        // measured; off keeps the list NovaJS had (keys only).
        key: 'enhBbsScrollBar',
        label: 'Mission list scroll bar',
        novajs: 'A Mission BBS list too long for its pane gets a scroll '
            + 'bar (drag it, click its track to page) and scrolls under '
            + 'the wheel.',
        original: 'No scroll bar and no wheel: the list follows the '
            + 'selection the arrow keys move.',
    },
    {
        key: 'enhShopSearch',
        label: 'Shop search',
        novajs: 'A search field filters the outfitter and shipyard by '
            + 'name.',
        original: 'No search field.',
    },
    {
        key: 'enhMiniMapHiddenNoClicks',
        label: 'Hidden h-map ignores clicks',
        novajs: 'Once the h minimap has faded, clicks there reach space.',
        original: 'Its hidden area still picks systems for about 8 s '
            + 'after it was shown.',
    },
    {
        // spaceport/gate_map.ts gateMapLaneColor.
        key: 'enhGateMapLanes',
        label: 'Jump lanes on the hypergate map',
        novajs: 'The hypergate map draws the hyperspace lanes in the '
            + 'star map\'s grey.',
        original: 'The lanes are drawn nearly black, all but invisible.',
    },
    {
        // spaceport/system_graph.ts smoothMapControls: the star map and
        // the hypergate map (the h minimap neither zooms nor pans).
        key: 'enhSmoothMapZoom',
        label: 'Smooth map zoom',
        novajs: 'The map zooms smoothly (the wheel and a pinch about the '
            + 'pointer); arrows pan 40 px, kept near the galaxy.',
        original: 'Seven fixed zoom levels; arrows pan 10 map units, '
            + 'with no limit.',
    },
    {
        // Hides the UI only: the stored ships stay stored, and the
        // landed transactions are the same for every peer either way
        // (docs/ship_storage.md).
        key: 'enhShipStorage',
        label: 'Ship storage',
        novajs: 'Shipyards keep your other ships: Your Ships, and '
            + 'Option-click Buy Ship to keep your old one.',
        original: 'No ship storage: you fly one ship and trade it in.',
    },
    {
        // spaceport/ship_name_prompt.ts confirmedShipName: the shipyard's
        // prompt and the capture's rename. Matthew 2026-12-29: "we can just
        // set it to whatever the default name was before they cleared it".
        key: 'enhNoBlankShipName',
        label: 'No blank ship names',
        novajs: 'Clearing a new or captured ship\'s name gives it the name '
            + 'first suggested, e.g. "Shuttle 552".',
        original: 'A cleared name leaves the ship with a blank one.',
    },
    {
        // Sim state on the player's own ship, synced through an input
        // record (nova_plugin/player/turret_aim.ts); NPC turrets always
        // lead the original's way.
        key: 'enhAccurateTurretAim',
        label: 'Accurate turret aim',
        novajs: 'Your ship\'s turrets aim where a moving target will be '
            + 'when the shot reaches it.',
        original: 'Your turrets lead to first order, as the original\'s '
            + 'do, and miss fast crossing targets.',
    },
    {
        // spaceport/hail_dialog.ts: 'depart' (KeyD) closes the channel.
        // Matthew 2026-11-27: Escape leaves browser fullscreen, so the
        // hail window needs a close key that stays in the game.
        key: 'enhHailDCloses',
        label: 'd closes the hail window',
        novajs: 'd closes the hail window, as Esc does; t still demands '
            + 'tribute.',
        original: 'd demands tribute at a planet and does nothing on a '
            + 'ship.',
    },
    {
        // spaceport/menu_controls.ts answerButtons / pressAnswerKey.
        // Matthew 2026-11-28: "`y` and `n` should apply to choice dialog
        // boxes (including when choices are renamed)". In the original's
        // offer a button answers to its caption's first letter, which
        // NovaJS always does too (docs/reference_experiments.md, "Letter
        // keys in a mission offer").
        key: 'enhYesNoKeys',
        label: 'y and n answer dialogs',
        novajs: 'y presses a mission offer\'s accept button and n its '
            + 'refuse button, however they are named; also OK / Cancel on '
            + 'the jettison confirm and a hail price.',
        original: 'A button answers only to the first letter of its '
            + 'name: y and n work on Yes / No, and do nothing once the '
            + 'buttons are renamed.',
    },
    {
        // spaceport/outfitter.ts denialCaption, 'noMassExpansions' (a
        // hull whose shïp Holds is negative). Matthew 2026-11-29: "Let's
        // add the enhancement"; reference "A mass expansion on a
        // negative-Holds hull (idamass)" measured the original's silence.
        key: 'enhMassExpansionCaption',
        label: 'Explain refused mass expansions',
        novajs: 'A mass expansion on a hull that takes none is captioned '
            + '"Can\'t take mass expansions!" beside its greyed Buy.',
        original: 'Buy is greyed with no caption, and nothing says why.',
    },
    {
        // display/starfield_plugin.ts (Starfield `anchored`). Matthew
        // 2026-11-30: "I prefer that stars are consistent across the
        // whole system and don't change as you fly around"; reference
        // "Starfield (starfield)" measured the original's wrapping field.
        key: 'enhFixedStarfield',
        label: 'Fixed starfield',
        novajs: 'Stars are fixed in the system: the same place always '
            + 'shows the same stars, and flying away and back finds them '
            + 'again.',
        original: 'The same few stars wrap around the screen: one that '
            + 'leaves an edge comes back at a random place on the '
            + 'opposite edge.',
    },
    {
        // spaceport/nova_dialog.ts, drawn by alert_confirm.ts: every
        // in-game confirm / notice alert (an AlertConfirmDialog given
        // display assets: the hangar's sell confirm, the jettison
        // confirm). Matthew 2026-12-01, on the mock-ups: "let's use the
        // new nova-style ones everywhere except where the player has to
        // enter a quantity. (and also not on the main menu cases I
        // mentioned earlier)". So the dialogs with a field (the quantity
        // and bet dialogs, Find, the ship name and capture rename
        // prompts) and everything on the title screen stay Mac style
        // whatever this says. The outfitter's sell refusals are the
        // game's popup either way (the original's own look, measured).
        key: 'enhNovaStyleDialogs',
        label: 'Nova-style game dialogs',
        novajs: 'In-game confirmations, such as the hangar\'s sell confirm '
            + 'and Jettison Cargo, use the game\'s own popup frame and red '
            + 'buttons.',
        original: 'They are white Mac OS alerts with the EV Nova icon and '
            + 'Aqua buttons.',
    },
    {
        // display/quantized_fade.ts applyGraphicFade, read by
        // MurkFadeSystem (system_environment_plugin.ts). Matthew
        // 2026-12-03: "Murk looks a bit off ... It's like it's removing
        // color bit depth ... If we find a way to reproduce the effect, we
        // can add a toggle." Reference "Murk and fades (murk)". The murk's
        // reach is the measured one either way.
        key: 'enhSmoothFades',
        label: 'Smooth fades',
        novajs: 'Murk and cloaks fade ships, planets and asteroids '
            + 'smoothly, under a faint haze of the system\'s colour.',
        original: 'Fades step through 32 levels at 16-bit colour, each '
            + 'colour rounded down, so the dark parts of a sprite drop out '
            + 'first; no haze.',
    },
    {
        // display/smooth_rotation.ts, read by SpriteSheetSprite's
        // rotation setter for ship graphics only. Matthew 2026-12-05:
        // "we just rotate the sprite to interpolate, but this looks awful
        // on a ship like the Pegasus ... Can we do a better interpolation
        // method, maybe with some kind of pixel flow estimation". The
        // original snaps to the nearest frame (no interpolation at all).
        key: 'enhSmoothShipRotation',
        label: 'Smooth ship rotation',
        novajs: 'A turning ship shows in-between frames made from its own '
            + 'sprites, about 2.5 degrees apart, each turned the last '
            + 'degree or so, so it turns smoothly without rocking.',
        original: 'A ship shows the nearest of its 36 or 64 headings, '
            + 'stepping 10 or 5.6 degrees at a time.',
    },
    {
        // display/models, docs/model_assets.md. Changes nothing without a
        // plug-in that has models.
        key: 'enh3dModels',
        label: '3D models',
        novajs: 'Ships, shots, planets and stations that an installed plug-in '
            + 'has a 3D model for are drawn from it.',
        original: 'Everything is drawn from its sprites.',
    },
    {
        // Sim state on the player's own ship, stamped by every insertion
        // (nova_plugin/player/respawn.ts; ship/death_plugin.ts
        // PlayerDeathSystem); the death sequence and the trip to the
        // title are client/player_death.ts. Matthew 2026-11-30: "Let's
        // turn player auto-respawn into an option in the settings.
        // Otherwise, it kicks the player back to the main menu with no
        // pilot loaded." Reference "The player's death (death)".
        key: 'enhRespawn',
        label: 'Respawn after death',
        novajs: 'A destroyed ship comes back at the system\'s centre with '
            + 'full shields and armor, keeping everything else.',
        original: 'Destruction ends the game: back to the main menu with '
            + 'no pilot loaded; Open Pilot picks up from the last save.',
    },
    {
        // tap_targeting.ts (the recognizer) and client/game_session.ts
        // (the actions). Matthew 2026-12-20: "realistically, this game
        // only works on ipad-size screens and maybe also foldable phones.
        // Let's add controls for what's missing." Touch only: a mouse
        // click does what it always did. Every gesture sends the keys'
        // own inputs (m, w, Tab, y, b) or a tap's own targeting input.
        key: 'enhTouchGestures',
        label: 'Touch gestures',
        novajs: 'With a finger: tap the radar for the map, the secondary '
            + 'weapon to cycle it, the target display to cycle targets '
            + '(hold it to hail); hold a planet to hail it; tap a disabled '
            + 'ship to board it. The TGT and SEC buttons go.',
        original: 'The original has no touch controls. Off, a tap only '
            + 'targets a ship or flies to a planet to land.',
    },
    {
        // Matthew 2026-12-20 (#420): off by default, because a direct
        // connection shows each player's IP address to the other. Nothing
        // WebRTC is created while it is off, and a connection is made only
        // between two players who both have it on
        // (client/direct_connections.ts). Not a sim rule: the server's log
        // still decides every input (communication/direct_inputs.ts).
        key: 'enhDirectInputs',
        // (The sheet shows the label and the `original` line; `novajs` is
        // the tooltip. So the warning is in both.)
        label: 'Direct connections (shows your IP address)',
        novajs: 'Your controls also go straight to other players who have '
            + 'this on, so you see each other sooner. Those players, and a '
            + 'public STUN service (Cloudflare), can then see your IP address.',
        original: 'Everything goes through the game server alone. With this '
            + 'on, other players who have it on, and a public STUN service '
            + '(Cloudflare), can see your IP address.',
        defaultOn: false,
    },
];

/** Every enhancement's current state. */
export type Enhancements = Record<EnhancementKey, boolean>;

/** A stored settings record, as far as the enhancements read it (the
 * pilot's GameSettingsOverride, or anything hand-edited into one). */
export type StoredEnhancements = Partial<Record<EnhancementKey, unknown>>;

/** What a player who never changed a box gets: each spec's defaultOn
 * (ON, the NovaJS behaviour, unless the spec says otherwise). */
export function defaultEnhancements(): Enhancements {
    const all = {} as Enhancements;
    for (const { key, defaultOn } of ENHANCEMENTS) {
        all[key] = defaultOn ?? true;
    }
    return all;
}

/**
 * The enhancement states a stored settings record describes: each key's
 * stored boolean, or its default when it is absent or not a boolean (a
 * hand-edited or older record).
 */
export function resolveEnhancements(
    settings: StoredEnhancements | undefined): Enhancements {
    const resolved = defaultEnhancements();
    for (const { key } of ENHANCEMENTS) {
        const value = settings?.[key];
        if (typeof value === 'boolean') {
            resolved[key] = value;
        }
    }
    return resolved;
}

/** Where the live values come from: the active pilot's settings. Set by
 * browser.ts (the title owns the registry); unset, every toggle is at
 * its default, which is what the node specs and the worker see. */
let source: () => StoredEnhancements | undefined =
    () => undefined;
let cache: Enhancements | undefined;
/** Session-only overrides from the console / harness (never persisted). */
let overrides: Partial<Enhancements> = {};

/** Who hears that the live values may have changed. */
const listeners = new Set<() => void>();

/**
 * Calls `listener` whenever the live values may have changed (the source
 * repointed, the stored values rewritten, the overrides replaced); the
 * listener reads what it needs and compares. Returns the unsubscribe.
 * For the one toggle the simulation sees (enhAccurateTurretAim), whose
 * change must be sent as an input record.
 */
export function onEnhancementsChanged(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function notify() {
    for (const listener of [...listeners]) {
        try {
            listener();
        } catch (e) {
            console.error('Enhancements listener failed:', e);
        }
    }
}

/** Points the live values at a settings reader (the active pilot's). */
export function setEnhancementsSource(
    read: () => StoredEnhancements | undefined): void {
    source = read;
    cache = undefined;
    notify();
}

/** Drops the cached values so the next read sees the stored ones: called
 * whenever the pilot registry or the legacy settings slot is written. */
export function invalidateEnhancements(): void {
    cache = undefined;
    notify();
}

/**
 * Session-only overrides on top of the stored values, for the browser
 * console and the headless harness (`novaSettings.enhancements = {...}`).
 * Pass `{}` to drop them. Not persisted: the dialog is the only writer of
 * the stored values.
 */
export function overrideEnhancements(next: Partial<Enhancements>): void {
    overrides = { ...next };
    notify();
}

/** Every enhancement's live state (stored values plus overrides). */
export function currentEnhancements(): Enhancements {
    return { ...storedEnhancements(), ...overrides };
}

/** The stored values (no overrides), read once and cached. */
function storedEnhancements(): Enhancements {
    if (!cache) {
        let stored: StoredEnhancements | undefined;
        try {
            stored = source();
        } catch {
            stored = undefined;
        }
        cache = resolveEnhancements(stored);
    }
    return cache;
}

/** Whether one enhancement is on right now. Cheap enough to call per
 * frame, per sprite (Smooth ship rotation does): the stored values are
 * read once and cached, and nothing is allocated. */
export function enhancementEnabled(key: EnhancementKey): boolean {
    return overrides[key] ?? storedEnhancements()[key];
}
