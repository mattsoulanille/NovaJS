import { Entity } from "nova_ecs/entity";
import { decodeWireEntity, WireWorldSnapshot } from "nova_ecs/plugins/snapshot_plugin";
import { isNovaIDNotFoundError } from "novadatainterface/nova_id_not_found_error";
import { deriveEntityComponents } from "../core/index.js";
import { World } from "nova_ecs/world";
import { SimulationGameDataInterface } from "../../client/gamedata/simulation_game_data.js";
import { AsteroidComponent, loadAsteroidGameData } from "../combat/index.js";
import { WeaponEntries } from "../combat/index.js";
import { ProjectileDataComponent, SimulationGameDataResource } from "../core/index.js";
import { GovtComponent } from "../core/index.js";
import { stageEncodedComponentsGameData, StagedWeaponIds } from "../core/index.js";
import { loadWithRetries } from "../core/index.js";
import { BeamDataComponent } from "../combat/index.js";
import { BayFighterComponent, OutfitsStateComponent } from "../ship/index.js";
import { PlanetComponent } from "../travel/index.js";
import { ShipComponent } from "../ship/index.js";

/**
 * Loads the transitive closure of game data an entity needs to be
 * simulated *synchronously*: the simulation must never wait for data
 * mid-step, because the tick at which data arrives would vary between
 * runs and peers, breaking determinism and rollback resimulation.
 *
 * A ship's closure includes everything its future spawns need the same
 * tick they are created: its outfits' weapons, those weapons'
 * projectiles/submunition chains and their hurtbox sprite sheets, and
 * bay fighter ship classes (recursively).
 *
 * Entities enter the simulation only after their closure is loaded
 * ("stage, load, then insert"); the insertion tick is an input, so it
 * is allowed to vary.
 */
/**
 * `load()`, or undefined when the id does not exist in the data set.
 *
 * Dangling references are real in installed plug-ins — ships and outfits
 * naming wëaps the plug-in never shipped (seven of them in "Advanced
 * Vell-os Beams", four in "Starbridge Bay"). GameDataAggregator used to
 * resolve those to a placeholder default weapon; it now rejects with
 * NovaIDNotFoundError. A missing OUTFIT, WEAPON or GOVT is skipped here,
 * with a warning: the entity simply does not have it, which is what a
 * reference to nothing amounts to in the original. The entity's own
 * ship / planet / asteroid data is required and still propagates.
 *
 * Deterministic: "does not exist" is a property of the data set, the
 * same on every peer, and Gettable caches the miss so the answer never
 * changes with load timing.
 */
async function loadIfDefined<T>(load: () => Promise<T>,
    label: string): Promise<T | undefined> {
    try {
        return await load();
    } catch (e) {
        if (isNovaIDNotFoundError(e)) {
            console.warn(`Skipping ${label}: ${e.message}`);
            return undefined;
        }
        throw e;
    }
}

export async function loadShipGameData(gameData: SimulationGameDataInterface,
    shipId: string, weaponIds = new Set<string>(),
    seenShips = new Set<string>()): Promise<Set<string>> {
    if (seenShips.has(shipId)) {
        return weaponIds;
    }
    seenShips.add(shipId);

    const ship = await gameData.data.Ship.get(shipId);
    // Every child is requested together, never one awaited before the
    // next is asked for (#368): over a ~100 ms round trip a for-await
    // here cost one round trip per outfit and per weapon. The closure
    // staged is the same; only the order its members land in the cache
    // varies, and nothing reads that order (primeWeaponEntries sorts
    // the weapon ids it is handed).
    await Promise.all([
        loadAnimationGameData(gameData, ship.animation),
        ...Object.keys(ship.outfits).map(async outfitId => {
            const outfit = await loadIfDefined(
                () => gameData.data.Outfit.get(outfitId),
                `outfit ${outfitId} of ship ${shipId}`);
            await Promise.all(Object.keys(outfit?.weapons ?? {}).map(
                weaponId => loadWeaponGameData(gameData, weaponId,
                    weaponIds, seenShips)));
        }),
    ]);
    return weaponIds;
}

