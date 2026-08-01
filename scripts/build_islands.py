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
  - Derive a GRID_N x GRID_N solidity "mask" (a super-cell is solid if any
    pixel in it is painted) -> where the art is == where you can stand.
  - Dilate the mask by one cell so lone strokes are still standable.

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


def build_grid_mask(island_rgba, grid_n, dilate, fill):
    """Downsample the island's coverage to a grid_n x grid_n solidity grid."""
    a = binarize_alpha(island_rgba)
    small = a.resize((grid_n, grid_n), Image.BOX)  # any painted px in a cell -> >0
    cells = [[1 if small.getpixel((x, y)) > 0 else 0 for x in range(grid_n)]
             for y in range(grid_n)]
    if dilate:
        cells = dilate_grid(cells, grid_n)
    if fill:
        cells = fill_holes(cells, grid_n)
    # row-major flatten -> "0110...1"
    return "".join(str(cells[y][x]) for y in range(grid_n) for x in range(grid_n)), cells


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


def bake(day, data_dir, out_root, k, grid_n, dilate, fill):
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
        flat, cells = build_grid_mask(final, grid_n, dilate, fill)
        islands.append({
            "index": i,
            "file": fname,
            "t0": b[0]["f"]["mint_ts"],
            "t1": b[-1]["f"]["mint_ts"],
            "strokes": len(b),
            "new_pixels": sum(s["new"] for s in b),
            "solid_cells": solid_cells(cells),
            "mask": flat,
        })
    final.save(os.path.join(out_dir, "final.png"))

    out = {
        "canvas": {k2: cv.get(k2) for k2 in ("day", "theme", "width", "height")},
        "palette": manifest.get("palette", []),
        "grid": grid_n,
        "dilated": bool(dilate),
        "final": "final.png",
        "islands": islands,
    }
    with open(os.path.join(out_dir, "islands.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False)

    thin = [isl for isl in islands if isl["solid_cells"] <= 1]
    print(f"[4/4] wrote {len(islands)} islands + final.png -> {out_dir}")
    if thin:
        print(f"      note: {len(thin)} island(s) have <=1 standable cell "
              f"(indices {[t['index'] for t in thin]}) — fine for viewing, "
              f"tune for playability later.")
    return out_dir


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--day", type=int, required=True)
    ap.add_argument("--islands", type=int, default=30, help="K target islands (bins)")
    ap.add_argument("--grid", type=int, default=16, help="gameplay super-cells per axis")
    ap.add_argument("--no-dilate", action="store_true", help="disable mask dilation")
    ap.add_argument("--no-fill", action="store_true", help="disable enclosed-hole filling")
    ap.add_argument("--data", default=os.path.join(REPO_ROOT, "data"))
    ap.add_argument("--out", default=os.path.join(REPO_ROOT, "public", "days"))
    args = ap.parse_args()

    bake(args.day, args.data, args.out, args.islands, args.grid,
         not args.no_dilate, not args.no_fill)


if __name__ == "__main__":
    main()
