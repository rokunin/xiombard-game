# GraveQuota — project context for AI agents and teammates

Read this before changing anything. It records the decisions the team has already made.

## What this is
**GraveQuota** (formerly XIOMBARD: Night Shift) — a co-op ragdoll gravedigging game ("friendslop") with a day/night cycle.
By day a closed hearse parks behind the morgue's north wall (a plate by the intake counts the deliveries still aboard;
they are not drawn). The morgue is a long office with work stations, and the laying-to-rest chain runs through them: pull
the **slot machine**'s lever at intake (E, only onto a clear table; see below) → a body drops onto the intake table and
its **delivery note** comes with it: a physical
card (`note` entity) with the name, the outfit, the charm for the blessing and the candles; pick it up to read it, carry
it, put it anywhere → lay the body on the registry desk, E offers four names that look alike (`similarNames` in
`rng.js`: 1-4 or a tap; hold F to write it again) and the one picked goes on a **toe tag** at the right foot (a sprite with
the name as written, right or wrong: `toeTag` in `view.js`) → on the dressing table, E opens the
outfit choice (keys 1-5 or tap; hold F to change later) → on the **chapel** bier (south-west corner), E takes the charms,
the wheel / keys 1-4 / a tap pick one, E hums the blessing for 3 s (`RITES`: four made-up charms — never real religious
symbols) → lay it in a coffin on the stock table (coffins are built at the **workbench** in the carpenter's corner by the
shed: E opens a timing game, nails fall down four lanes, hit 1-4 or Q W E R as each reaches the line, 6 of 8 in time
builds one; it waits its turn (`coffinStock`, shown in the task list) and rides in on a belt through a slot in the
south wall onto the stock table when the table is clear (`updateBelt`; the workshop is reached through an open doorway in
the morgue's west wall, `MORGUE.workshopDoor`, the bench under a lean-to outside it); the run starts with 2 in stock and 1 on the table: `openBench`/`finishBench` in the sim, `startQte` in
`main.js`, numbers in `TUNING`) (along the south wall by the door) → close the
lid (F) → optionally nail it shut (F, 4 nails, a hammer blow per nail; the digger holds a hammer instead of the shovel
while nailing or repairing) → carry it out the south door to a dug grave → fill it → E
at the headstone: **candles** (step by step: the color, then how many, each by wheel and E; `CANDLES`).
**Morgue layout (decided 2026-11-26):** intake (now the slot machine and its table) is at the east end, the stock table at the other end
of the chain by the south door: about 8-10 s of walking with a body, so a crew splits the stations and throws bodies on
(a thrown body is caught by a friend with free hands, or laid out by a free table or an open coffin it lands on:
`throwCatch`).
A digger's painted face follows what they do (`moodOf` in the sim, `crewMood` in `chars/material.js`): calm walking
about; focused (a squint, the tip of the tongue out) carrying or working; straining (flushed, eyes popping, teeth
gritted, sweat flying) under a coffin or a crocodile alone; angry while swinging the shovel. `?mood=0..3` forces one.
When the candles are lit (the last step) a **ghost** leaves the grave (`view/ghost.js`): happy when the toe tag,
outfit, blessing and the candles were all right, sad when anything was missed (relighting candles later sends no second
ghost). Nails are not part of it (decided 2026-12-04, as in the spec): a nailed coffin makes a bad grave dig out twice as
slowly. A burial left unfinished sends its ghost off at nightfall, sad: out of the body, or out of a grave whose candles
were never lit.
**Controls (decided):** only E picks things up and puts them down (stations too); the left mouse button swings the
shovel, or digs while you stand at a plot to dig or fill (on a touch screen GRAB does both). A shovel blow knocks any
digger in its arc off their feet, friends too (`landWhack`). Anything thrown that hits someone knocks a digger off their
feet (a thrown body is caught instead) and stuns a zombie or a crocodile for a few seconds — stars over the head —
without hurting it (`checkThrown`).
**The slot machine (decided 2026-12-08, built piece by piece):** a "coffin slot machine" (`view/bandit.js`) at intake,
the hearse feeding it from behind the north wall. Since the first playtest (2026-12-08) it is built round the open
loading hatch (`MORGUE.bandit.kind` 'frame'): a wide, shallow coffin cabinet of dark planks and a heavy iron hexagon,
the hatch its payout mouth (the hearse and its open side door are seen through it), three reels over it in a dark box
ringed with bulbs, a lever with a skull knob on an iron bracket clear of the cabinet's slanted side (hugging it, the knob
sank into the shoulder) and a brass coin plate on its right, a striped shutter on a tin roll that comes down while the
reels turn and rolls up as the delivery lands (decided 2026-12-08: the hatch stays open otherwise), a tin lip from the
sill onto the table. While you aim at it (the camera within ~50 degrees of it) and E would pull the lever, a gold band
glows round its silhouette and a ring round the knob (`aim` in `view/bandit.js`, `aimsAt` in `main.js`). Its sounds
are CC0 samples by Kenney (lever latch, reel ticks and clacks, the shutter's creak, a steel-drum jingle; `src/sfx`,
`public/CREDITS.md`), the synth standing in until they decode. The first
build stays as a fallback behind `?bandit=solid` (`BANDIT_SOLID` in `layout.js`; host and guests must open the same
flag): a narrow coffin on end that closes the hatch, a chute at its foot. Every delivery of the day is a spin: E at
intake pulls the lever (`spin`), the reels always stop on three of a kind, and `TUNING.slotSpin` (2.4 s) later that
delivery drops onto the intake table
(`updateSlot`). The symbols are `SLOT` in `layout.js` (wire format: body, water ghost, fire ghost, live crocodile,
dead crocodile, white powder, chest, bag of gold), the odds `TUNING.slotWeights`; the hearse still carries the day's
load as bodies, and a spin that comes up odd puts that thing on the table in a body's place. A symbol whose delivery is
not built yet never comes up (`slotReady`): built so far the body and the four odd things below. To come, one piece at
a time with a playtest after each: the water ghost (the floor slippery until it is beaten with the mop), the fire
ghost (a station on fire until put out with the extinguisher; mop and extinguisher on hooks, one each), chests and
mimics (they look alike), cocaine buried in a coffin (dug up as coins after the night; a police ghost may come for it)
and the dead crocodile's grave (a d20 for a guard crocodile at a gate for one night). Every delivery counts toward the
day: laid to rest, handed in at a window or buried quietly (`payQuota`, `outstanding`). `node tests/slot.mjs` checks
the odds, the spin and the quota in the sim (~15 s).
**Odd deliveries** (`ODDITIES`, entity kind `item`): the slot machine now and then pays out a bag of gold, a bag of
suspicious white powder, a dead crocodile or a live one instead of a body. Each belongs at one of two windows in the office end of
the morgue (`MORGUE.windows`: Lost & Found, Police!). The windows are shut: E at the counter rings the bell, the clerk
comes in 6 s, the shutter rolls up on a swirling "portal" into their office (`portalMaterial`) and the clerk beams at
the right thing (+2 and the cash in `TUNING.handInPay`) or gets cross and pushes the wrong one back out. The clerks are crew-style characters dressed for
the job (`view/clerks.js`: the police in a navy peaked cap with a gold badge, Lost & Found in a felt hat, patched all
over). A card beside each window counts down (opens in / closes in) or says ring the bell / closed till dawn: the
windows do not work at night. A live crocodile must be knocked out
with the shovel first (5 s out cold: spiral eyes, tongue out, stars), or it lashes you with its tail and wriggles free.
Or drop a rich one into a dug grave and fill it: no ghost, a "???" headstone, and `cash` (shown as $ in the HUD; the
upgrades it buys come later). It can also go in a coffin like a body (`itemCoffinAssist`; a live crocodile only while
out cold): close the lid, nail it, bury it — the coffin's `passenger` is then `{ item }`. A live crocodile waddles about, lashes anyone close with its tail (they go limp) and
wriggles out of your arms now and then.
A body let go over a free station table is laid out straight on it (`tableAssist`), like a body dropped at a coffin.
**The delivery note on demand:** N (NOTE on a touch screen) pins the last note you saw open (`memo` per player in the
state), wherever you are. **A blessing can be redone:** with a blessed body on the bier, hold F to take the charms again.
**The loop (decided 2026-11-26, the "Coffin Crew" spec, iteration 1):** the day presses with time, the night matters, and
the run can be lost. Every number is in `src/shared/tuning.js` (`TUNING`): change it there, not where it is used.
- **Bodies:** the hearse comes once a day with day + players - 1 bodies, never fewer than 6 (`TUNING.minBodies`, decided
  2026-12-08; bots do not count, `crewSize`); only what the
  coach (6) cannot hold comes on a second trip. Each one is a spin of the slot machine. What is still aboard at
  nightfall the driver dumps on the verge by the morgue, as bodies with their notes (`dumpCargo`), and it gets up with
  the rest: leaving them aboard dodges nothing. The task list shows "Buried X of Y" (Y counted live: `dayTotal`; every
  delivery counts, odd things too); dealing with all of them pays $15 (`payQuota`, the reward card). The NO DELIVERY button keeps today's hearse away; its load comes tomorrow.