export async function loadWeaponGameData(gameData: SimulationGameDataInterface,
    weaponId: string, weaponIds = new Set<string>(),
    seenShips = new Set<string>()): Promise<Set<string>> {
    if (weaponIds.has(weaponId)) {
        return weaponIds;
    }
    weaponIds.add(weaponId);

    const weapon = await loadIfDefined(
        () => gameData.data.Weapon.get(weaponId), `weapon ${weaponId}`);
    if (!weapon) {
        return weaponIds;
    }
    // A weapon's children load together (see loadShipGameData).
    const children: Promise<unknown>[] = [];
    if ('animation' in weapon && weapon.animation) {
        // Projectile hurtboxes are built from the sprite sheet.
        children.push(loadAnimationGameData(gameData, weapon.animation));
    }
    if ('submunitions' in weapon) {
        for (const sub of weapon.submunitions) {
            children.push(loadWeaponGameData(gameData, sub.id, weaponIds,
                seenShips));
        }
    }
    if (weapon.type === 'BayWeaponData') {
        children.push(loadShipGameData(gameData, weapon.shipID, weaponIds,
            seenShips));
    }
    await Promise.all(children);
    return weaponIds;
}

async function loadAnimationGameData(gameData: SimulationGameDataInterface,
    animation: { images: { baseImage: { id: string } } }) {
    // Hull geometry (simulation state) derives from the sprite sheet:
    // retry so a transient fetch failure cannot leave this world's
    // hulls quietly different from everyone else's. A failure that
    // outlives the retries rejects like every other staged load (#60):
    // swallowing it here left the hull to attach at a load-dependent
    // tick via HitboxProvider's per-step getCached retry, on this
    // world alone — the ship un-hittable meanwhile, and its hull is
    // hashed simulation input. Genesis fails construction; insertion
    // staging retries the whole load or resyncs.
    await loadWithRetries(() => gameData.data.SpriteSheet.get(
        animation.images.baseImage.id),
        `sprite sheet ${animation.images.baseImage.id}`, 2);
}

/**
 * Loads everything an entity needs before it is inserted into a
 * simulation world, and primes the world's WeaponEntries so weapons can
 * fire synchronously.
 */
export async function loadEntityGameData(world: World, entity: Entity) {
    const ship = entity.components.get(ShipComponent);
    const planet = entity.components.get(PlanetComponent);
    const asteroid = entity.components.get(AsteroidComponent);
    // A shot in flight (a joiner's baseline holds them) outlives whoever
    // fired it: its own weapon's closure is staged from the shot, since no
    // ship in the room need carry that weapon any more. Without it the
    // joiner's shot ends without its submunitions (#496).
    const shot = entity.components.get(ProjectileDataComponent)
        ?? entity.components.get(BeamDataComponent);
    if (!ship && !planet && !asteroid && !shot) {
        return;
    }
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }

    // The parts below are independent, so they load together (#368).
    const weaponIds = new Set<string>();
    const loads: Promise<unknown>[] = [];
    if (ship) {
        loads.push(loadShipGameData(gameData, ship.id, weaponIds));
    }
    // The ship class's stock loadout is not the entity's loadout: a
    // player ship carries purchased outfits, and their weapons (and
    // the outfit data itself — ammo checks read it from the cache)
    // must stage like everything else. Skipping them left every
    // replaying world's cache cold: weapon state then materialized at
    // a load-timing-dependent tick, differently on every peer — the
    // second real recorded desync.
    const outfits = entity.components.get(OutfitsStateComponent);
    if (outfits) {
        loads.push(loadOutfitWeaponsGameData(gameData, outfits.keys(), weaponIds));
    }
    // A bay fighter's launch outfit (BayFighter.ammoOutfit): its docking
    // reads the outfit's ammoFor from the cache when its carrier no longer
    // holds an entry for it (bay_plugin's refundFighterToBay), so it is
    // staged with the fighter like the carrier's own outfits are.
    // Its bay is staged too: docking reads the bay wëap's MaxAmmo, and takes a
    // miss for a bay without a ceiling, when its carrier has lost the bay
    // since and nobody else in the room mounts it (#497).
    const bayFighter = entity.components.get(BayFighterComponent);
    if (bayFighter) {
        loads.push(loadWeaponGameData(gameData, bayFighter.bayWeaponId,
            weaponIds));
    }
    const ammoOutfit = bayFighter?.ammoOutfit;
    if (ammoOutfit !== undefined) {
        loads.push(loadOutfitWeaponsGameData(gameData, [ammoOutfit],
            weaponIds));
    }
    if (shot) {
        loads.push(loadWeaponGameData(gameData, shot.id, weaponIds));
    }
    if (planet) {
        // An armed stellar's weapon closure (combat/stellar_weapon.ts):
        // WeaponsSystem fires it from the cache mid-step.
        loads.push(gameData.data.Planet.get(planet.id).then(planetData =>
            planetData.weapon
                ? loadWeaponGameData(gameData, planetData.weapon.id,
                    weaponIds)
                : undefined));
    }
    if (asteroid) {
        // Includes the fragment closure, so breakup stays synchronous.
        loads.push(loadAsteroidGameData(gameData, asteroid.id));
    }

    // A ship's government (if any) contributes inherent jamming to the
    // JammingDeriver, which reads it from the cache synchronously. Load it
    // here so the derivation never has to wait mid-simulation.
    const govt = entity.components.get(GovtComponent);
    if (govt) {
        // Undefined in the cache reads as "no inherent jamming".
        loads.push(loadIfDefined(() => gameData.data.Govt.get(govt.id),
            `govt ${govt.id}`));
    }
    await Promise.all(loads);

    await primeWeaponEntries(world, weaponIds);
}

