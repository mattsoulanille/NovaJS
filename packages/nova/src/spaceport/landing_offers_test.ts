import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { BITS, SYNTHETIC } from 'novaparse/synthetic/universe';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import {
    abortMission, acceptOffer, LOCATION_BAR, LOCATION_MAIN_SPACEPORT,
    LOCATION_MISSION_COMPUTER, LOCATION_SHIPYARD, LOCATION_TRADING,
    MissionOffer,
} from '../nova_plugin/missions/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import {
    CargoComponent, makeShip, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { JumpRouteComponent } from '../nova_plugin/travel/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { LandedTransaction } from './landed_transaction.js';
import { MenuControls } from './menu_controls.js';
import { MissionBoard } from './mission_board.js';
import {
    landingOffers, offerRollsForSystem, resetOfferRolls,
} from './mission_offers.js';
import { MissionUniverse } from './mission_universe.js';
import { OfferPopup } from './offer_popup.js';
import { presentVenueOffersIn } from './venue_offers.js';

/**
 * ============================================================================
 * A LANDING'S OFFERS ARE ROLLED ONCE (#324)
 * ============================================================================
 *
 * The original, measured (reference "#324 mission BBS after an accept,
 * wave 21" and "#324 wave 22"): an accept withdraws the listings that no
 * longer qualify AT ONCE, wherever it was made, but adds nothing in the
 * system visit — a job, a bar offer and a venue offer that the accept made
 * available are not offered on a reopen, on a venue's FIRST open, or on a
 * second landing in the same system; every location's set is fixed by the
 * touch-down and kept until the next system entry — and an accept that
 * leaves the BBS empty closes it.
 *
 * Coldharbour's BBS (synthetic scenario): the Refuge Run charter and the
 * Retainer, mutually exclusive on b107; the Harbour Tally, which b107
 * leaves alone; and the Charter Post Bag, which needs b107. The bar's
 * Charter Toast and the trade center's Charter Manifest need b107 too.
 */
