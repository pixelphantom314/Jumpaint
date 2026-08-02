"""Apply manual review folder decisions to a WIP catalog.

The review folder is authoritative: present numeric PNGs qualify; absent PNGs
are discarded. The proposed rules are intentionally recorded as a candidate
model, not as a replacement for human review.
"""
import argparse
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def proposed_qualifies(f):
    compact = (
        f["pixels"] >= 300
        and f["largest_component"] >= 190
        and f["bbox_fill"] >= 0.27
        and not (f["touches_canvas_edge"] and f["components_4"] <= 10 and f["pixels"] < 1000)
    )
    patterned = (
        f["pixels"] >= 2500
        and f["components_4"] >= 50
        and f["largest_component"] >= 100
    )
    coherent_detail = (
        f["largest_component"] >= 1500
        and f["largest_component_ratio"] >= 0.90
        and f["components_4"] <= 40
        and not f["touches_canvas_edge"]
    )
    return compact or patterned or coherent_detail


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--day", type=int, required=True)
    ap.add_argument("--data", default=os.path.join(ROOT, "data"))
    args = ap.parse_args()

    folder = os.path.join(os.path.abspath(args.data), f"day_{args.day}")
    catalog_path = os.path.join(folder, "wip_catalog.json")
    review_dir = os.path.join(folder, "review_wips")
    with open(catalog_path, encoding="utf-8") as fh:
        catalog = json.load(fh)

    reviewed_ids = {
        int(os.path.splitext(name)[0])
        for name in os.listdir(review_dir)
        if name.lower().endswith(".png") and os.path.splitext(name)[0].isdigit()
    }
    proposed_ids = set()
    for wip in catalog["wips"]:
        wip["human_qualifies"] = wip["id"] in reviewed_ids
        wip["review_source"] = "review_wips/{}.png".format(wip["id"])
        if proposed_qualifies(wip["features"]):
            proposed_ids.add(wip["id"])

    manual_ids = sorted(reviewed_ids)
    discarded_ids = sorted({w["id"] for w in catalog["wips"]} - reviewed_ids)
    disagreements = sorted(proposed_ids.symmetric_difference(reviewed_ids))
    catalog["qualification"] = {
        "status": "manual-reviewed",
        "rules_version": 1,
        "manual_source": "review_wips/ (present PNG = qualified)",
        "manual_qualified_count": len(manual_ids),
        "manual_discarded_count": len(discarded_ids),
        "proposed_rules_match_count": len(proposed_ids & reviewed_ids),
        "proposed_rules_disagreement_ids": disagreements,
        "rules": {
            "compact": "pixels >= 300 AND largest_component >= 190 AND bbox_fill >= 0.27, excluding small edge fragments",
            "patterned": "pixels >= 2500 AND components_4 >= 50 AND largest_component >= 100",
            "coherent_detail": "largest_component >= 1500 AND largest_component_ratio >= 0.90 AND components_4 <= 40 AND not touching canvas edge",
        },
        "note": "Rules fit this manual review; validate them on another day before treating them as universal.",
    }
    with open(catalog_path, "w", encoding="utf-8") as fh:
        json.dump(catalog, fh, indent=2, ensure_ascii=False)

    print(f"[ok] manual qualified: {len(manual_ids)}")
    print(f"     manual discarded: {len(discarded_ids)}")
    print(f"     proposed disagreements: {disagreements}")


if __name__ == "__main__":
    main()
