# 3D model assets: specification

Status: **agreed 2026-12-27.** The tool checks, previews and finishes files
(1.13, 2.1). The game does not read them yet, and cannot bake new art. It
replaces the experimental Display Packs (`docs/display_packs.md`).

A NovaJS plug-in is an ordinary Nova plug-in. It may also hold 3D models. A
model is a better picture of a sprite sheet (`rlëD`) that the data already
has. The game stays 2D: a model is drawn from the angle Nova's sprites were
rendered from, where the sprite would be.

```
Plug-ins/My Ships/
    My Ships.rez                shïp, shän, rlëD, ... as always
    models/1010 Starbridge.glb  the 3D version of rlëD 1010
```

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
| `fold` | open, as it flies and fires | folded | see below |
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
| Argosy, Pirate Argosy | while jumping, landing and taking off | the rest of the time |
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

There are two sets of numbers. The first is what the game and the tool's preview
draw with **now**. The second is the **recommended baseline** for comparing a
model with its sprites. It is an experimental target that neither draws yet.

*In use now:*

| Light | Direction | Colour (sRGB) | Strength |
|---|---|---|---|
| Key | (-0.57, 0.6, -0.55): upper left, 37 degrees above the plane | `#fff4e8` | 4.2 |
| Fill | (1, 0.6, 0.8) | `#9fb8e0` | 0.35 |
| Surroundings | three.js `RoomEnvironment` | | 0.1 |

