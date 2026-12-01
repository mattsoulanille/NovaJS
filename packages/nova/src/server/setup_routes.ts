import * as express from "express";
import { Express } from "express";
import * as fs from 'fs';
import * as path from 'path';
import { ClientConfig, injectClientConfig } from "../common/client_config.js";
import { getDefaultControlBitNamespaces } from "novadatainterface/control_bit_namespaces";
import {
    BatchRequest, DataFingerprintJson, isValidResourceId, resolveBatch,
} from "../common/game_data_routes.js";

import {
    idsPath, dataPath, batchPath, settingsPrefix, controlBitNamespacesPath,
    systemResourcesPath, dataFingerprintPath,
} from "../common/game_data_paths.js";
import { SystemResourceCache } from "./system_resources.js";
import { GameDataInterface } from "novadatainterface/game_data_interface";
import { NovaDataType } from "novadatainterface/nova_data_interface";
import { isNovaIDNotFoundError } from "novadatainterface/nova_id_not_found_error";

// The batch types and the pure helpers live in common/game_data_routes.ts,
// shared with the browser's bring-your-own-data host (docs/byo_data.md);
// re-exported here for the existing importers.
export {
    isValidResourceId, resolveBatch,
} from "../common/game_data_routes.js";
export type {
    BatchRequest, BatchResponse, BatchResponseEntry,
} from "../common/game_data_routes.js";

/**
 * Serves GameData to the client
 * Maybe consider https://github.com/RioloGiuseppe/byte-serializer in the future?
 */
export function setupRoutes(
    gameData: GameDataInterface,
    app: Express,
    htmlPath: string,
    bundlePath: string,
    bundleMapPath: string,
    simulationWorkerBundlePath: string,
    simulationWorkerBundleMapPath: string,
    settingsDir: string,
    /** Injected into the served index.html; see common/client_config.ts. */
    clientConfig: ClientConfig,
    /** The served data's fingerprint (bring-your-own data, docs/byo_data.md). */
    dataFingerprint?: Promise<DataFingerprintJson>,
    /**
     * More files served as they are, URL path -> file (the boot bundle,
     * the bring-your-own-data worker, the service worker, the web app
     * manifest and its icons: docs/byo_data.md). Revalidated every load.
     */
    staticFiles: { [urlPath: string]: string } = {},
) {
    return new GameDataServer(
        gameData,
        app,
        htmlPath,
        bundlePath,
        bundleMapPath,
        simulationWorkerBundlePath,
        simulationWorkerBundleMapPath,
        settingsDir,
        clientConfig,
        dataFingerprint,
        staticFiles,
    );
}

// This is a helper class used by `setupRoutes`
class GameDataServer {
    private readonly systemResources: SystemResourceCache;

    constructor(
        private readonly gameData: GameDataInterface,
        private readonly app: Express,
        private readonly htmlPath: string,
        private readonly bundlePath: string,
        private readonly bundleMapPath: string,
        private readonly simulationWorkerBundlePath: string,
        private readonly simulationWorkerBundleMapPath: string,
        private readonly settingsDir: string,
        private readonly clientConfig: ClientConfig,
        private readonly dataFingerprint?: Promise<DataFingerprintJson>,
        private readonly staticFiles: { [urlPath: string]: string } = {}) {
        this.systemResources = new SystemResourceCache(gameData);
        this.setupRoutes();
    }

