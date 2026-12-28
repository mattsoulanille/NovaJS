# Display packs: 3D models in place of sprites

A display pack is a folder of replacement art in NovaJS's own formats. Today
it holds one kind: 3D models that are drawn where a ship's or a shot's
sprites would be. The game stays 2D. A model is rendered to a flat picture
from the angle the original sprites were rendered from, and that picture is
drawn exactly where the sprite would be.

```
packages/nova/Nova_Data/
    Nova Files/
    Plug-ins/
    Display Packs/
        <pack>/
            Model/<id>.json        what the model replaces, and how it is held
            ModelFile/<id>.glb     the model: binary glTF 2.0
```

The server reads packs at start-up and prints how many models each has.
Where two packs define the same id, the last pack by name wins.

Players switch models off with "3D models" in Preferences > "NovaJS
Enhancements..." (`enh3dModels`, on by default). Without a pack the toggle
does nothing, and three.js is never downloaded.

## Why a pack cannot change the game

Only `Model` and `ModelFile` are read from a pack
(`server/parsing/display_packs.ts`). The simulation never reads either. Hit
shapes, muzzle positions, sizes and frame counts still come from the sprite
sheet, so peers with and without a pack can share a room. The data
fingerprint that keeps peers on the same data covers Nova files alone; a pack
that could redefine a ship would get round it.

This is the same directory format as the JSON objects in
`packages/nova/objects` (`FilesystemData`, layered over the Nova files by
`GameDataAggregator`), limited to those two types.

## The Model file

```json
{
    "name": "Starbridge",
    "file": "starbridge",
    "replaces": { "spriteSheets": ["nova:1010"], "weapons": [] },
    "scale": 0.9908,
    "elevation": 47,
    "center": [0, 1.2, 0],
    "yaw": 0,
    "bank": 10,
    "exposure": 1,
    "engineMaterials": ["Drive"]
}
```

| Field | Meaning | Default |
|---|---|---|
| `file` | The `ModelFile` id to draw. Required. | |
| `scale` | Pixels per model unit, at the sprite's own size. Required. | |
| `replaces.spriteSheets` | rlëD ids. Every ship and shot whose base image is one of them is drawn with the model, so one entry covers all the variants of a class. | none |
| `replaces.weapons` | wëap ids whose shots it draws. Wins over `spriteSheets`, for weapons that share a sheet. | none |
| `elevation` | The camera's height above the plane of flight, in degrees. 90 looks straight down. | 45 |
| `center` | The point of the model (glTF axes) drawn at the sprite's centre. | origin |
| `yaw` | Degrees about the up axis that bring the nose to +X. | 0 |
| `bank` | Degrees of roll in the banking frames. | 0 |
| `exposure` | Multiplies the light. | 1 |
| `engineMaterials` | Materials that glow only under thrust. They are drawn unlit; the sprite's engine glow layer is drawn over the model and follows the throttle. | none |

A model is +Y up, nose +X, starboard +Z. An animation in the file plays over
the sprite sheet's frame sets, for classes whose sets are an animation.

A plug-in that gives a ship its own sprite sheet keeps its own art: the model
is bound to the sheet it replaces, not to the ship.

## Camera and light

EV Nova's sprites were rendered with an orthographic camera about 45 degrees
above the plane of flight and a strong light from the upper left of the
screen that stays put while the ship turns. `models/model_renderer.ts` does
the same. The fits in `import_models.mjs` come out at a median of 47 degrees.
The light's direction is the EV Nova modelling project's fit to the Leviathan's
sprites (a comparison over eight ships here landed within 13 degrees of it);
its balance with the ambient light was chosen by comparing renders of eight
ships with their sprites.

## Making a pack

```sh
# from packages/nova, after `npm run build`
MODELS=<folder of .glb files> node scripts/import_models.mjs \
    scripts/nova_models.json "Nova_Data/Display Packs/EV Nova models"
```

For each entry in the list it shrinks the GLB (about 20,000 triangles, 512
pixel textures), finds the scale, elevation, centre and bank that lay the model
over the stock sprites, writes both files and prints the overlap with the
sprites' outline (1 is perfect). It takes the nose to be +X; give an entry
`"yaw": 180` if its model flies backwards. Thin ships score low even when they fit
well, so look at a low one before rejecting it:

```sh
PORT=<port> CHROME_PATH=<chrome> SHIPS=nova:133,weapon-nova:134 OUT=<dir> \
    node scripts/models_browser.mjs
```

It draws the sprites above and the model below at the same headings, and
fails if the toggle does not switch between them or the page logs an error.

`scripts/nova_models.json` lists the EV Nova models. Energy shots (railgun
streaks, polaron torpedoes, Wraithii) are left out on purpose: their sprites
are glows, and solid models of them look wrong at that size.

## How it is drawn

- `models/model_library.ts` finds the model for a graphic, loads it when it is
  first seen and caches the pictures (128 MB, least recently used out first).
- `models/model_renderer.ts` is the only file that uses three.js. It is a
  separate bundle, loaded when the first model is needed, and draws in PIXI's
  own WebGL context.
- `models/model_pose.ts` picks the picture: 240 headings for a ship, with the
  last fraction of a degree turned in the plane, and 72 for shots.
- The sprite is drawn while a model loads, if it fails to load, if the browser
  has no WebGL2, or with the toggle off.

Tint, cloaking, murk and the target pane work on the picture as they do on a
sprite. Running lights, weapon flashes and shield layers are still the
sprite's own.

## Not supported

- Shots whose frames are a spin instead of headings (stellar grenades,
  nanites), and asteroids.
- Planets, stations and hypergates.
- Pictures in the shipyard and other landed screens.
- Packs in a player's own game files folder (bring your own data): packs are
  read only from the server's `Nova_Data`.
