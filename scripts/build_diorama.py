"""
build_diorama.py  --  Generador de diorama 3D en Blender
=========================================================
Lee un manifest.json (el mismo que produce generate_mock_canvas.py y, en el
futuro, el descargador real) y construye un diorama: cada fragmento WIP se
convierte en un plano texturizado colocado a su profundidad Z (orden de minteo)
y a su posicion XY dentro del canvas.

Convencion de ejes (pensada para tu mecanica):
  - X : ancho del canvas (horizontal en pantalla)
  - Z : alto del canvas  (vertical, gravedad del juego)
  - Y : PROFUNDIDAD = orden de minteo. Cada capa se separa en -Y.
Es decir: los planos "estan de pie" en el plano XZ (se ven de frente, el pixel
art queda legible) y se escalonan hacia el fondo en Y. Ese eje Y es el que en
el juego recorres saltando entre "islas".

EJECUCION (headless, sin abrir la UI):
    blender -b -P build_diorama.py -- --manifest ../data/day_500/manifest.json --render out.png
    blender -b -P build_diorama.py -- --manifest ../data/day_500/manifest.json --save diorama.blend

O abre Blender y en la pestana Scripting pega la ruta del manifest en MANIFEST_FALLBACK.
"""
import bpy
import json
import os
import sys
import math

# Si ejecutas dentro de la UI de Blender (Scripting > Run), esta ruta se usa
# cuando no pasas --manifest por linea de comandos:
MANIFEST_FALLBACK = r"C:\Users\ADMIN\Documents\BP-VF\data\day_500\manifest.json"

# ----------------------------------------------------------------------------
# Parametros de diorama
# ----------------------------------------------------------------------------
CANVAS_SCALE = 0.1    # metros por pixel del canvas (256px -> 25.6 m de ancho)
PIXELS_CRISP = True   # filtrado 'Closest' para conservar el pixel art

# --- Curado / rendimiento (CLAVE para no crashear EEVEE) ---
# Cada capa = 1 material = 1 shader que EEVEE compila. Cientos de capas
# saturan el compilador y Blender crashea. Limitamos el numero de capas:
MIN_PIXELS = 60       # ignora contribuciones con menos de N pixeles (ruido)
MAX_LAYERS = 20       # tope duro de capas (toma las mas grandes). Sube con cuidado.
AUTO_DEPTH = True     # separa las capas para que la profundidad total ~= ancho
DEPTH_SPACING = 0.25  # separacion fija (solo si AUTO_DEPTH = False)


# ----------------------------------------------------------------------------
def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    out = {"manifest": MANIFEST_FALLBACK, "render": None, "save": None}
    i = 0
    while i < len(argv):
        if argv[i] == "--manifest":
            out["manifest"] = argv[i + 1]; i += 2
        elif argv[i] == "--render":
            out["render"] = argv[i + 1]; i += 2
        elif argv[i] == "--save":
            out["save"] = argv[i + 1]; i += 2
        else:
            i += 1
    return out


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
        for b in list(block):
            if b.users == 0:
                block.remove(b)