- **Day length** 2:30 + 1:30 per day, at most 8:00; the night 1:20. A minute before sunset: the sky reddens toward dusk,
  the timer blinks (a heartbeat through the last 15 s, quickening to sunset), "One minute to sunset!", "Body outside the fence!" if one is, and graves with a
  mistake in them glow green.
- **Supplies:** the run starts with 6 boards and 18 nails; the morning hearse brings +3 boards and +6 nails. Nails are
  shared between coffins (4) and gates (2 per repair).
- **Gates** (`GATES`, `updateGates`): the two road gaps in the fence, 100 HP each, open by day, shut at sunset, HP never
  comes back by itself. Looks: intact, cracked (planks torn off), skewed, broken (`view/gates.js`); an HP bar over them
  at night, by day only when damaged. Repair: hold F at a gate 2 s for 1 board + 2 nails = +25 HP (a hammer blow every
  0.4 s, a fresh board shows); a zombie's blow interrupts it; "No boards" / "No nails". A gate at 0 HP: the zombies are
  out on the road and the run is lost (`lose`): after 2.5 s "Zombies in town" with days survived and bodies buried,
  and Restart for the host (a new `Sim` with the same crew; guests are welcomed into it).
- **Normal zombies** come up by the old headstones inside the fence (`ZOMBIE_SPAWNS`: never outside the fence, never in
  the morgue, never within 3 m of a digger): 14 + 4 per day + 4 per extra player since the first playtest (many, from
  the first night), in 4 waves 20 s apart, all at one pace whatever they look like. They go for the nearest gate,
  attack a digger closer than 4 m and give up past 8 m, fall to one shovel hit and crumble to dust (no body). Some
  first help a stirring grave (+25% speed each).
