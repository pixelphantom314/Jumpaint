"""
build_islands.py  --  Bake a downloaded BasePaint day into game-ready islands.
================================================================================
Reads   data/day_<day>/manifest.json  + wip_*.png   (per-stroke transparent PNGs
        produced by download_wips.py)
Writes  public/days/<day>/{islands.json, island_KK.png, final.png}
        (the ONLY day data the game loads at runtime)

Binning strategy: coverage-weighted, time-ordered.
  - Each stroke is scored by the NEW canvas pixels it first covers (not raw
    pixels, which over-weight repaint), so every island adds a roughly equal
    chunk of *visible* progress.
  - Greedy sweep in time order; close a bin when it hits total_new / K.
  - Composite each bin's PNGs (later over earlier) into one island texture.
  - Derive a GRID_N x GRID_N walkable "mask" qualified two ways so an island is
    a real PLATFORM, not scattered specks:
      * density  — a cell counts as solid only with >= min_cell_pixels of paint;
      * adjacency — a cell is standable only if it belongs to a connected cluster
        of >= min_platform cells (dispersed cells are dropped).
    Then dilate + fill enclosed holes so the qualified platform is comfortable.
  - LAYER qualification (--min-layer-fill): a whole layer is dropped if its solid
    fill ratio is too low (a hollow-island of mostly outlines). Its strokes roll
    forward into the next solid-enough layer, so no art is lost and the island the
    player spawns on is solid, not hollow.

Pure Pillow, no numpy. Run from the repo root:
    python scripts/build_islands.py --day 1086 --islands 30
"""
import argparse
import json
import os

from PIL import Image, ImageChops

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def binarize_alpha(img_rgba):
    """Alpha channel -> 'L' image, 255 where painted, 0 elsewhere."""
    return img_rgba.getchannel("A").point(lambda a: 255 if a > 0 else 0)


def painted_count(mask_l):
    """Count of non-zero pixels in a binary 'L' mask (C-speed histogram)."""
    return sum(mask_l.histogram()[1:])


def fill_holes(cells, n):
    """Fill enclosed holes: any unpainted cell not reachable from the border
    becomes solid, so each island reads/behaves as ONE solid platform (only
    genuine outer gaps stay as holes)."""
    outside = [[False] * n for _ in range(n)]
    stack = []
    for i in range(n):
        for (y, x) in ((0, i), (n - 1, i), (i, 0), (i, n - 1)):
            if cells[y][x] == 0 and not outside[y][x]:
                outside[y][x] = True
                stack.append((y, x))
    while stack:
        y, x = stack.pop()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < n and 0 <= nx < n and cells[ny][nx] == 0 and not outside[ny][nx]:
                outside[ny][nx] = True
                stack.append((ny, nx))
    return [[1 if (cells[y][x] == 1 or not outside[y][x]) else 0
             for x in range(n)] for y in range(n)]


def cell_pixel_counts(alpha_bin, n):
    """Exact painted-pixel count per grid cell (C-speed histogram per block)."""
    w, h = alpha_bin.size
    cw, ch = w // n, h // n
    counts = [[0] * n for _ in range(n)]
    for gy in range(n):
        top = gy * ch
        for gx in range(n):
            block = alpha_bin.crop((gx * cw, top, gx * cw + cw, top + ch))
            counts[gy][gx] = sum(block.histogram()[1:])  # non-zero (painted) pixels
    return counts


def connected_components(cells, n, diag=True):
    """Label connected components of solid (1) cells. Returns a list of components,
    each a list of (y, x). diag=True uses 8-neighbour adjacency, else 4-neighbour."""
    nbrs = (((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1))
            if diag else ((-1, 0), (1, 0), (0, -1), (0, 1)))
    seen = [[False] * n for _ in range(n)]
    comps = []
    for y in range(n):
        for x in range(n):
            if not cells[y][x] or seen[y][x]:
                continue
            stack, comp = [(y, x)], []
            seen[y][x] = True
            while stack:
                cy, cx = stack.pop()
                comp.append((cy, cx))
                for dy, dx in nbrs:
                    ny, nx = cy + dy, cx + dx
                    if 0 <= ny < n and 0 <= nx < n and cells[ny][nx] and not seen[ny][nx]:
                        seen[ny][nx] = True
                        stack.append((ny, nx))
            comps.append(comp)
    return comps


