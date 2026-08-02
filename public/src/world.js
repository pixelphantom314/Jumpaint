// world.js — scene, background, ground, and the stack of painted layers.

import * as THREE from 'three';
import { CFG } from './config.js';
import { loadPixelTexture } from './data.js';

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
    mesh.position.y = CFG.GROUND_Y + i * CFG.LAYER_GAP;
    world.scene.add(mesh);
    world.layers.push({ index: i, mesh, y: mesh.position.y, mask: null, landed: false });
  }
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

// The real thing — one textured plane per binned island, stacked by index
// (index 0 = earliest paint, lowest; last = newest, top, where the player spawns).
export async function buildStack(world, dayData) {
  // Older baked files call these entries `islands`; semantically they are layers.
  const metas = dayData.layers || dayData.islands;
  const texs = await Promise.all(
    metas.map((m) => loadPixelTexture(`${dayData._base}/${m.file}`)),
  );
  metas.forEach((isl, k) => {
    const mat = new THREE.MeshBasicMaterial({
      map: texs[k],
      transparent: true,
      alphaTest: CFG.ALPHA_TEST, // discards blank texels -> no z-fighting between layers
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(CFG.PLANE_W, CFG.PLANE_W), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = CFG.GROUND_Y + isl.index * CFG.LAYER_GAP;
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
    world.layers.push({
      index: isl.index,
      mesh,
      y: mesh.position.y,
      mask: isl.mask,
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

export function topStackY(n = CFG.ISLAND_COUNT) {
  return CFG.GROUND_Y + (n - 1) * CFG.LAYER_GAP;
}
