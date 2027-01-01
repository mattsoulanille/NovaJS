# 3D model assets: specification

Status: **agreed 2026-12-27.** The tool checks, previews and finishes files
(1.13, 2.1), and the game reads and draws them (2.3 to 2.6). Nothing bakes new
art yet, and the maintainer has still to judge the light by eye (1.9).

A NovaJS plug-in is an ordinary Nova plug-in. It may also hold 3D models. A
model is a better picture of a sprite sheet (`rlëD`) that the data already
has. The game stays 2D: a model is drawn from the angle Nova's sprites were
rendered from, where the sprite would be.

```
Plug-ins/My Ships/
    My Ships.rez                shïp, shän, rlëD, ... as always
    models/1010 Starbridge.glb  the 3D version of rlëD 1010
```

The model can also be inside the `.rez`, as a resource (2.3), so that a plug-in
can still be a single file.

Three things follow from "every model has a sheet":

- The rules of the game never read a model. Hitboxes, muzzles, fold timing
  and blinking come from the Nova resources.
- There is always something to draw: with 3D models switched off, on a slow
  computer, without WebGL2, or while a model loads.
- Ships, shots, asteroids, planets and stations all work the same way.

**Part 1** is for whoever makes models and stands on its own. **Part 2** is
for the tool and the game.

---

# Part 1: making a model

Deliver one binary glTF 2.0 file (`.glb`) per ship, shot or station, at full
quality. **Everything the ship shows goes in that one file**: hull, spinning
parts, engine glow, running lights and weapon glow. Never deliver a separate
file for the lights or the thrusters. The tool in part 2 shrinks the file, fits
it to the sprites and names it after the hull's sprite sheet.

## 1.1 Axes, origin and scale

| | glTF | Blender |
|---|---|---|
| Nose | +X | +X |
| Up | +Y | +Z |
| Starboard | +Z | -Y |

- Put the origin at the centre the ship should turn about.
- Replacing a stock sheet: any scale. The tool finds the scale, the camera
  angle, the centre and the roll by fitting the model to the sprites. It
  measures the hull only, once, and holds the whole file by the result, so the
  glows cannot end up at another scale than the hull.
- New art: set `nova_scale` (1.3). The camera is 45 degrees above the plane
  of flight.

The nose must be +X on shots too. A missile a few pixels long fits its sprite
equally well backwards, so the tool does not guess.

## 1.2 Tags

The game finds parts by **tags**, never by name: names are free, and merging
materials loses them. A tag is a glTF `extras` entry. In Blender it is a
custom property on the object, material or scene, exported with *Include >
Custom Properties* (`export_extras=True`). Every tag starts with `nova_`.

| Tag | On | Values | Section |
|---|---|---|---|
| `nova_layer` | material or object | `thrust`, `lights`, `weapon` | 1.4 |
| `nova_turn` | object | `fixed` | 1.6 |
| `nova_mount` | empty | `gun`, `turret`, `guided`, `beam` | 1.7 |
| `nova_order` | empty | 1 to 4 | 1.7 |
| `nova_scale`, `nova_bank`, `nova_headings` | scene | numbers | 1.3 |
| `nova_elevation` | scene | degrees | 1.8 |
| `nova_distance`, `nova_exposure` | scene | numbers, set by the tool | 1.9, 2.1 |
| `nova_frames` | scene | `headings`, `loop`, `gate`, `static` | 1.8 |

An unknown `nova_` tag or value is an error, so a typing mistake is caught.

## 1.3 Scene tags

Only new art needs these. For a replacement the tool works them out.

| Tag | Meaning | Default |
|---|---|---|
| `nova_scale` | Game pixels per model unit. | required |
| `nova_bank` | How far the banked pose is rolled, in degrees. 0: no banked pose. Stock ships are mostly 8 to 20. | 0 |
| `nova_headings` | Sprites in a full turn. Any whole number works. Recommended: 36, or 64 for a large ship. | 36 |

`nova_bank` is only the angle of the pose. *When* a ship banks is the game's
business: it shows the banked pose once the ship has turned one way for about
half a second, and the level pose when the turn ends. There is nothing in
between, as with sprites.