/**
 * Loads outfits (into the cache the derivers read with `getCached`) and
 * the transitive closure of their weapons. An outfit that fails to load
 * is reported and skipped rather than failing the whole staging: an id
 * this game data does not have — which a hostile record can name — is
 * a not-found (loadIfDefined), and any other rejection (a fetch failure
 * on a browser worker) is reported the same way, because the providers
 * then miss it identically on every world, which is deterministic,
 * whereas a rejected staging wedges the archive on that record forever.
 */
async function loadOutfitWeaponsGameData(gameData: SimulationGameDataInterface,
    outfitIds: Iterable<string>, weaponIds: Set<string>) {
    // Every outfit at once, then each one's weapons (#368).
    await Promise.all([...outfitIds].map(async outfitId => {
        let outfit;
        try {
            outfit = await loadIfDefined(
                () => gameData.data.Outfit.get(outfitId), `owned outfit ${outfitId}`);
        } catch (e) {
            console.warn(`Outfit ${outfitId} could not be staged: ${String(e)}`);
            return;
        }
        await Promise.all(Object.keys(outfit?.weapons ?? {}).map(
            weaponId => loadWeaponGameData(gameData, weaponId, weaponIds)));
    }));
}

/**
 * Primes the lazily-constructed weapon entries so the first shot of
 * each weapon does not depend on when its entry finished building.
 * These are also the ids whose closure this world has staged, which is
 * what WeaponEntries.get's dev warning (#279) keys off — so every
 * staging path primes through here, npc_spawn's stageShip included.
 */
export async function primeWeaponEntries(world: World,
    weaponIds: Set<string>) {
    // Record BEFORE priming: the priming get is itself an entry build,
    // and it must see these ids as already staged.
    //
    // SORTED: the closure walks that fill `weaponIds` load concurrently,
    // so the set's insertion order follows load COMPLETION order — a
    // property of this world's cache warmth and the network, not of the
    // data — and nothing downstream may see that order.
    const sorted = [...weaponIds].sort();
    const staged = world.resources.get(StagedWeaponIds);
    if (staged) {
        for (const id of sorted) {
            staged.add(id);
        }
    }
    const weaponEntries = world.resources.get(WeaponEntries);
    if (weaponEntries) {
        await Promise.all(sorted.map(id => weaponEntries.get(id)));
    }
}

/**
 * Stages outfits that enter a ship's loadout IN FLIGHT — an accepted
 * mission's OnAccept Gxxx grants — exactly as loadEntityGameData stages
 * the outfits an inserted entity already carries: the outfit data
 * itself (deriveShipPhysics reads it from the cache), its weapons'
 * closure, and this world's WeaponEntries. Applying the grant drops
 * WeaponsState/ShipPhysics for the providers to rebuild, and a provider
 * that misses the cache retries on a later tick — a different tick on
 * every world whose cache warmed differently, i.e. a desync.
 */
