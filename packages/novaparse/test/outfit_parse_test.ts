import "jasmine";
import { OutfResource } from "../src/resource_parsers/outf_resource.js";
import { OutfitParse } from "../src/parsers/outfit_parse.js";
import { NovaDataType } from "novadatainterface/nova_data_interface";
import { STOCK_DATA_MISSING, stockNovaParse } from "./stock_data.js";

function fakeOutf(functions: Array<[string, number | boolean]>): OutfResource {
    return {
        globalID: "nova:128",
        name: "Test Outfit",
        prefix: "nova",
        functions,
        mass: 5,
        cost: 100,
        displayWeight: 1,
        max: 1,
        pictID: 0,
        descID: 0,
        availability: "",
        onPurchase: "",
        onSell: "",
        contribute: 0n,
        require: 0n,
        flags: 0,
        idSpace: {
            PICT: {}, dësc: { 4792: { globalID: "plug:4792", text: "Boom." } },
            wëap: {}, oütf: {}, bööm: { 200: { globalID: "nova:200" } },
        },
    } as unknown as OutfResource;
}

describe("OutfitParse", () => {
    it("gives an outfit with no dësc an empty description and warns",
        async () => {
            // Plug-in outfits routinely omit the dësc (e.g. "missile
            // things" oütf 579). The pane stays blank, as in the original;
            // the parser placeholder used to leak into the outfitter.
            const notFound: string[] = [];
            const outfit = await OutfitParse(fakeOutf([]),
                m => notFound.push(m));
            expect(outfit.desc).toEqual("");
            expect(notFound).toContain(
                "No matching dësc for oütf of id nova:128");
        });

    it("parses the hyperspace dist mod into jumpDistanceMod", async () => {
        const outfit = await OutfitParse(
            fakeOutf([["hyperspace dist mod", -300]]), () => { });
        expect(outfit.physics.jumpDistanceMod).toEqual(-300);
    });

    it("converts speed and acceleration mods with the shïp factors", async () => {
        // Outfit speed (ModType 8) and accel (ModType 7) mods add to the
        // hull's Speed and Accel fields, so they go through the same
        // ShipSpeedConversionFactor (0.45) and ShipAccelerationConversion-
        // Factor (0.18) as shïp Speed/Accel (#316): +100 speed is +45 px/s,
        // +100 accel is +18 px/s^2.
        const outfit = await OutfitParse(fakeOutf([
            ["speed", 100], ["acceleration", 100],
        ]), () => { });
        expect(outfit.physics.speed).toBeCloseTo(45, 12);
        expect(outfit.physics.acceleration).toBeCloseTo(18, 12);
    });

    it("carries the oütf ShortName (the outfitter's caption) verbatim",
        async () => {
            // The raw "\n" stays two characters; the grid splits on it.
            const outfit = await OutfitParse({
                ...fakeOutf([]), outfitterName: "Pirate Th-head\\nBay",
            } as OutfResource, () => { });
            expect(outfit.shortName).toEqual("Pirate Th-head\\nBay");
            const blank = await OutfitParse({
                ...fakeOutf([]), outfitterName: "",
            } as OutfResource, () => { });
            expect(blank.shortName).toEqual("");
        });

    it("parses fast jump into canJumpWithoutSlowing", async () => {
        const outfit = await OutfitParse(
            fakeOutf([["fast jump", true]]), () => { });
        expect(outfit.physics.canJumpWithoutSlowing).toEqual(true);
    });

    it("parses the inertial damper into inertialess", async () => {
        const outfit = await OutfitParse(
            fakeOutf([["inertial damper", true]]), () => { });
        expect(outfit.physics.inertialess).toEqual(true);
    });

    it("parses gravity resistance (ModType 41) into ignoresGravity",
        async () => {
            const outfit = await OutfitParse(
                fakeOutf([["gravity resistance", true]]), () => { });
            expect(outfit.physics.ignoresGravity).toEqual(true);
        });

    it("omits jump properties from outfits without them", async () => {
        const outfit = await OutfitParse(fakeOutf([["shield", 55]]), () => { });
        expect(outfit.physics.jumpDistanceMod).toBeUndefined();
        expect(outfit.physics.canJumpWithoutSlowing).toBeUndefined();
        expect(outfit.physics.shield).toEqual(55);
    });

    it("negates the murk modifier ModVal into murkClear", async () => {
        // A Sensor Boost (nova:203) carries murk modifier -3, which the Bible
        // defines as adding -3 to system murkiness, i.e. clearing 3 murk.
        const outfit = await OutfitParse(
            fakeOutf([["murk modifier", -3]]), () => { });
        expect(outfit.murkClear).toEqual(3);
    });

    it("passes the interference mod ModVal through as a reduction", async () => {
        const outfit = await OutfitParse(
            fakeOutf([["interference mod", 20]]), () => { });
        expect(outfit.interferenceReduction).toEqual(20);
    });

    it("sums murk and interference across mod pairs", async () => {
        const outfit = await OutfitParse(fakeOutf([
            ["murk modifier", -3], ["murk modifier", -2],
            ["interference mod", 20], ["interference mod", 5],
        ]), () => { });
        expect(outfit.murkClear).toEqual(5);
        expect(outfit.interferenceReduction).toEqual(25);
    });

    it("parses IFF into the iff flag", async () => {
        const outfit = await OutfitParse(fakeOutf([["IFF", true]]), () => { });
        expect(outfit.iff).toBe(true);
    });

    it("parses auto refuel and multi-jump", async () => {
        const outfit = await OutfitParse(fakeOutf([
            ["auto refuel", true], ["multi-jump", 10],
        ]), () => { });
        expect(outfit.autoRefuel).toBe(true);
        expect(outfit.multiJump).toEqual(10);
    });

    it("parses the stubbed passive ModTypes into typed fields", async () => {
        const outfit = await OutfitParse(fakeOutf([
            ["density scanner", true], ["map", 3], ["marines", 25],
            ["repair system", true], ["escape pod", true],
            ["auto eject", true], ["clean legal record", -1],
            ["iff scrambler", 5], ["reinforcement inhibitor", -1],
            ["paint", 0x1234], ["bomb", -1], ["nonlethal bomb", 200],
        ]), () => { });
        expect(outfit.densityScanner).toBe(true);
        expect(outfit.map).toEqual(3);
        expect(outfit.marines).toEqual(25);
        expect(outfit.repairSystem).toBe(true);
        expect(outfit.escapePod).toBe(true);
        expect(outfit.autoEject).toBe(true);
        expect(outfit.cleanLegalRecord).toEqual(-1);
        expect(outfit.iffScramblerClass).toEqual(5);
        expect(outfit.reinforcementInhibitorClass).toEqual(-1);
        expect(outfit.paintColor).toEqual(0x1234);
        expect(outfit.bomb).toEqual({ desc: null });
        expect(outfit.nonlethalBomb).toEqual({ explosion: "nova:200" });
    });

    it("resolves a bomb's dësc and bööm in the writer's id space, and warns "
        + "about one the data lacks", async () => {
        const notFound: string[] = [];
        const outfit = await OutfitParse(fakeOutf([["bomb", 4792]]),
            m => notFound.push(m));
        expect(outfit.bomb).toEqual({ desc: "plug:4792" });
        expect(outfit.nonlethalBomb).toBeNull();

        const missing = await OutfitParse(fakeOutf([
            ["bomb", 5000], ["nonlethal bomb", 300],
        ]), m => notFound.push(m));
        expect(missing.bomb).toEqual({ desc: null });
        expect(missing.nonlethalBomb).toEqual({ explosion: null });
        expect(notFound).toContain(
            "Missing dësc id 5000 for bomb oütf nova:128");
        expect(notFound).toContain(
            "Missing bööm id 300 for nonlethal bomb oütf nova:128");
    });

    it("leaves passive fields at their defaults for unrelated outfits", async () => {
        const outfit = await OutfitParse(fakeOutf([["shield", 55]]), () => { });
        expect(outfit.murkClear).toEqual(0);
        expect(outfit.interferenceReduction).toEqual(0);
        expect(outfit.iff).toBe(false);
        expect(outfit.autoRefuel).toBe(false);
        expect(outfit.multiJump).toEqual(0);
        expect(outfit.map).toBeNull();
        expect(outfit.iffScramblerClass).toBeNull();
    });

    it("carries the WRITING plug-in through as writerPrefix", async () => {
        // A plug-in's override of a stock oütf keeps the stock id (and so
        // prefix "nova"), which is why the writer has to travel separately:
        // it is the namespace a bare Oxxx in the resource's own Availability
        // is scoped to. See BaseData.writerPrefix.
        const override = await OutfitParse({
            ...fakeOutf([["shield", 10]]), writerPrefixIfSet: "extra-outfits",
        } as unknown as OutfResource, () => { });
        expect(override.prefix).toEqual("nova");
        expect(override.writerPrefix).toEqual("extra-outfits");

        // A hand-made resource never had one set; it is its own prefix.
        const plain = await OutfitParse(fakeOutf([["shield", 10]]), () => { });
        expect(plain.writerPrefix).toEqual("nova");
    });

    describe("outfitter visibility fields", () => {
        /** fakeOutf with an explicit TechLevel and Flags word. */
        function techOutf(techLevel: number, flags: number): OutfResource {
            return {
                ...fakeOutf([["shield", 10]]), techLevel, flags,
            } as unknown as OutfResource;
        }

        it("carries TechLevel through to the outfit data", async () => {
            const outfit = await OutfitParse(techOutf(7, 0), () => { });
            expect(outfit.techLevel).toEqual(7);
        });

        it("keeps the absurd TechLevels that mark SpecialTech-only items",
            async () => {
                // The Bible's own example of the pattern (~:2772): an item
                // given a huge TechLevel appears only where a stellar names
                // that exact value in a SpecialTech slot.
                const outfit = await OutfitParse(techOutf(15000, 0), () => { });
                expect(outfit.techLevel).toEqual(15000);
            });

        it("carries BuyRandom through as buyRandom", async () => {
            // The oütf's "Available Random" word. Zero is the data's marker
            // for an item that is never put on sale (see the outfitter's
            // neverOnSale); everything else is a percentage NovaJS reads as
            // simply "offered".
            for (const availableRandom of [0, 55, 100]) {
                const outfit = await OutfitParse({
                    ...techOutf(7, 0), availableRandom,
                } as unknown as OutfResource, () => { });
                expect(outfit.buyRandom).toEqual(availableRandom);
            }
        });

        it("decodes the four outfitter visibility flags", async () => {
            const outfit = await OutfitParse(
                techOutf(1, 0x0100 | 0x0800 | 0x1000 | 0x4000), () => { });
            expect(outfit.hideUnlessRequirementsMet).toBe(true);
            expect(outfit.sellAnywhere).toBe(true);
            expect(outfit.excludesEqualDisplayWeight).toBe(true);
            expect(outfit.hideUnlessAvailable).toBe(true);
        });

        it("leaves the visibility flags false when unset", async () => {
            const outfit = await OutfitParse(techOutf(1, 0), () => { });
            expect(outfit.hideUnlessRequirementsMet).toBe(false);
            expect(outfit.sellAnywhere).toBe(false);
            expect(outfit.excludesEqualDisplayWeight).toBe(false);
            expect(outfit.hideUnlessAvailable).toBe(false);
        });

        it("decodes each visibility flag independently", async () => {
            // Guards against a copy-paste mixup between the four bits: each
            // one alone must light up only its own field.
            const only = async (flag: number) =>
                await OutfitParse(techOutf(1, flag), () => { });

            const hideReq = await only(0x0100);
            expect(hideReq.hideUnlessRequirementsMet).toBe(true);
            expect(hideReq.sellAnywhere).toBe(false);
            expect(hideReq.excludesEqualDisplayWeight).toBe(false);
            expect(hideReq.hideUnlessAvailable).toBe(false);

            const sellAnywhere = await only(0x0800);
            expect(sellAnywhere.sellAnywhere).toBe(true);
            expect(sellAnywhere.hideUnlessRequirementsMet).toBe(false);
            expect(sellAnywhere.excludesEqualDisplayWeight).toBe(false);

            const excludes = await only(0x1000);
            expect(excludes.excludesEqualDisplayWeight).toBe(true);
            expect(excludes.sellAnywhere).toBe(false);
            expect(excludes.hideUnlessAvailable).toBe(false);

            const hideUnavail = await only(0x4000);
            expect(hideUnavail.hideUnlessAvailable).toBe(true);
            expect(hideUnavail.excludesEqualDisplayWeight).toBe(false);
            expect(hideUnavail.hideUnlessRequirementsMet).toBe(false);
        });

        it("does not confuse the visibility flags with cantSell (0x0008)",
            async () => {
                const outfit = await OutfitParse(techOutf(1, 0x0008), () => { });
                expect(outfit.cantSell).toBe(true);
                expect(outfit.sellAnywhere).toBe(false);
                expect(outfit.hideUnlessRequirementsMet).toBe(false);
            });

        it("decodes the persistent flag (0x0004)", async () => {
            // "This item stays with you when you trade ships"
            // (EVN Bible ~:1962); read by spaceport/shipyard_rules.ts.
            const outfit = await OutfitParse(techOutf(1, 0x0004), () => { });
            expect(outfit.persistent).toBe(true);
        });

        it("leaves persistent false when unset", async () => {
            const outfit = await OutfitParse(techOutf(1, 0), () => { });
            expect(outfit.persistent).toBe(false);
        });

        it("does not confuse persistent with its neighbouring bits",
            async () => {
                // 0x0004 sits between turret (0x0002) and cantSell
                // (0x0008), the two easiest bits to fat-finger it into.
                const persistent = await OutfitParse(
                    techOutf(1, 0x0004), () => { });
                expect(persistent.persistent).toBe(true);
                expect(persistent.turret).toBe(false);
                expect(persistent.cantSell).toBe(false);
                expect(persistent.fixedGun).toBe(false);

                const turret = await OutfitParse(techOutf(1, 0x0002), () => { });
                expect(turret.turret).toBe(true);
                expect(turret.persistent).toBe(false);

                const cantSell = await OutfitParse(techOutf(1, 0x0008), () => { });
                expect(cantSell.cantSell).toBe(true);
                expect(cantSell.persistent).toBe(false);
            });

        it("decodes persistent alongside the hardpoint flags", async () => {
            // The stock Vell-os beams are exactly this combination: a
            // persistent, unsellable fixed gun (e.g. oütf 221).
            const outfit = await OutfitParse(
                techOutf(1, 0x0001 | 0x0004 | 0x0008), () => { });
            expect(outfit.fixedGun).toBe(true);
            expect(outfit.persistent).toBe(true);
            expect(outfit.cantSell).toBe(true);
            expect(outfit.turret).toBe(false);
        });
    });

    describe("purchase-effect and economy flags (Bible ~:1966-1985)", () => {
        function flagOutf(flags: number): OutfResource {
            return {
                ...fakeOutf([["shield", 10]]), flags,
            } as unknown as OutfResource;
        }

        it("decodes 0x0010 as removeAfterPurchase", async () => {
            // The stock ship-upgrade permits (oütf 314-318) are 0x4110.
            const outfit = await OutfitParse(
                flagOutf(0x0010 | 0x0100 | 0x4000), () => { });
            expect(outfit.removeAfterPurchase).toBe(true);
            expect(outfit.persistentOnShipChange).toBe(false);
            expect(outfit.cantSell).toBe(false);
        });

        it("decodes 0x0020 as persistentOnShipChange, apart from 0x0004",
            async () => {
                const shipChange = await OutfitParse(flagOutf(0x0020), () => { });
                expect(shipChange.persistentOnShipChange).toBe(true);
                expect(shipChange.persistent).toBe(false);
                expect(shipChange.removeAfterPurchase).toBe(false);

                const trade = await OutfitParse(flagOutf(0x0004), () => { });
                expect(trade.persistent).toBe(true);
                expect(trade.persistentOnShipChange).toBe(false);
            });

        it("decodes 0x0200 / 0x0400 as the ship-mass proportional flags",
            async () => {
                // Every stock armour plating (Carbon Fiber, Matrix Steel,
                // Titanium Lattice, Spun Diamond) sets both: 0x0600.
                const both = await OutfitParse(flagOutf(0x0600), () => { });
                expect(both.priceScalesWithShipMass).toBe(true);
                expect(both.massScalesWithShipMass).toBe(true);

                const price = await OutfitParse(flagOutf(0x0200), () => { });
                expect(price.priceScalesWithShipMass).toBe(true);
                expect(price.massScalesWithShipMass).toBe(false);
                expect(price.hideUnlessRequirementsMet).toBe(false);

                const mass = await OutfitParse(flagOutf(0x0400), () => { });
                expect(mass.massScalesWithShipMass).toBe(true);
                expect(mass.priceScalesWithShipMass).toBe(false);
                expect(mass.sellAnywhere).toBe(false);
            });

        it("decodes 0x2000 as showAsRank", async () => {
            const outfit = await OutfitParse(flagOutf(0x2000), () => { });
            expect(outfit.showAsRank).toBe(true);
            expect(outfit.excludesEqualDisplayWeight).toBe(false);
            expect(outfit.hideUnlessAvailable).toBe(false);
        });

        it("leaves them all false when unset", async () => {
            const outfit = await OutfitParse(flagOutf(0), () => { });
            expect(outfit.removeAfterPurchase).toBe(false);
            expect(outfit.persistentOnShipChange).toBe(false);
            expect(outfit.showAsRank).toBe(false);
            expect(outfit.priceScalesWithShipMass).toBe(false);
            expect(outfit.massScalesWithShipMass).toBe(false);
        });
    });

    describe("RequireGovt (Bible ~:2052)", () => {
        function govtOutf(requireBitsApplyTo: number): OutfResource {
            const outf = fakeOutf([["shield", 10]]) as unknown as
                { idSpace: { gövt: { [id: number]: { globalID: string } } } };
            outf.idSpace.gövt = { 128: { globalID: "nova:128" } };
            return { ...outf, requireBitsApplyTo } as unknown as OutfResource;
        }

        it("applies everywhere for -1", async () => {
            const outfit = await OutfitParse(govtOutf(-1), () => { });
            expect(outfit.requireGovt).toBeNull();
            expect(outfit.requireGovtScope).toEqual("all");
        });

        it("applies everywhere for the stock editors' 127 / 0 sentinels",
            async () => {
                // 217 stock outfits carry 127 and 14 carry 0; neither is
                // in any of the Bible's four ranges.
                for (const raw of [127, 0]) {
                    const outfit = await OutfitParse(govtOutf(raw), () => { });
                    expect(outfit.requireGovt).toBeNull();
                    expect(outfit.requireGovtScope).toEqual("all");
                }
            });

        it("resolves the four ranges to the govt and its scope", async () => {
            const cases: [number, string][] = [
                [128, "govtOrAllies"],
                [1128, "independentOrGovt"],
                [2128, "exceptGovt"],
                [3128, "exceptIndependentOrGovt"],
            ];
            for (const [raw, scope] of cases) {
                const outfit = await OutfitParse(govtOutf(raw), () => { });
                expect(outfit.requireGovt).toEqual("nova:128");
                expect(outfit.requireGovtScope).toEqual(scope);
            }
        });

        it("falls back to 'all' when the range names no gövt", async () => {
            // 129 is in range but the fake id space only has gövt 128.
            const outfit = await OutfitParse(govtOutf(129), () => { });
            expect(outfit.requireGovt).toBeNull();
            expect(outfit.requireGovtScope).toEqual("all");
        });

        it("applies everywhere when the resource has no field at all",
            async () => {
                // A fakeOutf without requireBitsApplyTo (undefined).
                const outfit = await OutfitParse(
                    fakeOutf([["shield", 10]]), () => { });
                expect(outfit.requireGovtScope).toEqual("all");
            });
    });

    describe("ScanMask (Bible ~:2027)", () => {
        it("carries the illegal-outfit mask through", async () => {
            const outf = Object.assign(fakeOutf([["shield", 10]]),
                { scanMask: 0xe080 });
            expect((await OutfitParse(outf, () => { })).scanMask)
                .toBe(0xe080);
        });

        it("reads the stock contraband outfits", async () => {
            const np = await stockNovaParse();
            if (!np) {
                pending(STOCK_DATA_MISSING);
                return;
            }
            const outfits = np.data[NovaDataType.Outfit];
            // Illegal Medium Blaster: the Federation's 0x8000.
            expect((await outfits.get("nova:320")).scanMask).toBe(0x8000);
            // EMP Torpedo Tube: three govt classes.
            expect((await outfits.get("nova:175")).scanMask).toBe(0xe080);
            // The Asteroid Scoop is legal everywhere.
            expect((await outfits.get("nova:271")).scanMask).toBe(0);

            let masked = 0;
            for (const id of (await np.ids).Outfit) {
                if ((await outfits.get(id)).scanMask !== 0) {
                    masked++;
                }
            }
            expect(masked).toBe(56);
        });
    });
});
