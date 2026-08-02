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
    stats = {
        "largest_platform": max((len(c) for c in comps), default=0),
        "platforms": len(comps),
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


def bake(day, data_dir, out_root, k, grid_n, dilate, fill, min_cell_pixels, min_platform, diag):
    day_dir = os.path.join(data_dir, f"day_{day}")
    manifest = json.load(open(os.path.join(day_dir, "manifest.json"), encoding="utf-8"))
    cv = manifest["canvas"]
    w, h = cv["width"], cv["height"]
    total_cells = w * h

    frags = sorted(manifest["fragments"], key=lambda f: (f["mint_ts"], f["z"]))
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
    out_dir = os.path.join(out_root, str(day))
    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if old.startswith("island_") and old.endswith(".png"):
            os.remove(os.path.join(out_dir, old))

    final = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    islands = []
    for i, b in enumerate(bins):
        isl = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        for s in b:
            isl = Image.alpha_composite(isl, s["img"])
            final = Image.alpha_composite(final, s["img"])
        fname = f"island_{i:02d}.png"
        isl.save(os.path.join(out_dir, fname))
        # Texture is this bin's delta (distinct look); WALKABILITY comes from the
        # cumulative canvas-so-far (`final`), so each island's footprint is a
        # superset of the one below -> a straight-up climb path always exists.
        flat, cells, stats = build_grid_mask(
            final, grid_n, min_cell_pixels, min_platform, dilate, fill, diag)
        islands.append({
            "index": i,
            "file": fname,
            "t0": b[0]["f"]["mint_ts"],
            "t1": b[-1]["f"]["mint_ts"],
            "strokes": len(b),
            "new_pixels": sum(s["new"] for s in b),
            "solid_cells": solid_cells(cells),
            "largest_platform": stats["largest_platform"],
            "platforms": stats["platforms"],
            "mask": flat,
        })
    final.save(os.path.join(out_dir, "final.png"))

    out = {
        "canvas": {k2: cv.get(k2) for k2 in ("day", "theme", "width", "height")},
        "palette": manifest.get("palette", []),
        "grid": grid_n,
        "dilated": bool(dilate),
        "qualify": {"min_cell_pixels": min_cell_pixels,
                    "min_platform": min_platform,
                    "connectivity": 8 if diag else 4},
        "final": "final.png",
        "islands": islands,
    }
    with open(os.path.join(out_dir, "islands.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False)

    unqualified = [isl for isl in islands if isl["largest_platform"] < min_platform]
    print(f"[4/4] wrote {len(islands)} islands + final.png -> {out_dir}")
    print(f"      qualification: cell>={min_cell_pixels}px, platform>={min_platform} "
          f"connected cells ({'8' if diag else '4'}-adj)")
    print(f"      platform size: "
          f"{min(i['largest_platform'] for i in islands)}-"
          f"{max(i['largest_platform'] for i in islands)} cells "
          f"(median {sorted(i['largest_platform'] for i in islands)[len(islands)//2]})")
    if unqualified:
        print(f"      note: {len(unqualified)} island(s) have NO qualifying platform "
              f"(indices {[t['index'] for t in unqualified]}) — dispersed only.")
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
    ap.add_argument("--data", default=os.path.join(REPO_ROOT, "data"))
    ap.add_argument("--out", default=os.path.join(REPO_ROOT, "public", "days"))
    args = ap.parse_args()

    bake(args.day, args.data, args.out, args.islands, args.grid,
         not args.no_dilate, not args.no_fill,
         args.min_cell_pixels, args.min_platform, args.conn == 8)


if __name__ == "__main__":
    main()
