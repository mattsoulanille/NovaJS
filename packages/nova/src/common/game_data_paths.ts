export const prefix = "/gameData/";
export const dataPath = prefix + "data";
export const batchPath = dataPath + "/batch";
export const idsPath = prefix + "ids";
// GameDataInterface.controlBitNamespaces, as JSON.
export const controlBitNamespacesPath = prefix + "controlBitNamespaces";
// A system's resource list (common/system_resources.ts), as
// `<systemResourcesPath>/<encoded system id>.json`.
export const systemResourcesPath = prefix + "systemResources";
export const settingsPrefix = "/settings/";
// The served game data's fingerprint and per-file manifest (bring-your-own
// data, docs/byo_data.md; common/game_data_routes.ts DataFingerprintJson),
// as `<dataFingerprintPath>.json`.
export const dataFingerprintPath = prefix + "dataFingerprint";
// The game's tables as the Rust engine loads them (rust_engine/game_tables.ts),
// as `<engineTablesPath>.json`.
export const engineTablesPath = prefix + "engineTables";
// The game data a multiplayer room is pinned to, as
// `<roomDataPath><encoded room name>.json` (404: not pinned yet).
export const roomDataPath = "/roomData/";
// One plug-in of the SERVER's own data, resource by resource, as
// `<serverDataContentsPath><encoded prefix>.json` (null: no such plug-in).
// Outside /gameData/ on purpose: a page on its own folder still asks the
// server, not its local host.
export const serverDataContentsPath = "/serverDataContents/";
