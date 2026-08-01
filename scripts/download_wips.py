"""
download_wips.py  --  Descargador REAL de WIPs de un dia de BasePaint
=====================================================================
Usa el backend GraphQL de BasePaint (sin API key) para bajar TODAS las
contribuciones (strokes) de un dia y reconstruye, para cada una, un PNG
full-canvas transparente con la posicion XY absoluta (implicita en el PNG).
Produce el mismo manifest.json que consume el resto del pipeline.

Por que GraphQL y no OpenSea:
  - La imagen que sirve BasePaint/OpenSea para un WIP es un RECORTE sobre el
    color de fondo del dia, SIN offset -> no sirve para posicionar en el canvas.
  - GraphQL da `Stroke.data` con pixeles (x,y,color) ABSOLUTOS -> reconstruimos
    el fragmento en su sitio exacto, sobre fondo transparente.

Datos por fragmento:
  - z / orden        -> Stroke.timestamp (hora de minteo/pintado)
  - XY               -> decodificado de Stroke.data (implicito en el PNG)
  - tokenId del WIP  -> int(Stroke.tx, 16)   (uint256(txHash))

Uso:
    python download_wips.py --day 500 --out ../data/day_500
    python download_wips.py --day 500 --out ../data/day_500 --min-pixels 10
"""
import argparse
import json
import os
import time
import requests

GRAPHQL = "https://basepaint.xyz/api/graphql"  # se ajusta abajo con fallback
GRAPHQL_ENDPOINTS = [
    "https://graphql.basepaint.xyz",
    "https://graphql.basepaint.xyz/graphql",
]
THEME_URL = "https://basepaint.xyz/api/theme/{day}"

STROKES_QUERY = """
query Strokes($day: Int!, $after: String) {
  strokes(
    where: { canvasId: $day }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: 1000
    after: $after
  ) {
    totalCount
    items { id tx timestamp accountId pixels data }
    pageInfo { hasNextPage endCursor }
  }
}
"""


def hex_to_rgba(h):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 255)


def gql(query, variables):
    """POST a la GraphQL de BasePaint con fallback de endpoint."""
    last = None
    for ep in GRAPHQL_ENDPOINTS:
        try:
            r = requests.post(ep, json={"query": query, "variables": variables},
                              timeout=60)
            if r.status_code == 200 and "data" in r.json():
                return r.json()["data"]
            last = f"{ep} -> {r.status_code}: {r.text[:200]}"
        except Exception as e:
            last = f"{ep} -> {type(e).__name__}: {e}"
    raise RuntimeError(f"GraphQL fallo. Ultimo: {last}")


def fetch_theme(day):
    r = requests.get(THEME_URL.format(day=day), timeout=30)
    r.raise_for_status()
    d = r.json()
    return d["size"], d["palette"], d.get("theme", "")


def fetch_all_strokes(day):
    items, after = [], None
    while True:
        data = gql(STROKES_QUERY, {"day": int(day), "after": after})
        s = data["strokes"]
        items.extend(s["items"])
        if s["pageInfo"]["hasNextPage"]:
            after = s["pageInfo"]["endCursor"]
            time.sleep(0.2)
        else:
            break
    # orden estable por timestamp (y por id para desempatar)
    items.sort(key=lambda it: (int(it["timestamp"]), str(it["id"])))
    return items


def decode_stroke_to_png(data_hex, size, palette_rgba, out_path):
    """Reconstruye un PNG size x size transparente con los pixeles del stroke."""
    from PIL import Image
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    px = img.load()
    h = data_hex[2:] if data_hex.startswith("0x") else data_hex
    n = 0
    for i in range(0, len(h) - 5, 6):
        x = int(h[i:i + 2], 16)
        y = int(h[i + 2:i + 4], 16)
        c = int(h[i + 4:i + 6], 16)
        if 0 <= x < size and 0 <= y < size and c < len(palette_rgba):
            px[x, y] = palette_rgba[c]
            n += 1
    img.save(out_path)
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--day", type=int, required=True, help="numero de dia/canvas")
    ap.add_argument("--out", default=None, help="carpeta de salida")
    ap.add_argument("--min-pixels", type=int, default=0,
                    help="descarta fragmentos con menos de N pixeles")
    args = ap.parse_args()

    out = os.path.abspath(args.out or f"../data/day_{args.day}")
    os.makedirs(out, exist_ok=True)

    print(f"[1/3] tema/paleta del dia {args.day} ...")
    size, palette_hex, theme = fetch_theme(args.day)
    palette_rgba = [hex_to_rgba(c) for c in palette_hex]
    print(f"      '{theme}'  size={size}  colores={len(palette_hex)}")

    print(f"[2/3] descargando contribuciones (strokes) ...")
    strokes = fetch_all_strokes(args.day)
    print(f"      {len(strokes)} contribuciones")

    print(f"[3/3] reconstruyendo PNGs full-canvas transparentes ...")
    manifest = {
        "canvas": {"day": args.day, "theme": theme,
                   "width": size, "height": size, "source": "basepaint-graphql"},
        "palette": palette_hex,
        "fragments": [],
    }
    z = 0
    kept = skipped = 0
    for st in strokes:
        if int(st["pixels"]) < args.min_pixels:
            skipped += 1
            continue
        fname = f"wip_{z:04d}.png"
        npx = decode_stroke_to_png(st["data"], size, palette_rgba,
                                   os.path.join(out, fname))
        manifest["fragments"].append({
            "file": fname,
            "z": z,
            "mint_ts": int(st["timestamp"]),
            "artist": st["accountId"],
            "tx": st["tx"],
            "token_id": str(int(st["tx"], 16)),
            "pixels": int(st["pixels"]),
            "x": 0, "y": 0, "w": size, "h": size,
        })
        z += 1
        kept += 1

    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2, ensure_ascii=False)

    print(f"[ok] {kept} fragmentos guardados"
          + (f" ({skipped} descartados por --min-pixels)" if skipped else "")
          + f" -> {out}")


if __name__ == "__main__":
    main()