def keep_platforms(cells, n, min_size, diag=True):
    """Adjacency qualification: keep only solid cells that belong to a connected
    cluster of at least `min_size` cells. Dispersed specks (which don't form a
    platform) are dropped. Returns (new_cells, kept_components)."""
    kept = [c for c in connected_components(cells, n, diag) if len(c) >= min_size]
    out = [[0] * n for _ in range(n)]
    for comp in kept:
        for (y, x) in comp:
            out[y][x] = 1
    return out, kept


def build_grid_mask(island_rgba, grid_n, min_cell_pixels, min_platform, dilate, fill, diag=True):
    """Downsample coverage to a grid_n x grid_n PLATFORM mask, qualified by both
    density (>= min_cell_pixels painted pixels per cell) AND adjacency (a cell is
    standable only if it belongs to a connected cluster of >= min_platform cells).
    Returns (flat_mask, cells, stats)."""
    a = binarize_alpha(island_rgba)
    counts = cell_pixel_counts(a, grid_n)
    # (1) density — a cell needs real paint, not one stray pixel
    cells = [[1 if counts[y][x] >= min_cell_pixels else 0 for x in range(grid_n)]
             for y in range(grid_n)]
    # (2) adjacency — drop dispersed cells that don't build a platform
    cells, _ = keep_platforms(cells, grid_n, min_platform, diag)
    # (3) pad + fill so the qualified platform is comfortably standable
    if dilate:
        cells = dilate_grid(cells, grid_n)
    if fill:
        cells = fill_holes(cells, grid_n)
    comps = connected_components(cells, grid_n, diag)
    largest = max(comps, key=len, default=[])
    spawn = None
    if largest:
        center_y = sum(y for y, x in largest) / len(largest)
        center_x = sum(x for y, x in largest) / len(largest)
        sy, sx = max(largest, key=lambda p: (
            counts[p[0]][p[1]],
            -((p[1] - center_x) ** 2 + (p[0] - center_y) ** 2),
        ))
        spawn = {"gx": sx, "gy": sy, "island_size": len(largest)}
    stats = {
        "largest_platform": max((len(c) for c in comps), default=0),
        "platforms": len(comps),
        "spawn": spawn,
    }
    flat = "".join(str(cells[y][x]) for y in range(grid_n) for x in range(grid_n))
    return flat, cells, stats


def dilate_grid(cells, n):
    """8-neighbour dilation so a single painted cell stays reachable."""
    out = [[0] * n for _ in range(n)]
    for y in range(n):
        for x in range(n):
            if not cells[y][x]:
                continue
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < n and 0 <= nx < n:
                        out[ny][nx] = 1
    return out


def solid_cells(cells):
    return sum(v for row in cells for v in row)


def bake(day, data_dir, out_root, k, grid_n, dilate, fill, min_cell_pixels, min_platform, diag,
<<<<<<< HEAD
         min_layer_fill, layer_mode, selected_ids=None, output_day=None):
=======
         min_layer_fill, layer_mode):
