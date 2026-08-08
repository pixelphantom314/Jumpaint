// world.js — scene, background, ground, and the stack of painted layers.

import * as THREE from 'three';
import { CFG } from './config.js?checkpoint-1';
import { loadPixelTexture, preloadDayTextures } from './data.js';

export function createWorld(scene, bgColor = CFG.BG_COLOR) {
  scene.background = new THREE.Color(bgColor);

  // The ground the finished canvas rebuilds onto.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(CFG.PLANE_W * 1.5, CFG.PLANE_W * 1.5),
    new THREE.MeshBasicMaterial({ color: 0x161d29 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = CFG.GROUND_Y - 0.02;
  scene.add(ground);

  return { scene, layers: [], ground };
}

// SKELETON ONLY: colored quads standing in for real island textures.
// Replaced by buildStack() once scripts/build_islands.py emits days/<day>/.
export function buildPlaceholderStack(world, n = CFG.ISLAND_COUNT) {
  const colors = [CFG.HEADER, CFG.ACCENT, 0xffffff];
  for (let i = 0; i < n; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: colors[i % colors.length],
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(CFG.PLANE_W, CFG.PLANE_W), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = CFG.GROUND_Y + (i + 1) * CFG.LAYER_GAP;
    world.scene.add(mesh);
    world.layers.push({ index: i, mesh, y: mesh.position.y, mask: null, landed: false });
  }
  return world.layers;
}

// Static movement laboratory: two solid islands on layers 0 and 1. It uses
// the same mask/layer contract as a baked day, but has no WIPs to collapse.
export function buildCharacterTestArena(world, grid = CFG.GRID_N) {
  const center = (grid - 1) / 2;
  const cellW = CFG.PLANE_W / grid;
  const depth = CFG.PLANE_W * CFG.PLATFORM_DEPTH_CELLS / grid;
  const tileColors = [
    new THREE.Color(0xb85e32),
    new THREE.Color(0xe0a44c),
    new THREE.Color(0x2f7f86),
    new THREE.Color(0x69b6a4),
  ];

  const createArenaLayer = (index, radiusCells, options = {}) => {
    const y = options.y ?? (CFG.GROUND_Y + (index + 1) * CFG.LAYER_GAP);
    const offsetXCells = options.offsetXCells || 0;
    const offsetZCells = options.offsetZCells || 0;
    const islandCenterX = center + offsetXCells;
    const islandCenterY = center + offsetZCells;
    const offsetXWorld = offsetXCells * cellW;
    const offsetZWorld = offsetZCells * cellW;
    const radius = CFG.PLANE_W * radiusCells / grid;
    const mask = Array.from({ length: grid * grid }, (_, cellIndex) => {
      const gx = cellIndex % grid;
      const gy = Math.floor(cellIndex / grid);
      return ((gx - islandCenterX) ** 2 + (gy - islandCenterY) ** 2 <= radiusCells ** 2) ? '1' : '0';
    }).join('');
    const top = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 48),
      new THREE.MeshBasicMaterial({ color: 0x6a431f, side: THREE.DoubleSide }),
    );
    top.rotation.x = -Math.PI / 2;
    top.position.y = y - 0.01;
    top.position.x = offsetXWorld;
    top.position.z = offsetZWorld;
    const side = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, depth, 48),
      new THREE.MeshBasicMaterial({ color: 0x2d5662 }),
    );
    side.position.set(offsetXWorld, y - depth / 2, offsetZWorld);
    const bottom = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 48),
      new THREE.MeshBasicMaterial({ color: CFG.BOTTOM_TINT, side: THREE.DoubleSide }),
    );
    bottom.rotation.x = -Math.PI / 2;
    bottom.position.y = y - depth;
    bottom.position.x = offsetXWorld;
    bottom.position.z = offsetZWorld;
    const positions = [];
    const colors = [];
    const indices = [];
    for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
      if (mask[gy * grid + gx] !== '1') continue;
      const x0 = (gx - grid / 2 + 0.06) * cellW;
      const x1 = (gx - grid / 2 + 0.94) * cellW;
      const z0 = (gy - grid / 2 + 0.06) * cellW;
      const z1 = (gy - grid / 2 + 0.94) * cellW;
      const start = positions.length / 3;
      positions.push(
        // The mask already stores the island in global grid coordinates.
        // Do not apply the visual offset a second time to its cell mesh.
        x0, y + 0.015, z0,
        x1, y + 0.015, z0,
        x1, y + 0.015, z1,
        x0, y + 0.015, z1,
      );
      const isSpawn = index === 0 && gx === Math.floor(center) && gy === Math.floor(center);
      const color = isSpawn ? new THREE.Color(CFG.ACCENT) : tileColors[(gx + gy * 2 + index) % tileColors.length];
      colors.push(color.r, color.g, color.b, color.r, color.g, color.b, color.r, color.g, color.b, color.r, color.g, color.b);
      indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
    }
    const tileGeometry = new THREE.BufferGeometry();
    tileGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    tileGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    tileGeometry.setIndex(indices);
    const tileMesh = new THREE.Mesh(tileGeometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    world.scene.add(side, bottom, top, tileMesh);
    return { index, mesh: top, tileMesh, side, bottom, depth, mask, grid,
      spawn: { gx: Math.floor(center), gy: Math.floor(center) }, y, landed: false };
  };

  const largeRadiusCells = Math.floor(grid * 0.34);
  const smallRadiusCells = Math.floor(grid * 0.17);
  world.layers.push(createArenaLayer(0, largeRadiusCells));
  world.layers.push(createArenaLayer(1, smallRadiusCells));
  world.layers.push(createArenaLayer(2, smallRadiusCells, {
    // Platform 2 sits halfway between layer 0 and layer 1: Y = 0.6.
    y: CFG.GROUND_Y + CFG.LAYER_GAP * 1.5,
    // Center the third platform on the right border of layer 0.
    offsetXCells: largeRadiusCells,
  }));
  return world.layers;
}

