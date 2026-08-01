"""
preview_diorama.py
------------------
Preview RAPIDO del diorama SIN Blender: apila las capas WIP en proyeccion
oblicua (cada capa desplazada en diagonal segun su Z) para simular el
"cubo de capas visto desde fuera". Solo requiere Pillow.

Sirve para validar el concepto visual antes de montar Blender.

Uso:
    python preview_diorama.py --in ../data/mock_day --scale 8 --offset 14
    python preview_diorama.py --in ../data/mock_day --side   # vista "de juego" (ZX)
"""
import argparse
import json
import os
from PIL import Image


def load_manifest(folder):
    with open(os.path.join(folder, "manifest.json"), encoding="utf-8") as fh:
        return json.load(fh)


def upscale(img, scale):
    return img.resize((img.width * scale, img.height * scale), Image.NEAREST)


def render_oblique(folder, scale, offset, side=False, min_pixels=0):
    man = load_manifest(folder)
    frags = [f for f in man["fragments"] if f.get("pixels", 10**9) >= min_pixels]
    frags = sorted(frags, key=lambda f: f["z"])  # fondo -> frente
    cw = man["canvas"]["width"] * scale
    ch = man["canvas"]["height"] * scale

    n = len(frags)
    # offset por capa: en vista "diorama" desplazamos en diagonal;
    # en vista "side" (ZX) desplazamos casi solo en X para leer las islas
    # separadas en profundidad como columnas.
    if side:
        dx, dy = offset, int(offset * 0.15)
    else:
        dx, dy = offset, -offset

    W = cw + abs(dx) * n + 40
    H = ch + abs(dy) * n + 40
    canvas = Image.new("RGBA", (W, H), (24, 26, 34, 255))

    # dibujar de atras (z=0) hacia el frente
    for i, fr in enumerate(frags):
        img = upscale(Image.open(os.path.join(folder, fr["file"])).convert("RGBA"),
                      scale)
        # sombra sutil de la capa para separar visualmente
        shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
        alpha = img.split()[3].point(lambda a: 70 if a > 0 else 0)
        shadow.putalpha(alpha)

        ox = 20 + dx * i
        # base al fondo (z pequeno) mas arriba; frente mas abajo
        oy = 20 + (dy * i if dy > 0 else dy * (i - (n - 1)))
        canvas.alpha_composite(shadow, (ox + 3, oy + 3))
        canvas.alpha_composite(img, (ox, oy))

    return canvas


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="folder", default="../data/mock_day")
    ap.add_argument("--scale", type=int, default=8, help="upscale nearest")
    ap.add_argument("--offset", type=int, default=16, help="separacion Z en px")
    ap.add_argument("--side", action="store_true",
                    help="vista lateral tipo plano de juego (ZX)")
    ap.add_argument("--min-pixels", type=int, default=0,
                    help="solo capas con >= N pixeles (curado de islas)")
    ap.add_argument("--out", default=None)
    args = ap.parse_args()

    folder = os.path.abspath(args.folder)
    img = render_oblique(folder, args.scale, args.offset, side=args.side,
                         min_pixels=args.min_pixels)
    out = args.out or os.path.join(
        folder, "preview_side.png" if args.side else "preview_diorama.png")
    img.convert("RGB").save(out)
    print(f"[ok] preview -> {out}  ({img.width}x{img.height})")


if __name__ == "__main__":
    main()