export async function loadOutfitsGameData(world: World,
    outfitIds: Iterable<string>) {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }
    const weaponIds = new Set<string>();
    await loadOutfitWeaponsGameData(gameData, outfitIds, weaponIds);
    await primeWeaponEntries(world, weaponIds);
}

/**
 * Stages a shïp CLASS a ship in flight is about to become — an in-flight
 * set string's `Cxxx` / `Exxx` / `Hxxx` (missions/mission_ship_change.ts) —
 * exactly as loadEntityGameData stages a ship being inserted: the ShipData
 * the change reads with getCached, its sprite sheet (the hull geometry
 * derives from it), its stock loadout's weapon closure, and this world's
 * WeaponEntries. The outfits the change grants are staged by the caller
 * (loadOutfitsGameData), like any other grant.
 *
 * A class the data set does not have is reported and skipped — the change
 * then misses on every world alike — but any other failure (a fetch on a
 * browser worker) rejects, so the insertion-staging retry / resync path
 * handles it rather than this world quietly diverging from the room.
 */
export async function loadShipClassGameData(world: World, shipId: string) {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }
    const weaponIds = new Set<string>();
    try {
        await loadShipGameData(gameData, shipId, weaponIds);
    } catch (e) {
        if (!isNovaIDNotFoundError(e)) {
            throw e;
        }
        console.warn(`Ship class ${shipId} could not be staged: ${e.message}`);
        return;
    }
    await primeWeaponEntries(world, weaponIds);
}

/**
 * Stages weapons by id — their closure (animation sprite sheets,
 * submunitions, and for a bay the fighter it launches: that ship's
 * data, hull sprite sheet and loadout) and this world's WeaponEntries
 * — exactly as loadEntityGameData stages the weapons a ship carries.
 *
 * This is the ONLY correct way to obtain a WeaponEntry for a weapon no
 * staged entity carries. `WeaponEntries.get(id)` alone builds the entry
 * from the wëap alone: a bay entry made that way launches a fighter
 * whose hull sprite sheet was never cached, so HitboxProvider attaches
 * its hull on whatever tick the background load happens to land — a
 * load-timing-dependent, per-world tick, i.e. the desync class staging
 * exists to prevent (#240: a spec doing that passed or failed with the
 * warmth of the shared game-data cache).
 */
export async function loadWeaponsGameData(world: World,
    weaponIds: Iterable<string>) {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }
    const staged = new Set<string>();
    await Promise.all([...weaponIds].map(async weaponId => {
        // Like loadOutfitWeaponsGameData: a weapon the data set lacks is
        // reported and skipped, never a rejection that drops the rest.
        try {
            await loadWeaponGameData(gameData, weaponId, staged);
        } catch (e) {
            console.warn(`Weapon ${weaponId} could not be staged: ${String(e)}`);
        }
    }));
    await primeWeaponEntries(world, staged);
}

/**
 * Stage, load, then complete: loads the transitive closure of game data
 * the entity (and anything it can spawn) needs, then attaches derived
 * components so the entity enters the simulation fully formed.
 */
export async function completeEntity(world: World, entity: Entity) {
    await loadEntityGameData(world, entity);
    deriveEntityComponents(world, entity);
}

/**
 * Loads the game data every entity in a wire snapshot needs, so
 * restoring it (and deriving the omitted components) is synchronous.
 * The game-data REFERENCES the entities carry (core/game_data_ref.ts)
 * are staged first, since decoding an entity resolves them; then each
 * decoded entity's closure, as genesis stages it.
 */
export async function loadWireSnapshotGameData(
    world: World, snapshot: WireWorldSnapshot) {
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        throw new Error('Expected SimulationGameDataResource to exist');
    }
    await stageEncodedComponentsGameData(gameData,
        snapshot.entities.map(entity => entity.components));
    // Decoded in snapshot order; their closures load together (#368).
    const entities = snapshot.entities.map(
        wireEntity => decodeWireEntity(world, wireEntity));
    await Promise.all(entities.map(entity => loadEntityGameData(world, entity)));
}
