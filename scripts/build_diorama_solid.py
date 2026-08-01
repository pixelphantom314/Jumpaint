"""
build_diorama_solid.py  --  Diorama en Blender SIN EEVEE (modo seguro)
=====================================================================
Pensado para builds donde EEVEE crashea al compilar shaders (p.ej. la version
de Microsoft Store). En vez de planos con textura + transparencia (que obligan
a EEVEE a compilar un shader por capa), aqui:

  - Cada fragmento WIP se construye como GEOMETRIA REAL: un quad por pixel opaco.
  - El color sale de la PALETA del dia -> solo ~11 materiales PLANOS y compartidos
    (use_nodes = False: no hay nodos que compilar, EEVEE no interviene).
  - Se visualiza en modo SOLID / Color = Material, que dibuja el color del
    material sin compilar shaders. => no crashea.

Ventaja extra: obtienes geometria de verdad para las "islas" (base para
colisiones/plataformeo mas adelante), no solo planos con textura.

USO: abre Blender > Scripting > abre este archivo > Run Script.
(Requiere haber descargado un dia antes con download_wips.py, que guarda la
 paleta en el manifest.)
"""
import bpy
import bmesh
import json
import os
import math
import numpy as np

MANIFEST = r"C:\Users\ADMIN\Documents\BP-VF\data\day_1086\manifest.json"

CANVAS_SCALE = 0.1     # metros por pixel
PIXEL = CANVAS_SCALE   # lado de cada quad-pixel
PIXEL_DEPTH = PIXEL    # grosor en Y de cada pixel (1px) para que la isla
                       # tenga volumen y no desaparezca vista de canto
MIN_PIXELS = 60        # ignora contribuciones diminutas
MAX_LAYERS = 100       # tope de capas (las mas grandes)
AUTO_DEPTH = True      # profundidad total ~= ancho del canvas
DEPTH_SPACING = 0.25   # separacion fija si AUTO_DEPTH = False


def hex_to_rgb(h):
    h = h.lstrip("#")
    return (int(h[0:2], 16) / 255.0,
            int(h[2:4], 16) / 255.0,
            int(h[4:6], 16) / 255.0)


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
        for b in list(coll):
            if b.users == 0:
                coll.remove(b)


def make_palette_materials(palette_hex):
    """Un material PLANO por color de la paleta. Sin nodos => sin compilacion."""
    mats = []
    for i, hx in enumerate(palette_hex):
        m = bpy.data.materials.new(f"pal_{i:02d}")
        m.use_nodes = False                       # <- clave: nada que compilar
        r, g, b = hex_to_rgb(hx)
        lin = (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b))
        m.diffuse_color = (lin[0], lin[1], lin[2], 1.0)  # Solid usa este color
        m.roughness = 1.0
        mats.append(m)
    return mats


def load_pixels(path):
    """Devuelve array (h, w, 4) en float 0..1, fila 0 = ABAJO (orden Blender)."""
    img = bpy.data.images.load(path, check_existing=True)
    try:
        img.colorspace_settings.name = "Non-Color"  # leer valores crudos sRGB
    except Exception:
        pass
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)                    # liberar memoria
    return buf.reshape(h, w, 4)