// Build one merged extruded silhouette from the PNG alpha. Only faces on the
// outer boundary of painted pixels are emitted; there is no object per pixel
// and no internal face between neighboring pixels.
function buildSilhouetteGeometry(image, depth) {
  if (!image) return null;
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const cell = CFG.PLANE_W / Math.max(width, height);
  const positions = [];
  const colors = [];
  const indices = [];
  const solid = (x, y) => x >= 0 && y >= 0 && x < width && y < height
    && rgba[(y * width + x) * 4 + 3] >= CFG.ALPHA_TEST * 255;
  const addQuad = (a, b, c, d, color) => {
    const i = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    colors.push(...color, ...color, ...color, ...color);
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  for (let gy = 0; gy < height; gy++) for (let gx = 0; gx < width; gx++) {
    if (!solid(gx, gy)) continue;
    const x0 = (gx - width / 2) * cell;
    const x1 = x0 + cell;
    const z0 = (gy - height / 2) * cell;
    const z1 = z0 + cell;
    const pi = (gy * width + gx) * 4;
    const shade = 0.62;
    const pixelColor = [rgba[pi] / 255 * shade, rgba[pi + 1] / 255 * shade, rgba[pi + 2] / 255 * shade];
    if (!solid(gx - 1, gy)) addQuad([x0, 0, z1], [x0, 0, z0], [x0, -depth, z0], [x0, -depth, z1], pixelColor);
    if (!solid(gx + 1, gy)) addQuad([x1, 0, z0], [x1, 0, z1], [x1, -depth, z1], [x1, -depth, z0], pixelColor);
    if (!solid(gx, gy - 1)) addQuad([x0, 0, z0], [x0, -depth, z0], [x1, -depth, z0], [x1, 0, z0], pixelColor);
    if (!solid(gx, gy + 1)) addQuad([x1, 0, z1], [x1, -depth, z1], [x0, -depth, z1], [x0, 0, z1], pixelColor);
  }
  if (!positions.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  return geometry;
}

// A planning-stage drawing uses the same representation as a baked WIP, but
// its top pixels are already available as cell colors instead of a PNG. The
// three meshes deliberately keep the baked layer contract: top face, merged
// boundary wall, and a matching bottom face.
export function buildDrawnLayer(world, { index = 0, y, grid, cells }) {
  const cellW = CFG.PLANE_W / grid;
  const depth = CFG.PLANE_W * CFG.PLATFORM_DEPTH_CELLS / grid;
  const entries = cells instanceof Map ? cells : new Map(Object.entries(cells || {}));
  const mask = Array(grid * grid).fill('0');
  const colorAt = (cellIndex) => {
    const value = entries.get(cellIndex) ?? entries.get(String(cellIndex));
    if (!value) return new THREE.Color(CFG.ACCENT);
    try { return new THREE.Color(value); } catch { return new THREE.Color(CFG.ACCENT); }
  };
  for (const rawIndex of entries.keys()) {
    const cellIndex = Number(rawIndex);
    if (Number.isInteger(cellIndex) && cellIndex >= 0 && cellIndex < mask.length) mask[cellIndex] = '1';
  }

  const positions = [];
  const colors = [];
  const indices = [];
  const addQuad = (a, b, c, d, color) => {
    const start = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    colors.push(
      color.r, color.g, color.b,
      color.r, color.g, color.b,
      color.r, color.g, color.b,
      color.r, color.g, color.b,
    );
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  };
  const isSolid = (gx, gy) => gx >= 0 && gy >= 0 && gx < grid && gy < grid
    && mask[gy * grid + gx] === '1';
  const cellBounds = (gx, gy, localY = 0.015) => {
    const x0 = (gx - grid / 2) * cellW;
    const x1 = x0 + cellW;
    const z0 = (gy - grid / 2) * cellW;
    const z1 = z0 + cellW;
    return { x0, x1, z0, z1, y: localY };
  };

  for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
    const cellIndex = gy * grid + gx;
    if (!isSolid(gx, gy)) continue;
    const { x0, x1, z0, z1, y: topY } = cellBounds(gx, gy);
    const color = colorAt(cellIndex);
    addQuad([x0, topY, z0], [x1, topY, z0], [x1, topY, z1], [x0, topY, z1], color);
  }
  const makeGeometry = (positionArray, colorArray, indexArray) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positionArray, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colorArray, 3));
    geometry.setIndex(indexArray);
    geometry.computeBoundingSphere();
    return geometry;
  };
  const topGeometry = makeGeometry(positions, colors, indices);
  const top = new THREE.Mesh(topGeometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  top.position.y = y;

  const bottomColors = colors.map((component) => component * 0.72);
  const bottom = new THREE.Mesh(
    makeGeometry(positions.map((value, i) => i % 3 === 1 ? value - 0.015 : value), bottomColors, indices),
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  );
  bottom.position.y = y - depth;

  const sidePositions = [];
  const sideColors = [];
  const sideIndices = [];
  const addSide = (a, b, c, d, color) => {
    const start = sidePositions.length / 3;
    sidePositions.push(...a, ...b, ...c, ...d);
    sideColors.push(
      color.r, color.g, color.b,
      color.r, color.g, color.b,
      color.r, color.g, color.b,
      color.r, color.g, color.b,
    );
    sideIndices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  };
  for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
    const cellIndex = gy * grid + gx;
    if (!isSolid(gx, gy)) continue;
    const { x0, x1, z0, z1 } = cellBounds(gx, gy, 0);
    const color = colorAt(cellIndex).multiplyScalar(0.58);
    if (!isSolid(gx - 1, gy)) addSide([x0, 0, z1], [x0, 0, z0], [x0, -depth, z0], [x0, -depth, z1], color);
    if (!isSolid(gx + 1, gy)) addSide([x1, 0, z0], [x1, 0, z1], [x1, -depth, z1], [x1, -depth, z0], color);
    if (!isSolid(gx, gy - 1)) addSide([x0, 0, z0], [x0, -depth, z0], [x1, -depth, z0], [x1, 0, z0], color);
    if (!isSolid(gx, gy + 1)) addSide([x1, 0, z1], [x1, -depth, z1], [x0, -depth, z1], [x0, 0, z1], color);
  }
  const side = sidePositions.length
    ? new THREE.Mesh(
      makeGeometry(sidePositions, sideColors, sideIndices),
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    )
    : null;
  if (side) side.position.y = y;
  world.scene.add(bottom, top);
  if (side) world.scene.add(side);

  const firstCell = Number(entries.keys().next().value);
  const spawnIndex = Number.isInteger(firstCell) ? firstCell : 0;
  const layer = {
    index,
    mesh: top,
    tileMesh: null,
    side,
    bottom,
    depth,
    mask: mask.join(''),
    grid,
    spawn: { gx: spawnIndex % grid, gy: Math.floor(spawnIndex / grid) },
    y,
    landed: false,
    playerDrawn: true,
    drawnCells: new Map(entries),
  };
  return layer;
}