>>>>>>> 4f31eba553e8e8f80840bf52ef125793933a93cb
    day_dir = os.path.join(data_dir, f"day_{day}")
    manifest = json.load(open(os.path.join(day_dir, "manifest.json"), encoding="utf-8"))
    cv = manifest["canvas"]
    w, h = cv["width"], cv["height"]
    total_cells = w * h

    frags = sorted(manifest["fragments"], key=lambda f: (f["mint_ts"], f["z"]))
    if selected_ids is not None:
        frags = [f for i, f in enumerate(frags) if i in selected_ids]
    print(f"[1/4] day {day} '{cv.get('theme','')}'  {w}x{h}  {len(frags)} strokes")

    # --- score each stroke by NEW coverage (time order) ---
    cum = Image.new("L", (w, h), 0)
    scored = []
    for f in frags:
        img = Image.open(os.path.join(day_dir, f["file"])).convert("RGBA")
        mask = binarize_alpha(img)
        new = ImageChops.subtract(mask, cum)          # 255 only where newly painted
        nc = painted_count(new)
        cum = ImageChops.lighter(cum, mask)           # accumulate coverage
        scored.append({"f": f, "img": img, "new": nc})
    total_new = sum(s["new"] for s in scored) or 1
    coverage = painted_count(cum)
    print(f"[2/4] new-coverage total {total_new}px  "
          f"final coverage {coverage}/{total_cells} "
          f"({100*coverage/total_cells:.1f}%)")

    # --- bin into EXACTLY k islands ---
    # Coverage-balanced where possible, but guaranteed to produce k bins:
    # a dynamic remaining-budget target adapts to chunky strokes, and a forcing
    # rule reserves >=1 stroke for every bin still to be opened.
    n = len(scored)
    k = min(k, n)
    bins, cur, acc = [], [], 0
    remaining_new = float(total_new)
    for idx, s in enumerate(scored):
        cur.append(s)
        acc += s["new"]
        remaining_new -= s["new"]              # coverage of strokes after this one
        if len(bins) >= k - 1:
            continue                            # last bin takes the rest
        bins_left_incl_cur = k - len(bins)
        fair_share = (acc + remaining_new) / bins_left_incl_cur
        strokes_left = n - idx - 1
        must_close = strokes_left <= (k - len(bins) - 1)  # keep a stroke per remaining bin
        if acc >= fair_share or must_close:
            bins.append(cur)
            cur, acc = [], 0
    if cur:
        bins.append(cur)
    print(f"[3/4] binned into {len(bins)} islands "
          f"(strokes/island: {min(len(b) for b in bins)}-{max(len(b) for b in bins)})")

    # --- composite islands + masks + final canvas ---
    out_dir = os.path.join(out_root, str(output_day if output_day is not None else day))
    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if old.startswith("island_") and old.endswith(".png"):
            os.remove(os.path.join(out_dir, old))

    total_grid = grid_n * grid_n
    final = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    islands = []
    seg = None                       # merge-mode accumulator (strokes since last kept)
    seg_t0 = seg_strokes = seg_new = 0
    dropped = 0
    for b in bins:
        delta = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        for s in b:
            delta = Image.alpha_composite(delta, s["img"])
            final = Image.alpha_composite(final, s["img"])
        b_strokes = len(b)
        b_new = sum(s["new"] for s in b)

        if layer_mode == "merge":
            if seg is None:
                seg = Image.new("RGBA", (w, h), (0, 0, 0, 0))
                seg_t0 = b[0]["f"]["mint_ts"]
                seg_strokes = seg_new = 0
            seg = Image.alpha_composite(seg, delta)
            seg_strokes += b_strokes
            seg_new += b_new
            texture, t0, strokes, new_px = seg, seg_t0, seg_strokes, seg_new
        else:  # discard
            texture, t0, strokes, new_px = delta, b[0]["f"]["mint_ts"], b_strokes, b_new

        # WALKABILITY = cumulative canvas-so-far (`final`) -> nested & climbable.
        flat, cells, stats = build_grid_mask(
            final, grid_n, min_cell_pixels, min_platform, dilate, fill, diag)
<<<<<<< HEAD
        visible_flat, _, visible_stats = build_grid_mask(
            texture, grid_n, min_cell_pixels, min_platform, dilate, fill, diag)
        visible_spawn = visible_stats["spawn"] or stats["spawn"]
