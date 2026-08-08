# Canvas Collapse

**An isometric platformer where the levels are real BasePaint paintings — collapsing in the exact order they were painted.**

> BasePaint Hackathon 2026 · Track: *Art projects (games)* · Everything is [CC0](https://basepaint.xyz).

Each BasePaint canvas is painted by hundreds of people over 24 hours. Canvas Collapse
takes a day's contributions, stacks them as floating layers ordered by the time they were
painted, and drops them one by one to rebuild the finished artwork. You're a tiny character
standing on an island inside the first layer — hop through the collapsing stack, land on the
final layer alive, and your character gets painted into the completed canvas.

### Layer vs. island

- A **layer** is one time-ordered WIP slice in the vertical stack.
- An **island** is one 4-connected cluster of adjacent solid cells inside a layer.
- Empty cells are holes: the character can jump into them and fall.
- The character starts on the center cell of the largest island in layer 0, not
  necessarily at the geometric center of the canvas.

**The hook:** the level geometry *is* the collaborative art. Where you can stand is
literally where people painted. And because it's data-driven, **every past and future
BasePaint day is a free, auto-generated level.**

---

## How it plays (the loop)

1. **Intro** — the finished canvas sits flat on the XY plane.
2. **Explode** — click it; the strokes fly apart into a vertical stack of island-platforms, ordered by paint time. Free-orbit the tower to inspect it.
3. **Lock** — press Start; the camera snaps to a fixed **isometric** view and you spawn on the top (newest) island.
4. **Collapse** — islands fall to the ground on a timer, painting the canvas bottom-up.
5. **Survive** — hop across and down the stack. Don't fall into a gap; don't get crushed by an island landing from above.
6. **Finish** — reach the final island alive → the canvas completes with your character stamped on it → the next day unlocks.

Lives, power-ups, and lore are on the roadmap, not in the jam build.

---

## Tech

- **Engine:** vanilla **Three.js** (ES-module import-map, **no build step**), matching the
  zero-dependency ethos of [`zherring/basepaint-starter`](https://github.com/zherring/basepaint-starter).
- **Camera:** one `OrthographicCamera` (true isometric) + `OrbitControls` for the inspect phase.
- **Rendering:** each island is a `PlaneGeometry` textured with a transparent pixel-art PNG (`NearestFilter`, no mipmaps), stacked in Y.
- **Data:** 100% keyless. BasePaint's public GraphQL + CC0 art, decoded offline into game-ready PNGs. No accounts, no wallet, no runtime keys.

### Why not Godot

Godot is great, but wrong for *this*: its web export ships a ~40 MB wasm runtime and needs
cross-origin-isolation (`COOP`/`COEP`) headers — and `COEP: require-corp` would break the
very cross-origin `fetch()` calls this game's data depends on. Three.js reads our existing
PNG + JSON pipeline directly, deploys on GitHub Pages with no special headers, and iterates
save-→-refresh. (Godot would win for a native desktop/mobile release — not a web jam.)

---

## Run it

The dev server caches pixel-art assets for one hour while keeping HTML, JavaScript, CSS and JSON fresh. Set `JUMPAINT_CACHE=off` for a fully fresh run or `JUMPAINT_CACHE=all` for a short cache on every file.

```bash
python scripts/devserver.py 8000
```
Open <http://localhost:8000>. (Import-maps require HTTP — opening the file directly won't work.)

---

## Project structure

```
BP-VF/
├─ public/                 # the deployable game (static root, no build)
│  ├─ index.html           # import-map + canvas + boot + HUD
│  ├─ src/
│  │  ├─ config.js         # ALL tunable constants (feel lives here)
│  │  ├─ main.js           # boot, state machine, render loop
│  │  ├─ data.js           # load islands.json + pixel textures (keyless)
│  │  ├─ world.js          # scene, background, stacked island planes
│  │  ├─ camera.js         # ortho camera: flat / orbit / locked-iso
│  │  ├─ player.js         # grid-hop iso movement            (stub → Day 3)
│  │  ├─ fall.js           # collapse scheduler               (stub → Day 2)
│  │  ├─ rules.js          # crush / fall / win (pure fns)     (stub → Day 3)
│  │  └─ ending.js         # canvas rebuild + character stamp  (stub → Day 5)
│  └─ days/                # baked, game-ready levels (produced offline)
├─ scripts/
│  ├─ download_wips.py     # BasePaint GraphQL → raw per-stroke PNGs + manifest.json  (done)
│  ├─ build_islands.py     # bin strokes → 8-16 islands + masks → islands.json        (next)
│  ├─ build_diorama.py     # Blender diorama previz (marketing stills only, NOT runtime)
│  └─ generate_mock_canvas.py / preview_diorama.py
├─ data/                   # raw downloaded days (day_500, day_1086, mock_day)
└─ B1.blend                # Blender previz working file
```

---

## Data pipeline

**1. Download (done).** `scripts/download_wips.py` hits BasePaint's keyless GraphQL,
decodes every stroke's `data` hex (6-char chunks = x, y, palette-index) into a full-canvas
**transparent** PNG positioned exactly where it was painted, and writes `manifest.json`:

```jsonc
{
  "canvas":   { "day": 500, "theme": "BasePaint Office Party", "width": 256, "height": 256 },
  "palette":  ["#031741", "..."],
  "fragments": [
    { "file": "wip_0000.png", "z": 0, "mint_ts": 1734713089, "artist": "0x…", "pixels": 42, "x": 0, "y": 0, "w": 256, "h": 256 }
  ]
}
```
Real data on disk: **day 500** (436 strokes), **day 1086** (173), **mock_day** (9, for tests).

**2. Bake (next).** A day has 173–436 strokes — far too many to be individual platforms.
`build_islands.py` bins them (by **new unique coverage**, in time order) into ~12 islands,
composites each bin into one PNG, and derives a coarse `GRID_N×GRID_N` solidity **mask**
(where the art is = where you can stand):

```jsonc
// days/<day>/islands.json  (what the game actually loads)
{
  "canvas": { "day": 500, "theme": "…", "width": 256, "height": 256 },
  "palette": ["#031741", "..."],
  "grid": 16,
  "final": "final.png",
  "islands": [
    { "index": 0, "file": "island_00.png", "t0": 1734713089, "t1": 1734716400, "new_pixels": 11020, "mask": "0110…1" }
  ]
}
```

Downstream (`build_diorama.py`, `B1.blend`) is **previz only** — for reference renders and
marketing stills, never the runtime game.

---

## Roadmap (post-jam / stretch)

- Lives, respawn, power-ups
- Lore: who the character is and why it hops between canvases
- Live "today's canvas" mode (fetch + composite in the browser)
- Procedural difficulty from stroke statistics; mobile/touch controls; audio
- Mint your completed run

---

## Credits

Built on [BasePaint](https://basepaint.xyz) — collaborative on-chain pixel art on Base.
All BasePaint artwork is CC0. Reference: [`basepaint.xyz/ai.txt`](https://basepaint.xyz/ai.txt).