    private setupRoutes() {
        // The order in which these routes are set up matters.
        // Earlier routes take precedence over later ones.
        // NOTE: This can not be converted to RPCs because PIXI.js
        // expects assets to be loaded from URLs.

        // The batch route must be registered before the generic
        // `:name/:item` routes below, or `/data/batch` would be parsed
        // as `name=batch`. It coalesces many per-id metadata fetches
        // into one round trip; the per-resource routes remain for other
        // consumers (PIXI asset loads, node tooling, direct fetches).
        this.app.post(batchPath,
            express.json({ limit: '2mb' }),
            this.batchRequestFulfiller.bind(this));

        this.app.get(path.join(dataPath, ":name/:item.png"), this.requestFulfiller.bind(this));
        this.app.get(path.join(dataPath, ":name/:item.json"), this.requestFulfiller.bind(this));
        this.app.get(path.join(dataPath, ":name/:item.wav"), this.requestFulfiller.bind(this));
        this.app.get(path.join(dataPath, ":name/:item"), this.requestFulfiller.bind(this));
        this.app.get(idsPath + ".json", this.idRequestFulfiller.bind(this));
        this.app.get(path.join(systemResourcesPath, ":system.json"),
            this.systemResourcesFulfiller.bind(this));
        this.app.get(controlBitNamespacesPath + ".json",
            this.controlBitNamespacesFulfiller.bind(this));
        // What a client declares on joinRequest when it plays on this
        // server's files (docs/byo_data.md).
        this.app.get(dataFingerprintPath + ".json", async (_req, res) => {
            try {
                if (!this.dataFingerprint) {
                    res.status(404).send("No data fingerprint");
                    return;
                }
                res.send(await this.dataFingerprint);
            } catch (e) {
                if (!res.headersSent) {
                    res.status(500).send("Failed to get the data fingerprint");
                }
            }
        });

        this.app.use('/preloadData.json', async (_req, res) => {
            // Express 4 does not catch async rejections; see
            // requestFulfiller.
            try {
                res.send(this.gameData.preloadData ? await this.gameData.preloadData : {});
            } catch (e) {
                if (!res.headersSent) {
                    res.status(500).send({ error: 'Failed to get preload data' });
                }
            }
        });

        // Serves every client settings file in the settings directory
        // (controls.json, settings.json, ...).
        this.app.use(settingsPrefix,
            express.static(this.settingsDir));

        //        // This has to be here or else sourcemaps don't work!
        //        const staticPath = path.join(this.appRoot, "build", "static");
        //        this.app.use("/static", express.static(staticPath));

        // no-cache = revalidate every load (a 304 keeps it fast).
        // Without it, browsers cache heuristically for hours and a
        // STALE CLIENT BUILD joins a new server: it desyncs no matter
        // how healthy the netcode is, uploads no dumps, and reads as
        // an unsolvable netcode mystery (the 2026-07-26 session).
        const noCache = (res: express.Response) =>
            res.set('Cache-Control', 'no-cache');

        this.app.use("/browser_bundle.js", (_req: express.Request, res: express.Response) => {
            noCache(res).sendFile(this.bundlePath);
        });

        for (const [urlPath, filePath] of Object.entries(this.staticFiles)) {
            this.app.get(urlPath, (_req: express.Request, res: express.Response) => {
                noCache(res).sendFile(filePath, err => {
                    if (err && !res.headersSent) {
                        res.status(404).end();
                    }
                });
            });
        }

        this.app.use("/browser_bundle.js.map", (_req: express.Request, res: express.Response) => {
            noCache(res).sendFile(this.bundleMapPath);
        });

        this.app.use("/simulation_bridge_browser_worker_bundle.js", (_req: express.Request, res: express.Response) => {
            noCache(res).sendFile(this.simulationWorkerBundlePath);
        });

        this.app.use("/simulation_bridge_browser_worker_bundle.js.map", (_req: express.Request, res: express.Response) => {
            noCache(res).sendFile(this.simulationWorkerBundleMapPath);
        });

        // index.html is read per request (it is tiny) and served with
        // the server's client config injected into its <head>, which is
        // how a runtime server setting reaches the bundle
        // (common/client_config.ts).
        this.app.use("/", (_req: express.Request, res: express.Response) => {
            fs.promises.readFile(this.htmlPath, 'utf8').then(html => {
                noCache(res).type('html')
                    .send(injectClientConfig(html, this.clientConfig));
            }, () => {
                res.status(404).end();
            });
        });
    }