## 1.4 Layers: engines, running lights, weapon glow

Nova draws a ship as a hull with up to three glows added over it. Each has its
own brightness, which the game sets:

| Layer | Shows | Brightness follows |
|---|---|---|
| (untagged) | the hull, and lights that are always on, such as windows | constant |
| `thrust` | nozzles and exhaust plumes | the throttle and afterburner (and turning, if the `shän` says so) |
| `lights` | running lights | the blink pattern in the `shän` |
| `weapon` | glow while firing, such as the Manticore's arc | firing, then a fade |

- **Tag a material** when the part is always there and only its glow comes and
  goes, such as a nozzle lining. The hull shows it unlit; its emission moves to
  the layer.
- **Tag an object** when the whole thing appears only with the glow, such as a
  plume. It and everything under it are left out of the hull.

A layer shows emission only. Light it with `emissiveFactor`, an emissive
texture and `KHR_materials_emissive_strength`; base colour does not show. The
hull hides whatever is behind it.

All of a layer brightens and fades together. Lights that blink at different
times are left for version 2 (2.9).

Lights on a ship whose `shän` has no light sheet do not blink: they stay on.

**Tag every glow the stock ship has.** The stock glow sprites do not line up
well with the models, so they are not meant to be mixed. The tool stops if the
sprites have a thrust, light or weapon glow and the model has nothing tagged for
it. For engines, model the plume as well as the nozzle: the plume is most of
what the stock glow shows.

**Light that falls on the hull**, such as a muzzle flash or an engine lighting
the tail, belongs in a layer too, never in the hull's untagged textures, where
it would show all the time. Two ways:

- Put it in the emissive texture of a hull material and tag that material
  `weapon` (or `thrust`, `lights`). The paint stays in the hull and only the
  emission comes and goes.
- A material can have one tag. Where two layers light the same plating, add a
  thin shell just above it for the second, tagged as an object.

## 1.5 Animations

The model says what the poses are. The Nova data says when and how fast they
play. The game plays a clip by its name, sets the position in the clip itself,
and ignores the clip's length in seconds.

| Clip | Starts at | Ends at | The game plays it |
|---|---|---|---|
| `loop` | any pose | the first pose that looks the same as the start | round and round |
| `fold` | open | folded | see below |
| `open` | closed | open | gates only (1.8) |

Any other clip is an error. A ship has `loop` or `fold`, not both: Nova allows
one or the other.

**`loop`** is for spinning drums, rings and cargo pods. Stock ships: Leviathan,
Manticore, Cargo Drone, Hyperioid, Aurora Cruiser, Aurora Thunderforge.

- **It is one repeat, not one revolution.** A ring of eight identical pods
  repeats after an eighth of a turn. The `shän` gives the time for one repeat,
  because that is what its sprites cover. A clip of a full revolution would
  spin eight times too fast.
- Several parts may move in one clip, as long as all of them are back at a pose
  that looks the same when it ends.
- Use linear keys and a constant speed.

**`fold`** is for wings and arms. The `shän` decides when it plays:

| Ship | Folded | Open |
|---|---|---|
| Argosy, Pirate Argosy | the rest of the time | while jumping |
| Asteroid Miner | at rest | before it fires. Its guns wait until it is fully open |

**Smoothness.** The original steps through three or six sprites a loop. A model
is drawn at the exact position in the clip on every frame, so it moves smoothly
at the original's speed. The clip needs only enough keys to describe the
motion; its frame rate does not matter.

Animate translation, rotation and scale. Skinning and morph targets are not
supported. Banking, blinking, thrust and firing are not clips. They come from
`nova_bank` and the layers.

## 1.6 Parts that do not turn with the ship

By default the whole model turns. An object tagged `nova_turn` = `fixed`, with
everything under it, keeps facing the same way on the screen while the rest
turns. Model it as it looks when the ship points up the screen.

The object still moves with the ship: only its rotation is held, about its own
origin. Put that origin on the axis the ship turns about unless the part is
meant to circle it.