def build_fragment(path, palette_rgb, n_mats, y, w_off):
    """Crea un objeto-malla con un quad por pixel opaco. fila 0 = abajo => Z=fila."""
    px = load_pixels(path)
    h, w, _ = px.shape
    alpha = px[:, :, 3]
    ys, xs = np.nonzero(alpha > 0.5)
    if len(ys) == 0:
        return None

    # indice de paleta por color (match exacto por cuantizacion, con fallback)
    lut = {}
    for i, (pr, pg, pb) in enumerate(palette_rgb):
        lut[(round(pr * 255), round(pg * 255), round(pb * 255))] = i

    def nearest(r, g, b):
        key = (round(r * 255), round(g * 255), round(b * 255))
        i = lut.get(key)
        if i is not None:
            return i
        best, bd = 0, 1e9
        for j, (pr, pg, pb) in enumerate(palette_rgb):
            d = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2
            if d < bd:
                bd, best = d, j
        return best

    bm = bmesh.new()
    faces_mi = []
    P = PIXEL
    d = PIXEL_DEPTH * 0.5              # media profundidad, centrada en el plano y
    # 6 caras de una caja, por indices de sus 8 vertices
    BOX_FACES = ((0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1),
                 (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0))
    for ny, nx in zip(ys.tolist(), xs.tolist()):
        r, g, b = px[ny, nx, 0], px[ny, nx, 1], px[ny, nx, 2]
        mi = nearest(float(r), float(g), float(b))
        X = nx * P + w_off
        Z = ny * P                       # fila 0 = abajo => Z hacia arriba directo
        ya, yb = y - d, y + d            # grosor 1px en profundidad
        # 8 vertices de la caja: cara frontal (ya) 0-3, cara trasera (yb) 4-7
        vs = [bm.verts.new((X,     ya, Z)),
              bm.verts.new((X + P, ya, Z)),
              bm.verts.new((X + P, ya, Z + P)),
              bm.verts.new((X,     ya, Z + P)),
              bm.verts.new((X,     yb, Z)),
              bm.verts.new((X + P, yb, Z)),
              bm.verts.new((X + P, yb, Z + P)),
              bm.verts.new((X,     yb, Z + P))]
        for idx in BOX_FACES:
            f = bm.faces.new((vs[idx[0]], vs[idx[1]], vs[idx[2]], vs[idx[3]]))
            faces_mi.append((f, mi))

    mesh = bpy.data.meshes.new("frag")
    for f, mi in faces_mi:
        f.material_index = mi
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("frag", mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def add_camera_and_target(n, w_m, h_m, spacing):
    depth = max(spacing, (n - 1) * spacing)
    center_y = -depth * 0.5

    cam_data = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.collection.objects.link(cam)
    cam.location = (w_m * 0.9, center_y - depth * 1.2 - w_m * 0.4, h_m * 0.9)
    bpy.context.scene.camera = cam

    target = bpy.data.objects.new("CamTarget", None)
    target.location = (0.0, center_y, h_m * 0.45)
    bpy.context.collection.objects.link(target)
    con = cam.constraints.new(type="TRACK_TO")
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"


def set_viewport_solid():
    """Modo SOLID con color por Material: dibuja sin compilar shaders EEVEE."""
    if not bpy.context.screen:
        return
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            for space in area.spaces:
                if space.type == "VIEW_3D":
                    space.shading.type = "SOLID"
                    space.shading.color_type = "MATERIAL"


def main():
    if not os.path.isfile(MANIFEST):
        print("ERROR: no existe MANIFEST:", MANIFEST)
        return
    folder = os.path.dirname(MANIFEST)
    with open(MANIFEST, encoding="utf-8") as fh:
        man = json.load(fh)

    palette_hex = man.get("palette")
    if not palette_hex:
        print("ERROR: el manifest no trae 'palette'. Usa un dia bajado con "
              "download_wips.py (day_500 lo tiene).")
        return
    palette_rgb = [hex_to_rgb(c) for c in palette_hex]

    cw = man["canvas"]["width"]
    ch = man["canvas"]["height"]
    w_m, h_m = cw * CANVAS_SCALE, ch * CANVAS_SCALE
    w_off = -w_m * 0.5  # centrar en X

    # curado
    frags = [f for f in man["fragments"] if f.get("pixels", 10**9) >= MIN_PIXELS]
    if len(frags) > MAX_LAYERS:
        frags = sorted(frags, key=lambda f: f.get("pixels", 0),
                       reverse=True)[:MAX_LAYERS]
    frags = sorted(frags, key=lambda f: f.get("z", 0))
    n = len(frags)
    spacing = (w_m / max(1, n - 1)) if AUTO_DEPTH else DEPTH_SPACING
    print(f"[i] construyendo {n} capas (solid, sin EEVEE); spacing={spacing:.3f}")

    # view transform 'Standard' para que los colores de paleta se vean fieles
    try:
        bpy.context.scene.view_settings.view_transform = "Standard"
    except Exception:
        pass

    clear_scene()
    mats = make_palette_materials(palette_hex)

    for i, fr in enumerate(frags):
        y = -i * spacing
        obj = build_fragment(os.path.join(folder, fr["file"]),
                             palette_rgb, len(mats), y, w_off)
        if obj is not None:
            for m in mats:                 # mismos materiales en cada objeto
                obj.data.materials.append(m)
        print(f"  capa {i+1}/{n}: {fr['file']} ({fr.get('pixels','?')} px)")

    add_camera_and_target(n, w_m, h_m, spacing)
    set_viewport_solid()
    print("[ok] diorama SOLID construido. Orbita con el boton central del raton.")


if __name__ == "__main__":
    main()
