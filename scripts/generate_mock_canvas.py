"""
generate_mock_canvas.py
------------------------
Genera un canvas de BasePaint SINTETICO para probar el concepto de diorama
antes de tener la descarga real conectada.

Produce, dentro de --out:
  - wip_000.png ... wip_00N.png : cada "WIP" es una imagen del TAMANO COMPLETO
    del canvas, con solo la contribucion de ese "artista" y el resto transparente.
    (Asi la posicion XY queda implicita en el propio PNG, igual que en los WIP
     reales de BasePaint.)
  - manifest.json : metadatos por fragmento. Este es el CONTRATO DE DATOS que
    tambien producira el descargador real; el resto del pipeline solo lee esto.

El orden de minteo (indice mint) = coordenada Z en el diorama.

Uso:
    python generate_mock_canvas.py --out ../data/mock_day --size 64
"""
import argparse
import json
import os
from PIL import Image, ImageDraw

# ----------------------------------------------------------------------------
# Utilidades
# ----------------------------------------------------------------------------

def blank(size):
    """Lienzo RGBA transparente de size x size."""
    return Image.new("RGBA", (size, size), (0, 0, 0, 0))


def stamp_bitmap(img, ox, oy, rows, palette):
    """Dibuja un bitmap ASCII (lista de strings) en img con esquina en (ox,oy).
    Cada caracter != ' ' se busca en palette -> color RGBA."""
    px = img.load()
    for j, row in enumerate(rows):
        for i, ch in enumerate(row):
            if ch != " " and ch in palette:
                x, y = ox + i, oy + j
                if 0 <= x < img.width and 0 <= y < img.height:
                    px[x, y] = palette[ch]


# Un "minipepe": ranita pixel-art de 7x7 (mascota placeholder, NO es Pepe(c)).
MINIPEPE = [
    "  ggg  ",
    " gWkWg ",   # ojos
    " ggggg ",
    "ggggggg",
    "g ggg g",
    "  g g  ",
    " g   g ",
]
MINIPEPE_PAL = {
    "g": (90, 190, 90, 255),    # verde cuerpo
    "W": (245, 245, 245, 255),  # blanco ojo
    "k": (20, 20, 20, 255),     # pupila
}


# ----------------------------------------------------------------------------
# Definicion de la "escena" mock: cada entrada = un WIP (una capa)
# El orden de la lista = orden de minteo = Z (0 = pintado primero = al fondo).
# ----------------------------------------------------------------------------

def build_fragments(size):
    frags = []  # (nombre_logico, PIL.Image)

    # 0 - Cielo / nubes al fondo
    f = blank(size)
    d = ImageDraw.Draw(f)
    for cx, cy, r in [(14, 12, 6), (20, 14, 5), (46, 10, 5), (52, 13, 4)]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(210, 225, 245, 255))
    frags.append(("cielo", f))

    # 1 - Suelo (tira inferior)
    f = blank(size)
    d = ImageDraw.Draw(f)
    d.rectangle([0, size - 8, size - 1, size - 1], fill=(96, 158, 74, 255))
    d.rectangle([0, size - 8, size - 1, size - 7], fill=(120, 190, 96, 255))
    frags.append(("suelo", f))

    # 2 - Isla-plataforma central
    f = blank(size)
    d = ImageDraw.Draw(f)
    d.rectangle([22, 34, 42, 40], fill=(150, 110, 70, 255))
    d.rectangle([22, 34, 42, 35], fill=(110, 200, 110, 255))
    frags.append(("isla_central", f))

    # 3 - Isla alta izquierda
    f = blank(size)
    d = ImageDraw.Draw(f)
    d.rectangle([6, 22, 20, 27], fill=(150, 110, 70, 255))
    d.rectangle([6, 22, 20, 23], fill=(110, 200, 110, 255))
    frags.append(("isla_izq", f))

    # 4 - Isla baja derecha
    f = blank(size)
    d = ImageDraw.Draw(f)
    d.rectangle([44, 44, 58, 49], fill=(150, 110, 70, 255))
    d.rectangle([44, 44, 58, 45], fill=(110, 200, 110, 255))
    frags.append(("isla_der", f))

    # 5 - Minipepe (jugador) sobre el suelo
    f = blank(size)
    stamp_bitmap(f, 10, size - 15, MINIPEPE, MINIPEPE_PAL)
    frags.append(("minipepe_jugador", f))

    # 6 - Minipepe (semejante) sobre la isla central
    f = blank(size)
    stamp_bitmap(f, 29, 27, MINIPEPE, MINIPEPE_PAL)
    frags.append(("minipepe_amigo", f))

    # 7 - Estrella/coleccionable
    f = blank(size)
    stamp_bitmap(f, 48, 30, ["  y  ", " yyy ", "yyyyy", " y y "],
                 {"y": (250, 210, 60, 255)})
    frags.append(("estrella", f))

    # 8 - Hierba en primer plano
    f = blank(size)
    d = ImageDraw.Draw(f)
    for x in range(2, size, 6):
        d.line([x, size - 1, x, size - 5], fill=(70, 150, 60, 255))
        d.line([x + 2, size - 1, x + 2, size - 3], fill=(90, 175, 70, 255))
    frags.append(("hierba_frente", f))

    return frags


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="../data/mock_day", help="carpeta de salida")
    ap.add_argument("--size", type=int, default=64, help="lado del canvas en px")
    args = ap.parse_args()

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)

    frags = build_fragments(args.size)

    manifest = {
        "canvas": {"day": "MOCK", "width": args.size, "height": args.size,
                   "source": "synthetic"},
        "fragments": [],
    }

    base_ts = 1_700_000_000  # timestamp ficticio de arranque
    for i, (name, img) in enumerate(frags):
        fname = f"wip_{i:03d}.png"
        img.save(os.path.join(out, fname))
        manifest["fragments"].append({
            "file": fname,
            "name": name,
            "z": i,                       # orden de minteo -> profundidad
            "mint_ts": base_ts + i * 137, # timestamps crecientes ficticios
            "artist": f"0xMOCK{i:037d}"[:42],
            # XY implicita: el PNG es del tamano completo del canvas
            "x": 0, "y": 0, "w": args.size, "h": args.size,
        })

    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2, ensure_ascii=False)

    print(f"[ok] {len(frags)} fragmentos + manifest.json -> {out}")


if __name__ == "__main__":
    main()
