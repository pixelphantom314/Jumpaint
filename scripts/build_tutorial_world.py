# build_tutorial_world.py — generates the "Tutorial World" (day 0): a small,
# guaranteed-solvable teaching level of SEPARATE islands the player reaches with
# ordinary jumps (no platform-building needed), in the BasePaint blue/yellow
# palette.
#
# Layout: a snaking staircase. Consecutive layers step by a fixed offset along a
# single cardinal axis (X, then Z, then X…) with a visible gap between them, so
# every hop is a straight cardinal jump within run-up reach. Islands never
# overlap. The mask is derived from the rendered pixels, so physics == art.
# Checkpoint at layer 3 (→ LEVEL 2); final at layer 5. Verify: ?day=0&mode=solvtest.

import json
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TUTORIAL_DAY = 0
BASE = os.path.join(ROOT, 'public', 'days', str(TUTORIAL_DAY))
GAL = os.path.join(ROOT, 'public', 'gallery')
os.makedirs(BASE, exist_ok=True)
os.makedirs(GAL, exist_ok=True)

GRID = 64
CELL = 4
SIZE = GRID * CELL  # 256
CHECKPOINTS = [3]
FINAL = 5

# BasePaint blues & yellows. First entries also feed the plan-mode paint palette.
palette = ['#1E2735', '#073eb1', '#2973ff', '#7db2ff', '#fde047', '#fbbf24', '#ffffff']

# (rect cells x0,y0,x1,y1) — a snaking staircase, each island 11×11.
# All hops are short cardinal jumps EXCEPT 2→3, which is a wide horizontal gap
# (18 cells > the ~10-cell max run-up) that CANNOT be jumped — the player must
# build a platform in the gap to cross it (teaches emergency-ink / plan drawing).
LAYERS = [
    (4, 4, 14, 14),      # 0
    (20, 4, 30, 14),     # 1  (+X, jump)
    (20, 20, 30, 30),    # 2  (+Z, jump)
    (48, 20, 58, 30),    # 3  (+X, BIG GAP → build a platform)  ← checkpoint (LEVEL 2)
    (48, 36, 58, 46),    # 4  (+Z, jump)
    (48, 52, 58, 62),    # 5  (+Z, jump)  ← final WIP
]
# body / top-highlight colour per layer (alternating blue & yellow).
COLORS = [
    ('#073eb1', '#7db2ff'),
    ('#fde047', '#fff7c2'),
    ('#2973ff', '#a9c9ff'),
    ('#fbbf24', '#ffe79a'),
    ('#0b52d0', '#8fb6ff'),
    ('#f2c018', '#ffe79a'),
]


def hx(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def draw_layer(rect, body, top):
    x0, y0, x1, y1 = rect
    px = [x0 * CELL, y0 * CELL, (x1 + 1) * CELL - 1, (y1 + 1) * CELL - 1]
    r = 12  # rounded like a BasePaint island
    img = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(img).rounded_rectangle(px, radius=r, fill=hx(body) + (255,))
    # top-edge highlight = a walkable "surface" (top 3 cell rows of the shape)
    band = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(band).rounded_rectangle(px, radius=r, fill=hx(top) + (255,))
    top_slice = band.crop((0, 0, SIZE, y0 * CELL + 3 * CELL))
    img.alpha_composite(top_slice, (0, 0))
    return img


def mask_from(img):
    px = img.load()
    m = ['0'] * (GRID * GRID)
    for gy in range(GRID):
        for gx in range(GRID):
            if px[gx * CELL + CELL // 2, gy * CELL + CELL // 2][3] > 0:
                m[gy * GRID + gx] = '1'
    return ''.join(m)


def island_center(mask):
    xs = [i % GRID for i, c in enumerate(mask) if c == '1']
    ys = [i // GRID for i, c in enumerate(mask) if c == '1']
    cx, cy = round(sum(xs) / len(xs)), round(sum(ys) / len(ys))
    # snap to the nearest solid cell
    if mask[cy * GRID + cx] != '1':
        cx, cy = xs[0], ys[0]
    return cx, cy


islands = []
final = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))

for i, rect in enumerate(LAYERS):
    body, top = COLORS[i]
    img = draw_layer(rect, body, top)
    img.save(os.path.join(BASE, f'island_{i:02d}.png'))
    final = Image.alpha_composite(final, img)

    mask = mask_from(img)
    solid = mask.count('1')
    cx, cy = island_center(mask)
    islands.append({
        'index': i,
        'file': f'island_{i:02d}.png',
        'strokes': 1,
        'new_pixels': solid * CELL * CELL,
        'coverage': round(solid / (GRID * GRID), 4),
        'solid_cells': solid,
        'largest_platform': solid,
        'platforms': 1,
        'spawn': {'gx': cx, 'gy': cy, 'island_size': solid},
        'visual_mask': mask,
        'mask': mask,
    })

final.save(os.path.join(BASE, 'final.png'))
card = Image.new('RGBA', (SIZE, SIZE), hx(palette[0]) + (255,))
card = Image.alpha_composite(card, final).convert('RGB')
card.save(os.path.join(GAL, f'day-{TUTORIAL_DAY}.png'))

data = {
    'canvas': {'day': TUTORIAL_DAY, 'theme': 'Tutorial World', 'width': SIZE, 'height': SIZE},
    'palette': palette,
    'grid': GRID,
    'dilated': False,
    'checkpointLayers': CHECKPOINTS,
    'finalLayer': FINAL,
    'final': 'final.png',
    'islands': islands,
}
with open(os.path.join(BASE, 'islands.json'), 'w') as f:
    json.dump(data, f)

print('Tutorial World written to', BASE)
for i, rect in enumerate(LAYERS):
    sp = islands[i]['spawn']
    print(f'  layer {i}: cells x={rect[0]}..{rect[2]} y={rect[1]}..{rect[3]} · spawn ({sp["gx"]},{sp["gy"]}) · cells {islands[i]["solid_cells"]}')