- **Specials** are delivered bodies that got up: every body not in a filled grave at sunset (on a table, in a closed
  coffin, on the ground; not in the hearse) rises where it lies; a grave with a mistake in it (no happy ghost: wrong
  name, outfit, charm or candles, or no candles; nails do not count) is dug out over 20 s. A happy ghost's grave is safe. Specials
  are green and glow, wear what they were buried in with their toe tag's name over the head, take 3 hits, walk 1.3x
  faster, hit gates harder, and beaten they fall as a body with their note: bury them again, or they rise again the
  next sunset. One that gets up indoors walks out of the south door first (along the hall's walkway) and then goes on
  like the rest. The grave they left stays dug. A body outside the fence at sunset walks off to town: lost ("Body
  outside the fence!" every 15 s through the last minute).
- Gate damage is the spec's: 2 per blow from a normal, 5 from a special, every 1.5 s. Nobody defending loses on the
  first night; a crew whacking them keeps the gates up (measured with a scripted defender: alone it loses on night 5).
- A shovel hit knocks a zombie back about 1 m and floors it for 1.5 s; a zombie's hit floors a digger for 2.5 s.
- **Plots:** two rows of five are marked at the start (`PLOT_ROWS` has four); a morning with more bodies due than free
  plots marks the next row, further from the morgue (`markRow`). The old headstones moved to the back of the yard.
- **Co-op:** two on a coffin walk at running speed x 0.9 with no stamina; digging, filling and gate repairs go x2 with
  two diggers and x2.5 with three or more (one shared job, one bar over the grave: `TUNING.crewWork`). The left mouse
  button digs too while you stand at a plot to dig or fill (`digZone`; it swings when a zombie is in reach).
A dressed body wears the outfit on its body too, not just the hat, scarf, mittens, legs and boots: `suit` in
`corpses.js` paints a garment over the body (`uSuit` in `chars/material.js`): the tuxedo a black jacket with a white
shirt front and a red bow tie, the sailor suit a navy square collar with a white stripe, the clown a polka-dot smock
with a ruff and pompom buttons, the gown purple folds with a lace neckline and a sash, the pajamas stripes and buttons.
The costumes on the dressing room rail hang on wooden hangers, each with its name on a card, painted the way the outfit
looks on a body (cut-outs drawn into one canvas in `view/morgue.js`), spaced so none overlaps the next.
Each missed item (no tag, wrong outfit, wrong or no blessing, not nailed, wrong or no candles) adds 1 `unrest` to the
grave and scores fewer peace points. A station's first E does its job; the next E picks the body up.
Corpses slip out of your arms when you run, a coffin is too heavy for one, players can go limp and carry each other.
The hearse comes once a day (see the loop above); the big red NO DELIVERY button on the morgue's north wall (E, by day)
keeps it away today and its load comes tomorrow. Once it has come it stays at the hatch till nightfall (decided
2026-12-08: it is what feeds the slot machine), driving off empty only to fetch the rest of a load the coach could not
hold; before it comes and after nightfall it waits far down the road, out of sight (`TRUCK_PARK_X`).
By **night** zombies come (see the loop above). They step in bear traps; a zombie's hit infects with a 20% chance (only
the bitten player sees it; what infection does next is to come, see the concept doc). When a special digs itself out, a
fresh copy of its note lies by the grave. The crew whacks them with shovels (a click with empty hands). At dawn normals
crumble; specials lie down, still unburied. The fence sections no longer take damage (zombies go for the gates) and offer no repairs;
a trap is fixed for 2 nails. 3 AI bot teammates join by default (`?bots=0..5`). For now they are
off duty: they walk out and stand east of the morgue (`doStand` in `bots.js`). `?botwork` puts them to work on the old
chain; they have not learned the registry desk and the dressing table yet.
Art direction: cartoony, gloomy storybook (Tim Burton-ish *mood*): stripes, crooked shapes, big heads, purple night,
huge moon, curly trees. **Lighting follows `docs/lighting-guide.md`** (decided 2026-11-22: rules from Birn, Valve's
TF2 / Left 4 Dead, Gurney and others, turned into one rig; read it before touching light). In short: every light has a
job and a row in `RIG` (`toon.js`) at night / dusk / day — key (sun in the south-east by day, moon in the north-west
over the morgue by night), spill, sky dome, bounce, kick, hall ambient — plus a drifting cloud cookie, contact
occlusion at the morgue's walls, practicals (lanterns with a pool and a spill, lit windows and the door from
`MORGUE.wins`, the hall lamps) and `nightEye` (moonlit colors lose chroma; lamp light keeps it). Day is about 3:1
key to fill, night about 4.5:1: mostly cool shadow broken by warm pools, never evenly bright. `?light=key|fill|practical`
shows one part alone on grey. The key casts real shadows day and night: `view/sun.js` renders one depth pass from it
(2048², ±34 m around the camera's focus, texel-snapped) and every painted material reads it (`sunShadow`; a new lit
material must call `shareLight(m)`). The ground, plants, backdrop, sky, ink hulls and anything transparent do not
cast; characters cast through their own skinned depth material (`userData.depthMat`) and are lit by the same rig
(`uRig` in `chars/material.js`). **Gloom** (decided 2026-12-07, after a playtest): one knob, `GLOOM` in `toon.js` (1 = on,
`?gloom=0` shows the old look; **on the owner's fork it is off by default**, `GLOOM_DEFAULT = 0`, and `?gloom=1` shows
it: the fork keeps the guide's look with the bench-tuned light below): an overcast mauve day sky, a weaker sun, a greyer and thicker haze, and a darker, cooler,
less saturated grade with more vignette (`uGloom` in `post.js`). At night a dimmer moon and sky, a darker grade (`uDark`)
and a thick dark fog over the yard; the backdrop drowns in it but for the chapel on its hill and its lights (the fog caps
in `backdrop.js`), and the sky, the stars and the moon stand over it. The sun and the moon cross the sky through their half of the day (`setSkyArc` in
`toon.js`, decided 2026-12-04): at the middle they stand where the guide puts them (`SUN_AZ`, `MOON_DIR`), lower and
swung to the side before and after; the key light and the shadows follow. Inspired by the mood only — never copy
characters or designs from existing films/games.

Built on **three.js** + **Vite**, published to **GitHub Pages**.
Live: https://gitgeekalban.github.io/xiombard-game/

## Core rule: code-generated assets only
- We do **not** buy assets from stores. Visuals come from GLSL shaders, noise, SDFs and procedural geometry.
- Prefer a shader or procedural mesh over any texture or model file.
- If a file asset is unavoidable, it must be made by the team or be CC0, and get a line in `public/CREDITS.md`.
- Anything both physics and visuals need (level layout, colliders, skeleton) lives in `src/shared/` — one source of truth. GLSL that gameplay also needs must have a JS twin.
- Text on in-game objects (e.g. headstone names) is drawn into a canvas at runtime — that counts as code-generated.

## Stack and layout
- `three`, `cannon-es` (physics), `trystero` (WebRTC P2P, Nostr signaling) from npm — no CDN imports. `vite.config.js` uses `base: './'`.
- `src/main.js` — menu, input, host/guest session wiring, frame loop.
- `src/net.js` — co-op rooms over Trystero: the 4-letter code is the room.
- `src/sim/game.js` — **host-only** simulation: cannon-es world, ragdolls, grabbing/grip, digging, truck, scoring.
- `src/view/view.js` — renders entities from transform snapshots (same path for host and guests), plots, camera, labels.
- `src/view/models.js` — every mesh model built from primitives in code (coffins, truck, headstones, trees, the shovel).
  The truck is a covered hearse (`models/truck.js`): the old pickup's cab in front of a closed coach with curtained oval
  windows, a railed roof, two rear doors (rig 5 and 6 in `paint-props.js`, kept shut) and a side door toward the morgue
  (rig 7) that slides back along the coach while it waits at the hatch, opening a dark doorway seen through it.
  The coach's sides and roof are colliders in `TRUCK.boxes`; the load rides inside and leaves only through the machine.
- New models follow one routine: screenshot the current one from fixed cameras (`view.debugCam`), turn the shots into
  concept art (front, side, rear, top and three-quarter views) with an image model, then build it in code from the sheet.
  Concept art stays outside the repo.
- First person: what you hold (shovel, hammer, charms, a note you are reading) is drawn from `vmScene`, a scene of its
  own drawn over the world with the depth cleared (`post.render`'s overlay), so it never sinks into a wall or a gate;
  a held note is pinned in front of the eye there (the physics one is hidden: on its spring it judders against the
  smoothed camera and smears).
- The jobs board: a green school chalkboard on the morgue's south wall beside the door, the day's jobs in chalk
  (drawn into a canvas in `view/morgue.js`).
- `src/view/shafts.js` — light shafts in the hall: additive beams from the panes and the door (sun by day, moon by night).
- `src/view/morgue.js` — the morgue (walls, stations, the stockroom door and the office furniture go into the yard's static batch, the roof is its own mesh so it can hide for a third-person camera indoors, all signs are one canvas; the layout itself is `MORGUE` in `shared/layout.js`) and what the night does to the yard: bear traps (three instanced meshes) and fence sections that lean and fall.
- `src/view/gates.js` — the two road gates: plank leaves that swing open by day and shut at night, one painted mesh per look (intact, cracked, skewed; broken ones lie in the road) and a fresh board per repair.
- `src/shared/tuning.js` — every number of the loop (gates, supplies, day and night lengths, zombie waves, co-op speeds, plots), for playtests.
- `src/view/plants.js` — vegetation: flat ribbons and cards placed by a seeded generator into one static mesh (one draw call). It keeps tall plants away from plots, footpaths, the morgue and the truck's stop. Concept art for sky, ground and plants is kept outside the repo; the palettes in the shaders follow it.
- `src/chars/` + `src/view/crew.js` — **every character** (diggers, zombies, dogs, the dead). Each one is described by distance formulas in JavaScript (`human.js`, `creatures.js`), turned into a low-poly mesh once at load (`mesher.js`: surface nets, baked occlusion, two bone weights per vertex) and painted by one shader from the rest position (`material.js`: gouache, knitting, stitched patches, dirt, faces, ink hull). No model or texture files. `cast.html` shows the whole cast (`npm run build:cast`).
- `src/shared/` — data both sides need: `crew.js` (the digging crew: looks, six-part rig, pose, ragdoll shapes), `corpses.js` (the dead: a look generated from the seed, same rig), `zombies.js` (night visitors: walkers, the knuckle-dragger, zombie dogs and six odd ones — Bloat, Longshanks, Stack, Granny, Headless, Barrel — all on the same six parts), `layout.js` (level, colliders, decor, the morgue, outfits, fence sections, traps), `rng.js`.
- `src/shaders/` — `toon.js` (cartoon lighting + inverted-hull outlines + lantern pools), `paint-env.js` (the static yard: one painted mesh), `paint-props.js` (coffins and their lids, headstones, truck: planks, iron, carvings, nail heads and lettering as paint), `paint-plants.js` (all vegetation: one material, fifteen painted kinds, wind in the vertex shader), `sky.js` (gradient, moon, sun, stars, brushed streaks and three rows of cumulus painted on a cylinder around the viewer), `ground.js` (lawn of brushed grass clumps, clover, footpaths with pebbles and prints, rutted road with puddles, dug earth, soil walls of graves), `noise.glsl.js`.
- `src/audio.js` — procedural WebAudio SFX; the slot machine also plays a few CC0 samples (`src/sfx`, mono MP3s inlined
  into the code with `?inline` so the single-file build still works; every file credited in `public/CREDITS.md`).
- `src/ui.js` + the `.gq` styles in `index.html` — the game's interface kit (decided 2026-11-23, after the team's
  reference screenshots): dark ink panels with a thin gold frame, a hairline inside and corner marks, the menu's serif,
  cream text, gold for values. Nothing slides or pops; things appear. It holds the **task list** (top left, vertical:
  daily quota with its bar, laid to rest, peace points, supplies, crew, health), the **controls list** (bottom left,
  one control per line, folded until H), the **reward card**, and the **Esc menu**: a small panel at the right edge,
  never full screen, never darkening; its rows appear one after another in quick steps; Esc (or a click on the game)
  closes it at once; settings (volume, mouse speed, invert look, picture quality, camera, FPS meter, controls list,
  pause the game) apply as they change and are kept in `localStorage` (`gq-settings`). The menu open on anyone's
  screen eases the game to a halt for the whole crew (decided 2026-12-07): a guest sends `ps` in its input, the host
  sends who paused it in the state (`st.pause`) and every screen shows "Paused by ..."; the network keeps running.
  "Pause the game: No" in someone's settings keeps their menu from pausing. Touch screens get ☰ and NOTE buttons.
- The station choices (outfit, charms, candles) use the same frame. In the outfit and toe-tag name choice one row is
  highlighted: the wheel (or the mouse over a row) moves it, E / Enter / a click takes it, keys 1-5 or a tap take a row
  at once (`moveChoice` in `main.js`). The candles go one step after the other: the wheel picks the color, E / a click
  confirms it, the wheel picks how many, E / a click lights them; Q goes back a step (`candleStep`). While a choice is
  open the hint line steps aside
  (`body.choosing`). The page-wide `canvas` rule pins the game canvas full screen, so any other canvas in the HUD
  (the charm pictures) must reset `position`, or it escapes its box.
- `src/touch.js` — phone/tablet controls (floating stick, drag-to-look, action buttons); feeds the same `input` object as the keyboard. Phones and tablets (a coarse main pointer) start with them; on a laptop with a touch screen they follow what is used: a mouse click hides them and grabs the pointer, a touch brings them back (`setTouchMode`).
- Custom shaders use `ShaderMaterial`; they write linear color and include `colorspace_fragment` + fog chunks.
- `src/view/warmup.js` — before the first frame, behind the menu's progress bar: compiles every shader program (the scene, one of everything that appears later, the post passes, each against the render target it draws into) in parallel via `KHR_parallel_shader_compile`, and sculpts every digger and zombie mesh. Nothing is drawn until it is done (`ready` in `main.js`); Host/Join pressed early wait for it. A new kind of object that appears mid-game must get a sample in its `cast`, or its shader compiles live and freezes the frame (on Windows a big painted shader takes seconds). Check with a headless run that wraps the WebGL calls: no `getProgramInfoLog` stall after the menu.

## Multiplayer architecture (decided)
- **Host-authoritative P2P.** The host's browser runs `Sim`; guests only send input (30 Hz) and render snapshots (20 Hz).
- Messages: guest→host `hello`, `in` (move, yaw, held buttons, and *counters* for one-shot actions: grab/throw/flop).
  Host→guest `welcome`, `ents` (entity list, sent when `sim.version` changes), `snap` (Float32Array of part transforms + small JSON state + events).
- Every entity is "N parts × (pos, quat)": every character 6 (see `CP` in `shared/crew.js`), coffin 1, truck 1. **Never reorder `CP` or the `ZOMBIES` list** — they are the wire format. A body's look comes from its seed alone (`corpseRig(seed)`), so changing the generator changes every body for host and guests alike.
- Entity descriptors also carry `outfit`, `tag` (bodies) and `lid` (coffins: 1 closed, 2 nailed); the view rebuilds a model in place when they change. The state snapshot carries `fence` (hp per section), `traps`, `nails`, `boards`, `buried`, and per player `choose` (the outfit choice is open) and `card`. The outfit pick travels in the input as a counter `pk` plus the outfit index `pv`, like the other one-shot actions.
- Finding each other: **Trystero** over public Nostr relays (`net.js`), the same way the team's car prototype connects: many independent relays, so one being down or blocked does not stop a game. The room is the 4-letter code (app id `gravequota-v1`). Everyone in a room links to everyone, but the game only talks host <-> guest: on a new link the host sends `hi` (with its build number), guests talk only to that peer, and a guest on a different build is told to reload. A snapshot goes as binary (`bin` action, the rest of the message as metadata), everything else as JSON (`msg`). `net.js` wraps each peer as a small connection (`send`, `on('data' | 'close')`) so `main.js` does not care how bytes travel.
- **Lobby** (like the car prototype): everyone with the menu open sits in a shared Trystero room `lobby`; a host announces its game there every 3 s (code, name, players, build) and the menu lists open games to join with one click (`joinLobby` in `net.js`). Another build shows greyed out. The 4-letter code stays as a fallback (Join by code, invite links).
- No TURN relay (decided): the car prototype connects the same way without one on the team's networks, so it is not a to-do. Only if a player can never join (and the car prototype fails for them too) would one go in `TURN_SERVERS` in `net.js`. `?relay` forces every link through a relay, to test one; `?turn=turn:host:3478&tuser=..&tpass=..` adds one from the URL. A wrong code is only known after the 30 s wait (Trystero cannot tell an empty room from an unreachable one); the guest's status line says which step it got to.
- No host migration: if the host leaves, the game ends for guests.

## Physics gotchas (learned the hard way)
- cannon-es constraint `maxForce` clamps **impulse per step**, not newtons. Multiply a force in newtons by `STEP`.
- **Carrying (decided).** Whatever a digger picks up jumps into the mittens in a quarter second and rides there: no rubber band, no dragging. `driveHeld` in `game.js` steers the held part by velocity toward `holdTarget` every step. A body lies across the arms and stays put at a walk; running, spinning and jumping make it slip. A coffin is a two-digger job: alone it is carried across the chest at half speed, the carrier staggers and the grip runs out (stand still to get it back); two diggers take an end each and walk in file (`TRAIN` keeps them a coffin apart), steady and at normal speed. Bots rest when their arms give out and take the other end of a coffin a human carries alone (`help` job in `bots.js`).
- **A digger on its feet moves like a game's character controller (decided 2026-12-07).** `sim/capsule.js`, called
  from `moveDiggers` right before `world.step`: an upright capsule around the body's physics spheres (radius 0.32,
  1.92 m tall) is swept along the step's move against every static and kinematic box a digger collides with (ground,
  morgue, fence, gates, headstones, plot floors, the hearse), stops a 1 cm skin short of the first hit and slides along
  it (up to 4 times); the body then gets exactly the velocity that carries it there in `world.step` (gravity
  included), so it never overlaps anything solid and the engine has nothing to push back. A true capsule, not the three
  spheres: its side is straight up and down, so posts, corners and wall tops met by the side give a level normal that
  only stops; the first version swept the three stacked spheres and their "waists" turned jumps into shoves (do not go
  back to it). Rules: under the feet (normal more than ~60 degrees up) you stand and can jump, also on an edge;
  overhead only stops the rise (no shove from a lintel); the side only stops; the flank of an end is slid off gently
  (never lifting, at most `GAIN` 1 m/s sideways in a step, however many edges it meets); two slides that would send you back the way you came stop you (corners
  where wall boxes meet); resting in a crease counts as standing; a standing digger that is blocked tries the move again
  raised by up to 25 cm (`STEP_UP`), kept only if it got further the way the digger is going; a mere graze along a
  surface is not a hit (otherwise a digger hung in mid-air by a post). An overlap (a teleport, a grave filled under you)
  and a step-up's climb move the body directly, never by giving it speed. Movers (coffins, bodies, other diggers,
  zombies) still meet a digger through the engine. `tests/collisions.mjs` (`node tests/collisions.mjs`, ~3,800 runs:
  walls, openings, tables, gaps, corners and lantern posts at a walk, a run and with jumps, hugging walls, rounding
  corners, the hearse, knock-downs; it fails on going through, sinking in, getting stuck, being flung, yanked or
  popped, a jump in mid-air, and the first-person eye closer to a wall than the near plane, `EYE_FWD` in `view.js`,
  near 0.06 m) checks all of it; run it after touching movement, colliders or the camera.