=======
>>>>>>> 4f31eba553e8e8f80840bf52ef125793933a93cb
        coverage = solid_cells(cells) / total_grid

        # LAYER qualification: a mostly-hollow layer does not become a platform.
        #   merge   -> its strokes roll into the NEXT kept layer (no art lost)
        #   discard -> dropped entirely as an island (strokes stay in the
        #              cumulative walkable footprint + final canvas, not shown)
        if coverage < min_layer_fill:
            dropped += 1
            continue

        idx = len(islands)
        fname = f"island_{idx:02d}.png"
        texture.save(os.path.join(out_dir, fname))
        islands.append({
            "index": idx,
            "file": fname,
            "t0": t0,
            "t1": b[-1]["f"]["mint_ts"],
            "strokes": strokes,
            "new_pixels": new_px,
            "coverage": round(coverage, 3),
            "solid_cells": solid_cells(cells),
            "largest_platform": stats["largest_platform"],
            "platforms": stats["platforms"],
            "spawn": visible_spawn,
            "visual_mask": visible_flat,
            "mask": flat,
        })
        seg = None

    # fallback: threshold so high nothing qualified -> keep the finished canvas
    if not islands:
        flat, cells, stats = build_grid_mask(
            final, grid_n, min_cell_pixels, min_platform, dilate, fill, diag)
        final.save(os.path.join(out_dir, "island_00.png"))
        islands.append({
            "index": 0, "file": "island_00.png",
            "t0": bins[0][0]["f"]["mint_ts"], "t1": bins[-1][-1]["f"]["mint_ts"],
            "strokes": sum(len(b) for b in bins),
            "new_pixels": sum(s["new"] for b in bins for s in b),
            "coverage": round(solid_cells(cells) / total_grid, 3),
            "solid_cells": solid_cells(cells),
            "largest_platform": stats["largest_platform"],
<<<<<<< HEAD
            "platforms": stats["platforms"], "spawn": stats["spawn"],
            "visual_mask": flat, "mask": flat,
=======
            "platforms": stats["platforms"], "mask": flat,
>>>>>>> 4f31eba553e8e8f80840bf52ef125793933a93cb
        })
        dropped = len(bins) - 1

    final.save(os.path.join(out_dir, "final.png"))

    out = {
        "canvas": {k2: cv.get(k2) for k2 in ("day", "theme", "width", "height")},
        "palette": manifest.get("palette", []),
        "grid": grid_n,
        "dilated": bool(dilate),
        "qualify": {"min_cell_pixels": min_cell_pixels,
                    "min_platform": min_platform,
                    "connectivity": 8 if diag else 4,
                    "min_layer_fill": min_layer_fill,
                    "layer_mode": layer_mode},
        "final": "final.png",
        "islands": islands,
    }
    with open(os.path.join(out_dir, "islands.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False)

    covs = [i["coverage"] for i in islands]
    print(f"[4/4] wrote {len(islands)} playable islands + final.png -> {out_dir}")
    print(f"      cell/platform qualify: cell>={min_cell_pixels}px, platform>={min_platform} "
          f"connected cells ({'8' if diag else '4'}-adj)")
    if min_layer_fill > 0:
        verb = "merged forward" if layer_mode == "merge" else "discarded"
        print(f"      layer qualify: fill>={min_layer_fill:.0%} ({layer_mode}) -> {dropped} "
              f"hollow layer(s) {verb} ({len(bins)} bins -> {len(islands)} islands)")
    print(f"      kept fill: {min(covs):.0%}-{max(covs):.0%}   "
          f"platform size: {min(i['largest_platform'] for i in islands)}-"
          f"{max(i['largest_platform'] for i in islands)} cells")
    return out_dir


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--day", type=int, required=True)
    ap.add_argument("--islands", type=int, default=30, help="K target islands (bins)")
    ap.add_argument("--grid", type=int, default=16, help="gameplay super-cells per axis")
    ap.add_argument("--no-dilate", action="store_true", help="disable mask dilation")
    ap.add_argument("--no-fill", action="store_true", help="disable enclosed-hole filling")
    ap.add_argument("--min-cell-pixels", type=int, default=4,
                    help="painted pixels a cell needs to count as solid (density)")
    ap.add_argument("--min-platform", type=int, default=4,
                    help="min connected cells to qualify as a standable platform (adjacency)")
    ap.add_argument("--conn", type=int, choices=(4, 8), default=8,
                    help="cell adjacency for connectivity (4 or 8)")
    ap.add_argument("--min-layer-fill", type=float, default=0.0,
                    help="disqualify a whole layer whose solid fill ratio is below this "
                         "(0..1). e.g. 0.6 drops hollow early layers 0-1")
    ap.add_argument("--layer-mode", choices=("merge", "discard"), default="merge",
                    help="what to do with a disqualified layer: 'merge' its strokes into "
                         "the next kept layer, or 'discard' it as a separate island")
    ap.add_argument("--data", default=os.path.join(REPO_ROOT, "data"))
    ap.add_argument("--out", default=os.path.join(REPO_ROOT, "public", "days"))
    ap.add_argument("--catalog", default=None,
                    help="WIP catalog; human_qualifies=true selects reviewed WIPs")
    ap.add_argument("--out-day", default=None,
                    help="separate output folder name, e.g. 1086_review53")
    args = ap.parse_args()

    selected_ids = None
    if args.catalog:
        with open(args.catalog, encoding="utf-8") as fh:
            catalog = json.load(fh)
        selected_ids = {
            int(w["id"]) for w in catalog["wips"] if w.get("human_qualifies") is True
        }
        print(f"[review] selected {len(selected_ids)} manually qualified WIPs")

    bake(args.day, args.data, args.out, args.islands, args.grid,
         not args.no_dilate, not args.no_fill,
         args.min_cell_pixels, args.min_platform, args.conn == 8,
<<<<<<< HEAD
         args.min_layer_fill, args.layer_mode, selected_ids, args.out_day)
=======
         args.min_layer_fill, args.layer_mode)
>>>>>>> 4f31eba553e8e8f80840bf52ef125793933a93cb


if __name__ == "__main__":
    main()