def make_layer_material(name, image_path):
    """Material unlit (emision) con textura, alfa recortado y pixeles nitidos."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    # blend_method/shadow_method existen en EEVEE clasico (<=4.1) y se quitaron
    # en EEVEE Next (4.2+). Los aplicamos solo si existen.
    for attr, val in (("blend_method", "CLIP"), ("shadow_method", "CLIP")):
        try:
            setattr(mat, attr, val)
        except (AttributeError, TypeError):
            pass
    # EEVEE Next (4.2+/5.x): la transparencia se controla aqui, no con blend_method
    try:
        mat.surface_render_method = "DITHERED"  # cutout nitido para pixel art
    except (AttributeError, TypeError):
        pass
    nt = mat.node_tree
    nt.nodes.clear()

    tex = nt.nodes.new("ShaderNodeTexImage")
    img = bpy.data.images.load(image_path, check_existing=True)
    tex.image = img
    tex.interpolation = "Closest" if PIXELS_CRISP else "Linear"
    tex.extension = "CLIP"

    emit = nt.nodes.new("ShaderNodeEmission")
    transp = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    out = nt.nodes.new("ShaderNodeOutputMaterial")

    nt.links.new(tex.outputs["Color"], emit.inputs["Color"])
    nt.links.new(tex.outputs["Alpha"], mix.inputs["Fac"])
    nt.links.new(transp.outputs["BSDF"], mix.inputs[1])
    nt.links.new(emit.outputs["Emission"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    return mat


def make_layer_plane(frag, folder, cw, ch, index, depth_index, spacing):
    path = os.path.join(folder, frag["file"])
    w_m = cw * CANVAS_SCALE
    h_m = ch * CANVAS_SCALE

    # plano en XZ (de pie), tamano del canvas
    bpy.ops.mesh.primitive_plane_add(size=1.0)
    plane = bpy.context.active_object
    plane.name = f"WIP_{index:04d}"
    plane.rotation_euler = (math.radians(90), 0, 0)  # tumbar a vertical (XZ)
    plane.scale = (w_m, h_m, 1.0)

    # profundidad = posicion en el orden de minteo (compactada). Fondo = 0.
    y = -depth_index * spacing
    plane.location = (0.0, y, h_m * 0.5)  # apoyado en el "suelo" Z=0

    mat = make_layer_material(plane.name, path)
    plane.data.materials.append(mat)
    return plane


def add_camera_and_light(n_layers, cw, ch, spacing):
    w_m = cw * CANVAS_SCALE
    h_m = ch * CANVAS_SCALE
    depth = max(spacing, (n_layers - 1) * spacing)
    center_y = -depth * 0.5

    cam_data = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.collection.objects.link(cam)
    # vista 3/4 que revela la separacion de capas (el "cubo de capas")
    cam.location = (w_m * 1.3, center_y - depth * 1.1 - w_m * 0.4, h_m * 0.9)
    bpy.context.scene.camera = cam

    # apuntar la camara al centro del diorama con un 'Track To'
    target = bpy.data.objects.new("CamTarget", None)
    target.location = (0.0, center_y, h_m * 0.45)
    bpy.context.collection.objects.link(target)
    con = cam.constraints.new(type="TRACK_TO")
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"

    sun_data = bpy.data.lights.new("Sun", type="SUN")
    sun_data.energy = 3.0
    sun = bpy.data.objects.new("Sun", sun_data)
    sun.rotation_euler = (math.radians(50), math.radians(20), 0)
    bpy.context.collection.objects.link(sun)


def set_viewport_material_preview():
    """Pone los viewports 3D en 'Material Preview' para ver las texturas."""
    for area in bpy.context.screen.areas if bpy.context.screen else []:
        if area.type == "VIEW_3D":
            for space in area.spaces:
                if space.type == "VIEW_3D":
                    space.shading.type = "MATERIAL"


def main():
    args = parse_args()
    if not args["manifest"] or not os.path.isfile(args["manifest"]):
        print("ERROR: pasa --manifest <ruta> o edita MANIFEST_FALLBACK")
        return
    folder = os.path.dirname(os.path.abspath(args["manifest"]))
    with open(args["manifest"], encoding="utf-8") as fh:
        man = json.load(fh)

    cw = man["canvas"]["width"]
    ch = man["canvas"]["height"]

    # --- Curado: descartar ruido y limitar el numero de capas ---
    frags = [f for f in man["fragments"] if f.get("pixels", 10**9) >= MIN_PIXELS]
    total_available = len(frags)
    if len(frags) > MAX_LAYERS:
        # nos quedamos con las MAX_LAYERS mas grandes (mejores "islas")...
        frags = sorted(frags, key=lambda f: f.get("pixels", 0),
                       reverse=True)[:MAX_LAYERS]
    # ...pero las colocamos en su orden de minteo real (z) para la profundidad
    frags = sorted(frags, key=lambda f: f.get("z", 0))
    n = len(frags)

    # separacion: si AUTO_DEPTH, la profundidad total ~= ancho del canvas
    w_m = cw * CANVAS_SCALE
    spacing = (w_m / max(1, n - 1)) if AUTO_DEPTH else DEPTH_SPACING

    print(f"[i] {total_available} capas utiles (>= {MIN_PIXELS}px); "
          f"usando {n} (tope {MAX_LAYERS}); spacing={spacing:.3f} m")

    clear_scene()
    for i, fr in enumerate(frags):
        make_layer_plane(fr, folder, cw, ch, i, i, spacing)
    add_camera_and_light(n, cw, ch, spacing)

    # fondo oscuro
    scene = bpy.context.scene
    # el identificador de EEVEE cambio entre versiones: probamos candidatos
    for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            scene.render.engine = eng
            break
        except (TypeError, ValueError):
            continue
    world = bpy.data.worlds.new("W") if not scene.world else scene.world
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.09, 0.10, 0.13, 1.0)

    set_viewport_material_preview()
    print(f"[ok] diorama con {n} capas construido")

    if args["save"]:
        p = os.path.abspath(args["save"])
        bpy.ops.wm.save_as_mainfile(filepath=p)
        print(f"[ok] guardado -> {p}")
    if args["render"]:
        p = os.path.abspath(args["render"])
        scene.render.filepath = p
        scene.render.image_settings.file_format = "PNG"
        scene.render.resolution_x = 1000
        scene.render.resolution_y = 1000
        bpy.ops.render.render(write_still=True)
        print(f"[ok] render -> {p}")


if __name__ == "__main__":
    main()