- Carried things (and a held coffin's passenger) are masked out of the carrier's collision bit so they cannot wedge against the player; a carried body ignores the truck too, so it never snags on the bed walls.
  Each player owns one collision bit (`PLAYER_BITS`).
- The coffin's inner width must stay wider than the widest belly `corpses.js` can generate (0.74 m today), or bodies cannot lie in it.
- Assists are deliberate: a body dropped at an open coffin is laid inside; a coffin dropped by a dug grave is aligned and falls in.
- **Closing a lid turns the passenger into data** (`coffin.passenger`): the ragdoll is removed and the coffin weighs for both. `coffinContents()` is null for a closed coffin; burial reads the passenger. A dug-up grave gives the body back as it was buried (`plot.who`).
- Bodies cannot be grabbed off the hearse: its cage stays solid and the grab button at the slot machine (`morgueKey`) spins for the next delivery onto the intake table — only when that table is clear (`tableClear`: no body, no odd thing); with a body lying there the same button picks it up. Each station action (a spin, name tag, opening the outfit choice) takes one press; the next press picks the body up.
- The fence is not a static collider: each of `FENCE_SECTIONS` has its own bodies in `sim.fence`, removed when the section breaks and built again on repair.
- `afterStep` clamps prop speeds as a safety net against solver blow-ups.
- Anything on its feet at night has a walker in `e.z` (a steered capsule + a pose). A risen corpse keeps its ragdoll bodies as kinematic ghosts that follow the pose, so `e.bodies[...]` stays valid everywhere; a whack turns them dynamic again.
- Test a night quickly with `?daylen=15&nightlen=90` (fixes both halves for every day). The sim runs in node too
  (`import { Sim } from './src/sim/game.js'`): balance checks such as "an idle crew loses on night N" are quick there. `?botlog` collects what the bots are doing in `window.__botlog`. `?mute` turns the sound off (scripted and headless runs).

## Workflow
- `npm install`, `npm run dev` (port 5173), `npm run build` must pass before pushing.
- `npm run build:single` packs the game into one self-contained html file (`dist-single/`): it runs from disk in any browser, so it can be sent to anyone.
- `lights.html` (`src/lights.js`) is a light test bench published next to the game: the yard and its backdrop from
  afar, no simulation, Day / Night; by day patches of sun breaking through the clouds (strength, size, soft edges), by
  night patches of moonlight in places of their own (brightness, moonlit paint, size, soft edges: the night grass is
  painted near black, so a brighter moon alone barely shows and a patch also turns the paint pale, `moonBase`) and
  multipliers of the moon, the sky fill, the lanterns, the windows, the color loss and the fog. **The game uses the
  tuned light** (decided 2026-12-07 by the owner): the patch places and the values are `view/lightset.js` (`SPOTS`,
  `MOON_SPOTS`, `LIGHT_SET`), applied by `View` when it is built; `?lightset=0` turns them off. The bench opens with
  them, Defaults brings them back, Copy puts the sliders on the clipboard to paste into `LIGHT_SET`. It is a second
  Vite page, so `build:single` builds with `--mode single` (the game alone).
- Every build carries a label at the bottom edge of the screen: `build <number of commits> · <commit> · <time>` (`build-info.js`). Commit first, then build, so the number names the commit; a `+` after the number means uncommitted changes went in. The build also writes `build.json` next to `index.html`; a running game checks it every 90 s and when its tab comes back, and if a newer build is out the label turns into a red "tap to update" button that reloads past the browser cache (`checkBuild` in `main.js`).
- Debug handle on the host: `window.__xiom = { sim, view, look, bots }` — scripted tests drive `sim.step()` / `bots.update()` directly.
- Branch from `main`, open a PR, one review, merge. Push to `main` auto-deploys via `.github/workflows/deploy.yml`.
- Keep the page working at phone width; check FPS on a mid-range laptop before merging heavy shaders.

## How graphics are made (decided)
- **One rule.** Hard, simple shapes are plain primitives (boxes, solids of revolution, tubes, ribbons) with only as many triangles as the silhouette needs. Small relief is never geometry: planks, seams, hoops, rivets, stitches, knitting, fringe, cracks, engravings and dirt are painted by the fragment shader from the object's own coordinates. Only soft shapes that have to melt into each other are sculpted (mittens, boots, fur, pompoms on dogs).
- **Ink outlines** are an inverted hull, and a hull doubles every triangle it covers: keep it for real silhouettes, paint the lines inside a shape.
- **Triangle budget** (measured 2026-11-20, a lit day with 4 diggers, 4 zombies, 3 bodies, the odd deliveries): ~200k
  triangles in the scene, ~180k drawn per frame in ~230 draw calls. Per thing: a digger ~7k, a zombie ~8.5k (up to
  12.7k), a body ~3k, the hearse ~4k, the crocodile ~4.5k (was 16k: tiny details on smooth spheres with hulls — use
  low spheres/capsules and no hull for dabs, teeth, toes). Static: plants 26k, the yard 19k + hull 17k, backdrop 13k.
- **Gaussian splatting: tried and dropped.** We built a splat renderer and a set of splat puppets; it cost a second rendering path, was heavy, hard to animate, and did not look better than painted meshes. Do not bring it back without a concrete reason.
- **Raymarching whole characters per pixel: tried and replaced.** It looked good but cost every covered pixel dozens of formula evaluations; low-poly meshes painted by a shader look the same and cost almost nothing. The demo page is gone.

## Working with the owner (rule for every AI session)
**Ask before you decide.** When a task leaves a real choice of approach (an architecture, a technique, a model of how
something works, a trade-off between two behaviours), stop and put it to the owner first: the options in a few lines,
what each costs, your pick and why, and wait for the go-ahead. Do not choose silently and build. Bug fixes inside an
approach already agreed, and the details of carrying it out, need no approval.
Why (2026-12-07): the digger controller was first built as a sweep of three stacked spheres instead of a true upright
capsule. The owner would have rejected that at once; it took several rounds of bugs found in play (spins at corners,
shoves off lantern posts and wall tops in a jump) before it was replaced by the capsule.

## Product thinking
Product, segment and value decisions follow Advanced Jobs To Be Done / Next Move Theory (Ivan Zamesin). Treat new features as value hypotheses with a named riskiest assumption and the cheapest test before building.
`docs/concept-grave-quota.md` is a concept pitch kept on file (quota, rest meter, hidden infection, trap pits). It is not decided: do not build from it unless asked.

## Language
All code, comments, docs and in-game text are in English.