The Pegasus needs this. Its drives turn and its cargo wheel does not. This
replaces its heading animation.

## 1.7 Mounts

A mount is an empty where shots appear. Its position is the muzzle; point its
+X along the barrel for the reader's sake (the game aims by its own rules).

- `gun`: fixed guns and unguided shots. `turret`: turrets. `guided`: missiles.
  `beam`: beams.
- Up to four of each kind, in the order given by `nova_order`. The game fires
  from them in turn.
- They matter only for new ships, where the tool writes them to the `shän`. A
  replacement keeps the stock muzzles, but tagging them lets the tool warn when
  a gun is far from where its shots will appear.

## 1.8 Shots, asteroids, gates, wormholes, planets

`nova_frames` says what the frames of the sheet are:

| Value | Frames are | Clips | Examples |
|---|---|---|---|
| `headings` (default) | the model at each heading | `loop` or `fold`, or none | ships, most missiles |
| `loop` | one pass of the clip, at one heading | `loop` | wormholes, animated stations, asteroids, stellar grenades, nanites |
| `gate` | the opening, then the working loop | `open` and `loop` | hypergates |
| `static` | one picture | none | planets, plain stations, gates that do not move |

- Model a shot **as it looks in flight**, not as it sits in the magazine. A
  railgun shot is the streak.
- Glowing shots use emissive materials on black. Polaron torpedoes and
  Wraithii look better as sprites unless the model reads as a glow at 10 to 30
  pixels.
- Anything that does not turn has +X towards the top of the screen. One picture
  is not enough to find the camera angle from, so the tool uses 45 degrees
  unless the scene has `nova_elevation` (degrees above the plane). Planets
  need no particular angle.

**Hypergates.** `open` runs from the closed gate to the first working pose.
`loop` is the open gate at work and starts where `open` ends. The game plays
`open` forwards to open the gate and backwards to close it, so do not include
the closing. The stock gate (`rlëD` 2001) has 42 frames: 0 to 36 are the
opening, 0.6 seconds, and 37 to 41 are the loop, 0.08 seconds. The vortex and
the lightning are ordinary emissive objects that the clips move and scale; they
need no layer tag. To switch one on or off, scale it to or from zero with a
step key.

**Wormholes.** The stock swirl (`rlëD` 2300) is 32 frames, looped at the speed
the `spöb` gives. A wormhole is all glow: emissive materials, and blended
transparency at its edge.

A few plug-in stations show their frames in random order, or return to the first
frame between the others. For those the game shows the clip at the matching
sprite's position, without smoothing.

## 1.9 Materials and light

Supported: metallic-roughness materials with base colour, normal, occlusion
and emissive textures; `KHR_materials_emissive_strength`, `_unlit`,
`_specular`, `_ior` and `_clearcoat`; masked and blended transparency.

Not supported: transmission and volume (glass is drawn as ordinary
transparency, so give it a base colour and an alpha that work without them),
anisotropy, and lights or cameras in the file. External files are refused:
embed everything.

Do not bake light or shadow into textures, apart from soft occlusion in
crevices.

**The light.** Every model gets the same light, fixed to the screen, so it does
not turn with the ship. Directions point from the ship to the light: right on
the screen, up out of the plane of flight, down the screen. (These are glTF's
axes for a ship whose nose points right.)

| Light | Direction | Colour (sRGB) | Strength |
|---|---|---|---|
| Key | (-0.57, 0.6, -0.55): upper left, 37 degrees above the plane | `#fffcf9` | 4.55 |
| Fill | (1, 0.6, 0.8) | `#e6eeff` | 0.22 |
| Surroundings | three.js `RoomEnvironment` | | 0.108 |

Both are parallel lights in three.js units, the same as a Blender sun's
strength.

- **Shadows:** the hull casts the key light's shadow on itself. Blended
  materials cast none.
- **Camera:** perspective, so the near end of a ship is drawn larger than the
  far one. The tool finds how far away it stands and how high. Most ships fit
  best at four times the hull's reach (its radius, measured from the centre)
  and about 45 degrees.
