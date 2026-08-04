"""Build a reviewable, stable catalog of every WIP in a downloaded day.

The catalog deliberately separates three decisions:
  1. measured features (automatic and reproducible),
  2. human qualification (manual review),
  3. level selection (later combinations of qualified WIP ids).

Usage:
    python scripts/catalog_wips.py --day 1086 --init-review
    python scripts/catalog_wips.py --day 1086 --reviewed-only --png-only

Outputs:
    data/day_1086/wip_catalog.json
    data/day_1086/wip_catalog.csv
    data/day_1086/wip_catalog.png
"""
import argparse
import csv
import json
import os
import shutil
from collections import deque

from PIL import Image, ImageChops, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def alpha_mask(path):
    return Image.open(path).convert("RGBA").getchannel("A").point(
        lambda a: 255 if a > 0 else 0
    )


def component_stats(mask):
    w, h = mask.size
    px = mask.load()
    seen = bytearray(w * h)
    components = []
    for y in range(h):
        for x in range(w):
            i = y * w + x
            if seen[i] or not px[x, y]:
                continue
            seen[i] = 1
            q = deque([(x, y)])
            count = 0
            while q:
                cx, cy = q.popleft()
                count += 1
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = cx + dx, cy + dy
                    if 0 <= nx < w and 0 <= ny < h:
                        ni = ny * w + nx
                        if not seen[ni] and px[nx, ny]:
                            seen[ni] = 1
                            q.append((nx, ny))
            components.append(count)
    components.sort(reverse=True)
    return components


def features(mask, previous):
    w, h = mask.size
    pixels = sum(mask.histogram()[1:])
    bbox = mask.getbbox()
    if bbox:
        x0, y0, x1, y1 = bbox
        bbox_area = (x1 - x0) * (y1 - y0)
        bbox_data = {"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}
        bbox_fill = pixels / bbox_area if bbox_area else 0
    else:
        bbox_data = None
        bbox_fill = 0
    comps = component_stats(mask) if pixels else []
    new_pixels = sum(ImageChops.subtract(mask, previous).histogram()[1:])
    return {
        "pixels": pixels,
        "new_pixels": new_pixels,
        "bbox": bbox_data,
        "bbox_fill": round(bbox_fill, 4),
        "components_4": len(comps),
        "largest_component": comps[0] if comps else 0,
        "largest_component_ratio": round((comps[0] / pixels) if pixels else 0, 4),
        "touches_canvas_edge": bool(bbox and (bbox[0] == 0 or bbox[1] == 0 or bbox[2] == w or bbox[3] == h)),
    }


def make_contact_sheet(entries, folder, out_path, layer_by_wip=None):
    thumb = 96
    label_h = 20
    cols = 10
    rows = (len(entries) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * thumb, rows * (thumb + label_h)), (30, 39, 53, 255))
    draw = ImageDraw.Draw(sheet)
    for i, entry in enumerate(entries):
        x = (i % cols) * thumb
        y = (i // cols) * (thumb + label_h)
        img = Image.open(os.path.join(folder, entry["file"])).convert("RGBA")
        img.thumbnail((thumb, thumb), Image.Resampling.NEAREST)
        sheet.alpha_composite(img, (x + (thumb - img.width) // 2, y + (thumb - img.height) // 2))
        label = str(entry["id"])
        if layer_by_wip is not None and entry["id"] in layer_by_wip:
            label = f"WIP {entry['id']} / L{layer_by_wip[entry['id']]}"
        draw.text((x + 3, y + thumb), label, fill=(253, 224, 71, 255))
    sheet.save(out_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--day", type=int, required=True)
    ap.add_argument("--data", default=os.path.join(ROOT, "data"))
    ap.add_argument("--init-review", action="store_true",
                    help="copy source WIPs into review_wips/<id>.png")
    ap.add_argument("--reviewed-only", action="store_true",
                    help="build the contact sheet from WIPs present in review_wips/")
    ap.add_argument("--png-only", action="store_true",
                    help="write only the contact sheet; preserve existing JSON/CSV catalog files")
    args = ap.parse_args()

    folder = os.path.join(os.path.abspath(args.data), f"day_{args.day}")
    manifest_path = os.path.join(folder, "manifest.json")
    with open(manifest_path, encoding="utf-8") as fh:
        manifest = json.load(fh)

    entries = []
    review_dir = os.path.join(folder, "review_wips")
    if args.init_review:
        os.makedirs(review_dir, exist_ok=True)
    previous = Image.new("L", (manifest["canvas"]["width"], manifest["canvas"]["height"]), 0)
    for stable_id, fragment in enumerate(manifest["fragments"]):
        path = os.path.join(folder, fragment["file"])
        if args.init_review:
            shutil.copyfile(path, os.path.join(review_dir, f"{stable_id}.png"))
        mask = alpha_mask(path)
        item = {
            "id": stable_id,
            "file": fragment["file"],
            "order": stable_id,
            "timestamp": fragment.get("mint_ts"),
            "artist": fragment.get("artist"),
            "features": features(mask, previous),
            "human_qualifies": None,
            "selected_in_levels": [],
            "notes": "",
        }
        entries.append(item)
        previous = ImageChops.lighter(previous, mask)

    catalog = {
        "schema": "wip-catalog-v1",
        "day": args.day,
        "canvas": manifest["canvas"],
        "source_manifest": "manifest.json",
        "qualification": {
            "status": "manual-review-pending",
            "rules_version": 0,
            "rules": {},
            "notes": "Set human_qualifies after visual review. Do not use automatic suggestions as final decisions.",
        },
        "levels": [],
        "wips": entries,
    }
    if not args.png_only:
        with open(os.path.join(folder, "wip_catalog.json"), "w", encoding="utf-8") as fh:
            json.dump(catalog, fh, indent=2, ensure_ascii=False)

    if not args.png_only:
        csv_fields = ["id", "file", "order", "timestamp", "pixels", "new_pixels",
                      "bbox_fill", "components_4", "largest_component",
                      "largest_component_ratio", "touches_canvas_edge"]
        with open(os.path.join(folder, "wip_catalog.csv"), "w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=csv_fields)
            writer.writeheader()
            for item in entries:
                row = {key: item.get(key, "") for key in ("id", "file", "order", "timestamp")}
                row.update(item["features"])
                writer.writerow({key: row.get(key, "") for key in csv_fields})

    if args.reviewed_only:
        reviewed_ids = {
            int(os.path.splitext(name)[0])
            for name in os.listdir(review_dir)
            if name.lower().endswith(".png") and os.path.splitext(name)[0].isdigit()
        }
        sheet_entries = [entry for entry in entries if entry["id"] in reviewed_ids]
    else:
        sheet_entries = entries
    layer_by_wip = (
        {entry["id"]: layer for layer, entry in enumerate(sheet_entries)}
        if args.reviewed_only else None
    )
    make_contact_sheet(
        sheet_entries,
        folder,
        os.path.join(folder, "wip_catalog.png"),
        layer_by_wip=layer_by_wip,
    )
    print(f"[ok] catalogued {len(entries)} WIPs; contact sheet contains {len(sheet_entries)}")
    if not args.png_only:
        print(f"     JSON: {os.path.join(folder, 'wip_catalog.json')}")
        print(f"     CSV:  {os.path.join(folder, 'wip_catalog.csv')}")
    print(f"     sheet:{os.path.join(folder, 'wip_catalog.png')}")
    if args.init_review:
        print(f"     review:{review_dir}\\<id>.png")


if __name__ == "__main__":
    main()