    private async requestFulfiller(req: express.Request, res: express.Response): Promise<void> {
        const name: string = req.params.name;
        const item: string = req.params.item;

        // Reject path-traversal ids before they can reach the filesystem
        // data layer, which joins the id straight into a file path.
        if (!isValidResourceId(item)) {
            res.status(400).send("Invalid id");
            return;
        }

        // Express 4 does not catch async rejections, and an escaped
        // rejection kills the process on modern Node
        // (--unhandled-rejections=throw is the default). Nothing in this
        // handler may throw past the try/catch below.
        try {
            // Object.hasOwn keeps inherited keys such as 'constructor'
            // (reachable straight from the URL path) from passing the
            // check and yielding a non-Gettable value.
            // (Responses are io-ts-encoded JSON; a compact binary encoding
            // such as protobufs is a tracker issue.)
            const dataGettable = Object.hasOwn(this.gameData.data, name)
                ? this.gameData.data[name as NovaDataType] : undefined;

            if (!dataGettable) {
                res.status(404).send("Unknown data type " + name);
                return;
            }

            const data = await dataGettable.get(item);
            // Raw resources (sounds, images) go out as a Buffer, not JSON.
            res.send(data instanceof ArrayBuffer ? Buffer.from(data) : data);
        } catch (e) {
            if (!res.headersSent) {
                if (isNovaIDNotFoundError(e)) {
                    // No data source defines the id: 404, so a client can
                    // tell "does not exist" from a load failure. (It used
                    // to be a 200 carrying a placeholder default object.)
                    res.status(404).send("No " + name + " with id " + item);
                } else {
                    res.status(500).send("Failed to get " + name + "/" + item);
                }
            }
        }
    }

    /**
     * Resolves many (dataType, id) pairs in one request. The body is a
     * BatchRequest ({ [dataType]: id[] }); the response is a
     * BatchResponse ({ [dataType]: { [id]: { data } | { error } } }).
     *
     * A missing id, an unknown data type, or a per-id load failure is
     * reported in that id's entry and never fails the whole batch. Only
     * a malformed request body (not an object) yields a 400.
     */
    private async batchRequestFulfiller(req: express.Request, res: express.Response): Promise<void> {
        const body = req.body as BatchRequest | undefined;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            res.status(400).send({ error: 'Batch request body must be a { dataType: id[] } object' });
            return;
        }
        // A traversal id is malformed input, not a missing resource, so
        // reject the whole request with a 400 (like a malformed body)
        // rather than silently degrading it to a per-id error. Missing
        // but well-formed ids still get their per-id error entry.
        for (const ids of Object.values(body)) {
            if (Array.isArray(ids) && ids.some((id) => !isValidResourceId(id))) {
                res.status(400).send({ error: 'Batch request contains an invalid id' });
                return;
            }
        }
        // Express 4 does not catch async rejections; see requestFulfiller.
        try {
            res.send(await resolveBatch(this.gameData, body));
        } catch (e) {
            if (!res.headersSent) {
                res.status(500).send({ error: 'Failed to resolve batch request' });
            }
        }
    }

    /**
     * The control-bit namespace mapping (see
     * novadatainterface/control_bit_namespaces.ts). A data source without
     * one serves the default (no plug-ins), which the client treats as
     * stock numbering.
     */
    private async controlBitNamespacesFulfiller(_req: express.Request,
        res: express.Response): Promise<void> {
        try {
            res.send(this.gameData.controlBitNamespaces
                ? await this.gameData.controlBitNamespaces
                : getDefaultControlBitNamespaces());
        } catch (e) {
            if (!res.headersSent) {
                res.status(500).send("Failed to get control bit namespaces");
            }
        }
    }

    /**
     * A system's resource list (#370; server/system_resources.ts): the
     * DATA its genesis stages and the ASSETS its display draws, computed
     * on first request and cached. 400 for a malformed id, 404 for an id
     * that names no system.
     */
    private async systemResourcesFulfiller(req: express.Request,
        res: express.Response): Promise<void> {
        const systemId: string = req.params.system;
        if (!isValidResourceId(systemId)) {
            res.status(400).send("Invalid id");
            return;
        }
        // Express 4 does not catch async rejections; see requestFulfiller.
        try {
            if (!await this.systemResources.has(systemId)) {
                res.status(404).send("No System with id " + systemId);
                return;
            }
            res.send(await this.systemResources.get(systemId));
        } catch (e) {
            if (!res.headersSent) {
                res.status(500).send("Failed to get resources of " + systemId);
            }
        }
    }

    private async idRequestFulfiller(_req: express.Request, res: express.Response): Promise<void> {
        // Express 4 does not catch async rejections; see requestFulfiller.
        try {
            res.send(await this.gameData.ids);
        } catch (e) {
            if (!res.headersSent) {
                res.status(500).send("Failed to get ids");
            }
        }
    }
}