describe('a landing\'s offers (#324)', () => {
    beforeAll(() => installHeadlessPixi());

    const COLDHARBOUR = SYNTHETIC.planets.coldharbour;
    const CHARTER = SYNTHETIC.missions.refugeCharter;
    const RETAINER = SYNTHETIC.missions.charterRetainer;
    const TALLY = SYNTHETIC.missions.harbourTally;
    const POST_BAG = SYNTHETIC.missions.charterPostBag;
    const TOAST = SYNTHETIC.missions.charterToast;
    const MANIFEST = SYNTHETIC.missions.charterManifest;

    afterEach(() => {
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: { Sound: { get: async () => undefined } },
        } as unknown as DisplayAssetDataInterface;
    }

    async function setup() {
        resetOfferRolls();
        const gameData = await getSyntheticGameData();
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        const shipData = await gameData.data.Ship.get(SYNTHETIC.ships.skiff);
        const hull = makeShip(shipData);
        hull.components.set(CreditsComponent, { credits: 20_000 });
        hull.components.set(CargoComponent, new Map());
        hull.components.set(MissionsComponent, new Map());
        hull.components.set(GameDateComponent,
            { day: 1, month: 1, year: 1177 });
        hull.components.set(ControlBitsComponent, new Set<number>());
        hull.components.set(LegalRecordsComponent,
            new Map([[SYNTHETIC.govts.compact, 0]]));
        hull.components.set(OutfitsStateComponent, new Map());
        hull.components.set(JumpRouteComponent, { route: [] });
        return { gameData, universe, hull };
    }
    type Setup = Awaited<ReturnType<typeof setup>>;

    /**
     * A landing at Coldharbour over `hull`, as the Spaceport makes it: the
     * transaction, then the touch-down's offer roll.
     */
    async function land(env: Setup, hull: Entity = env.hull) {
        const transaction = await LandedTransaction.open(hull, env.gameData,
            env.universe, COLDHARBOUR);
        transaction.rollOfferSets();
        return transaction;
    }

    /** A jump out and back: a new system visit (client/system_entry.ts). */
    function enterSystem() {
        resetOfferRolls();
    }

    async function openBoard(env: Setup, transaction: LandedTransaction,
        controls = new Subject<ControlEvent>(),
        openStarmap?: ConstructorParameters<typeof MissionBoard>[8]) {
        const board = new MissionBoard(displayAssets(), env.gameData,
            controls, env.universe, COLDHARBOUR,
            LOCATION_MISSION_COMPUTER, 'nova:8505', 'Mission BBS',
            openStarmap);
        board.transaction = transaction;
        const closed = board.show(transaction.ship);
        for (let i = 0; i < 200 && !board.container.visible; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(board.container.visible).withContext('board open').toBeTrue();
        return { board, closed };
    }

    interface BoardInternals {
        rows: { kind: string, offer?: MissionOffer, label?: string }[];
        selectedIndex: number;
        accept(): void;
    }

    function listed(board: MissionBoard): string[] {
        return (board as unknown as BoardInternals).rows
            .filter(row => row.kind === 'offer')
            .map(row => row.offer!.data.id);
    }

    function acceptListing(board: MissionBoard, missionId: string) {
        const internals = board as unknown as BoardInternals;
        const index = internals.rows.findIndex(
            row => row.offer?.data.id === missionId);
        expect(index).withContext(`${missionId} listed`)
            .toBeGreaterThanOrEqual(0);
        internals.selectedIndex = index;
        internals.accept();
    }

    function ids(offers: MissionOffer[]): string[] {
        return offers.map(offer => offer.data.id);
    }

    /** Takes `missionId` through the session, as a bar or popup accept would. */
    function acceptElsewhere(transaction: LandedTransaction, missionId: string) {
        const offer = landingOffers(transaction.offerSets, transaction.session,
            transaction.universe, LOCATION_MISSION_COMPUTER)
            .find(candidate => candidate.data.id === missionId);
        expect(offer).withContext(`${missionId} on offer`).toBeDefined();
        expect(acceptOffer(transaction.session.machinery, offer!,
            transaction.session.outfits).accepted).toBeTrue();
    }

    // ── The BBS ─────────────────────────────────────────────────────────

    it('labels its Accept button "Accept" whatever the mïsn\'s '
        + 'AcceptButton (reference "Offer buttons fit their labels", B1)',
        async () => {
            const env = await setup();
            const transaction = await land(env);
            const { board, closed } = await openBoard(env, transaction);
            const internals = board as unknown as BoardInternals & {
                buttons: { accept: { label: string } },
                refreshDescription(): void,
            };
            const index = internals.rows.findIndex(
                row => row.offer?.data.id === CHARTER);
            const data = internals.rows[index].offer!.data as
                { acceptButton: string };
            const authored = data.acceptButton;
            data.acceptButton = 'Go after them';
            try {
                internals.selectedIndex = index;
                internals.refreshDescription();
                expect(internals.buttons.accept.label).toBe('Accept');
            } finally {
                data.acceptButton = authored;
            }
            board.dismiss();
            await closed;
        });

    it('withdraws a disqualified listing at once and keeps the board open '
        + 'on the rest, but lists nothing the accept made available',
        async () => {
            const env = await setup();
            const transaction = await land(env);
            const { board, closed } = await openBoard(env, transaction);
            expect(listed(board)).toEqual([CHARTER, RETAINER, TALLY]);

            acceptListing(board, CHARTER);
            expect(transaction.state.bits.has(BITS.charterSigned)).toBeTrue();
            // The Retainer is gone at once; the Post Bag (b107) is not
            // added, though it qualifies now.
            expect(listed(board)).toEqual([TALLY]);
            expect(board.container.visible).withContext('still open')
                .toBeTrue();
            board.dismiss();
            await closed;

            // Reopened in the same landing: the same, frozen list.
            const again = await openBoard(env, transaction);
            expect(listed(again.board)).toEqual([TALLY]);
            again.board.dismiss();
            await again.closed;
        });

    /** Every caption under `container`, depth first. */
    function texts(container: PIXI.Container): string[] {
        return container.children.flatMap(child => child instanceof PIXI.Text
            ? [child.text]
            : child instanceof PIXI.Container ? texts(child) : []);
    }

    async function settle() {
        for (let i = 0; i < 10; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    it('puts the briefing of an accept that leaves the board open up as a '
        + 'popup over it, and keeps the description pane on the listings\' '
        + 'own text (Charter Flight, Matthew 2026-11-28)', async () => {
            const env = await setup();
            const transaction = await land(env);
            const { board, closed } = await openBoard(env, transaction);
            const internals = board as unknown as BoardInternals & {
                text: { title: PIXI.Text, description: PIXI.Text },
                popup: {
                    container: PIXI.Container, choice: Subject<'accept'>,
                },
                controls: MenuControls,
            };
            // The charter's briefing: "Carry the Compact's post to Halden
            // Refuge and come back."; the Tally is still listed after it.
            acceptListing(board, CHARTER);
            expect(board.container.visible).withContext('still open')
                .toBeTrue();
            const tally = env.universe.getMission(TALLY)!;
            expect(internals.text.title.text).toBe(tally.name);
            expect(internals.text.description.text).toBe(tally.offerText);
            expect(internals.text.description.text)
                .not.toContain('Halden Refuge');

            await settle();
            expect(internals.popup.container.visible).withContext('popup up')
                .toBeTrue();
            expect(internals.popup.container.parent).toBe(board.container);
            expect(texts(internals.popup.container).join(' '))
                .toContain('Halden Refuge');
            // The board's keys are held under it (Return must not Leave).
            expect(MenuControls.focused).not.toBe(internals.controls);

            // Okay: the board again, with its keys.
            internals.popup.choice.next('accept');
            await settle();
            expect(internals.popup.container.visible)
                .withContext('popup down').toBeFalse();
            expect(MenuControls.focused).toBe(internals.controls);
            expect(internals.text.description.text).toBe(tally.offerText);
            board.dismiss();
            await closed;
        });

    it('opens no map with `m` while an accept\'s briefing popup holds the '
        + 'board\'s keys, and opens it once the popup is answered '
        + '(reference "Mission list -> map (missionmap)")', async () => {
            const env = await setup();
            const transaction = await land(env);
            const controls = new Subject<ControlEvent>();
            let maps = 0;
            const { board, closed } = await openBoard(env, transaction,
                controls, async () => { maps++; });
            const internals = board as unknown as {
                popup: { container: PIXI.Container, choice: Subject<'accept'> },
            };
            const pressM = () => controls.next({ action: 'map', state: 'start' });
            acceptListing(board, CHARTER);
            await settle();
            expect(internals.popup.container.visible).withContext('popup up')
                .toBeTrue();
            pressM();
            // Called directly too: the guard is the board's, not only the
            // focus stack's.
            await (board as unknown as { openMap(): Promise<void> }).openMap();
            await settle();
            expect(maps).withContext('no map over the popup').toBe(0);
            internals.popup.choice.next('accept');
            await settle();
            pressM();
            await settle();
            expect(maps).withContext('the board\'s m again').toBe(1);
            board.dismiss();
            await closed;
        });

    it('ends the popup with the board when the board is closed under it',
        async () => {
            const env = await setup();
            const transaction = await land(env);
            const { board, closed } = await openBoard(env, transaction);
            const internals = board as unknown as {
                popup: OfferPopup, controls: MenuControls,
            };
            acceptListing(board, CHARTER);
            await settle();
            expect(internals.popup.container.visible).toBeTrue();
            board.dismiss();
            await closed;
            await settle();
            expect(internals.popup.container.visible).toBeFalse();
            expect(MenuControls.focused).not.toBe(internals.controls);
        });

    it('lists the job an accept made available only after the next system '
        + 'entry, not on a re-landing in the same system', async () => {
            const env = await setup();
            const first = await land(env);
            const { board, closed } = await openBoard(env, first);
            acceptListing(board, CHARTER);
            board.dismiss();
            await closed;

            // Landed again in the same visit (a new day): nothing added.
            const again = await land(env, first.commit());
            const relanded = await openBoard(env, again);
            expect(listed(relanded.board)).toEqual([TALLY]);
            relanded.board.dismiss();
            await relanded.closed;

            enterSystem();
            const second = await land(env, again.commit());
            const next = await openBoard(env, second);
            // The charter is active and its twin still disqualified.
            expect(listed(next.board)).toEqual([TALLY, POST_BAG]);
            next.board.dismiss();
            await next.closed;
        });

    it('closes the board when an accept leaves nothing listed, and hands '
        + 'the briefing on', async () => {
            const env = await setup();
            const transaction = await land(env);
            const { board, closed } = await openBoard(env, transaction);
            acceptListing(board, TALLY);
            // Two listings left: open.
            expect(board.container.visible).toBeTrue();
            expect(board.takeClosingBriefing()).toEqual([]);

            // The charter withdraws the Retainer: nothing is left.
            acceptListing(board, CHARTER);
            await closed;
            expect(board.container.visible).withContext('closed').toBeFalse();
            // The visit was released like a Leave: on the hull.
            const missions = transaction.ship.components.get(MissionsComponent)!;
            expect(missions.has(CHARTER)).toBeTrue();
            expect(missions.has(TALLY)).toBeTrue();
            expect(board.takeClosingBriefing()[0]?.text)
                .toContain('Halden Refuge');
            expect(board.takeClosingBriefing()).withContext('handed on once')
                .toEqual([]);

            // Reopened: the empty board's message, the Post Bag not added.
            const again = await openBoard(env, transaction);
            expect(listed(again.board)).toEqual([]);
            expect((again.board as unknown as BoardInternals).rows[0]?.kind)
                .toBe('header');
            again.board.dismiss();
            await again.closed;
        });

    it('withdraws a listing on reopening when an accept elsewhere in the '
        + 'landing disqualified it', async () => {
            const env = await setup();
            const transaction = await land(env);
            const { board, closed } = await openBoard(env, transaction);
            expect(listed(board)).toEqual([CHARTER, RETAINER, TALLY]);
            board.dismiss();
            await closed;

            // The bar or a popup takes the Retainer: the charter must not
            // stay takeable at the BBS.
            acceptElsewhere(transaction, RETAINER);
            const again = await openBoard(env, transaction);
            expect(listed(again.board)).toEqual([TALLY]);
            again.board.dismiss();
            await again.closed;
        });

    // ── The bar and the venues ──────────────────────────────────────────

    it('adds no bar offer after an accept until the next system entry',
        async () => {
            const env = await setup();
            const first = await land(env);
            const bar = (landing: LandedTransaction) => ids(landingOffers(
                landing.offerSets, landing.session, env.universe,
                LOCATION_BAR, landing.offerRolls));
            expect(bar(first)).not.toContain(TOAST);
            acceptElsewhere(first, CHARTER);
            expect(bar(first)).withContext('same landing').not.toContain(TOAST);

            const again = await land(env, first.commit());
            expect(bar(again)).withContext('re-landed in the system')
                .not.toContain(TOAST);

            enterSystem();
            const second = await land(env, again.commit());
            expect(bar(second)).toContain(TOAST);
        });

    it('puts no trade-center offer to the player after an accept until the '
        + 'next system entry, even at the venue\'s first open', async () => {
            const env = await setup();
            const shown: string[] = [];
            const popup = {
                show: async (text: string) => {
                    shown.push(text);
                    return 'refuse';
                },
            } as unknown as OfferPopup;
            const first = await land(env);
            // The trade center is first opened AFTER the accept: its set
            // was fixed by the touch-down (reference "#324 wave 22",
            // finding 3, measured at the shipyard and the outfitter).
            acceptElsewhere(first, CHARTER);
            await presentVenueOffersIn(first, popup, LOCATION_TRADING);
            expect(shown).withContext('first open').toEqual([]);
            await presentVenueOffersIn(first, popup, LOCATION_TRADING);
            expect(shown).withContext('walked in again').toEqual([]);

            const again = await land(env, first.commit());
            await presentVenueOffersIn(again, popup, LOCATION_TRADING);
            expect(shown).withContext('re-landed in the system').toEqual([]);

            enterSystem();
            const second = await land(env, again.commit());
            await presentVenueOffersIn(second, popup, LOCATION_TRADING);
            expect(shown.length).toBe(1);
            expect(shown[0]).toContain('manifest');
            expect(ids(landingOffers(second.offerSets, second.session,
                env.universe, LOCATION_TRADING))).toEqual([MANIFEST]);
        });

    // ── A mission that ENDS brings its offers at the next touch-down ────

    type Mission = Setup['universe']['missions'][number];

    /**
     * Runs `body` with `extra` missions added to the shared universe (and
     * taken out again after).
     */
    async function withMissions(env: Setup, extra: Mission[],
        body: () => Promise<void>) {
        const universe = env.universe as unknown as
            { missions: Mission[]; missionsById: Map<string, Mission> };
        for (const mission of extra) {
            universe.missions.push(mission);
            universe.missionsById.set(mission.id, mission);
        }
        try {
            await body();
        } finally {
            for (const mission of extra) {
                universe.missions.splice(universe.missions.indexOf(mission), 1);
                universe.missionsById.delete(mission.id);
            }
        }
    }

    const FOLLOW_UP = 'nova:999';
    const YARD_JOB = 'nova:998';
    const DECISION = 'nova:997';
    const STAYS = 'nova:996';

    /**
     * The Charter Toast's twins at the main spaceport (FOLLOW_UP, the
     * shape of ARPIA's X5, arpia:1022) and in the shipyard (YARD_JOB, the
     * shape of ARPIA's "Save Terraform Team", arpia:1071), both waiting on
     * b107; and DECISION, a main-spaceport twin of the Refuge Run charter
     * that sets b107 and AUTO-ABORTS (mïsn Flags 0x0001), the shape of
     * ARPIA's "Adoption" (arpia:1070); STAYS, a BBS twin of the charter
     * that sets b107 and stays active. Neither clears b107 in OnAbort (the
     * charter's own `!b107` would take the offers away again).
     */
    function chainMissions(env: Setup): Mission[] {
        const toast = env.universe.missions.find(m => m.id === TOAST)!;
        const charter = env.universe.missions.find(m => m.id === CHARTER)!;
        return [
            { ...toast, id: FOLLOW_UP, name: 'Charter Welcome',
                availLoc: LOCATION_MAIN_SPACEPORT },
            { ...toast, id: YARD_JOB, name: 'Charter Refit',
                availLoc: LOCATION_SHIPYARD },
            { ...charter, id: DECISION, name: 'Charter Decision',
                availLoc: LOCATION_MAIN_SPACEPORT, onAbort: '',
                flags: { ...charter.flags, autoAbort: true } },
            { ...charter, id: STAYS, name: 'Charter Standing', onAbort: '' },
        ];
    }

    /** Which of the b107 offers the venues of `landing` offer now. */
    function offered(env: Setup, landing: LandedTransaction) {
        const chained = new Set([FOLLOW_UP, TOAST, MANIFEST, YARD_JOB]);
        const at = (location: number) => ids(landingOffers(landing.offerSets,
            landing.session, env.universe, location, landing.offerRolls))
            .filter(id => chained.has(id));
        return {
            spaceport: at(LOCATION_MAIN_SPACEPORT),
            bar: at(LOCATION_BAR),
            trade: at(LOCATION_TRADING),
            shipyard: at(LOCATION_SHIPYARD),
        };
    }

    /** Takes `missionId` from `location`'s offers, as a click would. */
    function acceptAt(transaction: LandedTransaction, location: number,
        missionId: string) {
        const offer = landingOffers(transaction.offerSets, transaction.session,
            transaction.universe, location, transaction.offerRolls)
            .find(candidate => candidate.data.id === missionId);
        expect(offer).withContext(`${missionId} on offer`).toBeDefined();
        expect(acceptOffer(transaction.session.machinery, offer!,
            transaction.session.outfits).accepted).toBeTrue();
    }

    const NOTHING = { spaceport: [], bar: [], trade: [], shipyard: [] };
    const EVERYTHING = {
        spaceport: [FOLLOW_UP], bar: [TOAST], trade: [MANIFEST],
        shipyard: [YARD_JOB],
    };

    it('offers nothing an auto-abort setter opened in the same landing, and '
        + 'all of it at the next touch-down in the visit (ARPIA "Adoption" -> '
        + '"Save Terraform Team", reference "yardoffer" run A)', async () => {
            const env = await setup();
            await withMissions(env, chainMissions(env), async () => {
                const shown: string[] = [];
                const popup = {
                    show: async (text: string) => {
                        shown.push(text);
                        return 'refuse';
                    },
                } as unknown as OfferPopup;
                const first = await land(env);
                acceptAt(first, LOCATION_MAIN_SPACEPORT, DECISION);
                // It auto-aborted: never active, but its bit is set.
                expect(first.state.missions.has(DECISION)).toBeFalse();
                expect(first.state.bits.has(BITS.charterSigned)).toBeTrue();

                // "Drop by the shipyard": nothing there, nor anywhere else,
                // for the rest of this landing.
                await presentVenueOffersIn(first, popup, LOCATION_SHIPYARD);
                expect(shown).withContext('the same landing').toEqual([]);
                expect(offered(env, first)).withContext('the same landing')
                    .toEqual(NOTHING);

                // Take off and land again, no jump: every location has it.
                const again = await land(env, first.commit());
                expect(again.offerSets).withContext('the same visit')
                    .toBe(first.offerSets);
                expect(offered(env, again)).toEqual(EVERYTHING);
                await presentVenueOffersIn(again, popup, LOCATION_SHIPYARD);
                expect(shown.length).toBe(1);
            });
        });

    it('adds nothing on a re-landing after an accept whose mission stays '
        + 'active, the main spaceport included, until it ends (reference '
        + '"yardoffer" run S, "#324 wave 22")', async () => {
            const env = await setup();
            await withMissions(env, chainMissions(env), async () => {
                const first = await land(env);
                acceptElsewhere(first, STAYS);
                expect(first.state.missions.has(STAYS)).toBeTrue();

                const again = await land(env, first.commit());
                expect(offered(env, again)).toEqual(NOTHING);

                // Its Abort ends it: the NEXT touch-down brings the offers.
                const visit = again.savepoint('abort');
                abortMission(again.session.machinery, STAYS, again.outfits);
                again.release(visit);
                expect(offered(env, again)).withContext('the abort\'s landing')
                    .toEqual(NOTHING);
                const third = await land(env, again.commit());
                expect(offered(env, third)).toEqual(EVERYTHING);

                // A new system visit rolls everything afresh, as before.
                enterSystem();
                const next = await land(env, third.commit());
                expect(next.offerSets).not.toBe(third.offerSets);
                expect(offered(env, next)).toEqual(EVERYTHING);
            });
        });

    it('counts a mission that ended between two landings of the visit (an '
        + 'in-flight Abort)', async () => {
            const env = await setup();
            await withMissions(env, chainMissions(env), async () => {
                const first = await land(env);
                acceptElsewhere(first, STAYS);
                const hull = first.commit();
                // Aborted in flight: gone from the hull, no docked event.
                hull.components.get(MissionsComponent)!.delete(STAYS);
                // The spaceport's touch-down: the landing pass, then the roll.
                const again = await LandedTransaction.open(hull, env.gameData,
                    env.universe, COLDHARBOUR);
                await again.processLanding();
                again.rollOfferSets();
                expect(offered(env, again)).toEqual(EVERYTHING);
            });
        });

    it('keeps an offer\'s frozen choices when a re-landing adds others',
        async () => {
            const env = await setup();
            await withMissions(env, chainMissions(env), async () => {
                const first = await land(env);
                const before = first.offerSets.get(LOCATION_MISSION_COMPUTER)!;
                const tally = before.find(offer => offer.data.id === TALLY)!;
                acceptAt(first, LOCATION_MAIN_SPACEPORT, DECISION);
                const again = await land(env, first.commit());
                const after = again.offerSets.get(LOCATION_MISSION_COMPUTER)!;
                expect(after).toBe(before);
                // The Post Bag (b107) is added; the tally is the same offer.
                expect(after.map(offer => offer.data.id)).toContain(POST_BAG);
                expect(after).toContain(tally);
            });
        });

    // ── The frozen sets belong to the system visit ──────────────────────

    it('rolls every location at the touch-down, after the landing pass',
        async () => {
            const env = await setup();
            const transaction = await LandedTransaction.open(env.hull,
                env.gameData, env.universe, COLDHARBOUR);
            expect(transaction.offerSets.size).toBe(0);
            transaction.rollOfferSets();
            expect([...transaction.offerSets.keys()].sort())
                .toEqual([0, 1, 3, 4, 5, 6]);
        });

    it('hands a re-landing in the same visit the same frozen offers, and a '
        + 'new visit new ones', async () => {
            const env = await setup();
            const first = await land(env);
            const board = () => landingOffers(first.offerSets,
                first.session, env.universe, LOCATION_MISSION_COMPUTER,
                first.offerRolls);
            const tally = board().find(offer => offer.data.id === TALLY)!;

            const again = await land(env, first.commit());
            expect(again.offerSets).toBe(first.offerSets);
            expect(again.offerRolls).toBe(first.offerRolls);
            const kept = landingOffers(again.offerSets, again.session,
                env.universe, LOCATION_MISSION_COMPUTER, again.offerRolls)
                .find(offer => offer.data.id === TALLY)!;
            // The same frozen choice (the destination drawn once).
            expect(kept.travelPlanet).toBe(tally.travelPlanet);

            enterSystem();
            const next = await land(env, again.commit());
            expect(next.offerSets).not.toBe(first.offerSets);
            expect(next.offerRolls).not.toBe(first.offerRolls);
        });


    it('keeps the frozen sets across a rollback and a hull swap', async () => {
        const env = await setup();
        const transaction = await land(env);
        const venue = transaction.savepoint('venue');
        const before = landingOffers(transaction.offerSets,
            transaction.session, env.universe, LOCATION_MISSION_COMPUTER);
        expect(ids(before)).toEqual([CHARTER, RETAINER, TALLY]);
        acceptElsewhere(transaction, CHARTER);
        transaction.rollback(venue);
        // The accept is undone; the set rolled under it is not.
        expect(transaction.state.bits.has(BITS.charterSigned)).toBeFalse();
        expect(transaction.offerSets.has(LOCATION_MISSION_COMPUTER))
            .toBeTrue();

        acceptElsewhere(transaction, RETAINER);
        await env.gameData.data.Ship.get(SYNTHETIC.ships.warden);
        transaction.changeShip(SYNTHETIC.ships.warden, 'keep');
        expect(transaction.ship.components.get(ShipComponent)?.id)
            .toBe(SYNTHETIC.ships.warden);
        const after = landingOffers(transaction.offerSets,
            transaction.session, env.universe, LOCATION_MISSION_COMPUTER,
            offerRollsForSystem(SYNTHETIC.systems.thessaly));
        // Not re-rolled: the Post Bag stays out, and the tally is the same
        // frozen offer (its destination was chosen once).
        expect(ids(after)).toEqual([TALLY]);
        expect(after[0].travelPlanet).toBe(before[2].travelPlanet);
    });
});