Both are parallel lights in three.js units, the same as a Blender sun's
strength. No shadows are cast. The result is multiplied by 0.6, goes through an
ACES film curve (Narkowicz's fit) and becomes ordinary 8-bit sRGB. There is no
HDR output, so emission much above 1 only turns white.

*Recommended baseline (experimental, not in the game or the tool):*

| Light | Direction | Colour (sRGB) | Strength |
|---|---|---|---|
| Key | (-0.57, 0.6, -0.55), as now | `#fffcf9` | 4.55 |
| Fill | (1, 0.6, 0.8), as now | `#e6eeff` | 0.22 |
| Surroundings | three.js `RoomEnvironment` | | 0.108 |

- **Shadows:** the hull casts the key light's shadow on itself. The tests used a
  2048 x 2048 map with soft (PCF) edges.
- **Camera:** perspective, 45 degrees above the plane, four times the model's
  reach away. The nose is still +X. (Reach is the renderer's radius for the
  model, measured from its centre.)
- **Exposure:** the 0.6 and film curve above, times one number for each hull
  that is the same at every heading and zoom. The format has no tag for it yet.
- **Contrast, hull only:** after the film curve and the change to sRGB, multiply
  red, green and blue by `0.73 + 0.52 * smoothstep(0.37, 0.76, Y)` and clamp to
  1. `Y` is `0.2126 R + 0.7152 G + 0.0722 B` of the sRGB values, from 0 to 1.
- **Glows** stay separate layers (1.4): no key, fill, surroundings or contrast
  curve.
- **No sharpening.**

These are practical settings for drawing at high resolution. They are not the
settings Nova's artists used, which are not known. The evidence is in 2.1. Do
not change the common light, or give one ship its own, because of a highlight:
look at the shadows and at opposite headings first.

The numbers printed by the tool, and those below, are for the light in use now.

**Match the sprites' brightness with the materials, not the light.** The tool
prints a model's brightness as a fraction of its sprites'. Aim for 0.85 to
1.15. Across the 65 ships there are models of, the middle value is 0.90, but
single ships run from 0.47 to 3.09 and only 22 are in that range. No change of
the common light narrows that.

**Go easy on metal.** A metallic surface shows only what it reflects, and in
space there is little to reflect, so it goes dark. The project's own viewer has
seven times as much ambient light and hides this. Setting the metallic value to
0, with nothing else changed:

| Ship | Brightness now | With no metal |
|---|---|---|
| IDA Frigate | 0.62 | 0.87 |
| Starbridge | 0.59 | 0.75 |

Do not answer this by lowering the metal of every material. Decide for each one
what it is: paint has a metallic value near 0, and bare metal keeps its high
value. Then adjust the base colours. The recommended baseline has about as
little to reflect as the light in use now, so this holds for both. The tool's
preview (1.13) draws with the game's own renderer, and so shows the light in use
now.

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
- [ ] Brightness between 0.85 and 1.15 in the tool's preview.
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

- the brightness, to be between 0.85 and 1.15;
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

`packages/nova/scripts/model_tool.mjs`. (`import_models.mjs` still makes the old
Display Packs, and goes when they do.) Input: `.glb` files from part 1, and
which ship, weapon or stellar each one is for. For every model it:

1. **Checks** the file against part 1 and stops on an error, naming the object.
   A glow sheet with nothing tagged for it is an error, unless the list says to
   keep that sprite (`"keepSprites": ["weapon"]`).
2. **Shrinks** it. Tagged objects and materials, clip targets, fixed parts and
   mounts are never merged with anything untagged.
3. **Fits or bakes:**
   - *Replacement:* finds the scale, elevation, centre and roll that lay the
     model over the existing sheet, and prints the overlap. Only the hull's
     outline is measured: tagged objects are left out, and the glow sheets are
     never fitted.
   - *New art:* renders the sheets (2.2).
4. **Writes** `models/<number> <name>.glb` with the results in its scene
   `extras`:

| Tag | Meaning |
|---|---|
| `nova_scale`, `nova_elevation`, `nova_center`, `nova_bank` | How the model is held. `nova_center` is the point, in glTF axes, drawn at the sprite's centre. |
| `nova_sheet_hash` | The first 16 hex digits of the SHA-256 of the `rlëD` resource's data: the digest the data fingerprint already uses. |

It must give the same output for the same input, so a plug-in can be rebuilt.

**Preview.** `preview` writes a picture of the model above its sprites at
eight headings, both banks, each layer lit and the clip, drawn by the game's
renderer, and prints the brightness: the mean linear luminance of the model over that of the
sprites, where both are opaque. The modeller runs it, so it must work from a
NovaJS checkout and a `.glb` alone, without a game server.

### Starbridge preview study (ship 133, experimental)

The tool fitted 47° with an orthographic camera. At that elevation, mild
perspective (camera distance four times the renderer's model reach) narrowed
the nose-down hull from 93 to 86 preview pixels. The sprite is 78 pixels
wide. The wings reached 98% of their span about 63% of the way back from the
nose, matching the sprite. Closer cameras distorted other headings.

With that perspective, lowering the camera to 39° mostly hid the far wing.
Measured from the midpoint of the blue exhaust trails, the side silhouette
extended 16 pixels above and 46 below, versus 16 and 50 in the sprite.
The nose-down hull shortened to 96 pixels against the sprite's 105.
Of seven elevations from 30° to 47°, 47° gave the highest mean silhouette
overlap across eight headings with scale and centre held fixed. Check wing
droop and engine height before changing the default camera. A perspective
fit would need to solve for scale and centre again.

For the less metallic Starbridge, a steeper hull tone curve came closer to
the sprite than increasing the key light and reducing fill. The 10th, 50th
and 90th grayscale percentiles across eight idle views were 26/104/234
with the curve, 30/137/208 with stronger lighting and 24/107/231 in the
sprites. The curve multiplied sRGB by
`0.73 + 0.52 * smoothstep(0.37, 0.76, y)`, where `y` is normalized sRGB
luma, before premultiplication. Glow layers were unchanged. These are
preview diagnostics for one ship. Keep the linear brightness check in 1.9.

### Evidence for the recommended light (experimental)

The recommended baseline in 1.9 rests on two studies of the stock sprites.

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

"Balanced" is the recommended baseline. "Frontal" moves the key to
(-0.80, 0.63, 0.21). "Broad" spreads the key over five directions.

The comparison favours the baseline: each ship's exposure was fitted under it
and then kept for the other three. Even so, broad balanced was closer on the
Patrol Boat and frontal on the Auroran Carrier. The score says nothing about
where highlights fall, and four ships are a small sample.

**Before the game can draw it** the renderer needs self-shadows, the perspective
camera (with the fit solved again for it), the contrast curve, and a place to
keep each hull's exposure. The cost of the shadow map has to be measured. The
brightness figures in 1.9 then have to be taken again.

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

- `models` is a folder inside a plug-in's folder, matched ignoring case. A
  plug-in that is a single file has no models. To give it models, put it in a
  folder of the same name with a `models` folder beside it. Its namespace stays
  the same.
- A file is `<number>.glb` or `<number> <anything>.glb`. Two files with one
  number: the later by name wins, with a warning.
- **The number is resolved like the plug-in's own `rlëD`s.** If the stock data
  has that `rlëD`, it means the stock one. Otherwise it is the plug-in's own.
  A model cannot name another plug-in's sheet.
- This happens in the parser (`IDSpaceHandler`), through its data source, so
  that it also works in bring-your-own-files mode.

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

No tag is needed. Models are left out of the data fingerprint, as is anything
that is not a Nova resource. (A sprite-only repaint counts as a change to the
game, as it does today. A tag for that can come later.)

## 2.6 Drawing

- The model renderer, the "3D models" switch and the picture cache stay.
- Hull and layers are separate pictures of one pose. Layers are drawn against
  the hull's depth and added with the brightness the sprite layers use now.
- `loop` is drawn from time instead of steps, at the `shän`'s speed: one clip
  per pass over the base sets, or over the alt sheet's sets for a ship that
  spins that way. (The experimental build steps through the sprites' few poses.)
- `fold` follows the fold's progress, which is already continuous. Whether the
  ship may fire stays with the simulation.
- `gate` and `loop` on stellars: the position comes from the sprite frame the
  gate and stellar animations have reached, with the fraction in between. Random
  or first-frame-between orders (`spöb` Flags2) are not smoothed.
- A model replaces the hull sheet and the alt sheet (the Aurora Thunderforge's
  drum), so it must include both.
- Models with a clip are drawn each frame, not cached: every heading
  at every step does not fit in memory. Others keep the cache.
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
   exact clip positions in the renderer. **Done.** The display does not ask the
   renderer for the layers and the in-between positions yet: that comes with
   step 3.
2. Settle the light. The recommended baseline in 1.9 is the candidate, and is
   not in the renderer yet (2.1 lists what it needs). Starbridge and IDA Frigate
   beside the ships that already match; the maintainer judges by eye, and the
   numbers in 1.9 are frozen. This comes before the modeller corrects the rest.
3. Models read from plug-ins, the hash rule, and Display Packs removed.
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