- **Exposure:** the three lights are multiplied by `nova_exposure`, one number for
  each hull that is the same at every heading. The tool finds it. What glows by
  itself does not change with it.
- **Film curve:** the result times 0.6, then ACES (Narkowicz's fit), then ordinary 8-bit sRGB. There is no
  HDR output, so emission much above 1 only turns white.
- **Contrast:** then red, green and blue are multiplied by
  `0.73 + 0.52 * smoothstep(0.37, 0.76, Y)` and clamped to 1. `Y` is
  `0.2126 R + 0.7152 G + 0.0722 B` of the sRGB values, from 0 to 1.
- **Glows** (1.4) are separate pictures: no key, fill, surroundings, exposure or
  contrast.

The light is a fit to the sprites (2.1), not the settings Nova's artists used,
which are not known. Do not change it, or give one ship its own, because of a
highlight: look at the shadows and at opposite headings first.

**Brightness.** The tool sets a hull's exposure, from 0.25 to 4, so that it is as
bright as its sprites. An exposure near 1 means the paint is about right. Below
0.5 or above 2 the tool warns that it is not: change the materials.

**Go easy on metal.** A metallic surface shows only what it reflects, and in
space there is little to reflect, so it goes dark. The modelling project's own
viewer has seven times as much ambient light and hides this. Do not answer it by
lowering the metal of every material. Decide for each one what it is: paint has a
metallic value near 0, and bare metal keeps its high value. Then adjust the base
colours. The tool's preview (1.13) draws with the game's own renderer, camera and
light.

## 1.10 Size

Most ships are 40 to 150 pixels long on screen, and twice that on a
high-resolution one. The tool reduces a model to about 20,000 triangles and
512-pixel textures. What makes a model look right is its silhouette and its
large shapes, not detail under half a pixel.

The game refuses a finished file above these limits. They are a first guess, to
be adjusted once the first models (1.12) have been tried:

| | Limit | Aim for |
|---|---|---|
| Triangles | 200,000 | 20,000; a shot 2,000 |
| Materials after merging | 48 | under 20 |
| Texture side | 2,048 | 512 |
| File | 8 MB | under 1 MB |

A model that must keep more than 20,000 triangles can say so in the tool's
list (`triangles`).

## 1.11 Checklist

- [ ] Nose +X, up +Y (glTF); origin on the turning centre.
- [ ] One file with everything in it.
- [ ] Every glow the stock ship has is tagged, with a plume for the engines;
      windows are not.
- [ ] Clips named `loop`, `fold` or `open`; `loop` is one repeat; `fold` starts
      open and `open` starts closed.
- [ ] No warning from the tool that it is too dark or too bright.
- [ ] Fixed parts tagged.
- [ ] No lights, cameras, skins, morph targets or external files.
- [ ] Checked at game size on black, at eight headings, beside the sprites.
- [ ] New ship: `nova_scale`, `nova_bank`, `nova_headings` and mounts;
      target and shipyard pictures, in either style (1.14).

## 1.12 First models

Between them these use every rule above. The names are from the modelling
project's files on 2026-12-27.

| Model | Tests | Needs |
|---|---|---|
| Starbridge | banking, `thrust`, brightness | `Drive` tagged `thrust`, and a plume; less metal. The stock ship has no running lights, so `Nav Red` can stay untagged (always on) |
| IDA Frigate | `lights`, brightness | `Drive` and `Drive liner` tagged `thrust`, and a plume; the `Nav` materials tagged `lights`; less metal |
| Pegasus | `nova_turn` | `Cargo wheel` tagged `fixed`; the heading clip (`Scene`) removed; `Drive` tagged `thrust`, and a plume; `Nav White` tagged `lights` |
| Argosy | `fold` on a jump | clip `Wing fold` renamed `fold`, checked to run from open to folded; its engine glow tagged `thrust` (no material is called `Drive`) |
| Asteroid Miner | `fold` before firing | clip `Scene` renamed `fold`, checked to run from open to folded; glows tagged. The Dark Kestrel plug-in replaces this ship's sprites, so test without it |
| Aurora Thunderforge | hull and drum in one model, `loop`, `weapon` | the three drum sections in one clip `loop`, one repeat long; engine and weapon glow tagged |
| Hypergate | `gate` | clip `Gate cycle` split into `open` and `loop`; the closing dropped; turned to match the sprites, which it now faces a quarter turn away from |
| Wormhole | `loop` without headings | a new model |
| Architeuthis | baking, mounts, no stock sprites | see below |

**Architeuthis.** There is a `.blend` but no `.glb`, and its nose is +Z there.
Its lights and exhaust are painted onto the sprites, so they have to be
modelled. Use `nova_bank` 23 and `nova_headings` 64, and mounts at the gun
ports, turrets, launch points and bow crest. The Starliner and the Warship share
a hull but have different lamps and exhaust, so deliver one file for each.

After those: `loop` for the other ships in 1.5, whose clips are full revolutions
now; tags and plumes on every other ship (the engine material is `Drive`, `Drive
core`, `Drive halo`, `Drive liner` or `Engine glow` depending on the model); and
in-flight railgun shots.

## 1.13 Checking a file

From `packages/nova` of a built NovaJS checkout that has the Nova files, with
Chrome or Chromium installed:

```
node scripts/model_tool.mjs check   --ship 133 Starbridge.glb
node scripts/model_tool.mjs preview --ship 133 --out previews Starbridge.glb
```

`--ship`, `--weapon` or `--stellar` gives the stock `shïp`, `wëap` or `spöb` the
model is for (a stock hypergate is `--stellar 1400`). Leave it out for something
new. `check` takes a few seconds and lists mistakes and warnings. `preview` takes
about half a minute and also writes a picture: the model above its sprites, with
each glow, both banks and the clip. It prints:

- the exposure it chose and the brightness that gives, which should be 1 (1.9);
- how much light each glow gives and how far it is from the sprites' glow;
- a warning if a `loop` does not end where it starts or holds several repeats,
  or if a `fold` looks backwards.

A mistake has to be mended before the file can be used. A warning may be right
to ignore. The start of `scripts/model_tool.mjs` has the other options and how
to do many models at once.

## 1.14 Target and shipyard pictures

These are ordinary PICTs in the plug-in, not part of the model. A replacement for
a stock ship keeps the stock ones unless new ones are wanted. A new ship needs
both.

| Picture | PICT | Size |
|---|---|---|
| Target, shown in the status bar | 3000 + ship id - 128 | 128 x 64 |
| Shipyard | 5000 + ship id - 128 | 200 x 200 |

Ships with the same base sprites can share the first one's pictures. The game
draws a target picture exactly as it is stored and adds no colour or lines of
its own, so the look is the author's choice. Two styles are known to look good:

- **Red scan lines**, as on the stock ships: the ship alone on black, filling
  most of the width, in shades of pure red (no green or blue). Every other row
  is about half as bright.
- **Shipyard picture**, as in some plug-ins: the shipyard picture in full colour,
  background included, scaled to 64 x 64 and centred on black. Scan lines on top
  tie it to the stock look, but are optional.

Neither is required, and another style is allowed. Use one style for all the
ships of a plug-in. The tool does not make these pictures yet.

A plug-in can also offer both and let the player choose: put each style's target
pictures in a file of their own, with the same numbers, and have the player
install one of the two. In NovaJS that file goes in the plug-in's own folder,
because a new ship's pictures are looked up under its plug-in's name.

---

# Part 2: the tool and the game

## 2.1 The tool

`packages/nova/scripts/model_tool.mjs`. Input: `.glb` files from part 1, and
which ship, weapon or stellar each one is for. For every model it:

1. **Checks** the file against part 1 and stops on an error, naming the object.
   A glow sheet with nothing tagged for it is an error, unless the list says to
   keep that sprite (`"keepSprites": ["weapon"]`).
2. **Shrinks** it. Tagged objects and materials, clip targets, fixed parts and
   mounts are never merged with anything untagged.
3. **Fits or bakes:**
   - *Replacement:* finds the scale, elevation, distance, centre and roll that
     lay the model over the existing sheet, and prints the overlap. The camera
     is four hull reaches away unless 3, 6 or 8 overlap at least one point
     better, and always for a small sprite or a single picture, whose outline
     says too little. Then it finds the exposure, with the game's renderer, so
     it needs Chrome. Only the hull's
     outline is measured: tagged objects are left out, and the glow sheets are
     never fitted.
   - *New art:* renders the sheets (2.2).
4. **Writes** `models/<number> <name>.glb` with the results in its scene
   `extras`:

| Tag | Meaning |
|---|---|
| `nova_scale`, `nova_elevation`, `nova_center`, `nova_bank` | How the model is held. `nova_center` is the point, in glTF axes, drawn at the sprite's centre, where the scale holds. |
| `nova_distance` | From the camera to `nova_center`, in model units. Without it the game uses four times the hull's reach. |
| `nova_exposure` | What the light on the hull is multiplied by, from 0.25 to 4. Without it, 1. |
| `nova_sheet_hash` | The first 16 hex digits of the SHA-256 of the `rlëD` resource's data: the digest the data fingerprint already uses. |

`refit` does steps 3 and 4 alone, for a finished file whose source is not at
hand. Everything in the file but those tags stays byte for byte the same.

`pack` puts finished models into one `.rez` as `glTF` resources (2.3):

```
node scripts/model_tool.mjs pack --out "My Ships.rez" --plugin "My Ships.rez" models
```

It takes files and folders of them. `--plugin` names a plug-in file whose other
resources go in too, and may be the file that is written; a model replaces the
one of its number there. Without it, `pack` refuses to write over a file that
holds anything but models. A model that is not finished is refused.

It must give the same output for the same input, so a plug-in can be rebuilt.

**Preview.** `preview` writes a picture of the model above its sprites at
eight headings, both banks, each layer lit and the clip, drawn by the game's
renderer, and prints the brightness: the mean linear luminance of the model over that of the
sprites, where both are opaque. The modeller runs it, so it must work from a
NovaJS checkout and a `.glb` alone, without a game server.

### Evidence for the camera

63 stock ships were fitted at eight headings from each distance, with scale,
centre and elevation solved again every time. The distance is in hull reaches,
and the overlap is the mean over all the ships:

| Distance | Overlap | Best for |
|---|---|---|
| no perspective | 81.3% | 2 ships |
| 8 | 85.0% | 1 |
| 6 | 85.9% | 6 |
| **4** | **87.3%** | **30** |
| 3 | 86.7% | 24 |
| 2.2 | 83.3% | 0 |

The fitted elevation settles at 45 to 46 degrees as the camera comes nearer. So
the original sprites were very probably rendered in perspective, from about four
reaches away.

### Evidence for the light

The light in 1.9 rests on two studies of the stock sprites.

**Where the sprites are bright.** In 61 of the 65 distinct stock hull sheets,
measured over 2,604 level headings, the broad shading averages out above and to
the left of the hull's centre. This stands in for the light's direction and does
not reconstruct it: paint, visible side walls and shiny surfaces move it too. The
cast shadows on the Pegasus support the upper left.

Some ships look different. The Lightning and Rebel Lightning are clearly
brighter on the right even at opposite headings, and the Cargo Drone is similar.
The Vell-os Javelin has a low pearly streak, but a light from the left with broad
reflections can reproduce it. None of this is enough to infer another common
light or to write in settings for single ships.

**Four lights compared.** Four ships chosen for difficult shading were drawn at
three headings each. The score is the mean error in the 10th, 50th, 90th and 99th
grayscale percentiles, on a scale of 0 to 255. Lower is closer.

| Ship | Balanced | Balanced, broad | Frontal | Frontal, broad |
|---|---|---|---|---|
| Pegasus | 7.0 | 7.7 | 20.3 | 22.0 |
| Polaris Striker | 28.4 | 32.0 | 36.5 | 38.7 |
| Federation Patrol Boat | 18.9 | 13.5 | 23.8 | 24.9 |
| Auroran Carrier | 19.3 | 34.9 | 17.1 | 19.8 |
| **Mean** | **18.4** | **22.0** | **24.4** | **26.3** |

"Balanced" is the light in 1.9. "Frontal" moves the key to
(-0.80, 0.63, 0.21). "Broad" spreads the key over five directions.

The comparison favours it: each ship's exposure was fitted under it
and then kept for the other three. Even so, broad balanced was closer on the
Patrol Boat and frontal on the Auroran Carrier. The score says nothing about
where highlights fall, and four ships are a small sample.

**The contrast curve** came from the Starbridge: it brought the 10th, 50th and
90th grayscale percentiles to 26/104/234, against 24/107/231 in the sprites and
30/137/208 with a stronger key and less fill.

## 2.2 Baking new sheets

The tool draws the sheets with the game's own model renderer in a headless
browser, so that the sprite and the model match. It writes a `.rez`, because
bring-your-own-files mode reads those, with the row encoding the original game
needs (`encodeRled`, `original: true`).

- Numbers follow the stock habit: hull N, `thrust` N + 400, `lights` N + 600,
  `weapon` N + 800. A layer with nothing tagged gets no sheet.
- A model belongs to a hull sheet, so two ships that differ only in their lights
  or exhaust each get a hull sheet of their own. No stock ships share a hull
  that way; the Architeuthis pair does. Its present numbers (hull 7000, glows
  7002 to 7008) change with this.
- Frames go clockwise from up. Sets follow each other: level, left, right for a
  banking ship; open to folded for `fold`; one repeat for `loop`. Six sets for
  `fold` and `loop`. Banking, `fold` and `loop` exclude each other.
- `gate`: 37 frames of `open`, then 5 of `loop`, because the game always loops a
  gate's last five. `loop` without headings: 32 frames.
- One pixel per game pixel, 16-bit colour. A pixel is opaque from half
  coverage up. Glow sheets are on black, and may be larger than the hull's as
  long as they share its centre.

It also writes a starting `shän`: sheet numbers and sizes, frame counts, flags
and the muzzles. With a mount at `x` forward, `y` up and `z` to starboard of
the centre, in pixels, and the camera at elevation `e` (45 degrees):

| shän | Value |
|---|---|
| Position X, Y | `z`, `x` |
| Position Z | `y * cos(e)` |
| UpCompress and DownCompress, X, Y | 100, `100 * sin(e)` = 71 |

This is the projection the simulation already applies (`exit_point.ts`), so
nothing changes there. Everything else in the plug-in is made with ordinary
Nova tools.

## 2.3 Finding models

A plug-in's models are in either place, or both:

- **A `models` folder** inside the plug-in's folder, matched ignoring case. A
  file there is `<number>.glb` or `<number> <anything>.glb`. A plug-in that is a
  single file can be put in a folder of the same name to have one; its namespace
  stays the same.
- **`glTF` resources** in any of the plug-in's files. The type is those four
  letters, the id is the number, the name is free, and the data is the `.glb`,
  byte for byte. `model_tool.mjs pack` makes them (2.1). A `.rez` is best: a
  classic resource fork holds 16 MB at most. A plug-in may spread its models
  over several files.

For both:

- Two models with one number in a plug-in: the later file by name wins, and the
  folder wins over any resource, so that a model can be worked on beside its
  packed copy. There is a warning.
- **The number is resolved like the plug-in's own `rlëD`s.** If the stock data
  has that `rlëD`, it means the stock one. Otherwise it is the plug-in's own.
  A model cannot name another plug-in's sheet.
- This happens in the parser (`IDSpaceHandler`), through its data source, so
  that it also works in bring-your-own-files mode.
- Loading notes where each model is and does not keep it. A model is read when
  something has to be drawn from it, and then only its own part of the file.
- Models in the Nova Files themselves are ignored.

The original game has no `glTF` type. That it ignores such a resource is
expected but **not tested yet**.

## 2.4 Choosing a model

For each sheet, look at the plug-ins from last loaded to first. Use the first
model whose `nova_sheet_hash` is that of the `rlëD` in play. If none matches,
draw the sprites and log which model was passed over and which plug-in's sheet
it lost to.

So a model made for a stock ship is not drawn over a plug-in that redraws the
ship smaller, and a plug-in's own model goes with its own sheet.

## 2.5 What changes the game

| A plug-in with | Hitbox | Must match between players |
|---|---|---|
| an `rlëD`, with or without a model | from its `rlëD` | yes, as today |
| only a model | unchanged | no |

No tag is needed. Models are left out of the data fingerprint, `glTF`
resources included, as is anything else the rules do not read. (A sprite-only
repaint counts as a change to the game, as it does today. A tag for that can come
later.)

## 2.6 Drawing

- The model renderer, the "3D models" switch and the picture cache stay.
- Hull and layers are separate pictures of one pose. Layers are drawn against
  the hull's depth and added with the brightness the sprite layers use now.
- `loop` is drawn from time instead of steps, at the `shän`'s speed: one clip
  per pass over the base sets, or over the alt sheet's sets for a ship that
  spins that way.
- `fold` follows the fold's progress, which is already continuous. Whether the
  ship may fire stays with the simulation.
- `gate` and `loop` on stellars: the position comes from the sprite frame the
  gate and stellar animations have reached, with the fraction in between. Random
  or first-frame-between orders (`spöb` Flags2) are not smoothed.
- A model replaces the hull sheet and the alt sheet (the Aurora Thunderforge's
  drum), so it must include both.
- Each ship is drawn at its exact pose, whenever that changes. A ship flying
  straight costs nothing. When a frame has drawn its share, the ships left over
  turn the picture they have, and go first in the next one. What does not turn
  (planets, asteroids) keeps its pictures and shares them.
- Unguided shots are drawn once at 72 headings, all into one texture.
- A glow the model lacks stays the sprite's. A shot has no glow sprites, so its
  model's layers are always lit.
- `shän` flags 0x0001 and 0x0002 together light the engines while a ship turns.
  The parser reads that but the display ignores it today. The Architeuthis uses
  it, so it has to be added, for sprites too.
- Shield sprites, and ships whose second set shows a carried outfit
  (`shän` 0x0004), keep the sprites. No stock ship uses the second.
- Shipyard and target pictures stay PICTs, drawn as stored (1.14).

## 2.7 Bad files

Models come from strangers. Before drawing one the game checks its size
against 1.10, and refuses external references, unknown required extensions and
unknown `nova_` tags. A refused or broken model is logged and its sprites are
drawn. It never stops the data from loading.

## 2.8 Order of work

1. The checker, the tags and the preview in the tool; layers, fixed parts and
   exact clip positions in the renderer. **Done.**
2. Settle the light and the camera. Both are in the renderer and the tool. The
   maintainer judges them by eye in the game, and the numbers in 1.9 are then
   frozen. This comes before the modeller corrects the rest.
3. Models read from plug-ins, the hash rule, the glows and smooth clips in the
   game, and Display Packs removed. **Done**, but for engines lit by turning
   (2.6), which come with the Architeuthis.
4. The stock ships of 1.12 as `.glb`-only plug-ins. Adjust the limits in 1.10 by
   what they show: the Thunderforge was the largest of the 74 experimental
   models (440,000 triangles, 7 MB) and the Asteroid Miner had 83 draws.
5. The hypergate and the wormhole.
6. Baking, and the Architeuthis.
7. The other ships and shots, then stations and planets.

Done when the comparison tool passes on the models of 1.12 in game; two players
with and without the models share a room without a desync; and the
Architeuthis's `.rez` loads in NovaJS with the models folder removed.

## 2.9 Left for version 2

Things only a model can do, with no counterpart in the sprites:

- Lights with their own blink patterns, such as port and starboard.
- Rolling into a bank smoothly instead of switching to it.

A new tag makes an older game refuse the file and draw the sprites, so these can
be added without breaking anything.
