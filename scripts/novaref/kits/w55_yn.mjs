/**
 * Wave 55 (2026-12-18), item E (K11): stock mïsn 251 "Head to Sol", the first
 * offer a new pilot gets at Snowmelt, with its two buttons renamed. Its own
 * No / Yes are the default-button case (the same run without this plug-in).
 * Run-only, without the test kit.
 */
export default {
    name: "w55-yn",
    resources: [{ type: "mïsn", id: 251, name: "Head to Sol", clone: "mïsn:251", override: true,
        set: { acceptButton: "Go after them", refuseButton: "Let it go" } }],
};