// The real thing — one textured plane per binned island, stacked by index
// (index 0 = earliest paint, lowest; last = newest, top, where the player spawns).
export async function buildStack(world, dayData) {
  // Older baked files call these entries `islands`; semantically they are layers.
  const metas = dayData.layers || dayData.islands;
  // Resolve every texture before revealing the scene. The loader keeps both a
  // Three.js/browser cache and an in-memory promise cache, so later mode/world
  // switches reuse the already decoded WIPs instead of flashing placeholders.
  const texs = await preloadDayTextures(dayData);
  metas.forEach((isl, k) => {
    const mat = new THREE.MeshBasicMaterial({
      map: texs[k],
      transparent: true,
      alphaTest: CFG.ALPHA_TEST, // discards blank texels -> no z-fighting between layers
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(CFG.PLANE_W, CFG.PLANE_W), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = CFG.GROUND_Y + (isl.index + 1) * CFG.LAYER_GAP;
    const depth = CFG.PLANE_W * CFG.PLATFORM_DEPTH_CELLS / 64;
    const silhouette = buildSilhouetteGeometry(texs[k].image, depth);
    const bottomMat = new THREE.MeshBasicMaterial({
      map: texs[k],
      color: CFG.BOTTOM_TINT,
      transparent: true,
      alphaTest: CFG.ALPHA_TEST,
      side: THREE.DoubleSide,
    });
    const bottom = new THREE.Mesh(new THREE.PlaneGeometry(CFG.PLANE_W, CFG.PLANE_W), bottomMat);
    // Match the top plane orientation exactly; only Y changes. Rotating the
    // opposite way mirrors the pixel art on the underside.
    bottom.rotation.x = -Math.PI / 2;
    bottom.position.y = mesh.position.y - depth;
    world.scene.add(bottom);
    let side = null;
    if (silhouette) {
      side = new THREE.Mesh(silhouette, new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
      }));
      side.position.y = mesh.position.y;
      world.scene.add(side);
    }
    world.scene.add(mesh);
    // Physics must match the visible WIP, not the cumulative canvas mask.
    // `mask` is the historical cumulative walkability mask; `visual_mask`
    // describes the actual solid pixels in this layer's rendered image.
    const gameplayMask = isl.visual_mask || isl.mask;
    world.layers.push({
      index: isl.index,
      mesh,
      y: mesh.position.y,
      mask: gameplayMask,
      spawn: isl.spawn,
      grid: dayData.grid,
      bottom,
      side,
      depth,
      landed: false,
    });
  });
  return world.layers;
}

// The finished canvas is kept separate from the WIP stack. It stays hidden
// during play, then becomes the single flat XY surface shown by the win flow.
export async function buildFinalCanvas(world, dayData) {
  if (!dayData?._base) return null;
  const texture = await loadPixelTexture(`${dayData._base}/${dayData.final || 'final.png'}`);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(CFG.PLANE_W, CFG.PLANE_W),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      alphaTest: CFG.ALPHA_TEST,
      side: THREE.DoubleSide,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = CFG.GROUND_Y + 0.015;
  mesh.visible = false;
  mesh.name = 'completed-canvas';
  world.scene.add(mesh);
  world.finalCanvas = mesh;
  return mesh;
}

export function topStackY(n = CFG.ISLAND_COUNT) {
  return CFG.GROUND_Y + n * CFG.LAYER_GAP;
}

